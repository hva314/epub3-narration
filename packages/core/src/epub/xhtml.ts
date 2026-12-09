// A wrapped section document made ready to ship: an EPUB 3 DOCTYPE, the repairs a document that
// had to be read as HTML needs to come out as well-formed XHTML, a <head> with a <title>, and the
// read-along stylesheet. The document comes from the book's own text (createDocument), never from
// section.load(), which carries the reader's CSP meta. Then serialized, and checked by reading the
// result back the way a reading system would.
import { readableText, sentencesOf, speakable } from './sentences.ts';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const EPUB_NS = 'http://www.idpf.org/2007/ops';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/** An attribute name XML accepts (an ASCII approximation of the Name production, enough for books). */
const XML_NAME = /^[A-Za-z_][A-Za-z0-9._-]*$/;

function childNamed(el: Element, name: string): Element | null {
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.localName === name && c.namespaceURI === XHTML_NS) return c;
  }
  return null;
}

/** Repairs for a document read as HTML: what the XML serializer would otherwise write wrongly or not at all. */
function repairHtml(doc: Document): void {
  const all = Array.from(doc.getElementsByTagName('*'));
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.namespaceURI !== null) continue;
      const { name, value } = attr;
      if (name.startsWith('epub:') && XML_NAME.test(name.slice(5))) {
        el.removeAttributeNode(attr);
        el.setAttributeNS(EPUB_NS, name, value);
      } else if (name === 'xml:lang' || name === 'xml:space') {
        el.removeAttributeNode(attr);
        el.setAttributeNS(XML_NS, name, value);
      } else if (name === 'xmlns' || name.startsWith('xmlns:') || !XML_NAME.test(name)) {
        // the serializer declares namespaces itself; a prefix nothing declares is not XML
        el.removeAttributeNode(attr);
      }
    }
  }
  // Prefixed elements (Word's <o:p>) are elements in no namespace XML would accept: keep their content.
  for (const el of all) if (el.localName.includes(':')) el.replaceWith(...Array.from(el.childNodes));
  // A comment holding "--" is not XML.
  const walker = doc.createTreeWalker(doc, 0x80 /* SHOW_COMMENT */);
  const comments: Comment[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) comments.push(n as Comment);
  for (const c of comments) if (c.data.includes('--') || c.data.endsWith('-')) c.remove();
}

/**
 * Makes a section document ready to serialize as EPUB 3 XHTML: a plain `<!DOCTYPE html>`, the
 * HTML repairs, `<head><title>` when missing, an optional language, and, when `cssHref` is
 * given, a stylesheet link last in <head>. The CLI also uses it, without a stylesheet, to
 * upgrade the chapters of older EPUBs.
 */
export function prepareXhtml(doc: Document, o: { cssHref?: string; title: string; lang?: string; addDoctype?: boolean }): void {
  const doctype = doc.doctype;
  if (doctype) {
    if (doctype.name !== 'html' || doctype.publicId || doctype.systemId) {
      doctype.replaceWith(doc.implementation.createDocumentType('html', '', ''));
    }
  } else if (o.addDoctype) {
    doc.insertBefore(doc.implementation.createDocumentType('html', '', ''), doc.documentElement);
  }
  if (doc.contentType === 'text/html') repairHtml(doc);
  const root = doc.documentElement;
  const make = (name: string) => doc.createElementNS(XHTML_NS, name);
  if (o.lang) {
    if (!root.hasAttribute('lang')) root.setAttribute('lang', o.lang);
    if (!root.hasAttributeNS(XML_NS, 'lang')) root.setAttributeNS(XML_NS, 'xml:lang', o.lang);
  }
  let head = childNamed(root, 'head');
  if (!head) {
    head = make('head');
    root.insertBefore(head, root.firstChild);
  }
  if (!childNamed(head, 'title')) {
    const title = make('title');
    title.textContent = o.title.trim() || 'Untitled';
    head.insertBefore(title, head.firstChild);
  }
  if (o.cssHref) {
    const link = make('link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('type', 'text/css');
    link.setAttribute('href', o.cssHref);
    head.append(link);
  }
}

/**
 * An XML file of `doc`, starting with our own XML declaration. Chromium's serializer writes the
 * declaration a parsed document had (with its own encoding name); jsdom's writes none.
 */
export function xmlFile(doc: Document): string {
  const body = new XMLSerializer().serializeToString(doc).replace(/^<\?xml\s[^>]*\?>\s*/, '');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

export const serializeXhtml = xmlFile;

/** The labels of UTF-8 (WHATWG Encoding Standard). */
const UTF8_LABEL = /^(?:utf-?8|unicode-1-1-utf-8|unicode(?:11|20)utf8|x-unicode20utf8)$/i;

/**
 * Whether a content document's bytes are the text the reader read: UTF-8 (the reader decodes every
 * file as UTF-8 and puts U+FFFD where that fails), without NULs (UTF-16 decoded as UTF-8), and
 * declared as UTF-8 or not at all (another reading system reads the declared encoding). A section
 * that is not would be written back under a UTF-8 declaration with the characters the decoding
 * lost or read differently, which the self-check cannot see: it compares the same text.
 */
export function readsAsUtf8(bytes: Uint8Array): boolean {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (text.includes('\0')) return false;
  const declared = /^<\?xml\s[^>]*?\bencoding\s*=\s*(["'])(.*?)\1/.exec(text)?.[2]?.trim();
  return declared === undefined || UTF8_LABEL.test(declared);
}

/**
 * Whether `markup` is what the section should be: well-formed XHTML whose sentences are still
 * `pieces` (texts, in order), with each id of `spans` on exactly one element whose text is that
 * piece. Read back as a reading system reads the file, so a serializer quirk shows up here.
 */
export function selfCheck(markup: string, locale: string, pieces: readonly string[], spans: ReadonlyMap<string, string>): boolean {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
  } catch {
    return false;
  }
  if (doc.getElementsByTagNameNS('*', 'parsererror').length > 0) return false;
  if (doc.documentElement?.namespaceURI !== XHTML_NS) return false;
  const got = sentencesOf(doc, locale).sentences;
  if (got.length !== pieces.length || got.some((s, i) => s.text !== pieces[i])) return false;
  const byId = new Map<string, Element | null>(); // null: the id is on more than one element
  for (const el of Array.from(doc.querySelectorAll('[id]'))) {
    const id = el.getAttribute('id')!;
    if (spans.has(id)) byId.set(id, byId.has(id) ? null : el);
  }
  for (const [id, text] of spans) {
    const el = byId.get(id);
    if (!el || el.localName !== 'span' || speakable(readableText(el)) !== text) return false;
  }
  return true;
}
