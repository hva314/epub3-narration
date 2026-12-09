// buildCueFile's guards for cues playback cannot use, with alignBook's result made up.
import { describe, expect, it, vi } from 'vitest';
import type { AlignResult } from '../../src/align/types.ts';

const made: { res: AlignResult | null } = { res: null };
vi.mock('../../src/align/align.ts', () => ({ alignBook: () => made.res }));
const { MAX_CUE_MS, buildCueFile } = await import('../../src/align/cueFile.ts');

const cue = (i: number, track: string, startMs: number, endMs: number) => ({ i, cfi: `epubcfi(/6/${i})`, track, startMs, endMs, cls: 'anchored' as const, conf: 1, by: 'match' as const });

describe('buildCueFile guards', () => {
  it('drops cues that go back in (track, start), start before 0 or end before they start, and caps the end', () => {
    made.res = {
      cues: [
        cue(0, '0', -20, 500), // start clamped to 0
        cue(1, '0', 600, 900),
        cue(2, '1', 100, 400),
        cue(3, '0', 1000, 1200), // back to track 0: dropped
        cue(4, '1', 50, 90), // earlier start in track 1: dropped
        cue(5, '1', 500, 500), // empty: dropped
        cue(6, '1', 600, MAX_CUE_MS + 5000), // end capped
        cue(7, '1', MAX_CUE_MS + 1, MAX_CUE_MS + 9), // starts past the cap: dropped
      ],
      audioOnly: [],
      chapterMap: [],
      stats: { chapters: { verdict: 'partial', matched: 1, speechTracks: 2 } } as AlignResult['stats'],
    };
    const cf = buildCueFile({ sentences: [], tracks: [{ id: 'x' }, { id: 'y' }], transcripts: [null, null] });
    expect(cf.cues).toEqual([
      { cfi: 'epubcfi(/6/0)', track: 0, startMs: 0, endMs: 500 },
      { cfi: 'epubcfi(/6/1)', track: 0, startMs: 600, endMs: 900 },
      { cfi: 'epubcfi(/6/2)', track: 1, startMs: 100, endMs: 400 },
      { cfi: 'epubcfi(/6/6)', track: 1, startMs: 600, endMs: MAX_CUE_MS },
    ]);
    expect(cf.stats).toEqual({ sentences: 0, cued: 4, verdict: 'partial', message: '1 of 2 tracks matched' });
    expect(cf.tracks).toBe(2);
  });
});
