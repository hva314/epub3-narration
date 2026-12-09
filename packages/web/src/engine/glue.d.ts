// What the worker uses of sherpa-onnx's WebAssembly build (vad-asr target): the Emscripten
// module and the two JavaScript wrappers loaded with importScripts, which declare these as
// globals. The worker is typechecked with the DOM library, like the rest of the page, so the
// few worker globals it uses are declared here too.

/** What the page sets on the global Module before the glue runs. */
interface EmscriptenConfig {
  locateFile?: (path: string) => string;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
  onRuntimeInitialized?: () => void;
  onAbort?: (reason: unknown) => void;
}

/** The same object once the glue has filled it in. */
interface EmscriptenModule extends EmscriptenConfig {
  FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void };
  HEAPU8: Uint8Array;
}

interface SherpaOfflineStream {
  acceptWaveform(sampleRate: number, samples: Float32Array): void;
  free(): void;
}

interface SherpaOfflineRecognizer {
  createStream(): SherpaOfflineStream;
  decode(stream: SherpaOfflineStream): void;
  getResult(stream: SherpaOfflineStream): { text?: unknown; tokens?: unknown; timestamps?: unknown };
  free(): void;
}

interface SherpaVad {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  front(): { start: number; samples: Float32Array };
  pop(): void;
  flush(): void;
  free(): void;
}

declare const OfflineRecognizer: new (config: unknown, module: EmscriptenModule) => SherpaOfflineRecognizer;
declare function createVad(module: EmscriptenModule, config: unknown): SherpaVad;

/** The worker's global scope, as far as worker.ts uses it. */
interface RecognitionWorkerScope {
  Module: EmscriptenModule;
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

declare function importScripts(...urls: string[]): void;
