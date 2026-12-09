import { describe, expect, it } from 'vitest';
import { DEFAULTS, alignBook } from '../../src/align/align.ts';
import { chapterCandidates, emptyCandidate, keepMainPieces, orderTracks, pieceCuts, summarizeChapters, type Candidate } from '../../src/align/chapters.ts';
import { buildBook, buildTranscript, createVocab, type Transcript } from '../../src/align/streams.ts';
import type { SentenceIn } from '../../src/align/types.ts';
import { generateBook, narrate } from './sim.ts';

const o = { ...DEFAULTS };
const i32 = (xs: number[]): Int32Array => Int32Array.from(xs);
/** A distinct word for every number, letters only (digits would be spelled out). */
const name = (x: number): string => {
  let s = '';
  do {
    s += String.fromCharCode(97 + (x % 26));
    x = Math.floor(x / 26);
  } while (x > 0);
  return `q${s}`;
};

/** A transcript of `n` words, one every 500 ms. */
function words(n: number, vocab = createVocab()): Transcript {
  return buildTranscript({ track: 't', segments: [{ startMs: 0, endMs: n * 500, text: '', words: Array.from({ length: n }, (_, x) => ({ w: name(x), startMs: x * 500, endMs: x * 500 + 400 })) }] }, { lang: 'en', vocab });
}
function cand(track: number, a: number, b: number, anchors: number, words = 1000): Candidate {
  return { ...emptyCandidate(track, words), a, b, anchors, tA: 0, tB: 60_000 };
}
/** A book of 10 sections of 100 words each. */
function book10() {
  const sentences: SentenceIn[] = Array.from({ length: 10 }, (_, x) => ({ i: x, section: x, cfi: `c${x}`, text: Array.from({ length: 100 }, (_, y) => name(100_000 + 100 * x + y)).join(' '), chapter: `Chapter ${x}` }));
  return { sentences, book: buildBook(sentences, { lang: 'en' }) };
}

describe('keepMainPieces', () => {
  it('cuts the chain where the book jumps further than the time allows and keeps strong close neighbours', () => {
    const tr = words(100);
    // anchors every word: the book jumps 400 words between transcript words 9 and 10 (0.5 s)
    const ti = i32(Array.from({ length: 30 }, (_, x) => x));
    const bj = i32(Array.from({ length: 30 }, (_, x) => (x < 10 ? x : x < 13 ? x + 400 : x + 9000)));
    const kept = keepMainPieces(tr, ti, bj, 5, o);
    // pieces: 10 anchors, 3 anchors (too few to keep), 17 anchors (the main one, 8,600 words away)
    expect(kept).toMatchObject({ kept: 1, dropped: 2, anchorsDropped: 13 });
    expect(kept.bj[0]).toBe(9013);
    // a close neighbour with enough anchors is kept
    const near = keepMainPieces(tr, ti, i32(Array.from({ length: 30 }, (_, x) => (x < 10 ? x : x + 400))), 5, o);
    expect(near).toMatchObject({ kept: 2, dropped: 0, anchorsDropped: 0 });
    expect(keepMainPieces(tr, i32([]), i32([]), 5, o)).toMatchObject({ kept: 0, dropped: 0 });
  });
});

describe('orderTracks and summarizeChapters', () => {
  it('keeps an ordered set of tracks, clips small overlaps at the midpoint and names the rest', () => {
    const { sentences, book } = book10();
    const tr = words(1000);
    const cands = [
      cand(0, 0, 210, 60), // overlaps the next span by 10 words
      cand(1, 200, 400, 60),
      cand(2, 100, 300, 5), // out of order: conflict
      cand(3, 400, 600, 4), // in order but few anchors: weak
      cand(4, 600, 700, 2), // too few anchors: noText
      cand(5, 700, 1000, 60),
    ];
    const chosen = orderTracks(cands, o);
    expect(Array.from(chosen)).toEqual([1, 1, 0, 1, 0, 1]);
    const tracks = cands.map((_, x) => ({ id: `t${x}`, title: `Track ${x}` }));
    const chap = summarizeChapters(book, sentences, tracks, cands.map(() => tr), cands, o);
    expect(chap.spans[0]).toEqual({ a: 0, b: 205 });
    expect(chap.spans[1]).toEqual({ a: 205, b: 400 });
    expect(chap.map.map((e) => e.status)).toEqual(['matched', 'matched', 'conflict', 'weak', 'noText', 'matched']);
    expect(chap.map[3]).toMatchObject({ track: 't3', title: 'Track 3', conf: 0.04, book: { start: { section: 4 }, end: { section: 5 }, words: 200 } });
    expect(chap.map[2]).toMatchObject({ conf: 0, book: null, anchorMs: null, wordsPerSec: null });
    expect(chap.summary).toMatchObject({ matched: 3, weak: 1, noText: 1, conflict: 1, speechTracks: 6, verdict: 'partial' });
    // sections 4 to 6 lie in tracks that did not match
    expect(chap.summary.noAudioSections.map((s) => s.section)).toEqual([4, 5, 6]);
    expect(chap.summary.noAudioSections[0]).toEqual({ section: 4, chapter: 'Chapter 4', words: 100 });
  });

  it('gives the verdict from the share of tracks matched and the share of the book covered', () => {
    const { sentences, book } = book10();
    const tr = words(1000);
    const verdict = (cands: Candidate[], trs: Array<Transcript | null> = cands.map(() => tr)) => summarizeChapters(book, sentences, cands.map((_, x) => ({ id: `${x}` })), trs, cands, o).summary.verdict;
    expect(verdict([cand(0, 0, 900, 60)])).toBe('match');
    expect(verdict([cand(0, 0, 500, 60)])).toBe('partial');
    expect(verdict([cand(0, 0, 50, 60), cand(1, 0, 0, 0), cand(2, 0, 0, 0), cand(3, 0, 0, 0), cand(4, 0, 0, 0), cand(5, 0, 0, 0)])).toBe('wrong-book');
    expect(verdict([cand(0, 0, 900, 60), cand(1, -1, -1, 0)], [tr, null])).toBe('match');
    expect(verdict([])).toBe('wrong-book');
  });
});

