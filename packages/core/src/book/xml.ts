// XML and text helpers: parsing with the DOMParser the platform provides (a browser's, or
// jsdom's in Node), and decoding EPUB text by its BOM or XML declaration.

export const XHTML_NS = 'http://www.w3.org/1999/xhtml';

/**
 * Parses XML (or XHTML); throws when it is not well-formed. DOMParser does not throw: browsers
 * and jsdom return a document holding a <parsererror> element instead, so that is the test.
 */
export function parseXml(text: string, contentType: DOMParserSupportedType = 'application/xml'): Document {
  const doc = new DOMParser().parseFromString(text, contentType);
  const error = doc.getElementsByTagNameNS('*', 'parsererror')[0];
  if (error) throw new Error(`not well-formed XML: ${(error.textContent ?? '').trim().split('\n')[0] ?? ''}`.trim());
  return doc;
}

/**
 * The named character references the XHTML 1.x DTDs define (less XML's own five), as hex code
 * points. The values are HTML5's, which Chromium and Firefox both use: they differ from
 * XHTML 1.x only for lang and rang.
 */
const XHTML_ENTITIES: ReadonlyMap<string, string> = (() => {
  const words = `
  AElig c6 Aacute c1 Acirc c2 Agrave c0 Alpha 391 Aring c5 Atilde c3 Auml c4 Beta 392 Ccedil c7 Chi 3a7 Dagger
  2021 Delta 394 ETH d0 Eacute c9 Ecirc ca Egrave c8 Epsilon 395 Eta 397 Euml cb Gamma 393 Iacute cd Icirc ce
  Igrave cc Iota 399 Iuml cf Kappa 39a Lambda 39b Mu 39c Ntilde d1 Nu 39d OElig 152 Oacute d3 Ocirc d4 Ograve
  d2 Omega 3a9 Omicron 39f Oslash d8 Otilde d5 Ouml d6 Phi 3a6 Pi 3a0 Prime 2033 Psi 3a8 Rho 3a1 Scaron 160
  Sigma 3a3 THORN de Tau 3a4 Theta 398 Uacute da Ucirc db Ugrave d9 Upsilon 3a5 Uuml dc Xi 39e Yacute dd Yuml
  178 Zeta 396 aacute e1 acirc e2 acute b4 aelig e6 agrave e0 alefsym 2135 alpha 3b1 and 2227 ang 2220 aring
  e5 asymp 2248 atilde e3 auml e4 bdquo 201e beta 3b2 brvbar a6 bull 2022 cap 2229 ccedil e7 cedil b8 cent a2
  chi 3c7 circ 2c6 clubs 2663 cong 2245 copy a9 crarr 21b5 cup 222a curren a4 dArr 21d3 dagger 2020 darr 2193
  deg b0 delta 3b4 diams 2666 divide f7 eacute e9 ecirc ea egrave e8 empty 2205 emsp 2003 ensp 2002 epsilon
  3b5 equiv 2261 eta 3b7 eth f0 euml eb euro 20ac exist 2203 fnof 192 forall 2200 frac12 bd frac14 bc frac34
  be frasl 2044 gamma 3b3 ge 2265 hArr 21d4 harr 2194 hearts 2665 hellip 2026 iacute ed icirc ee iexcl a1
  igrave ec image 2111 infin 221e int 222b iota 3b9 iquest bf isin 2208 iuml ef kappa 3ba lArr 21d0 lambda 3bb
  lang 27e8 laquo ab larr 2190 lceil 2308 ldquo 201c le 2264 lfloor 230a lowast 2217 loz 25ca lrm 200e lsaquo
  2039 lsquo 2018 macr af mdash 2014 micro b5 middot b7 minus 2212 mu 3bc nabla 2207 nbsp a0 ndash 2013 ne
  2260 ni 220b not ac notin 2209 nsub 2284 ntilde f1 nu 3bd oacute f3 ocirc f4 oelig 153 ograve f2 oline 203e
  omega 3c9 omicron 3bf oplus 2295 or 2228 ordf aa ordm ba oslash f8 otilde f5 otimes 2297 ouml f6 para b6
  part 2202 permil 2030 perp 22a5 phi 3c6 pi 3c0 piv 3d6 plusmn b1 pound a3 prime 2032 prod 220f prop 221d psi
  3c8 rArr 21d2 radic 221a rang 27e9 raquo bb rarr 2192 rceil 2309 rdquo 201d real 211c reg ae rfloor 230b rho
  3c1 rlm 200f rsaquo 203a rsquo 2019 sbquo 201a scaron 161 sdot 22c5 sect a7 shy ad sigma 3c3 sigmaf 3c2 sim
  223c spades 2660 sub 2282 sube 2286 sum 2211 sup 2283 sup1 b9 sup2 b2 sup3 b3 supe 2287 szlig df tau 3c4
  there4 2234 theta 3b8 thetasym 3d1 thinsp 2009 thorn fe tilde 2dc times d7 trade 2122 uArr 21d1 uacute fa
  uarr 2191 ucirc fb ugrave f9 uml a8 upsih 3d2 upsilon 3c5 uuml fc weierp 2118 xi 3be yacute fd yen a5 yuml
  ff zeta 3b6 zwj 200d zwnj 200c
  `.trim().split(/\s+/);
  const map = new Map<string, string>();
  for (let i = 0; i < words.length; i += 2) map.set(words[i]!, `&#x${words[i + 1]!};`);
  return map;
})();

