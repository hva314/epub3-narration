// The page's handle on the recognition worker. The worker's code is bundled into this module as
// a string and started from a blob: URL, so the page's Content-Security-Policy governs it and no
// worker is ever loaded from a URL of its own.
import type { TranscriptFile, TxSegment } from '@epub3-narration/core/book';
import type { FromWorker, ToWorker } from './protocol.ts';
import workerSource from './worker.ts?blob-worker';

export interface EngineEvents {
  onStatus?: (message: string) => void;
  onProgress?: (track: number, processedMs: number) => void;
  onSegment?: (track: number, segment: TxSegment) => void;
}

interface Pending {
  settles: 'ready' | 'done';
  resolve: (message: FromWorker) => void;
  reject: (error: Error) => void;
}

export class Engine {
  readonly #worker: Worker;
  readonly #events: EngineEvents;
  #url: string | null;
  #pending: Pending | null = null;

  constructor(events: EngineEvents = {}) {
    this.#events = events;
    this.#url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
    this.#worker = new Worker(this.#url);
    this.#worker.onmessage = (event: MessageEvent<FromWorker>) => this.#receive(event.data);
    this.#worker.onerror = (event) => {
      event.preventDefault();
      this.#fail(new Error(event.message || 'the speech engine failed'));
    };
  }

  /** Loads the engine and the model's files from `base`, the site's root URL. */
  async load(base: string, model: string): Promise<void> {
    await this.#request({ type: 'init', base, model }, 'ready');
  }

  /** Transcribes one audio file; the file is read inside the worker. */
  async transcribe(track: number, file: File): Promise<TranscriptFile> {
    const message = await this.#request({ type: 'transcribe', track, file }, 'done');
    if (message.type !== 'done') throw new Error(`unexpected ${message.type} from the speech engine`);
    return message.transcript;
  }

  /** Stops the worker at once; a request in progress fails. */
  terminate(): void {
    this.#worker.terminate();
    this.#revoke();
    this.#fail(new Error('stopped'));
  }

  #receive(message: FromWorker): void {
    // Any message means the worker is running its script, so its URL is no longer needed.
    this.#revoke();
    if (message.type === 'status') this.#events.onStatus?.(message.message);
    else if (message.type === 'progress') this.#events.onProgress?.(message.track, message.processedMs);
    else if (message.type === 'segment') this.#events.onSegment?.(message.track, message.segment);
    else if (message.type === 'error') this.#fail(new Error(message.message));
    else if (this.#pending?.settles === message.type) {
      const pending = this.#pending;
      this.#pending = null;
      pending.resolve(message);
    }
  }

  #fail(error: Error): void {
    const pending = this.#pending;
    this.#pending = null;
    pending?.reject(error);
  }

  #revoke(): void {
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#url = null;
  }

  #request(message: ToWorker, settles: Pending['settles']): Promise<FromWorker> {
    if (this.#pending) return Promise.reject(new Error('the engine is busy'));
    return new Promise((resolve, reject) => {
      this.#pending = { settles, resolve, reject };
      this.#worker.postMessage(message);
    });
  }
}
