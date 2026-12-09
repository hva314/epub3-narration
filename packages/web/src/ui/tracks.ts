// The audiobook's files as a list the person puts in order. Each batch of files added is sorted
// by name the way people count (Chapter 2 before Chapter 10) and appended; after that the person
// moves files with the buttons (keyboard) or by dragging, and removes them. The list is the one
// order the page uses: what it shows is what makeBook gets. While a book is made the list is
// locked and each row shows how much of its file the speech engine has heard.
import { probeDuration } from './duration.ts';
import { clock, megabytes } from './format.ts';

export type TrackState = 'ready' | 'waiting' | 'listening' | 'heard' | 'given';

/** Audio the page accepts: MP3, and AAC or MP3 in MP4 (M4A, M4B, MP4; an MP4's first audio track). */
export const AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.m4b', '.mp4'];
export const isAudio = (file: File): boolean => AUDIO_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext));

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byName = (a: File, b: File): number => collator.compare(a.name, b.name);

const DRAG_TYPE = 'application/x-epub3-narration-track';
const SVG_NS = 'http://www.w3.org/2000/svg';

interface Row {
  li: HTMLLIElement;
  position: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  side: HTMLElement;
  progress: HTMLProgressElement;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
  remove: HTMLButtonElement;
}

interface Track {
  key: string;
  file: File;
  /** Estimated from the headers, then the engine's own figure once it has heard the file. */
  durationMs: number | null;
  probing: boolean;
  state: TrackState;
  heardMs: number;
  row: Row;
}

function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const line = document.createElementNS(SVG_NS, 'path');
  line.setAttribute('d', path);
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '1.6');
  line.setAttribute('stroke-linecap', 'round');
  line.setAttribute('stroke-linejoin', 'round');
  svg.append(line);
  return svg;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface TrackListOptions {
  /** Called whenever the files, their order or their lengths change. */
  onChange: () => void;
  /** Says a change to people using a screen reader. */
  announce: (text: string) => void;
  /** Where the focus goes when the last file is removed. */
  emptyFocus: HTMLElement;
}

export class TrackList {
  readonly #list: HTMLOListElement;
  readonly #onChange: () => void;
  readonly #announce: (text: string) => void;
  readonly #emptyFocus: HTMLElement;
  #tracks: Track[] = [];
  #transcripts: string[] = [];
  #locked = false;
  #dragging: Track | null = null;
  #serial = 0;

  constructor(list: HTMLOListElement, options: TrackListOptions) {
    this.#list = list;
    this.#onChange = options.onChange;
    this.#announce = options.announce;
    this.#emptyFocus = options.emptyFocus;
    this.#wireDragging();
  }

  get length(): number {
    return this.#tracks.length;
  }

  /** The files in the order shown. */
  files(): File[] {
    return this.#tracks.map((track) => track.file);
  }

  /** Each file's length in milliseconds, null where it is not known. */
  durations(): Array<number | null> {
    return this.#tracks.map((track) => track.durationMs);
  }

  /** Whether the files are in name order. */
  sorted(): boolean {
    return this.#tracks.every((track, i) => i === 0 || byName(this.#tracks[i - 1]!.file, track.file) <= 0);
  }

  /**
   * Adds audio files, one batch sorted by name, after the ones already listed; or, with
   * 'replace', makes them the list (when there is audio among them). Returns the names left out.
   */
  add(files: readonly File[], mode: 'add' | 'replace' = 'add'): { added: number; skipped: string[]; duplicates: string[] } {
    const replacing = mode === 'replace' && files.some(isAudio);
    if (replacing) {
      for (const track of this.#tracks) track.row.li.remove();
      this.#tracks = [];
    }
    const known = new Set(this.#tracks.map((track) => track.key));
    const skipped: string[] = [];
    const duplicates: string[] = [];
    const fresh: File[] = [];
    for (const file of files) {
      const key = `${file.name}\u0000${file.size}\u0000${file.lastModified}`;
      if (!isAudio(file)) skipped.push(file.name);
      else if (known.has(key)) duplicates.push(file.name);
      else {
        known.add(key);
        fresh.push(file);
      }
    }
    fresh.sort(byName);
    for (const file of fresh) {
      const track: Track = {
        key: `${file.name}\u0000${file.size}\u0000${file.lastModified}`,
        file,
        durationMs: null,
        probing: true,
        state: 'ready',
        heardMs: 0,
        row: this.#row(`track-${++this.#serial}`),
      };
      this.#tracks.push(track);
      void probeDuration(file).then((ms) => {
        track.probing = false;
        // The engine's figure, when it came first, is the better one.
        if (track.state !== 'heard') track.durationMs = ms;
        this.#paint(track);
        this.#onChange();
      });
    }
    if (fresh.length > 0) {
      this.#render();
      this.#onChange();
      const what = fresh.length === 1 ? fresh[0]!.name : `${fresh.length} audio files, in name order`;
      this.#announce(replacing ? `The list is now ${what}.` : `Added ${what}. ${this.#tracks.length} in the list.`);
    }
    return { added: fresh.length, skipped, duplicates };
  }

  /** Puts every file in name order. */
  sortByName(): void {
    this.#tracks.sort((a, b) => byName(a.file, b.file));
    this.#render();
    this.#onChange();
    this.#announce('The files are in name order.');
  }

  /** Names the transcripts that go with the tracks, by position. */
  setTranscripts(names: readonly string[]): void {
    this.#transcripts = [...names];
    for (const track of this.#tracks) this.#paint(track);
  }

  /** Locks the list while a book is made (or unlocks it after). */
  lock(locked: boolean): void {
    this.#locked = locked;
    this.#list.classList.toggle('locked', locked);
    for (const track of this.#tracks) {
      track.row.li.draggable = !locked;
      this.#paint(track);
    }
  }

  /** A book is about to be made: tracks with a transcript are not listened to. */
  begin(given: readonly boolean[]): void {
    this.#tracks.forEach((track, i) => {
      track.state = given[i] ? 'given' : 'waiting';
      track.heardMs = 0;
      this.#paint(track);
    });
  }

  /** The engine started listening to track `i`. */
  listening(i: number): void {
    const track = this.#tracks[i];
    if (!track) return;
    track.state = 'listening';
    this.#paint(track);
    // Within a list that scrolls, bring the file into view without moving the page.
    const list = this.#list;
    const row = track.row.li;
    if (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, row.offsetTop - (list.clientHeight - row.offsetHeight) / 2);
    }
  }

