// Stage 1: find the span of the book each audio track covers. Pure functions.
//
// The book is one stream of normalised words. For each track: word n-grams that occur once
// in the book and once in the track's transcript, the longest increasing chain, cut where
// the chain jumps further through the book than the elapsed time allows, keep the piece
// with most anchors plus close neighbours that are strong enough. Then pick an ordered,
// non-overlapping subset of tracks (most anchors in total) and give each a status.
import { anchorPairs, chainOf, gramKeys, uniqueIndex } from './ngram.ts';
import type { Book, Transcript } from './streams.ts';
import type { BookPlace, ChapterEntry, ChapterStatus, ChapterSummary, NoAudioSection, SentenceIn, TrackIn, Verdict } from './types.ts';

export interface ChapterOpts {
  /** n-gram size for chapter matching */
  k1: number;
  /** book words per second of audio above which the chain is cut */
  maxWps: number;
  /** words allowed on top of maxWps * seconds */
  jumpSlack: number;
  /** anchors a piece needs to be kept next to the main piece */
  minPiece: number;
  /** book words a kept piece may be away from the main piece */
  maxSkipWords: number;
  /** anchors for status 'matched' */
  minAnchors: number;
  /** anchors per transcript word for status 'matched' */
  minDensity: number;
  /** transcript words for a track to count as speech */
  minWords: number;
  /** density that gives confidence 1 */
  fullDensity: number;
  /** book words two neighbouring spans may overlap before one is dropped */
  overlapTol: number;
  /**
   * Stage 1 matches a track that lasts at least 1.5 times this many seconds as pieces of
   * about this length, then joins the pieces it keeps (0 or unset: every track whole).
   */
  splitSec?: number | undefined;
}

export interface Candidate {
  /** index into tracks */
  track: number;
  /** transcript words used */
  words: number;
  /** unique-unique pairs */
  pairs: number;
  /** chain length before cutting */
  chain: number;
  /** anchors kept */
  anchors: number;
  piecesKept: number;
  piecesDropped: number;
  anchorsDropped: number;
  /** first book word of the span (-1 none) */
  a: number;
  /** one past the last book word of the span */
  b: number;
  /** ms of the first kept anchor */
  tA: number;
  /** ms of the last kept anchor */
  tB: number;
  /** kept anchors (transcript positions) */
  ti?: Int32Array;
  /** kept anchors (book positions) */
  bj?: Int32Array;
  /** a track matched in pieces: the book ranges [a, b) of the pieces kept (coverage counts only these) */
  cover?: Array<[number, number]>;
}

export interface Span {
  a: number;
  b: number;
}

/**
 * Split a chain into pieces where the book jumps further than time allows, keep the main
 * piece and its strong close neighbours.
 */
export function keepMainPieces(tr: Transcript, ti: Int32Array, bj: Int32Array, _k: number, o: ChapterOpts): { ti: Int32Array; bj: Int32Array; kept: number; dropped: number; anchorsDropped: number } {
  const K = ti.length;
  if (K === 0) return { ti, bj, kept: 0, dropped: 0, anchorsDropped: 0 };
  const cuts = [0];
  for (let p = 1; p < K; p++) {
    const dt = Math.max(0, tr.start[ti[p]!]! - tr.start[ti[p - 1]!]!) / 1000;
    const dj = bj[p]! - bj[p - 1]!;
    if (dj > o.maxWps * dt + o.jumpSlack) cuts.push(p);
  }
  cuts.push(K);
  const pieces: Array<{ from: number; to: number; n: number }> = [];
  for (let c = 0; c + 1 < cuts.length; c++) pieces.push({ from: cuts[c]!, to: cuts[c + 1]!, n: cuts[c + 1]! - cuts[c]! });
  let main = 0;
  for (let p = 1; p < pieces.length; p++) if (pieces[p]!.n > pieces[main]!.n) main = p;
  let lo = main, hi = main;
  while (lo > 0) {
    const P = pieces[lo - 1]!;
    if (P.n >= o.minPiece && bj[pieces[lo]!.from]! - bj[P.to - 1]! <= o.maxSkipWords) lo--;
    else break;
  }
  while (hi + 1 < pieces.length) {
    const P = pieces[hi + 1]!;
    if (P.n >= o.minPiece && bj[P.from]! - bj[pieces[hi]!.to - 1]! <= o.maxSkipWords) hi++;
    else break;
  }
  const from = pieces[lo]!.from, to = pieces[hi]!.to;
  return {
    ti: ti.slice(from, to), bj: bj.slice(from, to), kept: hi - lo + 1, dropped: pieces.length - (hi - lo + 1),
    anchorsDropped: K - (to - from),
  };
}

