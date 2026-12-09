import { describe, expect, it } from 'vitest';
import { DEFAULTS, alignBook, type AlignInternals } from '../../src/align/align.ts';
import type { FullStats, QuickStats } from '../../src/align/types.ts';
import { readAloud, sentencesOf, txOf } from './fixtures.ts';
import { bookA, bookB, bookLong, LONG_SKIP, scenario, type Outcome } from './scenarios.ts';

const full = (o: Outcome): FullStats => o.res.stats as FullStats;
const unreadWithCue = (o: Outcome): number => o.ev.unreadTruth - o.ev.unreadNoCue;

describe('simulated books', () => {
  it('narrator introduction, outro and a credits track, 15% word errors', () => {
    const out = scenario('intro+credits wer15');
    expect(full(out).chapters.verdict).toBe('match');
    expect(out.ev.wrongTrack).toBe(0);
    expect(unreadWithCue(out)).toBe(0); // front matter that was not read gets no cue
    expect(out.ev.missed).toBeLessThanOrEqual(2);
    expect(out.ev.within05).toBeGreaterThanOrEqual(99);
    expect(out.ev.within1).toBeGreaterThanOrEqual(99.5);
    // every chapter track maps to its own section
    const A = bookA(), map = out.res.chapterMap;
    const placed = A.chapters.map((_, x) => ({ status: map[x]!.status, start: map[x]!.book!.start.section, end: map[x]!.book!.end.section, aligned: map[x]!.aligned!.start.section }));
    expect(placed).toEqual(A.chapters.map((c) => ({ status: 'matched', start: c.section, end: c.section, aligned: c.section })));
    expect(map[map.length - 1]).toMatchObject({ track: 'credits', status: 'noText', book: null });
    // the introduction and the credits are audio without text
    expect(out.res.audioOnly.find((x) => x.track === 'ch01' && x.startMs === 0)!.words).toBeGreaterThanOrEqual(20);
    expect(out.res.audioOnly.some((x) => x.track === 'credits' && x.words >= 20)).toBe(true);
    // front matter has no audio
    expect(full(out).chapters.noAudioSections.map((s) => s.section)).toEqual([0]);
    // cue starts never decrease within a track
    const backwards = out.res.cues.filter((b, x) => x > 0 && out.res.cues[x - 1]!.track === b.track && b.startMs < out.res.cues[x - 1]!.startMs);
    expect(backwards).toEqual([]);
  });

  it('one global chain gives the same chapters and timing', () => {
    const g = scenario('intro+credits wer15 global chain'), c = scenario('intro+credits wer15');
    expect(full(g).chapters.verdict).toBe('match');
    expect(full(g).mode).toBe('global');
    expect(Math.abs(g.ev.within05 - c.ev.within05)).toBeLessThan(0.5);
  });

  it('30% word errors, also in bursts', () => {
    const out = scenario('wer30'), bursty = scenario('wer30 bursty');
    expect(full(out).chapters.verdict).toBe('match');
    expect(out.ev.within05).toBeGreaterThanOrEqual(97);
    expect(out.ev.within1).toBeGreaterThanOrEqual(99);
    expect(full(bursty).chapters.verdict).toBe('match');
    expect(bursty.ev.within05).toBeGreaterThanOrEqual(96);
    expect(bursty.ev.within1).toBeGreaterThanOrEqual(98.5);
    expect(bursty.ev.wrongTrack).toBe(0);
  });

  it('a chapter the recording skips and a skipped passage get no cues', () => {
    const out = scenario('skipped chapter + passage'), x = out.extra;
    expect(x.skippedChapterNoCue).toBe(x.skippedChapterSentences);
    expect(x.skippedPassageNoCue).toBeGreaterThanOrEqual(x.skippedPassageSentences! - 1);
    expect(full(out).chapters.noAudioSections.some((n) => n.section === x.skippedSection)).toBe(true);
    expect(full(out).chapters.verdict).toBe('match');
    expect(out.ev.within05).toBeGreaterThanOrEqual(99);
  });

  it('a sentence repeated in 8 chapters is placed in each', () => {
    const out = scenario('repeated refrain');
    expect(out.extra.refrainsWithin1s).toBeGreaterThanOrEqual(out.extra.refrains! - 1);
    expect(out.ev.within05).toBeGreaterThanOrEqual(99);
  });

  it('segment times only (no word times)', () => {
    const out = scenario('segment times only');
    expect(full(out).wordTimes).toBe(false);
    expect(full(out).chapters.verdict).toBe('match');
    expect(out.ev.within1).toBeGreaterThanOrEqual(99);
  });

  it('tracks that do not start on chapter boundaries', () => {
    const out = scenario('tracks cut every 4 min');
    expect(full(out).chapters.verdict).toBe('match');
    expect(out.ev.within05).toBeGreaterThanOrEqual(99);
    expect(out.ev.wrongTrack).toBe(0);
    expect(out.extra.cuesWithCont).toBeGreaterThanOrEqual(5); // sentences read across a cut carry a cont part
    const c = out.res.cues.find((x) => x.cont)!;
    expect(c.cont!.track).not.toBe(c.track);
    expect(c.cont!.startMs).toBeGreaterThanOrEqual(0);
  });

  it('one track for the whole book is aligned as well as one track per chapter', () => {
    const one = scenario('one track for the whole book'), chapters = scenario('intro+credits wer15');
    expect(full(one).chapters).toMatchObject({ verdict: 'match', message: '1 of 1 tracks with speech matched' });
    expect(one.ev.missed).toBeLessThanOrEqual(chapters.ev.missed);
    expect(one.ev.within05).toBeGreaterThanOrEqual(chapters.ev.within05 - 0.2);
    expect(unreadWithCue(one)).toBe(0);
  });

  it('a recording in one file that leaves out a long stretch: stage 1 in pieces keeps the text on both sides', () => {
    const tracks = scenario('long stretch left out, chapter tracks');
    const whole = scenario('long stretch left out, one track');
    const pieces = scenario('long stretch left out, one track, stage 1 in pieces');
    // one chain over the whole file keeps only the longer side of the gap
    expect(whole.ev.missed).toBeGreaterThan(0.25 * whole.ev.spoken);
    // in pieces, as with one track per chapter, nearly every read sentence has a cue
    expect(tracks.ev.missed).toBe(0);
    expect(pieces.ev.missed).toBeLessThanOrEqual(2);
    expect(pieces.ev.within05).toBeGreaterThanOrEqual(99);
    expect(unreadWithCue(pieces)).toBeLessThanOrEqual(2);
    // the left-out text does not count as covered, so the verdict is the same as with chapter tracks
    expect(full(tracks).chapters.verdict).toBe('partial');
    expect(full(pieces).chapters.verdict).toBe('partial');
    expect(full(pieces).chapters.coverage).toBeLessThan(0.75);
    const L = bookLong();
    const skipped = L.sentences.slice(L.chapters[LONG_SKIP[0]!]!.first, L.chapters[LONG_SKIP[LONG_SKIP.length - 1]!]!.last).map((s) => s.i);
    const cued = new Set(pieces.res.cues.map((c) => c.i));
    expect(skipped.filter((i) => cued.has(i)).length).toBeLessThanOrEqual(2);
  });

  it('quick mode (first and last 75 s) finds every chapter', () => {
    const out = scenario('quick 75 s, right book');
    const s = out.res.stats as QuickStats;
    expect(s.mode).toBe('quick');
    expect(s.chapters.verdict).toBe('match');
    expect(s.chapters.matched).toBeGreaterThanOrEqual(s.chapters.speechTracks - 2);
    expect(out.res.cues).toEqual([]);
  });

  it('the wrong book is rejected, also in quick mode', () => {
    const got = ['wrong book', 'quick 75 s, wrong book'].map((name) => {
      const out = scenario(name), ch = out.res.stats.chapters;
      return { name, verdict: ch.verdict, few: out.res.cues.length <= 5, anchorsPer1000Low: ch.anchorsPer1000 < 5 };
    });
    expect(got).toEqual([
      { name: 'wrong book', verdict: 'wrong-book', few: true, anchorsPer1000Low: true },
      { name: 'quick 75 s, wrong book', verdict: 'wrong-book', few: true, anchorsPer1000Low: true },
    ]);
    expect(bookB().sentences.length).toBeGreaterThan(100);
  });

  it('Vietnamese with 15% word errors and 10% tone errors', () => {
    const out = scenario('vietnamese wer15 + tone errors');
    expect(full(out).lang).toBe('vi');
    expect(full(out).chapters.verdict).toBe('match');
    expect(out.ev.within05).toBeGreaterThanOrEqual(99);
  });
});

