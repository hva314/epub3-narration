// Input and output shapes of the aligner. The inputs are the shared files of the build spec:
// sentences.json, the track list and one transcript JSON per track.

/** A book sentence in reading order (sentences.json). */
export interface SentenceIn {
  i: number;
  section: number;
  cfi: string;
  text: string;
  chapter?: string;
}

/** An audio track in book order. */
export interface TrackIn {
  id: string;
  /** Length of the audio; used for the end of the last cue and for quick mode. */
  durationSec?: number;
  /** Shown in the chapter map only. */
  title?: string;
}

export interface TxWord {
  /** The recognised word (lower case, edge punctuation stripped). */
  w: string;
  startMs: number;
  endMs: number;
  /** The model's own spelling before lower-casing, when it has one. */
  raw?: string;
}

export interface TxSegment {
  startMs: number;
  endMs: number;
  text: string;
  words?: TxWord[];
}

/** One track's transcript (the shared transcript JSON); times are ms from the track start. */
export interface TranscriptIn {
  version?: number;
  track: string;
  model?: string;
  audioSec?: number;
  wordTimes?: boolean;
  segments: TxSegment[];
  /** Raw VAD speech regions [startMs, endMs]. */
  vad?: { atomsMs?: number[][] };
}

export interface AlignInput {
  sentences: readonly SentenceIn[];
  tracks: readonly TrackIn[];
  /** Parallel to tracks; null where the track has no transcript (yet). */
  transcripts: ReadonlyArray<TranscriptIn | null | undefined>;
}

export interface AlignOptions {
  lang: 'en' | 'vi' | 'auto';
  /** chapter-first (stage 1 spans, then anchors per window) or one global chain */
  mode: 'chapter' | 'global';
  /** stage 1 only, on the first and last quickSec of each track */
  quick: boolean;
  quickSec: number;
  /** 'segments' ignores word times even when present */
  times: 'auto' | 'segments';
  /** book words added on both sides of a track's span for stage 2 */
  margin: number;
  k1: number;
  k2: number;
  minK: number;
  maxCells: number;
  edgeWords: number;
  edgeBook: number;
  maxWps: number;
  jumpSlack: number;
  minPiece: number;
  maxSkipWords: number;
  minAnchors: number;
  minDensity: number;
  minWords: number;
  fullDensity: number;
  overlapTol: number;
  subTiming: 'sandwich' | 'all' | 'none' | boolean;
  pauseMs: number;
  tailMs: number;
  snap: 'none' | 'segment' | 'silence';
  snapMs: number;
  snapAll: boolean;
  snapGapMs: number;
  minSilenceMs: number;
  edgeMaxWords: number;
  minAudioOnlyMs: number;
  unreadWordShare: number;
  unreadTimeShare: number;
  /**
   * Chapter mode: stage 1 matches a track that lasts at least 1.5 times this many seconds as
   * pieces of about this length (an audiobook in one file). Unset or 0: every track whole, as
   * in measurements. Not in DEFAULTS; buildCueFile sets it.
   */
  splitSec?: number;
  /** Attach the word alignment behind the cues as a non-enumerable `internals` property. */
  internals?: boolean;
}

export type ChapterStatus = 'matched' | 'weak' | 'noText' | 'conflict' | 'noTranscript';
export type Verdict = 'match' | 'partial' | 'wrong-book';
export type CueSource = 'match' | 'sub' | 'interp' | 'edge';

export interface Cue {
  i: number;
  cfi: string;
  track: string;
  startMs: number;
  endMs: number;
  /** 'anchored' when the first word matched exactly */
  cls: 'anchored' | 'interpolated';
  /** share of the sentence's words matched exactly or loosely */
  conf: number;
  /** what timed the start */
  by: CueSource;
  /** the part in the next track of a sentence read across two tracks */
  cont?: { track: string; startMs: number; endMs: number };
}

export interface AudioOnlySpan {
  track: string;
  startMs: number;
  endMs: number;
  /** transcript words inside (0: silence or music) */
  words: number;
}

export interface BookPlace {
  word: number;
  sentence: number;
  section: number;
  chapter: string;
}

export interface ChapterEntry {
  track: string;
  title: string;
  status: ChapterStatus;
  conf: number;
  words: number;
  anchors: number;
  anchorsPer1000: number;
  book: { start: BookPlace; end: BookPlace; words: number } | null;
  anchorMs: [number, number] | null;
  piecesDropped: number;
  wordsPerSec: number | null;
  /** stage 2: the first and last book word aligned */
  aligned?: { start: BookPlace; end: BookPlace; words: number } | null;
  /** stage 2 statistics */
  words2?: {
    window: [number, number];
    anchors: number;
    strays: number;
    cells: number;
    skippedBlocks: number;
    splitGaps: number;
    exact: number;
    loose: number;
    sub: number;
  };
}

export interface NoAudioSection {
  section: number;
  chapter: string;
  words: number;
}

export interface ChapterSummary {
  verdict: Verdict;
  message: string;
  tracks: number;
  speechTracks: number;
  matched: number;
  weak: number;
  noText: number;
  conflict: number;
  noTranscript: number;
  bookWordsCovered: number;
  bookWords: number;
  coverage: number;
  anchorsPer1000: number;
  noAudioSections: NoAudioSection[];
  noAudioSectionsStage1?: NoAudioSection[];
  coverageAligned?: number;
}

export interface CueStats {
  sentences: number;
  sentencesWithWords: number;
  cues: number;
  anchored: number;
  interpolated: number;
  anchoredPct: number;
  by: Record<CueSource, number>;
  unreadInSpan: number;
  notCovered: number;
  withCont: number;
  meanConf: number;
  nonMonotoneFixed: number;
  snapped: number;
  audioOnlySpans: number;
  audioOnlySec: number;
}

/** Milliseconds per stage (0 when no clock is given). */
export interface StageMs {
  book: number;
  transcripts: number;
  chapters: number;
  words?: number;
  cues?: number;
}

export interface QuickStats {
  version: 1;
  mode: 'quick';
  lang: 'en' | 'vi';
  quickSec: number;
  bookWords: number;
  sentences: number;
  chapters: ChapterSummary;
  ms: StageMs;
  options: AlignOptions;
}

export interface FullStats extends CueStats {
  version: 1;
  mode: 'chapter' | 'global';
  lang: 'en' | 'vi';
  times: 'auto' | 'segments';
  snap: 'none' | 'segment' | 'silence';
  bookWords: number;
  transcriptWords: number;
  wordTimes: boolean;
  bookWordsAligned: { exact: number; loose: number; sub: number; sharePct: number };
  dpCells: number;
  skippedBlocks: number;
  chapters: ChapterSummary;
  ms: StageMs;
  options: AlignOptions;
}

export interface AlignResult {
  cues: Cue[];
  audioOnly: AudioOnlySpan[];
  chapterMap: ChapterEntry[];
  stats: FullStats | QuickStats;
}