describe('stage 1 in pieces', () => {
  it('cuts a long track into equal slices of time', () => {
    const tr = words(100); // 50 s
    expect(pieceCuts(tr, 40)).toBeNull(); // less than 1.5 pieces
    expect(pieceCuts(tr, 10)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(pieceCuts(tr, 20)).toEqual([0, 50, 100]); // 2.5 pieces round to 2
    expect(pieceCuts({ ...tr, durationMs: 60_000 }, 20)).toEqual([0, 40, 80, 100]); // the track's duration counts
    // without a duration, the last word's end
    expect(pieceCuts({ ...tr, durationMs: 0 }, 10)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(pieceCuts(words(0), 10)).toBeNull();
  });

  it('joins the pieces that are in book order and drops a piece read out of order', () => {
    const book = generateBook({ lang: 'en', seed: 61, vocabSeed: 7, chapters: 10, sentencesPerChapter: 40, frontMatter: 0 });
    const ch = book.chapters;
    // one track: chapters 1 to 10, then chapter 3 again
    const plan = [{ id: 'all', parts: [{ text: [ch[0]!.first, ch[9]!.last] as [number, number] }, { text: [ch[2]!.first, ch[2]!.last] as [number, number] }] }];
    const nar = narrate(book, plan, { lang: 'en', wer: 0.1, seed: 3 });
    const vocab = createVocab();
    const b = buildBook(book.sentences, { lang: 'en', vocab });
    const trs = [buildTranscript(nar.transcripts[0]!, { lang: 'en', vocab, durationMs: nar.tracks[0]!.durationSec! * 1000 })];
    const whole = chapterCandidates(b, trs, o)[0]!;
    const pieces = chapterCandidates(b, trs, { ...o, splitSec: 300 })[0]!;
    expect(pieces.cover!.length).toBeGreaterThan(5);
    expect(pieces.piecesDropped).toBeGreaterThan(0); // the repeated chapter
    expect(pieces.anchorsDropped).toBeGreaterThan(50);
    // the joined span runs from chapter 1 to chapter 10, like the whole-track chain
    expect(b.sent[pieces.a]).toBeLessThanOrEqual(ch[0]!.first + 2);
    expect(b.sent[pieces.b - 1]).toBeGreaterThanOrEqual(ch[9]!.last - 3);
    expect(Math.abs(pieces.a - whole.a)).toBeLessThan(20);
    expect(Math.abs(pieces.b - whole.b)).toBeLessThan(20);
    expect(pieces.words).toBe(trs[0]!.n);
    expect(pieces.ti!.length).toBe(pieces.anchors);
    // pieces that are all music or silence join to nothing
    const silent = chapterCandidates(b, [words(4000, vocab)], { ...o, splitSec: 300 })[0]!;
    expect(silent).toMatchObject({ anchors: 0, a: -1, b: -1, cover: [] });
  });
  it('keeps both pieces when a passage is read twice across the cut', () => {
    const book = generateBook({ lang: 'en', seed: 62, vocabSeed: 7, chapters: 8, sentencesPerChapter: 40, frontMatter: 0 });
    const ch = book.chapters;
    const mid = ch[4]!.first + 4;
    // one track: everything, with the 8 sentences before the middle read a second time (a retake)
    const plan = [{ id: 'all', parts: [{ text: [ch[0]!.first, mid] as [number, number] }, { text: [mid - 8, ch[7]!.last] as [number, number] }] }];
    const nar = narrate(book, plan, { lang: 'en', wer: 0.1, seed: 4 });
    const durSec = nar.tracks[0]!.durationSec!;
    // two pieces, cut in the retake
    const res = alignBook({ sentences: book.sentences, tracks: nar.tracks, transcripts: nar.transcripts }, { splitSec: durSec / 2 });
    expect(res.chapterMap[0]!.book).toMatchObject({ start: { section: 1 }, end: { section: 8 } });
    const cued = new Set(res.cues.map((c) => c.i));
    expect(book.sentences.filter((s) => s.section > 0 && !cued.has(s.i)).length).toBeLessThanOrEqual(2);
  });
});
