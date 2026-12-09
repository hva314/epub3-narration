// Audiobook-to-ebook sentence aligner. Pure entry point: data in, cue file object out.
//
//   alignBook({sentences, tracks, transcripts}, options) -> {cues, audioOnly, chapterMap, stats}
//
// sentences:   shared sentences.json array
// tracks:      the audio tracks in book order
// transcripts: array parallel to tracks, each a shared transcript object or null (missing)
import type { Clock } from '../clock.ts';
import { chapterCandidates, emptyCandidate, sectionsWithoutAudio, summarizeChapters, type Candidate, type ChapterStage } from './chapters.ts';
import { makeCues } from './cues.ts';
import { anchorPairs, chainOf, dropStrays, gramKeys, uniqueIndex, type Anchors } from './ngram.ts';
import { guessLang, type Lang } from './normalize.ts';
import { buildBook, buildTranscript, createVocab, type Book, type Transcript } from './streams.ts';
import type { AlignInput, AlignOptions, AlignResult, BookPlace, ChapterEntry, FullStats, StageMs } from './types.ts';
import { alignTrackWords, type BookSink, type TrackWordStats } from './words.ts';

export const DEFAULTS: Readonly<AlignOptions> = Object.freeze({
  lang: 'auto', mode: 'chapter', quick: false, quickSec: 75, times: 'auto', margin: 400,
  k1: 5, k2: 4, minK: 2, maxCells: 4e6, edgeWords: 600, edgeBook: 600,
  maxWps: 6, jumpSlack: 100, minPiece: 4, maxSkipWords: 5000,
  minAnchors: 6, minDensity: 0.02, minWords: 20, fullDensity: 0.1, overlapTol: 20,
  subTiming: 'sandwich', pauseMs: 1200, tailMs: 250,
  snap: 'none', snapMs: 400, snapAll: false, snapGapMs: 1000, minSilenceMs: 250,
  edgeMaxWords: 12, minAudioOnlyMs: 1000, unreadWordShare: 0.3, unreadTimeShare: 0.5,
});

/** The word alignment behind the cues, for analysis tools (`options.internals`). */
export interface AlignInternals {
  book: Book;
  trs: Array<Transcript | null>;
  sink: BookSink;
  chap: ChapterStage;
  trackStats: Array<TrackWordStats | null>;
  lang: Lang;
}

/**
 * @param clock times the stages (stats.ms); without one every stage reads 0, so the result
 *   is a pure function of the input and options
 */
