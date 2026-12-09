import { describe, expect, it } from 'vitest';
import { F_NUM, viToneKey } from '../../src/align/normalize.ts';
import { F_NUMWORD, buildBook, buildTranscript, createVocab } from '../../src/align/streams.ts';
import type { TxWord } from '../../src/align/types.ts';

const w = (x: string, startMs: number, raw?: string): TxWord => (raw === undefined ? { w: x, startMs, endMs: startMs + 100 } : { w: x, raw, startMs, endMs: startMs + 100 });

describe('buildBook', () => {
  it('keeps sentence, section and character position for every word', () => {
    const book = buildBook(
      [
        { i: 0, section: 2, cfi: 'a', text: 'Hello there.' },
        { i: 1, section: 2, cfi: 'b', text: '***' },
        { i: 2, section: 3, cfi: 'c', text: 'It was 7.' },
      ],
      { lang: 'en' },
    );
    expect(book.words).toEqual(['hello', 'there', 'it', 'was', 'seven']);
    expect(book.n).toBe(5);
    expect(book.nSent).toBe(3);
    expect(Array.from(book.sent)).toEqual([0, 0, 2, 2, 2]);
    // a sentence without words points at the next sentence's first word
    expect(Array.from(book.sentFirst)).toEqual([0, 2, 2]);
    expect(Array.from(book.sentLen)).toEqual([2, 0, 3]);
    expect(Array.from(book.sentSection)).toEqual([2, 2, 3]);
    // "hello there." is 12 characters, "***" 3, each sentence followed by one separator
    expect(Array.from(book.sentPos)).toEqual([0, 13, 17]);
    expect(Array.from(book.pos)).toEqual([0, 6, 17, 20, 24]);
    // a word spelled from digits ends where the sentence's text ends
    expect(Array.from(book.posEnd)).toEqual([5, 11, 19, 23, 26]);
    expect(book.flags[4]).toBe(F_NUM);
    // the same word gets the same id
    const again = buildBook([{ i: 0, section: 0, cfi: 'a', text: 'there hello' }], { lang: 'en', vocab: book.vocab });
    expect(Array.from(again.ids)).toEqual([book.ids[1], book.ids[0]]);
  });

  it('accepts a sentence without text', () => {
    const book = buildBook([{ i: 0, section: 0, cfi: 'a', text: undefined as unknown as string }], { lang: 'en' });
    expect(book.n).toBe(0);
  });
});

