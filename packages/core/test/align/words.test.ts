import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/align/align.ts';
import { KIND_EXACT } from '../../src/align/dp.ts';
import { buildBook, buildTranscript, createVocab } from '../../src/align/streams.ts';
import { alignTrackWords, type BookSink } from '../../src/align/words.ts';
import { readAloud, sentencesOf, txOf } from './fixtures.ts';

function setup(edit: (groups: ReturnType<typeof readAloud>['groups']) => void) {
  const { sents, sentWords } = sentencesOf(30, 71);
  const { groups } = readAloud(sentWords);
  edit(groups);
  const vocab = createVocab();
  const book = buildBook(sents, { lang: 'en', vocab });
  const tr = buildTranscript(txOf(groups, null), { lang: 'en', vocab });
  const sink: BookSink = { ti: new Int32Array(book.n).fill(-1), kind: new Uint8Array(book.n), track: new Int32Array(book.n).fill(-1) };
  return { book, tr, sink, sents };
}
const junk = (n: number, tag: string) => Array.from({ length: n }, (_, x) => `zq${tag}${String.fromCharCode(97 + x)}`);

describe('alignTrackWords', () => {
  it('aligns every word of a clean reading exactly and marks the track', () => {
    const { book, tr, sink } = setup(() => undefined);
    const st = alignTrackWords(book, tr, 3, 0, book.n, sink, DEFAULTS);
    expect(st).toMatchObject({ window: [0, book.n], exact: book.n, sub: 0, skippedBlocks: 0, firstB: 0, lastB: book.n - 1 });
    expect(Array.from(sink.track).every((t) => t === 3)).toBe(true);
    expect(Array.from(sink.kind).every((k) => k === KIND_EXACT)).toBe(true);
  });

  it('splits a gap above maxCells with smaller n-grams, and leaves one with none unaligned', () => {
    const mishear = (groups: ReturnType<typeof readAloud>['groups']): void => {
      // sentence 10: first word and words 5 and 6 misheard (a 3-gram stays inside the gap)
      const g = groups[10]!;
      const bad = junk(3, 'a');
      g[0] = { ...g[0]!, w: bad[0]! };
      g[4] = { ...g[4]!, w: bad[1]! };
      g[5] = { ...g[5]!, w: bad[2]! };
      // sentence 20: every word misheard
      groups[20] = groups[20]!.map((x, k) => ({ ...x, w: junk(26, 'b')[k % 26]! }));
    };
    const { book, tr, sink, sents } = setup(mishear);
    const st = alignTrackWords(book, tr, 0, 0, book.n, sink, { ...DEFAULTS, maxCells: 4 });
    expect(st.splitGaps).toBeGreaterThanOrEqual(1);
    expect(st.skippedBlocks).toBeGreaterThanOrEqual(1);
    expect(st.skippedCells).toBeGreaterThan(4);
    // the 3-gram inside sentence 10 is aligned exactly; sentence 20 is not aligned at all
    const s10 = book.sentFirst[10]!;
    expect([1, 2, 3].map((x) => sink.kind[s10 + x])).toEqual([KIND_EXACT, KIND_EXACT, KIND_EXACT]);
    const s20 = book.sentFirst[20]!, n20 = book.sentLen[20]!;
    expect(Array.from(sink.ti.slice(s20 + 1, s20 + n20 - 1)).every((i) => i < 0)).toBe(true);
    expect(sents.length).toBe(30);
    // with the default maxCells both gaps are aligned by edit distance
    const again = setup(mishear);
    const def = alignTrackWords(again.book, again.tr, 0, 0, again.book.n, again.sink, DEFAULTS);
    expect(def).toMatchObject({ skippedBlocks: 0, splitGaps: 0 });
    expect(def.sub).toBeGreaterThan(0);
  });

  it('uses anchors it is given (global mode), and does nothing for an empty window or transcript', () => {
    const { book, tr, sink } = setup(() => undefined);
    const pre = { ti: Int32Array.from([40, 41, 120]), bj: Int32Array.from([40, 41, 120]) };
    const st = alignTrackWords(book, tr, 0, 0, book.n, sink, { ...DEFAULTS, k2: 5 }, pre);
    expect(st).toMatchObject({ pairs: 3, chain: 3, anchors: 3 });
    expect(st.exact).toBe(book.n);
    expect(alignTrackWords(book, tr, 0, 5, 5, sink, DEFAULTS).anchors).toBe(0);
    const empty = buildTranscript({ track: 'e', segments: [] }, { lang: 'en', vocab: book.vocab });
    expect(alignTrackWords(book, empty, 0, 0, book.n, sink, DEFAULTS).firstB).toBe(-1);
    // no anchor in the window: nothing aligned
    const far = alignTrackWords(book, buildTranscript(txOf([[{ w: 'zqnone', startMs: 0, endMs: 10 }]], null), { lang: 'en', vocab: book.vocab }), 0, 0, book.n, sink, DEFAULTS);
    expect(far).toMatchObject({ anchors: 0, cells: 0 });
  });
});
