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
