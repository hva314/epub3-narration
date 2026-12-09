// The epub3-narration entry point: load a text EPUB, upgrade it to EPUB 3, extract its
// sentences, transcribe/align the audiobook, build the overlay files, and write a verified
// EPUB. `runCli` returns an exit code and takes its streams/clock/verifier as arguments so the
// whole command surface can be exercised without spawning a process.
import { mkdir, readFile, realpath, stat, writeFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ZipLimitError, buildReadAlong, type ReadAlongAudioType, type ReadAlongBuildCue } from '@epub3-narration/core';
import { parseCli, USAGE, VERSION, type CliOptions, type Lang } from './args.ts';
import { audioTypeOf, probeDurationMs } from './audio.ts';
import { systemNow } from './clock.ts';
import { alignBook, alignerSentences, CueFileError, extractSentences, parseCueFile, type CueFile, type CueStats, type ExtractedBook } from './cues.ts';
import { CliError, UsageError } from './errors.ts';
import { loadEpub, type LoadedEpub } from './epub.ts';
import { assembleEpub, checkOutputPath, openAudio, writeEpub, type OpenAudio } from './package.ts';
import { ensureModel, type EnsureModelOptions, type ModelPaths } from './asr/models.ts';
import { transcribeAudio } from './asr/transcribe.ts';
import { TranscriptionCancelled } from './asr/transcribe.ts';
import { parseTranscript, type TranscriptFile } from './transcripts.ts';
import { upgradeEpub, type UpgradedBook } from './upgrade.ts';
import { verifyEpub, type VerifyResult } from './verify.ts';
import { installDomGlobals } from './xml.ts';
import { LiveCheck, verdictWarning } from './liveCheck.ts';

export interface CliIo {
  cwd?: string;
  /** Progress and results (stdout). */
  log?: (line: string) => void;
  /** Warnings and failures (stderr). */
  warn?: (line: string) => void;
  now?: () => Date;
  signal?: AbortSignal;
  verify?: (path: string) => Promise<VerifyResult> | VerifyResult;
  probeDuration?: (path: string) => Promise<number | null>;
  ensureModel?: (options: EnsureModelOptions) => Promise<ModelPaths>;
  transcribe?: typeof transcribeAudio;
}

interface Io {
  cwd: string;
  log: (line: string) => void;
  warn: (line: string) => void;
  now: () => Date;
  signal?: AbortSignal;
  verify: (path: string) => Promise<VerifyResult> | VerifyResult;
  probeDuration: (path: string) => Promise<number | null>;
  ensureModel: (options: EnsureModelOptions) => Promise<ModelPaths>;
  transcribe: typeof transcribeAudio;
}

function makeIo(io: CliIo): Io {
  return {
    cwd: io.cwd ?? process.cwd(),
    log: io.log ?? ((line) => process.stdout.write(`${line}\n`)),
    warn: io.warn ?? ((line) => process.stderr.write(`${line}\n`)),
    now: io.now ?? systemNow,
    ...(io.signal ? { signal: io.signal } : {}),
    verify: io.verify ?? verifyEpub,
    probeDuration: io.probeDuration ?? probeDurationMs,
    ensureModel: io.ensureModel ?? ensureModel,
    transcribe: io.transcribe ?? transcribeAudio,
  };
}

const baseLanguage = (language: string): string => language.split(/[-_]/)[0]!.toLowerCase();
const isSupported = (value: string): value is 'en' | 'vi' => value === 'en' || value === 'vi';

function stemOf(path: string): string {
  const name = basename(path);
  return name.slice(0, name.length - extname(name).length);
}

function defaultOutput(book: string, command: 'make' | 'build' | 'align' | 'transcribe'): string {
  const stem = stemOf(book);
  if (command === 'align') return join(dirname(book), `${stem}.cues.json`);
  if (command === 'transcribe') return join(dirname(book), `${stem}.transcript.json`);
  return join(dirname(book), `${stem} (read-along).epub`);
}

function isoDate(value: string): Date {
  return new Date(value);
}

function posix(path: string): string {
  return path.split(sep).join('/');
}

function relativeForCue(fromDir: string, path: string): string {
  const rel = relative(fromDir, path);
  return rel.length > 0 ? posix(rel) : basename(path);
}

function resolveTrackPath(baseDir: string, path: string): string {
  return resolve(baseDir, path);
}

/** Whether `path` is `dir` or inside it. */
function within(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  // A name like "..intro.mp3" is inside; only a ".." path segment leaves the folder.
  return rel === '' || (rel.split(sep)[0] !== '..' && !isAbsolute(rel));
}