  progress(i: number, heardMs: number): void {
    const track = this.#tracks[i];
    if (!track) return;
    track.heardMs = heardMs;
    this.#paintProgress(track);
  }

  /** The engine finished track `i`; `audioSec` is the length it heard. */
  heard(i: number, audioSec: number | undefined): void {
    const track = this.#tracks[i];
    if (!track) return;
    track.state = 'heard';
    if (audioSec !== undefined) track.durationMs = audioSec * 1000;
    track.heardMs = track.durationMs ?? track.heardMs;
    this.#paint(track);
  }

  /** How much of track `i` has been heard. */
  heardOf(i: number): number {
    return this.#tracks[i]?.heardMs ?? 0;
  }

  /** The run is over: tracks not finished go back to ready. */
  end(): void {
    for (const track of this.#tracks) {
      if (track.state === 'waiting' || track.state === 'listening') track.state = 'ready';
      this.#paint(track);
    }
  }

  #remove(track: Track): void {
    const at = this.#tracks.indexOf(track);
    if (at < 0 || this.#locked) return;
    this.#tracks.splice(at, 1);
    track.row.li.remove();
    this.#render();
    this.#onChange();
    this.#announce(`Removed ${track.file.name}. ${this.#tracks.length} in the list.`);
    // The focus goes to the row that took its place, or the last row, or back to choosing files.
    const next = this.#tracks[Math.min(at, this.#tracks.length - 1)];
    (next?.row.remove ?? this.#emptyFocus).focus();
  }

  #moveTo(track: Track, to: number): void {
    const from = this.#tracks.indexOf(track);
    const target = Math.max(0, Math.min(to, this.#tracks.length - 1));
    if (from < 0 || from === target || this.#locked) return;
    const focused = document.activeElement;
    this.#tracks.splice(from, 1);
    this.#tracks.splice(target, 0, track);
    this.#render();
    this.#onChange();
    this.#announce(`${track.file.name} moved to position ${target + 1} of ${this.#tracks.length}.`);
    // Moving the row takes the focus off its button: give it back, or to the other arrow at an end.
    if (focused === track.row.up) (track.row.up.disabled ? track.row.down : track.row.up).focus();
    else if (focused === track.row.down) (track.row.down.disabled ? track.row.up : track.row.down).focus();
  }

  #row(id: string): Row {
    const li = element('li', 'track');
    li.id = id;
    li.draggable = true;
    const grip = element('span', 'grip');
    grip.setAttribute('aria-hidden', 'true');
    grip.title = 'Drag to reorder';
    const position = element('span', 'track-position');
    const main = element('div', 'track-main');
    const name = element('span', 'track-name');
    const detail = element('span', 'track-detail');
    main.append(name, detail);
    const side = element('span', 'track-side');
    const progress = element('progress', 'track-progress');
    progress.hidden = true;
    const actions = element('div', 'track-actions');
    const up = element('button', 'icon-button');
    up.type = 'button';
    up.append(icon('M4 10l4-4 4 4'));
    const down = element('button', 'icon-button');
    down.type = 'button';
    down.append(icon('M4 6l4 4 4-4'));
    const remove = element('button', 'icon-button');
    remove.type = 'button';
    remove.append(icon('M4.5 4.5l7 7M11.5 4.5l-7 7'));
    actions.append(up, down, remove);
    li.append(grip, position, main, side, actions, progress);
    return { li, position, name, detail, side, progress, up, down, remove };
  }

  /** Puts the rows in order and refreshes everything that depends on position. */
  #render(): void {
    this.#tracks.forEach((track, i) => {
      const { row } = track;
      if (this.#list.children[i] !== row.li) this.#list.insertBefore(row.li, this.#list.children[i] ?? null);
      row.position.textContent = String(i + 1);
      const name = track.file.name;
      row.up.setAttribute('aria-label', `Move ${name} up`);
      row.down.setAttribute('aria-label', `Move ${name} down`);
      row.remove.setAttribute('aria-label', `Remove ${name}`);
      row.up.title = 'Move up';
      row.down.title = 'Move down';
      row.remove.title = 'Remove';
      row.up.onclick = () => this.#moveTo(track, this.#tracks.indexOf(track) - 1);
      row.down.onclick = () => this.#moveTo(track, this.#tracks.indexOf(track) + 1);
      row.remove.onclick = () => this.#remove(track);
      row.name.textContent = name;
      this.#paint(track);
    });
  }

