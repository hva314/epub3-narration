// The SMIL file of one overlaid section: a <seq> naming the chapter, then one <par> per wrapped
// sentence in document order, pairing its span with a clip of an audio file. Clock values are
// written in the forms every reading system reads: N.NNNs for clips, H:MM:SS.mmm for durations.
import { relativeHref } from './names.ts';

export const SMIL_NS = 'http://www.w3.org/ns/SMIL';
export const EPUB_NS = 'http://www.idpf.org/2007/ops';

const pad = (n: number, width: number) => String(n).padStart(width, '0');

function wholeMs(ms: number): number {
  if (!Number.isSafeInteger(ms) || ms < 0) throw new Error(`not a time in ms: ${ms}`);
  return ms;
}

/** A clip time, `12.345s`. */
export function clipValue(ms: number): string {
  const t = wholeMs(ms);
  return `${Math.floor(t / 1000)}.${pad(t % 1000, 3)}s`;
}

/** A full clock value, `12:19:03.120`, as media:duration is written. */
export function clockValue(ms: number): string {
  const t = wholeMs(ms);
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  return `${h}:${pad(m, 2)}:${pad(s, 2)}.${pad(t % 1000, 3)}`;
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface SmilClip {
  /** The id of the sentence's span in the content document. */
  spanId: string;
  /** Zip entry of the audio file. */
  audioEntry: string;
  startMs: number;
  endMs: number;
}

/** The SMIL file at `smilEntry` for the content document `docEntry`, clips in document order. */
export function buildSmil(o: { smilEntry: string; docEntry: string; clips: readonly SmilClip[] }): string {
  const text = relativeHref(o.smilEntry, o.docEntry);
  const audio = new Map<string, string>(); // entry → href, worked out once per file
  const pars = o.clips.map((c, i) => {
    if (c.endMs <= c.startMs) throw new Error('a clip must end after it starts');
    let src = audio.get(c.audioEntry);
    if (src === undefined) audio.set(c.audioEntry, (src = relativeHref(o.smilEntry, c.audioEntry)));
    return (
      `<par id="p${i + 1}"><text src="${escapeAttr(`${text}#${c.spanId}`)}"/>` +
      `<audio src="${escapeAttr(src)}" clipBegin="${clipValue(c.startMs)}" clipEnd="${clipValue(c.endMs)}"/></par>`
    );
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<smil xmlns="${SMIL_NS}" xmlns:epub="${EPUB_NS}" version="3.0">\n` +
    `<body>\n<seq id="s1" epub:textref="${escapeAttr(text)}">\n` +
    pars.map((p) => `${p}\n`).join('') +
    `</seq>\n</body>\n</smil>\n`
  );
}

/** Narration in a SMIL file: the sum of its clips' lengths. */
export function clipsDuration(clips: readonly SmilClip[]): number {
  return clips.reduce((sum, c) => sum + (c.endMs - c.startMs), 0);
}
