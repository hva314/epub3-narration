// One track's speech recognition, whatever runs the models: 16 kHz mono samples go in, Silero VAD
// finds speech, the recognizer hears each region, and the result is the transcript JSON (word
// times and the raw VAD regions). The CLI drives it with sherpa-onnx's native module; the browser
// with its WebAssembly build. Only one region is alive at a time, so memory does not grow with
// the length of the book.
import type { TranscriptFile, TxSegment } from '../book/transcripts.ts';
import { segment as toSegment } from './words.ts';

/** The sample rate the VAD and the recognizer take. */
export const SAMPLE_RATE = 16_000;
/** Samples per VAD window; Silero is always fed whole windows. */
export const VAD_WINDOW = 512;

/** Silero VAD settings both engines use: changing one changes every transcript. */
export const SILERO_SETTINGS = { threshold: 0.5, minSilenceDuration: 0.25, minSpeechDuration: 0.1, windowSize: VAD_WINDOW, maxSpeechDuration: 20 } as const;
/** Seconds of audio the VAD holds while a region is open. */
export const VAD_BUFFER_SECONDS = 60;
/** The recognizer's input features. */
export const FEATURES = { sampleRate: SAMPLE_RATE, featureDim: 80 } as const;

export interface Recognition {
  text: string;
  tokens: string[];
  timestamps: number[];
}

export interface SpeechRegion {
  /** First sample, counted from the start of the track. */
  start: number;
  samples: Float32Array;
}

/** The part of sherpa-onnx's voice activity detector the transcriber uses. */
export interface SpeechDetector {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  front(): SpeechRegion;
  pop(): void;
  flush(): void;
}

export interface TranscriberOptions {
  /** Written into the transcript; names the track. */
  track: number;
  /** The model id written into the transcript. */
  model: string;
  vad: SpeechDetector;
  recognize(samples: Float32Array): Recognition;
  /** Runs after each recognition, the slow step; throw from it to stop. */
  afterRecognition?: () => void;
  /** Each passage as soon as it is heard (the live match check reads them). */
  onSegment?: (segment: TxSegment) => void;
  /** After each speech region: passages heard so far, and where the region ends. */
  onRegion?: (passages: number, endMs: number) => void;
}

export class Transcriber {
  readonly #options: TranscriberOptions;
  readonly #segments: TxSegment[] = [];
  readonly #atoms: number[][] = [];
  #leftover = new Float32Array(0);
  #samples = 0;

  constructor(options: TranscriberOptions) {
    this.#options = options;
  }

  /** Samples fed so far. */
  get samples(): number {
    return this.#samples;
  }

  /** Takes the next samples of the track (16 kHz mono) and hears every region they complete. */
  feed(samples: Float32Array): void {
    this.#samples += samples.length;
    const joined = new Float32Array(this.#leftover.length + samples.length);
    joined.set(this.#leftover, 0);
    joined.set(samples, this.#leftover.length);
    let pos = 0;
    while (pos + VAD_WINDOW <= joined.length) {
      this.#options.vad.acceptWaveform(joined.subarray(pos, pos + VAD_WINDOW));
      pos += VAD_WINDOW;
      this.#drain();
    }
    this.#leftover = joined.slice(pos);
  }

  /** The track has ended: hears what is left. */
  end(): void {
    // A VAD window is always fed whole; pad the tail so its last samples are not lost.
    if (this.#leftover.length > 0) {
      const padded = new Float32Array(VAD_WINDOW);
      padded.set(this.#leftover.subarray(0, VAD_WINDOW), 0);
      this.#options.vad.acceptWaveform(padded);
      this.#leftover = new Float32Array(0);
    }
    this.#options.vad.flush();
    this.#drain();
  }

  /** The transcript, after end(). Overlapping VAD regions are merged and sorted. */
  transcript(): TranscriptFile {
    const atomsMs = [...this.#atoms]
      .sort((a, b) => a[0]! - b[0]!)
      .reduce<number[][]>((out, atom) => {
        const last = out[out.length - 1];
        if (last && atom[0]! <= last[1]!) last[1] = Math.max(last[1]!, atom[1]!);
        else out.push([...atom]);
        return out;
      }, []);
    return {
      version: 1,
      track: String(this.#options.track),
      model: this.#options.model,
      audioSec: Math.round((this.#samples / SAMPLE_RATE) * 1000) / 1000,
      wordTimes: this.#segments.some((segment) => (segment.words?.length ?? 0) > 0),
      segments: this.#segments,
      vad: { atomsMs },
    };
  }

  #drain(): void {
    const { vad } = this.#options;
    while (!vad.isEmpty()) {
      const speech = vad.front();
      vad.pop();
      if (speech.samples.length === 0) continue;
      const startMs = Math.round((speech.start / SAMPLE_RATE) * 1000);
      const endMs = Math.round(((speech.start + speech.samples.length) / SAMPLE_RATE) * 1000);
      if (endMs <= startMs) continue;
      this.#atoms.push([startMs, endMs]);
      const heard = this.#options.recognize(speech.samples);
      this.#options.afterRecognition?.();
      const segment = toSegment(heard.text, heard.tokens, heard.timestamps, startMs, endMs);
      if (segment) {
        this.#segments.push(segment);
        this.#options.onSegment?.(segment);
      }
      this.#options.onRegion?.(this.#segments.length, endMs);
    }
  }
}