/**
 * The audio files a cue file names. Unless the cue file is trusted, every one must be inside the
 * cue file's folder, also once symlinks are followed: a cue file from someone else could
 * otherwise copy the user's own recordings into a book they then share.
 */
async function cueTrackPaths(cue: CueFile, cueDir: string, trusted: boolean): Promise<string[]> {
  const paths = cue.tracks.map((track) => resolveTrackPath(cueDir, track.path));
  if (trusted) return paths;
  const realDir = await realpath(cueDir);
  for (const [i, track] of cue.tracks.entries()) {
    const path = paths[i]!;
    // A missing file is reported later, with the other checks of each track.
    const real = await realpath(path).catch(() => null);
    if (isAbsolute(track.path) || !within(cueDir, path) || (real !== null && !within(realDir, real))) {
      throw new CliError(
        `the cue file names audio outside the cue file's folder: ${track.path}`,
        'a cue file from someone else could use this to copy your files into the book; pass the audio with --audio, or use --trust-cue-paths for a cue file you made',
      );
    }
  }
  return paths;
}

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new CliError(`could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  } catch (error) {
    throw new CliError(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeJson(path: string, value: unknown, force: boolean): Promise<void> {
  await ensureWritable(path, force);
  const part = `${path}.part`;
  try {
    await writeFile(part, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
    await rename(part, path);
  } catch (error) {
    await rm(part, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function ensureWritable(path: string, force: boolean): Promise<void> {
  try {
    await stat(path);
    if (!force) throw new CliError(`${path} already exists; use --force to replace it`);
  } catch (error) {
    if (error instanceof CliError) throw error;
    // missing: fine
  }
  await mkdir(dirname(path), { recursive: true });
}

async function readTranscript(path: string): Promise<TranscriptFile> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new CliError(`could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return parseTranscript(text, path).transcript;
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error));
  }
}

function describeStats(stats: CueStats): string {
  return `${stats.cued} of ${stats.sentences} sentences have narration (${stats.verdict})`;
}

/**
 * Audio + transcripts for `make` / `align`; transcribes only the tracks without a transcript,
 * checking as it goes that the recognised text is in the book.
 */