interface Doctype {
  name: string;
  publicId: string;
  systemId: string;
}

const DOCTYPE_IDS = /^<!DOCTYPE\s+([^\s[>]+)(?:\s+(?:PUBLIC\s+(?:"([^"]*)"|'([^']*)')(?:\s+(?:"([^"]*)"|'([^']*)'))?|SYSTEM\s+(?:"([^"]*)"|'([^']*)')))?/;

/**
 * The extent of the declaration starting at `from` (`<!DOCTYPE`): where it ends, after its `>`,
 * and its internal subset (`[...]`, or ''), past quoted strings and comments.
 */
function doctypeExtent(text: string, from: number): { end: number; subset: string } | null {
  let open = -1;
  let subset = '';
  for (let i = from + 9; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1);
      if (close < 0) return null;
      i = close;
    } else if (open >= 0 && !subset && text.startsWith('<!--', i)) {
      const close = text.indexOf('-->', i + 4);
      if (close < 0) return null;
      i = close + 2;
    } else if (c === '[' && open < 0) open = i;
    else if (c === ']' && open >= 0 && !subset) subset = text.slice(open, i + 1);
    else if (c === '>' && (open < 0 || subset)) return { end: i + 1, subset };
  }
  return null;
}

/** XML's own five references, which every parser knows. */
const PREDEFINED = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
/** How deep entity references may nest, and how many characters they may add to one document. */
const MAX_ENTITY_DEPTH = 16;
const MAX_ENTITY_CHARS = 1 << 20;

