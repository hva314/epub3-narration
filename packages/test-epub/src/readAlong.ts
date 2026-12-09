// Read-along books (EPUB 3 with Media Overlays) in Storyteller's layout, for tests and for the
// emulator fixtures: Text/<chapter>.xhtml with one <span id="<chapter>-s<n>"> per sentence,
// MediaOverlays/<chapter>.smil (a <seq epub:textref> of <par>s), Audio/<nnnnn>-<nnnnn>.<ext>,
// Styles/storyteller-readaloud.css, and the media:* package metadata.
import { buildEpub, chapterXhtml, type Chapter, type Resource } from './index.ts';

export type ClockStyle = 'seconds' | 'clock' | 'mixed';

export interface ReadAlongAudioFile {
  /** Manifest id. */
  id: string;
  /** Path relative to the OPF directory. */
  href: string;
  mediaType: string;
  durationMs: number;
  /** Position in the book's audio files (0-based). */
  index: number;
}

export interface ReadAlongOptions {
  /** Chapters, each with its own SMIL file. Default 3. */
  chapters?: number;
  /** Sentences per chapter after its heading (which is a sentence too). Default 6. */
  sentencesPerChapter?: number;
  /** Sentences per paragraph. Default 3. */
  sentencesPerParagraph?: number;
  /** The heading and every paragraph of a chapter inside one <div>, as many books are made: siblings that make each CFI costlier. */
  wrapper?: boolean;
  /** Narration per sentence, in ms. Default 1000. */
  sentenceMs?: number;
  /** Storyteller's word mode: word spans inside the sentence spans, and per sentence a nested <seq> of per-word pars. */
  wordMode?: boolean;
  /** Before each heading, a storyteller:audio-only par (unmatched narration) that points at the heading. */
  audioOnlyPars?: boolean;
  /** How clipBegin/clipEnd are written: `12.345s` (Storyteller), `0:00:12.345`, or every SMIL clock form in turn. */
  clockStyle?: ClockStyle;
  /** One audio file per chapter (default), or one for the whole book. */
  splitAudio?: boolean;
  /** The bytes of each audio file. Default: toneWav of the file's length. */
  audioBytes?: (file: ReadAlongAudioFile) => Uint8Array;
  /** Default audio/wav (what toneWav makes); Storyteller's MP4 output is audio/mp4. */
  audioMediaType?: string;
  /** Default: from the media type (mp4, mp3, ogg, wav, else bin). */
  audioExtension?: string;
  /** Audio entries stored (default, as Storyteller does) or deflated. */
  audioCompression?: 'stored' | 'deflated';
  /** Leave the audio files out of the zip but keep their manifest items: the text-only copy the app opens. */
  textOnly?: boolean;
  /** rendition:layout pre-paginated. */
  fixedLayout?: boolean;
  title?: string;
}

export interface ReadAlongSentence {
  /** The span's id, which the SMIL text@src fragment names. */
  id: string;
  text: string;
  /** Index into ReadAlongBook.audio. */
  audio: number;
  /** The cue a correct mapping gives this sentence (audio-only and word clips merged into it). */
  beginMs: number;
  endMs: number;
}

export interface ReadAlongChapter {
  id: string;
  /** Paths relative to the OPF directory. */
  href: string;
  smilId: string;
  smilHref: string;
  /** In reading order; the heading first. */
  sentences: ReadAlongSentence[];
}

export interface ReadAlongBook {
  bytes: Uint8Array;
  chapters: ReadAlongChapter[];
  audio: ReadAlongAudioFile[];
  /** Narration in the whole book (the media:duration total). */
  durationMs: number;
}

