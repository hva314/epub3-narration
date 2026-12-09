// Puts each cued sentence piece of a section in a <span id> of its own, so a SMIL file can name
// it. The span is the outermost element of the piece: inline elements that straddle a piece
// boundary are split in two (the second part loses the id), and the span encloses the run of
// nodes in between. A piece is left alone (unwrappable) when that would give invalid XHTML or
// change what the text means: a span where phrasing content is not allowed, a split or enclosed
// element that is not plain inline markup, or a piece inside q, ruby, pre or svg.
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

/** Inline markup a span may enclose and that may be split in two around it. */
const INLINE = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'img', 'ins', 'kbd',
  'mark', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr',
  // obsolete, still in older books, read as inline by every parser
  'acronym', 'big', 'font', 'nobr', 'strike', 'tt',
]);

/** Block containers whose content may be phrasing content, so a span may go in them. */
const FLOW = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details', 'div', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'legend', 'li', 'main',
  'nav', 'p', 'section', 'summary', 'td', 'th',
]);

/** Never split, enclosed or wrapped inside: splitting or wrapping these changes what they show. */
const NO_WRAP = new Set([
  'q', 'ruby', 'rb', 'rt', 'rp', 'rtc', 'button', 'label', 'select', 'textarea', 'svg', 'math', 'iframe',
  'object', 'video', 'audio', 'canvas', 'picture', 'template', 'pre',
]);

/** Where a piece starts and ends: a Range, or its boundaries read off one (they need not stay live). */
export type PieceBounds = Pick<AbstractRange, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset'>;

export interface WrapTarget {
  /** The piece, as sentencesOf gives it: both ends in text nodes. */
  range: PieceBounds;
  id: string;
}

export type WrapOutcome = 'wrapped' | 'unwrappable';

const isElement = (n: Node | null): n is Element => !!n && n.nodeType === 1;
const isText = (n: Node): n is Text => n.nodeType === 3 || n.nodeType === 4;
const isXhtml = (el: Element) => el.namespaceURI === XHTML_NS;
const inline = (el: Element) => isXhtml(el) && INLINE.has(el.localName);

/** The id prefix for a document: fr-s, or fr2-s, fr3-s, ... when the book already uses ids of that shape. */
export function idPrefix(doc: Document): string {
  const taken = new Set<number>();
  for (const el of Array.from(doc.querySelectorAll('[id]'))) {
    const m = /^fr(\d*)-s\d+$/.exec(el.getAttribute('id') ?? '');
    if (m) taken.add(m[1] ? Number(m[1]) : 1);
  }
  let n = 1;
  while (taken.has(n)) n++;
  return n === 1 ? 'fr-s' : `fr${n}-s`;
}

/** The lowest element holding both nodes. */
function commonAncestor(a: Node, b: Node): Element | null {
  const above = new Set<Node>();
  for (let n: Node | null = a; n; n = n.parentNode) above.add(n);
  for (let n: Node | null = b; n; n = n.parentNode) if (above.has(n) && isElement(n)) return n;
  return null;
}

/** The node after `n` in document order (pre-order), inside `root`. */
function nextNode(n: Node, root: Node): Node | null {
  if (n.firstChild) return n.firstChild;
  let at: Node | null = n;
  while (at && at !== root && !at.nextSibling) at = at.parentNode;
  return at && at !== root ? at.nextSibling : null;
}

/** Whether a span may hold the piece from text node `s` to text node `e` as a child of `c`. */
function wrappable(c: Element, s: Node, e: Node): boolean {
  if (!isXhtml(c) || !(FLOW.has(c.localName) || INLINE.has(c.localName))) return false;
  for (let a: Node | null = c; a; a = a.parentNode) if (isElement(a) && NO_WRAP.has(a.localName)) return false;
  // the elements split on the way up from either end
  for (const end of [s, e]) {
    for (let a = end.parentNode; a && a !== c; a = a.parentNode) if (!isElement(a) || !inline(a)) return false;
  }
  // every element that starts inside the piece is enclosed
  for (let n: Node | null = s; n && n !== e; ) {
    n = nextNode(n, c);
    if (isElement(n) && !inline(n)) return false;
  }
  return true;
}

function cloneWithoutId(el: Element): Element {
  const clone = el.cloneNode(false) as Element;
  clone.removeAttribute('id');
  return clone;
}

/** Wraps one piece; the DOM is left as it was when it is refused. */
function wrapOne(doc: Document, sc: Node, so: number, ec: Node, eo: number, id: string): WrapOutcome {
  if (!isText(sc) || !isText(ec) || so >= sc.data.length || eo === 0) return 'unwrappable';
  const c = commonAncestor(sc, ec);
  if (!c || !wrappable(c, sc, ec)) return 'unwrappable';

  // Text first: the end, then the start, so the end node is still the one we hold.
  let e: Text = ec;
  if (eo < ec.data.length) ec.splitText(eo);
  let s: Text = sc;
  if (so > 0) {
    s = sc.splitText(so);
    if (sc === ec) e = s;
  }

  // Up from the start: each ancestor with content before the piece splits, its second part
  // (no id) taking the piece's side. Only nodes at or after the piece's start move.
  let startTop: Node = s;
  while (startTop.parentNode !== c) {
    const parent = startTop.parentNode as Element;
    if (startTop.previousSibling) {
      const clone = cloneWithoutId(parent);
      parent.after(clone);
      const moving: Node[] = [];
      for (let n: Node | null = startTop; n; n = n.nextSibling) moving.push(n);
      clone.append(...moving);
      startTop = clone;
    } else {
      startTop = parent;
    }
  }
  // Up from the end: each ancestor with content after the piece splits, the second part (no id)
  // taking what follows.
  let endTop: Node = e;
  while (endTop.parentNode !== c) {
    const parent = endTop.parentNode as Element;
    if (endTop.nextSibling) {
      const clone = cloneWithoutId(parent);
      parent.after(clone);
      const moving: Node[] = [];
      for (let n: Node | null = endTop.nextSibling; n; n = n.nextSibling) moving.push(n);
      clone.append(...moving);
    }
    endTop = parent;
  }

  const span = doc.createElementNS(XHTML_NS, 'span');
  span.setAttribute('id', id);
  c.insertBefore(span, startTop);
  const run: Node[] = [];
  for (let n: Node | null = startTop; n; n = n.nextSibling) {
    run.push(n);
    if (n === endTop) break;
  }
  span.append(...run);
  return 'wrapped';
}

/**
 * Wraps each target's piece in `<span id>`, from the last to the first so that wrapping one
 * never moves the text of the ones before it. Targets are pieces of `doc` in document order,
 * not overlapping. Gives each target's outcome, in the order given.
 */
export function wrapPieces(doc: Document, targets: readonly WrapTarget[]): WrapOutcome[] {
  // Every boundary is read before anything moves.
  const points = targets.map((t) => [t.range.startContainer, t.range.startOffset, t.range.endContainer, t.range.endOffset] as const);
  const out: WrapOutcome[] = new Array<WrapOutcome>(targets.length);
  for (let i = targets.length - 1; i >= 0; i--) {
    const [sc, so, ec, eo] = points[i]!;
    out[i] = wrapOne(doc, sc, so, ec, eo, targets[i]!.id);
  }
  return out;
}
