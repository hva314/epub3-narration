// Word alignment of one block (between two anchors, or at a track's edge). Pure function.
//
// Score-maximising alignment: exact word +4, number wildcard or diacritic-insensitive
// match +2, near substitution (same first letter, length within 2) -1, other substitution
// -2, insertion or deletion -2. The near substitution only breaks ties between otherwise
// equal alignments in favour of the word the recogniser most likely misheard. Memory: one
// byte of traceback per cell plus two score rows.
//
// Modes:
//   'global'    both ends fixed (a gap between two anchors)
//   'freeEnd'   start fixed at (t0, b0), the alignment may stop anywhere (after the last anchor)
//   'freeStart' end fixed at (t1, b1), the alignment may start anywhere (before the first anchor)
import { F_NUM } from './normalize.ts';
import { F_NUMWORD, type Book, type Transcript } from './streams.ts';

export const KIND_EXACT = 3, KIND_LOOSE = 2, KIND_SUB = 1;
const MATCH = 4, LOOSE = 2, NEAR = -1, SUB = -2, GAP = -2;

export type BlockMode = 'global' | 'freeEnd' | 'freeStart';

export interface Sink {
  /** book word -> transcript word index (-1 none) */
  ti: Int32Array;
  /** book word -> KIND_* */
  kind: Uint8Array;
}

export interface BlockResult {
  cells: number;
  exact: number;
  loose: number;
  sub: number;
}

export function alignBlock(tr: Transcript, t0: number, t1: number, book: Book, b0: number, b1: number, mode: BlockMode, sink: Sink): BlockResult {
  const n = t1 - t0, m = b1 - b0;
  const res: BlockResult = { cells: n * m, exact: 0, loose: 0, sub: 0 };
  if (n <= 0 || m <= 0) return res;
  const rev = mode === 'freeStart';
  const free = mode !== 'global';
  /** @param x 1-based row */
  const T = (x: number): number => (rev ? t1 - x : t0 + x - 1);
  /** @param y 1-based column */
  const B = (y: number): number => (rev ? b1 - y : b0 + y - 1);
  const W = m + 1;
  const dir = new Uint8Array((n + 1) * W); // 0 diag, 1 up (transcript word unaligned), 2 left (book word unaligned)
  let prev = new Int32Array(W), cur = new Int32Array(W);
  for (let y = 0; y <= m; y++) {
    prev[y] = y * GAP;
    dir[y] = 2;
  }
  let best = 0, bx = 0, by = 0;
  const tIds = tr.ids, tFold = tr.foldIds, tFl = tr.flags;
  const bIds = book.ids, bFold = book.foldIds, bFl = book.flags;
  // book columns resolved once
  const colId = new Int32Array(W), colFold = new Int32Array(W), colNum = new Uint8Array(W);
  const colC0 = new Int32Array(W), colLen = new Int32Array(W);
  const bw = book.words, tw = tr.words;
  for (let y = 1; y <= m; y++) {
    const j = B(y);
    colId[y] = bIds[j]!;
    colFold[y] = bFold[j]!;
    colNum[y] = bFl[j]! & F_NUM ? 1 : 0;
    colC0[y] = bw[j]!.charCodeAt(0);
    colLen[y] = bw[j]!.length;
  }
  for (let x = 1; x <= n; x++) {
    const i = T(x);
    const id = tIds[i]!, fid = tFold[i]!, tnum = tFl[i]! & (F_NUM | F_NUMWORD) ? 1 : 0;
    const c0 = tw[i]!.charCodeAt(0), len = tw[i]!.length;
    cur[0] = x * GAP;
    dir[x * W] = 1;
    const row = x * W;
    for (let y = 1; y <= m; y++) {
      const s = colId[y] === id ? MATCH : (colNum[y] && tnum) || colFold[y] === fid ? LOOSE : colC0[y] === c0 && Math.abs(colLen[y]! - len) <= 2 ? NEAR : SUB;
      const d = prev[y - 1]! + s, u = prev[y]! + GAP, l = cur[y - 1]! + GAP;
      let v: number;
      if (d >= u && d >= l) {
        v = d;
        dir[row + y] = 0;
      } else if (u >= l) {
        v = u;
        dir[row + y] = 1;
      } else {
        v = l;
        dir[row + y] = 2;
      }
      cur[y] = v;
      // free ends: highest score; on a tie, the alignment that covers more book words
      // (vi-pd "Mác 1" read as "mac chương một": loose "mác" + one inserted word ties with
      // leaving "mác" out, and the heading's start then fell on the number)
      if (free && (v > best || (v === best && best > 0 && y > by))) {
        best = v;
        bx = x;
        by = y;
      }
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  let x = free ? bx : n, y = free ? by : m;
  while (x > 0 && y > 0) {
    const d = dir[x * W + y];
    if (d === 0) {
      const i = T(x), j = B(y);
      const kind = bIds[j] === tIds[i] ? KIND_EXACT : (bFl[j]! & F_NUM && tFl[i]! & (F_NUM | F_NUMWORD)) || bFold[j] === tFold[i] ? KIND_LOOSE : KIND_SUB;
      sink.ti[j] = i;
      sink.kind[j] = kind;
      if (kind === KIND_EXACT) res.exact++;
      else if (kind === KIND_LOOSE) res.loose++;
      else res.sub++;
      x--;
      y--;
    } else if (d === 1) x--;
    else y--;
  }
  return res;
}
