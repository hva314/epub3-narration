// Builds small EPUB files for tests: the edge cases and hostile books are
// generated inside the tests instead of committed as binaries.
import { strToU8, zipSync, type Zippable } from 'fflate';

export interface Chapter {
  /** Manifest id and file name stem; defaults to `ch<N>`. */
  id?: string;
  title: string;
  /** Inner XHTML of <body>. */
  body: string;
  /** Extra markup for <head> (after <title>). */
  head?: string;
  /** Override the whole file (then `body` and `head` are ignored); bytes for a file in another encoding than UTF-8. */
  raw?: string | Uint8Array;
  /** Media type; defaults to application/xhtml+xml. */
  mediaType?: string;
  /** Path relative to the OPF directory, as the manifest writes it (percent-encoded); defaults to `<id>.xhtml`. */
  href?: string;
  /** Manifest id of the chapter's media overlay (a SMIL resource): adds `media-overlay` to its item. */
  mediaOverlay?: string;
}

export interface Resource {
  /** Path relative to the OPF directory. */
  href: string;
  mediaType: string;
  data: string | Uint8Array;
  id?: string;
  properties?: string;
  /** Store the file uncompressed (zip method 0), as read-along tools do with audio. */
  store?: boolean;
  /** Listed in the manifest but left out of the zip (a stripped or broken book). */
  missing?: boolean;
}

export interface EpubSpec {
  version?: 2 | 3;
  meta?: { title?: string; author?: string; language?: string; identifier?: string };
  chapters: Chapter[];
  /** Table of contents entries (hrefs relative to the OPF directory); defaults to one entry per chapter. */
  toc?: Array<{ title: string; href: string }>;
  cover?: { data: Uint8Array; mediaType: string; href?: string };
  /** Files added to the manifest (not the spine). */
  resources?: Resource[];
  /** Files added to the zip only, at full zip paths. */
  extraEntries?: Record<string, string | Uint8Array>;
  /** Directory holding the OPF; defaults to OEBPS. */
  opfDir?: string;
  /** Replaces the generated OPF entirely. */
  rawOpf?: string;
  pageProgression?: 'ltr' | 'rtl';
  /** Marks the book fixed-layout (rendition:layout pre-paginated). */
  fixedLayout?: boolean;
  /** Raw markup added to <metadata>, e.g. `<meta property="media:duration">0:01:00</meta>`. */
  metaExtra?: string;
}

/** Fixed timestamp, so the same spec always gives the same bytes. */
const MTIME = new Date(Date.UTC(2000, 0, 1));

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function chapterXhtml(title: string, body: string, head = '', lang = 'en'): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n` +
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">` +
    `<head><title>${esc(title)}</title>${head}</head><body>${body}</body></html>`
  );
}