  #paint(track: Track): void {
    const { row } = track;
    const i = this.#tracks.indexOf(track);
    if (i < 0) return;
    row.up.disabled = this.#locked || i === 0;
    row.down.disabled = this.#locked || i === this.#tracks.length - 1;
    row.remove.disabled = this.#locked;
    row.li.dataset['state'] = track.state;
    const transcript = this.#transcripts[i];
    row.detail.textContent = transcript ? `${megabytes(track.file.size)}, with the transcript ${transcript}` : megabytes(track.file.size);
    this.#paintProgress(track);
  }

  #paintProgress(track: Track): void {
    const { row, durationMs, heardMs } = track;
    const length = durationMs === null ? (track.probing ? '' : 'length unknown') : clock(durationMs);
    // During a run every file the engine listens to has a bar: empty, filling, full.
    const showBar = track.state === 'waiting' || track.state === 'listening' || track.state === 'heard';
    row.progress.hidden = !showBar;
    if (showBar) {
      if (durationMs !== null) {
        row.progress.max = Math.max(durationMs, heardMs, 1);
        row.progress.value = track.state === 'heard' ? row.progress.max : track.state === 'waiting' ? 0 : heardMs;
      } else if (track.state !== 'listening') {
        row.progress.max = 1;
        row.progress.value = track.state === 'heard' ? 1 : 0;
      } else {
        row.progress.removeAttribute('value');
      }
      row.progress.setAttribute('aria-label', `${track.file.name}: heard`);
    }
    switch (track.state) {
      case 'listening':
        row.side.textContent = durationMs === null ? `${clock(heardMs)} heard` : `${clock(heardMs)} of ${clock(durationMs)}`;
        break;
      case 'heard':
        row.side.textContent = `${length}, heard`;
        break;
      case 'given':
        row.side.textContent = `${length ? `${length}, ` : ''}from its transcript`;
        break;
      case 'waiting':
        row.side.textContent = length ? `${length}, waiting` : 'waiting';
        break;
      default:
        row.side.textContent = length;
    }
  }

  #wireDragging(): void {
    const clear = (): void => {
      for (const li of this.#list.querySelectorAll('.drop-before, .drop-after')) li.classList.remove('drop-before', 'drop-after');
    };
    const targetOf = (event: DragEvent): { track: Track; after: boolean } | null => {
      const li = (event.target as Element | null)?.closest?.('li.track');
      const track = this.#tracks.find((candidate) => candidate.row.li === li);
      if (!track || !li) return null;
      const box = li.getBoundingClientRect();
      return { track, after: event.clientY > box.top + box.height / 2 };
    };
    this.#list.addEventListener('dragstart', (event) => {
      const li = (event.target as Element | null)?.closest?.('li.track');
      const track = this.#tracks.find((candidate) => candidate.row.li === li);
      if (!track || this.#locked || !event.dataTransfer) {
        event.preventDefault();
        return;
      }
      this.#dragging = track;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(DRAG_TYPE, track.row.li.id);
      track.row.li.classList.add('dragging');
    });
    this.#list.addEventListener('dragover', (event) => {
      if (!this.#dragging) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const target = targetOf(event);
      clear();
      if (target && target.track !== this.#dragging) target.track.row.li.classList.add(target.after ? 'drop-after' : 'drop-before');
    });
    this.#list.addEventListener('drop', (event) => {
      const dragging = this.#dragging;
      if (!dragging) return;
      event.preventDefault();
      event.stopPropagation();
      clear();
      const target = targetOf(event);
      if (!target || target.track === dragging) return;
      const from = this.#tracks.indexOf(dragging);
      let to = this.#tracks.indexOf(target.track) + (target.after ? 1 : 0);
      if (from < to) to -= 1;
      this.#moveTo(dragging, to);
    });
    this.#list.addEventListener('dragend', () => {
      this.#dragging?.row.li.classList.remove('dragging');
      this.#dragging = null;
      clear();
    });
  }
}
