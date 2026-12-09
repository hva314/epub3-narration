// Word n-gram anchors and the longest increasing chain. Pure functions.
//
// An n-gram key is a 31-bit hash of the word ids (a small integer, the fastest Map key in
// V8 and Hermes). A pair is only accepted after the k word ids are compared, so a hash
// collision can drop an anchor (two grams then look repeated) but never add a wrong one.

export interface Anchors {
  ti: Int32Array;
  bj: Int32Array;
}

/** Keys of every k-gram that starts in [from, to - k]. keys[x] is the gram at from + x. */
export function gramKeys(ids: Int32Array, from: number, to: number, k: number): Int32Array {
  const n = Math.max(0, to - from - k + 1);
  const out = new Int32Array(n);
  for (let x = 0; x < n; x++) {
    let h = 0x811c9dc5 | 0;
    for (let y = 0; y < k; y++) h = Math.imul(h ^ ids[from + x + y]!, 0x01000193);
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    out[x] = h >>> 1;
  }
  return out;
}

/** Map from key to its offset when the key occurs once, or -1 when it repeats. */
export function uniqueIndex(keys: Int32Array): Map<number, number> {
  const m = new Map<number, number>();
  for (let x = 0; x < keys.length; x++) {
    const key = keys[x]!;
    m.set(key, m.has(key) ? -1 : x);
  }
  return m;
}

/**
 * Anchor pairs: k-grams unique in the transcript range and unique in the book range,
 * sorted by ti.
 * @param bUniq precomputed uniqueIndex of the book range (offsets from b0)
 */
export function anchorPairs(tIds: Int32Array, t0: number, t1: number, bIds: Int32Array, b0: number, b1: number, k: number, bUniq?: Map<number, number>): Anchors {
  const tKeys = gramKeys(tIds, t0, t1, k);
  const tUniq = uniqueIndex(tKeys);
  const bu = bUniq || uniqueIndex(gramKeys(bIds, b0, b1, k));
  const ti: number[] = [], bj: number[] = [];
  for (let x = 0; x < tKeys.length; x++) {
    if (tUniq.get(tKeys[x]!) !== x) continue;
    const y = bu.get(tKeys[x]!);
    if (y === undefined || y < 0) continue;
    let same = true;
    for (let z = 0; z < k; z++) {
      if (tIds[t0 + x + z] !== bIds[b0 + y + z]) {
        same = false;
        break;
      }
    }
    if (!same) continue;
    ti.push(t0 + x);
    bj.push(b0 + y);
  }
  return { ti: Int32Array.from(ti), bj: Int32Array.from(bj) };
}

/**
 * Longest chain with strictly increasing bj, over pairs sorted by strictly increasing ti.
 * O(K log K). Returns the indices of the chosen pairs.
 */
export function longestChain(bj: Int32Array): Int32Array {
  const K = bj.length;
  const tails = new Int32Array(K), tailIdx = new Int32Array(K), prev = new Int32Array(K).fill(-1);
  let len = 0;
  for (let p = 0; p < K; p++) {
    const j = bj[p]!;
    let lo = 0, hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! < j) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = j;
    tailIdx[lo] = p;
    prev[p] = lo > 0 ? tailIdx[lo - 1]! : -1;
    if (lo === len) len++;
  }
  const out = new Int32Array(len);
  for (let p = len ? tailIdx[len - 1]! : -1, x = len - 1; p >= 0; p = prev[p]!, x--) out[x] = p;
  return out;
}

/** The pairs of the longest chain in `pr` (see longestChain), in order. */
export function chainOf(pr: Anchors): Anchors {
  const c = longestChain(pr.bj);
  const ti = new Int32Array(c.length), bj = new Int32Array(c.length);
  for (let x = 0; x < c.length; x++) {
    ti[x] = pr.ti[c[x]!]!;
    bj[x] = pr.bj[c[x]!]!;
  }
  return { ti, bj };
}

export interface StrayOptions {
  maxStrayRun?: number;
  tol?: number;
  tolShare?: number;
}

interface Run {
  ti0: number;
  bj0: number;
  ti1: number;
  bj1: number;
  members: number[];
}

/**
 * Group chain anchors into runs (consecutive grams on one diagonal) and drop short runs
 * that sit off the diagonal of both neighbours (an isolated stray match).
 * @param ti chain transcript positions (increasing)
 * @param bj chain book positions (increasing)
 */
export function dropStrays(ti: Int32Array, bj: Int32Array, k: number, o: StrayOptions = {}): Anchors & { dropped: number } {
  const maxStrayRun = o.maxStrayRun ?? 2, tol0 = o.tol ?? 12, share = o.tolShare ?? 0.3;
  const keep = new Uint8Array(ti.length).fill(1);
  let dropped = 0;
  const skew = (A: Run, B: Run): number => (B.bj0 - A.bj1) - (B.ti0 - A.ti1);
  const tolOf = (A: Run, B: Run): number => tol0 + share * Math.max(B.ti0 - A.ti1, B.bj0 - A.bj1);
  for (let pass = 0; pass < 3; pass++) {
    // runs over kept anchors
    const runs: Run[] = [];
    let cur: Run | null = null;
    for (let p = 0; p < ti.length; p++) {
      if (!keep[p]) continue;
      const i = ti[p]!, j = bj[p]!;
      if (cur && i - cur.ti1 === j - cur.bj1 && i - cur.ti1 <= k) {
        cur.ti1 = i;
        cur.bj1 = j;
        cur.members.push(p);
      } else {
        cur = { ti0: i, bj0: j, ti1: i, bj1: j, members: [p] };
        runs.push(cur);
      }
    }
    let changed = false;
    for (let r = 0; r < runs.length; r++) {
      const R = runs[r]!;
      if (R.members.length > maxStrayRun) continue;
      const L = r > 0 ? runs[r - 1]! : null, N = r + 1 < runs.length ? runs[r + 1]! : null;
      let stray = false;
      if (L && N) {
        const sl = skew(L, R), sr = skew(R, N);
        stray = sl * sr < 0 && Math.abs(sl) > tolOf(L, R) && Math.abs(sr) > tolOf(R, N);
      } else if (N && !L) {
        stray = Math.abs(skew(R, N)) > tolOf(R, N) && runs.length > 2;
      } else if (L && !N) {
        stray = Math.abs(skew(L, R)) > tolOf(L, R) && runs.length > 2;
      }
      if (stray) {
        for (const p of R.members) keep[p] = 0;
        dropped += R.members.length;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const outI: number[] = [], outJ: number[] = [];
  for (let p = 0; p < ti.length; p++) {
    if (!keep[p]) continue;
    outI.push(ti[p]!);
    outJ.push(bj[p]!);
  }
  return { ti: Int32Array.from(outI), bj: Int32Array.from(outJ), dropped };
}
