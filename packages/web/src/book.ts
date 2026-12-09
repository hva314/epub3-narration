// The book side of the site, run on the page: read the EPUB, upgrade it, find its sentences,
// have the speech engine listen to each audio file, align, build the overlays, and write the
// read-along book through a sink. It is the CLI's `make`, step for step, on the same core.
// Everything that reaches the book's bytes (the date, the narrator, the audio and its order)
// is a parameter, so the same inputs give the same book as the CLI.
import { buildReadAlong, type ReadAlongAudioType, type ZipSource } from '@epub3-narration/core';
import {
  alignBook,
  alignerSentences,
  assembleEpub,
  audioTypeOf,
  extractSentences,
  LiveCheck,
  NoSpeechModelError,
  planLanguages,
  readEpub,
  upgradeEpub,
  verdictWarning,
  type CueFile,
  type CueStats,
  type TranscriptFile,
  type TxSegment,
} from '@epub3-narration/core/book';

/** The speech engine, as the book needs it. */
export interface Listener {
  transcribe(track: number, file: File, onSegment: (segment: TxSegment) => void): Promise<TranscriptFile>;
}

export interface MakeBookInput {
  book: File;
  /** The audiobook's files, in reading order. */
  audio: readonly File[];
  /** Transcripts already made, by track; the engine listens to the tracks without one. */
  transcripts?: readonly (TranscriptFile | null)[];
  /** dcterms:modified and the zip's file times: an ISO 8601 date-time in whole seconds. */
  modified: string;
  narrator?: string;
  /** Written into the cue file as its generator. */
  generator: string;
  /** The language of the speech model this site serves. */
  modelLanguage: 'en' | 'vi';
  /** Starts the engine, once, when a track needs it. */
  listener: () => Promise<Listener>;
  /** Receives the book's bytes in order. */
  sink: (chunk: Uint8Array) => Promise<void>;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  signal?: AbortSignal;
}

export interface MadeBook {
  /** The alignment, as the CLI's `align` would write it. */
  cue: CueFile;
  /** Each track's transcript, given or heard. */
  transcripts: TranscriptFile[];
  /** How well the audio matched the book. */
  stats: CueStats;
  /** The book's size in bytes. */
  size: number;
}

/** A refusal or failure to show to the person, in words. */
export class BookError extends Error {
  override name = 'BookError';
}

/** The CLI's name for the book made from `name`. */
export function outputName(name: string): string {
  const dot = name.lastIndexOf('.');
  return `${dot > 0 ? name.slice(0, dot) : name} (read-along).epub`;
}

/** `date` as dcterms:modified wants it: ISO 8601 in UTC, whole seconds. */
export function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d+Z$/, 'Z');
}

/** A file read in pieces as the zip writer asks for them. */
function fileSource(file: Blob): ZipSource {
  return {
    size: file.size,
    async *chunks() {
      const reader = file.stream().getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}

export async function makeBook(input: MakeBookInput): Promise<MadeBook> {
  const log = input.log ?? (() => undefined);
  const warn = input.warn ?? (() => undefined);
  const stopped = (): void => {
    if (input.signal?.aborted) throw new BookError('stopped');
  };
  if (input.audio.length === 0) throw new BookError('add the audiobook’s files');
  const types: ReadAlongAudioType[] = input.audio.map((file) => {
    let type: ReadAlongAudioType;
    try {
      type = audioTypeOf(file.name);
    } catch (error) {
      throw new BookError(`${file.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (file.size === 0) throw new BookError(`${file.name} is empty`);
    return type;
  });

  const loaded = await readEpub(new Uint8Array(await input.book.arrayBuffer()), input.book.name).catch((error: unknown) => {
    throw new BookError(`${input.book.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  });
  const transcripts: Array<TranscriptFile | null> = input.audio.map((_, i) => input.transcripts?.[i] ?? null);
  const listen = transcripts.some((t) => t === null);
  let languages;
  try {
    languages = planLanguages(loaded.pkg.language, { choice: 'auto', model: 'auto', transcribe: listen });
  } catch (error) {
    if (error instanceof NoSpeechModelError) throw new BookError(error.message, { cause: error });
    throw error;
  }
  if (languages.speech !== null && languages.speech !== input.modelLanguage) {
    throw new BookError(`the book is in ${loaded.pkg.language}, and this site only has the ${input.modelLanguage === 'en' ? 'English' : 'Vietnamese'} speech model`);
  }
  const upgraded = upgradeEpub(loaded, { modified: input.modified, lang: languages.book, locale: languages.locale });
  for (const change of upgraded.changes) log(change);
  for (const warning of upgraded.warnings) warn(warning);
  const extracted = extractSentences(upgraded);
  if (extracted.sentences.length === 0) throw new BookError('the book has no text sentences to align');
  log(`${loaded.pkg.title || input.book.name}: ${extracted.sentences.length} sentences in ${upgraded.source.sections.length} sections`);

  const tracks = input.audio.map((file, i) => {
    const audioSec = transcripts[i]?.audioSec;
    return { path: file.name, mediaType: types[i]!, ...(audioSec === undefined ? {} : { durationMs: Math.round(audioSec * 1000) }) };
  });
  if (listen) {
    const listener = await input.listener();
    const check = new LiveCheck(alignerSentences(extracted), languages.aligner, log, warn);
    for (const [i, file] of input.audio.entries()) {
      if (transcripts[i]) continue;
      stopped();
      log(`listening to ${file.name}`);
      const transcript = await listener.transcribe(i, file, (segment) => check.segment(i, segment));
      transcripts[i] = transcript;
      if (transcript.segments.length === 0) warn(`no speech was found in ${file.name}`);
      if (transcript.audioSec !== undefined) tracks[i]!.durationMs = Math.round(transcript.audioSec * 1000);
    }
  }
  stopped();

  const cue = alignBook(extracted, tracks, transcripts, {
    lang: languages.aligner,
    generator: input.generator,
    bookPath: input.book.name,
    bookSha256: loaded.sha256,
  });
  const verdict = verdictWarning(cue.stats);
  if (verdict) warn(verdict);
  const built = buildReadAlong(upgraded.source, {
    cues: cue.cues.map(({ section, sentence, track, startMs, endMs }) => ({ section, sentence, track, startMs, endMs })),
    audio: types.map((mediaType) => ({ mediaType })),
    modified: input.modified,
    ...(input.narrator ? { narrator: input.narrator } : {}),
  });
  const audio = input.audio.map((file, i) => ({ entry: built.audio[i]!, source: fileSource(file) }));
  stopped();
  const size = await assembleEpub({ loaded, upgraded, built, audio, modified: new Date(input.modified) }, async (chunk) => {
    stopped();
    await input.sink(chunk);
  });
  return { cue, transcripts: transcripts as TranscriptFile[], stats: cue.stats, size };
}