export function alignBook(input: AlignInput, options: Partial<AlignOptions> = {}, clock?: Clock): AlignResult {
  const o: AlignOptions = { ...DEFAULTS, ...options };
  const now = clock ? (): number => clock.now() : (): number => 0;
  const since = (t: number): number => Math.round((now() - t) * 10) / 10;
  const { sentences, tracks, transcripts } = input;
  let t0 = now();
  const lang: Lang = o.lang === 'auto' ? guessLang(sentences.slice(0, 3000).map((s) => s.text || '')) : o.lang;
  const vocab = createVocab();
  const book = buildBook(sentences, { lang, vocab });
  const ms: StageMs = { book: since(t0), transcripts: 0, chapters: 0 };
  t0 = now();
  const trs: Array<Transcript | null> = tracks.map((t, x) => {
    const tx = transcripts[x];
    if (!tx) return null;
    const durationMs = t.durationSec ? t.durationSec * 1000 : undefined;
    const windows = o.quick && durationMs ? [[0, o.quickSec * 1000], [Math.max(o.quickSec * 1000, durationMs - o.quickSec * 1000), durationMs + 1]] : undefined;
    return buildTranscript(tx, { lang, vocab, times: o.times, durationMs, windows });
  });
  ms.transcripts = since(t0);

  const T = tracks.length;
  const sink: BookSink = { ti: new Int32Array(book.n).fill(-1), kind: new Uint8Array(book.n), track: new Int32Array(book.n).fill(-1) };
  const trackStats: Array<TrackWordStats | null> = [];
  let chap: ChapterStage;
  let pre: Array<Anchors | null> = new Array<Anchors | null>(T).fill(null);
  t0 = now();
  if (o.mode === 'global' && !o.quick) {
    const g = globalChain(book, trs, o);
    pre = g.perTrack;
    chap = summarizeChapters(book, sentences, tracks, trs, g.cands, o);
  } else {
    const cands = chapterCandidates(book, trs, o);
    chap = summarizeChapters(book, sentences, tracks, trs, cands, o);
  }
  ms.chapters = since(t0);

  if (o.quick) {
    return {
      cues: [], audioOnly: [], chapterMap: chap.map,
      stats: { version: 1, mode: 'quick', lang, quickSec: o.quickSec, bookWords: book.n, sentences: book.nSent, chapters: chap.summary, ms, options: o },
    };
  }

  // stage 2: words inside each track's window, in track order
  t0 = now();
  let claimedEnd = 0;
  const usable = chap.map.map((e) => e.status === 'matched' || e.status === 'weak');
  for (let t = 0; t < T; t++) {
    const tr = trs[t], span = chap.spans[t];
    if (!tr || !usable[t] || !span) {
      trackStats.push(null);
      continue;
    }
    let next = book.n;
    for (let u = t + 1; u < T; u++) {
      const sp = chap.spans[u];
      if (usable[u] && sp) {
        next = sp.a;
        break;
      }
    }
    const b0 = Math.max(claimedEnd, span.a - o.margin), b1 = Math.min(next, span.b + o.margin);
    let p = pre[t];
    if (p) {
      // global mode: keep only anchors inside the window
      const ki: number[] = [], kj: number[] = [];
      for (let x = 0; x < p.ti.length; x++) {
        if (p.bj[x]! >= b0 && p.bj[x]! + o.k1 <= b1) {
          ki.push(p.ti[x]!);
          kj.push(p.bj[x]!);
        }
      }
      p = { ti: Int32Array.from(ki), bj: Int32Array.from(kj) };
    }
    const st = alignTrackWords(book, tr, t, b0, Math.max(b0, b1), sink, { ...o, k2: p ? o.k1 : o.k2 }, p);
    trackStats.push(st);
    if (st.lastB >= 0) claimedEnd = st.lastB + 1;
  }
  ms.words = since(t0);
  t0 = now();
  const res = makeCues(book, sentences, tracks, trs, sink, o);
  ms.cues = since(t0);

  const cells = trackStats.reduce((a, s) => a + (s ? s.cells : 0), 0);
  const skipped = trackStats.reduce((a, s) => a + (s ? s.skippedBlocks : 0), 0);
  let exact = 0, loose = 0, sub = 0;
  for (let j = 0; j < book.n; j++) {
    if (sink.ti[j]! < 0) continue;
    if (sink.kind[j] === 3) exact++;
    else if (sink.kind[j] === 2) loose++;
    else sub++;
  }
  // the book text stage 2 actually aligned (stage 1 spans can reach past it: guilt ch50's
  // closing credits share 5-grams with the EPUB's copyright page, so its span ended there)
  const where = (j: number): BookPlace => {
    const s = book.sent[j]!;
    const S = sentences[s]!;
    return { word: j, sentence: s, section: S.section, chapter: S.chapter || '' };
  };
  const map: ChapterEntry[] = chap.map.map((e, t) => {
    const st = trackStats[t];
    if (!st) return e;
    const aligned = st.firstB >= 0 ? { start: where(st.firstB), end: where(st.lastB), words: st.lastB - st.firstB + 1 } : null;
    return { ...e, aligned, words2: { window: st.window, anchors: st.anchors, strays: st.strays, cells: st.cells, skippedBlocks: st.skippedBlocks, splitGaps: st.splitGaps, exact: st.exact, loose: st.loose, sub: st.sub } };
  });
  // sections without audio from the stage 2 alignment; stage 1 spans can include back
  // matter (guilt ch50 with zipformer-small: the copyright page and three sections before it)
  const covered2 = new Uint8Array(book.n);
  for (const st of trackStats) if (st && st.firstB >= 0) covered2.fill(1, st.firstB, st.lastB + 1);
  let cov2 = 0;
  for (let j = 0; j < book.n; j++) cov2 += covered2[j]!;
  const noAudio2 = sectionsWithoutAudio(book, sentences, covered2);
  const chapters = { ...chap.summary, noAudioSectionsStage1: chap.summary.noAudioSections, noAudioSections: noAudio2, coverageAligned: book.n ? Math.round((10000 * cov2) / book.n) / 10000 : 0 };
  const stats: FullStats = {
    version: 1, mode: o.mode, lang, times: o.times, snap: o.snap,
    bookWords: book.n,
    transcriptWords: trs.reduce((a, tr) => a + (tr ? tr.n : 0), 0),
    wordTimes: trs.some((tr) => tr !== null && tr.wordTimes),
    bookWordsAligned: { exact, loose, sub, sharePct: book.n ? Math.round((10000 * (exact + loose)) / book.n) / 100 : 0 },
    dpCells: cells, skippedBlocks: skipped,
    chapters, ...res.stats, ms, options: o,
  };
  const out: AlignResult = { cues: res.cues, audioOnly: res.audioOnly, chapterMap: map, stats };
  // analysis tools only (never serialised): the word alignment behind the cues
  if (o.internals) {
    const internals: AlignInternals = { book, trs, sink, chap, trackStats, lang };
    Object.defineProperty(out, 'internals', { value: internals, enumerable: false });
  }
  return out;
}

