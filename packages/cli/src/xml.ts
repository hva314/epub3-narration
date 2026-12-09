// XML and text helpers for the CLI: jsdom parsing, the DOM globals the shared read-along
// package expects, and decoding EPUB text by its BOM or XML declaration.

import { JSDOM } from 'jsdom';

export const XHTML_NS = 'http://www.w3.org/1999/xhtml';

/** Installs the DOM constructors the shared package calls at runtime. */
export function installDomGlobals(): void {
  if (typeof globalThis.DOMParser === 'function' && typeof globalThis.XMLSerializer === 'function') return;
  const window = new JSDOM('').window;
  globalThis.DOMParser = window.DOMParser;
  globalThis.XMLSerializer = window.XMLSerializer;
}

/** Parses XML (or XHTML); throws when it is not well-formed. */
export function parseXml(text: string, contentType = 'application/xml'): Document {
  return new JSDOM(text, { contentType }).window.document;
}

/** Parses a content document as XML, falling back to HTML as foliate does for malformed XHTML. */
export function parseContent(text: string): { doc: Document; html: boolean } {
  try {
    const doc = parseXml(text, 'application/xhtml+xml');
    if (!doc.querySelector('parsererror') && doc.documentElement?.namespaceURI) return { doc, html: false };
  } catch {
    // fall through: the source is HTML or has entities XML does not know
  }
  return { doc: parseXml(text, 'text/html'), html: true };
}

const XML_ENCODING = /^\s*<\?xml\s[^>]*?\bencoding\s*=\s*(["'])([^"']+)\1/;
const UTF8_BOM = [0xef, 0xbb, 0xbf];
const UTF16BE_BOM = [0xfe, 0xff];
const UTF16LE_BOM = [0xff, 0xfe];

/**
 * Decodes an EPUB XML or XHTML file: UTF-16 by its BOM, otherwise the encoding the XML
 * declaration names (UTF-8 when it names none). Unknown or malformed bytes fail with `what`.
 */
export function decodeText(bytes: Uint8Array, what: string): string {
  const b0 = bytes[0];
  const b1 = bytes[1];
  if (b0 === UTF16BE_BOM[0] && b1 === UTF16BE_BOM[1]) return decode(bytes.subarray(2), 'utf-16be', what);
  if (b0 === UTF16LE_BOM[0] && b1 === UTF16LE_BOM[1]) return decode(bytes.subarray(2), 'utf-16le', what);
  const start = b0 === UTF8_BOM[0] && b1 === UTF8_BOM[1] && bytes[2] === UTF8_BOM[2] ? 3 : 0;
  const head = new TextDecoder('latin1').decode(bytes.subarray(start, Math.min(bytes.length, start + 512)));
  const declared = XML_ENCODING.exec(head)?.[2]?.trim();
  try {
    return decode(bytes.subarray(start), declared ?? 'utf-8', what);
  } catch (error) {
    // Declared-but-unknown labels and a few old books with no declaration: windows-1252 is the
    // usual fallback and decodes every byte, so only use it when nothing was declared.
    if (declared === undefined) return decode(bytes.subarray(start), 'windows-1252', what);
    throw error;
  }
}

function decode(bytes: Uint8Array, label: string, what: string): string {
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${what}: the bytes are not valid ${label}`);
  }
}

/** Whether text is already UTF-8 with no NULs and declares UTF-8 (or declares nothing). */
export function isUtf8Text(text: string): boolean {
  if (text.includes('\0')) return false;
  const declared = XML_ENCODING.exec(text.slice(0, 512))?.[2]?.trim();
  return declared === undefined || /^(?:utf-?8|unicode-1-1-utf-8)$/i.test(declared);
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Escapes text content or an attribute value. */
export function escapeXml(value: string, attribute = false): string {
  let out = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (attribute) out = out.replace(/"/g, '&quot;');
  return out;
}

/** Decodes the five XML entities (for titles read back from DOM text, mostly). */
export function decodeEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (whole, name: string) => NAMED[name] ?? whole);
}

/** Text of the first child element with the local name `name` (any namespace), trimmed. */
export function childText(parent: Element | Document, name: string): string {
  const el = parent.getElementsByTagNameNS('*', name)[0];
  return (el?.textContent ?? '').trim();
}
