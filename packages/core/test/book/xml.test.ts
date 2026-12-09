import { buildEpub, sentenceParagraphs } from '@epub3-narration/test-epub';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { readEpub } from '../../src/book/epub.ts';
import { parseContent, parseXml } from '../../src/book/xml.ts';

const RealDOMParser = globalThis.DOMParser;
afterEach(() => {
  globalThis.DOMParser = RealDOMParser;
});

/**
 * Chromium does not replace a malformed document's root, as jsdom and Firefox do: it keeps
 * what it parsed and puts an XHTML <parsererror> inside. This stand-in parses like jsdom, then
 * reshapes a failure the way Chromium reports it.
 */
class ChromiumShapedDOMParser {
  parseFromString(text: string, type: DOMParserSupportedType): Document {
    const real = new RealDOMParser().parseFromString(text, type);
    if (!real.getElementsByTagNameNS('*', 'parsererror')[0]) return real;
    const doc = new RealDOMParser().parseFromString('<package xmlns="http://www.idpf.org/2007/opf"><manifest/><spine/></package>', 'application/xml');
    const error = doc.createElementNS('http://www.w3.org/1999/xhtml', 'parsererror');
    error.textContent = 'This page contains the following errors: error on line 1';
    doc.documentElement.prepend(error);
    return doc;
  }
}

const book = () =>
  buildEpub({
    version: 3,
    meta: { title: 'T', language: 'en' },
    chapters: [{ id: 'ch1', title: 'One', body: `<h1>One</h1>${sentenceParagraphs(1, 2)}` }],
  });

/** The test book with its package document replaced. */
function withOpf(opf: string): Uint8Array<ArrayBuffer> {
  const files = unzipSync(book());
  const name = Object.keys(files).find((entry) => entry.endsWith('content.opf'))!;
  files[name] = strToU8(opf);
  return new Uint8Array(zipSync(files));
}

describe('parseXml', () => {
  it('returns well-formed XML and refuses what is not', () => {
    expect(parseXml('<a><b/></a>').documentElement.localName).toBe('a');
    expect(() => parseXml('<a><b></a>')).toThrow(/not well-formed XML/);
    expect(() => parseXml('<a>&nbsp;</a>')).toThrow(/not well-formed XML/);
  });

  it('refuses a document where the parser reports the error inside the root, as Chromium does', () => {
    globalThis.DOMParser = ChromiumShapedDOMParser as unknown as typeof DOMParser;
    expect(() => parseXml('<package><manifest></package>')).toThrow(/not well-formed XML/);
  });
});

