// Book and transcript word streams. Pure functions.
//
// Both sides are normalised with the same function and share one vocabulary, so word
// equality is an integer comparison. Every book word keeps its sentence index and its
// character position (for interpolation); every transcript word keeps its time.
import { F_NUM, HEADING_WORDS, enCardinal, foldKey, isNumberWord, normalizeText, romanValue, viCardinal, viToneKey, type Lang, type NormResult } from './normalize.ts';
import type { SentenceIn, TranscriptIn, TxWord } from './types.ts';

/** Transcript word that is a number word ("twenty", "hai"). */
export const F_NUMWORD = 4;

export interface Vocab {
  map: Map<string, number>;
  list: string[];
  fold: Map<string, number>;
  foldOf: number[];
}

export function createVocab(): Vocab {
  return { map: new Map(), list: [], fold: new Map(), foldOf: [] };
}
function idOf(v: Vocab, w: string): number {
  let id = v.map.get(w);
  if (id === undefined) {
    id = v.list.length;
    v.map.set(w, id);
    v.list.push(w);
  }
  return id;
}
/** Fold id of word id `id` (cached per word id). */
function foldIdOf(v: Vocab, id: number, lang: Lang): number {
  const c = v.foldOf[id];
  if (c !== undefined) return c;
  const k = foldKey(v.list[id]!, lang);
  let f = v.fold.get(k);
  if (f === undefined) {
    f = v.fold.size;
    v.fold.set(k, f);
  }
  v.foldOf[id] = f;
  return f;
}

export interface Book {
  lang: Lang;
  /** words */
  n: number;
  /** sentences */
  nSent: number;
  /** normalised words */
  words: string[];
  ids: Int32Array;
  foldIds: Int32Array;
  /** F_NUM / F_ABBR */
  flags: Uint8Array;
  /** sentence index per word */
  sent: Int32Array;
  /** character position of each word in the whole book */
  pos: Float64Array;
  /** character position after each word */
  posEnd: Float64Array;
  /** first word of each sentence (the next sentence's first word when it has none) */
  sentFirst: Int32Array;
  /** words per sentence */
  sentLen: Int32Array;
  /** character position where each sentence starts */
  sentPos: Float64Array;
  /** character position where each sentence ends */
  sentPosEnd: Float64Array;
  /** spine section per sentence */
  sentSection: Int32Array;
  vocab: Vocab;
}

/** @param sentences in reading order */
export function buildBook(sentences: readonly SentenceIn[], opts: { lang: Lang; vocab?: Vocab }): Book {
  const lang = opts.lang;
  const vocab = opts.vocab || createVocab();
  const nSent = sentences.length;
  const words: string[] = [], ids: number[] = [], foldIds: number[] = [], flags: number[] = [], sent: number[] = [], pos: number[] = [], posEnd: number[] = [];
  const sentFirst = new Int32Array(nSent), sentLen = new Int32Array(nSent);
  const sentPos = new Float64Array(nSent), sentPosEnd = new Float64Array(nSent), sentSection = new Int32Array(nSent);
  let base = 0;
  for (let s = 0; s < nSent; s++) {
    const S = sentences[s]!;
    const r = normalizeText(S.text || '', lang, { headings: true });
    sentFirst[s] = words.length;
    sentLen[s] = r.tokens.length;
    sentPos[s] = base;
    sentSection[s] = S.section | 0;
    for (let x = 0; x < r.tokens.length; x++) {
      const w = r.tokens[x]!;
      words.push(w);
      const id = idOf(vocab, w);
      ids.push(id);
      foldIds.push(foldIdOf(vocab, id, lang));
      flags.push(r.flags[x]!);
      sent.push(s);
      pos.push(base + r.offs[x]!);
      const nextOff = x + 1 < r.tokens.length ? r.offs[x + 1]! : r.length;
      posEnd.push(base + Math.min(nextOff, r.offs[x]! + w.length));
    }
    sentPosEnd[s] = base + r.length;
    base += r.length + 1;
  }
  return {
    lang, n: words.length, nSent, words,
    ids: Int32Array.from(ids), foldIds: Int32Array.from(foldIds), flags: Uint8Array.from(flags),
    sent: Int32Array.from(sent), pos: Float64Array.from(pos), posEnd: Float64Array.from(posEnd),
    sentFirst, sentLen, sentPos, sentPosEnd, sentSection, vocab,
  };
}

export interface Transcript {
  track: string;
  n: number;
  words: string[];
  ids: Int32Array;
  foldIds: Int32Array;
  /** F_NUM (spelled from digits) / F_NUMWORD */
  flags: Uint8Array;
  /** ms from the start of the track */
  start: Float64Array;
  end: Float64Array;
  /** segment index per word */
  seg: Int32Array;
  /** times come from the model's own word times */
  wordTimes: boolean;
  durationMs: number;
  /** ms */
  segStarts: number[];
  /** ms */
  segEnds: number[];
  /** speech atoms [startMs, endMs] from the VAD, when the file has them */
  atoms: number[][];
}

export interface TranscriptOptions {
  lang: Lang;
  vocab: Vocab;
  /** 'segments' ignores word times and spreads each segment's words over it by character count. */
  times?: 'auto' | 'segments' | undefined;
  durationMs?: number | undefined;
  /** Keep only words that start inside one of these [fromMs, toMs) windows (quick mode). */
  windows?: number[][] | undefined;
}

