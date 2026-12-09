// Simulated books, narration and recognition for the aligner tests. All text is GENERATED
// from a seeded generator (pseudo-words built from syllables plus common function words),
// so no real book text is involved and every run is the same.
//
// generateBook(opts)        -> {sentences, chapters}  sentences in the shared format
// narrate(book, plan, opts) -> {tracks, transcripts, truth}
// evaluate(result, truth)   -> timing and coverage numbers
import { normalizeText, type Lang } from '../../src/align/normalize.ts';
import type { AlignResult, TrackIn, TranscriptIn, TxSegment } from '../../src/align/types.ts';

export type Rng = () => number;

/** mulberry32: a small seeded generator, values in [0, 1). */
export function rng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function gauss(r: Rng): number {
  let u = 0, v = 0;
  while (u === 0) u = r();
  while (v === 0) v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[(r() * xs.length) | 0]!;

export interface SimSentence {
  i: number;
  section: number;
  cfi: string;
  text: string;
  chapter: string;
}
export interface SimChapter {
  section: number;
  title: string;
  /** first sentence (the heading) */
  first: number;
  /** one past the last sentence */
  last: number;
}
export interface SimBook {
  sentences: SimSentence[];
  chapters: SimChapter[];
}

// ------------------------------------------------------------------ text generators

const EN_FUNCTION = ['the', 'a', 'of', 'and', 'to', 'in', 'was', 'he', 'she', 'it', 'that', 'his', 'her', 'for', 'on', 'with', 'as', 'at', 'by', 'had', 'not', 'but', 'from', 'they', 'you', 'said', 'all', 'were', 'there', 'would', 'been', 'so', 'if', 'out', 'what', 'when', 'into', 'could', 'then', 'no'];
const EN_ONSETS = ['b', 'c', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'w', 'z', 'br', 'cl', 'dr', 'fl', 'gr', 'pl', 'pr', 'sh', 'st', 'th', 'tr', 'ch', 'sp', 'sk'];
const EN_VOWELS = ['a', 'e', 'i', 'o', 'u', 'ai', 'ea', 'ee', 'oo', 'ou', 'ie'];
const EN_CODAS = ['', '', 'n', 'r', 's', 't', 'l', 'm', 'nd', 'st', 'ck', 'ng', 'rt'];

function enWord(r: Rng): string {
  const syl = 1 + ((r() * 3) | 0);
  let w = '';
  for (let x = 0; x < syl; x++) w += pick(r, EN_ONSETS) + pick(r, EN_VOWELS) + pick(r, EN_CODAS);
  return w;
}

const VI_ONSETS = ['b', 'c', 'ch', 'd', 'đ', 'g', 'gi', 'h', 'kh', 'l', 'm', 'n', 'ng', 'nh', 'ph', 'qu', 'r', 's', 't', 'th', 'tr', 'v', 'x', ''];
const VI_NUCLEI = ['a', 'ă', 'â', 'e', 'ê', 'i', 'o', 'ô', 'ơ', 'u', 'ư', 'oa', 'oe', 'uy', 'iê', 'ươ', 'uô', 'ai', 'ao', 'au', 'ay', 'eo', 'oi', 'ôi', 'ơi', 'ui', 'ia', 'ua', 'ưa'];
const VI_CODAS = ['', '', 'c', 'ch', 'm', 'n', 'ng', 'nh', 'p', 't'];
export const VI_TONE_MARKS = ['', '̀', '́', '̃', '̉', '̣'];
const VI_VOWEL = /[aăâeêioôơuưy]/;

/** Puts a tone mark after the first or the last vowel letter (old or new style). */
export function placeTone(base: string, tone: string, last: boolean): string {
  const d = base.normalize('NFD');
  let at = -1;
  for (let x = 0; x < d.length; x++) {
    if (VI_VOWEL.test(d[x]!)) {
      // keep a vowel's own modifier (breve, circumflex, horn) with it
      let y = x + 1;
      while (y < d.length && /[̛̆̂]/.test(d[y]!)) y++;
      at = y;
      if (!last) break;
    }
  }
  if (at < 0 || !tone) return d.normalize('NFC');
  return (d.slice(0, at) + tone + d.slice(at)).normalize('NFC');
}

function viSyllable(r: Rng): string {
  const base = pick(r, VI_ONSETS) + pick(r, VI_NUCLEI) + pick(r, VI_CODAS);
  return placeTone(base, pick(r, VI_TONE_MARKS), r() < 0.5);
}

export interface BookOptions {
  lang: Lang;
  seed: number;
  chapters: number;
  sentencesPerChapter: number;
  /** vocabulary seed: books with the same one share words (a different book in the same language) */
  vocabSeed?: number;
  frontMatter?: number;
}

/**
 * A generated book: section 0 is front matter (not narrated by the default plans), section
 * c + 1 is chapter c, whose first sentence is its heading.
 */
export function generateBook(o: BookOptions): SimBook {
  const vr = rng(o.vocabSeed ?? 1000 + o.seed);
  const r = rng(o.seed);
  const vocab = new Set<string>();
  while (vocab.size < (o.lang === 'en' ? 2500 : 1800)) vocab.add(o.lang === 'en' ? enWord(vr) : viSyllable(vr));
  const words = [...vocab];
  const names = Array.from({ length: 12 }, () => {
    const w = o.lang === 'en' ? enWord(vr) : viSyllable(vr);
    return w[0]!.toUpperCase() + w.slice(1);
  });
  const fn = o.lang === 'en' ? EN_FUNCTION : words.slice(0, 40);
  // Zipf-like content words: rank^-1
  const zipf = (): string => words[Math.min(words.length - 1, Math.floor(Math.exp(r() * Math.log(words.length))) - 1)]!;
  const word = (): string => {
    const k = r();
    if (k < 0.4) return pick(r, fn);
    if (k < 0.46) return pick(r, names);
    return zipf();
  };
  const sentence = (): string => {
    const len = r() < 0.08 ? 1 + ((r() * 3) | 0) : 5 + ((r() * 18) | 0);
    const ws: string[] = [];
    for (let x = 0; x < len; x++) {
      let w = word();
      const extra = r();
      if (o.lang === 'en' && extra < 0.012) w = `${1900 + ((r() * 120) | 0)}`;
      else if (extra < 0.02) w = `${2 + ((r() * 60) | 0)}`;
      else if (o.lang === 'en' && extra < 0.025) w = `${1 + ((r() * 30) | 0)}th`;
      else if (o.lang === 'en' && extra < 0.03) w = `${w}’s`;
      else if (o.lang === 'en' && extra < 0.033) w = 'Mr.';
      else if (o.lang === 'vi' && extra < 0.026) w = `${1 + ((r() * 9) | 0)}.000`;
      if (x < len - 1 && r() < 0.08) w += ',';
      ws.push(w);
    }
    let s = ws.join(' ');
    s = s[0]!.toUpperCase() + s.slice(1);
    s += pick(r, ['.', '.', '.', '?', '!']);
    return r() < 0.15 ? `“${s}”` : s;
  };
  const sentences: SimSentence[] = [];
  const chapters: SimChapter[] = [];
  const add = (section: number, text: string, chapter: string): void => {
    sentences.push({ i: sentences.length, section, cfi: `sim(${section}/${sentences.length})`, text, chapter });
  };
  for (let x = 0; x < (o.frontMatter ?? 5); x++) add(0, sentence(), 'Front matter');
  for (let c = 0; c < o.chapters; c++) {
    const section = c + 1;
    const title = `Chapter ${section}`;
    const first = sentences.length;
    const heading = o.lang === 'vi' ? `Chương ${section}` : c % 2 ? `CHAPTER ${toRoman(section)}` : `Chapter ${section}`;
    add(section, heading, title);
    const n = o.sentencesPerChapter - 4 + ((r() * 9) | 0);
    for (let x = 0; x < n; x++) add(section, sentence(), title);
    chapters.push({ section, title, first, last: sentences.length });
  }
  return { sentences, chapters };
}

function toRoman(n: number): string {
  const t: Array<[number, string]> = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let s = '';
  for (const [v, x] of t) {
    while (n >= v) {
      s += x;
      n -= v;
    }
  }
  return s;
}

/** Generated words that are not in any book (a narrator's introduction or credits). */
export function foreignWords(seed: number, n: number): string[] {
  const r = rng(seed);
  return Array.from({ length: n }, () => `zq${enWord(r)}`);
}

// ------------------------------------------------------------------ narration

export interface NarrOpts {
  lang: Lang;
  /** word error rate of the simulated recogniser */
  wer: number;
  /** errors in bursts (two-state chain with the same mean) */
  bursty?: boolean;
  /** error rate multiplier for capitalised words inside a sentence */
  nameFactor?: number;
  /** word time noise */
  jitterMs?: number;
  /** time step of the recogniser */
  stepMs?: number;
  /** transcript without word times */
  segmentsOnly?: boolean;
  /** Vietnamese: share of syllables recognised with a wrong tone */
  toneErr?: number;
  /** VAD atoms per segment (true speech region), with the first word of each segment this much early */
  vadBiasMs?: number;
  seed: number;
}

export type Part = { text: [number, number]; skip?: Array<[number, number]> } | { foreign: string[] } | { silenceMs: number };
export interface PlanTrack {
  id: string;
  title?: string;
  parts: Part[];
}
export interface Truth {
  track: string;
  startMs: number;
  endMs: number;
}
export interface Narration {
  tracks: TrackIn[];
  transcripts: TranscriptIn[];
  truth: Map<number, Truth>;
}
interface Heard {
  w: string;
  s: number;
  e: number;
  /** true start and end (before recogniser noise) */
  ts: number;
  te: number;
}

export function narrate(book: SimBook, plan: readonly PlanTrack[], o: NarrOpts): Narration {
  const r = rng(o.seed);
  const lang = o.lang;
  const norm = book.sentences.map((s) => {
    const n = normalizeText(s.text, lang, { headings: true });
    const text = s.text.normalize('NFKC');
    const caps = n.offs.map((off, x) => {
      const ch = text[Math.floor(off)] ?? '';
      return x > 0 && ch !== ch.toLowerCase();
    });
    return { tokens: n.tokens, caps };
  });
  const vocab = Array.from(new Set(norm.flatMap((n) => n.tokens)));
  const jitter = o.jitterMs ?? 60, step = o.stepMs ?? 80;
  let bad = false;
  const tracks: TrackIn[] = [], transcripts: TranscriptIn[] = [], truth = new Map<number, Truth>();
  for (const T of plan) {
    let t = 1500;
    const heard: Heard[] = [];
    const say = (w: string): [number, number] => {
      const dur = 70 * w.length + 100;
      const s = t, e = t + dur;
      t = e + 20;
      return [s, e];
    };
    const emit = (w0: string, s: number, e: number, caps: boolean): void => {
      let w = w0;
      const p = Math.min(0.95, o.wer * (caps ? o.nameFactor || 1 : 1));
      let err: boolean;
      if (o.bursty) {
        const stay = 0.55, enter = (p * (1 - stay)) / (1 - p);
        bad = bad ? r() < stay : r() < enter;
        err = bad;
      } else err = r() < p;
      const q = (x: number): number => Math.max(0, Math.round((x + gauss(r) * jitter) / step) * step);
      const js = q(s), je = Math.max(js + step, q(e));
      if (lang === 'vi' && o.toneErr && r() < o.toneErr) w = retone(w, r);
      if (!err) {
        heard.push({ w, s: js, e: je, ts: s, te: e });
        return;
      }
      const k = r();
      if (k < 0.25) return; // deletion
      if (k < 0.85) {
        heard.push({ w: pick(r, vocab), s: js, e: je, ts: s, te: e });
        return;
      }
      heard.push({ w, s: js, e: je, ts: s, te: e });
      heard.push({ w: pick(r, vocab), s: je, e: je + step, ts: je, te: je + step });
    };
    for (const part of T.parts) {
      if ('silenceMs' in part) t += part.silenceMs;
      if ('foreign' in part) {
        for (const w of part.foreign) {
          const [s, e] = say(w);
          emit(w, s, e, false);
        }
        t += 900;
      }
      if ('text' in part) {
        const [s0, s1] = part.text;
        for (let s = s0; s < s1; s++) {
          if (part.skip && part.skip.some(([a, b]) => s >= a && s < b)) continue;
          const { tokens, caps } = norm[s]!;
          if (!tokens.length) continue;
          if (s > s0) t += book.sentences[s]!.section !== book.sentences[s - 1]!.section ? 1500 : 300 + r() * 250;
          let first = -1, last = -1;
          for (let x = 0; x < tokens.length; x++) {
            const [ws, we] = say(tokens[x]!);
            if (first < 0) first = ws;
            last = we;
            emit(tokens[x]!, ws, we, caps[x]!);
          }
          truth.set(s, { track: T.id, startMs: first, endMs: last });
        }
      }
    }
    t += 1500;
    tracks.push({ id: T.id, title: T.title || T.id, durationSec: t / 1000 });
    transcripts.push(toTranscript(T.id, heard, t, o));
  }
  return { tracks, transcripts, truth };
}

/** A random tone in place of the syllable's own (a recogniser's tone error). */
function retone(w: string, r: Rng): string {
  const base = w.normalize('NFD').replace(/[̣̀́̃̉]/g, '');
  return placeTone(base, pick(r, VI_TONE_MARKS), r() < 0.5);
}

/** Cut words into segments at pauses of 300 ms or more, or every 15 s. */
function toTranscript(track: string, heard: readonly Heard[], durMs: number, o: Pick<NarrOpts, 'segmentsOnly' | 'vadBiasMs'>): TranscriptIn {
  const segments: Array<TxSegment & { words: NonNullable<TxSegment['words']>; ts: number; te: number }> = [];
  let cur: (typeof segments)[number] | null = null;
  for (const h of heard) {
    if (!cur || h.s - cur.endMs >= 300 || h.e - cur.startMs > 15000) {
      cur = { startMs: h.s, endMs: h.e, text: '', words: [], ts: h.ts, te: h.te };
      segments.push(cur);
    }
    cur.words.push({ w: h.w, startMs: h.s, endMs: h.e });
    cur.endMs = Math.max(cur.endMs, h.e);
    cur.ts = Math.min(cur.ts, h.ts);
    cur.te = Math.max(cur.te, h.te);
  }
  const atoms: number[][] = [];
  const out: TxSegment[] = segments.map((s) => {
    if (o.vadBiasMs !== undefined) {
      atoms.push([s.ts, s.te]);
      // the recogniser puts the chunk's first word at the padded chunk start
      const w0 = s.words[0]!;
      s.words[0] = { ...w0, startMs: Math.max(0, Math.min(w0.startMs, s.ts) - o.vadBiasMs) };
      s.startMs = s.words[0].startMs;
    }
    const text = s.words.map((w) => w.w).join(' ');
    return o.segmentsOnly ? { startMs: s.startMs, endMs: s.endMs, text } : { startMs: s.startMs, endMs: s.endMs, text, words: s.words };
  });
  const tx: TranscriptIn = { version: 1, model: 'sim', track, audioSec: durMs / 1000, wordTimes: !o.segmentsOnly, segments: out };
  if (o.vadBiasMs !== undefined) tx.vad = { atomsMs: atoms };
  return tx;
}

/** One track per chapter, with optional intro, outro and a credits track. */
export function chapterPlan(chapters: readonly SimChapter[], o: { skip?: Array<[number, number]>; skipChapters?: number[]; intro?: string[]; outro?: string[]; credits?: string[] } = {}): PlanTrack[] {
  const out: PlanTrack[] = [];
  chapters.forEach((c, x) => {
    if (o.skipChapters && o.skipChapters.includes(x)) return;
    const part: Part = o.skip ? { text: [c.first, c.last], skip: o.skip } : { text: [c.first, c.last] };
    out.push({ id: `ch${String(x + 1).padStart(2, '0')}`, title: c.title, parts: [part] });
  });
  if (o.intro) out[0]!.parts.unshift({ foreign: o.intro });
  if (o.outro) out[out.length - 1]!.parts.push({ foreign: o.outro });
  if (o.credits) out.push({ id: 'credits', title: 'Credits', parts: [{ foreign: o.credits }] });
  return out;
}

/**
 * Join the tracks of a narration into one track (one audiobook file), times moved by each
 * track's start.
 */
export function joinTracks(nar: Narration, id = 'book'): Narration {
  const segments: TxSegment[] = [], atoms: number[][] = [];
  const truth = new Map<number, Truth>();
  let base = 0;
  nar.tracks.forEach((tr, x) => {
    const tx = nar.transcripts[x]!;
    for (const s of tx.segments) {
      const seg: TxSegment = { startMs: s.startMs + base, endMs: s.endMs + base, text: s.text };
      if (s.words) seg.words = s.words.map((w) => ({ ...w, startMs: w.startMs + base, endMs: w.endMs + base }));
      segments.push(seg);
    }
    for (const a of tx.vad?.atomsMs ?? []) atoms.push([a[0]! + base, a[1]! + base]);
    for (const [s, v] of nar.truth) if (v.track === tr.id) truth.set(s, { track: id, startMs: v.startMs + base, endMs: v.endMs + base });
    base += (tr.durationSec ?? 0) * 1000;
  });
  const tx: TranscriptIn = { version: 1, model: 'sim', track: id, audioSec: base / 1000, wordTimes: nar.transcripts.some((t) => t.wordTimes), segments };
  if (atoms.length) tx.vad = { atomsMs: atoms };
  return { tracks: [{ id, durationSec: base / 1000 }], transcripts: [tx], truth };
}

/**
 * Cut the tracks of a narration into new tracks of about `everySec` seconds at word
 * boundaries (mid-sentence when that is where the time falls).
 */
export function recut(nar: Narration, everySec: number): Narration {
  const one = joinTracks(nar);
  const words = one.transcripts[0]!.segments.flatMap((s) => s.words ?? []);
  const total = (one.tracks[0]!.durationSec ?? 0) * 1000, every = everySec * 1000;
  const tracks: TrackIn[] = [], transcripts: TranscriptIn[] = [], truth = new Map<number, Truth>();
  for (let c = 0, from = 0; from < total; c++) {
    let to = Math.min(total, from + every);
    const inside = words.filter((w) => w.startMs >= from && w.startMs < to);
    if (to < total && inside.length) to = inside[inside.length - 1]!.endMs + 10;
    const id = `p${String(c + 1).padStart(2, '0')}`;
    const heard = inside.map((w) => ({ w: w.w, s: w.startMs - from, e: w.endMs - from, ts: w.startMs - from, te: w.endMs - from }));
    tracks.push({ id, title: `Part ${c + 1}`, durationSec: (to - from) / 1000 });
    transcripts.push(toTranscript(id, heard, to - from, {}));
    for (const [s, v] of one.truth) if (v.startMs >= from && v.startMs < to) truth.set(s, { track: id, startMs: v.startMs - from, endMs: v.endMs - from });
    from = to;
  }
  return { tracks, transcripts, truth };
}

// ------------------------------------------------------------------ evaluation

export interface Evaluation {
  spoken: number;
  cued: number;
  missed: number;
  wrongTrack: number;
  /** percent of spoken sentences whose cue starts within 0.5 s / 1 s / 0.25 s of the truth */
  within05: number;
  within1: number;
  within025: number;
  medianMs: number;
  p95Ms: number;
  /** sentences that were not read, and how many of them got no cue */
  unreadTruth: number;
  unreadNoCue: number;
}

export function evaluate(res: Pick<AlignResult, 'cues'>, truth: ReadonlyMap<number, Truth>, book: SimBook, lang: Lang): Evaluation {
  const cueOf = new Map(res.cues.map((c) => [c.i, c]));
  const errs: number[] = [];
  let spoken = 0, missed = 0, wrongTrack = 0, unreadTruth = 0, unreadNoCue = 0;
  for (const s of book.sentences) {
    if (!normalizeText(s.text, lang).tokens.length) continue;
    const tr = truth.get(s.i), c = cueOf.get(s.i);
    if (!tr) {
      unreadTruth++;
      if (!c) unreadNoCue++;
      continue;
    }
    spoken++;
    if (!c) {
      missed++;
      continue;
    }
    if (c.track !== tr.track) {
      wrongTrack++;
      continue;
    }
    errs.push(Math.abs(c.startMs - tr.startMs));
  }
  errs.sort((a, b) => a - b);
  const q = (p: number): number => (errs.length ? errs[Math.min(errs.length - 1, Math.floor(p * errs.length))]! : NaN);
  const within = (x: number): number => +((100 * errs.filter((e) => e <= x).length) / Math.max(1, spoken)).toFixed(2);
  return { spoken, cued: errs.length, missed, wrongTrack, within05: within(500), within1: within(1000), within025: within(250), medianMs: q(0.5), p95Ms: q(0.95), unreadTruth, unreadNoCue };
}
