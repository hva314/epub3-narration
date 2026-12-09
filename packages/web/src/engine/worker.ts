// The recognition worker. The page starts it from a blob: URL, so the page's Content-Security-
// Policy applies to it as well (a <meta> policy does not reach workers loaded from a URL). It
// loads sherpa-onnx's WebAssembly build and the model files from this site, checks each file's
// size and SHA-256 against the pins in core, then turns audio files into transcripts: the file is
// read in pieces, decoded with WebCodecs, brought to 16 kHz mono and fed to the core Transcriber.
// MP3 files are split into frames as they stream in; MP4 files (.m4a, .m4b, .mp4: AAC, or MP3
// inside) are read from their sample tables.
// Nothing here opens a connection anywhere but the site the page came from.
import { FEATURES, MODELS, SAMPLE_RATE, SILERO_SETTINGS, Transcriber, VAD, VAD_BUFFER_SECONDS, type ModelFile, type ModelSpec, type Recognition } from '@epub3-narration/core/asr';
import { GaplessTrim, Mp3Demuxer } from './mp3.ts';
import { isMp4, openMp4 } from './mp4.ts';
import type { FromWorker, ToWorker } from './protocol.ts';
import { downmix, Resampler } from './resample.ts';

declare const self: RecognitionWorkerScope;

const post = (message: FromWorker): void => self.postMessage(message);

/** The engine scripts, in load order: the wrappers first, then Emscripten's glue. */
const ENGINE_SCRIPTS = ['sherpa-onnx-asr.js', 'sherpa-onnx-vad.js', 'sherpa-onnx-wasm-main-vad-asr.js'];
/** How many decoded chunks may wait before reading more of the file. */
const DECODE_QUEUE = 32;

interface Engine {
  spec: ModelSpec;
  recognizer: SherpaOfflineRecognizer;
}

