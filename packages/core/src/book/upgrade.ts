// Brings a text EPUB to EPUB 3 before it gets Media Overlays: version 3, a nav document (from
// the NCX when there is one), required metadata, and content documents normalized to UTF-8
// XHTML. EPUB 3 books are left alone unless a document needs repair. The result is the source
// the shared read-along builder reads, plus the replacements/additions/removals the packaging
// step must apply around the generated overlay files.
import { relativeHref, prepareXhtml, serializeXhtml, type ReadAlongBuildSection, type ReadAlongBuildSource } from '../index.ts';
import type { LoadedEpub, OpfItem, OpfPackage } from './epub.ts';
import { resolveEntry } from './epub.ts';
import { decodeText, escapeXml, isUtf8Text, parseContent, parseXml } from './xml.ts';

const DC_NS = 'http://purl.org/dc/elements/1.1/';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const XHTML_TYPE = 'application/xhtml+xml';
const NCX_TYPE = 'application/x-dtbncx+xml';
const SMIL_TYPE = 'application/smil+xml';
const ENCRYPTION_TYPE = 'http://www.w3.org/2001/04/xmlenc#';
const OPS_NS = 'http://www.idpf.org/2007/ops';

export interface UpgradeOptions {
  /** dcterms:modified to write, and the timestamp the packaging uses. */
  modified: string;
  /** Language for metadata and the nav document; `auto` or empty means the book's, else `en`. */
  lang?: string;
  /** Locale for sentence segmentation; defaults to the language. */
  locale?: string;
}

export interface UpgradedBook {
  source: ReadAlongBuildSource;
  /** Original text entries replaced by normalized XHTML. */
  baseReplacements: Map<string, string>;
  /** Entries added before the build (the nav document). */
  baseAdditions: Map<string, string>;
  /** Original entries left out (the NCX). */
  removed: Set<string>;
  /** The upgraded package document and its items, for reporting. */
  pkg: OpfPackage;
  /** What the upgrader changed, in plain words. */
  changes: string[];
  /** Non-fatal problems: a chapter that could not be converted, a missing title, and so on. */
  warnings: string[];
}

const attr = (el: Element | null, name: string): string => el?.getAttribute(name) ?? '';

function children(parent: Element, name: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === name);
}

function child(parent: Element, name: string): Element | null {
  return Array.from(parent.children).find((element) => element.localName === name) ?? null;
}

function textEntry(item: OpfItem): boolean {
  const type = item.mediaType.split(';')[0]!.trim().toLowerCase();
  return type === XHTML_TYPE || type === 'text/html';
}

function baseType(type: string): string {
  return type.split(';')[0]!.trim().toLowerCase();
}

function fileNameTitle(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const stem = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return stem.length > 0 ? stem : 'Untitled';
}