export function buildTranscript(tx: TranscriptIn, opts: TranscriptOptions): Transcript {
  const { lang, vocab } = opts;
  const useWords = opts.times !== 'segments' && tx.wordTimes !== false && (tx.segments || []).some((s) => Array.isArray(s.words) && s.words.length > 0);
  const words: string[] = [], ids: number[] = [], foldIds: number[] = [], flags: number[] = [], start: number[] = [], end: number[] = [], seg: number[] = [];
  const segStarts: number[] = [], segEnds: number[] = [];
  const win = opts.windows;
  const inWin = (t: number): boolean => {
    if (!win) return true;
    for (const [a, b] of win) if (t >= a! && t < b!) return true;
    return false;
  };
  const push = (w: string, f: number, s: number, e: number, g: number): void => {
    if (!inWin(s)) return;
    words.push(w);
    const id = idOf(vocab, w);
    ids.push(id);
    foldIds.push(foldIdOf(vocab, id, lang));
    flags.push(f | (isNumberWord(w, lang) ? F_NUMWORD : 0));
    start.push(s);
    end.push(Math.max(e, s + 1));
    seg.push(g);
  };
  // most words repeat: normalise each distinct spelling once
  const memo = new Map<string, NormResult>();
  const normWord = (w: string): NormResult => {
    let r = memo.get(w);
    if (!r) {
      r = normalizeText(w, lang);
      memo.set(w, r);
    }
    return r;
  };
  // A recogniser with casing may write a spoken chapter number as a roman numeral ("V" for
  // "five", guilt ch05; "CHAPTER V", en-pd ch05). The word is spelled out as a number
  // wildcard when it follows a heading word, or when the model's raw spelling is an
  // upper-case numeral of value 2 or more that opens a segment or follows a pause.
  const romanHeading = (W: TxWord, r: NormResult, prevTok: string, afterPause: boolean): NormResult => {
    if (r.tokens.length !== 1 || r.flags[0]! & F_NUM) return r;
    const rv = romanValue(r.tokens[0]!);
    if (rv <= 0 || rv > 100) return r;
    const raw = typeof W.raw === 'string' ? W.raw.replace(/[.:,]$/, '') : '';
    const upper = rv >= 2 && /^[IVXLC]+$/.test(raw) && afterPause;
    if (!HEADING_WORDS.has(prevTok) && !upper) return r;
    const ws = (lang === 'vi' ? viCardinal(rv) : enCardinal(rv)).map((w) => (lang === 'vi' ? viToneKey(w) : w));
    const span = Math.max(1, r.length);
    return { tokens: ws, offs: ws.map((_, x) => (x * span) / ws.length), flags: ws.map(() => F_NUM), length: r.length };
  };
  let prevTok = '', prevEnd = -1e9;
  const atoms = tx.vad && Array.isArray(tx.vad.atomsMs) ? tx.vad.atomsMs : [];
  const segs = tx.segments || [];
  for (let g = 0; g < segs.length; g++) {
    const S = segs[g]!;
    segStarts.push(S.startMs);
    segEnds.push(S.endMs);
    if (useWords && Array.isArray(S.words) && S.words.length) {
      let firstInSeg = true;
      for (const W of S.words) {
        if (win && !inWin(W.startMs)) continue;
        const r = romanHeading(W, normWord(W.w), prevTok, firstInSeg || W.startMs - prevEnd >= 700);
        firstInSeg = false;
        prevEnd = W.endMs;
        if (r.tokens.length) prevTok = r.tokens[r.tokens.length - 1]!;
        const len = Math.max(1, r.length);
        const dur = Math.max(1, W.endMs - W.startMs);
        for (let x = 0; x < r.tokens.length; x++) {
          const s0 = W.startMs + (r.offs[x]! / len) * dur;
          const s1 = x + 1 < r.tokens.length ? W.startMs + (r.offs[x + 1]! / len) * dur : W.endMs;
          push(r.tokens[x]!, r.flags[x]! & F_NUM, s0, s1, g);
        }
      }
    } else {
      // segment times only: spread the segment's words over it by character count
      if (win && !win.some(([a, b]) => S.endMs > a! && S.startMs < b!)) continue;
      const r = normalizeText(S.text || '', lang);
      const len = Math.max(1, r.length);
      const dur = Math.max(1, S.endMs - S.startMs);
      for (let x = 0; x < r.tokens.length; x++) {
        const s0 = S.startMs + (r.offs[x]! / len) * dur;
        const s1 = S.startMs + (Math.min(r.length, r.offs[x]! + r.tokens[x]!.length) / len) * dur;
        push(r.tokens[x]!, r.flags[x]! & F_NUM, s0, s1, g);
      }
    }
  }
  const durationMs = opts.durationMs ?? (tx.audioSec ? tx.audioSec * 1000 : end.length ? end[end.length - 1]! : 0);
  return {
    track: tx.track, n: words.length, words,
    ids: Int32Array.from(ids), foldIds: Int32Array.from(foldIds), flags: Uint8Array.from(flags),
    start: Float64Array.from(start), end: Float64Array.from(end), seg: Int32Array.from(seg),
    wordTimes: useWords, durationMs, segStarts, segEnds, atoms,
  };
}
