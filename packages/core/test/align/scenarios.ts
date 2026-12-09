// Simulated scenarios for the aligner tests: generated books narrated by the simulator,
// aligned, and scored against the simulator's truth.
import { alignBook } from '../../src/align/align.ts';
import { buildCueFile, type CueFile } from '../../src/align/cueFile.ts';
import type { Lang } from '../../src/align/normalize.ts';
import type { AlignOptions, AlignResult } from '../../src/align/types.ts';
import { chapterPlan, evaluate, foreignWords, generateBook, joinTracks, narrate, recut, rng, type Evaluation, type Narration, type NarrOpts, type SimBook } from './sim.ts';

export interface Outcome {
  res: AlignResult;
  ev: Evaluation;
  book: SimBook;
  nar: Narration;
  extra: Record<string, number>;
}

const memo = new Map<string, unknown>();
function once<T>(key: string, make: () => T): T {
  if (!memo.has(key)) memo.set(key, make());
  return memo.get(key) as T;
}

/** Book A: 14 chapters of generated English; book B: another book in the same language. */
export const bookA = (): SimBook => once('A', () => generateBook({ lang: 'en', seed: 1, vocabSeed: 7, chapters: 14, sentencesPerChapter: 40, frontMatter: 6 }));
export const bookB = (): SimBook => once('B', () => generateBook({ lang: 'en', seed: 2, vocabSeed: 7, chapters: 8, sentencesPerChapter: 40 }));
export const bookVi = (): SimBook => once('V', () => generateBook({ lang: 'vi', seed: 3, chapters: 8, sentencesPerChapter: 35, frontMatter: 2 }));
/** A longer book (36 chapters, about 18,000 words) for a recording that leaves out a long stretch. */
export const bookLong = (): SimBook => once('L', () => generateBook({ lang: 'en', seed: 21, vocabSeed: 7, chapters: 36, sentencesPerChapter: 40, frontMatter: 4 }));
/** Chapters 9 to 21 of the long book, about 6,400 words: more than maxSkipWords (5,000). */
export const LONG_SKIP = Array.from({ length: 13 }, (_, x) => 8 + x);

const WER: Omit<NarrOpts, 'seed' | 'lang'> = { wer: 0.15, nameFactor: 2, jitterMs: 60, stepMs: 80 };
const INTRO = foreignWords(91, 30);
const OUTRO = foreignWords(92, 14);
const CREDITS = foreignWords(93, 40);

function run(book: SimBook, nar: Narration, lang: Lang, o: Partial<AlignOptions> = {}): Outcome {
  const res = alignBook({ sentences: book.sentences, tracks: nar.tracks, transcripts: nar.transcripts }, o);
  return { res, ev: evaluate(res, nar.truth, book, lang), book, nar, extra: {} };
}

const longSkipNarration = (): Narration => once('nar:longskip', () => narrate(bookLong(), chapterPlan(bookLong().chapters, { skipChapters: LONG_SKIP }), { lang: 'en', ...WER, seed: 5 }));

const introNarration = (): Narration => once('nar:intro', () => narrate(bookA(), chapterPlan(bookA().chapters, { intro: INTRO, outro: OUTRO, credits: CREDITS }), { lang: 'en', ...WER, seed: 1 }));

