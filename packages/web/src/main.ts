// The page: choose the book, add its audiobook, make the read-along book, save it. Everything
// happens in this tab; the only requests are for the site's own files.
// The browser tests rely on this contract; keep it:
//   inputs  #book, #audio (multiple, in order), #transcripts (multiple, optional), #modified
//           (ISO 8601, optional; may be hidden), buttons #start and #stop, link #save;
//   <body>  data-engine="ready" once the model is loaded; data-progress, the milliseconds of
//           audio heard so far in this run (cleared when a run starts); then data-done="true"
//           with data-cue, data-transcripts and data-size, or data-error with the message, set
//           only once the run's staged book has been removed.
// Files chosen on #audio become the track list, sorted by name (Chapter 2 before Chapter 10);
// "Add files…" and files dropped on the page join it. The list as shown, reordered or not, is
// the order the book uses.
import { parseTranscript, type TranscriptFile, type TxSegment } from '@epub3-narration/core/book';
import { BookError, isoSeconds, makeBook, outputName, type Listener } from './book.ts';
import { randomId, systemNow } from './clock.ts';
import { Engine } from './engine/client.ts';
import { clearStaged, stage, type Staged } from './save.ts';
import { describeBook } from './ui/book-info.ts';
import { clock, count, matchLine, megabytes, warning } from './ui/format.ts';
import { RunView } from './ui/run-view.ts';
import { missingFeatures, touchOnly } from './ui/support.ts';
import { TrackList, isAudio } from './ui/tracks.ts';

const MODEL = 'en-zipformer-small';
const GENERATOR = 'epub3-narration (web)';

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const bookInput = $<HTMLInputElement>('#book');
const audioInput = $<HTMLInputElement>('#audio');
const moreInput = $<HTMLInputElement>('#audio-more');
const transcriptInput = $<HTMLInputElement>('#transcripts');
const modifiedInput = $<HTMLInputElement>('#modified');
const start = $<HTMLButtonElement>('#start');
const stop = $<HTMLButtonElement>('#stop');
const save = $<HTMLAnchorElement>('#save');
const sortButton = $<HTMLButtonElement>('#sort');
const announcer = $<HTMLElement>('#announce');

const base = new URL(import.meta.env.BASE_URL, location.href).href;
const data = document.body.dataset;

let controller: AbortController | null = null;
let engine: Engine | null = null;
let previous: { url: string; staged: Staged } | null = null;
let book: File | null = null;
let bookRead = 0;
let running = false;
/** The tracks the engine listens to in the current run (the others have transcripts). */
let toHear: number[] = [];

const view = new RunView();
const tracks = new TrackList($<HTMLOListElement>('#tracks'), { onChange: refresh, announce, emptyFocus: audioInput });

/** Says a change that is not otherwise announced (the list, the book chosen). */
function announce(text: string): void {
  announcer.textContent = text;
}

const missing = missingFeatures();
if (missing.length > 0) {
  const box = $<HTMLElement>('#unsupported');
  const list = box.querySelector('ul')!;
  for (const feature of missing) list.append(Object.assign(document.createElement('li'), { textContent: feature }));
  box.hidden = false;
  for (const input of [bookInput, audioInput, moreInput, transcriptInput, modifiedInput]) input.disabled = true;
} else {
  void clearStaged().catch(() => undefined);
}
if (touchOnly()) $<HTMLElement>('#touch-note').hidden = false;

function step(id: string, complete: boolean): void {
  $<HTMLElement>(`#step-${id}`).classList.toggle('complete', complete);
}

/** Brings the controls in line with what has been chosen. */
function refresh(): void {
  const ready = missing.length === 0 && book !== null && tracks.length > 0 && !running;
  start.disabled = !ready;
  $<HTMLElement>('#start-hint').hidden = ready || running || missing.length > 0;
  const listed = tracks.length > 0;
  $<HTMLElement>('#tracks-head').hidden = !listed;
  $<HTMLElement>('#dropzone').classList.toggle('compact', listed);
  $<HTMLElement>('#audio-button').textContent = listed ? 'Choose other files…' : 'Choose audio files…';
  moreInput.hidden = !listed;
  $<HTMLElement>('#audio-more-button').hidden = !listed;
  $<HTMLElement>('#audio-hint').textContent = listed
    ? 'Choosing files replaces the list; adding or dropping files puts them after it.'
    : 'or drop them here. MP3, M4A, M4B or MP4; they are put in order by name.';
  const durations = tracks.durations();
  const total = durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0);
  const known = durations.every((ms) => ms !== null) && total > 0;
  $<HTMLElement>('#tracks-summary').textContent = `${tracks.length} ${tracks.length === 1 ? 'file' : 'files'}${known ? `, ${clock(total)} in all` : ''}`;
  sortButton.hidden = tracks.sorted();
  sortButton.disabled = running;
  step('audio', tracks.length > 0);
}

function lockInputs(locked: boolean): void {
  for (const input of [bookInput, audioInput, moreInput, transcriptInput, modifiedInput]) input.disabled = locked || missing.length > 0;
  tracks.lock(locked);
  document.body.classList.toggle('running', locked);
}

