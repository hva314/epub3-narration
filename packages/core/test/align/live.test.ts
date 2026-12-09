import { describe, expect, it } from 'vitest';
import { LIVE_DEFAULTS, LiveMatch, type LiveReport } from '../../src/align/live.ts';
import type { TranscriptIn, TxSegment } from '../../src/align/types.ts';
import { sentencesOf, spoken } from './fixtures.ts';
import { bookA, bookB, bookVi } from './scenarios.ts';
import { chapterPlan, foreignWords, narrate, type Narration, type SimBook } from './sim.ts';

const WER = { wer: 0.15, nameFactor: 2, jitterMs: 60, stepMs: 80 };

const rightA = (): Narration => narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, seed: 41 });
const wrongForA = (): Narration => narrate(bookB(), chapterPlan(bookB().chapters), { lang: 'en', ...WER, seed: 42 });

/** Feeds every track as one piece, `batch` segments at a time; returns the last report. */
function feed(live: LiveMatch, transcripts: readonly TranscriptIn[], batch = Infinity): LiveReport {
  transcripts.forEach((tx, t) => {
    const step = Number.isFinite(batch) ? batch : tx.segments.length;
    for (let i = 0; i < tx.segments.length; i += step) live.add(t, `${t}.0`, tx.segments.slice(i, i + step));
  });
  return live.report();
}

const share = (r: LiveReport): number => r.inBook / r.words;
const seg = (words: readonly string[], t0: number): TxSegment => {
  const w = spoken(words, t0);
  return { startMs: w[0]!.startMs, endMs: w[w.length - 1]!.endMs, text: words.join(' '), words: w };
};

describe('LiveMatch', () => {
  it('finds most of the right book', () => {
    const book: SimBook = bookA();
    const r = feed(new LiveMatch(book.sentences), rightA().transcripts);
    expect(r.verdict).toBe('match');
    expect(share(r)).toBeGreaterThan(0.5);
    expect(r.sentences).toBe(book.sentences.length);
    // front matter is not narrated; nearly every chapter sentence is found
    const chapterSentences = book.chapters.reduce((a, c) => a + (c.last - c.first), 0);
    expect(r.sentencesFound).toBeGreaterThan(0.9 * chapterSentences);
  });

  it('still matches with 30% word errors', () => {
    const nar = narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, wer: 0.3, seed: 43 });
    const r = feed(new LiveMatch(bookA().sentences), nar.transcripts);
    expect(r.verdict).toBe('match');
  });

  it('calls another book wrong', () => {
    const r = feed(new LiveMatch(bookA().sentences), wrongForA().transcripts);
    expect(r.verdict).toBe('wrong');
    expect(share(r)).toBeLessThan(LIVE_DEFAULTS.wrongShare);
  });

  it('says nothing before enough words', () => {
    const live = new LiveMatch(bookA().sentences);
    const tx = wrongForA().transcripts[0]!;
    let words = 0;
    for (const s of tx.segments) {
      live.add(0, '0.0', [s]);
      words = live.report().words;
      if (words >= LIVE_DEFAULTS.minWords) break;
      expect(live.report().verdict).toBe('early');
    }
    expect(words).toBeGreaterThanOrEqual(LIVE_DEFAULTS.minWords);
    expect(live.report().verdict).toBe('wrong');
  });

  it('is unsure between the two shares', () => {
    const r = feed(new LiveMatch(bookA().sentences, { matchShare: 0.99 }), rightA().transcripts);
    expect(r.verdict).toBe('unsure');
  });

  it('counts the same whatever the batch size', () => {
    const tx = rightA().transcripts.slice(0, 3);
    const all = feed(new LiveMatch(bookA().sentences), tx);
    expect(feed(new LiveMatch(bookA().sentences), tx, 1)).toEqual(all);
    expect(feed(new LiveMatch(bookA().sentences), tx, 3)).toEqual(all);
  });

  it('matches a gram split across two batches', () => {
    const { sents, sentWords } = sentencesOf(20);
    const words = sentWords[5]!.slice(0, 5);
    expect(words).toHaveLength(5);
    const live = new LiveMatch(sents, { lang: 'en' });
    live.add(0, '0.0', [seg(words.slice(0, 2), 0)]);
    expect(live.report().inBook).toBe(0);
    live.add(0, '0.0', [seg(words.slice(2), 5000)]);
    expect(live.report()).toMatchObject({ words: 5, inBook: 5, sentencesFound: 1 });
  });

  it('keeps pieces of one track apart', () => {
    const { sents, sentWords } = sentencesOf(20);
    const a = sentWords[3]!.slice(0, 5), b = sentWords[9]!.slice(0, 5);
    const live = new LiveMatch(sents, { lang: 'en' });
    // two pieces growing side by side: their words never join into one gram
    live.add(0, '0.0', [seg(a.slice(0, 3), 0)]);
    live.add(0, '0.60000', [seg(b.slice(0, 3), 60_000)]);
    live.add(0, '0.0', [seg(a.slice(3), 2000)]);
    live.add(0, '0.60000', [seg(b.slice(3), 62_000)]);
    expect(live.report()).toMatchObject({ words: 10, inBook: 10, sentencesFound: 2 });
  });

  it('forgets one track and reads it again', () => {
    const tx = rightA().transcripts.slice(0, 4);
    const whole = feed(new LiveMatch(bookA().sentences), tx);
    const live = new LiveMatch(bookA().sentences);
    feed(live, tx, 2);
    // track 1 was read in pieces; its finished transcript replaces them
    live.resetTrack(1);
    const without = live.report();
    expect(without.words).toBeLessThan(whole.words);
    live.add(1, '1.json', tx[1]!.segments);
    expect(live.report()).toEqual(whole);
  });

  it('keeps a sentence found while another track still holds it', () => {
    const { sents, sentWords } = sentencesOf(20);
    const words = sentWords[7]!.slice(0, 5);
    const live = new LiveMatch(sents, { lang: 'en' });
    live.add(0, '0.0', [seg(words, 0)]);
    live.add(1, '1.0', [seg(words, 0)]);
    live.resetTrack(0);
    expect(live.report()).toMatchObject({ words: 5, inBook: 5, sentencesFound: 1 });
    live.resetTrack(1);
    expect(live.report()).toMatchObject({ words: 0, inBook: 0, sentencesFound: 0 });
  });

  it('does not count words outside the book', () => {
    const { sents } = sentencesOf(20);
    const live = new LiveMatch(sents, { lang: 'en' });
    live.add(0, '0.0', [seg(foreignWords(5, 40), 0)]);
    expect(live.report()).toMatchObject({ words: 40, inBook: 0, sentencesFound: 0 });
  });

  it('matches a Vietnamese book with tone errors', () => {
    const nar = narrate(bookVi(), chapterPlan(bookVi().chapters), { lang: 'vi', ...WER, toneErr: 0.1, seed: 44 });
    const r = feed(new LiveMatch(bookVi().sentences), nar.transcripts);
    expect(r.verdict).toBe('match');
  });

  it('ignores an empty batch', () => {
    const live = new LiveMatch(bookA().sentences);
    live.add(0, '0.0', []);
    live.add(0, '0.0', [{ startMs: 0, endMs: 10, text: '', words: [] }]);
    expect(live.report()).toMatchObject({ words: 0, inBook: 0, sentencesFound: 0, verdict: 'early' });
  });
});
