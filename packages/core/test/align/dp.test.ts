import { describe, expect, it } from 'vitest';
import { KIND_EXACT, KIND_LOOSE, KIND_SUB, alignBlock } from '../../src/align/dp.ts';
import type { Lang } from '../../src/align/normalize.ts';
import { buildBook, buildTranscript, createVocab } from '../../src/align/streams.ts';

function mini(bookText: string, words: string, lang: Lang = 'en') {
  const vocab = createVocab();
  const book = buildBook([{ i: 0, section: 0, cfi: 'a', text: bookText }], { lang, vocab });
  const tr = buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 1, text: '', words: words.split(' ').map((w, i) => ({ w, startMs: i * 100, endMs: i * 100 + 90 })) }] }, { lang, vocab });
  const sink = { ti: new Int32Array(book.n).fill(-1), kind: new Uint8Array(book.n) };
  return { book, tr, sink };
}

describe('alignBlock', () => {
  it('global block: substitution, deletion, number wildcard', () => {
    const { book, tr, sink } = mini('the 3 cats sat on the mat', 'the three cats sit the mat');
    const r = alignBlock(tr, 0, tr.n, book, 0, book.n, 'global', sink);
    // book: the three cats sat on the mat -> transcript: the three cats sit _ the mat
    expect(Array.from(sink.ti)).toEqual([0, 1, 2, 3, -1, 4, 5]);
    expect(sink.kind[1]).toBe(KIND_EXACT);
    expect(sink.kind[3]).toBe(KIND_SUB);
    expect(r).toEqual({ cells: 42, exact: 5, loose: 0, sub: 1 });
  });

  it('a number word in the transcript matches a number in the book loosely', () => {
    const { book, tr, sink } = mini('it was 7 pm', 'it was seven pm');
    // "7" normalises to "seven" (exact); a different number word is a loose match
    alignBlock(tr, 0, tr.n, book, 0, book.n, 'global', sink);
    expect(sink.kind[2]).toBe(KIND_EXACT);
    const other = mini('it was 7 pm', 'it was eight pm');
    alignBlock(other.tr, 0, other.tr.n, other.book, 0, other.book.n, 'global', other.sink);
    expect(other.sink.kind[2]).toBe(KIND_LOOSE);
  });

  it('diacritic-insensitive words match loosely', () => {
    const { book, tr, sink } = mini('đi về nhà', 'di ve nha', 'vi');
    const r = alignBlock(tr, 0, tr.n, book, 0, book.n, 'global', sink);
    expect(Array.from(sink.kind)).toEqual([KIND_LOOSE, KIND_LOOSE, KIND_LOOSE]);
    expect(r.loose).toBe(3);
  });

  it('free-end block stops before unrelated audio', () => {
    const { book, tr, sink } = mini('she walked to the station and waited', 'she walked to the station thank you for listening goodbye');
    alignBlock(tr, 0, tr.n, book, 0, book.n, 'freeEnd', sink);
    expect(Array.from(sink.ti).slice(0, 5)).toEqual([0, 1, 2, 3, 4]);
    expect(sink.ti[6]).toBe(-1);
  });

  it('free-start block skips a narrator introduction', () => {
    const { book, tr, sink } = mini('chapter one it was cold', 'read by a volunteer here chapter one it was cold');
    alignBlock(tr, 0, tr.n, book, 0, book.n, 'freeStart', sink);
    expect(Array.from(sink.ti)).toEqual([5, 6, 7, 8, 9]);
  });

  it('free-start block: on a tie, cover more book words (vi-pd "Mác 1" read as "mac chương một")', () => {
    const { book, tr, sink } = mini('Mác 1', 'mac chương một', 'vi');
    alignBlock(tr, 0, tr.n, book, 0, book.n, 'freeStart', sink);
    expect(Array.from(sink.ti)).toEqual([0, 2]);
  });

  it('an empty block aligns nothing', () => {
    const { book, tr, sink } = mini('a b', 'a b');
    expect(alignBlock(tr, 1, 1, book, 0, book.n, 'global', sink)).toEqual({ cells: 0, exact: 0, loose: 0, sub: 0 });
    expect(alignBlock(tr, 0, tr.n, book, 2, 1, 'global', sink).exact).toBe(0);
    expect(Array.from(sink.ti)).toEqual([-1, -1]);
  });

  it('a free-ended block with nothing worth aligning aligns nothing', () => {
    const { book, tr, sink } = mini('alpha beta', 'zulu yankee');
    alignBlock(tr, 0, tr.n, book, 0, book.n, 'freeEnd', sink);
    expect(Array.from(sink.ti)).toEqual([-1, -1]);
  });
});
