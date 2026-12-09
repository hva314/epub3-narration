// Reads the transcript formats the CLI accepts: this tool's own transcript JSON, OpenAI
// Whisper's JSON (with or without word times), whisper.cpp's JSON, SRT and WebVTT. All are
// reduced to the shared aligner's segments and words, in milliseconds.
/** Longest cue end the aligner and playback accept (48 h). */
const MAX_CUE_MS = 48 * 3600 * 1000;

export interface TxWord {
  w: string;
  startMs: number;
  endMs: number;
  raw?: string;
}

export interface TxSegment {
  startMs: number;
  endMs: number;
  text: string;
  words?: TxWord[];
}

/** A transcript in the shape the aligner reads (and `transcribe` writes). */
export interface TranscriptFile {
  version?: number;
  track: string;
  model?: string;
  audioSec?: number;
  wordTimes?: boolean;
  segments: TxSegment[];
  vad?: { atomsMs?: number[][] };
}

export interface ParsedTranscript {
  format: string;
  transcript: TranscriptFile;
}

export class TranscriptError extends Error {
  override name = 'TranscriptError';
}

const MAX_SEGMENTS = 200_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function number(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TranscriptError(`${what} is not a number`);
  return value;
}

function wholeMs(value: number, what: string): number {
  const ms = Math.round(value);
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_CUE_MS) throw new TranscriptError(`${what} is outside 0..${MAX_CUE_MS} ms`);
  return ms;
}

/** A word from the shape both JSON formats share, with a millisecond converter. */
function word(value: unknown, scale: number, what: string): TxWord | null {
  if (!isRecord(value)) throw new TranscriptError(`${what} is not an object`);
  const text = value.w ?? value.word ?? value.text;
  if (typeof text !== 'string' || text.trim().length === 0) return null;
  const start = number(value.startMs ?? value.start, `${what}.start`);
  const end = number(value.endMs ?? value.end, `${what}.end`);
  const startMs = wholeMs(start * scale, `${what}.start`);
  const endMs = wholeMs(end * scale, `${what}.end`);
  if (endMs <= startMs) return null;
  return { w: text, startMs, endMs, ...(typeof value.raw === 'string' ? { raw: value.raw } : {}) };
}

function segmentsOf(value: unknown, scale: 'ms' | 's'): TxSegment[] {
  if (!Array.isArray(value)) throw new TranscriptError('the transcript has no segments');
  const k = scale === 's' ? 1000 : 1;
  const out: TxSegment[] = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw)) throw new TranscriptError(`segment ${index + 1} is not an object`);
    const start = number(raw.startMs ?? raw.start, `segment ${index + 1}.start`);
    const end = number(raw.endMs ?? raw.end, `segment ${index + 1}.end`);
    const startMs = wholeMs(start * k, `segment ${index + 1}.start`);
    const endMs = wholeMs(end * k, `segment ${index + 1}.end`);
    if (endMs <= startMs) continue;
    const words = Array.isArray(raw.words)
      ? raw.words.map((w, n) => word(w, k, `segment ${index + 1} word ${n + 1}`)).filter((w): w is TxWord => w !== null)
      : [];
    const text = typeof raw.text === 'string' ? raw.text.trim() : words.map((w) => w.w).join(' ');
    if (text.length === 0 && words.length === 0) continue;
    out.push({ startMs, endMs, text: text.length > 0 ? text : words.map((w) => w.w).join(' '), ...(words.length > 0 ? { words } : {}) });
    if (out.length > MAX_SEGMENTS) throw new TranscriptError(`more than ${MAX_SEGMENTS} segments`);
  }
  return out;
}

function vadOf(value: unknown): { atomsMs: number[][] } | undefined {
  if (!isRecord(value) || !Array.isArray(value.atomsMs)) return undefined;
  const atoms: number[][] = [];
  for (const item of value.atomsMs) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [start, end] = item;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (end <= start || start < 0) continue;
    atoms.push([Math.round(start), Math.round(end)]);
  }
  return atoms.length > 0 ? { atomsMs: atoms } : undefined;
}

