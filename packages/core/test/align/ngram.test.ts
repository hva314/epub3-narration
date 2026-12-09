import { describe, expect, it } from 'vitest';
import { anchorPairs, dropStrays, gramKeys, longestChain, uniqueIndex } from '../../src/align/ngram.ts';
import { buildBook, buildTranscript, createVocab } from '../../src/align/streams.ts';
import { rng } from './sim.ts';

const i32 = (xs: number[]): Int32Array => Int32Array.from(xs);

describe('longestChain', () => {
  it('equals a brute-force longest strictly increasing subsequence', () => {
    const r = rng(7);
    for (let n = 0; n < 300; n++) {
      const len = (r() * 15) | 0;
      const bj = Int32Array.from({ length: len }, () => (r() * 10) | 0);
      const best = new Array<number>(len).fill(1);
      for (let i = 0; i < len; i++) for (let j = 0; j < i; j++) if (bj[j]! < bj[i]!) best[i] = Math.max(best[i]!, best[j]! + 1);
      const want = len ? Math.max(...best) : 0;
      const got = longestChain(bj);
      expect(got.length).toBe(want);
      for (let x = 1; x < got.length; x++) {
        expect(got[x]!).toBeGreaterThan(got[x - 1]!);
        expect(bj[got[x]!]!).toBeGreaterThan(bj[got[x - 1]!]!);
      }
    }
  });
});

describe('anchors', () => {
  it('need a gram unique in both streams', () => {
    const vocab = createVocab();
    const book = buildBook([{ i: 0, section: 0, cfi: 'a', text: 'a b c d e f g h a b c d i j k l m n o p' }], { lang: 'en', vocab });
    const tr = buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 1000, text: '', words: 'x a b c d e f g h y'.split(' ').map((w, i) => ({ w, startMs: i * 100, endMs: i * 100 + 90 })) }] }, { lang: 'en', vocab });
    const p = anchorPairs(tr.ids, 0, tr.n, book.ids, 0, book.n, 3);
    // "a b c" and "b c d" occur twice in the book; "c d e" .. "f g h" are unique
    expect(Array.from(p.bj)).toEqual([2, 3, 4, 5]);
    expect(Array.from(p.ti)).toEqual([3, 4, 5, 6]);
    // the same with a precomputed book index
    const q = anchorPairs(tr.ids, 0, tr.n, book.ids, 0, book.n, 3, uniqueIndex(gramKeys(book.ids, 0, book.n, 3)));
    expect(Array.from(q.bj)).toEqual([2, 3, 4, 5]);
  });

  it('are compared word by word, so a hash collision never adds a wrong pair', () => {
    // two different 1-grams whose keys collide cannot be told apart by key; force it with
    // a book index that maps the transcript's key to a different word
    const t = i32([1, 2]), b = i32([3, 4]);
    const keys = gramKeys(t, 0, 2, 1);
    const fake = new Map<number, number>([[keys[0]!, 0], [keys[1]!, 1]]);
    expect(anchorPairs(t, 0, 2, b, 0, 2, 1, fake).ti.length).toBe(0);
  });

  it('gram keys are 31-bit and an empty range has none', () => {
    const k = gramKeys(i32([5, 6, 7, 8]), 0, 4, 2);
    expect(k.length).toBe(3);
    for (const x of k) expect(x).toBeGreaterThanOrEqual(0);
    expect(gramKeys(i32([1]), 0, 1, 3).length).toBe(0);
    expect(uniqueIndex(i32([4, 5, 4]))).toEqual(new Map([[4, -1], [5, 1]]));
  });
});

describe('dropStrays', () => {
  it('drops a short run off the diagonal of both neighbours', () => {
    const s = dropStrays(i32([10, 20, 21, 22, 30, 40, 41, 42]), i32([10, 20, 21, 22, 300, 40, 41, 42]), 3);
    expect(Array.from(s.bj)).toEqual([10, 20, 21, 22, 40, 41, 42]);
    expect(s.dropped).toBe(1);
  });

  it('drops a stray first or last run when there are more than two runs', () => {
    const first = dropStrays(i32([0, 100, 101, 102, 200, 201, 202]), i32([900, 100, 101, 102, 200, 201, 202]), 3);
    expect(Array.from(first.ti)).toEqual([100, 101, 102, 200, 201, 202]);
    const last = dropStrays(i32([100, 101, 102, 200, 201, 202, 300]), i32([100, 101, 102, 200, 201, 202, 1300]), 3);
    expect(Array.from(last.ti)).toEqual([100, 101, 102, 200, 201, 202]);
  });

  it('keeps long runs, runs that agree with a neighbour, and two-run chains', () => {
    const two = dropStrays(i32([0, 100]), i32([0, 900]), 3);
    expect(two.dropped).toBe(0);
    // the middle run is off both neighbours' diagonals but has 3 anchors (more than maxStrayRun)
    const long = dropStrays(i32([10, 11, 12, 20, 21, 22, 30, 31, 32]), i32([10, 11, 12, 300, 301, 302, 310, 311, 312]), 3, { maxStrayRun: 2 });
    expect(long.dropped).toBe(0);
    const short = dropStrays(i32([10, 11, 12, 20, 21, 30, 31, 32]), i32([10, 11, 12, 300, 301, 310, 311, 312]), 3, { maxStrayRun: 2 });
    expect(short.dropped).toBe(0); // the next run agrees with it (same skew)
    // off the diagonal and back: dropped
    const lone = dropStrays(i32([10, 11, 12, 20, 21, 100, 101, 102]), i32([10, 11, 12, 300, 301, 302, 303, 304]), 3, { maxStrayRun: 2 });
    expect(Array.from(lone.bj)).toEqual([10, 11, 12, 302, 303, 304]);
    const tolerant = dropStrays(i32([10, 20, 21, 22, 30, 40, 41, 42]), i32([10, 20, 21, 22, 300, 40, 41, 42]), 3, { tol: 1000, tolShare: 0 });
    expect(tolerant.dropped).toBe(0);
    expect(dropStrays(i32([]), i32([]), 3).ti.length).toBe(0);
  });
});
