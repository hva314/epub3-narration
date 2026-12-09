import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeZip, type ZipSink, type ZipSource } from '@epub3-narration/core';
import { checkOutputPath, openAudio, writeEpub } from '../src/package.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-package-'));
  dirs.push(dir);
  return dir;
}

describe('output path', () => {
  it('refuses an output that is the source', () => {
    expect(() => checkOutputPath('book.epub', 'book.epub')).toThrow(/overwrite the source/);
    expect(() => checkOutputPath('book.epub', 'other.epub')).not.toThrow();
  });
});

/** A write function that sends `bytes` in pieces of two. */
const bytesOf =
  (bytes: Uint8Array) =>
  async (sink: ZipSink): Promise<void> => {
    for (let at = 0; at < bytes.length; at += 2) await sink(bytes.subarray(at, at + 2));
  };

describe('writeEpub', () => {
  it('writes atomically and replaces only with --force', async () => {
    const dir = await temp();
    const out = join(dir, 'out.epub');
    const first = await writeEpub(out, bytesOf(Uint8Array.of(1, 2, 3)), { force: false });
    expect(first).toEqual({ bytes: 3, sha256: createHash('sha256').update(Uint8Array.of(1, 2, 3)).digest('hex') });
    expect(await readFile(out)).toEqual(Buffer.from([1, 2, 3]));
    await expect(writeEpub(out, bytesOf(Uint8Array.of(4)), { force: false })).rejects.toThrow(/already exists/);
    await writeEpub(out, bytesOf(Uint8Array.of(4)), { force: true });
    expect(await readFile(out)).toEqual(Buffer.from([4]));
  });

  it('leaves no partial file when verification fails', async () => {
    const dir = await temp();
    const out = join(dir, 'out.epub');
    await expect(
      writeEpub(out, bytesOf(Uint8Array.of(1)), {
        force: false,
        verify: async (part) => {
          expect(part).toBe(`${out}.part`);
          throw new Error('bad output');
        },
      }),
    ).rejects.toThrow(/bad output/);
    await expect(readFile(out)).rejects.toThrow();
    await expect(readFile(`${out}.part`)).rejects.toThrow();
  });

  it('reports the verification output after the part is written', async () => {
    const dir = await temp();
    const out = join(dir, 'out.epub');
    await writeFile(`${out}.part`, 'old');
    let seen = '';
    await writeEpub(out, bytesOf(Uint8Array.of(1)), {
      force: true,
      verify: async (part) => {
        seen = await readFile(part, 'utf8');
      },
    });
    expect(seen).toBe('\u0001');
  });
});

describe('streaming audio from disk', () => {
  it('opens a file once and reads it in order, as often as asked', async () => {
    const dir = await temp();
    const path = join(dir, 'a.mp3');
    const bytes = Uint8Array.from({ length: 2_500_000 }, (_, i) => (i * 7) & 0xff);
    await writeFile(path, bytes);
    const audio = await openAudio(path);
    try {
      expect(audio.size).toBe(bytes.length);
      for (let pass = 0; pass < 2; pass++) {
        const parts: Uint8Array[] = [];
        for await (const chunk of audio.chunks()) parts.push(chunk);
        expect(parts.length).toBe(3);
        expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
      }
    } finally {
      await audio.close();
    }
  });

  it('refuses an empty file and a folder', async () => {
    const dir = await temp();
    await writeFile(join(dir, 'empty.mp3'), '');
    await mkdir(join(dir, 'folder.mp3'));
    await expect(openAudio(join(dir, 'empty.mp3'))).rejects.toThrow(/not a non-empty file/);
    await expect(openAudio(join(dir, 'folder.mp3'))).rejects.toThrow(/not a non-empty file/);
  });

  it('fails and leaves nothing behind when audio changes while the book is written', async () => {
    const dir = await temp();
    const path = join(dir, 'a.mp3');
    await writeFile(path, Uint8Array.of(1, 2, 3, 4));
    const audio = await openAudio(path);
    let passes = 0;
    const changing: ZipSource = {
      size: audio.size,
      async *chunks() {
        passes += 1;
        // Between the CRC pass and the write pass, someone rewrites the file in place.
        if (passes === 2) await writeFile(path, Uint8Array.of(1, 2, 3, 5));
        yield* audio.chunks();
      },
    };
    const out = join(dir, 'out.epub');
    const write = (sink: ZipSink) => writeZip([{ name: 'audio/0001.mp3', data: changing }], sink, { mtime: new Date('2026-12-04T00:00:00Z') });
    try {
      await expect(writeEpub(out, write, { force: false })).rejects.toThrow(/changed while the zip was being written/);
    } finally {
      await audio.close();
    }
    expect(await readdir(dir)).toEqual(['a.mp3']);
  });

  it('writes the part file fresh instead of through a link left at its name', async () => {
    const dir = await temp();
    const out = join(dir, 'out.epub');
    const victim = join(dir, 'victim.txt');
    await writeFile(victim, 'keep me');
    await symlink(victim, `${out}.part`);
    await writeEpub(out, bytesOf(Uint8Array.of(1, 2)), { force: false });
    expect(await readFile(victim, 'utf8')).toBe('keep me');
    expect(await readFile(out)).toEqual(Buffer.from([1, 2]));
  });
});
