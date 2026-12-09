// Footnotes shown in place: telling note references and notes apart, and pulling a
// note's plain text out of the book. Book content is untrusted, so only text leaves
// here, never markup, and never more than MAX_NOTE_TEXT characters of it.
import { MAX_NOTE_TEXT } from '../limits.ts';

const OPS_NS = 'http://www.idpf.org/2007/ops';
const ELEMENT_NODE = 1;

/** Soft hyphen, zero-width space, word joiner, BOM: invisible, and some engines spell them. */
export const INVISIBLE = /[\u00AD\u200B\u2060\uFEFF]/g;
export const CONTROL = /\p{Cc}/gu;

export function tokens(value: string | null): string[] {
  return value ? value.trim().split(/\s+/) : [];
}

/** The tokens of an element's epub:type. XHTML keeps it namespaced; a document re-parsed as HTML has a plain "epub:type". */
export function epubTypes(el: Element): string[] {
  return tokens(el.getAttributeNS(OPS_NS, 'type') ?? el.getAttribute('epub:type'));
}

export function roles(el: Element): string[] {
  return tokens(el.getAttribute('role'));
}

const NOTE_TYPES = new Set(['footnote', 'endnote', 'rearnote', 'note', 'footnotes', 'endnotes', 'rearnotes']);
const NOTE_ROLES = new Set(['doc-footnote', 'doc-endnote', 'doc-endnotes']);

/** A bare number, a symbol or a single letter, with or without brackets: "3", "[12]", "*", "(a)". */
const MARKER = /^[[(]?(\d{1,3}|[*†‡§¶]{1,3}|[a-z])[\])]?$/i;

const name = (el: Element) => el.localName.toLowerCase();

/** Whether the book itself says a link is a note reference: epub:type="noteref" or role="doc-noteref". */
export function isDeclaredNoteRef(a: Element): boolean {
  return epubTypes(a).includes('noteref') || roles(a).includes('doc-noteref');
}

/** Whether a link marks a note: an epub:type or ARIA role says so, or it is a small marker in a superscript. */
export function isNoteRef(a: Element): boolean {
  if (isDeclaredNoteRef(a)) return true;
  const inSup = a.closest('sup') !== null || a.querySelector('sup') !== null;
  return inSup && MARKER.test((a.textContent ?? '').trim());
}

/** Whether an element is a note, or sits inside one (up to and including the body). */
export function isNote(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (epubTypes(node).some((t) => NOTE_TYPES.has(t))) return true;
    if (roles(node).some((r) => NOTE_ROLES.has(r))) return true;
    if (name(node) === 'body') break;
  }
  return false;
}

/** Blocks a note's text is read from when the target is a smaller element inside one. */
const NOTE_BLOCKS = new Set(['aside', 'li', 'p', 'dd', 'dt', 'div', 'blockquote', 'td']);
/** Containers too large to be one note: never climbed to. */
const TOO_BIG = new Set(['body', 'html', 'section', 'article']);
/** Subtrees whose text is not part of the note. */
const NOT_TEXT = new Set(['script', 'style', 'noscript', 'template', 'rt', 'rp', 'svg', 'math', 'textarea', 'select']);

/** Raw characters examined per text node, and nodes visited: bounds on a hostile or huge target. */
const MAX_RAW = MAX_NOTE_TEXT * 4;
const MAX_VISITS = 20_000;

export interface NoteText {
  text: string;
  /** The note was longer than MAX_NOTE_TEXT and has been cut. */
  truncated: boolean;
}

function blockOf(el: Element): Element | null {
  const tag = name(el);
  if (NOTE_BLOCKS.has(tag)) return el;
  if (tag === 'body' || tag === 'html') return null; // the whole document is not a note
  if (!TOO_BIG.has(tag)) {
    for (let node = el.parentElement; node && !TOO_BIG.has(name(node)); node = node.parentElement) {
      if (NOTE_BLOCKS.has(name(node))) return node;
    }
  }
  return el; // a section or article that is the note, or an inline element with no block around it
}

function textOf(root: Element): NoteText {
  const doc = root.ownerDocument;
  let out = '';
  let dropped = false;
  let visits = 0;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION, {
    acceptNode(node) {
      if (node.nodeType === ELEMENT_NODE) {
        const el = node as Element;
        return NOT_TEXT.has(name(el)) || el.hasAttribute('hidden') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++visits > MAX_VISITS) {
      dropped = true;
      break;
    }
    const data = (node as Text).data;
    let piece = data.length > MAX_RAW ? data.slice(0, MAX_RAW) : data;
    if (piece !== data) dropped = true;
    piece = piece.replace(INVISIBLE, '').replace(/\s+/g, ' ').replace(CONTROL, '');
    if (out === '' || out.endsWith(' ')) piece = piece.replace(/^ /, '');
    out += piece;
    if (out.length > MAX_NOTE_TEXT) {
      dropped = true; // there is more text than we will use
      break;
    }
  }
  let text = out.trim();
  const truncated = text !== '' && (dropped || text.length > MAX_NOTE_TEXT);
  if (truncated) {
    let cut = Math.min(text.length, MAX_NOTE_TEXT - 1);
    const last = text.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut--; // do not split a surrogate pair
    text = `${text.slice(0, cut).trimEnd()}…`;
  }
  return { text, truncated };
}

/**
 * The plain text of the note that `target` points to, or null when there is none. A target
 * inside a block (the usual `<a id="n1"/>` or `<sup id>`) stands for that block; an empty
 * one stands for the element after it.
 */
export function noteText(target: Element): NoteText | null {
  const root = blockOf(target);
  if (!root) return null;
  let note = textOf(root);
  if (note.text === '' && root.nextElementSibling) note = textOf(root.nextElementSibling);
  return note.text === '' ? null : note;
}