describe('buildTranscript', () => {
  it('normalises word by word, flags number words and keeps times', () => {
    const vocab = createVocab();
    const tr = buildTranscript({ track: 't', audioSec: 9, segments: [{ startMs: 0, endMs: 900, text: '', words: [w('Twenty', 0), w('cats', 200), w('3rd', 400), w("don't", 600)] }] }, { lang: 'en', vocab });
    expect(tr.words).toEqual(['twenty', 'cats', 'third', 'dont']);
    expect(tr.flags[0]).toBe(F_NUMWORD);
    expect(tr.flags[1]).toBe(0);
    expect(tr.flags[2]).toBe(F_NUM | F_NUMWORD);
    expect(Array.from(tr.start)).toEqual([0, 200, 400, 600]);
    expect(tr.durationMs).toBe(9000);
    expect(tr.wordTimes).toBe(true);
    expect(tr.atoms).toEqual([]);
  });

  it('spreads a word that normalises to several words over its time', () => {
    const vocab = createVocab();
    const tr = buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 1000, text: '', words: [{ w: '1984', startMs: 0, endMs: 1000 }] }] }, { lang: 'en', vocab });
    expect(tr.words).toEqual(['nineteen', 'eighty', 'four']);
    expect(tr.start[0]).toBe(0);
    expect(tr.start[1]).toBeCloseTo(333.33, 1);
    expect(tr.end[2]).toBe(1000);
    // without audioSec the duration is the last word's end
    expect(tr.durationMs).toBe(1000);
  });

  it('turns a roman numeral read as a chapter number into a number word', () => {
    const vocab = createVocab();
    const tr = buildTranscript(
      {
        track: 't',
        segments: [
          { startMs: 0, endMs: 9000, text: '', words: [w('v', 3234, 'V'), w('zqname', 4594, 'Zqname'), w('chapter', 6000, 'CHAPTER'), w('v', 6500, 'V'), w('i', 7000, 'I'), w('i', 8000, 'I')] },
          { startMs: 9000, endMs: 9500, text: '', words: [w('i', 9000, 'I')] },
        ],
      },
      { lang: 'en', vocab },
    );
    // "V" for "five" after a pause, "CHAPTER V"; the pronoun stays, also when it opens a segment
    expect(tr.words).toEqual(['five', 'zqname', 'chapter', 'five', 'i', 'i', 'i']);
    expect(tr.flags[0]! & F_NUM).toBe(F_NUM);
    // a lower-case "v" after a pause is a word, and "C" above 100 is not a heading number
    const low = buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 1, text: '', words: [w('v', 0, 'v'), w('ci', 2000, 'CI.')] }] }, { lang: 'en', vocab });
    expect(low.words).toEqual(['v', 'ci']);
    const vi = buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 1, text: '', words: [w('chương', 0), w('iv', 500)] }] }, { lang: 'vi', vocab: createVocab() });
    expect(vi.words.slice(1)).toEqual([viToneKey('bốn')]);
  });

  it('spreads segment text by characters when there are no word times, or when asked to', () => {
    const tx = { track: 't', segments: [{ startMs: 1000, endMs: 2000, text: 'ab cd', words: [w('ab', 1000), w('cd', 1500)] }, { startMs: 3000, endMs: 3500, text: 'ef' }] };
    const seg = buildTranscript(tx, { lang: 'en', vocab: createVocab(), times: 'segments' });
    expect(seg.wordTimes).toBe(false);
    expect(seg.words).toEqual(['ab', 'cd', 'ef']);
    expect(Array.from(seg.start)).toEqual([1000, 1600, 3000]);
    expect(Array.from(seg.seg)).toEqual([0, 0, 1]);
    expect(seg.segStarts).toEqual([1000, 3000]);
    expect(seg.segEnds).toEqual([2000, 3500]);
    const off = buildTranscript({ ...tx, wordTimes: false }, { lang: 'en', vocab: createVocab() });
    expect(off.wordTimes).toBe(false);
    // auto: word times where a segment has them, text spread where it has none
    const auto = buildTranscript(tx, { lang: 'en', vocab: createVocab() });
    expect(auto.wordTimes).toBe(true);
    expect(Array.from(auto.start)).toEqual([1000, 1500, 3000]);
    // a segment without text or words gives nothing; a transcript without segments is empty
    expect(buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 1 } as never] }, { lang: 'en', vocab: createVocab() }).n).toBe(0);
    expect(buildTranscript({ track: 't' } as never, { lang: 'en', vocab: createVocab() }).durationMs).toBe(0);
  });

  it('keeps only words inside the quick-mode windows', () => {
    const tx = { track: 't', segments: [{ startMs: 0, endMs: 5000, text: 'a b c', words: [w('a', 0), w('b', 2000), w('c', 4000)] }, { startMs: 6000, endMs: 7000, text: 'd e' }, { startMs: 9000, endMs: 9500, text: 'f' }] };
    const tr = buildTranscript(tx, { lang: 'en', vocab: createVocab(), windows: [[0, 1000], [3500, 6500]] });
    expect(tr.words).toEqual(['a', 'c', 'd']);
    const seg = buildTranscript(tx, { lang: 'en', vocab: createVocab(), times: 'segments', windows: [[0, 1000]] });
    expect(seg.words).toEqual(['a']);
  });

  it('takes the VAD speech atoms and the duration it is given', () => {
    const tr = buildTranscript({ track: 't', audioSec: 3, segments: [], vad: { atomsMs: [[10, 20]] } }, { lang: 'en', vocab: createVocab(), durationMs: 5000 });
    expect(tr.atoms).toEqual([[10, 20]]);
    expect(tr.durationMs).toBe(5000);
    expect(buildTranscript({ track: 't', segments: [], vad: {} }, { lang: 'en', vocab: createVocab() }).atoms).toEqual([]);
  });

  it('gives every word at least 1 ms', () => {
    const tr = buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: 0, text: '', words: [{ w: 'a', startMs: 50, endMs: 40 }] }] }, { lang: 'en', vocab: createVocab() });
    expect(tr.end[0]).toBe(51);
  });
});
