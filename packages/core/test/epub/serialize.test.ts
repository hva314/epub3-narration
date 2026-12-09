import { describe, expect, it } from 'vitest';
import { serializeXml, XmlSerializeError } from '../../src/epub/serialize.ts';

const XHTML = 'http://www.w3.org/1999/xhtml';
const EPUB = 'http://www.idpf.org/2007/ops';
const XMLNS = 'http://www.w3.org/2000/xmlns/';

const xml = (text: string): Document => new DOMParser().parseFromString(text, 'application/xml');
const html = (text: string): Document => new DOMParser().parseFromString(text, 'text/html');

describe('serializeXml', () => {
  it('writes ordinary documents as the DOM Parsing specification (and jsdom) does', () => {
    const documents = [
      '<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en"><head><title>T</title><link rel="stylesheet" href="a.css"/></head><body><!-- c --><p class="x">One &amp; two &lt; three &gt; four.<br/>Next</p><p></p><aside epub:type="footnote"><p>Note</p></aside></body></html>',
      '<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0"><body><seq epub:textref="c.xhtml"><par id="p1"><text src="c.xhtml#s1"/><audio src="a.mp3" clipBegin="0:00:00.000" clipEnd="0:00:01.500"/></par></seq></body></smil>',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><title>Box</title><use xlink:href="#r"/><style><![CDATA[ a > b {} ]]></style><?pi some data?></svg>',
    ];
    for (const text of documents) {
      const doc = xml(text);
      expect(serializeXml(doc)).toBe(new XMLSerializer().serializeToString(doc));
    }
  });

  it('keeps the prefix the document gave an element, where jsdom would pick another', () => {
    const both = 'xmlns:opf="http://www.idpf.org/2007/opf" xmlns="http://www.idpf.org/2007/opf"';
    // jsdom writes this root as <opf:package>; the book (and Chromium) have <package>.
    expect(serializeXml(xml(`<package ${both} version="3.0"><metadata/></package>`))).toBe(`<package ${both} version="3.0"><metadata/></package>`);
    expect(serializeXml(xml(`<opf:package ${both}><opf:metadata/></opf:package>`))).toBe(`<opf:package ${both}><opf:metadata/></opf:package>`);
  });

  it('declares what a document read as HTML needs: the XHTML namespace, and epub: where it is used', () => {
    const doc = html('<p>One<br>two</p>');
    doc.body.firstElementChild!.setAttributeNS(EPUB, 'epub:type', 'bridgehead');
    expect(serializeXml(doc.documentElement)).toBe(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head></head><body><p xmlns:epub="http://www.idpf.org/2007/ops" epub:type="bridgehead">One<br />two</p></body></html>',
    );
  });

  it('declares a namespace an added element needs, once, and undeclares the default for an element in none', () => {
    const doc = xml('<package xmlns="http://www.idpf.org/2007/opf"><metadata/></package>');
    const metadata = doc.documentElement.firstElementChild!;
    const title = doc.createElementNS('http://purl.org/dc/elements/1.1/', 'dc:title');
    title.append(doc.createElementNS('http://purl.org/dc/elements/1.1/', 'dc:inner'));
    metadata.append(title, doc.createElementNS(null, 'plain'));
    expect(serializeXml(doc)).toBe(
      '<package xmlns="http://www.idpf.org/2007/opf"><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:inner/></dc:title><plain xmlns=""/></metadata></package>',
    );
  });

  it('closes HTML void elements with " />", other empty XHTML elements with an end tag, and the rest with "/>"', () => {
    const doc = xml(`<div xmlns="${XHTML}"><br/><img src="a"/><p/><span></span><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg></div>`);
    expect(serializeXml(doc)).toBe(`<div xmlns="${XHTML}"><br /><img src="a" /><p></p><span></span><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg></div>`);
  });

  it('escapes text and attribute values so they read back the same', () => {
    const doc = xml('<r/>');
    doc.documentElement.setAttribute('a', 'quote " amp & lt < gt > tab \t nl \n cr \r');
    doc.documentElement.textContent = 'amp & lt < gt > quote " nl \n 😀';
    const written = serializeXml(doc);
    expect(written).toBe('<r a="quote &quot; amp &amp; lt &lt; gt &gt; tab &#x9; nl &#xA; cr &#xD;">amp &amp; lt &lt; gt &gt; quote " nl \n 😀</r>');
    const back = xml(written).documentElement;
    expect(back.getAttribute('a')).toBe(doc.documentElement.getAttribute('a'));
    expect(back.textContent).toBe(doc.documentElement.textContent);
  });

  it('writes doctypes with their identifiers, comments, processing instructions and CDATA as they are', () => {
    const doc = xml('<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><?style href="a"?><r><!--note--><![CDATA[<raw>]]></r>');
    expect(serializeXml(doc)).toBe('<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><?style href="a"?><r><!--note--><![CDATA[<raw>]]></r>');
    const system = document.implementation.createDocumentType('r', '', 'r.dtd');
    expect(serializeXml(system)).toBe('<!DOCTYPE r SYSTEM "r.dtd">');
  });

  it("writes a template element's content", () => {
    const doc = html('<template><p>inside</p></template>');
    expect(serializeXml(doc.head)).toBe(`<head xmlns="${XHTML}"><template><p>inside</p></template></head>`);
  });

  it('refuses namespaces it could only write by guessing', () => {
    const conflicting = xml('<r/>');
    const el = conflicting.createElementNS('urn:b', 'x');
    el.setAttributeNS(XMLNS, 'xmlns', 'urn:a');
    conflicting.documentElement.append(el);
    expect(() => serializeXml(conflicting)).toThrow(XmlSerializeError);

    const unprefixed = xml('<r/>');
    unprefixed.documentElement.setAttributeNS('urn:x', 'a', '1');
    expect(() => serializeXml(unprefixed)).toThrow('without a prefix');

    const literal = html('<p xmlns:o="urn:o">x</p>');
    expect(() => serializeXml(literal.body)).toThrow('not one');
  });

  it('reads back to a document it writes the same way', () => {
    const doc = html('<p epub:type="x" xml:lang="fr" title="a&quot;b">Un &amp; deux<br><o:p></o:p></p><svg><rect></rect></svg>');
    for (const el of Array.from(doc.querySelectorAll('[epub\\:type]'))) {
      el.setAttributeNS(EPUB, 'epub:type', el.getAttribute('epub:type')!);
      el.removeAttribute('epub:type');
    }
    doc.querySelector('o\\:p')?.remove();
    const once = serializeXml(doc.documentElement);
    expect(serializeXml(xml(once))).toBe(once);
  });
});
