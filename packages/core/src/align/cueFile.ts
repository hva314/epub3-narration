// The app-facing cue file: alignBook with the settings measured best in the spike
// (chapter-first, starts snapped to the VAD speech onsets, also for anchored starts), reduced
// to what playback needs: one {cfi, track, startMs, endMs} per cued sentence.
import type { Clock } from '../clock.ts';
import { alignBook } from './align.ts';
import type { AlignInput, AlignOptions, Verdict } from './types.ts';

/**
 * alignBook options the app uses: the spike's best measured variant (chapter-first, starts
 * snapped to the VAD speech onsets, also anchored ones), plus stage 1 in 20-minute pieces for
 * long tracks, so an audiobook in one file is matched like one cut into chapters.
 */
export const APP_ALIGN_OPTIONS: Readonly<Partial<AlignOptions>> = Object.freeze({ mode: 'chapter', snap: 'silence', snapAll: true, splitSec: 1200 });

/** Longest cue end playback accepts (48 h). */
export const MAX_CUE_MS = 48 * 3600 * 1000;

export interface CueFileCue {
  cfi: string;
  /** index into the input tracks */
  track: number;
  startMs: number;
  endMs: number;
}

export interface CueFile {
  version: 1;
  tracks: number;
  /** in book order; (track, startMs) never decreases */
  cues: CueFileCue[];
  stats: {
    sentences: number;
    cued: number;
    verdict: Verdict;
    message: string;
  };
}

export interface CueFileOptions extends Partial<AlignOptions> {
  /** times the alignment stages (not part of the cue file) */
  clock?: Clock;
}

/**
 * Align the book's sentences to the transcripts and build the cue file. Tracks are given by
 * position: a cue's `track` is the index of its track in `input.tracks`.
 */
export function buildCueFile(input: AlignInput, options: CueFileOptions = {}): CueFile {
  const { clock, ...rest } = options;
  // positional ids, so cues map back to the input order whatever ids the caller used
  const tracks = input.tracks.map((t, x) => ({ ...t, id: String(x) }));
  const res = alignBook({ sentences: input.sentences, tracks, transcripts: input.transcripts }, { ...APP_ALIGN_OPTIONS, ...rest }, clock);
  const cues: CueFileCue[] = [];
  let lastTrack = 0, lastStart = 0;
  for (const c of res.cues) {
    const track = Number(c.track);
    const startMs = Math.max(0, c.startMs);
    const endMs = Math.min(MAX_CUE_MS, c.endMs);
    // playback finds the spoken sentence by (track, start): keep that order in book order
    if (track < lastTrack || (track === lastTrack && startMs < lastStart)) continue;
    if (!(endMs > startMs)) continue;
    cues.push({ cfi: c.cfi, track, startMs, endMs });
    lastTrack = track;
    lastStart = startMs;
  }
  const chapters = res.stats.chapters;
  return {
    version: 1,
    tracks: input.tracks.length,
    cues,
    stats: { sentences: input.sentences.length, cued: cues.length, verdict: chapters.verdict, message: `${chapters.matched} of ${chapters.speechTracks} tracks matched` },
  };
}
