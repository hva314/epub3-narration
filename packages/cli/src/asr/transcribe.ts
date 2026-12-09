// One track from audio to a transcript: ffmpeg decodes to 16 kHz mono PCM on its standard
// output, Silero VAD finds speech, and the sherpa transducer recognises each speech region.
// Only one region and one recognition result are alive at a time, so a long audiobook does not
// grow memory. The result is the app's transcript JSON (word times and raw VAD regions).
import { spawn } from 'node:child_process';
import { CliError } from '../errors.ts';
import type { TranscriptFile, TxSegment } from '../transcripts.ts';
import type { ModelPaths } from './models.ts';
import { loadSherpa } from './sherpa.ts';
import { WavParser } from './wav.ts';
import { segment as toSegment } from './words.ts';

const RATE = 16_000;
const WINDOW = 512;
const PROGRESS_MS = 10_000;

export interface TranscribeOptions {
  paths: ModelPaths;
  threads: number;
  ffmpeg?: string;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
  /** Called about every ten seconds of decoded audio. */
  onProgress?: (processedMs: number) => void;
  /** Called with each passage as soon as it is recognised (the live match check reads them). */
  onSegment?: (segment: TxSegment) => void;
}

/** Stops a transcription from another turn (Ctrl-C). */
export class TranscriptionCancelled extends Error {
  override name = 'TranscriptionCancelled';
}

/**
 * Transcribes one file. `track` is written into the transcript (the app uses it to name the
 * track). Throws CliError when ffmpeg, the model, or the audio cannot be used.
 */
export async function transcribeAudio(audioPath: string, track: number, options: TranscribeOptions): Promise<TranscriptFile> {
  const sherpa = await loadSherpa(options.paths, options.threads);
  const vad = sherpa.createVad();
  const segments: TxSegment[] = [];
  const atoms: number[][] = [];
  const text = new TextDecoder();
  let stderr = '';
  let leftover = new Float32Array(0);
  let lastProgress = 0;

  const drain = (): void => {
    while (!vad.isEmpty()) {
      const speech = vad.front();
      vad.pop();
      if (speech.samples.length === 0) continue;
      const startMs = Math.round((speech.start / RATE) * 1000);
      const endMs = Math.round(((speech.start + speech.samples.length) / RATE) * 1000);
      if (endMs <= startMs) continue;
      atoms.push([startMs, endMs]);
      const heard = sherpa.recognize(speech.samples);
      if (options.signal?.aborted) throw new TranscriptionCancelled('transcription was stopped');
      const segment = toSegment(heard.text, heard.tokens, heard.timestamps, startMs, endMs);
      if (segment) {
        segments.push(segment);
        options.onSegment?.(segment);
      }
      options.onStatus?.(`heard ${segments.length} passages, ${Math.round(endMs / 1000)} s`);
    }
  };

  const parser = new WavParser({
    onFormat(format) {
      if (format.sampleRate !== RATE || format.channels !== 1) {
        throw new CliError(`ffmpeg produced ${format.sampleRate} Hz, ${format.channels} channel audio; expected 16 kHz mono`);
      }
    },
    onSamples: feed,
  });

  function feed(samples: Float32Array): void {
    if (options.signal?.aborted) throw new TranscriptionCancelled('transcription was stopped');
    const joined = new Float32Array(leftover.length + samples.length);
    joined.set(leftover, 0);
    joined.set(samples, leftover.length);
    let pos = 0;
    while (pos + WINDOW <= joined.length) {
      vad.acceptWaveform(joined.subarray(pos, pos + WINDOW));
      pos += WINDOW;
      drain();
    }
    leftover = joined.slice(pos);
    const processed = Math.round((parser.totalSamples / RATE) * 1000);
    if (processed - lastProgress >= PROGRESS_MS) {
      lastProgress = processed;
      options.onProgress?.(processed);
    }
  }

  const child = spawn(
    options.ffmpeg ?? 'ffmpeg',
    ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', audioPath, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'wav', '-acodec', 'pcm_s16le', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const closed = new Promise<{ code: number | null; error: Error | null }>((resolve) => {
    child.on('error', (error) => resolve({ code: null, error }));
    child.on('close', (code) => resolve({ code, error: null }));
  });
  const stop = (): void => {
    if (!child.killed) child.kill('SIGTERM');
  };
  const onAbort = (): void => stop();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    if (!child.stdout) throw new CliError('ffmpeg did not give a stdout pipe');
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += text.decode(chunk, { stream: true });
    });
    for await (const chunk of child.stdout) {
      parser.feed(chunk as Buffer);
    }
    const exit = await closed;
    if (exit.error) {
      if ((exit.error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new CliError('ffmpeg was not found on PATH', 'install ffmpeg, or pass --transcript to use an existing transcript');
      }
      throw new CliError(`could not run ffmpeg: ${exit.error.message}`);
    }
    if (exit.code !== 0) {
      throw new CliError(`ffmpeg could not decode ${audioPath} (exit ${exit.code ?? 'signal'})${stderr.trim() ? `:\n${stderr.trim()}` : ''}`);
    }
    parser.end();
    // A VAD window is always fed whole; pad the tail so its last samples are not lost.
    if (leftover.length > 0) {
      const padded = new Float32Array(WINDOW);
      padded.set(leftover.subarray(0, WINDOW), 0);
      vad.acceptWaveform(padded);
      leftover = new Float32Array(0);
    }
    vad.flush();
    drain();
  } catch (error) {
    stop();
    if (error instanceof CliError || error instanceof TranscriptionCancelled) throw error;
    throw new CliError(`transcription of ${audioPath} failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }

  if (options.signal?.aborted) throw new TranscriptionCancelled('transcription was stopped');
  if (parser.totalSamples === 0) throw new CliError(`${audioPath}: no audio samples were decoded`);
  const sortedAtoms = atoms.sort((a, b) => a[0]! - b[0]!).reduce<number[][]>((out, atom) => {
    const last = out[out.length - 1];
    if (last && atom[0]! <= last[1]!) last[1] = Math.max(last[1]!, atom[1]!);
    else out.push([...atom]);
    return out;
  }, []);
  return {
    version: 1,
    track: String(track),
    model: options.paths.spec?.id ?? 'custom',
    audioSec: Math.round((parser.totalSamples / RATE) * 1000) / 1000,
    wordTimes: segments.some((segment) => (segment.words?.length ?? 0) > 0),
    segments,
    vad: { atomsMs: sortedAtoms },
  };
}
