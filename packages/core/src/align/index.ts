// Audiobook read-along aligner: matches transcripts of the audiobook's tracks to the
// book's sentences and builds the cue file playback uses.
export { alignBook, DEFAULTS, type AlignInternals } from './align.ts';
export { LiveMatch, LIVE_DEFAULTS, type LiveOptions, type LiveReport, type LiveVerdict } from './live.ts';
export { buildCueFile, APP_ALIGN_OPTIONS, MAX_CUE_MS, type CueFile, type CueFileCue, type CueFileOptions } from './cueFile.ts';
export { normalizeText, guessLang, type Lang, type NormResult } from './normalize.ts';
export type {
  AlignInput,
  AlignOptions,
  AlignResult,
  AudioOnlySpan,
  BookPlace,
  ChapterEntry,
  ChapterStatus,
  ChapterSummary,
  Cue,
  CueSource,
  CueStats,
  FullStats,
  NoAudioSection,
  QuickStats,
  SentenceIn,
  StageMs,
  TrackIn,
  TranscriptIn,
  TxSegment,
  TxWord,
  Verdict,
} from './types.ts';
