import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleEpub, checkOutputPath, safeEntry, writeEpub, type AssembleInput } from '../src/package.ts';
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
    audio: [{ entry: 'OEBPS/readalong/audio/0001.m4a', bytes: Uint8Array.of(1, 2, 3) }],
    modified: new Date('2026-12-04T00:00:00Z'),
  };
}

describe('output entries', () => {
  it('accepts ordinary relative names and refuses dot segments, backslashes and absolutes', () => {
    expect(safeEntry('OEBPS/readalong/0001.smil')).toBe(true);
    for (const bad of ['', '/x', '../x', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a\0b', '__proto__', 'a/constructor']) expect(safeEntry(bad)).toBe(false);
  });

  it('assembles the source, replacements, additions, the build and stored audio', () => {
    const bytes = assembleEpub(input());
    expect(bytes.length).toBeGreaterThan(0);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('application/epub+zip');
    expect(text).not.toContain('toc.ncx');
  });

  it('refuses a replacement the source does not have and an addition it already has', () => {
    const missing = input('OEBPS/ghost.xhtml');
    expect(() => assembleEpub(missing)).toThrow(/missing entry/);
    const collision = input();
    collision.built.files.push({ kind: 'add', entry: 'OEBPS/ch1.xhtml', text: 'x' });
    expect(() => assembleEpub(collision)).toThrow(/two output files/);
  });

  it('refuses an output that is the source', () => {
    expect(() => checkOutputPath('book.epub', 'book.epub')).toThrow(/overwrite the source/);
    expect(() => checkOutputPath('book.epub', 'other.epub')).not.toThrow();
  });
});

describe('writeEpub', () => {
  it('writes atomically and replaces only with --force', async () => {
    const dir = await temp();
    const out = join(dir, 'out.epub');
    const first = await writeEpub(out, Uint8Array.of(1, 2, 3), { force: false });
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(out)).toEqual(Buffer.from([1, 2, 3]));
    await expect(writeEpub(out, Uint8Array.of(4), { force: false })).rejects.toThrow(/already exists/);
    await writeEpub(out, Uint8Array.of(4), { force: true });
    expect(await readFile(out)).toEqual(Buffer.from([4]));
  });

  it('leaves no partial file when verification fails', async () => {
    const dir = await temp();
    const out = join(dir, 'out.epub');
    await expect(
      writeEpub(out, Uint8Array.of(1), {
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
    await writeEpub(out, Uint8Array.of(1), {
      force: true,
      verify: async (part) => {
        seen = await readFile(part, 'utf8');
      },
    });
    expect(seen).toBe('\u0001');
  });
});
