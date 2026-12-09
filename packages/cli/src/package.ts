// Assembles the final EPUB: the source's entries (with the upgrader's replacements and
// removals), the builder's XHTML/SMIL/CSS/package document, the nav document, and the stored
// audio. The file is written beside the destination as `.part`, verified, and only then
// renamed over the output, so a failed build never leaves a half book.
import { createHash } from 'node:crypto';
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { strToU8, zipSync, type Zippable } from 'fflate';
import type { ReadAlongBuildResult } from '@epub3-narration/core';
import type { LoadedEpub } from './epub.ts';
import type { UpgradedBook } from './upgrade.ts';

/** Largest output the in-memory zip writer is asked to make. */
export const MAX_OUTPUT_BYTES = 2 * 1024 * 1024 * 1024;
const MIMETYPE = 'application/epub+zip';

export interface AudioFile {
  entry: string;
  bytes: Uint8Array;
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
 * The EPUB bytes. `built.files` are applied after the source; the nav addition and audio last.
 * Text is deflated and audio is stored, as the app's importer plays it in place.
 */
export function assembleEpub(input: AssembleInput): Uint8Array {
  checkFiles(input);
  // A null prototype keeps an entry named __proto__ an ordinary key, not a prototype change.
  const files: Zippable = Object.create(null) as Zippable;
  files.mimetype = [strToU8(MIMETYPE), { level: 0 }];
  let total = 0;
  const put = (entry: string, bytes: Uint8Array, stored: boolean) => {
    total += bytes.length;
    if (total > MAX_OUTPUT_BYTES) throw new Error(`the output would exceed ${MAX_OUTPUT_BYTES / 1024 / 1024 / 1024} GiB`);
    files[entry] = stored ? [bytes, { level: 0 }] : bytes;
  };
  const replaced = new Map(input.built.files.filter((file) => file.kind === 'replace').map((file) => [file.entry, file.text]));
  for (const [entry, bytes] of input.loaded.files) {
    if (entry.endsWith('/') || entry === 'mimetype' || input.upgraded.removed.has(entry)) continue;
    const replacement = input.upgraded.baseReplacements.get(entry);
    if (replacement !== undefined) put(entry, strToU8(replacement), false);
    else put(entry, bytes, false);
  }
  for (const file of input.built.files) {
    if (file.kind === 'replace') continue;
    put(file.entry, strToU8(file.text), false);
  }
  for (const [entry, text] of input.upgraded.baseAdditions) put(entry, strToU8(text), false);
  for (const file of replaced) put(file[0], strToU8(file[1]), false);
  for (const audio of input.audio) put(audio.entry, audio.bytes, true);
  return zipSync(files, { mtime: input.modified });
}

export interface WriteOptions {
  force: boolean;
  /** Runs on the `.part` file before it replaces anything; throws to abort. */
  verify?: (part: string) => Promise<void>;
}

/** Writes `bytes` to `output` atomically; returns its size and SHA-256. */
export async function writeEpub(output: string, bytes: Uint8Array, options: WriteOptions): Promise<{ bytes: number; sha256: string }> {
  const exists = await stat(output).then(
    () => true,
    () => false,
  );
  if (exists && !options.force) throw new Error(`${output} already exists; use --force to replace it`);
  const part = `${output}.part`;
  await rm(part, { force: true });
  try {
    await writeFile(part, bytes, { mode: 0o644 });
    await options.verify?.(part);
    await rename(part, output);
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    await rm(part, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Kept for callers that want the same `.part` suffix as `writeEpub`. */
export function partPath(output: string): string {
  return `${output}.part`;
}
