// Writes the EPUB core assembles to disk: each audio file is opened once and streamed into the
// zip, which goes to a `.part` file beside the destination; the file is verified and only then
// renamed over the output, so a failed build never leaves a half book.
import { createHash } from 'node:crypto';
import { open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ZipSink, ZipSource } from '@epub3-narration/core';

/** How much of an audio file is read at a time. */
const CHUNK_BYTES = 1024 * 1024;

/** Whether every path is fixed and the output is not the input. */
export function checkOutputPath(source: string, output: string): void {
  if (resolve(source) === resolve(output)) throw new Error('the output would overwrite the source book');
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
