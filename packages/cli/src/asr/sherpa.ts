// Lazy loading of sherpa-onnx-node. The package carries a native binary for the platform and is
// only imported when transcription actually runs, so --transcript / build work without it.
import { CliError } from '../errors.ts';
import type { ModelPaths } from './models.ts';
import type { OfflineRecognizer } from 'sherpa-onnx-node';

interface SherpaModule {
  OfflineRecognizer: new (config: unknown) => OfflineRecognizer;
  Vad: new (config: unknown, bufferSizeSeconds: number) => VadLike;
  version?: string;
}


export interface Recognition {
  text: string;
  tokens: string[];
  timestamps: number[];
}

export interface SpeechSegmentView {
  start: number;
  samples: Float32Array;
}

export interface VadLike {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  front(): SpeechSegmentView;
  pop(): void;
  flush(): void;
}

export interface Sherpa {
  recognize(samples: Float32Array): Recognition;
  createVad(): VadLike;
  version: string;
}

/** Loads the native module and builds a recognizer and VAD factory for `paths`. */
export async function loadSherpa(paths: ModelPaths, threads: number): Promise<Sherpa> {
  let sherpa: SherpaModule;
  try {
    sherpa = (await import('sherpa-onnx-node')).default as SherpaModule;
  } catch (error) {
    throw new CliError(
      `speech recognition is not available on this platform (${error instanceof Error ? error.message : String(error)})`,
      'use --transcript with a transcript from Whisper or another ASR tool',
    );
  }
  let recognizer: OfflineRecognizer;
  try {
    recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: 16_000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
        tokens: paths.tokens,
        numThreads: threads,
        provider: 'cpu',
        debug: false,
      },
      decodingMethod: 'greedy_search',
    });
  } catch (error) {
    throw new CliError(`the speech model could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    version: sherpa.version ?? 'sherpa-onnx-node',
    recognize(samples: Float32Array): Recognition {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: 16_000 });
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      return {
        text: typeof result.text === 'string' ? result.text : '',
        tokens: Array.isArray(result.tokens) ? result.tokens.map(String) : [],
        timestamps: Array.isArray(result.timestamps) ? result.timestamps.map(Number) : [],
      };
    },
    createVad(): VadLike {
      return new sherpa.Vad(
        {
          sileroVad: {
            model: paths.vad,
            threshold: 0.5,
            minSilenceDuration: 0.25,
            minSpeechDuration: 0.1,
            windowSize: 512,
            maxSpeechDuration: 20,
          },
          sampleRate: 16_000,
          numThreads: 1,
          provider: 'cpu',
          debug: false,
        },
        60,
      );
    },
  };
}
