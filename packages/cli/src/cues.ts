// Sentence extraction from an upgraded book and the cue file the CLI writes between `align`
// and `build`: one entry per cued sentence, keyed by its stable section/sentence id, bound to
// the original book's SHA-256 so a changed book cannot silently get the wrong narration.
import { buildCueFile, type SentenceIn } from '@epub3-narration/core';

/** Longest cue end the aligner and playback accept (48 h). */
const MAX_CUE_MS = 48 * 3600 * 1000;
import type { ReadAlongAudioType, ReadAlongBuildCue } from '@epub3-narration/core';
import { sentencesOf } from '@epub3-narration/core';
import type { UpgradedBook } from './upgrade.ts';
import type { TranscriptFile } from './transcripts.ts';

export const CUE_VERSION = 1;
const MAX_CUES = 200_000;
const MAX_TRACKS = 2000;

export interface BookSentence {
  /** Position in the whole book, in reading order. */
  i: number;
  section: number;
  /** Position in the section's sentences. */
  sentence: number;
  /** Stable id `s<section>:<sentence>`. */
  id: string;
  text: string;
  chapter: string;
}

export interface ExtractedBook {
  upgraded: UpgradedBook;
  sentences: BookSentence[];
  /** Cue id to its place in the book. */
  byId: Map<string, BookSentence>;
}

export interface CueTrack {
  /** Path relative to the cue file's folder (or absolute). */
  path: string;
  mediaType: ReadAlongAudioType;
  durationMs?: number;
}

export interface CueEntry extends ReadAlongBuildCue {
  /** `s<section>:<sentence>`; must match section/sentence. */
  id: string;
}

export interface CueStats {
  sentences: number;
  cued: number;
  verdict: string;
  message: string;
}

export interface CueFile {
  version: 1;
  generator: string;
  book: { path: string; sha256: string; title: string };
  /** Locale used to split the book into sentences; `build` must use the same one. */
  segmentationLocale: string;
  /** Language passed to the aligner (`auto`, `en` or `vi`). */
  language: string;
  tracks: CueTrack[];
  /** In book order. */
  cues: CueEntry[];
  stats: CueStats;
}

export class CueFileError extends Error {
  override name = 'CueFileError';
}

/**
 * Every sentence of the upgraded book, in spine order. Sections that cannot be read or have
 * no text are skipped; the section index is still the spine position, so ids stay stable.
 */
export function extractSentences(upgraded: UpgradedBook): ExtractedBook {
  const sentences: BookSentence[] = [];
  for (const [section, source] of upgraded.source.sections.entries()) {
    if (source.mediaType !== 'application/xhtml+xml') continue;
    const doc = source.open();
    if (!doc) continue;
    let list: ReturnType<typeof sentencesOf>;
    try {
      list = sentencesOf(doc, upgraded.source.locale);
    } catch {
      continue;
    }
    const chapter =
      doc.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() ||
      doc.getElementsByTagNameNS('*', 'h1')[0]?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 300) ||
      `Section ${section + 1}`;
    for (const [sentence, piece] of list.sentences.entries()) {
      const id = `s${section}:${sentence}`;
      sentences.push({ i: sentences.length, section, sentence, id, text: piece.text, chapter });
    }
  }
  return { upgraded, sentences, byId: new Map(sentences.map((sentence) => [sentence.id, sentence])) };
}

export interface AlignTracks {
  /** Resolved on-disk path, for the cue file. */
  path: string;
  mediaType: ReadAlongAudioType;
  durationMs?: number;
}

/**
 * Runs the app's aligner over the book's sentences and the transcripts, then keeps only cues
 * whose sentence id exists. Cues are in book order, as `buildCueFile` leaves them.
 */
/** The book's sentences as the aligner reads them; a sentence's id stands in for its CFI. */
export function alignerSentences(book: ExtractedBook): SentenceIn[] {
  return book.sentences.map((sentence) => ({ i: sentence.i, section: sentence.section, cfi: sentence.id, text: sentence.text, chapter: sentence.chapter }));
}