async function chooseBook(file: File): Promise<void> {
  book = file;
  const read = ++bookRead;
  const title = $<HTMLElement>('#book-title');
  const author = $<HTMLElement>('#book-author');
  const language = $<HTMLElement>('#book-language');
  const problem = $<HTMLElement>('#book-problem');
  $<HTMLElement>('#book-card').hidden = false;
  title.textContent = file.name;
  author.textContent = '';
  language.textContent = 'Reading the book…';
  $<HTMLElement>('#book-file').textContent = `${file.name}, ${megabytes(file.size)}`;
  problem.hidden = true;
  $<HTMLElement>('#book-button').textContent = 'Choose another EPUB…';
  step('book', true);
  refresh();
  try {
    const info = await describeBook(file);
    if (read !== bookRead) return;
    title.textContent = info.title;
    author.textContent = info.authors.length > 0 ? `by ${new Intl.ListFormat('en').format(info.authors)}` : '';
    language.textContent = info.languageName ? `In ${info.languageName}` : info.language ? `Language: ${info.language}` : 'The book does not give its language';
    if (info.problem) {
      const link = Object.assign(document.createElement('a'), { href: info.problem.link.href, textContent: info.problem.link.label });
      problem.replaceChildren(`${info.problem.text} See `, link, '.');
      problem.hidden = false;
    }
    announce(`Book: ${info.title}${author.textContent ? `, ${author.textContent}` : ''}.${info.problem ? ` ${info.problem.text}` : ''}`);
  } catch (error) {
    if (read !== bookRead) return;
    language.textContent = '';
    problem.textContent = `This file could not be read as an EPUB: ${error instanceof Error ? error.message : String(error)}`;
    problem.hidden = false;
    step('book', false);
    announce(problem.textContent);
  }
}

function addAudio(files: readonly File[], mode: 'add' | 'replace'): void {
  const { skipped, duplicates } = tracks.add(files, mode);
  const problem = $<HTMLElement>('#audio-problem');
  const lines: string[] = [];
  if (skipped.length > 0) lines.push(`Left out, as they are not MP3, M4A, M4B or MP4 files: ${skipped.join(', ')}.`);
  if (duplicates.length > 0) lines.push(`Already in the list: ${duplicates.join(', ')}.`);
  problem.textContent = lines.join(' ');
  problem.hidden = lines.length === 0;
}

bookInput.addEventListener('change', () => {
  const file = bookInput.files?.[0];
  if (file) void chooseBook(file);
});

// The list holds the files once chosen; clearing an input lets the same files be chosen again.
audioInput.addEventListener('change', () => {
  addAudio(Array.from(audioInput.files ?? []), 'replace');
  audioInput.value = '';
});

moreInput.addEventListener('change', () => {
  addAudio(Array.from(moreInput.files ?? []), 'add');
  moreInput.value = '';
});

transcriptInput.addEventListener('change', () => {
  const names = Array.from(transcriptInput.files ?? [], (file) => file.name);
  tracks.setTranscripts(names);
  $<HTMLElement>('#transcripts-note').textContent =
    names.length === 0 ? '' : names.length === 1 ? 'The transcript goes with the first file in the list.' : `The ${names.length} transcripts go with the first ${names.length} files in the list, in order.`;
});

sortButton.addEventListener('click', () => tracks.sortByName());

// Files dropped anywhere on the page: an EPUB is the book, audio files join the list.
let dragDepth = 0;
const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;
document.addEventListener('dragenter', (event) => {
  if (!carriesFiles(event)) return;
  dragDepth += 1;
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', (event) => {
  if (!carriesFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) document.body.classList.remove('dropping');
});
document.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = running || missing.length > 0 ? 'none' : 'copy';
});
document.addEventListener('drop', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dropping');
  if (running || missing.length > 0) return;
  const files = Array.from(event.dataTransfer?.files ?? []);
  const epub = files.find((file) => file.name.toLowerCase().endsWith('.epub'));
  if (epub) void chooseBook(epub);
  const rest = files.filter((file) => !file.name.toLowerCase().endsWith('.epub'));
  // Without a book in the drop, every other file is reported; with one, only the audio is taken.
  if (rest.length > 0) addAudio(epub ? rest.filter(isAudio) : rest, 'add');
});

/** Heard so far of the audio the engine listens to, and its length when every file's is known. */
function overall(): void {
  const durations = tracks.durations();
  let heard = 0;
  let total: number | null = 0;
  for (const i of toHear) {
    heard += tracks.heardOf(i);
    const ms = durations[i] ?? null;
    total = ms === null || total === null ? null : total + ms;
  }
  data['progress'] = String(Math.round(heard));
  view.progress(heard, total);
}

/** The engine, started on first use; each transcription's segments go to its caller. */
function listener(files: number): Listener {
  let onSegment: ((segment: TxSegment) => void) | null = null;
  engine = new Engine({
    onStatus: (message) => view.engine(message),
    onProgress: (track, ms) => {
      tracks.progress(track, ms);
      overall();
    },
    onSegment: (_track, segment) => {
      view.heard(segment.text);
      onSegment?.(segment);
    },
  });
  const started = engine;
  return {
    async transcribe(track, file, segment) {
      onSegment = segment;
      tracks.listening(track);
      view.listening(track, files, file.name);
      try {
        const transcript = await started.transcribe(track, file);
        tracks.heard(track, transcript.audioSec);
        overall();
        if (track === toHear[toHear.length - 1]) view.aligning();
        return transcript;
      } finally {
        onSegment = null;
      }
    },
  };
}

