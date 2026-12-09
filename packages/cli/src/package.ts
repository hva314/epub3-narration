// Assembles the final EPUB: the source's entries (with the upgrader's replacements and
// removals), the builder's XHTML/SMIL/CSS/package document, the nav document, and the stored
// audio. The zip streams to a `.part` file beside the destination, one audio chunk at a time;
// the file is verified and only then renamed over the output, so a failed build never leaves a
// half book.
import { createHash } from 'node:crypto';
import { open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import { strToU8 } from 'fflate';
import { writeZip, type ReadAlongBuildResult, type ZipEntry, type ZipSink, type ZipSource } from '@epub3-narration/core';
import type { LoadedEpub } from './epub.ts';
import type { UpgradedBook } from './upgrade.ts';

const MIMETYPE = 'application/epub+zip';
/** How much of an audio file is read at a time. */
const CHUNK_BYTES = 1024 * 1024;

export interface AudioFile {
  entry: string;
  source: ZipSource;
}

export interface AssembleInput {
  loaded: LoadedEpub;
  upgraded: UpgradedBook;
  built: ReadAlongBuildResult;
  audio: readonly AudioFile[];
  /** Time written into every zip entry; also makes the output reproducible. */
  modified: Date;
}

/** Zip entry names the output may carry: relative, no dot segments, no backslashes or NULs. */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
export function safeEntry(entry: string): boolean {
  if (entry.length === 0 || entry.length > 1024 || entry.includes('\0') || entry.includes('\\')) return false;
  if (entry.startsWith('/')) return false;
  return !entry.split('/').some((segment) => segment === '' || segment === '.' || segment === '..' || FORBIDDEN.has(segment));
}

function checkFiles(input: AssembleInput): void {
  const seen = new Set<string>();
  const add = (entry: string) => {
    if (!safeEntry(entry)) throw new Error(`unsafe output entry name: ${entry}`);
    const lower = entry.toLowerCase();
    if (seen.has(lower)) throw new Error(`two output files would use ${entry}`);
    seen.add(lower);
  };
  add('mimetype');
  const source = new Set<string>();
  for (const entry of input.loaded.files.keys()) {
    if (entry.endsWith('/') || entry === 'mimetype' || input.upgraded.removed.has(entry)) continue;
    add(entry);
    source.add(entry);
  }
  for (const file of input.built.files) {
    if (file.kind === 'replace') {
      if (!source.has(file.entry)) throw new Error(`the build replaces missing entry ${file.entry}`);
      continue;
    }
    add(file.entry);
  }
  for (const entry of input.upgraded.baseAdditions.keys()) add(entry);
  for (const audio of input.audio) add(audio.entry);
}

/** Whether every path is fixed and the output is not the input. */
export function checkOutputPath(source: string, output: string): void {
  if (resolve(source) === resolve(output)) throw new Error('the output would overwrite the source book');
}

/**
 * The zip entries in output order: the source (with replacements in place), the build, the nav
 * addition, then the audio. Text is deflated and audio is stored, so reading systems can play it
 * in place.
 */
export function epubEntries(input: AssembleInput): ZipEntry[] {
  checkFiles(input);
  // Map.set on an existing name replaces the data and keeps the name's place.
  const files = new Map<string, ZipEntry>();
  const put = (name: string, data: Uint8Array | ZipSource, store = false) => files.set(name, { name, data, store });
  put('mimetype', strToU8(MIMETYPE), true);
  const replaced = new Map(input.built.files.filter((file) => file.kind === 'replace').map((file) => [file.entry, file.text]));
  for (const [entry, bytes] of input.loaded.files) {
    if (entry.endsWith('/') || entry === 'mimetype' || input.upgraded.removed.has(entry)) continue;
    const replacement = input.upgraded.baseReplacements.get(entry);
    put(entry, replacement !== undefined ? strToU8(replacement) : bytes);
  }
  for (const file of input.built.files) {
    if (file.kind === 'replace') continue;
    put(file.entry, strToU8(file.text));
  }
  for (const [entry, text] of input.upgraded.baseAdditions) put(entry, strToU8(text));
  for (const [entry, text] of replaced) put(entry, strToU8(text));
  for (const audio of input.audio) put(audio.entry, audio.source, true);
  return [...files.values()];
}

/** Writes the EPUB to `sink`; returns its size. Fails before writing when it would reach 4 GiB. */
export function assembleEpub(input: AssembleInput, sink: ZipSink): Promise<number> {
  return writeZip(epubEntries(input), sink, { mtime: input.modified });
}

/** An audio file read through one open handle, so its size and bytes come from the same file. */
export interface OpenAudio extends ZipSource {
  close(): Promise<void>;
}

/** Opens `path` for streaming into the zip. Throws when it is not a non-empty regular file. */
export async function openAudio(path: string): Promise<OpenAudio> {
  const handle: FileHandle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0) throw new Error('not a non-empty file');
    const size = info.size;
    return {
      size,
      async *chunks() {
        for (let position = 0; position < size; ) {
          const buffer = new Uint8Array(Math.min(CHUNK_BYTES, size - position));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
          // A file that shrank ends early; the zip writer then refuses the short read.
          if (bytesRead === 0) return;
          position += bytesRead;
          yield bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead);
        }
      },
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export interface WriteOptions {
  force: boolean;
  /** Runs on the `.part` file before it replaces anything; throws to abort. */
  verify?: (part: string) => Promise<void>;
}

/**
 * Writes what `write` sends to its sink to `output`, atomically: into `output.part` (created
 * fresh, never through an existing file or link), verified, then renamed. Returns the size and
 * SHA-256, hashed as the bytes go by.
 */
export async function writeEpub(output: string, write: (sink: ZipSink) => Promise<unknown>, options: WriteOptions): Promise<{ bytes: number; sha256: string }> {
  const exists = await stat(output).then(
    () => true,
    () => false,
  );
  if (exists && !options.force) throw new Error(`${output} already exists; use --force to replace it`);
  const part = `${output}.part`;
  await rm(part, { force: true });
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    const handle = await open(part, 'wx', 0o644);
    try {
      await write(async (chunk) => {
        hash.update(chunk);
        for (let at = 0; at < chunk.length; ) at += (await handle.write(chunk, at, chunk.length - at)).bytesWritten;
        bytes += chunk.length;
      });
    } finally {
      await handle.close();
    }
    await options.verify?.(part);
    await rename(part, output);
    return { bytes, sha256: hash.digest('hex') };
  } catch (error) {
    await rm(part, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Kept for callers that want the same `.part` suffix as `writeEpub`. */
export function partPath(output: string): string {
  return `${output}.part`;
}
