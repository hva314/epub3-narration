// Recognised tokens to words with times, a TypeScript port of the app's Words.kt (itself ported
// from the matching spike): merge sub-word pieces at SentencePiece's ▁ marker (or by aligning
// pieces to the model's text), normalize each word, and turn token start times into word spans.
export interface Word {
  w: string;
  startMs: number;
  endMs: number;
}

export interface Segment {
  startMs: number;
  endMs: number;
  text: string;
  words: Word[];
}

/** A word's end when the model gives none: its last piece's time plus this, capped by the next word. */
export const TAIL_MS = 250;

const SPECIAL = /^<[^<>\s]*>$/;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
const SPACE = /\s/u;

const isSpace = (ch: string) => SPACE.test(ch);

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  );
}

function isWordChar(cp: number): boolean {
  return WORD_CHAR.test(String.fromCodePoint(cp));
}

function hasContent(value: string): boolean {
  for (const ch of value) if (LETTER_OR_NUMBER.test(ch)) return true;
  return false;
}

/** Python's str.split(): runs of whitespace separate, no empty parts. */
export function split(value: string): string[] {
  return value.match(/\S+/gu) ?? [];
}

function strip(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isSpace(value[start]!)) start += 1;
  while (end > start && isSpace(value[end - 1]!)) end -= 1;
  return value.slice(start, end);
}

function cpLen(value: string): number {
  return Array.from(value).length;
}

function cpAt(value: string, index: number): number {
  return value.codePointAt(index)!;
}

function cpBefore(value: string, index: number): number {
  const low = value.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = value.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return value.codePointAt(index - 2)!;
  }
  return low;
}

function cpSize(cp: number): number {
  return cp > 0xffff ? 2 : 1;
}

/** Comparable form: NFC, lower case, straight apostrophe, no punctuation at the edges. */
export function normWord(raw: string): string {
  const s = raw.normalize('NFC').toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");
  let start = 0;
  let end = s.length;
  while (start < end && !isWordChar(cpAt(s, start))) start += cpSize(cpAt(s, start));
  while (end > start && !isWordChar(cpBefore(s, end))) end -= cpSize(cpBefore(s, end));
  return s.slice(start, end);
}

/** NFC, whitespace collapsed to single spaces, trimmed. */
export function normText(raw: string): string {
  return split(raw.normalize('NFC')).join(' ');
}

/** One word: raw text and the indexes of its first/last piece and first/last piece with letters or digits (-1 if none). */
interface Group {
  raw: string;
  first: number;
  last: number;
  firstContent: number;
  lastContent: number;
}

/**
 * Merges sub-word pieces into words. A piece starts a new word when it begins with the
 * SentencePiece marker U+2581 or a space, or is a CJK character.
 */
export function groupTokens(tokens: readonly string[]): Group[] {
  const groups: Group[] = [];
  let newWord = true;
  for (const [k, token] of tokens.entries()) {
    const body = token.replace(/\u2581/g, ' ');
    const core = strip(body);
    if (core.length === 0 || SPECIAL.test(core)) {
      newWord = true;
      continue;
    }
    const starts = body[0] === ' ';
    const ends = body[body.length - 1] === ' ';
    const parts = split(core);
    for (const [n, part] of parts.entries()) {
      const content = hasContent(part);
      if (n > 0 || starts || newWord || groups.length === 0 || isCjk(cpAt(part, 0))) {
        groups.push({ raw: part, first: k, last: k, firstContent: content ? k : -1, lastContent: content ? k : -1 });
      } else {
        const group = groups[groups.length - 1]!;
        group.raw += part;
        group.last = k;
        if (content) {
          if (group.firstContent < 0) group.firstContent = k;
          group.lastContent = k;
        }
      }
      newWord = false;
    }
    const lastPart = parts[parts.length - 1]!;
    newWord = ends || isCjk(cpBefore(lastPart, lastPart.length));
  }
  return groups;
}

/**
 * For vocabularies without word markers: assigns pieces to the words of the model's own text
 * by character count. Null when the characters do not line up.
 */
