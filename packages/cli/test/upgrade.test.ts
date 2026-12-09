import { buildEpub, sentenceParagraphs, type EpubSpec } from '@epub3-narration/test-epub';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEpub } from '../src/epub.ts';
import { upgradeEpub } from '../src/upgrade.ts';

const MODIFIED = '2026-12-04T00:00:00Z';
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function load(bytes: Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-upgrade-'));
  temps.push(dir);
  const path = join(dir, 'book.epub');
  await writeFile(path, bytes);
  return loadEpub(path);
}

const plain = (opts: Omit<Partial<EpubSpec>, 'chapters'> = {}) =>
  buildEpub({
    chapters: [
      { id: 'ch1', title: 'One', body: `<h1>One</h1>${sentenceParagraphs(1, 2)}` },
      { id: 'ch2', title: 'Two', body: `<h1>Two</h1>${sentenceParagraphs(2, 2)}` },
    ],
    ...opts,
  });

describe('upgradeEpub', () => {
  it('upgrades EPUB 2 to EPUB 3 with a nav document and no NCX', async () => {
    const loaded = await load(plain({ version: 2, meta: { title: 'Old Book', language: 'en' } }));
    const up = upgradeEpub(loaded, { modified: MODIFIED, lang: 'en' });
    expect(up.changes.join('\n')).toMatch(/upgraded EPUB 2\.0 to EPUB 3/);
    expect(up.pkg.version).toBe('3.0');
    expect(up.pkg.title).toBe('Old Book');
    expect(up.source.locale).toBe('en');
    expect(up.removed.has('OEBPS/toc.ncx')).toBe(true);
    expect(up.source.entries).not.toContain('OEBPS/toc.ncx');
    expect(up.source.entries).toContain('OEBPS/nav.xhtml');
    const nav = up.baseAdditions.get('OEBPS/nav.xhtml')!;
    expect(nav).toContain('epub:type="toc"');
    expect(nav).toContain('<a href="ch1.xhtml">One</a>');
    expect(nav).toContain('<a href="ch2.xhtml">Two</a>');
    expect(up.baseReplacements.has('OEBPS/ch1.xhtml')).toBe(true);
    expect(up.baseReplacements.get('OEBPS/ch1.xhtml')).toContain('<!DOCTYPE html>');
    const opf = new XMLSerializer().serializeToString(up.pkg.doc);
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain('properties="nav"');
    expect(opf).not.toMatch(/<item[^>]*toc\.ncx/);
    expect(opf).not.toContain('toc="ncx"');
    expect(opf).toContain('<meta property="dcterms:modified">2026-12-04T00:00:00Z</meta>');
    expect(up.source.sections).toHaveLength(2);
    expect(up.source.sections[0]!.open()!.body.textContent).toContain('S1x1x1');
  });

  it('leaves a valid EPUB 3 book with its own nav alone', async () => {
    const loaded = await load(plain({ version: 3, meta: { title: 'New Book', language: 'vi' } }));
    const up = upgradeEpub(loaded, { modified: MODIFIED, lang: 'vi' });
    expect(up.pkg.version).toBe('3.0');
    expect(up.baseAdditions.size).toBe(0);
    expect(up.removed.size).toBe(0);
    expect(up.baseReplacements.size).toBe(0);
    expect(up.changes).toEqual([]);
    expect(up.source.locale).toBe('vi');
    const nav = loaded.files.get('OEBPS/nav.xhtml');
    expect(nav).toBeDefined();
  });

  it('converts text/html chapters and updates their manifest media type', async () => {
    const bytes = buildEpub({
      version: 2,
      chapters: [
        {
          id: 'ch1',
          title: 'One',
          mediaType: 'text/html',
          body: '',
          raw: '<html><body><p>One sentence with <b>markup</b>. Another one.</p></body></html>',
        },
      ],
    });
    const up = upgradeEpub(await load(bytes), { modified: MODIFIED, lang: 'en' });
    expect(up.source.sections[0]!.mediaType).toBe('application/xhtml+xml');
    expect(up.source.sections[0]!.open()!.body.textContent).toContain('One sentence with markup.');
    const opf = new XMLSerializer().serializeToString(up.pkg.doc);
    expect(opf).toContain('media-type="application/xhtml+xml"');
    expect(opf).not.toContain('media-type="text/html"');
  });

  it('decodes a legacy-encoded chapter and writes it as UTF-8', async () => {
    const raw = new Uint8Array([
      ...new TextEncoder().encode('<?xml version="1.0" encoding="windows-1252"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Old</title></head><body><p>Caf'),
      0xe9,
      ...new TextEncoder().encode(' reads well. Another sentence.</p></body></html>'),
    ]);
    const up = upgradeEpub(await load(buildEpub({ version: 2, chapters: [{ id: 'ch1', title: 'Old', body: '', mediaType: 'application/xhtml+xml', raw }] })), {
      modified: MODIFIED,
      lang: 'en',
    });
    expect(up.baseReplacements.get('OEBPS/ch1.xhtml')).toContain('Café');
    expect(up.source.sections[0]!.open()!.body.textContent).toContain('Café');
  });

  it('repairs missing title, language and identifier', async () => {
    const bytes = buildEpub({
      version: 2,
      meta: { title: '', language: '', identifier: '' },
      chapters: [{ id: 'ch1', title: 'One', body: '<p>One sentence.</p>' }],
    });
    const up = upgradeEpub(await load(bytes), { modified: MODIFIED, lang: 'vi' });
    expect(up.pkg.title).toBe('book');
    expect(up.pkg.language).toBe('vi');
    expect(up.pkg.identifier).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    const opf = new XMLSerializer().serializeToString(up.pkg.doc);
    expect(opf).toContain('unique-identifier="uid"');
    expect(opf).toContain('id="uid"');
    expect(up.warnings.join('\n')).toMatch(/dc:title/);
  });


  it('generates a nav from the spine when an EPUB 2 has no NCX', async () => {
    const files = unzipSync(plain({ version: 2, meta: { title: 'No NCX', language: 'en' } }));
    delete files['OEBPS/toc.ncx'];
    files['OEBPS/content.opf'] = strToU8(
      strFromU8(files['OEBPS/content.opf']!)
        .replace(/<item id="ncx"[^>]*\/>/, '')
        .replace('<spine toc="ncx">', '<spine>'),
    );
    const up = upgradeEpub(await load(zipSync(files)), { modified: MODIFIED, lang: 'en' });
    const nav = up.baseAdditions.get('OEBPS/nav.xhtml')!;
    expect(nav).toContain('<a href="ch1.xhtml">One</a>');
    expect(nav).toContain('<a href="ch2.xhtml">Two</a>');
    expect(up.source.entries).not.toContain('OEBPS/toc.ncx');
  });

  it('adds a nav to an EPUB 3 that has none', async () => {
    const files = unzipSync(plain({ version: 3, meta: { title: 'No Nav', language: 'en' } }));
    delete files['OEBPS/nav.xhtml'];
    files['OEBPS/content.opf'] = strToU8(
      strFromU8(files['OEBPS/content.opf']!).replace(/<item id="nav"[^>]*\/>/, ''),
    );
    const up = upgradeEpub(await load(zipSync(files)), { modified: MODIFIED, lang: 'en' });
    expect(up.baseAdditions.size).toBe(1);
    expect(up.source.entries).toContain('OEBPS/nav.xhtml');
    expect(new XMLSerializer().serializeToString(up.pkg.doc)).toContain('properties="nav"');
  });

  it('refuses fixed layout', async () => {
    const loaded = await load(plain({ version: 2, fixedLayout: true }));
    expect(() => upgradeEpub(loaded, { modified: MODIFIED, lang: 'en' })).toThrow(/fixed page layout/);
  });

  it('refuses existing overlays', async () => {
    const bytes = buildEpub({
      chapters: [{ id: 'ch1', title: 'One', body: '<p>One sentence.</p>', mediaOverlay: 'ov' }],
      resources: [{ id: 'ov', href: 'ov.smil', mediaType: 'application/smil+xml', data: '<smil/>' }],
    });
    const loaded = await load(bytes);
    expect(() => upgradeEpub(loaded, { modified: MODIFIED, lang: 'en' })).toThrow(/already has Media Overlays/);
  });

  it('refuses a text or audio resource the package says is encrypted', async () => {
    const bytes = buildEpub({
      chapters: [{ id: 'ch1', title: 'One', body: '<p>One sentence.</p>' }],
      extraEntries: {
        'META-INF/encryption.xml':
          '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">' +
          '<enc:EncryptedData><enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>',
      },
    });
    const loaded = await load(bytes);
    expect(() => upgradeEpub(loaded, { modified: MODIFIED, lang: 'en' })).toThrow(/encrypted/);
  });
});