let engine: Engine | null = null;
let busy = false;

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Fetches a pinned file from this site and refuses it unless its size and SHA-256 match. */
async function fetchPinned(base: string, file: ModelFile): Promise<Uint8Array> {
  const url = new URL(`models/${file.dir}/${file.name}`, base);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not load the model file ${file.name} (HTTP ${response.status})`);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== file.bytes) throw new Error(`the model file ${file.name} is ${buffer.byteLength} bytes, not ${file.bytes}`);
  const digest = hex(await crypto.subtle.digest('SHA-256', buffer));
  if (digest !== file.sha256) throw new Error(`the model file ${file.name} does not match its pinned SHA-256`);
  return new Uint8Array(buffer);
}

async function load(base: string, modelId: string): Promise<Engine> {
  const spec = MODELS[modelId];
  if (!spec) throw new Error(`unknown model ${modelId}`);
  const ready = new Promise<void>((resolve, reject) => {
    // Emscripten's glue picks up this global when its script runs.
    const config: EmscriptenConfig = {
      locateFile: (path) => new URL(`engine/${path}`, base).href,
      print: () => undefined,
      printErr: () => undefined,
      onRuntimeInitialized: resolve,
      onAbort: (reason) => reject(new Error(`the speech engine stopped: ${String(reason)}`)),
    };
    self.Module = config as EmscriptenModule;
  });
  post({ type: 'status', message: 'loading the speech engine' });
  importScripts(...ENGINE_SCRIPTS.map((name) => new URL(`engine/${name}`, base).href));
  await ready;
  const module = self.Module;
  for (const file of [VAD, ...spec.files]) {
    post({ type: 'status', message: `loading ${file.name} (${(file.bytes / 1024 / 1024).toFixed(1)} MB)` });
    module.FS.writeFile(`/${file.name}`, await fetchPinned(base, file));
  }
  const named = (prefix: string): string => `/${spec.files.find((file) => file.name.startsWith(prefix))!.name}`;
  const recognizer = new OfflineRecognizer(
    {
      featConfig: { ...FEATURES },
      modelConfig: {
        transducer: { encoder: named('encoder'), decoder: named('decoder'), joiner: named('joiner') },
        tokens: named('tokens'),
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    },
    module,
  );
  return { spec, recognizer };
}

function createSileroVad(): SherpaVad {
  return createVad(self.Module, {
    sileroVad: { model: `/${VAD.name}`, ...SILERO_SETTINGS },
    // The wrapper reads these fields even when Silero is the detector in use.
    tenVad: { model: '', threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 20, windowSize: 256 },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
    bufferSizeInSeconds: VAD_BUFFER_SECONDS,
  });
}

function recognize(recognizer: SherpaOfflineRecognizer, samples: Float32Array): Recognition {
  const stream = recognizer.createStream();
  try {
    stream.acceptWaveform(SAMPLE_RATE, samples);
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    return {
      text: typeof result.text === 'string' ? result.text : '',
      tokens: Array.isArray(result.tokens) ? result.tokens.map(String) : [],
      timestamps: Array.isArray(result.timestamps) ? result.timestamps.map(Number) : [],
    };
  } finally {
    stream.free();
  }
}

async function transcribe(current: Engine, track: number, file: File): Promise<void> {
  const vad = createSileroVad();
  let failure: unknown = null;
  let lastProgress = performance.now();
  try {
    const transcriber = new Transcriber({
      track,
      model: current.spec.id,
      vad: { acceptWaveform: (s) => vad.acceptWaveform(s), isEmpty: () => vad.isEmpty(), front: () => vad.front(), pop: () => vad.pop(), flush: () => vad.flush() },
      recognize: (samples) => recognize(current.recognizer, samples),
      onSegment: (segment) => post({ type: 'segment', track, segment }),
    });
    const resampler = new Resampler();
    const demuxer = new Mp3Demuxer();
    // An MP4 file's moov box says how to decode and trim it before anything is decoded.
    const mp4 = isMp4(new Uint8Array(await file.slice(0, 12).arrayBuffer()), file.name) ? await openMp4(file, file.name) : null;
    if (mp4 && !(await AudioDecoder.isConfigSupported(mp4.config)).supported) {
      throw new Error(`${file.name} has ${mp4.format} audio (${mp4.config.codec}), which this browser cannot decode; use Chrome, Edge or Firefox, or convert it to MP3`);
    }
    let trim: GaplessTrim | null = null;
    const decoder = new AudioDecoder({
      output: (data) => {
        try {
          if (failure) return;
          // An MP3 demuxer has read the first frame before anything was decoded.
          trim ??= new GaplessTrim(mp4 ? mp4.gapless : demuxer.gapless!);
          const [from, to] = trim.take(data.numberOfFrames);
          if (from === to) return;
          const planes: Float32Array[] = [];
          for (let channel = 0; channel < data.numberOfChannels; channel++) {
            const plane = new Float32Array(data.numberOfFrames);
            data.copyTo(plane, { planeIndex: channel, format: 'f32-planar' });
            planes.push(plane.subarray(from, to));
          }
          transcriber.feed(resampler.push(downmix(planes), data.sampleRate));
        } catch (error) {
          failure = error;
        } finally {
          data.close();
        }
      },
      error: (error) => {
        failure ??= error;
      },
    });
    let configured: { sampleRate: number; channels: number } | null = null;
    // Checked per packet, not per read: one read can hold minutes of audio (Chromium streams a
    // file in large pieces, and an MP4 batch is up to 4096 packets).
    const progress = (): void => {
      if (performance.now() - lastProgress <= 500) return;
      lastProgress = performance.now();
      post({ type: 'progress', track, processedMs: Math.round((transcriber.samples / SAMPLE_RATE) * 1000) });
    };
    if (mp4) {
      decoder.configure(mp4.config);
      configured = { sampleRate: mp4.config.sampleRate, channels: mp4.config.numberOfChannels };
      for await (const packets of mp4.packets()) {
        for (const packet of packets) {
          if (failure) break;
          decoder.decode(new EncodedAudioChunk({ type: 'key', ...packet }));
          if (decoder.decodeQueueSize > DECODE_QUEUE) await new Promise((resolve) => decoder.addEventListener('dequeue', resolve, { once: true }));
          progress();
        }
        if (failure) break;
      }
    } else {
      let timestamp = 0;
      const reader = file.stream().getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const frame of demuxer.push(value)) {
          if (failure) break;
          if (!configured) {
            configured = { sampleRate: frame.sampleRate, channels: frame.channels };
            decoder.configure({ codec: 'mp3', sampleRate: frame.sampleRate, numberOfChannels: frame.channels });
          }
          decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data: frame.data }));
          timestamp += Math.round((frame.samples * 1e6) / frame.sampleRate);
          if (decoder.decodeQueueSize > DECODE_QUEUE) await new Promise((resolve) => decoder.addEventListener('dequeue', resolve, { once: true }));
          progress();
        }
        if (failure) break;
      }
    }
    if (!failure && configured) await decoder.flush();
    if (decoder.state !== 'closed') decoder.close();
    if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
    if (!configured) throw new Error(`${file.name} has no MP3 audio in it`);
    transcriber.feed(resampler.end());
    transcriber.end();
    if (transcriber.samples === 0) throw new Error(`${file.name} decoded to no audio`);
    post({ type: 'done', track, transcript: transcriber.transcript() });
  } finally {
    vad.free();
  }
}

self.onmessage = async (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (busy) {
    post({ type: 'error', message: 'the engine is busy' });
    return;
  }
  busy = true;
  try {
    if (message.type === 'init') {
      engine ??= await load(message.base, message.model);
      post({ type: 'ready' });
    } else {
      if (!engine) throw new Error('the engine is not loaded');
      await transcribe(engine, message.track, message.file);
    }
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  } finally {
    busy = false;
  }
};
