// Assembles the read-along EPUB's zip entries: the source's entries (with the upgrader's
// replacements and removals), the builder's XHTML/SMIL/CSS/package document, the nav document,
// and the stored audio. The caller supplies the audio as sized sources and a sink for the bytes:
// a file on disk in the CLI, browser storage on the website.
import { strToU8 } from 'fflate';
import { writeZip, type ReadAlongBuildResult, type ZipEntry, type ZipSink, type ZipSource } from '../index.ts';
import type { LoadedEpub } from './epub.ts';
import type { UpgradedBook } from './upgrade.ts';

const MIMETYPE = 'application/epub+zip';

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