/** Per-track chains against the whole book. */
export function chapterCandidates(book: Book, trs: ReadonlyArray<Transcript | null>, o: ChapterOpts): Candidate[] {
  const bUniq = uniqueIndex(gramKeys(book.ids, 0, book.n, o.k1));
  return trs.map((tr, t) => {
    if (!tr) return emptyCandidate(t, 0);
    const cuts = o.splitSec ? pieceCuts(tr, o.splitSec) : null;
    return cuts ? joinedCandidate(book, tr, t, cuts, bUniq, o) : rangeCandidate(book, tr, t, 0, tr.n, bUniq, o);
  });
}

/** The chain of transcript words [w0, w1) of track t against the whole book. */
function rangeCandidate(book: Book, tr: Transcript, t: number, w0: number, w1: number, bUniq: Map<number, number>, o: ChapterOpts): Candidate {
  const k = o.k1;
  const pr = anchorPairs(tr.ids, w0, w1, book.ids, 0, book.n, k, bUniq);
  const { ti, bj } = chainOf(pr);
  const kept = keepMainPieces(tr, ti, bj, k, o);
  const K = kept.ti.length;
  return {
    track: t, words: w1 - w0, pairs: pr.ti.length, chain: ti.length, anchors: K,
    piecesKept: kept.kept, piecesDropped: kept.dropped, anchorsDropped: kept.anchorsDropped,
    a: K ? kept.bj[0]! : -1, b: K ? kept.bj[K - 1]! + k : -1,
    tA: K ? tr.start[kept.ti[0]!]! : -1, tB: K ? tr.end[kept.ti[K - 1]! + k - 1]! : -1,
    ti: kept.ti, bj: kept.bj,
  };
}

/**
 * Where a long track is cut into stage 1 pieces: the first word of each piece (by start
 * time, equal slices of the track), then the word count. Null when the track lasts less
 * than 1.5 pieces.
 *
 * One chain over a whole audiobook in one file is cut where the book jumps further than
 * the time allows, and only the main piece and close neighbours are kept: a recording that
 * leaves out more than maxSkipWords of the book (a skipped chapter, an abridged reading)
 * then lost all the text on the shorter side. Matched in pieces, like a book in one track
 * per chapter, each piece keeps its own text.
 */
export function pieceCuts(tr: Transcript, splitSec: number): number[] | null {
  if (tr.n === 0) return null;
  const dur = tr.durationMs > 0 ? tr.durationMs : tr.end[tr.n - 1]!;
  const pieces = Math.round(dur / (splitSec * 1000));
  if (!(pieces >= 2)) return null;
  const cuts = [0];
  let i = 0;
  for (let p = 1; p < pieces; p++) {
    const at = (p * dur) / pieces;
    while (i < tr.n && tr.start[i]! < at) i++;
    cuts.push(i);
  }
  cuts.push(tr.n);
  return cuts;
}

/**
 * Book words two neighbouring pieces of one track may overlap: the pieces follow each other
 * in time, so only a passage read twice across a cut (a retake left in) makes them overlap.
 */
const PIECE_OVERLAP_TOL = 400;

/**
 * One candidate for a track matched in pieces: the ordered pieces with most anchors
 * (orderTracks over the pieces), joined; the span runs from the first kept piece's start to
 * the last one's end.
 */