export function buildEpub(spec: EpubSpec): Uint8Array {
  const version = spec.version ?? 3;
  const dir = spec.opfDir ?? 'OEBPS';
  const prefix = dir ? `${dir}/` : '';
  const meta = {
    title: 'Test Book',
    author: 'Test Author',
    language: 'en',
    identifier: 'urn:uuid:00000000-0000-4000-8000-000000000000',
    ...spec.meta,
  };
  const files: Zippable = {};
  files['mimetype'] = [strToU8('application/epub+zip'), { level: 0 }];
  files['META-INF/container.xml'] = strToU8(
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
      `<rootfiles><rootfile full-path="${prefix}content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );

  const chapters = spec.chapters.map((c, i) => ({ ...c, id: c.id ?? `ch${i + 1}` }));
  const manifest: string[] = [];
  const spine: string[] = [];
  for (const c of chapters) {
    const href = c.href ?? `${c.id}.xhtml`;
    files[prefix + decodeURIComponent(href)] = typeof c.raw === 'object' ? c.raw : strToU8(c.raw ?? chapterXhtml(c.title, c.body, c.head ?? '', meta.language));
    const overlay = c.mediaOverlay ? ` media-overlay="${c.mediaOverlay}"` : '';
    manifest.push(`<item id="${c.id}" href="${href}" media-type="${c.mediaType ?? 'application/xhtml+xml'}"${overlay}/>`);
    spine.push(`<itemref idref="${c.id}"/>`);
  }

  const entries = spec.toc ?? chapters.map((c) => ({ title: c.title, href: c.href ?? `${c.id}.xhtml` }));
  if (version === 3) {
    const nav =
      `<nav epub:type="toc"><ol>` +
      entries.map((e) => `<li><a href="${esc(e.href)}">${esc(e.title)}</a></li>`).join('') +
      `</ol></nav>`;
    files[prefix + 'nav.xhtml'] = strToU8(chapterXhtml('Contents', nav, '', meta.language));
    manifest.push(`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`);
  } else {
    const points = entries
      .map(
        (e, i) =>
          `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${esc(e.title)}</text></navLabel><content src="${esc(e.href)}"/></navPoint>`,
      )
      .join('');
    files[prefix + 'toc.ncx'] = strToU8(
      `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/>` +
        `<docTitle><text>${esc(meta.title)}</text></docTitle><navMap>${points}</navMap></ncx>`,
    );
    manifest.push(`<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`);
  }

  let coverMeta = '';
  if (spec.cover) {
    const href = spec.cover.href ?? 'cover.jpg';
    files[prefix + decodeURIComponent(href)] = spec.cover.data;
    manifest.push(
      `<item id="cover-img" href="${href}" media-type="${spec.cover.mediaType}"${version === 3 ? ' properties="cover-image"' : ''}/>`,
    );
    if (version === 2) coverMeta = `<meta name="cover" content="cover-img"/>`;
  }

  for (const [i, r] of (spec.resources ?? []).entries()) {
    const data = typeof r.data === 'string' ? strToU8(r.data) : r.data;
    if (!r.missing) files[prefix + r.href] = r.store ? [data, { level: 0 }] : data;
    manifest.push(
      `<item id="${r.id ?? `res${i + 1}`}" href="${r.href}" media-type="${r.mediaType}"${r.properties ? ` properties="${r.properties}"` : ''}/>`,
    );
  }

  const opf =
    spec.rawOpf ??
    `<?xml version="1.0" encoding="utf-8"?>` +
      `<package xmlns="http://www.idpf.org/2007/opf" version="${version}.0" unique-identifier="uid">` +
      `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">` +
      `<dc:identifier id="uid">${esc(meta.identifier)}</dc:identifier>` +
      `<dc:title>${esc(meta.title)}</dc:title><dc:creator>${esc(meta.author)}</dc:creator>` +
      `<dc:language>${esc(meta.language)}</dc:language>` +
      (version === 3 ? `<meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>` : '') +
      (spec.fixedLayout ? `<meta property="rendition:layout">pre-paginated</meta>` : '') +
      coverMeta +
      (spec.metaExtra ?? '') +
      `</metadata><manifest>${manifest.join('')}</manifest>` +
      `<spine${version === 2 ? ' toc="ncx"' : ''}${spec.pageProgression ? ` page-progression-direction="${spec.pageProgression}"` : ''}>${spine.join('')}</spine></package>`;
  files[prefix + 'content.opf'] = strToU8(opf);

  for (const [path, data] of Object.entries(spec.extraEntries ?? {})) {
    files[path] = typeof data === 'string' ? strToU8(data) : data;
  }
  return zipSync(files, { mtime: MTIME });
}

/** A chapter body of `paragraphs` paragraphs, each starting with a unique marker word. */
export function markerParagraphs(chapter: number, paragraphs: number, wordsPerParagraph = 60): string {
  const filler = 'reading flows across these simple words while the eye moves steadily forward'.split(' ');
  let out = '';
  for (let p = 1; p <= paragraphs; p++) {
    const words = [`Marker${chapter}x${p}`];
    for (let w = 0; w < wordsPerParagraph; w++) words.push(filler[(p + w) % filler.length]!);
    out += `<p>${words.join(' ')}.</p>`;
  }
  return out;
}

/**
 * A chapter body of paragraphs holding several sentences each. Every sentence starts with
 * a unique marker word, `S<chapter>x<paragraph>x<sentence>`, and ends with a period.
 */
export function sentenceParagraphs(chapter: number, paragraphs: number, sentences = 4, words = 14): string {
  const filler = 'the voice reads each line aloud while the page keeps pace with it'.split(' ');
  let out = '';
  for (let p = 1; p <= paragraphs; p++) {
    const parts: string[] = [];
    for (let n = 1; n <= sentences; n++) {
      const body = Array.from({ length: words }, (_, w) => filler[(p + n + w) % filler.length]!);
      parts.push(`S${chapter}x${p}x${n} ${body.join(' ')}.`);
    }
    out += `<p>${parts.join(' ')}</p>`;
  }
  return out;
}

/**
 * A book for footnote tests. Chapter 1 opens with one paragraph per kind of link, each
 * with its own id: `r-same` (a noteref to an aside further down the same file), `r-end`
 * (a noteref to an endnotes file), `r-marker` (no epub:type, but a superscript number),
 * `r-isnote` (a plain link whose target is a note in the same file), `r-plain` (a plain
 * link to chapter 2), `r-missing` (a noteref to an id that does not exist), `r-big` (a
 * noteref to a 5000 character note) and `r-markup` (a noteref to a note holding markup).
 */
export function footnoteBook(): Uint8Array {
  const ref = (id: string, href: string, label: string, extra = '') =>
    `<p>Text before<a id="${id}" href="${href}"${extra}>${label}</a> and after.</p>`;
  const noteref = ' epub:type="noteref"';
  return buildEpub({
    chapters: [
      {
        title: 'Chapter 1',
        body:
          '<h1>Chapter 1</h1>' +
          ref('r-same', '#fn1', '<sup>1</sup>', noteref) +
          ref('r-end', 'notes.xhtml#en1', '<sup>2</sup>', noteref) +
          ref('r-marker', 'notes.xhtml#en1', '<sup>3</sup>') +
          ref('r-isnote', '#fn1', 'see the note') +
          ref('r-plain', 'ch2.xhtml', 'the next chapter') +
          ref('r-missing', 'notes.xhtml#nope', '<sup>4</sup>', noteref) +
          ref('r-big', 'notes.xhtml#big', '<sup>5</sup>', noteref) +
          ref('r-markup', '#fn2', '<sup>6</sup>', noteref) +
          markerParagraphs(1, 20) +
          '<aside id="fn1" epub:type="footnote"><p>The same-file note.</p></aside>' +
          '<aside id="fn2" epub:type="footnote"><p>Plain <b>bold</b> <a href="#r-markup">back</a> &lt;script&gt;alert(1)&lt;/script&gt;</p></aside>',
      },
      { title: 'Chapter 2', body: `<h1>Chapter 2</h1>${markerParagraphs(2, 4)}` },
      {
        id: 'notes',
        title: 'Notes',
        body:
          '<h1>Notes</h1><section epub:type="endnotes"><ol>' +
          '<li id="en1" epub:type="endnote"><p>The endnote text.</p></li>' +
          `<li id="big" epub:type="endnote"><p>${'word '.repeat(1000)}</p></li>` +
          '</ol></section>',
      },
    ],
  });
}

export * from './readAlong.ts';
