// B2b: a bare page that makes a read-along book, for the browser tests. The real interface
// replaces it, keeping the contract the browser tests rely on:
//   inputs  #book, #audio (multiple, in order), #transcripts (multiple, optional), #modified
//           (ISO 8601, optional; may be hidden), buttons #start and #stop, link #save;
//   <body>  data-engine="ready" once the model is loaded, then data-done="true" with
//           data-cue, data-transcripts and data-size, or data-error with the message.
import { parseTranscript, type TranscriptFile, type TxSegment } from '@epub3-narration/core/book';
import { BookError, isoSeconds, makeBook, outputName, type Listener } from './book.ts';
import { randomId, systemNow } from './clock.ts';
import { Engine } from './engine/client.ts';
import { clearStaged, stage, type Staged } from './save.ts';

const MODEL = 'en-zipformer-small';
const GENERATOR = 'epub3-narration (web)';

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const bookInput = $<HTMLInputElement>('#book');
const audioInput = $<HTMLInputElement>('#audio');
const transcriptInput = $<HTMLInputElement>('#transcripts');
const modifiedInput = $<HTMLInputElement>('#modified');
const start = $<HTMLButtonElement>('#start');
const stop = $<HTMLButtonElement>('#stop');
const status = $<HTMLElement>('#status');
const save = $<HTMLAnchorElement>('#save');
const log = $<HTMLElement>('#log');

const base = new URL(import.meta.env.BASE_URL, location.href).href;
const data = document.body.dataset;

let controller: AbortController | null = null;
let engine: Engine | null = null;
let previous: { url: string; staged: Staged } | null = null;

void clearStaged().catch(() => undefined);

const line = (text: string): void => void log.append(`${text}\n`);

/** The engine, started on first use; each transcription's segments go to its caller. */
function listener(): Listener {
  let onSegment: ((segment: TxSegment) => void) | null = null;
  engine = new Engine({
    onStatus: (message) => (status.textContent = message),
    onProgress: (track, ms) => (status.textContent = `listening to track ${track + 1}: ${Math.round(ms / 1000)} s`),
    onSegment: (_track, segment) => onSegment?.(segment),
  });
  const running = engine;
  return {
    async transcribe(track, file, segment) {
      onSegment = segment;
      try {
        return await running.transcribe(track, file);
      } finally {
        onSegment = null;
      }
    },
  };
}

async function readTranscripts(files: readonly File[]): Promise<TranscriptFile[]> {
  return Promise.all(files.map(async (file) => parseTranscript(await file.text(), file.name).transcript));
}

start.addEventListener('click', async () => {
  const book = bookInput.files?.[0];
  const audio = Array.from(audioInput.files ?? []);
  if (!book || audio.length === 0) {
    status.textContent = 'Choose the book and its audio first.';
    return;
  }
  start.disabled = true;
  stop.disabled = false;
  log.textContent = '';
  save.hidden = true;
  for (const key of ['done', 'error', 'cue', 'transcripts', 'size', 'engine']) document.body.removeAttribute(`data-${key}`);
  if (previous) {
    URL.revokeObjectURL(previous.url);
    await previous.staged.discard();
    previous = null;
  }
  controller = new AbortController();
  let staged: Staged | null = null;
  try {
    const transcripts = await readTranscripts(Array.from(transcriptInput.files ?? []));
    const modified = isoSeconds(modifiedInput.value ? new Date(modifiedInput.value) : systemNow());
    // Room for the audio, the book and the zip's own bytes.
    staged = await stage(audio.reduce((sum, file) => sum + file.size, book.size) + 1024 * 1024, randomId());
    const opened = staged;
    const made = await makeBook({
      book,
      audio,
      transcripts,
      modified,
      generator: GENERATOR,
      modelLanguage: 'en',
      listener: async () => {
        const listening = listener();
        await engine!.load(base, MODEL);
        // From here on the page needs nothing more from the network (the privacy test checks it).
        data['engine'] = 'ready';
        return listening;
      },
      sink: (chunk) => opened.write(chunk),
      log: line,
      warn: (text) => line(`warning: ${text}`),
      signal: controller.signal,
    });
    const file = await staged.finish();
    const url = URL.createObjectURL(file);
    previous = { url, staged };
    staged = null;
    save.href = url;
    save.download = outputName(book.name);
    save.hidden = false;
    status.textContent = `done: ${made.stats.cued} of ${made.stats.sentences} sentences read along, ${(made.size / 1024 / 1024).toFixed(1)} MB`;
    data['cue'] = JSON.stringify(made.cue);
    data['transcripts'] = JSON.stringify(made.transcripts);
    data['size'] = String(made.size);
    data['done'] = 'true';
  } catch (error) {
    const message = error instanceof BookError || error instanceof Error ? error.message : String(error);
    status.textContent = `failed: ${message}`;
    data['error'] = message;
    await staged?.discard();
  } finally {
    engine?.terminate();
    engine = null;
    controller = null;
    start.disabled = false;
    stop.disabled = true;
  }
});

stop.addEventListener('click', () => {
  controller?.abort();
  engine?.terminate();
});