function joinedCandidate(book: Book, tr: Transcript, t: number, cuts: readonly number[], bUniq: Map<number, number>, o: ChapterOpts): Candidate {
  const parts: Candidate[] = [];
  for (let p = 0; p + 1 < cuts.length; p++) parts.push(rangeCandidate(book, tr, t, cuts[p]!, cuts[p + 1]!, bUniq, o));
  const chosen = orderTracks(parts, { ...o, overlapTol: Math.max(o.overlapTol, PIECE_OVERLAP_TOL) });
  const out = emptyCandidate(t, tr.n);
  const ti: number[] = [], bj: number[] = [];
  const cover: Array<[number, number]> = [];
  for (let p = 0; p < parts.length; p++) {
    const c = parts[p]!;
    out.pairs += c.pairs;
    out.chain += c.chain;
    if (!chosen[p]) {
      out.piecesDropped += c.piecesKept + c.piecesDropped;
      out.anchorsDropped += c.anchors + c.anchorsDropped;
      continue;
    }
    if (out.a < 0) {
      out.a = c.a;
      out.tA = c.tA;
    }
    out.b = Math.max(out.b, c.b);
    out.tB = c.tB;
    cover.push([c.a, c.b]);
    out.anchors += c.anchors;
    out.piecesKept += c.piecesKept;
    out.piecesDropped += c.piecesDropped;
    out.anchorsDropped += c.anchorsDropped;
    for (const x of c.ti!) ti.push(x);
    for (const x of c.bj!) bj.push(x);
  }
  out.ti = Int32Array.from(ti);
  out.bj = Int32Array.from(bj);
  out.cover = cover;
  return out;
}

export function emptyCandidate(t: number, words: number): Candidate {
  return { track: t, words, pairs: 0, chain: 0, anchors: 0, piecesKept: 0, piecesDropped: 0, anchorsDropped: 0, a: -1, b: -1, tA: -1, tB: -1 };
}

/**
 * Choose an ordered, non-overlapping subset of candidate spans with the most anchors.
 * Tracks are in order, so a chosen track's span must start at or after the previous one's end.
 * @returns 1 for chosen
 */
export function orderTracks(cands: readonly Candidate[], o: ChapterOpts): Uint8Array {
  const T = cands.length;
  const best = new Float64Array(T), from = new Int32Array(T).fill(-1);
  const ok = cands.map((c) => c.anchors >= 3 && c.a >= 0);
  let top = -1;
  for (let t = 0; t < T; t++) {
    if (!ok[t]) continue;
    const ct = cands[t]!;
    best[t] = ct.anchors;
    for (let u = 0; u < t; u++) {
      if (!ok[u]) continue;
      const cu = cands[u]!;
      if (cu.b <= ct.a + o.overlapTol && cu.a < ct.a && best[u]! + ct.anchors > best[t]!) {
        best[t] = best[u]! + ct.anchors;
        from[t] = u;
      }
    }
    if (top < 0 || best[t]! > best[top]!) top = t;
  }
  const chosen = new Uint8Array(T);
  for (let t = top; t >= 0; t = from[t]!) chosen[t] = 1;
  return chosen;
}

export interface ChapterStage {
  chosen: Uint8Array;
  spans: Array<Span | null>;
  map: ChapterEntry[];
  summary: ChapterSummary;
}

/**
 * Status, confidence, book span details per track, and the verdict for the whole book.
 * Mutates nothing; returns the chapter map and the chosen spans.
 */
