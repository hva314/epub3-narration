// Reads an EPUB from its bytes as a package: the container's package document, manifest items,
// spine, metadata, and the zip entries. The upgrader decides what to do with EPUB 2; this file
// only describes the book. The caller reads the bytes (from disk, or from a file the user picked).
import { opfPathOf } from '../index.ts';
import { unzipSync } from 'fflate';
import { decodeText, parseXml } from './xml.ts';

/** Largest source EPUB read, compressed and in total after inflating. */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024 * 1024;
/** Largest single entry after inflating. */
export const MAX_ENTRY_BYTES = 1024 * 1024 * 1024;

const DC_NS = 'http://purl.org/dc/elements/1.1/';
const CONTAINER_NS = 'urn:oasis:names:tc:opendocument:xmlns:container';

export interface OpfItem {
  id: string;
  /** As the manifest writes it. */
  href: string;
  /** The zip entry it resolves to, when it is inside the book. */
  entry: string | null;
  mediaType: string;
  properties: string;
  mediaOverlay: string | null;
}

export interface OpfPackage {
  /** The package document. */
  doc: Document;
  /** Zip entry of the package document. */
  path: string;
  /** Its folder, with a trailing slash ('' at the zip root). */
  dir: string;
  version: string;
  items: OpfItem[];
  /** Manifest ids, in reading order. */
  spine: string[];
  title: string;
  language: string;
  identifier: string;
  modified: string | null;
  /** rendition:layout, or the EPUB 2 fixed-layout meta. */
  fixedLayout: boolean;
}

export interface LoadedEpub {
  path: string;
  bytes: Uint8Array;
  sha256: string;
  /** Every entry, by zip name. */
  files: Map<string, Uint8Array>;
  /** META-INF/com.apple.ibooks.display-options.xml, when present. */
  appleDisplayOptions: string | null;
  pkg: OpfPackage;
}

const isElement = (node: Node | null): node is Element => node?.nodeType === 1;

/** Element children with a local name (any namespace), as reading systems read the OPF. */
function childrenOf(parent: Element, name: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === name);
}

function childOf(parent: Element, name: string): Element | null {
  return Array.from(parent.children).find((child) => child.localName === name) ?? null;
}

function metaOf(pkg: Document, property: string): string | null {
  for (const meta of Array.from(pkg.getElementsByTagNameNS('*', 'meta'))) {
    if (meta.getAttribute('property') === property && !meta.hasAttribute('refines')) return (meta.textContent ?? '').trim();
  }
  return null;
}

function metaName(pkg: Document, name: string): string | null {
  for (const meta of Array.from(pkg.getElementsByTagNameNS('*', 'meta'))) {
    if (meta.getAttribute('name') === name && !meta.hasAttribute('property')) return (meta.getAttribute('content') ?? '').trim();
  }
  return null;
}

function dcText(pkg: Document, name: string): string {
  return (pkg.getElementsByTagNameNS(DC_NS, name)[0]?.textContent ?? '').trim();
}

/** A path segment split without decoding errors, with `.` and `..` resolved; null when it leaves the root. */
function normalizePath(path: string): string | null {
  if (path.includes('\\') || path.includes('\0') || path.startsWith('/')) return null;
  const out: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.length === 0 ? null : out.join('/');
}

/**
 * The zip entry an href names, relative to the package document's folder (or to `base` when it
 * is another file's entry). Percent-escapes are decoded like foliate's resolveURL; a scheme,
 * a root path or a path that leaves the book is null.
 */
