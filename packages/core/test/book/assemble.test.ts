import { strToU8, zipSync, type Zippable } from 'fflate';
import { describe, expect, it } from 'vitest';
import { assembleEpub, epubEntries, safeEntry, type AssembleInput } from '../../src/book/assemble.ts';
import type { LoadedEpub, OpfPackage } from '../../src/book/epub.ts';
import type { UpgradedBook } from '../../src/book/upgrade.ts';
import { ZipLimitError, type ZipSource } from '../../src/zip/index.ts';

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
});