export const scenarios: Record<string, () => Outcome> = {
  'intro+credits wer15': () => run(bookA(), introNarration(), 'en'),
  'intro+credits wer15 global chain': () => run(bookA(), introNarration(), 'en', { mode: 'global' }),
  wer30: () => run(bookA(), narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, wer: 0.3, seed: 2 }), 'en'),
  'wer30 bursty': () => run(bookA(), narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, wer: 0.3, bursty: true, seed: 3 }), 'en'),
  'skipped chapter + passage': () => {
    const A = bookA();
    const ch = A.chapters[7]!;
    const skip: [number, number] = [ch.first + 10, ch.first + 14];
    const out = run(A, narrate(A, chapterPlan(A.chapters, { skipChapters: [4], skip: [skip] }), { lang: 'en', ...WER, seed: 4 }), 'en');
    const cued = new Set(out.res.cues.map((c) => c.i));
    const sk = A.chapters[4]!;
    let skippedChapterNoCue = 0, skippedPassageNoCue = 0;
    for (let s = sk.first; s < sk.last; s++) if (!cued.has(s)) skippedChapterNoCue++;
    for (let s = skip[0]; s < skip[1]; s++) if (!cued.has(s)) skippedPassageNoCue++;
    out.extra = { skippedChapterSentences: sk.last - sk.first, skippedChapterNoCue, skippedPassageSentences: skip[1] - skip[0], skippedPassageNoCue, skippedSection: sk.section };
    return out;
  },
  'repeated refrain': () => {
    const A = bookA();
    // one sentence inserted into 8 chapters at random places
    const r = rng(5);
    const refrain = 'And so the night went on as it always had.';
    const at = new Set<number>();
    for (const c of A.chapters.slice(0, 8)) at.add(c.first + 2 + ((r() * (c.last - c.first - 4)) | 0));
    const sentences: SimBook['sentences'] = [], chapters: SimBook['chapters'] = [], refrains: number[] = [];
    for (let s = 0; s < A.chapters[0]!.first; s++) sentences.push({ ...A.sentences[s]!, i: sentences.length });
    for (const ch of A.chapters) {
      const first = sentences.length;
      for (let s = ch.first; s < ch.last; s++) {
        if (at.has(s)) {
          refrains.push(sentences.length);
          sentences.push({ ...A.sentences[s]!, i: sentences.length, cfi: `sim(r/${sentences.length})`, text: refrain });
        }
        sentences.push({ ...A.sentences[s]!, i: sentences.length, cfi: `sim(${ch.section}/${sentences.length})` });
      }
      chapters.push({ ...ch, first, last: sentences.length });
    }
    const book = { sentences, chapters };
    const nar = narrate(book, chapterPlan(chapters), { lang: 'en', ...WER, seed: 6 });
    const out = run(book, nar, 'en');
    const cueOf = new Map(out.res.cues.map((c) => [c.i, c]));
    let within1s = 0;
    for (const s of refrains) {
      const c = cueOf.get(s), t = nar.truth.get(s);
      if (c && t && c.track === t.track && Math.abs(c.startMs - t.startMs) <= 1000) within1s++;
    }
    out.extra = { refrains: refrains.length, refrainsWithin1s: within1s };
    return out;
  },
  'segment times only': () => run(bookA(), narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, segmentsOnly: true, seed: 7 }), 'en'),
  'tracks cut every 4 min': () => {
    const nar = recut(narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, seed: 8 }), 240);
    const out = run(bookA(), nar, 'en');
    out.extra = { tracks: nar.tracks.length, cuesWithCont: out.res.cues.filter((c) => c.cont).length };
    return out;
  },
  'one track for the whole book': () => run(bookA(), joinTracks(introNarration()), 'en'),
  'long stretch left out, chapter tracks': () => run(bookLong(), longSkipNarration(), 'en'),
  'long stretch left out, one track': () => run(bookLong(), joinTracks(longSkipNarration()), 'en'),
  'long stretch left out, one track, stage 1 in pieces': () => run(bookLong(), joinTracks(longSkipNarration()), 'en', { splitSec: 1200 }),
  'quick 75 s, right book': () => run(bookA(), introNarration(), 'en', { quick: true }),
  'wrong book': () => run(bookA(), narrate(bookB(), chapterPlan(bookB().chapters), { lang: 'en', ...WER, seed: 9 }), 'en'),
  'quick 75 s, wrong book': () => run(bookA(), narrate(bookB(), chapterPlan(bookB().chapters), { lang: 'en', ...WER, seed: 9 }), 'en', { quick: true }),
  'vietnamese wer15 + tone errors': () => run(bookVi(), narrate(bookVi(), chapterPlan(bookVi().chapters), { lang: 'vi', ...WER, toneErr: 0.1, seed: 10 }), 'vi'),
};

export function scenario(name: string): Outcome {
  const make = scenarios[name];
  if (!make) throw new Error(`no scenario ${name}`);
  return once(`s:${name}`, make);
}

/** A recogniser that puts each chunk's first word 250 ms early (VAD padding), with VAD atoms. */
export function biasedNarration(): Narration {
  return once('nar:bias', () => narrate(bookA(), chapterPlan(bookA().chapters), { lang: 'en', ...WER, vadBiasMs: 250, seed: 12 }));
}

export function cueFileOf(nar: Narration, o: Partial<AlignOptions> = {}): CueFile {
  return buildCueFile({ sentences: bookA().sentences, tracks: nar.tracks, transcripts: nar.transcripts }, o);
}
