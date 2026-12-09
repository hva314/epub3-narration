// A running check, while the audio is still being converted, of how much of the converted
// text is in the book. Uses the aligner's own normalisation and its anchors: word 5-grams
// that occur once in the book and match exactly. Fed piece by piece as the transcript
// grows; a wrong audiobook shows up as almost no words in the book.
import { DEFAULTS } from './align.ts';
import { gramKeys, uniqueIndex } from './ngram.ts';
import { guessLang, type Lang } from './normalize.ts';
import { buildBook, buildTranscript, createVocab, type Book, type Vocab } from './streams.ts';
import type { SentenceIn, TxSegment } from './types.ts';

export type LiveVerdict = 'early' | 'match' | 'unsure' | 'wrong';

export interface LiveReport {
  /** Transcript words so far. */
  words: number;
  /** Of those, words inside a gram that is unique in the book and matches it exactly. */
  inBook: number;
  /** Book sentences holding a matched word. */
  sentencesFound: number;
  /** Sentences in the book. */
  sentences: number;
  verdict: LiveVerdict;
}

export interface LiveOptions {
  lang: 'auto' | Lang;
  /** Gram length (the aligner's stage 1 uses the same). */
  k: number;
  /** No verdict before this many transcript words. */
  minWords: number;
  /** In-book share at or above which the audio matches the book. */
  matchShare: number;
  /** In-book share below which the audio does not seem to be this book. */
  wrongShare: number;
}

export const LIVE_DEFAULTS: Readonly<LiveOptions> = Object.freeze({
  lang: 'auto',
  k: DEFAULTS.k1,
  minWords: 400,
  matchShare: 0.3,
  wrongShare: 0.05,
});

interface TrackCount {
  words: number;
  inBook: number;
  /** Sentences this track marked found. */
  sentences: Set<number>;
}

/** The last k - 1 words of a piece, so a gram can span two batches. */
interface Carry {
  track: number;
  ids: number[];
  covered: boolean[];
}

export class LiveMatch {
  private readonly o: LiveOptions;
  private readonly lang: Lang;
  private readonly vocab: Vocab = createVocab();
  private readonly book: Book;
  private readonly uniq: Map<number, number>;
  /** Tracks that marked each sentence found. */
  private readonly found: Int32Array;
  private readonly tracks = new Map<number, TrackCount>();
  private readonly carries = new Map<string, Carry>();
  private foundCount = 0;
  private words = 0;
  private inBook = 0;

  constructor(sentences: readonly SentenceIn[], options: Partial<LiveOptions> = {}) {
    this.o = { ...LIVE_DEFAULTS, ...options };
    this.lang = this.o.lang === 'auto' ? guessLang(sentences.slice(0, 3000).map((s) => s.text || '')) : this.o.lang;
    this.book = buildBook(sentences, { lang: this.lang, vocab: this.vocab });
    this.uniq = uniqueIndex(gramKeys(this.book.ids, 0, this.book.n, this.o.k));
    this.found = new Int32Array(this.book.nSent);
  }

  /**
   * Adds the next segments of one piece of a track, in order. `piece` names a stretch of the
   * track converted on its own ("<track>.<fromMs>"); pieces of one track may grow side by side.
   */
  add(track: number, piece: string, segments: readonly TxSegment[]): void {
    if (segments.length === 0) return;
    const tr = buildTranscript({ track: String(track), segments: [...segments] }, { lang: this.lang, vocab: this.vocab });
    if (tr.n === 0) return;
    const count = this.countOf(track);
    let carry = this.carries.get(piece);
    if (!carry || carry.track !== track) {
      carry = { track, ids: [], covered: [] };
      this.carries.set(piece, carry);
    }
    const ids = Int32Array.from([...carry.ids, ...tr.ids]);
    const covered = [...carry.covered, ...new Array<boolean>(tr.n).fill(false)];
    const k = this.o.k;
    const keys = gramKeys(ids, 0, ids.length, k);
    const bIds = this.book.ids;
    for (let x = 0; x < keys.length; x++) {
      const y = this.uniq.get(keys[x]!);
      if (y === undefined || y < 0) continue;
      let same = true;
      for (let z = 0; z < k; z++) {
        if (ids[x + z] !== bIds[y + z]) {
          same = false;
          break;
        }
      }
      if (!same) continue;
      for (let z = 0; z < k; z++) {
        if (!covered[x + z]) {
          covered[x + z] = true;
          count.inBook++;
          this.inBook++;
        }
        this.mark(count, this.book.sent[y + z]!);
      }
    }
    count.words += tr.n;
    this.words += tr.n;
    const keep = Math.min(k - 1, ids.length);
    carry.ids = Array.from(ids.subarray(ids.length - keep));
    carry.covered = covered.slice(covered.length - keep);
  }

  /** Forgets everything one track added (its text is about to be read again as a whole). */
  resetTrack(track: number): void {
    const count = this.tracks.get(track);
    if (count) {
      this.words -= count.words;
      this.inBook -= count.inBook;
      for (const s of count.sentences) {
        if (--this.found[s]! === 0) this.foundCount--;
      }
      this.tracks.delete(track);
    }
    for (const [piece, carry] of this.carries) if (carry.track === track) this.carries.delete(piece);
  }

  report(): LiveReport {
    return {
      words: this.words,
      inBook: this.inBook,
      sentencesFound: this.foundCount,
      sentences: this.book.nSent,
      verdict: this.verdict(),
    };
  }

  private verdict(): LiveVerdict {
    if (this.words < this.o.minWords) return 'early';
    const share = this.inBook / this.words;
    if (share >= this.o.matchShare) return 'match';
    return share < this.o.wrongShare ? 'wrong' : 'unsure';
  }

  private countOf(track: number): TrackCount {
    let count = this.tracks.get(track);
    if (!count) {
      count = { words: 0, inBook: 0, sentences: new Set() };
      this.tracks.set(track, count);
    }
    return count;
  }

  private mark(count: TrackCount, s: number): void {
    if (count.sentences.has(s)) return;
    count.sentences.add(s);
    if (this.found[s]!++ === 0) this.foundCount++;
  }
}