function fromJson(value: unknown, source: string): ParsedTranscript {
  if (!isRecord(value)) throw new TranscriptError(`${source}: the JSON is not an object`);
  if (Array.isArray(value.transcription)) {
    const segments: TxSegment[] = [];
    for (const [index, raw] of value.transcription.entries()) {
      if (!isRecord(raw) || !isRecord(raw.offsets)) continue;
      const start = number(raw.offsets.from, `transcription ${index + 1}.offsets.from`);
      const end = number(raw.offsets.to, `transcription ${index + 1}.offsets.to`);
      const text = typeof raw.text === 'string' ? raw.text.trim() : '';
      if (text.length === 0 || end <= start) continue;
      segments.push({ startMs: wholeMs(start, `transcription ${index + 1}.from`), endMs: wholeMs(end, `transcription ${index + 1}.to`), text });
    }
    if (segments.length === 0) throw new TranscriptError(`${source}: no timed speech in the transcript`);
    return { format: 'whisper.cpp JSON', transcript: { version: 1, track: '0', wordTimes: false, segments } };
  }
  const segments = value.segments;
  if (!segments) throw new TranscriptError(`${source}: no segments or transcription list`);
  const first = Array.isArray(segments) && isRecord(segments[0]) ? segments[0] : null;
  const scale: 'ms' | 's' = first && ('startMs' in first || 'endMs' in first) ? 'ms' : 's';
  const parsed = segmentsOf(segments, scale);
  if (parsed.length === 0) throw new TranscriptError(`${source}: no timed speech in the transcript`);
  const wordTimes = parsed.some((segment) => segment.words !== undefined && segment.words.length > 0);
  const audioSec = typeof value.audioSec === 'number' && Number.isFinite(value.audioSec) && value.audioSec > 0 ? value.audioSec : undefined;
  const vad = vadOf(value.vad);
  return {
    format: scale === 'ms' ? 'epub3-narration transcript JSON' : 'Whisper JSON',
    transcript: {
      version: 1,
      track: typeof value.track === 'string' || typeof value.track === 'number' ? String(value.track) : '0',
      ...(typeof value.model === 'string' ? { model: value.model } : {}),
      ...(audioSec === undefined ? {} : { audioSec }),
      wordTimes,
      segments: parsed,
      ...(vad === undefined ? {} : { vad }),
    },
  };
}

// ------------------------------------------------------------------ SRT and WebVTT

const CLOCK = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/;

function parseClock(value: string): number | null {
  const m = CLOCK.exec(value.trim());
  if (!m) return null;
  const hours = m[1] === undefined ? 0 : Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const ms = Number(m[4]!.padEnd(3, '0'));
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + ms;
}

function fromCaptions(text: string, source: string, vtt: boolean): ParsedTranscript {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const segments: TxSegment[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trimEnd()).filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    if (vtt && /^WEBVTT\b/.test(lines[0]!)) lines.shift();
    if (lines.length === 0) continue;
    const arrow = lines.findIndex((line) => line.includes('-->'));
    if (arrow < 0) continue;
    const timing = lines[arrow]!;
    if (vtt && /^(?:NOTE|STYLE|REGION)\b/.test(lines[0]!)) continue;
    const [left, right] = timing.split('-->');
    const start = parseClock((left ?? '').trim());
    const end = parseClock((right ?? '').trim().split(/\s+/)[0] ?? '');
    if (start === null || end === null || end <= start) continue;
    const body = lines.slice(arrow + 1).join(' ').replace(/<[^>]*>/g, '').trim();
    if (body.length === 0) continue;
    segments.push({ startMs: start, endMs: end, text: body });
    if (segments.length > MAX_SEGMENTS) throw new TranscriptError(`${source}: more than ${MAX_SEGMENTS} captions`);
  }
  if (segments.length === 0) throw new TranscriptError(`${source}: no timed captions`);
  return { format: vtt ? 'WebVTT' : 'SRT', transcript: { version: 1, track: '0', wordTimes: false, segments } };
}

/** Parses a transcript file's text, detecting its format by its first non-space character and name. */
export function parseTranscript(text: string, source = 'transcript'): ParsedTranscript {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (trimmed.length === 0) throw new TranscriptError(`${source}: the file is empty`);
  if (trimmed.startsWith('{')) {
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch (error) {
      throw new TranscriptError(`${source}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    }
    return fromJson(value, source);
  }
  const vtt = /^WEBVTT\b/.test(trimmed);
  if (vtt || /^\d+\s*\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(trimmed) || /^\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(trimmed)) {
    return fromCaptions(trimmed, source, vtt);
  }
  throw new TranscriptError(`${source}: not JSON, SRT or WebVTT`);
}