async function readTranscripts(files: readonly File[]): Promise<TranscriptFile[]> {
  return Promise.all(files.map(async (file) => parseTranscript(await file.text(), file.name).transcript));
}

/** dcterms:modified: the date given, or now. */
function modifiedDate(value: string): string {
  const given = value.trim();
  if (!given) return isoSeconds(systemNow());
  const date = new Date(given);
  if (Number.isNaN(date.getTime())) throw new BookError(`“${given}” is not a date the page can read; write it in ISO 8601, for example 2026-01-01T00:00:00Z`);
  return isoSeconds(date);
}

start.addEventListener('click', async () => {
  const chosen = book;
  const audio = tracks.files();
  if (!chosen || audio.length === 0) {
    view.status('Choose the book and its audio first.');
    return;
  }
  running = true;
  lockInputs(true);
  refresh();
  stop.disabled = false;
  save.hidden = true;
  $<HTMLElement>('#saved').hidden = true;
  $<HTMLElement>('#save-empty').hidden = false;
  step('make', false);
  step('save', false);
  for (const key of ['done', 'error', 'cue', 'transcripts', 'size', 'engine', 'progress']) document.body.removeAttribute(`data-${key}`);
  if (previous) {
    URL.revokeObjectURL(previous.url);
    await previous.staged.discard();
    previous = null;
  }
  controller = new AbortController();
  view.begin();
  let staged: Staged | null = null;
  try {
    const transcripts = await readTranscripts(Array.from(transcriptInput.files ?? []));
    const modified = modifiedDate(modifiedInput.value);
    toHear = audio.flatMap((_, i) => (transcripts[i] ? [] : [i]));
    tracks.begin(audio.map((_, i) => Boolean(transcripts[i])));
    // Room for the audio, the book and the zip's own bytes.
    staged = await stage(audio.reduce((sum, file) => sum + file.size, chosen.size) + 1024 * 1024, randomId());
    const opened = staged;
    let written = 0;
    const made = await makeBook({
      book: chosen,
      audio,
      transcripts,
      modified,
      generator: GENERATOR,
      modelLanguage: 'en',
      listener: async () => {
        const listening = listener(audio.length);
        await engine!.load(base, MODEL);
        // From here on the page needs nothing more from the network (the privacy test checks it).
        data['engine'] = 'ready';
        view.engineReady();
        return listening;
      },
      sink: (chunk) => {
        written += chunk.length;
        view.writing(written);
        return opened.write(chunk);
      },
      log: (line) => {
        view.log(line);
        const match = matchLine(line);
        if (match) view.match(match);
      },
      warn: (line) => {
        view.log(line);
        view.warn(warning(line));
      },
      signal: controller.signal,
    });
    const file = await staged.finish();
    const url = URL.createObjectURL(file);
    previous = { url, staged };
    staged = null;
    save.href = url;
    save.download = outputName(chosen.name);
    save.hidden = false;
    $<HTMLElement>('#saved').hidden = false;
    $<HTMLElement>('#save-empty').hidden = true;
    $<HTMLElement>('#save-name').textContent = `${outputName(chosen.name)}, ${megabytes(made.size)}`;
    $<HTMLElement>('#save-stats').textContent = `${count(made.stats.cued)} of its ${count(made.stats.sentences)} sentences are timed to the narration.`;
    step('make', true);
    view.done('Done. Your browser is saving the book to your downloads.');
    // Saved now, not when its maker comes back: in a private window Chromium forgets the staged
    // book about ten minutes after it is written, and a long book is often done while no one is
    // watching. The link stays, to save it again.
    save.click();
    data['cue'] = JSON.stringify(made.cue);
    data['transcripts'] = JSON.stringify(made.transcripts);
    data['size'] = String(made.size);
    data['done'] = 'true';
  } catch (error) {
    const message = error instanceof BookError || error instanceof Error ? error.message : String(error);
    view.failed(message);
    // The staged book goes first, so whoever sees data-error can rely on it being gone.
    try {
      await staged?.discard();
    } catch (discardError) {
      view.log(`The unfinished book could not be removed from this browser's storage: ${discardError instanceof Error ? discardError.message : String(discardError)}`);
    }
    data['error'] = message;
  } finally {
    engine?.terminate();
    engine = null;
    controller = null;
    running = false;
    tracks.end();
    lockInputs(false);
    stop.disabled = true;
    refresh();
  }
});

stop.addEventListener('click', () => {
  view.status('Stopping…');
  controller?.abort();
  engine?.terminate();
});

save.addEventListener('click', () => step('save', true));

// Hours of listening are lost if the tab closes: ask first.
addEventListener('beforeunload', (event) => {
  if (running) event.preventDefault();
});

refresh();
