import { describe, expect, it } from 'vitest';
import { sentencesOf } from '../../src/epub/sentences.ts';
import { wrapPieces } from '../../src/epub/wrap.ts';
import { prepareXhtml, readsAsUtf8, selfCheck, serializeXhtml } from '../../src/epub/xhtml.ts';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const EPUB_NS = 'http://www.idpf.org/2007/ops';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const OPTS = { cssHref: '../readalong/readalong.css', title: 'The Book' };

const asXhtml = (markup: string) => new DOMParser().parseFromString(markup, 'application/xhtml+xml');
const asHtml = (markup: string) => new DOMParser().parseFromString(markup, 'text/html');
const headOf = (doc: Document) => Array.from(doc.documentElement.children).find((c) => c.localName === 'head');

describe('preparing a section document', () => {
  it('swaps a DOCTYPE with public and system ids for the EPUB 3 one', () => {
    const doc = asXhtml(
      '<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">' +
        `<html xmlns="${XHTML_NS}"><head><title>t</title></head><body><p>Hi.</p></body></html>`,
    );
    prepareXhtml(doc, OPTS);
    expect([doc.doctype?.name, doc.doctype?.publicId, doc.doctype?.systemId]).toEqual(['html', '', '']);
    expect(serializeXhtml(doc).startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html><html')).toBe(true);
  });

  it('leaves a document without a DOCTYPE alone, and can add the EPUB 3 one when asked', () => {
    const none = asXhtml(`<html xmlns="${XHTML_NS}"><head><title>t</title></head><body/></html>`);
    prepareXhtml(none, OPTS);
    expect(none.doctype).toBeNull();
    const added = asXhtml(`<html xmlns="${XHTML_NS}"><head><title>t</title></head><body/></html>`);
    prepareXhtml(added, { ...OPTS, addDoctype: true });
    expect(added.doctype?.name).toBe('html');
    expect(added.doctype?.publicId).toBe('');
    const html5 = asXhtml(`<!DOCTYPE html><html xmlns="${XHTML_NS}"><head><title>t</title></head><body/></html>`);
    const doctype = html5.doctype;
    prepareXhtml(html5, OPTS);
    expect(html5.doctype).toBe(doctype);
  });

  it('links the stylesheet last in <head>, keeping what is there', () => {
    const doc = asXhtml(`<html xmlns="${XHTML_NS}"><head><title>Own</title><link rel="stylesheet" href="a.css"/></head><body/></html>`);
    prepareXhtml(doc, OPTS);
    const head = headOf(doc)!;
    expect(Array.from(head.children, (c) => [c.localName, c.namespaceURI, c.getAttribute('href')])).toEqual([
      ['title', XHTML_NS, null],
      ['link', XHTML_NS, 'a.css'],
      ['link', XHTML_NS, '../readalong/readalong.css'],
    ]);
    expect(Array.from(head.lastElementChild!.attributes, (a) => [a.name, a.value])).toEqual([
      ['rel', 'stylesheet'],
      ['type', 'text/css'],
      ['href', '../readalong/readalong.css'],
    ]);
    expect(head.firstElementChild!.textContent).toBe('Own');
  });

  it('gives a document without <head> one, with a title, before <body>', () => {
    const doc = asXhtml(`<html xmlns="${XHTML_NS}"><body><p>No head here.</p></body></html>`);
    prepareXhtml(doc, OPTS);
    expect(Array.from(doc.documentElement.children, (c) => c.localName)).toEqual(['head', 'body']);
    const head = headOf(doc)!;
    expect(Array.from(head.children, (c) => [c.localName, c.textContent])).toEqual([
      ['title', 'The Book'],
      ['link', ''],
    ]);
    expect(head.namespaceURI).toBe(XHTML_NS);
  });

  it('escapes the book’s title where it has to write one', () => {
    const doc = asXhtml(`<html xmlns="${XHTML_NS}"><body><p>x</p></body></html>`);
    prepareXhtml(doc, { ...OPTS, title: 'A <b> & "c" \'d\'' });
    const back = asXhtml(serializeXhtml(doc));
    expect(back.getElementsByTagNameNS('*', 'parsererror')).toHaveLength(0);
    expect(back.querySelector('title')!.textContent).toBe('A <b> & "c" \'d\'');
    expect(back.querySelectorAll('b')).toHaveLength(0);
  });

  it('gives a <head> without a title one', () => {
    const doc = asXhtml(`<html xmlns="${XHTML_NS}"><head><meta charset="utf-8"/></head><body/></html>`);
    prepareXhtml(doc, { ...OPTS, title: '  ' });
    expect(Array.from(headOf(doc)!.children, (c) => [c.localName, c.textContent])).toEqual([
      ['title', 'Untitled'],
      ['meta', ''],
      ['link', ''],
    ]);
  });

  it('repairs a document that was read as HTML', () => {
    const doc = asHtml(
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:o="urn:o">' +
        '<head><title>t</title></head><body>' +
        '<section epub:type="chapter" xml:lang="fr" xml:space="preserve"><p ibooks:x="1" data-a="b">One<o:p>two</o:p> three<br></p></section>' +
        '<!-- a -- comment --><!-- fine -->' +
        '</body></html>',
    );
    prepareXhtml(doc, OPTS);
    const section = doc.querySelector('section')!;
    expect(Array.from(section.attributes, (a) => [a.namespaceURI, a.localName, a.value])).toEqual([
      [EPUB_NS, 'type', 'chapter'],
      [XML_NS, 'lang', 'fr'],
      [XML_NS, 'space', 'preserve'],
    ]);
    expect(Array.from(doc.documentElement.attributes, (a) => a.name)).toEqual([]);
    const p = doc.querySelector('p')!;
    expect(Array.from(p.attributes, (a) => a.name)).toEqual(['data-a']);
    expect(Array.from(p.childNodes, (n) => n.nodeName)).toEqual(['#text', '#text', '#text', 'BR']);
    expect(p.textContent).toBe('Onetwo three');
    expect(Array.from(doc.body!.childNodes).filter((n) => n.nodeType === 8).map((n) => (n as Comment).data)).toEqual([' fine ']);
    // and the result is XHTML a reading system reads
    const back = asXhtml(serializeXhtml(doc));
    expect(back.getElementsByTagNameNS('*', 'parsererror')).toHaveLength(0);
    expect(back.querySelector('section')!.getAttributeNS(EPUB_NS, 'type')).toBe('chapter');
    expect(back.querySelector('section')!.getAttributeNS(XML_NS, 'lang')).toBe('fr');
  });

  it('does not touch the attributes of an XHTML document', () => {
    const doc = asXhtml(
      `<html xmlns="${XHTML_NS}" xmlns:epub="${EPUB_NS}"><head><title>t</title></head><body><p epub:type="x" xml:lang="en">a</p></body></html>`,
    );
    prepareXhtml(doc, OPTS);
    const p = doc.querySelector('p')!;
    expect(Array.from(p.attributes, (a) => [a.namespaceURI, a.localName])).toEqual([
      [EPUB_NS, 'type'],
      [XML_NS, 'lang'],
    ]);
  });
});

describe('the self-check of a shipped section', () => {
  function wrapped(body: string) {
    const doc = asXhtml(`<html xmlns="${XHTML_NS}"><head><title>t</title></head><body>${body}</body></html>`);
    const pieces = sentencesOf(doc, 'en').sentences;
    wrapPieces(doc, pieces.map((p, k) => ({ range: p.range, id: `fr-s${k + 1}` })));
    prepareXhtml(doc, OPTS);
    return { markup: serializeXhtml(doc), texts: pieces.map((p) => p.text), spans: new Map(pieces.map((p, k) => [`fr-s${k + 1}`, p.text])) };
  }

  it('passes a well-wrapped section', () => {
    const { markup, texts, spans } = wrapped('<p>One <em>two. Three</em> four.</p>');
    expect(selfCheck(markup, 'en', texts, spans)).toBe(true);
  });

  it('fails markup that is not well-formed', () => {
    const { markup, texts, spans } = wrapped('<p>One.</p>');
    expect(selfCheck(markup.replace('</p>', ''), 'en', texts, spans)).toBe(false);
  });

  it('fails when the sentences changed', () => {
    const { markup, texts, spans } = wrapped('<p>One. Two.</p>');
    expect(selfCheck(markup, 'en', [...texts, 'Three.'], spans)).toBe(false);
    expect(selfCheck(markup, 'en', ['One.', 'Two!'], spans)).toBe(false);
  });

  it('fails a span whose text is not its piece, or that is missing or doubled', () => {
    const { markup, texts, spans } = wrapped('<p>One. Two.</p>');
    expect(selfCheck(markup, 'en', texts, new Map([...spans, ['fr-s1', 'Two.']]))).toBe(false);
    expect(selfCheck(markup, 'en', texts, new Map([...spans, ['fr-s9', 'One.']]))).toBe(false);
    expect(selfCheck(markup.replace('id="fr-s2"', 'id="fr-s1"'), 'en', texts, spans)).toBe(false);
  });
});

describe('whether a section reads as UTF-8', () => {
  const utf8 = (text: string) => new TextEncoder().encode(text);
  /** One byte per character, as windows-1252 or ISO-8859-1 store them. */
  const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const utf16le = (text: string, bom: boolean) => {
    const out = new Uint8Array((bom ? 2 : 0) + text.length * 2);
    if (bom) out.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) out[(bom ? 2 : 0) + i * 2] = text.charCodeAt(i);
    return out;
  };
  const body = '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Caf\u00e9 \u201cnoir.\u201d</p></body></html>';
  const ascii = '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Caf&#233; noir.</p></body></html>';

  it('UTF-8, declared as such, under another name of UTF-8, or not at all, with or without a byte order mark', () => {
    expect(readsAsUtf8(utf8(`<?xml version="1.0" encoding="UTF-8"?>${body}`))).toBe(true);
    expect(readsAsUtf8(utf8(`<?xml version='1.0' encoding='utf8'?>${body}`))).toBe(true);
    expect(readsAsUtf8(utf8(`<?xml version="1.0"?>${body}`))).toBe(true);
    expect(readsAsUtf8(utf8(body))).toBe(true);
    expect(readsAsUtf8(utf8(`\ufeff<?xml version="1.0" encoding="utf-8"?>${body}`))).toBe(true);
  });

  it('a replacement character the file really holds', () => {
    expect(readsAsUtf8(utf8(`<?xml version="1.0" encoding="utf-8"?><p>Lost \ufffd here.</p>`))).toBe(true);
  });

  it('not bytes that are not UTF-8: windows-1252 text, UTF-16 with a byte order mark', () => {
    expect(readsAsUtf8(latin('<?xml version="1.0" encoding="windows-1252"?><p>She said \x93Caf\xe9,\x94 and left.</p>'))).toBe(false);
    expect(readsAsUtf8(latin('<p>Caf\xe9 with no declaration.</p>'))).toBe(false);
    expect(readsAsUtf8(utf16le(`<?xml version="1.0" encoding="UTF-16"?>${ascii}`, true))).toBe(false);
  });

  it('not UTF-16 without a byte order mark, whose ASCII decodes as UTF-8 with NULs', () => {
    expect(readsAsUtf8(utf16le(`<?xml version="1.0" encoding="UTF-16"?>${ascii}`, false))).toBe(false);
  });

  it('not UTF-8 bytes under another declared encoding, which other reading systems read differently', () => {
    // C3 A9: é in UTF-8, Ã© in ISO-8859-1
    expect(readsAsUtf8(utf8(`<?xml version="1.0" encoding="ISO-8859-1"?>${body}`))).toBe(false);
  });

  it('not even ASCII under another declared encoding (UTF-7 is ASCII bytes too)', () => {
    expect(readsAsUtf8(utf8(`<?xml version="1.0" encoding="iso-8859-1"?>${ascii}`))).toBe(false);
    expect(readsAsUtf8(utf8(`<?xml version="1.0" encoding="UTF-7"?><p>Caf+AOk-.</p>`))).toBe(false);
  });
});
