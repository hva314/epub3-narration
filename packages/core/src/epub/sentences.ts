// Splits a section document into the sentences read aloud, each with the DOM range it
// covers. Works on the rendered (bolded) document and on an unrendered copy from
// createDocument() alike: inline elements, our fr-b wrappers included, are walked
// through, so a word split across them is still one word.
import { CONTROL, INVISIBLE, epubTypes, roles } from './notes.ts';

export interface Sentence {
  /** The text it covers in the document. */
  range: Range;
  /** What is spoken: whitespace collapsed, invisible characters removed. */
  text: string;
  /** Characters of section text before it, for the reading-progress fraction. */
  offset: number;
}

export interface SectionSentences {
  sentences: Sentence[];
  /** Characters of readable text in the section. */
  total: number;
}

/** Longest piece spoken as one item; longer sentences are split. */
export const MAX_PIECE = 400;

const TEXT_NODE = 3;
const CDATA_NODE = 4;
const ELEMENT_NODE = 1;

/** Subtrees that are never read. */
const SKIP = new Set([
  'head', 'title', 'script', 'style', 'noscript', 'template', 'textarea', 'select', 'option',
  'rt', 'rp', 'svg', 'math',
]);

/** Elements a sentence never continues across. Same set as the bolding engine. */
const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'br', 'caption', 'dd', 'details', 'dialog',
  'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hgroup', 'hr', 'html', 'img', 'li', 'main', 'nav', 'ol', 'p', 'section',
  'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

/** Note references, notes and page-number markers interrupt the text when read. */
const SKIP_EPUB_TYPES = new Set([
  'noteref', 'footnote', 'footnotes', 'endnote', 'endnotes', 'rearnote', 'rearnotes', 'pagebreak',
]);
const SKIP_ROLES = new Set(['doc-noteref', 'doc-footnote', 'doc-endnote', 'doc-endnotes', 'doc-pagebreak']);

/** Abbreviations that end with a period but almost never end a sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|Capt|Col|Gen|Lt|Rev|vs|e\.g|i\.e)\.$/i;

const READABLE = /[\p{L}\p{N}]/u;

const nameOf = (el: Element) => el.localName.toLowerCase();

function skipped(el: Element): boolean {
  if (SKIP.has(nameOf(el)) || el.hasAttribute('hidden')) return true;
  if (epubTypes(el).some((t) => SKIP_EPUB_TYPES.has(t))) return true;
  return roles(el).some((t) => SKIP_ROLES.has(t));
}

/** Text nodes grouped into runs that sentences cannot cross, in document order. */
function collectRuns(root: Node): Text[][] {
  const runs: Text[][] = [];
  let run: Text[] = [];
  const flush = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };

  let node: Node | null = root.firstChild;
  while (node) {
    let descend = false;
    if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_NODE) {
      run.push(node as Text);
    } else if (node.nodeType === ELEMENT_NODE) {
      const el = node as Element;
      // Only a block ends the sentence: a skipped inline element (a note reference) does not.
      if (BLOCK.has(nameOf(el))) flush();
      descend = !skipped(el) && node.firstChild !== null;
    }
    if (descend) {
      node = node.firstChild;
      continue;
    }
    while (node !== root && node.nextSibling === null) {
      node = node.parentNode!;
      if (node !== root && node.nodeType === ELEMENT_NODE && BLOCK.has(nameOf(node as Element))) flush();
    }
    node = node === root ? null : node.nextSibling;
  }
  flush();
  return runs;
}

/**
 * The text under `root` that sentences are made of: skipped subtrees (note references, hidden
 * text) left out, nothing collapsed. For an element that holds exactly one sentence, speakable()
 * of this is that sentence's text.
 */
export function readableText(root: Node): string {
  let out = '';
  let node: Node | null = root.firstChild;
  while (node) {
    let descend = false;
    if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_NODE) out += (node as Text).data;
    else if (node.nodeType === ELEMENT_NODE) descend = !skipped(node as Element) && node.firstChild !== null;
    if (descend) {
      node = node.firstChild;
      continue;
    }
    while (node !== root && node.nextSibling === null) node = node.parentNode!;
    node = node === root ? null : node.nextSibling;
  }
  return out;
}