async function prepareTracks(
  options: CliOptions,
  paths: readonly string[],
  language: 'en' | 'vi',
  io: Io,
  book: { extracted: ExtractedBook; lang: 'auto' | 'en' | 'vi' },
): Promise<{ tracks: Array<{ path: string; mediaType: ReturnType<typeof audioTypeOf>; durationMs?: number }>; transcripts: Array<TranscriptFile | null> }> {
  const tracks: Array<{ path: string; mediaType: ReturnType<typeof audioTypeOf>; durationMs?: number }> = await Promise.all(
    paths.map(async (path) => {
      const absolute = resolve(io.cwd, path);
      let mediaType: ReturnType<typeof audioTypeOf>;
      try {
        mediaType = audioTypeOf(absolute);
        const info = await stat(absolute);
        if (!info.isFile() || info.size === 0) throw new Error('not a non-empty file');
      } catch (error) {
        throw new CliError(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return { path: absolute, mediaType } satisfies { path: string; mediaType: ReturnType<typeof audioTypeOf> };
    }),
  );
  const transcripts: Array<TranscriptFile | null> = new Array(tracks.length).fill(null);
  let models: ModelPaths | null = null;
  let check: LiveCheck | null = null;
  for (const [i, absolute] of options.transcripts.entries()) {
    transcripts[i] = await readTranscript(resolve(io.cwd, absolute));
  }
  for (const [i, track] of tracks.entries()) {
    if (transcripts[i]) {
      const duration = transcripts[i]!.audioSec !== undefined ? Math.round(transcripts[i]!.audioSec! * 1000) : await io.probeDuration(track.path);
      if (duration !== null) track.durationMs = duration;
      continue;
    }
    if (options.noAsr) throw new CliError(`no transcript was given for audio ${i + 1} (${track.path}) and --no-asr was set`);
    models ??= await io.ensureModel({
      choice: options.model,
      language,
      ...(options.modelDir ? { modelDir: resolve(io.cwd, options.modelDir) } : {}),
      ...(options.modelsDir ? { modelsDir: resolve(io.cwd, options.modelsDir) } : {}),
      download: options.download,
      ...(options.quiet ? {} : { onStatus: (message) => io.log(`  ${message}`) }),
    });
    check ??= new LiveCheck(alignerSentences(book.extracted), book.lang, options.quiet ? null : io.log, io.warn);
    const live = check;
    if (!options.quiet) io.log(`transcribing ${basename(track.path)}`);
    const transcript = await io.transcribe(track.path, i, {
      paths: models,
      threads: options.threads,
      ...(io.signal ? { signal: io.signal } : {}),
      ...(options.quiet ? {} : { onProgress: (ms) => io.log(`  ${basename(track.path)}: ${Math.floor(ms / 1000)} s`) }),
      onSegment: (segment) => live.segment(i, segment),
    });
    transcripts[i] = transcript;
    if (transcript.segments.length === 0) io.warn(`warning: no speech was found in ${basename(track.path)}`);
    if (transcript.audioSec !== undefined) track.durationMs = Math.round(transcript.audioSec * 1000);
  }
  return { tracks, transcripts };
}

function languageForAsr(book: LoadedEpub, requested: Lang, model: string): 'en' | 'vi' {
  if (requested !== 'auto') return requested;
  if (model === 'en' || model.startsWith('en-')) return 'en';
  if (model === 'vi' || model.startsWith('vi-')) return 'vi';
  const bookBase = baseLanguage(book.pkg.language || '');
  if (isSupported(bookBase)) return bookBase;
  throw new CliError(
    `the book's language (${book.pkg.language || 'unknown'}) has no built-in speech model`,
    'pass --transcript with a transcript from Whisper, or name a model with --model/--model-dir',
  );
}

function alignerLanguage(book: LoadedEpub, requested: Lang): 'auto' | 'en' | 'vi' {
  if (requested !== 'auto') return requested;
  const bookBase = baseLanguage(book.pkg.language || '');
  return isSupported(bookBase) ? bookBase : 'auto';
}

function segmentationLocale(book: LoadedEpub, options: CliOptions, asrLanguage: 'en' | 'vi' | null): string {
  return options.locale ?? book.pkg.language ?? asrLanguage ?? 'en';
}

async function packageCue(
  cue: CueFile,
  loaded: LoadedEpub,
  upgraded: UpgradedBook,
  options: CliOptions,
  io: Io,
  cueDir: string,
  audioPaths?: readonly string[],
): Promise<void> {
  const paths = audioPaths ?? cue.tracks.map((track) => resolveTrackPath(cueDir, track.path));
  if (paths.length !== cue.tracks.length) throw new CliError(`the cue file has ${cue.tracks.length} tracks, but ${paths.length} audio files were given`);
  const opened: OpenAudio[] = [];
  try {
    const types: ReadAlongAudioType[] = [];
    for (const path of paths) {
      try {
        types.push(audioTypeOf(path));
        opened.push(await openAudio(path));
      } catch (error) {
        throw new CliError(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await buildBook(cue, loaded, upgraded, options, io, types, opened);
  } finally {
    await Promise.all(opened.map((audio) => audio.close().catch(() => undefined)));
  }
}

/** Rewords the zip size limit for someone making a book. */
function tooLarge(error: unknown): never {
  if (error instanceof ZipLimitError) throw new CliError(`the book is too large: ${error.message}. Use audio at a lower bit rate, or split the book.`);
  throw error;
}

/** Builds the overlays and streams the book, with every audio file already open. */
async function buildBook(
  cue: CueFile,
  loaded: LoadedEpub,
  upgraded: UpgradedBook,
  options: CliOptions,
  io: Io,
  types: readonly ReadAlongAudioType[],
  opened: readonly OpenAudio[],
): Promise<void> {
  const cues: ReadAlongBuildCue[] = cue.cues.map((entry) => ({
    section: entry.section,
    sentence: entry.sentence,
    track: entry.track,
    startMs: entry.startMs,
    endMs: entry.endMs,
  }));
  const built = buildReadAlong(upgraded.source, {
    cues,
    audio: types.map((mediaType) => ({ mediaType })),
    modified: options.modified,
    ...(options.narrator ? { narrator: options.narrator } : {}),
    ...(options.quiet ? {} : { onProgress: (done, total) => io.log(`  overlays: ${done}/${total} sections`) }),
  });
  const audio = opened.map((source, i) => ({ entry: built.audio[i]!, source }));
  const output = resolve(io.cwd, options.output ?? defaultOutput(loaded.path, 'make'));
  checkOutputPath(loaded.path, output);
  const input = { loaded, upgraded, built, audio, modified: isoDate(options.modified) };
  const result = await writeEpub(output, (sink) => assembleEpub(input, sink).catch(tooLarge), {
    force: options.force,
    ...(options.verify === false
      ? {}
      : {
          verify: async (part: string) => {
            const verified = await io.verify(part);
            if (!verified.ran) io.warn(verified.output);
            else if (!options.quiet) io.log(verified.output.split('\n')[0] ?? 'verified');
          },
        }),
  });
  io.log(`wrote ${output} (${(result.bytes / 1024 / 1024).toFixed(1)} MB, sha256 ${result.sha256})`);
  io.log(`  ${built.stats.cues} cues, ${built.stats.overlays} overlays, ${Math.floor(built.stats.durationMs / 1000)} s of narration`);
}

async function runTranscribe(options: CliOptions, io: Io): Promise<void> {
  const audio = resolve(io.cwd, options.book!);
  let language: 'en' | 'vi';
  if (options.lang !== 'auto') language = options.lang;
  else if (options.model.startsWith('vi')) language = 'vi';
  else if (options.model === 'en' || options.model.startsWith('en')) language = 'en';
  else throw new CliError('transcribe needs --lang en|vi or a named --model');
  const models = await io.ensureModel({
    choice: options.model,
    language,
    ...(options.modelDir ? { modelDir: resolve(io.cwd, options.modelDir) } : {}),
    ...(options.modelsDir ? { modelsDir: resolve(io.cwd, options.modelsDir) } : {}),
    download: options.download,
    ...(options.quiet ? {} : { onStatus: (message) => io.log(`  ${message}`) }),
  });
  if (!options.quiet) io.log(`transcribing ${basename(audio)}`);
  const transcript = await io.transcribe(audio, 0, {
    paths: models,
    threads: options.threads,
    ...(io.signal ? { signal: io.signal } : {}),
    ...(options.quiet ? {} : { onProgress: (ms) => io.log(`  ${Math.floor(ms / 1000)} s`) }),
  });
  const output = resolve(io.cwd, options.output ?? defaultOutput(audio, 'transcribe'));
  checkOutputPath(audio, output);
  await writeJson(output, transcript, options.force);
  io.log(`wrote ${output} (${transcript.segments.length} passages)`);
}

async function runAlignOrMake(options: CliOptions, io: Io): Promise<void> {
  const bookPath = resolve(io.cwd, options.book!);
  const loaded = await loadEpub(bookPath);
  const missingTranscripts = options.transcripts.length < options.audio.length;
  // A full set of transcripts does not need a speech model, so only resolve the ASR language
  // when something actually has to be transcribed.
  const asrLanguage = missingTranscripts && !options.noAsr ? languageForAsr(loaded, options.lang, options.model) : null;
  const locale = segmentationLocale(loaded, options, asrLanguage);
  const upgraded = upgradeEpub(loaded, {
    modified: options.modified,
    lang: baseLanguage(loaded.pkg.language || '') || asrLanguage || 'en',
    locale,
  });
  reportUpgrade(upgraded, options, io);
  const extracted = extractSentences(upgraded);
  if (extracted.sentences.length === 0) throw new CliError('the book has no text sentences to align');
  if (!options.quiet) io.log(`${loaded.pkg.title || basename(bookPath)}: ${extracted.sentences.length} sentences in ${upgraded.source.sections.length} sections`);
  const lang = alignerLanguage(loaded, options.lang);
  const prepared = await prepareTracks(
    options,
    options.audio,
    asrLanguage ?? (isSupported(baseLanguage(loaded.pkg.language || '')) ? (baseLanguage(loaded.pkg.language || '') as 'en' | 'vi') : 'en'),
    io,
    { extracted, lang },
  );
  const cueDir = options.command === 'align' ? dirname(resolve(io.cwd, options.output ?? defaultOutput(bookPath, 'align'))) : dirname(bookPath);
  const tracksForFile = prepared.tracks.map((track) => ({ ...track, path: relativeForCue(cueDir, track.path) }));
  const cue = alignBook(extracted, tracksForFile, prepared.transcripts, {
    lang,
    generator: `epub3-narration ${VERSION}`,
    bookPath: relativeForCue(cueDir, bookPath),
    bookSha256: loaded.sha256,
  });
  if (!options.quiet) io.log(describeStats(cue.stats));
  const warning = verdictWarning(cue.stats);
  if (warning) io.warn(warning);
  if (options.command === 'align') {
    const output = resolve(io.cwd, options.output ?? defaultOutput(bookPath, 'align'));
    checkOutputPath(bookPath, output);
    await writeJson(output, cue, options.force);
    io.log(`wrote ${output} (${cue.cues.length} cues)`);
    if (tracksForFile.some((track) => track.path.startsWith('../'))) {
      io.warn('note: some audio is outside the cue file\'s folder; build will need it passed with --audio, or --trust-cue-paths');
    }
    return;
  }
  // The cue file is not written for make; the paths in it are relative to the book's folder.
  const absolute = cue.tracks.map((track) => resolve(cueDir, track.path));
  await packageCue(cue, loaded, upgraded, options, io, cueDir, absolute);
}

async function runBuild(options: CliOptions, io: Io): Promise<void> {
  const cuesPath = resolve(io.cwd, options.cues!);
  const raw = await readJson(cuesPath);
  let cue: CueFile;
  try {
    cue = parseCueFile(raw);
  } catch (error) {
    if (error instanceof CueFileError) throw new CliError(`${cuesPath}: ${error.message}`);
    throw error;
  }
  const bookPath = resolve(io.cwd, options.book!);
  const loaded = await loadEpub(bookPath);
  if (cue.book.sha256 !== loaded.sha256 && !options.allowDifferentBook) {
    throw new CliError('the cue file was made for a different book (its SHA-256 does not match)', 'use --allow-different-book if you changed the book on purpose');
  }
  if (cue.book.sha256 !== loaded.sha256) io.warn('warning: the cue file is for a different book; continuing because --allow-different-book was given');
  const upgraded = upgradeEpub(loaded, { modified: options.modified, lang: baseLanguage(loaded.pkg.language || '') || 'en', locale: cue.segmentationLocale });
  reportUpgrade(upgraded, options, io);
  const cueDir = dirname(cuesPath);
  const overrides = options.audio.length > 0 ? options.audio.map((path) => resolve(io.cwd, path)) : undefined;
  if (overrides && overrides.length !== cue.tracks.length) throw new CliError(`--audio was given ${overrides.length} times but the cue file has ${cue.tracks.length} tracks`);
  const paths = overrides ?? (await cueTrackPaths(cue, cueDir, options.trustCuePaths));
  // What goes into the book, said before it is read.
  if (!options.quiet) for (const [i, path] of paths.entries()) io.log(`  audio ${i + 1}: ${path}`);
  await packageCue(cue, loaded, upgraded, options, io, cueDir, paths);
}

function reportUpgrade(upgraded: UpgradedBook, options: CliOptions, io: Io): void {
  if (!options.quiet) for (const change of upgraded.changes) io.log(`  ${change}`);
  for (const warning of upgraded.warnings) io.warn(`warning: ${warning}`);
}

async function run(options: CliOptions, io: Io): Promise<number> {
  if (options.help) {
    io.log(USAGE);
    return 0;
  }
  if (options.version) {
    io.log(VERSION);
    return 0;
  }
  if (options.command === 'transcribe') {
    await runTranscribe(options, io);
    return 0;
  }
  if (options.command === 'build') {
    await runBuild(options, io);
    return 0;
  }
  await runAlignOrMake(options, io);
  return 0;
}

/** Runs the CLI and returns its exit code. */
export async function runCli(argv: readonly string[], cli: CliIo = {}): Promise<number> {
  installDomGlobals();
  const io = makeIo(cli);
  let options: CliOptions;
  try {
    options = parseCli(argv, io.now);
  } catch (error) {
    if (error instanceof UsageError) {
      io.warn(`error: ${error.message}`);
      io.warn(USAGE);
      return 2;
    }
    throw error;
  }
  try {
    return await run(options, io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.warn(`error: ${error.message}`);
      io.warn(USAGE);
      return 2;
    }
    if (error instanceof TranscriptionCancelled) {
      io.warn('stopped');
      return 130;
    }
    if (error instanceof CliError) {
      io.warn(`error: ${error.message}`);
      if (error.hint) io.warn(`  ${error.hint}`);
      return 1;
    }
    if (error instanceof CueFileError) {
      io.warn(`error: ${error.message}`);
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.warn(`error: ${message}`);
    if (options.verbose && error instanceof Error && error.stack) io.warn(error.stack);
    return 1;
  }
}

/** The process entry point: sets up Ctrl-C and returns the exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const controller = new AbortController();
  const onSignal = (): void => {
    process.stderr.write('stopping…\n');
    controller.abort();
  };
  process.once('SIGINT', onSignal);
  try {
    return await runCli(argv, { signal: controller.signal });
  } finally {
    process.removeListener('SIGINT', onSignal);
  }
}
