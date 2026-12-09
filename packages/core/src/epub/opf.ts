// The package document of a read-along build: which books can take overlays at all, and the
// edits that declare the added files (manifest items, media-overlay links, media:* metadata).
// Edits go to a clone: foliate keeps reading the open book's own OPF document.
import { pad4, relativeHref, type ReadAlongAudioType } from './names.ts';
import { clockValue } from './smil.ts';
import { xmlFile } from './xhtml.ts';

export const OPF_NS = 'http://www.idpf.org/2007/opf';
const CONTAINER_NS = 'urn:oasis:names:tc:opendocument:xmlns:container';
const OPF_TYPE = 'application/oebps-package+xml';

/** The class reading systems put on the sentence being read; readalong.css styles it. */
export const ACTIVE_CLASS = '-epub-media-overlay-active';

/** The stylesheet every overlaid document links. */
export const READALONG_CSS = `.${ACTIVE_CLASS} {\n  background-color: rgba(255, 214, 102, 0.5);\n}\n`;

/** The package document's path from container.xml: the first rootfile of the OPF type, as foliate reads it. */
export function opfPathOf(containerXml: string): string | null {
  const doc = new DOMParser().parseFromString(containerXml, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length > 0) return null;
  for (const el of Array.from(doc.getElementsByTagNameNS(CONTAINER_NS, 'rootfile'))) {
    if (el.getAttribute('media-type') !== OPF_TYPE) continue;
    const path = el.getAttribute('full-path');
    return path ? path : null;
  }
  return null;
}

/** Element children of `el` with the OPF local name `name`, in the OPF namespace when the document uses it. */
function children(el: Element, name: string): Element[] {
  const ns = el.ownerDocument.documentElement.namespaceURI;
  return Array.from(el.children).filter((c) => c.localName === name && c.namespaceURI === ns);
}

/** Each manifest item's media-type as the package document declares it, by id (the last item of an id, as editPackage finds it). */
export function manifestTypes(opf: Document): Map<string | null, string | null> {
  const manifest = children(opf.documentElement, 'manifest')[0];
  return new Map((manifest ? children(manifest, 'item') : []).map((item) => [item.getAttribute('id'), item.getAttribute('media-type')]));
}

function metas(opf: Document): Element[] {
  const root = opf.documentElement;
  const metadata = children(root, 'metadata')[0];
  return metadata ? children(metadata, 'meta') : [];
}

export type PackageRefusal = 'epub2' | 'has_overlays' | 'fixed_layout';

/** Why the book cannot get overlays from this app, or null when it can. */
export function checkPackage(opf: Document): PackageRefusal | null {
  const root = opf.documentElement;
  if (!/^3(\.|$)/.test((root.getAttribute('version') ?? '').trim())) return 'epub2';
  const layout = metas(opf).find((m) => m.getAttribute('property') === 'rendition:layout' && !m.hasAttribute('refines'));
  if (layout?.textContent?.trim() === 'pre-paginated') return 'fixed_layout';
  const spine = children(root, 'spine')[0];
  for (const ref of spine ? children(spine, 'itemref') : []) {
    if ((ref.getAttribute('properties') ?? '').split(/\s+/).includes('rendition:layout-pre-paginated')) return 'fixed_layout';
  }
  const manifest = children(root, 'manifest')[0];
  for (const item of manifest ? children(manifest, 'item') : []) {
    if (item.hasAttribute('media-overlay') || item.getAttribute('media-type')?.trim().toLowerCase() === 'application/smil+xml') return 'has_overlays';
  }
  return null;
}

export interface PackageEdit {
  /** Zip entry of the package document (hrefs in it are relative to it). */
  opfPath: string;
  cssEntry: string;
  /** In spine order: the content document's manifest id, its SMIL file and that file's narration. */
  overlays: ReadonlyArray<{ docManifestId: string; smilEntry: string; durationMs: number }>;
  /** Per track, in track order. */
  audio: ReadonlyArray<{ entry: string; mediaType: ReadAlongAudioType }>;
  /** Optional narrator name, written as media:narrator. */
  narrator?: string;
  /** dcterms:modified, `2026-12-03T01:02:03Z`. */
  modified: string;
}