export function alignBook(
  book: ExtractedBook,
  tracks: readonly AlignTracks[],
  transcripts: readonly (TranscriptFile | null)[],
  options: { lang: 'auto' | 'en' | 'vi'; generator: string; bookPath: string; bookSha256: string },
): CueFile {
  if (tracks.length === 0) throw new CueFileError('there are no audio tracks to align');
  if (tracks.length > MAX_TRACKS) throw new CueFileError(`more than ${MAX_TRACKS} audio tracks`);
  if (book.sentences.length === 0) throw new CueFileError('the book has no text sentences to align');
  let file: ReturnType<typeof buildCueFile>;
  try {
    file = buildCueFile(
      {
        sentences: alignerSentences(book),
        tracks: tracks.map((track, i) => ({ id: String(i), ...(track.durationMs === undefined ? {} : { durationSec: track.durationMs / 1000 }) })),
        transcripts: transcripts.map((transcript) => transcript ?? null),
      },
      { lang: options.lang },
    );
  } catch (error) {
    throw new CueFileError(`the aligner failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const cues: CueEntry[] = [];
  for (const cue of file.cues) {
    const sentence = book.byId.get(cue.cfi);
    if (!sentence) continue;
    cues.push({
      id: sentence.id,
      section: sentence.section,
      sentence: sentence.sentence,
      track: cue.track,
      startMs: cue.startMs,
      endMs: cue.endMs,
    });
    if (cues.length > MAX_CUES) throw new CueFileError(`more than ${MAX_CUES} cued sentences`);
  }
  if (cues.length === 0) throw new CueFileError('none of the book’s sentences could be matched to the narration');
  return {
    version: CUE_VERSION,
    generator: options.generator,
    book: { path: options.bookPath, sha256: options.bookSha256, title: book.upgraded.pkg.title },
    segmentationLocale: book.upgraded.source.locale,
    language: options.lang,
    tracks: tracks.map((track) => ({ path: track.path, mediaType: track.mediaType, ...(track.durationMs === undefined ? {} : { durationMs: track.durationMs }) })),
    cues,
    stats: { sentences: file.stats.sentences, cued: file.stats.cued, verdict: String(file.stats.verdict), message: file.stats.message },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function int(value: unknown, what: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new CueFileError(`${what} is not a whole number in ${min}..${max}`);
  return value;
}

/** Validates a cue file read from disk; throws CueFileError with the first problem. */
export function parseCueFile(value: unknown): CueFile {
  if (!isRecord(value)) throw new CueFileError('the cue file is not an object');
  if (value.version !== CUE_VERSION) throw new CueFileError(`the cue file has version ${String(value.version)}, not ${CUE_VERSION}`);
  if (!isRecord(value.book)) throw new CueFileError('the cue file has no book');
  const sha = value.book.sha256;
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/i.test(sha)) throw new CueFileError('the cue file’s book SHA-256 is missing or malformed');
  if (typeof value.book.path !== 'string') throw new CueFileError('the cue file’s book path is missing');
  if (typeof value.book.title !== 'string') throw new CueFileError('the cue file’s book title is missing');
  if (typeof value.segmentationLocale !== 'string' || value.segmentationLocale.length === 0) throw new CueFileError('the cue file’s segmentation locale is missing');
  if (typeof value.language !== 'string') throw new CueFileError('the cue file’s language is missing');
  if (!Array.isArray(value.tracks) || value.tracks.length === 0) throw new CueFileError('the cue file has no tracks');
  if (value.tracks.length > MAX_TRACKS) throw new CueFileError(`the cue file has more than ${MAX_TRACKS} tracks`);
  const tracks: CueTrack[] = value.tracks.map((raw, index) => {
    if (!isRecord(raw)) throw new CueFileError(`track ${index + 1} is not an object`);
    if (typeof raw.path !== 'string' || raw.path.length === 0) throw new CueFileError(`track ${index + 1} has no path`);
    if (typeof raw.mediaType !== 'string') throw new CueFileError(`track ${index + 1} has no media type`);
    const mediaType = raw.mediaType as ReadAlongAudioType;
    if (!['audio/mpeg', 'audio/mp4', 'audio/ogg; codecs=opus', 'audio/ogg', 'audio/opus', 'audio/aac'].includes(mediaType)) {
      throw new CueFileError(`track ${index + 1} has an unsupported media type ${mediaType}`);
    }
    return {
      path: raw.path,
      mediaType,
      ...(raw.durationMs === undefined ? {} : { durationMs: int(raw.durationMs, `track ${index + 1} duration`, 0) }),
    };
  });
  if (!Array.isArray(value.cues) || value.cues.length === 0) throw new CueFileError('the cue file has no cues');
  if (value.cues.length > MAX_CUES) throw new CueFileError(`the cue file has more than ${MAX_CUES} cues`);
  const seen = new Set<string>();
  const cues: CueEntry[] = value.cues.map((raw, index) => {
    if (!isRecord(raw)) throw new CueFileError(`cue ${index + 1} is not an object`);
    if (typeof raw.id !== 'string' || !/^s\d+:\d+$/.test(raw.id)) throw new CueFileError(`cue ${index + 1} has no valid id`);
    if (seen.has(raw.id)) throw new CueFileError(`cue ${index + 1} repeats ${raw.id}`);
    seen.add(raw.id);
    const section = int(raw.section, `cue ${index + 1} section`);
    const sentence = int(raw.sentence, `cue ${index + 1} sentence`);
    if (raw.id !== `s${section}:${sentence}`) throw new CueFileError(`cue ${index + 1} id does not match its section/sentence`);
    const track = int(raw.track, `cue ${index + 1} track`, 0, tracks.length - 1);
    const startMs = int(raw.startMs, `cue ${index + 1} start`, 0, MAX_CUE_MS);
    const endMs = int(raw.endMs, `cue ${index + 1} end`, 0, MAX_CUE_MS);
    if (endMs <= startMs) throw new CueFileError(`cue ${index + 1} ends before it starts`);
    return { id: raw.id, section, sentence, track, startMs, endMs };
  });
  if (!isRecord(value.stats)) throw new CueFileError('the cue file has no stats');
  const stats: CueStats = {
    sentences: int(value.stats.sentences, 'stats.sentences'),
    cued: int(value.stats.cued, 'stats.cued'),
    verdict: String(value.stats.verdict ?? ''),
    message: String(value.stats.message ?? ''),
  };
  return {
    version: CUE_VERSION,
    generator: typeof value.generator === 'string' ? value.generator : 'epub3-narration',
    book: { path: value.book.path, sha256: sha.toLowerCase(), title: value.book.title },
    segmentationLocale: value.segmentationLocale,
    language: value.language,
    tracks,
    cues,
    stats,
  };
}
