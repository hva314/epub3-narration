// Reads an EPUB from disk for the shared reader in core, refusing anything that is not a file
// or is too large before reading it into memory.
import { readFile, stat } from 'node:fs/promises';
import { MAX_SOURCE_BYTES, readEpub, type LoadedEpub } from '@epub3-narration/core/book';

/** Reads and describes the EPUB at `path`. Throws with a human-readable reason. */
export async function loadEpub(path: string): Promise<LoadedEpub> {
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`${path}: not a file`);
  if (info.size > MAX_SOURCE_BYTES) throw new Error(`${path}: larger than ${MAX_SOURCE_BYTES / 1024 / 1024 / 1024} GiB`);
  return readEpub(new Uint8Array(await readFile(path)), path);
}