describe('alignBook', () => {
  const small = () => {
    const { sents, sentWords } = sentencesOf(30, 41);
    const { groups, atoms, t } = readAloud(sentWords);
    return { sents, tx: txOf(groups, atoms), durationSec: t / 1000 + 1 };
  };

  it('no transcripts at all: every track is noTranscript and the book is not matched', () => {
    const res = alignBook({ sentences: bookA().sentences.slice(0, 100), tracks: [{ id: 'ch01', durationSec: 10 }], transcripts: [null] });
    expect(res.chapterMap[0]!.status).toBe('noTranscript');
    expect(res.stats.chapters).toMatchObject({ verdict: 'wrong-book', noTranscript: 1, speechTracks: 0 });
    expect(res.cues).toEqual([]);
    expect(res.audioOnly).toEqual([]);
  });

  it('a transcript set that is not complete yet gives a partial verdict', () => {
    const { sents, tx, durationSec } = small();
    const res = alignBook({ sentences: sents, tracks: [{ id: 'a', durationSec }, { id: 'b', durationSec: 60 }, { id: 'c' }], transcripts: [tx, null, undefined] });
    expect(res.chapterMap.map((e) => e.status)).toEqual(['matched', 'noTranscript', 'noTranscript']);
    expect(res.stats.chapters.verdict).toBe('match'); // 1 of 1 tracks with speech, all text covered
    const half = alignBook({ sentences: [...sents, ...bookA().sentences.slice(10, 200)], tracks: [{ id: 'a', durationSec }, { id: 'b' }], transcripts: [tx, null] });
    expect(half.stats.chapters.verdict).toBe('partial');
  });

  it('an empty book or an empty transcript gives no cues', () => {
    const { tx, durationSec } = small();
    const none = alignBook({ sentences: [], tracks: [{ id: 'a', durationSec }], transcripts: [tx] });
    expect(none.cues).toEqual([]);
    expect(none.stats.chapters.verdict).toBe('wrong-book');
    const { sents } = small();
    const silent = alignBook({ sentences: sents, tracks: [{ id: 'a', durationSec: 5 }], transcripts: [{ track: 'a', segments: [] }] });
    expect(silent.chapterMap[0]!.status).toBe('noText');
    expect(silent.cues).toEqual([]);
  });

  it('stage timings come from the clock it is given, and are 0 without one', () => {
    const { sents, tx, durationSec } = small();
    let t = 0;
    const clock = { now: () => (t += 5) };
    const timed = alignBook({ sentences: sents, tracks: [{ id: 'a', durationSec }], transcripts: [tx] }, {}, clock);
    expect(timed.stats.ms).toEqual({ book: 5, transcripts: 5, chapters: 5, words: 5, cues: 5 });
    const pure = alignBook({ sentences: sents, tracks: [{ id: 'a', durationSec }], transcripts: [tx] });
    expect(pure.stats.ms).toEqual({ book: 0, transcripts: 0, chapters: 0, words: 0, cues: 0 });
    expect(JSON.stringify({ ...pure, stats: { ...pure.stats, ms: null } })).toBe(JSON.stringify({ ...timed, stats: { ...timed.stats, ms: null } }));
  });

  it('attaches the word alignment only when asked, and never serialises it', () => {
    const { sents, tx, durationSec } = small();
    const input = { sentences: sents, tracks: [{ id: 'a', durationSec }], transcripts: [tx] };
    expect('internals' in alignBook(input)).toBe(false);
    const res = alignBook(input, { internals: true });
    const internals = (res as unknown as { internals: AlignInternals }).internals;
    expect(internals.book.n).toBeGreaterThan(100);
    expect(internals.lang).toBe('en');
    expect(Object.keys(res)).toEqual(['cues', 'audioOnly', 'chapterMap', 'stats']);
  });

  it('guesses the language unless told, and reports the options it used', () => {
    const { sents, tx, durationSec } = small();
    const input = { sentences: sents, tracks: [{ id: 'a', durationSec }], transcripts: [tx] };
    const res = alignBook(input, { snap: 'segment' });
    expect(res.stats).toMatchObject({ lang: 'en', snap: 'segment' });
    expect(res.stats.options).toEqual({ ...DEFAULTS, snap: 'segment' });
    expect(alignBook(input, { lang: 'vi' }).stats.lang).toBe('vi');
  });

  it('keeps the measured defaults, and they cannot be changed', () => {
    expect(DEFAULTS).toEqual({
      lang: 'auto', mode: 'chapter', quick: false, quickSec: 75, times: 'auto', margin: 400,
      k1: 5, k2: 4, minK: 2, maxCells: 4e6, edgeWords: 600, edgeBook: 600,
      maxWps: 6, jumpSlack: 100, minPiece: 4, maxSkipWords: 5000,
      minAnchors: 6, minDensity: 0.02, minWords: 20, fullDensity: 0.1, overlapTol: 20,
      subTiming: 'sandwich', pauseMs: 1200, tailMs: 250,
      snap: 'none', snapMs: 400, snapAll: false, snapGapMs: 1000, minSilenceMs: 250,
      edgeMaxWords: 12, minAudioOnlyMs: 1000, unreadWordShare: 0.3, unreadTimeShare: 0.5,
    });
    expect(Object.isFrozen(DEFAULTS)).toBe(true);
  });
});
