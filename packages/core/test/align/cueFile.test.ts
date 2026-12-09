import { describe, expect, it } from 'vitest';
import { alignBook } from '../../src/align/align.ts';
import { APP_ALIGN_OPTIONS, MAX_CUE_MS, buildCueFile, type CueFile } from '../../src/align/cueFile.ts';
import { readAloud, sentencesOf, txOf } from './fixtures.ts';
import { bookA, biasedNarration, cueFileOf } from './scenarios.ts';
import { evaluate, joinTracks, type Narration } from './sim.ts';

/** Cue file starts scored like alignBook cues (track index back to the simulated track id). */
function score(cf: CueFile, nar: Narration) {
  const iOf = new Map(bookA().sentences.map((s) => [s.cfi, s.i]));
  const cues = cf.cues.map((c) => ({ i: iOf.get(c.cfi)!, track: nar.tracks[c.track]!.id, startMs: c.startMs }));
  return evaluate({ cues } as never, nar.truth, bookA(), 'en');
}

describe('buildCueFile', () => {
  it('writes the shared cue file: positional tracks, starts in order, the verdict', () => {
    const nar = biasedNarration();
    const cf = cueFileOf(nar);
    expect(Object.keys(cf)).toEqual(['version', 'tracks', 'cues', 'stats']);
    expect(cf.version).toBe(1);
    expect(cf.tracks).toBe(nar.tracks.length);
    expect(cf.stats).toEqual({ sentences: bookA().sentences.length, cued: cf.cues.length, verdict: 'match', message: `${nar.tracks.length} of ${nar.tracks.length} tracks matched` });
    expect(cf.cues.length).toBeGreaterThan(500);
    let last = { track: 0, startMs: 0 };
    for (const c of cf.cues) {
      expect(Object.keys(c)).toEqual(['cfi', 'track', 'startMs', 'endMs']);
      expect(Number.isInteger(c.track) && c.track >= 0 && c.track < cf.tracks).toBe(true);
      expect(Number.isInteger(c.startMs) && Number.isInteger(c.endMs) && c.startMs >= 0 && c.endMs > c.startMs && c.endMs <= MAX_CUE_MS).toBe(true);
      // book order never goes back in (track, start)
      expect(c.track > last.track || (c.track === last.track && c.startMs >= last.startMs)).toBe(true);
      last = c;
    }
  });

  it('uses the best measured variant: starts snapped to the speech onsets fix the recogniser’s early first words', () => {
    // the simulated recogniser puts each chunk's first word 250 ms early (the VAD padding)
    const nar = biasedNarration();
    const plain = alignBook({ sentences: bookA().sentences, tracks: nar.tracks, transcripts: nar.transcripts });
    const before = evaluate(plain, nar.truth, bookA(), 'en');
    const after = score(cueFileOf(nar), nar);
    expect(before.within025).toBeLessThan(60);
    expect(after.within025).toBeGreaterThanOrEqual(95);
    expect(after.medianMs).toBeLessThan(before.medianMs - 150);
    expect(APP_ALIGN_OPTIONS).toEqual({ mode: 'chapter', snap: 'silence', snapAll: true, splitSec: 1200 });
    // the caller can still choose other options
    const unsnapped = score(cueFileOf(nar, { snap: 'none' }), nar);
    expect(unsnapped.within025).toBe(before.within025);
  });

  it('numbers the tracks by position whatever ids the caller gives', () => {
    const { sents, sentWords } = sentencesOf(40, 51);
    const half = readAloud(sentWords.slice(0, 20)), rest = readAloud(sentWords.slice(20));
    const tracks = [{ id: 'same', durationSec: half.t / 1000 }, { id: 'same', durationSec: rest.t / 1000, title: 'Part 2' }];
    const cf = buildCueFile({ sentences: sents, tracks, transcripts: [txOf(half.groups, half.atoms), txOf(rest.groups, rest.atoms)] });
    const trackOf = new Map(cf.cues.map((c) => [c.cfi, c.track]));
    expect(trackOf.get('f(0)')).toBe(0);
    expect(trackOf.get('f(19)')).toBe(0);
    expect(trackOf.get('f(20)')).toBe(1);
    expect(trackOf.get('f(39)')).toBe(1);
    expect(cf.stats.message).toBe('2 of 2 tracks matched');
  });

  it('one file for the whole book gives the same cues as one track per chapter, on its own clock', () => {
    const nar = biasedNarration(), one = joinTracks(nar);
    const cf = buildCueFile({ sentences: bookA().sentences, tracks: one.tracks, transcripts: one.transcripts });
    expect(cf.tracks).toBe(1);
    const per = cueFileOf(nar);
    expect(cf.cues.length).toBe(per.cues.length);
    const base: number[] = [];
    nar.tracks.reduce((acc, t, x) => ((base[x] = acc), acc + t.durationSec! * 1000), 0);
    const absPer = new Map(per.cues.map((c) => [c.cfi, c.startMs + base[c.track]!]));
    let same = 0;
    for (const c of cf.cues) if (Math.abs(absPer.get(c.cfi)! - c.startMs) <= 1) same++;
    expect(same).toBeGreaterThanOrEqual(cf.cues.length - 3);
  });

  it('times the alignment with the clock it is given, outside the cue file', () => {
    const { sents, sentWords } = sentencesOf(30, 52);
    const r = readAloud(sentWords);
    let calls = 0;
    const cf = buildCueFile({ sentences: sents, tracks: [{ id: 'a', durationSec: r.t / 1000 }], transcripts: [txOf(r.groups, r.atoms)] }, { clock: { now: () => ++calls } });
    expect(calls).toBeGreaterThan(0);
    expect(cf.cues.length).toBe(30);
    expect(JSON.stringify(cf)).not.toContain('ms"');
  });

  it('gives an empty cue file for the wrong book', () => {
    const { sents } = sentencesOf(30, 53);
    const other = sentencesOf(60, 99);
    const r = readAloud(other.sentWords.slice(30));
    const cf = buildCueFile({ sentences: sents, tracks: [{ id: 'a', durationSec: r.t / 1000 }], transcripts: [txOf(r.groups, r.atoms)] });
    expect(cf.cues).toEqual([]);
    expect(cf.stats).toMatchObject({ cued: 0, verdict: 'wrong-book', message: '0 of 1 tracks matched' });
  });
});
