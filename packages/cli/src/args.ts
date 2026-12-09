// Command-line parsing and validation. Commands can be given explicitly (`make`, `align`,
// `build`, `transcribe`) or a bare file is treated as `make`, so the common case is one line.
import { parseArgs } from 'node:util';
import { systemNow } from './clock.ts';
import { UsageError } from './errors.ts';

export type Command = 'make' | 'align' | 'build' | 'transcribe';
export type Lang = 'auto' | 'en' | 'vi';

export interface CliOptions {
  command: Command;
  book: string | null;
  audio: string[];
  transcripts: string[];
  cues: string | null;
  output: string | null;
  force: boolean;
  quiet: boolean;
  verbose: boolean;
  verify: boolean | null;
  modified: string;
  lang: Lang;
  locale: string | null;
  model: string;
  modelDir: string | null;
  modelsDir: string | null;
  download: boolean;
  noAsr: boolean;
  threads: number;
  narrator: string | null;
  allowDifferentBook: boolean;
  trustCuePaths: boolean;
  help: boolean;
  version: boolean;
}

export const VERSION = '0.1.0';

const OPTIONS = {
  audio: { type: 'string', multiple: true },
  transcript: { type: 'string', multiple: true },
  cues: { type: 'string' },
  output: { type: 'string', short: 'o' },
  force: { type: 'boolean' },
  quiet: { type: 'boolean' },
  verbose: { type: 'boolean' },
  verify: { type: 'boolean' },
  'no-verify': { type: 'boolean' },
  modified: { type: 'string' },
  lang: { type: 'string' },
  locale: { type: 'string' },
  model: { type: 'string' },
  'model-dir': { type: 'string' },
  'models-dir': { type: 'string' },
  'no-download': { type: 'boolean' },
  'no-asr': { type: 'boolean' },
  threads: { type: 'string' },
  narrator: { type: 'string' },
  'allow-different-book': { type: 'boolean' },
  'trust-cue-paths': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
} as const;

export const USAGE = `epub3-narration — create an EPUB 3 audiobook (Media Overlays) from a text EPUB

Usage:
  epub3-narration make <book.epub> --audio <file> [--audio <file> ...] [options]
  epub3-narration align <book.epub> --audio <file> [options] -o <cues.json>
  epub3-narration build <book.epub> --cues <cues.json> [-o <out.epub>]
  epub3-narration transcribe <audio.m4b> --lang en [options] [-o <transcript.json>]
  epub3-narration <book.epub> --audio <file>          # same as make

Commands:
  make        upgrade + extract + transcribe/align + write the read-along EPUB
  align       upgrade + extract + transcribe/align, then write a cue file
  build       upgrade + package an EPUB from a cue file (no transcription, no ffmpeg)
  transcribe  write one audio file's transcript (cache it, then pass --transcript)

Options:
  -o, --output <path>       output file (default: "<book> (read-along).epub" / "<book>.cues.json")
  --audio <path>            an audio file, in book order; repeat for several
  --transcript <path>       a transcript for the matching --audio (app/Whisper JSON, SRT, VTT)
  --cues <path>             a cue file from "align" (build only)
  --lang auto|en|vi         aligner language (default auto); also the ASR model language
  --locale <bcp47>          sentence segmentation locale (default: the book's language)
  --model auto|en|vi|id     speech model (default auto from the book's language)
  --model-dir <dir>         use model files already on disk
  --models-dir <dir>        model cache (default: $XDG_CACHE_HOME/epub3-narration/models)
  --no-download             fail instead of downloading a missing model
  --no-asr                  require --transcript for every audio file
  --threads <n>             recognizer threads (default: up to 4)
  --narrator <name>         media:narrator metadata
  --modified <ISO-8601>     dcterms:modified and zip time (default: now)
  --allow-different-book    build even when the cue file's book SHA-256 differs
  --trust-cue-paths         build: read audio the cue file names outside its own folder
  --verify / --no-verify    check the finished file's zip layout and durations (default: on)
  --force                   replace an existing output
  --quiet                   no progress lines
  --verbose                 print stack traces for unexpected failures
  -h, --help                this text
  -V, --version             version

Transcription needs ffmpeg on PATH. The first run downloads the pinned model for the book's
language (English or Vietnamese) into the cache. Without ASR, pass --transcript for every
--audio file.
`;

const COMMANDS = new Set<Command>(['make', 'align', 'build', 'transcribe']);

function one(value: string | boolean | undefined, what: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw new UsageError(`${what} needs a value`);
  return value;
}

function integer(value: unknown, what: string): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new UsageError(`${what} must be a whole number`);
  return Number(value);
}

