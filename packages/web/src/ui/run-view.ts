// Step 3 while a book is made: what the page is doing (announced), how much of the audiobook has
// been heard and how long the rest may take, the passage heard last, the live check of whether
// the audio matches the book, warnings, and the full log. Progress ticks are shown, not
// announced; only changes of step, warnings and the outcome reach the live region.
import { clock, megabytes, sentence, span, type Warning } from './format.ts';

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;

/** Seconds of listening before the page guesses how long the rest will take. */
const ESTIMATE_AFTER_MS = 15_000;

export class RunView {
  readonly #status = $<HTMLElement>('#status');
  readonly #run = $<HTMLElement>('#run');
  readonly #overall = $<HTMLProgressElement>('#overall');
  readonly #overallText = $<HTMLElement>('#overall-text');
  readonly #offline = $<HTMLElement>('#offline-note');
  readonly #heard = $<HTMLElement>('#heard');
  readonly #heardText = $<HTMLElement>('#heard-text');
  readonly #match = $<HTMLElement>('#match');
  readonly #warnings = $<HTMLUListElement>('#warnings');
  readonly #error = $<HTMLElement>('#error');
  readonly #log = $<HTMLElement>('#log');
  #listenStart: number | null = null;
  #lastWrite = 0;

  /** Clears the last run and shows a new one starting. */
  begin(): void {
    this.#run.hidden = false;
    this.#overall.hidden = true;
    this.#overallText.textContent = '';
    this.#offline.hidden = true;
    this.#heard.hidden = true;
    this.#heardText.textContent = '';
    this.#match.hidden = true;
    this.#match.textContent = '';
    this.#warnings.replaceChildren();
    this.#warnings.hidden = true;
    this.#error.hidden = true;
    this.#error.textContent = '';
    this.#log.textContent = '';
    this.#listenStart = null;
    this.#lastWrite = 0;
    this.status('Reading the book…');
  }

  /** A change of step, said to screen readers too. */
  status(text: string): void {
    this.#status.textContent = text;
  }

  /** The speech engine's own progress while it loads ("loading the speech engine", a model file). */
  engine(message: string): void {
    this.status(`${sentence(message)}…`);
  }

  /** The model is in memory: from here on the page needs nothing from the network. */
  engineReady(): void {
    this.#offline.hidden = false;
  }

  listening(track: number, tracks: number, name: string): void {
    this.#listenStart ??= performance.now();
    this.status(`Listening to ${tracks > 1 ? `file ${track + 1} of ${tracks}, ` : ''}${name}…`);
  }

  /** How much of the audio to be heard has been heard, of `total` when every length is known. */
  progress(heardMs: number, total: number | null): void {
    this.#overall.hidden = false;
    if (total === null || total <= 0) {
      this.#overall.removeAttribute('value');
      this.#overallText.textContent = `${clock(heardMs)} heard`;
      return;
    }
    this.#overall.max = total;
    this.#overall.value = Math.min(heardMs, total);
    let text = `${clock(heardMs)} of ${clock(total)} heard`;
    const elapsed = this.#listenStart === null ? 0 : performance.now() - this.#listenStart;
    if (elapsed > ESTIMATE_AFTER_MS && heardMs > 0 && heardMs < total) {
      const left = ((total - heardMs) / heardMs) * elapsed;
      text += `, about ${span(left)} left`;
    }
    this.#overallText.textContent = text;
  }

  /** The passage the engine heard last, as it heard it. */
  heard(text: string): void {
    if (!text.trim()) return;
    this.#heard.hidden = false;
    this.#heardText.textContent = text.trim();
  }

  match(text: string): void {
    this.#match.hidden = false;
    this.#match.textContent = text;
  }

  warn(warning: Warning): void {
    const item = document.createElement('li');
    item.className = warning.kind === 'note' ? 'note' : 'warning';
    item.textContent = warning.text;
    this.#warnings.hidden = false;
    this.#warnings.append(item);
  }

  log(line: string): void {
    this.#log.append(`${line}\n`);
  }

  /** The engine is done; the words are being matched to the sentences. */
  aligning(): void {
    this.status('Matching what was heard to the book’s sentences…');
  }

  /** `bytes` of the book have been written so far. */
  writing(bytes: number): void {
    const now = performance.now();
    if (this.#lastWrite === 0) this.status('Writing the book…');
    if (now - this.#lastWrite < 250) return;
    this.#lastWrite = now;
    this.#overall.hidden = true;
    this.#overallText.textContent = `${megabytes(bytes)} of the book written`;
  }

  /** The book is made; the live view gives way to its result (warnings stay). */
  done(text: string): void {
    this.#overall.hidden = true;
    this.#overallText.textContent = '';
    this.#heard.hidden = true;
    this.#match.hidden = true;
    this.#offline.hidden = true;
    this.status(text);
  }

  failed(message: string): void {
    this.#overall.hidden = true;
    this.#overallText.textContent = '';
    this.#heard.hidden = true;
    if (message === 'stopped') {
      this.status('Stopped. No book was made.');
      return;
    }
    this.status('The book could not be made.');
    this.#error.hidden = false;
    this.#error.textContent = sentence(message.endsWith('.') ? message : `${message}.`);
  }
}