const OPF_DIR = 'OEBPS';
export const READALONG_ACTIVE_CLASS = '-epub-media-overlay-active';
const CSS_HREF = 'Styles/storyteller-readaloud.css';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** `H:MM:SS.mmm`, as EPUB media:duration values are usually written. */
export function fullClock(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${h}:${pad(m, 2)}:${pad(s, 2)}.${pad(ms % 1000, 3)}`;
}

/** A clip time in the given style; 'mixed' cycles through every SMIL clock form by `turn`. */
export function clockValue(ms: number, style: ClockStyle, turn = 0): string {
  const seconds = `${Math.floor(ms / 1000)}.${pad(ms % 1000, 3)}`;
  if (style === 'seconds') return `${seconds}s`;
  if (style === 'clock') return fullClock(ms);
  switch (turn % 7) {
    case 0:
      return fullClock(ms);
    case 1: // partial clock, MM:SS.mmm (under an hour)
      return ms < 3_600_000 ? `${pad(Math.floor(ms / 60_000), 2)}:${pad(Math.floor((ms % 60_000) / 1000), 2)}.${pad(ms % 1000, 3)}` : fullClock(ms);
    case 2:
      return `${seconds}s`;
    case 3: // timecount without a unit: seconds
      return seconds;
    case 4:
      return `${ms}ms`;
    case 5:
      return `${(ms / 60_000).toFixed(10)}min`;
    default:
      return `${(ms / 3_600_000).toFixed(12)}h`;
  }
}

/**
 * A mono 16-bit PCM WAV file holding a triangle tone, built with integer arithmetic only, so the
 * same arguments always give the same bytes.
 */
export function toneWav(durationMs: number, opts: { sampleRate?: number; frequency?: number } = {}): Uint8Array {
  const rate = opts.sampleRate ?? 8000;
  const frequency = opts.frequency ?? 440;
  const samples = Math.floor((rate * Math.max(0, durationMs)) / 1000);
  const dataBytes = samples * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // bytes per second
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  const amplitude = 8000;
  for (let i = 0; i < samples; i++) {
    const phase = (i * frequency) % rate; // 0 .. rate-1 over one period
    const tri = phase < rate / 2 ? (4 * amplitude * phase) / rate - amplitude : 3 * amplitude - (4 * amplitude * phase) / rate;
    view.setInt16(44 + i * 2, Math.round(tri), true);
  }
  return out;
}

const FILLER = 'the voice reads each line aloud while the page keeps pace with it'.split(' ');

/** Sentence n of chapter c: a unique marker word, then filler, then a period. */
function sentenceText(chapter: number, n: number): string {
  const words = Array.from({ length: 9 }, (_, w) => FILLER[(chapter + n + w) % FILLER.length]!);
  return `S${chapter}x${n} ${words.join(' ')}.`;
}

function extensionOf(mediaType: string): string {
  const type = mediaType.split(';')[0]!.trim().toLowerCase();
  if (type === 'audio/mp4' || type === 'audio/m4a' || type === 'audio/x-m4a') return 'mp4';
  if (type === 'audio/mpeg') return 'mp3';
  if (type === 'audio/ogg') return 'ogg';
  if (type === 'audio/wav' || type === 'audio/x-wav' || type === 'audio/wave') return 'wav';
  return 'bin';
}

/** Clip ends of `words` words over [begin, end], by word length; the last ends at `end`. */
function splitByLength(words: string[], begin: number, end: number): Array<[number, number]> {
  const total = words.reduce((sum, w) => sum + w.length, 0);
  const out: Array<[number, number]> = [];
  let covered = 0;
  let at = begin;
  for (const word of words) {
    covered += word.length;
    const to = covered === total ? end : Math.round(begin + ((end - begin) * covered) / total);
    out.push([at, to]);
    at = to;
  }
  return out;
}

/** A read-along EPUB 3 in Storyteller's layout, with what a correct mapping should produce. */
export function readAlongBook(opts: ReadAlongOptions = {}): ReadAlongBook {
  const chapterCount = opts.chapters ?? 3;
  const perChapter = opts.sentencesPerChapter ?? 6;
  const perParagraph = Math.max(1, opts.sentencesPerParagraph ?? 3);
  const sentenceMs = opts.sentenceMs ?? 1000;
  const style = opts.clockStyle ?? 'seconds';
  const split = opts.splitAudio ?? true;
  const mediaType = opts.audioMediaType ?? 'audio/wav';
  const ext = opts.audioExtension ?? extensionOf(mediaType);
  const leadMs = Math.max(1, Math.round(sentenceMs / 2)); // the audio-only clip before a heading

  const audio: ReadAlongAudioFile[] = [];
  const addAudio = (n: number): number => {
    const index = audio.length;
    audio.push({ id: `audio-${n}`, href: `Audio/00000-${pad(n, 5)}.${ext}`, mediaType, durationMs: 0, index });
    return index;
  };
  if (!split) addAudio(1);

  const chapters: ReadAlongChapter[] = [];
  const epubChapters: Chapter[] = [];
  const resources: Resource[] = [];
  let bookClock = 0; // time in the single audio file
  let turn = 0; // for the mixed clock style
  const clock = (ms: number) => clockValue(ms, style, turn++);

  for (let c = 1; c <= chapterCount; c++) {
    const id = `ch${c}`;
    const href = `Text/${id}.xhtml`;
    const smilId = `${id}_overlay`;
    const smilHref = `MediaOverlays/${id}.smil`;
    const track = split ? addAudio(c) : 0;
    const src = `../${audio[track]!.href}`;
    const textRef = `../${href}`;
    let t = split ? 0 : bookClock;
    const pars: string[] = [];
    const sentences: ReadAlongSentence[] = [];

    const clip = (begin: number, end: number) => `<audio src="${esc(src)}" clipBegin="${clock(begin)}" clipEnd="${clock(end)}"/>`;
    const texts = [`Chapter ${c}`, ...Array.from({ length: perChapter }, (_, n) => sentenceText(c, n + 1))];
    let body = '';
    let paragraph: string[] = [];
    texts.forEach((text, n) => {
      const sid = `${id}-s${n}`;
      let cueBegin = t;
      if (n === 0 && opts.audioOnlyPars) {
        pars.push(
          `<par id="${id}-ao" epub:type="storyteller:audio-only"><text src="${textRef}#${sid}"/>${clip(t, t + leadMs)}</par>`,
        );
        t += leadMs;
      }
      const begin = t;
      const end = t + sentenceMs;
      let inner = esc(text);
      if (opts.wordMode) {
        const words = text.split(' ');
        inner = words.map((w, k) => `<span id="${sid}-w${k}" epub:type="storyteller:word-span">${esc(w)}</span>`).join(' ');
        const times = splitByLength(words, begin, end);
        pars.push(
          `<seq epub:type="text-range-small" epub:textref="${textRef}#${sid}">` +
            times.map(([b, e], k) => `<par id="${sid}-w${k}"><text src="${textRef}#${sid}-w${k}"/>${clip(b, e)}</par>`).join('') +
            `</seq>`,
        );
      } else {
        pars.push(`<par id="${sid}"><text src="${textRef}#${sid}"/>${clip(begin, end)}</par>`);
      }
      if (n !== 0 || !opts.audioOnlyPars) cueBegin = begin;
      sentences.push({ id: sid, text, audio: track, beginMs: cueBegin, endMs: end });
      t = end;
      const span = `<span id="${sid}" epub:type="storyteller:sentence-span">${inner}</span>`;
      if (n === 0) {
        body += `<h1>${span}</h1>`;
      } else {
        paragraph.push(span);
        if (paragraph.length === perParagraph || n === texts.length - 1) {
          body += `<p>${paragraph.join(' ')}</p>`;
          paragraph = [];
        }
      }
    });

    if (opts.wrapper) body = `<div class="chapter">${body}</div>`;
    const chapterMs = t - (split ? 0 : bookClock);
    if (split) audio[track]!.durationMs = t;
    bookClock = split ? bookClock + chapterMs : t;

    const head = `<link rel="stylesheet" type="text/css" href="../${CSS_HREF}"/>`;
    epubChapters.push({
      id,
      href,
      title: `Chapter ${c}`,
      mediaOverlay: smilId,
      body: '', // raw holds the file
      raw: chapterXhtml(`Chapter ${c}`, body, head).replace(
        '<html ',
        '<html epub:prefix="storyteller: https://storyteller-platform.gitlab.io/storyteller/docs/vocabulary" ',
      ),
    });
    resources.push({
      id: smilId,
      href: smilHref,
      mediaType: 'application/smil+xml',
      data:
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">` +
        `<body><seq id="${id}_overlay_seq" epub:type="chapter" epub:textref="${textRef}">${pars.join('')}</seq></body></smil>`,
    });
    chapters.push({ id, href, smilId, smilHref, sentences });
  }
  if (!split) audio[0]!.durationMs = bookClock;

  const durationMs = audio.reduce((sum, a) => sum + a.durationMs, 0);
  const overlayMs = (ch: ReadAlongChapter) =>
    Math.max(...ch.sentences.map((s) => s.endMs)) - Math.min(...ch.sentences.map((s) => s.beginMs));
  for (const file of audio) {
    resources.push(
      opts.textOnly
        ? // in the manifest, not in the zip: what the app's text-only copy keeps
          { id: file.id, href: file.href, mediaType: file.mediaType, data: '', missing: true }
        : {
            id: file.id,
            href: file.href,
            mediaType: file.mediaType,
            data: opts.audioBytes ? opts.audioBytes(file) : toneWav(file.durationMs),
            store: opts.audioCompression !== 'deflated',
          },
    );
  }
  resources.push({ id: 'readaloud-css', href: CSS_HREF, mediaType: 'text/css', data: `.${READALONG_ACTIVE_CLASS} { background-color: #ffb; }\n` });

  const metaExtra =
    `<meta property="media:duration">${fullClock(durationMs)}</meta>` +
    chapters.map((ch) => `<meta property="media:duration" refines="#${ch.smilId}">${fullClock(overlayMs(ch))}</meta>`).join('') +
    `<meta property="media:active-class">${READALONG_ACTIVE_CLASS}</meta>` +
    `<meta property="media:narrator">Test Narrator</meta>`;

  const bytes = buildEpub({
    meta: { title: opts.title ?? 'Read-along Test Book' },
    opfDir: OPF_DIR,
    chapters: epubChapters,
    resources,
    metaExtra,
    ...(opts.fixedLayout ? { fixedLayout: true } : {}),
  });
  return { bytes, chapters, audio, durationMs };
}