function deterministicIdentifier(sha256: string): string {
  const h = sha256.padEnd(32, '0').slice(0, 32);
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A document's title, or the book title when it has none. */
function titleOf(doc: Document, fallback: string): string {
  const own = doc.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim();
  if (own) return own;
  for (const name of ['h1', 'h2', 'h3']) {
    const heading = doc.getElementsByTagNameNS('*', name)[0]?.textContent?.replace(/\s+/g, ' ').trim();
    if (heading) return heading.slice(0, 300);
  }
  return fallback;
}

/** Whether a document carries anything other than a plain HTML5 doctype. */
function needsDoctypeFix(doc: Document): boolean {
  const doctype = doc.doctype;
  return !doctype || doctype.name !== 'html' || doctype.publicId !== '' || doctype.systemId !== '';
}

interface NavNode {
  label: string;
  entry: string;
  fragment: string;
  children: NavNode[];
}

function navTitleOf(entry: string, files: ReadonlyMap<string, Uint8Array>, replacements: ReadonlyMap<string, string>, fallback: string): string {
  const text = replacements.get(entry) ?? (files.get(entry) ? decodeText(files.get(entry)!, entry) : null);
  if (!text) return fallback;
  try {
    const parsed = parseContent(text);
    return titleOf(parsed.doc, fallback);
  } catch {
    return fallback;
  }
}

function ncxNodes(loaded: LoadedEpub, ncxEntry: string): NavNode[] {
  const bytes = loaded.files.get(ncxEntry);
  if (!bytes) return [];
  let doc: Document;
  try {
    doc = parseXml(decodeText(bytes, ncxEntry));
  } catch {
    return [];
  }
  const maps = doc.getElementsByTagNameNS('*', 'navMap');
  const root = maps[0];
  if (!root) return [];

  const walk = (parent: Element): NavNode[] =>
    children(parent, 'navPoint')
      .map((point): NavNode | null => {
        const src = attr(child(point, 'content'), 'src');
        const hash = src.indexOf('#');
        const path = hash < 0 ? src : src.slice(0, hash);
        const fragment = hash < 0 ? '' : src.slice(hash + 1);
        const target = path.length > 0 ? resolveEntry(ncxEntry, path) : null;
        if (!target || !loaded.files.has(target)) return null;
        const label = child(point, 'navLabel')?.getElementsByTagNameNS('*', 'text')[0]?.textContent?.trim() || target.slice(target.lastIndexOf('/') + 1);
        return { label: label.slice(0, 300), entry: target, fragment, children: walk(point) };
      })
      .filter((node): node is NavNode => node !== null);
  return walk(root);
}

function spineNodes(loaded: LoadedEpub, items: ReadonlyMap<string, OpfItem>): NavNode[] {
  const out: NavNode[] = [];
  for (const [index, idref] of loaded.pkg.spine.entries()) {
    const item = items.get(idref);
    if (!item?.entry || !textEntry(item)) continue;
    const fallback = `Section ${index + 1}`;
    out.push({ label: navTitleOf(item.entry, loaded.files, new Map(), fallback), entry: item.entry, fragment: '', children: [] });
  }
  return out;
}

function navList(nodes: readonly NavNode[], navEntry: string): string {
  const items = nodes
    .map((node) => {
      const href = escapeXml(relativeHref(navEntry, node.entry, node.fragment || undefined), true);
      const nested = node.children.length > 0 ? `\n${navList(node.children, navEntry)}\n` : '';
      return `<li><a href="${href}">${escapeXml(node.label)}</a>${nested}</li>`;
    })
    .join('\n');
  return `<ol>\n${items}\n</ol>`;
}

function navDocument(nodes: readonly NavNode[], navEntry: string, lang: string): string {
  const l = escapeXml(lang, true);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n` +
    `<html xmlns="${XHTML_NS}" xmlns:epub="${OPS_NS}" lang="${l}" xml:lang="${l}">\n` +
    `<head><title>Contents</title></head>\n<body>\n<nav epub:type="toc" id="toc">\n<h1>Contents</h1>\n` +
    `${navList(nodes, navEntry)}\n</nav>\n</body>\n</html>\n`
  );
}

function encryptsBookContent(loaded: LoadedEpub): string | null {
  const bytes = loaded.files.get('META-INF/encryption.xml');
  if (!bytes) return null;
  let doc: Document;
  try {
    doc = parseXml(decodeText(bytes, 'META-INF/encryption.xml'));
  } catch {
    return 'META-INF/encryption.xml is not well-formed';
  }
  const textOrAudio = new Set(
    loaded.pkg.items.filter((item) => item.entry && (baseType(item.mediaType).startsWith('text/') || baseType(item.mediaType).startsWith('audio/') || baseType(item.mediaType) === XHTML_TYPE || baseType(item.mediaType) === SMIL_TYPE)).map((item) => item.entry!),
  );
  for (const ref of Array.from(doc.getElementsByTagNameNS(ENCRYPTION_TYPE, 'CipherReference'))) {
    const uri = ref.getAttribute('URI');
    if (!uri) continue;
    const target = resolveEntry('', uri);
    if (target && textOrAudio.has(target)) return `${target} is encrypted`;
  }
  return null;
}

function displayOptionsFixed(loaded: LoadedEpub): boolean {
  for (const name of ['META-INF/com.apple.ibooks.display-options.xml', 'META-INF/com.kobobooks.display-options.xml']) {
    const bytes = loaded.files.get(name);
    if (!bytes) continue;
    let doc: Document;
    try {
      doc = parseXml(decodeText(bytes, name));
    } catch {
      continue;
    }
    for (const option of Array.from(doc.getElementsByTagNameNS('*', 'option'))) {
      if (option.getAttribute('name')?.toLowerCase() === 'fixed-layout' && (option.textContent ?? '').trim().toLowerCase() === 'true') return true;
    }
  }
  return false;
}

/** Adds elements to a package document, with the document's own namespace prefix. */
function editor(doc: Document) {
  const root = doc.documentElement;
  const ns = root.namespaceURI;
  const qname = (local: string) => (root.prefix ? `${root.prefix}:${local}` : local);
  const create = (local: string, attrs: Record<string, string>, text?: string) => {
    const el = doc.createElementNS(ns, qname(local));
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const metadata = child(root, 'metadata');
  const manifest = child(root, 'manifest');
  const spine = child(root, 'spine');
  if (!metadata || !manifest || !spine) throw new Error('the package document has no metadata, manifest or spine');
  return { root, create, metadata, manifest, spine };
}

/**
 * Upgrades and normalizes `loaded`. Throws with a plain reason when the book cannot be turned
 * into an EPUB 3 text book; warnings are non-fatal repairs.
 */
export function upgradeEpub(loaded: LoadedEpub, options: UpgradeOptions): UpgradedBook {
  if (loaded.pkg.items.some((item) => item.mediaOverlay !== null || baseType(item.mediaType) === SMIL_TYPE)) {
    throw new Error('this book already has Media Overlays; only a plain text EPUB can be given narration');
  }
  if (loaded.pkg.fixedLayout || displayOptionsFixed(loaded)) {
    throw new Error('this book has a fixed page layout, which read-along does not support');
  }
  const encrypted = encryptsBookContent(loaded);
  if (encrypted) throw new Error(`this book is encrypted (${encrypted}); DRM-protected books are not supported`);

  const changes: string[] = [];
  const warnings: string[] = [];
  const epub3 = /^3(\.|$)/.test(loaded.pkg.version);
  if (!epub3) changes.push(`upgraded EPUB ${loaded.pkg.version || '2'} to EPUB 3`);
  const doc = loaded.pkg.doc.cloneNode(true) as Document;
  const { root, create, metadata, manifest, spine } = editor(doc);
  if (!epub3) root.setAttribute('version', '3.0');

  // The manifest items, by id, with the media types we are about to write.
  const items = new Map<string, OpfItem>(loaded.pkg.items.map((item) => [item.id, { ...item }]));
  const manifestElements = new Map<string, Element>();
  for (const el of children(manifest, 'item')) manifestElements.set(attr(el, 'id'), el);

  // Normalize every text document that could make the EPUB 3 invalid, and (for EPUB 2) every
  // text document, so an old doctype, text/html media type or legacy encoding cannot survive.
  const replacements = new Map<string, string>();
  // A file is read as HTML only when every manifest item that names it says text/html: listed
  // twice, once as XHTML, it is read as XHTML, as a reading system opening that item reads it.
  const htmlItems = new Set<string>();
  const otherItems = new Set<string>();
  for (const item of loaded.pkg.items) if (item.entry) (baseType(item.mediaType) === 'text/html' ? htmlItems : otherItems).add(item.entry);
  const declaredHtml = (entry: string): boolean => htmlItems.has(entry) && !otherItems.has(entry);
  for (const item of items.values()) {
    if (!item.entry || !textEntry(item)) continue;
    const bytes = loaded.files.get(item.entry);
    if (!bytes) {
      warnings.push(`${item.entry}: listed in the manifest but missing from the zip`);
      continue;
    }
    let original: string;
    try {
      original = decodeText(bytes, item.entry);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    let parsed: { doc: Document; html: boolean };
    try {
      parsed = parseContent(original, { declaredHtml: declaredHtml(item.entry) });
    } catch (error) {
      warnings.push(`${item.entry}: could not be read as XHTML or HTML (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    const normalize = !epub3 || baseType(item.mediaType) === 'text/html' || !isUtf8Text(original) || parsed.html || needsDoctypeFix(parsed.doc);
    if (!normalize) continue;
    try {
      prepareXhtml(parsed.doc, { title: titleOf(parsed.doc, loaded.pkg.title || fileNameTitle(loaded.path)), addDoctype: true, ...(options.locale ? { lang: options.locale } : {}) });
      replacements.set(item.entry, serializeXhtml(parsed.doc));
    } catch (error) {
      warnings.push(`${item.entry}: could not be converted to XHTML (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    if (baseType(item.mediaType) !== XHTML_TYPE) {
      item.mediaType = XHTML_TYPE;
      const el = manifestElements.get(item.id);
      if (el) el.setAttribute('media-type', XHTML_TYPE);
      changes.push(`${item.entry}: ${baseType(loaded.pkg.items.find((old) => old.id === item.id)?.mediaType ?? 'text/html')} → ${XHTML_TYPE}`);
    }
  }

  // Required metadata. EPUB 3 wants a title, a language and an identifier; a missing one is
  // repaired rather than making the reader open a book no tool can export.
  const title = loaded.pkg.title || fileNameTitle(loaded.path);
  const titleEl = doc.getElementsByTagNameNS(DC_NS, 'title')[0];
  if (!loaded.pkg.title) {
    warnings.push(`the book had no dc:title; using “${title}” from its file name`);
    if (titleEl) titleEl.textContent = title;
    else {
      const el = doc.createElementNS(DC_NS, 'dc:title');
      el.textContent = title;
      metadata.append(el);
    }
  }
  const language = loaded.pkg.language || (options.lang && options.lang !== 'auto' ? options.lang : 'en');
  const languageEl = doc.getElementsByTagNameNS(DC_NS, 'language')[0];
  if (!loaded.pkg.language) {
    warnings.push(`the book had no dc:language; using ${language}`);
    if (languageEl) languageEl.textContent = language;
    else {
      const el = doc.createElementNS(DC_NS, 'dc:language');
      el.textContent = language;
      metadata.append(el);
    }
  }
  let identifier = loaded.pkg.identifier;
  if (!identifier) {
    identifier = deterministicIdentifier(loaded.sha256);
    warnings.push('the book had no dc:identifier; generated one from its SHA-256');
  }
  const firstIdentifier = Array.from(doc.getElementsByTagNameNS(DC_NS, 'identifier'))[0];
  if (!firstIdentifier) {
    const el = doc.createElementNS(DC_NS, 'dc:identifier');
    el.setAttribute('id', 'uid');
    el.textContent = identifier;
    metadata.append(el);
  } else {
    if (!firstIdentifier.getAttribute('id')) firstIdentifier.setAttribute('id', 'uid');
    if (!(firstIdentifier.textContent ?? '').trim()) firstIdentifier.textContent = identifier;
  }
  const unique = root.getAttribute('unique-identifier');
  const uniqueOk = unique && doc.getElementById(unique);
  if (!uniqueOk) {
    const target = firstIdentifier?.getAttribute('id') || 'uid';
    root.setAttribute('unique-identifier', target);
    if (!firstIdentifier?.getAttribute('id')) firstIdentifier?.setAttribute('id', target);
  }
  let modifiedMeta = Array.from(metadata.getElementsByTagNameNS('*', 'meta')).find((m) => m.getAttribute('property') === 'dcterms:modified' && !m.hasAttribute('refines'));
  if (!modifiedMeta) {
    modifiedMeta = create('meta', { property: 'dcterms:modified' }, options.modified);
    metadata.append(modifiedMeta);
  } else {
    modifiedMeta.textContent = options.modified;
  }

  // A nav document. EPUB 3 books that already have one keep it; EPUB 2 (and EPUB 3 books
  // missing one) get one generated from the NCX, or from the spine when there is no NCX.
  const existingNav = Array.from(items.values()).find((item) => item.properties.split(/\s+/).includes('nav') && item.entry && loaded.files.has(item.entry));
  const additions = new Map<string, string>();
  const removed = new Set<string>();
  if (!existingNav) {
    const ncxItem = Array.from(items.values()).find((item) => baseType(item.mediaType) === NCX_TYPE);
    const ncxEntry = ncxItem?.entry && loaded.files.has(ncxItem.entry) ? ncxItem.entry : null;
    const nodes = ncxEntry ? ncxNodes(loaded, ncxEntry) : [];
    const toc = nodes.length > 0 ? nodes : spineNodes(loaded, items);
    if (toc.length === 0) throw new Error('this book has no text sections to make a table of contents from');
    // A manifest item that claims to be the nav but has no file cannot be kept: it would be
    // a second nav item, and the output would point at a missing document.
    for (const item of [...items.values()]) {
      if (!item.properties.split(/\s+/).includes('nav')) continue;
      manifestElements.get(item.id)?.remove();
      items.delete(item.id);
    }
    let generated: string | null = null;
    for (let n = 1; n <= 99 && generated === null; n += 1) {
      const candidate = `${loaded.pkg.dir}nav${n === 1 ? '' : `-${n}`}.xhtml`;
      if (!loaded.files.has(candidate) && !additions.has(candidate)) generated = candidate;
    }
    if (generated === null) throw new Error('the book already has 99 nav-*.xhtml entries');
    additions.set(generated, navDocument(toc, generated, language));
    changes.push(`added a table of contents at ${generated}`);
    let navId = 'nav';
    for (let n = 2; items.has(navId); n += 1) navId = `nav-${n}`;
    const href = relativeHref(loaded.pkg.path, generated);
    const navItem = create('item', { id: navId, href, 'media-type': XHTML_TYPE, properties: 'nav' });
    manifest.append(navItem);
    if (ncxItem) {
      manifestElements.get(ncxItem.id)?.remove();
      items.delete(ncxItem.id);
      if (ncxItem.entry) removed.add(ncxItem.entry);
      changes.push(`removed the NCX (${ncxItem.entry ?? ncxItem.id}) in favour of the nav document`);
      const guide = child(root, 'guide');
      if (guide) {
        for (const reference of children(guide, 'reference')) {
          const href = reference.getAttribute('href');
          if (href && ncxItem.entry && resolveEntry(loaded.pkg.path, href) === ncxItem.entry) reference.remove();
        }
        if (children(guide, 'reference').length === 0) guide.remove();
      }
    }
    // EPUB 2's spine points at the NCX it no longer has; EPUB 3's spine@toc is obsolete.
    spine.removeAttribute('toc');
  }

  // The spine, with every section kept so sentence indexes match the original reading order.
  const sections: ReadAlongBuildSection[] = loaded.pkg.spine.map((idref) => {
    const item = items.get(idref) ?? null;
    const entry = item?.entry ?? '';
    const normalized = entry ? replacements.get(entry) : undefined;
    const utf8 =
      normalized !== undefined ||
      (item !== null && item.entry !== null && textEntry(item) && (() => {
        const bytes = loaded.files.get(entry);
        if (!bytes) return false;
        try {
          return isUtf8Text(decodeText(bytes, entry));
        } catch {
          return false;
        }
      })());
    return {
      entry,
      manifestId: item?.id ?? null,
      mediaType: item?.mediaType ?? null,
      utf8,
      open(): Document | null {
        const text = normalized ?? (entry ? (loaded.files.has(entry) ? decodeText(loaded.files.get(entry)!, entry) : null) : null);
        if (text === null) return null;
        try {
          return parseContent(text, { declaredHtml: normalized === undefined && declaredHtml(entry) }).doc;
        } catch {
          return null;
        }
      },
    };
  });

  // The upgraded package document is the one the builder edits. The original files object is
  // untouched; the packaging step applies replacements/additions/removals around the build.
  const upgraded: OpfPackage = {
    ...loaded.pkg,
    doc,
    version: (root.getAttribute('version') ?? '').trim(),
    items: [...items.values()],
    title,
    language,
    identifier,
    fixedLayout: false,
  };
  const entries = new Set([...loaded.files.keys(), ...additions.keys()]);
  for (const entry of removed) entries.delete(entry);
  return {
    source: {
      sections,
      entries: [...entries],
      opfPath: loaded.pkg.path,
      opf: doc,
      title,
      locale: options.locale || language || 'en',
    },
    baseReplacements: replacements,
    baseAdditions: additions,
    removed,
    pkg: upgraded,
    changes,
    warnings,
  };
}