export interface EditedPackage {
  /** The package document, serialized with its XML declaration. */
  text: string;
  /** media:duration of the whole book as written (the exact sum of the overlays'). */
  durationMs: number;
}

/** First id prefix whose ids are all free in the document: fr-ra, fr-ra2, fr-ra3, ... */
function idPrefix(opf: Document, overlays: number, tracks: number): string {
  const taken = new Set(Array.from(opf.querySelectorAll('[id]'), (el) => el.getAttribute('id')!));
  for (let n = 1; ; n++) {
    const p = n === 1 ? 'fr-ra' : `fr-ra${n}`;
    const ids = [`${p}-css`];
    for (let k = 1; k <= overlays; k++) ids.push(`${p}-mo-${pad4(k)}`);
    for (let k = 1; k <= tracks; k++) ids.push(`${p}-au-${pad4(k)}`);
    if (!ids.some((id) => taken.has(id))) return p;
  }
}

/** The package document with the read-along files declared. `opf` itself is left as it is. */
export function editPackage(opf: Document, e: PackageEdit): EditedPackage {
  const doc = opf.cloneNode(true) as Document;
  const root = doc.documentElement;
  const ns = root.namespaceURI;
  const qname = (local: string) => (root.prefix ? `${root.prefix}:${local}` : local);
  const create = (local: string, attrs: Record<string, string>, text?: string) => {
    const el = doc.createElementNS(ns, qname(local));
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const metadata = children(root, 'metadata')[0];
  const manifest = children(root, 'manifest')[0];
  if (!metadata || !manifest) throw new Error('the package document has no metadata or manifest');
  // Added elements go before the closing tag's indentation, each on a line of its own.
  const append = (parent: Element, el: Element) => {
    const last = parent.lastChild;
    const tail = last && last.nodeType === 3 && !/\S/.test((last as Text).data) ? last : null;
    parent.insertBefore(doc.createTextNode('\n    '), tail);
    parent.insertBefore(el, tail);
  };

  const p = idPrefix(doc, e.overlays.length, e.audio.length);
  const href = (entry: string) => relativeHref(e.opfPath, entry);

  // Manifest: the stylesheet, the SMIL files, the audio.
  const items = new Map(children(manifest, 'item').map((item) => [item.getAttribute('id'), item]));
  append(manifest, create('item', { id: `${p}-css`, href: href(e.cssEntry), 'media-type': 'text/css' }));
  e.overlays.forEach((o, k) => {
    const id = `${p}-mo-${pad4(k + 1)}`;
    append(manifest, create('item', { id, href: href(o.smilEntry), 'media-type': 'application/smil+xml' }));
    const item = items.get(o.docManifestId);
    if (!item) throw new Error('an overlaid document is not in the manifest');
    item.setAttribute('media-overlay', id);
  });
  e.audio.forEach((a, i) => {
    append(manifest, create('item', { id: `${p}-au-${pad4(i + 1)}`, href: href(a.entry), 'media-type': a.mediaType }));
  });

  // Metadata: media:* written afresh, one dcterms:modified.
  for (const m of children(metadata, 'meta')) {
    if ((m.getAttribute('property') ?? '').startsWith('media:')) m.remove();
  }
  const modified = children(metadata, 'meta').filter(
    (m) => m.getAttribute('property') === 'dcterms:modified' && !m.hasAttribute('refines'),
  );
  if (modified.length > 0) {
    modified[0]!.textContent = e.modified;
    for (const extra of modified.slice(1)) extra.remove();
  } else {
    append(metadata, create('meta', { property: 'dcterms:modified' }, e.modified));
  }
  let total = 0;
  e.overlays.forEach((o, k) => {
    total += o.durationMs;
    append(metadata, create('meta', { property: 'media:duration', refines: `#${p}-mo-${pad4(k + 1)}` }, clockValue(o.durationMs)));
  });
  append(metadata, create('meta', { property: 'media:duration' }, clockValue(total)));
  append(metadata, create('meta', { property: 'media:active-class' }, ACTIVE_CLASS));
  if (e.narrator && e.narrator.trim()) append(metadata, create('meta', { property: 'media:narrator' }, e.narrator.trim()));

  return { text: xmlFile(doc), durationMs: total };
}