/**
 * One chain over all transcripts at once (no chapter stage). Returns per-track anchors and
 * candidates shaped like stage 1's, so the same summary and stage 2 apply.
 */
function globalChain(book: Book, trs: ReadonlyArray<Transcript | null>, o: AlignOptions): { cands: Candidate[]; perTrack: Array<Anchors | null> } {
  const k = o.k1;
  let total = 0;
  const off = trs.map((tr) => {
    const x = total;
    total += (tr ? tr.n : 0) + 1;
    return x;
  });
  const ids = new Int32Array(total).fill(-7);
  trs.forEach((tr, t) => {
    if (tr) ids.set(tr.ids, off[t]);
  });
  const bUniq = uniqueIndex(gramKeys(book.ids, 0, book.n, k));
  const { ti: gi, bj: gj } = chainOf(anchorPairs(ids, 0, total, book.ids, 0, book.n, k, bUniq));
  const f = dropStrays(gi, gj, k);
  const perTrack = trs.map(() => ({ ti: [] as number[], bj: [] as number[] }));
  let t = 0;
  for (let x = 0; x < f.ti.length; x++) {
    while (t + 1 < trs.length && f.ti[x]! >= off[t + 1]!) t++;
    perTrack[t]!.ti.push(f.ti[x]! - off[t]!);
    perTrack[t]!.bj.push(f.bj[x]!);
  }
  const cands = trs.map((tr, t): Candidate => {
    const P = perTrack[t]!;
    if (!tr || !P.ti.length) return emptyCandidate(t, tr ? tr.n : 0);
    const K = P.ti.length;
    return {
      track: t, words: tr.n, pairs: K, chain: K, anchors: K, piecesKept: 1, piecesDropped: 0, anchorsDropped: 0,
      a: P.bj[0]!, b: P.bj[K - 1]! + k, tA: tr.start[P.ti[0]!]!, tB: tr.end[P.ti[K - 1]! + k - 1]!,
    };
  });
  return { cands, perTrack: perTrack.map((P) => (P.ti.length ? { ti: Int32Array.from(P.ti), bj: Int32Array.from(P.bj) } : null)) };
}