describe('parseContent', () => {
  it('reads well-formed XHTML as XML and malformed XHTML as HTML, keeping its text', () => {
    const good = parseContent('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hi.</p></body></html>');
    expect(good.html).toBe(false);
    const bad = parseContent('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hi&nbsp;there.<br></p></body></html>');
    expect(bad.html).toBe(true);
    expect(bad.doc.body.textContent).toBe('Hi there.');
  });

  const XHTML11 = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">';
  const page = (body: string, doctype = XHTML11) =>
    `<?xml version="1.0" encoding="utf-8"?>\n${doctype}\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body>${body}</body></html>`;

  it("reads a chapter that uses its XHTML DTD's entities as XML, as browsers do, keeping the doctype it cited", () => {
    const { doc, html } = parseContent(page('<p title="a&nbsp;b"><a id="x"/>Best&nbsp;of times&mdash;she didn&rsquo;t &lang;know&rang;.</p><p>Next.</p>'));
    expect(html).toBe(false);
    const [first, second] = Array.from(doc.getElementsByTagName('p'));
    expect(first!.firstElementChild!.childNodes.length).toBe(0); // <a id="x"/> stays empty
    expect(first!.textContent).toBe('Best\u00a0of times\u2014she didn\u2019t \u27e8know\u27e9.');
    expect(first!.getAttribute('title')).toBe('a\u00a0b');
    expect(second!.textContent).toBe('Next.');
    expect(doc.querySelectorAll('[id="x"]').length).toBe(1);
    expect([doc.doctype?.name, doc.doctype?.publicId, doc.doctype?.systemId]).toEqual(['html', '-//W3C//DTD XHTML 1.1//EN', 'http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd']);
  });

  it('leaves comments, CDATA and escaped ampersands as they are', () => {
    const { doc, html } = parseContent(page('<p>&amp;nbsp; <!-- &nbsp; --><![CDATA[&mdash;]]></p>', '<!DOCTYPE html>'));
    expect(html).toBe(false);
    const p = doc.getElementsByTagName('p')[0]!;
    expect(Array.from(p.childNodes, (n) => n.nodeValue)).toEqual(['&nbsp; ', ' &nbsp; ', '&mdash;']);
  });

  it("leaves a chapter using a name XHTML 1.x does not define as it is, and keeps the book's own entity declarations", () => {
    // Browsers know HTML5's names in a file that cites an XHTML DTD and read it as XML; read as
    // HTML here, it could differ from what they read.
    expect(() => parseContent(page('<p>Done &check;</p>'))).toThrow(/left as it is/);
    const own = parseContent(page('<p>&me;&nbsp;too</p>', `${XHTML11.slice(0, -1)} [ <!ENTITY me "Me"> ]>`));
    expect(own.html).toBe(false);
    expect(own.doc.getElementsByTagName('p')[0]!.textContent).toBe('Me\u00a0too');
    expect(own.doc.doctype?.publicId).toBe('-//W3C//DTD XHTML 1.1//EN');
  });

  it("resolves the internal subset's entities to text itself, and external ones to nothing", () => {
    const subset = `<!DOCTYPE html [
      <!ENTITY % remote SYSTEM "http://example.invalid/p.dtd">
      <!-- a comment; and a processing instruction: --> <?x ?>
      <!ENTITY external SYSTEM "http://example.invalid/e.xml">
      <!ENTITY public PUBLIC "-//X//Y//EN" "http://example.invalid/f.xml">
      <!ENTITY inner 'B&#38;#38;'>
      <!ENTITY outer "a &inner; c">
      <!ENTITY nbsp "N">
      <!ENTITY é "e">
      <!ENTITY outer "ignored: the first declaration binds">
    ]>`;
    const { doc, html } = parseContent(page('<p title="x&external;y&outer;">1&external;2&public;3 &outer; &nbsp;&é;</p>', subset));
    expect(html).toBe(false);
    const p = doc.getElementsByTagName('p')[0]!;
    expect(p.getAttribute('title')).toBe('xya B& c');
    expect(p.textContent).toBe('123 a B& c Ne');
  });

  // Each of these is inert to an XML parser: a quote from an entity is data, a processing
  // instruction in the DTD is part of the DTD. Read as HTML, or with entities spliced in as text,
  // the <img> and its onerror would come alive in the book written from it.
  const live = (doc: Document): string[] =>
    Array.from(doc.getElementsByTagName('*')).flatMap((el) => [
      ...(el.localName === 'img' ? ['img'] : []),
      ...Array.from(el.attributes).filter((a) => a.name.toLowerCase().startsWith('on')).map((a) => a.name),
    ]);

  it('keeps a quote that comes from an entity inside its attribute value, as XML does', () => {
    const { doc, html } = parseContent(page('<p title="&q; onerror=&q;alert(1)">Hello.</p>', `<!DOCTYPE html [<!ENTITY q '"'>]>`));
    expect(html).toBe(false);
    expect(doc.getElementsByTagName('p')[0]!.getAttribute('title')).toBe('" onerror="alert(1)');
    expect(live(doc)).toEqual([]);
  });

  it.each([
    ['a ] in a processing instruction', `<!DOCTYPE html [ <?x ]> <img src="x.png" onerror="alert(1)"/> ?> ]>`, '<p>Hello.</p>'],
    ['a name outside ASCII', `<!DOCTYPE html [<!ENTITY é "x"> <?x > <img src="z.png" onerror="alert(3)"/> ?> ]>`, '<p>Hello &é;.</p>'],
    ['an entity in an attribute beside it', `<!DOCTYPE html [<!ENTITY q '"'> <?x ]> <img src="y.png" onerror="alert(2)"/> ?> ]>`, '<p title="&q;">Hello.</p>'],
    ['a system identifier that looks like an element', `<!DOCTYPE html SYSTEM "<a>" [ <?x ]> <img src="x.png" onerror="alert(1)"/> ?> ]>`, '<p>Hello.</p>'],
  ])('reads markup hidden in the DTD behind %s as part of the DTD', (_, doctype, body) => {
    const { doc, html } = parseContent(page(body, doctype));
    expect(html).toBe(false);
    expect(live(doc)).toEqual([]);
    expect(doc.body.textContent).toMatch(/^Hello/);
  });

  it.each([
    ['names an element', '<!DOCTYPE html [<!ENTITY x "img">]>', '<&x; src="x.png" onerror="alert(1)"/>'],
    ['names an attribute', '<!DOCTYPE html [<!ENTITY x "error">]>', '<img src="x.png" on&x;="alert(1)"/>'],
    ['splits a tag with a space', '<!DOCTYPE html [<!ENTITY s " ">]>', '<img src="x.png"&s;onerror="alert(1)"/>'],
    ['holds markup (the XML specification\'s own example)', `<!DOCTYPE html [<!ENTITY example "<p>An ampersand (&#38;#38;) may be escaped numerically (&#38;#38;#38;) or with a general entity (&amp;amp;).</p>">]>`, '&example;'],
    ['holds an element', '<!DOCTYPE html [<!ENTITY c "<img src=\'x.png\' onerror=\'alert(1)\'/>">]>', '<p>&c;</p>'],
  ])('leaves a file whose entity %s as it is, rather than read it as HTML', (_, doctype, body) => {
    expect(() => parseContent(page(body, doctype))).toThrow(/left as it is/);
  });

  it('leaves a file whose internal subset cannot be delimited as it is', () => {
    expect(() => parseContent(page('<p>Hello.</p>', '<!DOCTYPE html [ <!-- <img src="x.png" onerror="alert(1)"/> ]>'))).toThrow(/left as it is/);
  });

  it('leaves a file whose entities expand without end as it is, without expanding them', () => {
    const lol = Array.from({ length: 9 }, (_, k) => `<!ENTITY lol${k + 1} "${`&lol${k};`.repeat(10)}">`).join('');
    expect(() => parseContent(page('<p>&lol9;</p>', `<!DOCTYPE html [<!ENTITY lol0 "lol">${lol}]>`))).toThrow(/expand too far/);
    expect(() => parseContent(page('<p>&self;</p>', '<!DOCTYPE html [<!ENTITY self "x&self;">]>'))).toThrow(/nests too deeply/);
  });

  it('reads a chapter the book declares as HTML as HTML, as its reading system does', () => {
    const text = '<html><body><p>Hello &check;<?x > there ?></p></body></html>';
    expect(() => parseContent(text)).toThrow(/left as it is/);
    expect(parseContent(text, { declaredHtml: true }).html).toBe(true);
    expect(parseContent(`<!DOCTYPE html [<!ENTITY % p SYSTEM "p.dtd"> %p;]>${text}`, { declaredHtml: true }).html).toBe(true);
  });

  it('still reads a file that is not XML at all as HTML', () => {
    expect(parseContent(page('<p>Hello <br> there.</p>')).html).toBe(true);
  });

  it.each([
    ['a parameter entity reference', '<!DOCTYPE html [<!ENTITY % p SYSTEM "p.dtd"> %p; <!ENTITY u "about:blank">]>'],
    ['a notation declaration', '<!DOCTYPE html [<!NOTATION n SYSTEM "<!ENTITY u \'javascript:void(0)\'>"> <!ENTITY u "about:blank">]>'],
    ['an attribute-list declaration', '<!DOCTYPE html [<!ATTLIST a href CDATA "about:blank"> <!ENTITY u "about:blank">]>'],
    ['an element declaration', '<!DOCTYPE html [<!ELEMENT a ANY> <!ENTITY u "about:blank">]>'],
    ['a value with a %', '<!DOCTYPE html [<!ENTITY u "about:%blank">]>'],
  ])('leaves a file whose internal subset has %s as it is', (_, doctype) => {
    expect(() => parseContent(page('<p><a href="&u;">Hello.</a></p>', doctype))).toThrow(/left as it is/);
  });

  // A comment or processing instruction opened in one quoted value and closed in another is
  // two values to XML, not a comment: the declarations between them still count.
  it.each([
    ['comment', '<!DOCTYPE html [<!ENTITY a "<!--"> <!ENTITY u "about:blank"> <!ENTITY b "-->"> <!ENTITY u "javascript:void(0)">]>'],
    ['processing instruction', '<!DOCTYPE html [<!ENTITY a "<?"> <!ENTITY u "about:blank"> <!ENTITY b "?>"> <!ENTITY u "javascript:void(0)">]>'],
  ])('reads declarations between a %s opened and closed in two values, as XML does', (_, doctype) => {
    const { doc, html } = parseContent(page('<p><a href="&u;">Hello.</a></p>', doctype));
    expect(html).toBe(false);
    expect(doc.getElementsByTagName('a')[0]!.getAttribute('href')).toBe('about:blank');
  });

  it.each([
    ['an entity it does not know', page('<p>Hello &check;<?x > <img src="x.png" onerror="alert(1)"/> ?></p>')],
    ['a root outside the XHTML namespace', '<?xml version="1.0"?>\n<html><body><p>Hello.</p><![CDATA[ > <img src="x.png" onerror="alert(1)"/> ]]></body></html>'],
  ])('leaves well-formed XML with %s as it is, rather than read it as HTML', (_, text) => {
    expect(() => parseContent(text)).toThrow(/left as it is/);
  });

  it('finds the end of a doctype past quoted strings and an internal subset', () => {
    const { doc, html } = parseContent(page('<p>A&nbsp;b</p>', '<!DOCTYPE html SYSTEM "a>b.dtd" [ <!-- don\'t ] > --> <?x ]> ?> <!ENTITY x "]>"> ]>'));
    expect(html).toBe(false);
    expect(doc.doctype?.systemId).toBe('a>b.dtd');
    expect(doc.getElementsByTagName('p')[0]!.textContent).toBe('A\u00a0b');
  });
});

describe('readEpub', () => {
  it('reads a book from its bytes and hashes them', async () => {
    const bytes = new Uint8Array(book());
    const loaded = await readEpub(bytes, 'book.epub');
    expect(loaded.pkg.title).toBe('T');
    expect(loaded.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.sha256).toBe((await readEpub(new Uint8Array(bytes), 'again.epub')).sha256);
  });

  it('refuses a malformed package document, whichever way the parser reports it', async () => {
    const malformed = withOpf('<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest></package>');
    await expect(readEpub(malformed, 'book.epub')).rejects.toThrow(/content\.opf: the package document is not well-formed XML/);
    globalThis.DOMParser = ChromiumShapedDOMParser as unknown as typeof DOMParser;
    await expect(readEpub(malformed, 'book.epub')).rejects.toThrow(/content\.opf: the package document is not well-formed XML/);
  });
});
