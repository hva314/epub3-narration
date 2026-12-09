// Small hand-timed fixtures for the cue tests: generated sentences read word by word at a
// fixed pace, one VAD speech atom per sentence.
import { normalizeText } from '../../src/align/normalize.ts';
import type { SentenceIn, TranscriptIn, TxWord } from '../../src/align/types.ts';
import { generateBook } from './sim.ts';

/** `n` generated English sentences of 3 words or more, as one section with cfi `f(x)`. */
export function sentencesOf(n: number, seed = 31): { sents: SentenceIn[]; sentWords: string[][] } {
  const book = generateBook({ lang: 'en', seed, vocabSeed: 7, chapters: Math.ceil(n / 30) + 1, sentencesPerChapter: 40, frontMatter: 0 });
  const sents = book.sentences
    .filter((s) => s.section > 0 && normalizeText(s.text, 'en').tokens.length >= 3)
    .slice(0, n)
    .map((s, x): SentenceIn => ({ i: x, section: 1, cfi: `f(${x})`, text: s.text, chapter: 'Chapter 1' }));
  return { sents, sentWords: sents.map((s) => normalizeText(s.text, 'en').tokens) };
}

export interface ReadAloud {
  groups: TxWord[][];
  atoms: number[][];
  /** time after the last sentence */
  t: number;
}

/** Reads the sentences from t0: 300 ms per word, 120 ms between words, 700 ms between sentences. */
export function readAloud(sentWords: readonly string[][], t0 = 3000): ReadAloud {
  let t = t0;
  const groups: TxWord[][] = [], atoms: number[][] = [];
  for (const ws of sentWords) {
    const g = ws.map((w) => {
      const x = { w, startMs: t, endMs: t + 300 };
      t += 420;
      return x;
    });
    atoms.push([g[0]!.startMs, g[g.length - 1]!.endMs]);
    groups.push(g);
    t += 700;
  }
  return { groups, atoms, t };
}

/** One transcript segment holding all the words, with the given VAD atoms. */
export function txOf(groups: readonly TxWord[][], atoms: number[][] | null, track = 'ch01'): TranscriptIn {
  const words = groups.flat();
  const tx: TranscriptIn = { track, wordTimes: true, segments: [{ startMs: words[0]!.startMs, endMs: words[words.length - 1]!.endMs, text: '', words }] };
  if (atoms) tx.vad = { atomsMs: atoms };
  return tx;
}

/** Words at a fixed pace from t0 (300 ms each, 420 ms apart). */
export function spoken(words: readonly string[], t0: number): TxWord[] {
  return words.map((w, x) => ({ w, startMs: t0 + x * 420, endMs: t0 + x * 420 + 300 }));
}
