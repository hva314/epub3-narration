import type { SentenceIn, TxSegment } from '../../src/index.ts';
import { describe, expect, it } from 'vitest';
import { LiveCheck, LIVE_LINE_MS, verdictWarning } from '../../src/book/liveCheck.ts';

/** A made-up word per number, letters only: every five words of the book occur once. */
const madeUp = (prefix: string, n: number): string => {
  let s = '';
  for (let x = n + 26; x > 0; x = Math.floor(x / 26)) s = String.fromCharCode(97 + (x % 26)) + s;
  return `${prefix}${s}`;
};
const PER = 8;
const words = (prefix: string, s: number) => Array.from({ length: PER }, (_, x) => madeUp(prefix, s * PER + x));
const BOOK: SentenceIn[] = Array.from({ length: 120 }, (_, s) => ({ i: s, section: 1, cfi: `s${s}`, text: `${words('b', s).join(' ')}.` }));

/** One 2-second passage starting at `t0` ms of its track. */
const passage = (ws: readonly string[], t0: number): TxSegment => ({
  startMs: t0,
  endMs: t0 + 2000,
  text: ws.join(' '),
  words: ws.map((w, x) => ({ w, startMs: t0 + x * 250, endMs: t0 + x * 250 + 200 })),
});

function check(quiet = false) {
  const lines: string[] = [];
  const warnings: string[] = [];
  const live = new LiveCheck(BOOK, 'en', quiet ? null : (l) => lines.push(l), (w) => warnings.push(w));
  return { live, lines, warnings };
}

/** Feeds sentences as 2-second passages, `perTrack` to a file. */
function feed(live: LiveCheck, sentences: Array<readonly string[]>, perTrack: number) {
  sentences.forEach((ws, x) => live.segment(Math.floor(x / perTrack), passage(ws, (x % perTrack) * 2000)));
}

describe('LiveCheck', () => {
  it('prints a line once there is a verdict, then one a minute of audio, across short files', () => {
    const { live, lines } = check();
    // 120 passages of 2 s in files of 20 s: 4 minutes of audio, a verdict at 400 words (100 s)
    feed(live, BOOK.map((_, s) => words('b', s)), 10);
    expect(LIVE_LINE_MS).toBe(60_000);
    expect(lines).toEqual([
      '  match so far: 50 sentences, 100% of words in the book',
      '  match so far: 80 sentences, 100% of words in the book',
      '  match so far: 110 sentences, 100% of words in the book',
    ]);
  });

  it('warns once, and takes the warning back once when the book starts after all', () => {
    const { live, warnings } = check();
    const intro = Array.from({ length: 60 }, (_, s) => words('z', s));
    feed(live, [...intro, ...BOOK.map((_, s) => words('b', s))], 40);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe('warning: the audio does not seem to match the book (0% of 400 transcribed words are in its text); check --audio, or press Ctrl+C to stop');
    expect(warnings[1]).toMatch(/^note: the audio matches the book after all \(3\d% of [\d,]+ transcribed words are in its text\)$/);
  });

  it('keeps one warning for audio that never matches, and no lines when quiet', () => {
    const { live, lines, warnings } = check(true);
    feed(live, Array.from({ length: 150 }, (_, s) => words('z', s)), 30);
    expect(warnings).toHaveLength(1);
    expect(lines).toEqual([]);
  });
});

describe('verdictWarning', () => {
  it('warns only for a wrong-book verdict', () => {
    expect(verdictWarning({ verdict: 'wrong-book', message: '0 of 3 tracks matched' })).toBe(
      "warning: most of the audio does not match the book's text (0 of 3 tracks matched); check that --audio is this book's audiobook",
    );
    expect(verdictWarning({ verdict: 'partial', message: '2 of 3 tracks matched' })).toBeNull();
    expect(verdictWarning({ verdict: 'match', message: '3 of 3 tracks matched' })).toBeNull();
  });
});
