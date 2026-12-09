import { strToU8, zipSync, type Zippable } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readEpub, resolveEntry } from '../../src/book/epub.ts';
import { childText, decodeEntities, decodeText, escapeXml, isUtf8Text, parseXml } from '../../src/book/xml.ts';

const container = (opf: string) =>
  `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${opf}" media-type="application/oebps-package+xml"/></rootfiles></container>`;

const opf = (body = '', meta = '', spine = '<itemref idref="c1"/>') =>
  `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title><dc:language>en</dc:language><dc:identifier id="id">urn:x</dc:identifier>${meta}</metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>${body}</manifest><spine>${spine}</spine></package>`;

/** A zip of `files`, typed as readEpub takes it. */
function zipOf(files: Record<string, string | Uint8Array>): Uint8Array<ArrayBuffer> {
  const out: Zippable = Object.create(null) as Zippable;
  for (const [name, value] of Object.entries(files)) out[name] = typeof value === 'string' ? strToU8(value) : value;
  return new Uint8Array(zipSync(out));
}

const book = (overrides: Record<string, string | Uint8Array> = {}) =>
  zipOf({ mimetype: 'application/epub+zip', 'META-INF/container.xml': container('OEBPS/content.opf'), 'OEBPS/content.opf': opf(), 'OEBPS/c1.xhtml': '<html/>', ...overrides });

describe('resolveEntry', () => {
  it.each([
    ['OEBPS/content.opf', 'c1.xhtml', 'OEBPS/c1.xhtml'],
    ['OEBPS/content.opf', '../META-INF/x.xml', 'META-INF/x.xml'],
    ['content.opf', 'a/./b/../c.xhtml', 'a/c.xhtml'],
    ['OEBPS/content.opf', 'Text%20One.xhtml#part', 'OEBPS/Text One.xhtml'],
    ['OEBPS/content.opf', 'c1.xhtml?x=1', 'OEBPS/c1.xhtml'],
    ['OEBPS/content.opf', ' c1.xhtml\n', 'OEBPS/c1.xhtml'],
  ])('resolves %s + %s to %s', (base, href, entry) => {
    expect(resolveEntry(base, href)).toBe(entry);
  });

  it.each([
    ['a path that leaves the book', '../../etc/passwd'],
    ['a URL', 'https://example.com/x.xhtml'],
    ['a data URL', 'data:text/html,hi'],
    ['a root path', '/etc/passwd'],
    ['a backslash root', '\\x.xhtml'],
    ['a backslash inside', 'a\\b.xhtml'],
    ['an encoded NUL', 'a%00b.xhtml'],
    ['a malformed escape', 'a%E0%A4%A.xhtml'],
    ['nothing', ''],
    ['only white space', ' \t'],
    ['the root of the book itself', '..'],
    ['an over-long href', 'a'.repeat(8193)],
  ])('refuses %s', (_what, href) => {
    expect(resolveEntry('OEBPS/content.opf', href)).toBeNull();
  });
});

describe('readEpub', () => {
  it('reads the package, drops folder entries and keeps the Apple display options', async () => {
    const loaded = await readEpub(book({ 'OEBPS/': new Uint8Array(), 'META-INF/com.apple.ibooks.display-options.xml': '<display_options/>' }), 'b.epub');
    expect(loaded.pkg.path).toBe('OEBPS/content.opf');
    expect(loaded.pkg.dir).toBe('OEBPS/');
    expect(loaded.pkg.items[0]).toMatchObject({ id: 'c1', entry: 'OEBPS/c1.xhtml', mediaType: 'application/xhtml+xml' });
    expect(loaded.files.has('OEBPS/')).toBe(false);
    expect(loaded.appleDisplayOptions).toBe('<display_options/>');
    expect(loaded.pkg.fixedLayout).toBe(false);
  });

  it('finds a package document the container names with percent escapes', async () => {
    const loaded = await readEpub(
      zipOf({ 'META-INF/container.xml': container('My%20Book/content.opf'), 'My Book/content.opf': opf(), 'My Book/c1.xhtml': '<html/>' }),
      'b.epub',
    );
    expect(loaded.pkg.path).toBe('My Book/content.opf');
  });

  it.each([
    ['the EPUB 3 rendition meta', opf('', '<meta property="rendition:layout">pre-paginated</meta>')],
    ['the EPUB 2 fixed-layout meta', opf('', '<meta name="fixed-layout" content="true"/>')],
    ['a pre-paginated spine item', opf('', '', '<itemref idref="c1" properties="rendition:layout-pre-paginated"/>')],
  ])('notices fixed layout from %s', async (_what, document) => {
    expect((await readEpub(book({ 'OEBPS/content.opf': document }), 'b.epub')).pkg.fixedLayout).toBe(true);
  });

  it.each([
    ['bytes that are not a zip', strToU8('not a zip at all, just text'), /b\.epub: not a readable EPUB zip/],
    ['an entry name with a NUL byte', zipOf({ 'a\0b': 'x' }), /an entry name holds a NUL byte/],
    ['no container', zipOf({ mimetype: 'application/epub+zip' }), /no META-INF\/container\.xml/],
    ['a container naming a missing package', book({ 'META-INF/container.xml': container('OEBPS/gone.opf') }), /named by container\.xml is missing/],
    ['a malformed container', book({ 'META-INF/container.xml': '<container><rootfiles>' }), /named by container\.xml is missing/],
    ['an entity declaration', book({ 'OEBPS/content.opf': `<!DOCTYPE package [<!ENTITY x "y">]>${opf()}` }), /entity declarations and internal DTD subsets/],
    ['a root that is not a package', book({ 'OEBPS/content.opf': '<html/>' }), /not an EPUB package document/],
    ['no spine', book({ 'OEBPS/content.opf': '<package xmlns="http://www.idpf.org/2007/opf"><manifest/></package>' }), /no manifest or spine/],
  ])('refuses %s', async (_what, bytes, message) => {
    await expect(readEpub(new Uint8Array(bytes), 'b.epub')).rejects.toThrow(message);
  });
});

