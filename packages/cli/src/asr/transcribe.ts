// One track from audio to a transcript: ffmpeg decodes to 16 kHz mono PCM on its standard
// output, Silero VAD finds speech, and the sherpa transducer recognises each speech region.
// Only one region and one recognition result are alive at a time, so a long audiobook does not
// grow memory. The result is the transcript JSON (word times and raw VAD regions).
import { spawn } from 'node:child_process';
import { CliError } from '../errors.ts';
import type { TranscriptFile, TxSegment } from '@epub3-narration/core/book';
import type { ModelPaths } from './models.ts';
import { loadSherpa } from './sherpa.ts';
import { SAMPLE_RATE as RATE, Transcriber, WavParser } from '@epub3-narration/core/asr';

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
 * Transcribes one file. `track` is written into the transcript (it is used to name the
 * track). Throws CliError when ffmpeg, the model, or the audio cannot be used.
 */
export async function transcribeAudio(audioPath: string, track: number, options: TranscribeOptions): Promise<TranscriptFile> {
  const sherpa = await loadSherpa(options.paths, options.threads);
  const stopped = (): void => {
    if (options.signal?.aborted) throw new TranscriptionCancelled('transcription was stopped');
  };
  const transcriber = new Transcriber({
    track,
    model: options.paths.spec?.id ?? 'custom',
    vad: sherpa.createVad(),
    recognize: (samples) => sherpa.recognize(samples),
    afterRecognition: stopped,
    ...(options.onSegment ? { onSegment: options.onSegment } : {}),
    onRegion: (passages, endMs) => options.onStatus?.(`heard ${passages} passages, ${Math.round(endMs / 1000)} s`),
  });
  const text = new TextDecoder();
  let stderr = '';
  let lastProgress = 0;

  const parser = new WavParser({
    onFormat(format) {
      if (format.sampleRate !== RATE || format.channels !== 1) {
        throw new CliError(`ffmpeg produced ${format.sampleRate} Hz, ${format.channels} channel audio; expected 16 kHz mono`);
      }
    },
    onSamples: feed,
  });

  function feed(samples: Float32Array): void {
    stopped();
    transcriber.feed(samples);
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
    transcriber.end();
  } catch (error) {
    stop();
    if (error instanceof CliError || error instanceof TranscriptionCancelled) throw error;
    throw new CliError(`transcription of ${audioPath} failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }

  if (options.signal?.aborted) throw new TranscriptionCancelled('transcription was stopped');
  if (parser.totalSamples === 0) throw new CliError(`${audioPath}: no audio samples were decoded`);
  return transcriber.transcript();
}