type Span = [start: number, end: number];

const isSpace = (c: string) => /\s/.test(c);

/** Narrows [s, e) to exclude surrounding whitespace. */
function trimSpan(str: string, [s, e]: Span): Span {
  while (s < e && isSpace(str[s]!)) s++;
  while (e > s && isSpace(str[e - 1]!)) e--;
  return [s, e];
}

/** Splits a span longer than MAX_PIECE at a clause break or space, never inside a word. */
function splitLong(str: string, span: Span): Span[] {
  const out: Span[] = [];
  const e = span[1];
  let s = span[0];
  while (e - s > MAX_PIECE) {
    const window = str.slice(s, s + MAX_PIECE + 1);
    let cut = -1;
    for (const m of window.matchAll(/[;:,]\s/g)) cut = m.index + 1;
    if (cut <= 0) {
      for (const m of window.matchAll(/\s/g)) cut = m.index;
    }
    if (cut <= 0) {
      // One unbroken word longer than a piece: cut it, but not between a surrogate pair.
      cut = MAX_PIECE;
      const code = str.charCodeAt(s + cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    const piece = trimSpan(str, [s, s + cut]);
    if (piece[1] > piece[0]) out.push(piece);
    s = trimSpan(str, [s + cut, e])[0];
  }
  if (e > s) out.push([s, e]);
  return out;
}

function spansOf(str: string, segmenter: Intl.Segmenter): Span[] {
  const raw: Span[] = [];
  for (const { index, segment } of segmenter.segment(str)) {
    const span = trimSpan(str, [index, index + segment.length]);
    if (span[1] > span[0]) raw.push(span);
  }
  const merged: Span[] = [];
  for (const span of raw) {
    const last = merged[merged.length - 1];
    if (last && ABBREVIATION.test(str.slice(last[0], last[1]))) last[1] = span[1];
    else merged.push([...span]);
  }
  return merged
    .filter(([s, e]) => READABLE.test(str.slice(s, e)))
    .flatMap((span) => splitLong(str, span));
}

export function speakable(raw: string): string {
  return raw.replace(INVISIBLE, '').replace(/\s+/g, ' ').replace(CONTROL, '').trim();
}

/** Sets a range boundary at a run offset. `atEnd` keeps an end offset in the node it ends. */
function pointAt(run: Text[], starts: number[], offset: number, atEnd: boolean): [Text, number] {
  for (let i = 0; i < run.length; i++) {
    const nodeEnd = starts[i]! + run[i]!.data.length;
    if (atEnd ? offset <= nodeEnd : offset < nodeEnd) return [run[i]!, offset - starts[i]!];
  }
  const last = run[run.length - 1]!;
  return [last, last.data.length];
}

/** The sentences of a section, in reading order. */
export function sentencesOf(doc: Document, locale: string): SectionSentences {
  const root = doc.body ?? doc.documentElement;
  if (!root) return { sentences: [], total: 0 };
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(locale || undefined, { granularity: 'sentence' });
  } catch {
    segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  }

  const sentences: Sentence[] = [];
  let before = 0;
  for (const run of collectRuns(root)) {
    const starts: number[] = [];
    let sum = 0;
    for (const t of run) {
      starts.push(sum);
      sum += t.data.length;
    }
    const str = run.map((t) => t.data).join('');
    // Book source wraps lines inside paragraphs, and the segmenter ends a sentence at a
    // line break. Every whitespace character becomes a space, so offsets stay the same.
    const flat = str.replace(/\s/g, ' ');
    for (const [s, e] of spansOf(flat, segmenter)) {
      const text = speakable(str.slice(s, e));
      if (!READABLE.test(text)) continue;
      const range = doc.createRange();
      range.setStart(...pointAt(run, starts, s, false));
      range.setEnd(...pointAt(run, starts, e, true));
      sentences.push({ range, text, offset: before + s });
    }
    before += str.length;
  }
  return { sentences, total: before };
}
