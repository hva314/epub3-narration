import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { ZipLimitError, type ZipSink, type ZipSource } from '@epub3-narration/core';
import { assembleEpub, checkOutputPath, epubEntries, openAudio, safeEntry, writeEpub, type AssembleInput } from '../src/package.ts';
import type { LoadedEpub, OpfPackage } from '../src/epub.ts';
import type { UpgradedBook } from '../src/upgrade.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-package-'));
  dirs.push(dir);
  return dir;
}

/** A source over bytes in memory, handed out in pieces of `piece` bytes. */
function memory(bytes: Uint8Array, piece = 2): ZipSource & { bytes: Uint8Array } {
  return {
    bytes,
    size: bytes.length,
    async *chunks() {
      for (let at = 0; at < bytes.length; at += piece) yield bytes.slice(at, at + piece);
    },
  };
}

/** The archive `assembleEpub` writes, gathered in memory. */
async function assembled(value: AssembleInput): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  await assembleEpub(value, async (chunk) => void parts.push(chunk.slice()));
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

/** The in-memory assembly this package used before it streamed, kept as the reference. */
function zipSyncAssembly(value: AssembleInput): Uint8Array {
  const files: Zippable = Object.create(null) as Zippable;
  files.mimetype = [strToU8('application/epub+zip'), { level: 0 }];
  const replaced = new Map(value.built.files.filter((file) => file.kind === 'replace').map((file) => [file.entry, file.text]));
  for (const [entry, bytes] of value.loaded.files) {
    if (entry.endsWith('/') || entry === 'mimetype' || value.upgraded.removed.has(entry)) continue;
    const replacement = value.upgraded.baseReplacements.get(entry);
    files[entry] = replacement !== undefined ? strToU8(replacement) : bytes;
  }
  for (const file of value.built.files) if (file.kind !== 'replace') files[file.entry] = strToU8(file.text);
  for (const [entry, text] of value.upgraded.baseAdditions) files[entry] = strToU8(text);
  for (const [entry, text] of replaced) files[entry] = strToU8(text);
  for (const audio of value.audio) files[audio.entry] = [(audio.source as ReturnType<typeof memory>).bytes, { level: 0 }];
  return zipSync(files, { mtime: value.modified });
}

function input(entry = 'OEBPS/ch1.xhtml'): AssembleInput {
  const pkg = {} as OpfPackage;
  const loaded = {
    path: 'book.epub',
    bytes: new Uint8Array(),
    sha256: '0'.repeat(64),
    files: new Map([
      ['mimetype', new TextEncoder().encode('application/epub+zip')],
      ['META-INF/container.xml', new TextEncoder().encode('<container/>')],
      ['OEBPS/ch1.xhtml', new TextEncoder().encode('<html/>')],
      ['OEBPS/toc.ncx', new TextEncoder().encode('<ncx/>')],
      ['OEBPS/', new Uint8Array()],
    ]),
    appleDisplayOptions: null,
    pkg,
  } as LoadedEpub;
  const upgraded = {
    source: { sections: [], entries: [], opfPath: 'OEBPS/content.opf', opf: document.implementation.createDocument(null, 'package'), title: 'T', locale: 'en' },
    baseReplacements: new Map([['OEBPS/ch1.xhtml', '<html>new</html>']]),
    baseAdditions: new Map([['OEBPS/nav.xhtml', '<html>nav</html>']]),
    removed: new Set(['OEBPS/toc.ncx']),
    pkg,
    changes: [],
    warnings: [],
  } as UpgradedBook;
  return {
    loaded,
    upgraded,
    built: {
      files: [
        { kind: 'replace', entry, text: '<html>built</html>' },
        { kind: 'add', entry: 'OEBPS/readalong/0001.smil', text: '<smil/>' },
      ],
      audio: ['OEBPS/readalong/audio/0001.m4a'],
      stats: { cues: 1, included: 1, notFound: 0, unwrappable: 0, sectionFallback: 0, sections: 1, overlays: 1, durationMs: 1000 },
    },
    audio: [{ entry: 'OEBPS/readalong/audio/0001.m4a', source: memory(Uint8Array.of(1, 2, 3)) }],
    modified: new Date('2026-12-04T00:00:00Z'),
  };
}

describe('output entries', () => {
  it('accepts ordinary relative names and refuses dot segments, backslashes and absolutes', () => {
    expect(safeEntry('OEBPS/readalong/0001.smil')).toBe(true);
    for (const bad of ['', '/x', '../x', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a\0b', '__proto__', 'a/constructor']) expect(safeEntry(bad)).toBe(false);
  });

  it('assembles the source, replacements, additions, the build and stored audio', async () => {
    const text = new TextDecoder().decode(await assembled(input()));
    expect(text).toContain('application/epub+zip');
    expect(text).not.toContain('toc.ncx');
  });

  it('writes the same bytes the in-memory zipSync assembly did', async () => {
    const value = input();
    value.audio = [
      { entry: 'OEBPS/readalong/audio/0001.m4a', source: memory(Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) & 0xff), 777) },
      { entry: 'OEBPS/readalong/audio/0002.m4a', source: memory(Uint8Array.of(9), 1) },
    ];
    value.built.audio = value.audio.map((audio) => audio.entry);
    expect(await assembled(value)).toEqual(zipSyncAssembly(value));
  });

  it('keeps mimetype first even when the source has an entry named like a number', () => {
    const value = input();
    value.loaded.files.set('7', strToU8('odd but legal'));
    expect(epubEntries(value).map((entry) => entry.name).slice(0, 2)).toEqual(['mimetype', 'META-INF/container.xml']);
  });

  it('refuses a replacement the source does not have and an addition it already has', async () => {
    const missing = input('OEBPS/ghost.xhtml');
    await expect(assembled(missing)).rejects.toThrow(/missing entry/);
    const collision = input();
    collision.built.files.push({ kind: 'add', entry: 'OEBPS/ch1.xhtml', text: 'x' });
    await expect(assembled(collision)).rejects.toThrow(/two output files/);
  });

  it('refuses a book of 4 GiB or more before writing a byte', async () => {
    const value = input();
    value.audio = [{ entry: 'OEBPS/readalong/audio/0001.m4a', source: { size: 0xffffffff, chunks: () => (async function* () {})() } }];
    let calls = 0;
    await expect(assembleEpub(value, async () => void (calls += 1))).rejects.toBeInstanceOf(ZipLimitError);
    expect(calls).toBe(0);
  });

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
    const value = input();
    value.audio = [{ entry: 'OEBPS/readalong/audio/0001.m4a', source: changing }];
    const out = join(dir, 'out.epub');
    try {
      await expect(writeEpub(out, (sink) => assembleEpub(value, sink), { force: false })).rejects.toThrow(/changed while the zip was being written/);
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