export function summarizeChapters(book: Book, sentences: readonly SentenceIn[], tracks: readonly TrackIn[], trs: ReadonlyArray<Transcript | null>, cands: readonly Candidate[], o: ChapterOpts): ChapterStage {
  const chosen = orderTracks(cands, o);
  // clip small overlaps between chosen neighbours at the midpoint
  const spans: Array<Span | null> = cands.map((c, t) => (chosen[t] ? { a: c.a, b: c.b } : null));
  let prev = -1;
  for (let t = 0; t < spans.length; t++) {
    const s = spans[t];
    if (!s) continue;
    if (prev >= 0) {
      const p = spans[prev]!;
      if (p.b > s.a) {
        const mid = (p.b + s.a) >> 1;
        p.b = Math.max(p.a + 1, mid);
        s.a = Math.max(p.b, s.a);
      }
    }
    prev = t;
  }
  const where = (j: number): BookPlace => {
    const s = book.sent[Math.min(book.n - 1, Math.max(0, j))]!;
    const S = sentences[s]!;
    return { word: j, sentence: s, section: S.section, chapter: S.chapter || '' };
  };
  const map: ChapterEntry[] = [];
  let speech = 0, matched = 0, weak = 0, noText = 0, conflict = 0, missing = 0, anchorsAll = 0, wordsAll = 0;
  const covered = new Uint8Array(book.n);
  for (let t = 0; t < cands.length; t++) {
    const c = cands[t]!, tr = trs[t];
    const density = c.words ? c.anchors / c.words : 0;
    let status: ChapterStatus;
    if (!tr) status = 'noTranscript';
    else if (!chosen[t]) status = c.anchors >= 3 ? 'conflict' : 'noText';
    else if (c.anchors >= o.minAnchors && density >= o.minDensity) status = 'matched';
    else if (c.anchors >= 3) status = 'weak';
    else status = 'noText';
    const s = spans[t];
    const isSpeech = !!tr && tr.n >= o.minWords;
    if (isSpeech) speech++;
    if (status === 'matched') matched++;
    else if (status === 'weak') weak++;
    else if (status === 'noText') noText++;
    else if (status === 'conflict') conflict++;
    else missing++;
    if (tr) {
      anchorsAll += c.anchors;
      wordsAll += c.words;
    }
    if (s && status === 'matched') {
      // a track matched in pieces covers only its pieces' text (a recording in one file that
      // leaves out a chapter does not cover that chapter)
      const ranges: Array<[number, number]> = c.cover ?? [[s.a, s.b]];
      for (const [a, b] of ranges) for (let j = Math.max(a, s.a); j < Math.min(b, s.b); j++) covered[j] = 1;
    }
    const secs = c.tB > c.tA ? (c.tB - c.tA) / 1000 : 0;
    const track = tracks[t]!;
    map.push({
      track: track.id, title: track.title || '', status,
      conf: status === 'matched' || status === 'weak' ? round2(Math.min(1, density / o.fullDensity)) : 0,
      words: c.words, anchors: c.anchors, anchorsPer1000: round2(1000 * density),
      book: s ? { start: where(s.a), end: where(s.b - 1), words: s.b - s.a } : null,
      anchorMs: s ? [Math.round(c.tA), Math.round(c.tB)] : null,
      piecesDropped: c.piecesDropped,
      wordsPerSec: s && secs > 0 ? round2((s.b - s.a) / secs) : null,
    });
  }
  let cov = 0;
  for (let j = 0; j < book.n; j++) cov += covered[j]!;
  const noAudio = sectionsWithoutAudio(book, sentences, covered);
  const ratio = speech ? matched / speech : 0;
  const coverage = book.n ? cov / book.n : 0;
  let verdict: Verdict;
  if (matched === 0 || (ratio < 0.2 && coverage < 0.1)) verdict = 'wrong-book';
  else if (ratio >= 0.85 && coverage >= 0.8) verdict = 'match';
  else verdict = 'partial';
  return {
    chosen, spans, map,
    summary: {
      verdict, message: `${matched} of ${speech} tracks with speech matched`,
      tracks: cands.length, speechTracks: speech, matched, weak, noText, conflict, noTranscript: missing,
      bookWordsCovered: cov, bookWords: book.n, coverage: round4(coverage),
      anchorsPer1000: wordsAll ? round2((1000 * anchorsAll) / wordsAll) : 0,
      noAudioSections: noAudio,
    },
  };
}

/** Spine sections with (almost) no audio: under 10 % of their words covered. */
export function sectionsWithoutAudio(book: Book, sentences: readonly SentenceIn[], covered: Uint8Array): NoAudioSection[] {
  const secWords = new Map<number, number>(), secCov = new Map<number, number>();
  for (let j = 0; j < book.n; j++) {
    const sec = book.sentSection[book.sent[j]!]!;
    secWords.set(sec, (secWords.get(sec) || 0) + 1);
    if (covered[j]) secCov.set(sec, (secCov.get(sec) || 0) + 1);
  }
  const noAudio: NoAudioSection[] = [];
  for (const [sec, w] of secWords) {
    if ((secCov.get(sec) || 0) >= 0.1 * w) continue;
    const firstSent = sentences.findIndex((x) => x.section === sec);
    noAudio.push({ section: sec, chapter: firstSent >= 0 ? sentences[firstSent]!.chapter || '' : '', words: w });
  }
  return noAudio;
}

export function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
export function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}
