// Stage 2a: align the words of one track to the book inside a window. Pure function
// (it writes only into the sink arrays it is given).
//
// Anchors unique inside the window and the track, longest increasing chain, stray runs
// dropped, edit-distance alignment in the gaps (a gap above maxCells is split by anchors of
// a smaller n-gram, down to minK, or left unaligned), and free-ended alignment before the
// first and after the last anchor.
import { KIND_EXACT, alignBlock, type BlockResult, type Sink } from './dp.ts';
import { anchorPairs, chainOf, dropStrays, type Anchors } from './ngram.ts';
import type { Book, Transcript } from './streams.ts';

export interface WordOpts {
  /** n-gram size for anchors inside the window */
  k2: number;
  /** smallest n-gram for splitting a large gap */
  minK: number;
  /** largest gap block aligned by edit distance */
  maxCells: number;
  /** transcript words aligned before the first / after the last anchor */
  edgeWords: number;
  /** book words aligned before the first / after the last anchor */
  edgeBook: number;
}

export interface BookSink extends Sink {
  /** book word -> track index (-1 none) */
  track: Int32Array;
}

export interface TrackWordStats {
  window: [number, number];
  pairs: number;
  chain: number;
  anchors: number;
  strays: number;
  cells: number;
  blocks: number;
  skippedBlocks: number;
  skippedCells: number;
  splitGaps: number;
  exact: number;
  loose: number;
  sub: number;
  firstB: number;
  lastB: number;
}

/**
 * @param b0 window start (book word)
 * @param b1 window end (exclusive)
 * @param pre anchors from elsewhere (global chain); positions in this track and the book
 */
export function alignTrackWords(book: Book, tr: Transcript, trackIdx: number, b0: number, b1: number, sink: BookSink, o: WordOpts, pre?: Anchors | null): TrackWordStats {
  const st: TrackWordStats = { window: [b0, b1], pairs: 0, chain: 0, anchors: 0, strays: 0, cells: 0, blocks: 0, skippedBlocks: 0, skippedCells: 0, splitGaps: 0, exact: 0, loose: 0, sub: 0, firstB: -1, lastB: -1 };
  if (b1 <= b0 || tr.n === 0) return st;
  const k = o.k2;
  let ti: Int32Array, bj: Int32Array;
  if (pre) {
    ti = pre.ti;
    bj = pre.bj;
    st.pairs = ti.length;
    st.chain = ti.length;
  } else {
    const pr = anchorPairs(tr.ids, 0, tr.n, book.ids, b0, b1, k);
    ({ ti, bj } = chainOf(pr));
    st.pairs = pr.ti.length;
    st.chain = ti.length;
  }
  const f = dropStrays(ti, bj, k);
  st.strays = f.dropped;
  st.anchors = f.ti.length;
  if (f.ti.length === 0) return st;

  const add = (r: BlockResult): void => {
    st.cells += r.cells;
    st.blocks++;
    st.exact += r.exact;
    st.loose += r.loose;
    st.sub += r.sub;
  };
  const mark = (i: number, j: number, from: number, kk: number): void => {
    for (let x = from; x < kk; x++) {
      sink.ti[j + x] = i + x;
      sink.kind[j + x] = KIND_EXACT;
      st.exact++;
    }
  };
  /**
   * Walk anchors (sorted, increasing) and fill the gaps between them, inside [t0,t1) x [c0,c1).
   * @returns first unaligned position after the last anchor
   */
  const walk = (ai: Int32Array, aj: Int32Array, kk: number, t0: number, c0: number, t1: number, c1: number): { nt: number; nb: number } => {
    let nt = t0, nb = c0;
    for (let p = 0; p < ai.length; p++) {
      const i = ai[p]!, j = aj[p]!;
      if (i + kk > t1 || j + kk > c1) continue;
      if (i < nt || j < nb) {
        // overlapping gram on the same diagonal: extend the run
        if (nt - i === nb - j && nt - i < kk) {
          mark(i, j, nt - i, kk);
          nt = i + kk;
          nb = j + kk;
        }
        continue;
      }
      fill(nt, i, nb, j, kk);
      mark(i, j, 0, kk);
      nt = i + kk;
      nb = j + kk;
    }
    return { nt, nb };
  };
  const fill = (t0: number, t1: number, c0: number, c1: number, kk: number): void => {
    const n = t1 - t0, m = c1 - c0;
    if (n <= 0 || m <= 0) return;
    if (n * m <= o.maxCells) {
      add(alignBlock(tr, t0, t1, book, c0, c1, 'global', sink));
      return;
    }
    if (kk - 1 >= o.minK) {
      const { ti: ai, bj: aj } = chainOf(anchorPairs(tr.ids, t0, t1, book.ids, c0, c1, kk - 1));
      if (ai.length) {
        const g = dropStrays(ai, aj, kk - 1);
        if (g.ti.length) {
          st.splitGaps++;
          const end = walk(g.ti, g.bj, kk - 1, t0, c0, t1, c1);
          fill(end.nt, t1, end.nb, c1, kk - 1);
          return;
        }
      }
      fill(t0, t1, c0, c1, kk - 1);
      return;
    }
    st.skippedBlocks++;
    st.skippedCells += n * m;
  };

  const i0 = f.ti[0]!, j0 = f.bj[0]!;
  // before the first anchor: free start
  const ht0 = Math.max(0, i0 - o.edgeWords), hb0 = Math.max(b0, j0 - o.edgeBook);
  add(alignBlock(tr, ht0, i0, book, hb0, j0, 'freeStart', sink));
  const end = walk(f.ti, f.bj, k, i0, j0, tr.n, b1);
  // after the last anchor: free end
  add(alignBlock(tr, end.nt, Math.min(tr.n, end.nt + o.edgeWords), book, end.nb, Math.min(b1, end.nb + o.edgeBook), 'freeEnd', sink));

  for (let j = b0; j < b1; j++) {
    if (sink.ti[j]! >= 0 && sink.track[j]! < 0) {
      sink.track[j] = trackIdx;
      if (st.firstB < 0) st.firstB = j;
      st.lastB = j;
    }
  }
  return st;
}
