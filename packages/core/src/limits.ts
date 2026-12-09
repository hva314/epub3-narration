// Limits and shared types of the read-along build: how big a book it may write, and the audio
// types the EPUB 3 core media types allow.

/** Audio files a read-along book may have. */
export const MAX_OVERLAY_AUDIO = 2000;
/** Files one read-along build may produce: an XHTML and a SMIL per section, the CSS and the OPF. */
export const MAX_RA_FILES = 20_002;
/** Largest single generated file, and all of them together. */
export const MAX_RA_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_RA_TOTAL_BYTES = 512 * 1024 * 1024;
/** Longest zip entry name a build may name. */
export const MAX_ENTRY_NAME = 1024;
/** Longest footnote text kept; longer notes are cut. */
export const MAX_NOTE_TEXT = 2000;

/** Audio a read-along EPUB may carry: the EPUB 3.3 core media types. */
export const CORE_AUDIO_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/ogg; codecs=opus'] as const;
export type CoreAudioType = (typeof CORE_AUDIO_TYPES)[number];

/** What a read-along build did with its cues. */
export interface ReadAlongStats {
  /** Cues in the job, and how many ended up in the book's overlays. */
  cues: number;
  included: number;
  /** Cues whose sentence was not found (stale cues), could not be wrapped, or whose section failed its check. */
  notFound: number;
  unwrappable: number;
  sectionFallback: number;
  /** Spine sections, and how many got an overlay. */
  sections: number;
  overlays: number;
  /** Sum of the overlays' durations, as written in the package document. */
  durationMs: number;
}