const ENTITY_DECLARATION =
  /<!ENTITY\s+(%\s+)?([^\s"'>%;]+)\s+(?:"([^"]*)"|'([^']*)'|(?:SYSTEM|PUBLIC)(?:\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))*)\s*>/g;

/**
 * The general entities an internal subset declares: an internal one by its replacement text
 * (character references in it expanded, as XML does when it reads the declaration), an external
 * one as nothing, since no engine here may fetch it (Chromium reads such a file that way; Firefox
 * and jsdom refused it). The first declaration of a name binds. Parameter entities, and every
 * other declaration, are dropped.
 */
function declaredEntities(subset: string): Map<string, string> {
  const declared = new Map<string, string>();
  for (const m of subset.replace(/<!--[\s\S]*?-->/g, '').matchAll(ENTITY_DECLARATION)) {
    const name = m[2]!;
    if (m[1] || declared.has(name)) continue;
    const literal = m[3] ?? m[4];
    const text = (literal ?? '').replace(/&#(x[0-9a-fA-F]+|[0-9]+);/g, (_, n: string) => String.fromCodePoint(n.startsWith('x') ? parseInt(n.slice(1), 16) : parseInt(n, 10)));
    declared.set(name, text);
  }
  return declared;
}

interface Entities {
  declared: Map<string, string>;
  /** Characters entity references may still add. */
  budget: number;
}

/**
 * The text an XML parser should see, the same in every engine: no DTD left for an engine to read
 * its own way. Browsers resolve the XHTML names for a file that cites an XHTML DTD and jsdom
 * resolves none (Node read such a chapter as HTML, where `<a id="x"/>` opens an element that
 * swallows the paragraph), and engines disagree about entities they cannot load. So core
 * resolves references itself: an entity the book's internal subset declares by its replacement
 * text, an XHTML name by a numeric reference, and the document type keeps only its name.
 * Comments, CDATA and processing instructions are copied as they are. Throws when entities nest
 * too deeply or expand too far (an "entity expansion" bomb), so the file is read as HTML.
 */
function forXmlParser(text: string, entities: Entities = { declared: new Map(), budget: MAX_ENTITY_CHARS }, depth = 0): { text: string; doctype: Doctype | null } {
  let out = '';
  let doctype: Doctype | null = null;
  let copied = 0;
  let i = 0;
  const skipTo = (close: string, from: number): number => {
    const end = text.indexOf(close, from);
    return end < 0 ? text.length : end + close.length;
  };
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    const amp = text.indexOf('&', i);
    if (lt < 0 && amp < 0) break;
    if (amp >= 0 && (lt < 0 || amp < lt)) {
      i = amp + 1;
      const ref = /^&([A-Za-z_][\w.-]*);/.exec(text.slice(amp, amp + 80));
      if (!ref || PREDEFINED.has(ref[1]!)) continue;
      const name = ref[1]!;
      let replacement: string | undefined;
      const declared = entities.declared.get(name);
      if (declared !== undefined) {
        if (depth >= MAX_ENTITY_DEPTH) throw new Error(`the entity ${name} nests too deeply`);
        replacement = forXmlParser(declared, entities, depth + 1).text;
        entities.budget -= replacement.length;
        if (entities.budget < 0) throw new Error('entities expand too far');
      } else replacement = XHTML_ENTITIES.get(name);
      if (replacement === undefined) continue;
      out += text.slice(copied, amp) + replacement;
      copied = i = amp + ref[0].length;
    } else if (text.startsWith('<!--', lt)) i = skipTo('-->', lt + 4);
    else if (text.startsWith('<![CDATA[', lt)) i = skipTo(']]>', lt + 9);
    else if (text.startsWith('<?', lt)) i = skipTo('?>', lt + 2);
    else if (depth === 0 && !doctype && text.startsWith('<!DOCTYPE', lt)) {
      const extent = doctypeExtent(text, lt);
      const ids = extent && DOCTYPE_IDS.exec(text.slice(lt, extent.end));
      if (!extent || !ids) break;
      doctype = { name: ids[1]!, publicId: ids[2] ?? ids[3] ?? '', systemId: ids[4] ?? ids[5] ?? ids[6] ?? ids[7] ?? '' };
      entities.declared = declaredEntities(extent.subset);
      out += `${text.slice(copied, lt)}<!DOCTYPE ${doctype.name}>`;
      copied = i = extent.end;
    } else i = lt + 1;
  }
  return { text: out + text.slice(copied), doctype };
}

/** Parses a content document as XML, falling back to HTML as foliate does for malformed XHTML. */
export function parseContent(text: string): { doc: Document; html: boolean } {
  try {
    const prepared = forXmlParser(text);
    const doc = parseXml(prepared.text, 'application/xhtml+xml');
    if (doc.documentElement?.namespaceURI) {
      // The document keeps the doctype it cited, for the checks that look at it.
      const { doctype } = prepared;
      if (doctype && doc.doctype && (doctype.publicId || doctype.systemId)) {
        doc.doctype.replaceWith(doc.implementation.createDocumentType(doctype.name, doctype.publicId, doctype.systemId));
      }
      return { doc, html: false };
    }
  } catch {
    // fall through: the source is HTML or has entities XML does not know
  }
  return { doc: new DOMParser().parseFromString(text, 'text/html'), html: true };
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