export function regroupByText(tokens: readonly string[], text: string): Group[] | null {
  const words = split(text);
  const flat: number[] = [];
  for (const [k, token] of tokens.entries()) {
    const core = strip(token.replace(/\u2581/g, ' '));
    if (core.length === 0 || SPECIAL.test(core)) continue;
    for (let n = 0; n < cpLen(core.replace(/ /g, '')); n += 1) flat.push(k);
  }
  if (words.length === 0 || flat.length !== words.reduce((sum, word) => sum + cpLen(word), 0)) return null;
  const groups: Group[] = [];
  let pos = 0;
  for (const word of words) {
    const n = cpLen(word);
    const first = flat[pos]!;
    const last = flat[pos + n - 1]!;
    pos += n;
    const content = hasContent(word);
    groups.push({ raw: word, first, last, firstContent: content ? first : -1, lastContent: content ? last : -1 });
  }
  return groups;
}

/** Kotlin's Math.rint: nearest integer, ties to even. */
export function rint(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Words with absolute times in ms. `times` are the pieces' start times in seconds from the
 * chunk start. A word starts at its first piece with letters or digits and ends at the next
 * word's start or its last piece's time + `tailMs`, whichever is first.
 */
export function buildWords(
  tokens: readonly string[],
  times: readonly number[],
  text: string,
  chunkStartMs: number,
  chunkLenMs: number,
  tailMs = TAIL_MS,
): Word[] {
  let groups = groupTokens(tokens);
  const textWords = split(text).length;
  if (textWords >= 2 && groups.length * 2 <= textWords) {
    const regrouped = regroupByText(tokens, text);
    if (regrouped) groups = regrouped;
  }
  const items: Array<{ w: string; s: number; lastT: number }> = [];
  for (const group of groups) {
    const w = normWord(group.raw);
    if (w.length === 0) continue;
    const a = group.firstContent >= 0 ? group.firstContent : group.first;
    const b = group.lastContent >= 0 ? group.lastContent : group.last;
    const start = times[a];
    const last = times[b];
    if (start === undefined || last === undefined) continue;
    items.push({ w, s: start * 1000, lastT: last * 1000 });
  }
  const out: Word[] = [];
  let prev = 0;
  for (const [k, item] of items.entries()) {
    const s = Math.min(Math.max(item.s, prev, 0), chunkLenMs);
    const next = Math.max(k + 1 < items.length ? items[k + 1]!.s : chunkLenMs, s);
    let e = Math.min(next, item.lastT + tailMs);
    e = Math.min(Math.max(e, s + 1), Math.max(next, s + 1), Math.max(chunkLenMs, s + 1));
    out.push({ w: item.w, startMs: chunkStartMs + rint(s), endMs: chunkStartMs + rint(e) });
    prev = s;
  }
  return out;
}

/** Spreads words evenly by letters over a segment; only when the pieces cannot be used. */
export function interpolate(text: string, startMs: number, endMs: number): Word[] {
  const items = split(text).map(normWord).filter((word) => word.length > 0);
  const total = Math.max(1, items.reduce((sum, word) => sum + cpLen(word), 0));
  let pos = 0;
  return items.map((w) => {
    const a = startMs + ((endMs - startMs) * pos) / total;
    pos += cpLen(w);
    const b = startMs + ((endMs - startMs) * pos) / total;
    return { w, startMs: rint(a), endMs: rint(b) };
  });
}

/**
 * One recognised chunk as a transcript segment, or null when nothing was heard. Text in
 * capitals only (the English model's output) is lower-cased, like the app's "auto" mode.
 */
export function segment(rawText: string, rawTokens: readonly string[], times: readonly number[], startMs: number, endMs: number): Segment | null {
  let text = normText(rawText);
  if (text.length === 0) return null;
  let tokens = [...rawTokens];
  const upper = /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text);
  if (upper) {
    text = text.toLowerCase();
    tokens = tokens.map((token) => token.toLowerCase());
  }
  const words = tokens.length > 0 && times.length === tokens.length ? buildWords(tokens, times, text, startMs, endMs - startMs) : interpolate(text, startMs, endMs);
  return { startMs, endMs, text, words };
}