function isoSeconds(value: string | null, now: () => Date): string {
  const date = value === null ? now() : new Date(value);
  if (Number.isNaN(date.getTime())) throw new UsageError('--modified is not a date');
  return date.toISOString().replace(/\.\d+Z$/, 'Z');
}

/** Parses the CLI's argv (without node/script). Throws UsageError for anything malformed. */
export function parseCli(argv: readonly string[], now: () => Date = systemNow): CliOptions {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const positionals = parsed.positionals;
  let command: Command = 'make';
  let rest = positionals;
  if (positionals[0] && COMMANDS.has(positionals[0] as Command)) {
    command = positionals[0] as Command;
    rest = positionals.slice(1);
  }
  const v = parsed.values;
  const help = v.help === true;
  const version = v.version === true;
  if (help || version) {
    return {
      command,
      book: rest[0] ?? null,
      audio: [],
      transcripts: [],
      cues: null,
      output: null,
      force: false,
      quiet: false,
      verbose: false,
      verify: null,
      modified: isoSeconds(null, now),
      lang: 'auto',
      locale: null,
      model: 'auto',
      modelDir: null,
      modelsDir: null,
      download: true,
      noAsr: false,
      threads: 4,
      narrator: null,
      allowDifferentBook: false,
      trustCuePaths: false,
      help,
      version,
    };
  }

  const langText = one(v.lang, '--lang') ?? 'auto';
  if (!['auto', 'en', 'vi'].includes(langText)) throw new UsageError('--lang must be auto, en or vi');
  const lang = langText as Lang;
  const threads = v.threads === undefined ? 4 : integer(v.threads, '--threads');
  if (threads < 1 || threads > 64) throw new UsageError('--threads must be between 1 and 64');

  const book = rest[0] ?? null;
  const extra = rest.slice(1);
  if (command !== 'transcribe' && extra.length > 0) throw new UsageError(`unexpected argument: ${extra[0]}`);
  const audio = (v.audio ?? []) as string[];
  const transcripts = (v.transcript ?? []) as string[];
  const output = one(v.output, '--output');
  const cues = one(v.cues, '--cues');
  const narrator = one(v.narrator, '--narrator');
  if (narrator !== null && narrator.length > 500) throw new UsageError('--narrator is longer than 500 characters');
  const modified = isoSeconds(one(v.modified, '--modified'), now);
  const verify = v['no-verify'] === true ? false : v.verify === true ? true : null;
  const modelDir = one(v['model-dir'], '--model-dir');
  const modelsDir = one(v['models-dir'], '--models-dir');
  const model = one(v.model, '--model') ?? 'auto';

  if (command === 'transcribe') {
    if (book === null) throw new UsageError('transcribe needs an audio file');
    if (audio.length > 0) throw new UsageError('transcribe takes the audio file as its argument, not --audio');
    if (cues !== null) throw new UsageError('transcribe does not use --cues');
    if (transcripts.length > 0) throw new UsageError('transcribe writes a transcript; it does not read one');
  } else if (book === null) {
    throw new UsageError(`${command} needs a book`);
  }
  if (command === 'build') {
    if (cues === null) throw new UsageError('build needs --cues');
    if (audio.length > 0 && transcripts.length > 0) throw new UsageError('build takes audio overrides with --audio, not transcript files');
    if (transcripts.length > 0) throw new UsageError('build does not read transcripts; align writes the cue file');
  } else if (v['trust-cue-paths'] === true) {
    throw new UsageError('--trust-cue-paths is only for build');
  }
  if (command !== 'build' && command !== 'transcribe') {
    if (audio.length === 0) throw new UsageError(`${command} needs at least one --audio file`);
    if (transcripts.length > audio.length) throw new UsageError('there are more --transcript files than --audio files');
    if (cues !== null) throw new UsageError('--cues is only for build');
  }
  if (!['auto', 'en', 'vi'].includes(model) && modelDir !== null) {
    throw new UsageError('--model and --model-dir are alternatives');
  }
  return {
    command,
    book,
    audio,
    transcripts,
    cues,
    output,
    force: v.force === true,
    quiet: v.quiet === true,
    verbose: v.verbose === true,
    verify,
    modified,
    lang,
    locale: one(v.locale, '--locale'),
    model,
    modelDir,
    modelsDir,
    download: v['no-download'] !== true,
    noAsr: v['no-asr'] === true,
    threads,
    narrator,
    allowDifferentBook: v['allow-different-book'] === true,
    trustCuePaths: v['trust-cue-paths'] === true,
    help,
    version,
  };
}
