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

  it("reads a name XHTML does not define as HTML in every engine, and keeps the book's own entity declarations", () => {
    expect(parseContent(page('<p>Done &check;</p>')).html).toBe(true);
    const own = parseContent(page('<p>&me;&nbsp;too</p>', `${XHTML11.slice(0, -1)} [ <!ENTITY me "Me"> ]>`));
    expect(own.html).toBe(false);
    expect(own.doc.getElementsByTagName('p')[0]!.textContent).toBe('Me\u00a0too');
    expect(own.doc.doctype?.publicId).toBe('-//W3C//DTD XHTML 1.1//EN');
  });

  it("expands the internal subset's entities itself, and reads external ones as nothing, as Chromium does", () => {
    const subset = `<!DOCTYPE html [
      <!ENTITY % remote SYSTEM "http://example.invalid/p.dtd"> %remote;
      <!ENTITY external SYSTEM "http://example.invalid/e.xml">
      <!ENTITY public PUBLIC "-//X//Y//EN" "http://example.invalid/f.xml">
      <!ENTITY inner "<em>B&#38;#38;</em>">
      <!ENTITY outer "a &inner; c">
      <!ENTITY nbsp "N">
      <!ENTITY outer "ignored: the first declaration binds">
    ]>`;
    const { doc, html } = parseContent(page('<p title="x&external;y">1&external;2&public;3 &outer; &nbsp;</p>', subset));
    expect(html).toBe(false);
    const p = doc.getElementsByTagName('p')[0]!;
    expect(p.getAttribute('title')).toBe('xy');
    expect(p.textContent).toBe('123 a B& c N');
    expect(p.getElementsByTagName('em')[0]!.textContent).toBe('B&');
  });

  it("reads the XML specification's entity example as the specification says", () => {
    const example = `<!DOCTYPE html [<!ENTITY example "<p>An ampersand (&#38;#38;) may be escaped numerically (&#38;#38;#38;) or with a general entity (&amp;amp;).</p>">]>`;
    const { doc, html } = parseContent(page('&example;', example));
    expect(html).toBe(false);
    expect(doc.getElementsByTagName('p')[0]!.textContent).toBe('An ampersand (&) may be escaped numerically (&#38;) or with a general entity (&amp;).');
  });

  it('reads a file whose entities expand without end as HTML, without expanding them', () => {
    const lol = Array.from({ length: 9 }, (_, k) => `<!ENTITY lol${k + 1} "${`&lol${k};`.repeat(10)}">`).join('');
    const bomb = parseContent(page('<p>&lol9;</p>', `<!DOCTYPE html [<!ENTITY lol0 "lol">${lol}]>`));
    expect(bomb.html).toBe(true);
    expect(bomb.doc.body.textContent!.length).toBeLessThan(5000);
    expect(parseContent(page('<p>&self;</p>', '<!DOCTYPE html [<!ENTITY self "x&self;">]>')).html).toBe(true);
  });

  it('finds the end of a doctype past quoted strings and an internal subset', () => {
    const { doc, html } = parseContent(page('<p>A&nbsp;b</p>', '<!DOCTYPE html SYSTEM "a>b.dtd" [ <!-- don\'t ] > --> <!ATTLIST p x CDATA "]>"> ]>'));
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