export function resolveEntry(base: string, href: string): string | null {
  if (href.length === 0 || href.length > 8192) return null;
  const clean = href.trim().replace(/[\t\n\r]/g, '');
  if (clean.length === 0 || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(clean) || /^[/\\]/.test(clean)) return null;
  const path = clean.split(/[?#]/, 1)[0]!;
  let decoded: string;
  try {
    decoded = decodeURI(path);
  } catch {
    return null;
  }
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '';
  return normalizePath(`${dir}${decoded}`);
}

/** Finds an entry by exact name, then by its percent-decoded spelling (some containers write that). */
function findEntry(files: Map<string, Uint8Array>, entry: string): string | null {
  if (files.has(entry)) return entry;
  try {
    const decoded = decodeURI(entry);
    return files.has(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function readPackage(files: Map<string, Uint8Array>, path: string): OpfPackage {
  const bytes = files.get(path)!;
  const xml = decodeText(bytes, path);
  if (/<!ENTITY/i.test(xml) || /<!DOCTYPE[^>]*\[/i.test(xml)) throw new Error(`${path}: entity declarations and internal DTD subsets are not supported`);
  let doc: Document;
  try {
    doc = parseXml(xml);
  } catch {
    throw new Error(`${path}: the package document is not well-formed XML`);
  }
  const root = doc.documentElement;
  if (!root || root.localName !== 'package') throw new Error(`${path}: not an EPUB package document`);
  const manifest = childOf(root, 'manifest');
  const spineEl = childOf(root, 'spine');
  if (!manifest || !spineEl) throw new Error(`${path}: the package document has no manifest or spine`);
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const items: OpfItem[] = childrenOf(manifest, 'item').map((item) => {
    const href = item.getAttribute('href') ?? '';
    const entry = resolveEntry(path, href);
    return {
      id: item.getAttribute('id') ?? '',
      href,
      entry: entry ? findEntry(files, entry) : null,
      mediaType: (item.getAttribute('media-type') ?? '').trim(),
      properties: (item.getAttribute('properties') ?? '').trim(),
      mediaOverlay: item.getAttribute('media-overlay'),
    };
  });
  const spine = childrenOf(spineEl, 'itemref')
    .map((ref) => ref.getAttribute('idref') ?? '')
    .filter((id) => id.length > 0);
  const fixedMeta = metaOf(doc, 'rendition:layout')?.toLowerCase() ?? metaName(doc, 'fixed-layout')?.toLowerCase() ?? '';
  const fixedSpine = childrenOf(spineEl, 'itemref').some((ref) => (ref.getAttribute('properties') ?? '').split(/\s+/).includes('rendition:layout-pre-paginated'));
  return {
    doc,
    path,
    dir,
    version: (root.getAttribute('version') ?? '').trim(),
    items,
    spine,
    title: dcText(doc, 'title'),
    language: dcText(doc, 'language'),
    identifier: dcText(doc, 'identifier'),
    modified: metaOf(doc, 'dcterms:modified'),
    fixedLayout: fixedMeta === 'pre-paginated' || fixedMeta === 'true' || fixedSpine,
  };
}

/** Hex SHA-256 of `bytes`, with the platform's Web Crypto (Node 22 and browsers alike). */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Describes the EPUB whose bytes are `bytes`; `path` names it in messages. Throws with a human-readable reason. */
export async function readEpub(bytes: Uint8Array<ArrayBuffer>, path: string): Promise<LoadedEpub> {
  if (bytes.length > MAX_SOURCE_BYTES) throw new Error(`${path}: larger than ${MAX_SOURCE_BYTES / 1024 / 1024 / 1024} GiB`);
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.includes('\0')) throw new Error(`${path}: an entry name holds a NUL byte`);
        if (file.originalSize > MAX_ENTRY_BYTES) throw new Error(`${path}: entry ${file.name} is larger than 1 GiB`);
        total += file.originalSize;
        if (total > MAX_SOURCE_BYTES) throw new Error(`${path}: more than 2 GiB when unpacked`);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith(path) || error.message.includes('entry name'))) throw error;
    throw new Error(`${path}: not a readable EPUB zip (${error instanceof Error ? error.message : String(error)})`, { cause: error });
  }
  // Directory entries are not files and are not needed in the output.
  const entries = new Map(Object.entries(files).filter(([name]) => !name.endsWith('/')));
  const container = entries.get('META-INF/container.xml');
  if (!container) throw new Error(`${path}: no META-INF/container.xml`);
  let opfPath: string | null;
  try {
    opfPath = opfPathOf(decodeText(container, 'META-INF/container.xml'));
  } catch (error) {
    throw new Error(`META-INF/container.xml: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const actual = opfPath ? findEntry(entries, opfPath) : null;
  if (!opfPath || !actual) throw new Error(`${path}: the package document named by container.xml is missing`);
  const pkg = readPackage(entries, actual);
  const apple = entries.get('META-INF/com.apple.ibooks.display-options.xml');
  return {
    path,
    bytes,
    sha256: await sha256Hex(bytes),
    files: entries,
    appleDisplayOptions: apple ? decodeText(apple, 'META-INF/com.apple.ibooks.display-options.xml') : null,
    pkg,
  };
}

/** The manifest item for a spine idref, when it resolves to a zip entry. */
export function itemOf(pkg: OpfPackage, idref: string): OpfItem | null {
  return pkg.items.find((item) => item.id === idref) ?? null;
}

export { isElement, CONTAINER_NS };
