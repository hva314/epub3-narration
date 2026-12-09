// The parts of sherpa-onnx-node the CLI uses. The package ships JSDoc but no TypeScript
// declarations, and its ESM namespace exposes the CJS module as `default`.
declare module 'sherpa-onnx-node' {
  export interface RecognitionResult {
    text: string;
    tokens: string[];
    timestamps: number[];
  }
  export interface OfflineStream {
    acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
  }
  export class OfflineRecognizer {
    constructor(config: unknown);
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): RecognitionResult;
  }
  export interface SpeechSegment {
    /** Start sample index. */
    start: number;
    samples: Float32Array;
  }
  export class Vad {
    constructor(config: unknown, bufferSizeSeconds: number);
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    front(): SpeechSegment;
    pop(): void;
    flush(): void;
  }
  const sherpa: {
    OfflineRecognizer: typeof OfflineRecognizer;
    Vad: typeof Vad;
    version?: string;
    onnxruntimeVersion?: string;
  };
  export default sherpa;
}