describe('decodeText', () => {
  const utf16 = (text: string, littleEndian: boolean) => {
    const out = new Uint8Array(2 + text.length * 2);
    out.set(littleEndian ? [0xff, 0xfe] : [0xfe, 0xff]);
    const view = new DataView(out.buffer);
    for (let i = 0; i < text.length; i++) view.setUint16(2 + i * 2, text.charCodeAt(i), littleEndian);
    return out;
  };

  it('reads UTF-16 by its byte order mark and skips a UTF-8 one', () => {
    expect(decodeText(utf16('<a>é</a>', true), 'x')).toBe('<a>é</a>');
    expect(decodeText(utf16('<a>é</a>', false), 'x')).toBe('<a>é</a>');
    expect(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0x3c, 0x61, 0x2f, 0x3e), 'x')).toBe('<a/>');
  });

  it('uses the declared encoding, and windows-1252 only when nothing is declared', () => {
    expect(decodeText(Uint8Array.from([...strToU8('<?xml version="1.0" encoding="ISO-8859-1"?><a>'), 0xe9, ...strToU8('</a>')]), 'x')).toContain('<a>é</a>');
    expect(decodeText(Uint8Array.from([...strToU8('<a>'), 0x93, 0x68, 0x69, 0x94, ...strToU8('</a>')]), 'x')).toBe('<a>“hi”</a>');
    expect(() => decodeText(Uint8Array.from([...strToU8('<?xml version="1.0" encoding="utf-8"?><a>'), 0xff, ...strToU8('</a>')]), 'ch.xhtml')).toThrow(
      /ch\.xhtml: the bytes are not valid utf-8/,
    );
    expect(() => decodeText(strToU8('<?xml version="1.0" encoding="x-no-such"?><a/>'), 'ch.xhtml')).toThrow(/not valid x-no-such/);
  });
});

describe('XML text helpers', () => {
  it('tells which text can be written as UTF-8 unchanged', () => {
    expect(isUtf8Text('<a/>')).toBe(true);
    expect(isUtf8Text('<?xml version="1.0" encoding="UTF-8"?><a/>')).toBe(true);
    expect(isUtf8Text('<?xml version="1.0" encoding="windows-1252"?><a/>')).toBe(false);
    expect(isUtf8Text('<a>\0</a>')).toBe(false);
  });

  it('escapes and unescapes the XML entities', () => {
    expect(escapeXml('a<b>&"c"')).toBe('a&lt;b&gt;&amp;"c"');
    expect(escapeXml('a<b>&"c"', true)).toBe('a&lt;b&gt;&amp;&quot;c&quot;');
    expect(decodeEntities('&lt;&amp;&gt;&quot;&apos;&nbsp;')).toBe('<&>"\'&nbsp;');
  });

  it('reads the text of the first matching child, in any namespace', () => {
    const doc = parseXml('<m xmlns:dc="urn:dc"><dc:title> T </dc:title></m>');
    expect(childText(doc, 'title')).toBe('T');
    expect(childText(doc, 'creator')).toBe('');
  });
});
