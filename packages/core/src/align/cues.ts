// Stage 2b: one cue per read sentence, from the word alignment. Pure function.
//
// Start: the time of the sentence's first word when that word is matched; otherwise
// interpolated by character count between the nearest timed words around it ("interp"),
// or extrapolated back from the first timed word when the sentence opens a track ("edge").
// End: where the next sentence starts, or after the last timed word (plus the untimed
// remainder at the track's reading speed, plus a tail) when a pause, unread text or the
// end of the track follows. A sentence with no timed word between two timed words of one
// track is unread when the transcript has far fewer words and far less time there than the
// text needs. A sentence read across two tracks gets its cue in the first and a `cont` part
// in the second.
import { round2 } from './chapters.ts';
import { KIND_LOOSE, KIND_SUB } from './dp.ts';
import { F_NUM, HEADING_WORDS, normalizeText } from './normalize.ts';
import type { Book, Transcript } from './streams.ts';
import type { AudioOnlySpan, Cue, CueSource, CueStats, SentenceIn, TrackIn } from './types.ts';
import type { BookSink } from './words.ts';

export interface CueOpts {
  /**
   * Which substitution-aligned words give times (class stays interpolated): 'sandwich' only
   * when the book words on both sides are matched to the transcript words on both sides;
   * 'all' (or true) every one; 'none' (or false) none.
   */
  subTiming: 'sandwich' | 'all' | 'none' | boolean;
  /** a gap longer than this before the next sentence ends the cue early */
  pauseMs: number;
  /** added after the last timed word when the cue ends early */
  tailMs: number;
  snap: 'none' | 'segment' | 'silence';
  snapMs: number;
  /** also snap starts of anchored sentences */
  snapAll: boolean;
  /** snap 'silence' with VAD atoms: a start inside a silence moves to the next atom start when it is at most this far (0: off) */
  snapGapMs: number;
  /** silence length that counts for snap 'silence' when the transcript has no VAD atoms */
  minSilenceMs: number;
  /**
   * A sentence with no timed word gets an 'edge' cue at a track's start or end only when at
   * most this many book words separate it from the track's first / last timed word.
   */
  edgeMaxWords: number;
  minAudioOnlyMs: number;
  /** unread when transcript words < this share of the book words in the gap */
  unreadWordShare: number;
  /** ... and the time < this share of the time the text needs */
  unreadTimeShare: number;
}

type Cls = Cue['cls'];

interface Item {
  s: number;
  t: number;
  start: number;
  lastEnd: number;
  firstTimedStart: number;
  cls: Cls;
  by: CueSource;
  conf: number;
  cont: boolean;
  /** the primary item of a cont part */
  primary?: Item;
  /** set once the track's items are ordered */
  end: number;
  cue?: Cue;
}

export interface CueResult {
  cues: Cue[];
  audioOnly: AudioOnlySpan[];
  stats: CueStats;
}

export function makeCues(book: Book, sentences: readonly SentenceIn[], tracks: readonly TrackIn[], trs: ReadonlyArray<Transcript | null>, sink: BookSink, o: CueOpts): CueResult {
  const N = book.n, S = book.nSent;
  const subMode = o.subTiming === true ? 'all' : o.subTiming === false ? 'none' : o.subTiming;
  const timedArr = new Uint8Array(N);
  const good = (j: number): boolean => j >= 0 && j < N && sink.ti[j]! >= 0 && sink.kind[j]! >= KIND_LOOSE;
  for (let j = 0; j < N; j++) {
    const k = sink.kind[j]!;
    if (sink.ti[j]! < 0 || sink.track[j]! < 0) continue;
    if (k >= KIND_LOOSE) timedArr[j] = 1;
    else if (k === KIND_SUB && subMode === 'all') timedArr[j] = 1;
    else if (k === KIND_SUB && subMode === 'sandwich') {
      const i = sink.ti[j]!, t = sink.track[j]!;
      timedArr[j] = good(j - 1) && good(j + 1) && sink.track[j - 1] === t && sink.track[j + 1] === t && sink.ti[j - 1] === i - 1 && sink.ti[j + 1] === i + 1 ? 1 : 0;
    }
  }
  const prevT = new Int32Array(N), nextT = new Int32Array(N);
  for (let j = 0, last = -1; j < N; j++) {
    if (timedArr[j]) last = j;
    prevT[j] = last;
  }
  for (let j = N - 1, last = -1; j >= 0; j--) {
    if (timedArr[j]) last = j;
    nextT[j] = last;
  }
  // only called for book words aligned to a track that has a transcript
  const TR = (j: number): Transcript => trs[sink.track[j]!]!;
  const ws = (j: number): number => TR(j).start[sink.ti[j]!]!;
  const we = (j: number): number => TR(j).end[sink.ti[j]!]!;

  // reading speed per track, characters per ms
  const T = tracks.length;
  const cps = new Float64Array(T).fill(0.015);
  {
    const first = new Int32Array(T).fill(-1), last = new Int32Array(T).fill(-1);
    for (let j = 0; j < N; j++) {
      if (!timedArr[j]) continue;
      const t = sink.track[j]!;
      if (first[t]! < 0) first[t] = j;
      last[t] = j;
    }
    for (let t = 0; t < T; t++) {
      const f = first[t]!, l = last[t]!;
      if (f < 0 || l <= f) continue;
      const dt = ws(l) - ws(f);
      if (dt > 5000) cps[t] = Math.min(0.025, Math.max(0.008, (book.pos[l]! - book.pos[f]!) / dt));
    }
  }

  // transcript words that carry a book word, per track
  const used = trs.map((tr) => (tr ? new Uint8Array(tr.n) : null));
  for (let j = 0; j < N; j++) if (sink.ti[j]! >= 0 && sink.track[j]! >= 0) used[sink.track[j]!]![sink.ti[j]!] = 1;
  // transcript heading words ("chapter", "chương") that narrators add before a chapter number
  const headIds = new Set<number>();
  for (const w of HEADING_WORDS) {
    for (const tok of normalizeText(w, book.lang).tokens) {
      const id = book.vocab.map.get(tok);
      if (id !== undefined) headIds.add(id);
    }
  }
  /** sentence holds a number (a numbered heading such as "V." or "Mác 1") */
  const numbered = (s: number): boolean => {
    for (let j = book.sentFirst[s]!; j < book.sentFirst[s]! + book.sentLen[s]!; j++) if (book.flags[j]! & F_NUM) return true;
    return false;
  };
  /** room in ms for `chars` of text: twice its reading time plus one pause (headings are followed by one) */
  const room = (t: number, chars: number): number => (2 * chars) / cps[t]! + o.pauseMs + 400;
  /**
   * Unaligned transcript words just before word iq of track t that can carry `chars` of
   * book text: walking back, every word is unaligned, starts within room() of word iq, has
   * no pause over pauseMs after it inside the group, and there are at most maxWords (the
   * untimed book words: en-pd ch05 read "Chapter Five. In the Golden Age" as "chapter vin
   * the golden age", and "vin" must stay with "In the Golden Age").
   * A heading word ("chapter", "chương") is claimed only for a numbered sentence, without
   * counting; any other sentence stops at one.
   * @returns index of the earliest word, or -1
   */
  const claimBack = (t: number, iq: number, chars: number, maxWords: number, num: boolean): number => {
    const tr = trs[t]!, u = used[t]!;
    const lim = (iq < tr.n ? tr.start[iq]! : tr.durationMs) - room(t, chars);
    let first = -1, n = 0;
    for (let i = iq - 1; i >= 0; i--) {
      if (u[i] || tr.start[i]! < lim) break;
      if (first >= 0 && tr.start[first]! - tr.end[i]! > o.pauseMs) break;
      const hw = headIds.has(tr.ids[i]!);
      if (hw && !num) break;
      if (!hw && n >= maxWords) break;
      if (!hw) n++;
      first = i;
    }
    return first;
  };
  /** The same forward from word ip. @returns index of the last word, or -1 */
  const claimFwd = (t: number, ip: number, chars: number, maxWords: number, num: boolean): number => {
    const tr = trs[t]!, u = used[t]!;
    const lim = (ip >= 0 ? tr.end[ip]! : 0) + room(t, chars);
    let last = -1, n = 0;
    for (let i = ip + 1; i < tr.n; i++) {
      if (u[i] || tr.start[i]! > lim) break;
      if (last >= 0 && tr.start[i]! - tr.end[last]! > o.pauseMs) break;
      const hw = headIds.has(tr.ids[i]!);
      if (hw && !num) break;
      if (!hw && n >= maxWords) break;
      if (!hw) n++;
      last = i;
    }
    return last;
  };
  /** book words of sentence s that resemble a transcript word in [i0, i1] of track t */
  const resemble = (s: number, t: number, i0: number, i1: number): number => {
    const tr = trs[t]!;
    let n = 0;
    for (let j = book.sentFirst[s]!; j < book.sentFirst[s]! + book.sentLen[s]!; j++) {
      const bw = book.words[j]!;
      for (let i = i0; i <= i1; i++) {
        const tw = tr.words[i]!;
        if (tr.ids[i] === book.ids[j] || tr.foldIds[i] === book.foldIds[j] || (bw.length >= 4 && tw.length >= 4 && bw.slice(0, 3) === tw.slice(0, 3))) {
          n++;
          break;
        }
      }
    }
    return n;
  };
  /**
   * edge cues need heard words, and for a sentence over 3 words a quarter of its words must
   * resemble them (en-pd ch17: "thank you for listening" had given a cue to the Gutenberg
   * footer sentence after the last chapter)
   */
  const edgeOk = (s: number, t: number, i0: number, i1: number): boolean => {
    const len = book.sentLen[s]!;
    return i1 - i0 + 1 >= Math.max(1, 0.3 * len) && (len <= 3 || resemble(s, t, i0, i1) >= Math.max(1, Math.ceil(0.25 * len)));
  };

  /**
   * Start of a sentence that opens a track's aligned text and has a timed word q but an
   * untimed first word: the earliest unaligned transcript word that claimBack gives, else
   * back from q by `chars` at the track's speed, not before the transcript word ahead of q.
   * @param words book words before q
   */
  const edgeBack = (q: number, chars: number, words: number): number => {
    const t = sink.track[q]!, tr = TR(q), iq = sink.ti[q]!, tq = tr.start[iq]!;
    const f = claimBack(t, iq, chars, Math.max(1, words), numbered(book.sent[q]!));
    if (f >= 0) return tr.start[f]!;
    const est = tq - chars / cps[t]!;
    return Math.max(0, iq > 0 ? Math.max(est, tr.end[iq - 1]!) : est);
  };

  const items: Item[][] = Array.from({ length: T }, () => []);
  const primaries: Item[] = [];
  let unread = 0, uncovered = 0, emptySent = 0;
  for (let s = 0; s < S; s++) {
    const len = book.sentLen[s]!;
    if (len === 0) {
      emptySent++;
      continue;
    }
    const a = book.sentFirst[s]!, z = a + len - 1;
    let matched = 0;
    for (let j = a; j <= z; j++) if (sink.ti[j]! >= 0 && sink.kind[j]! >= KIND_LOOSE) matched++;
    const conf = matched / len;
    const q = nextT[a]!;
    if (q >= 0 && q <= z) {
      // the sentence has timed words; its primary track is the track of the first one
      const t = sink.track[q]!;
      let start: number, by: CueSource, cls: Cls;
      if (q === a) {
        start = ws(a);
        by = sink.kind[a]! >= KIND_LOOSE ? 'match' : 'sub';
        cls = by === 'match' ? 'anchored' : 'interpolated';
      } else {
        const p = a > 0 ? prevT[a - 1]! : -1;
        cls = 'interpolated';
        if (p >= 0 && sink.track[p] === t) {
          const tp = we(p), tq = ws(q);
          const f = (book.pos[a]! - book.posEnd[p]!) / Math.max(1, book.pos[q]! - book.posEnd[p]!);
          start = tp + Math.min(1, Math.max(0, f)) * Math.max(0, tq - tp);
          by = 'interp';
        } else {
          start = edgeBack(q, book.pos[q]! - book.pos[a]!, q - a);
          by = 'edge';
        }
      }
      // last timed word of this track inside the sentence, and parts in other tracks
      let lastT = q;
      const other = new Map<number, { first: number; last: number }>();
      for (let j = q; j <= z; j++) {
        if (!timedArr[j]) continue;
        const u = sink.track[j]!;
        if (u === t) lastT = j;
        else {
          const o2 = other.get(u);
          if (o2) o2.last = j;
          else other.set(u, { first: j, last: j });
        }
      }
      const restChars = Math.max(0, book.sentPosEnd[s]! - book.posEnd[lastT]!);
      const lastEnd = we(lastT) + (other.size ? 0 : restChars / cps[t]!);
      const it: Item = { s, t, start, lastEnd, firstTimedStart: ws(q), cls, by, conf, cont: false, end: 0 };
      items[t]!.push(it);
      primaries.push(it);
      for (const [u, r] of other) {
        const rc = Math.max(0, book.sentPosEnd[s]! - book.posEnd[r.last]!);
        const ci: Item = { s, t: u, start: ws(r.first), lastEnd: we(r.last) + rc / cps[u]!, firstTimedStart: ws(r.first), cls: it.cls, by: it.by, conf, cont: true, primary: it, end: 0 };
        items[u]!.push(ci);
      }
      continue;
    }
    // no timed word in the sentence
    const p = a > 0 ? prevT[a - 1]! : -1;
    if (p >= 0 && q >= 0 && sink.track[p] === sink.track[q]) {
      const t = sink.track[p]!;
      const B = q - p - 1, Tw = sink.ti[q]! - sink.ti[p]! - 1;
      const tp = we(p), tq = ws(q);
      const need = (book.pos[q]! - book.posEnd[p]!) / cps[t]!;
      if (Tw < o.unreadWordShare * B && tq - tp < o.unreadTimeShare * need) {
        unread++;
        continue;
      }
      const span = Math.max(1, book.pos[q]! - book.posEnd[p]!);
      const f0 = (book.pos[a]! - book.posEnd[p]!) / span, f1 = (book.sentPosEnd[s]! - book.posEnd[p]!) / span;
      const start = tp + Math.min(1, Math.max(0, f0)) * Math.max(0, tq - tp);
      const lastEnd = tp + Math.min(1, Math.max(0, f1)) * Math.max(0, tq - tp);
      const it: Item = { s, t, start, lastEnd, firstTimedStart: tq, cls: 'interpolated', by: 'interp', conf, cont: false, end: 0 };
      items[t]!.push(it);
      primaries.push(it);
      continue;
    }
    // between tracks, or outside every track: a cue only with transcript words to carry it,
    // only for short text next to a timed word of the same spine section, nearer side first
    const sec = book.sentSection[s]!;
    let head: Item | null = null;
    let tail: Item | null = null;
    let headDist = Infinity, tailDist = Infinity;
    const chars = book.sentPosEnd[s]! - book.sentPos[s]!;
    if (q >= 0 && book.sentSection[book.sent[q]!] === sec && q - z - 1 <= o.edgeMaxWords) {
      // opening a track whose first timed word is q; untimed words of q's own sentence
      // before q claim the transcript words nearest to q first
      const t = sink.track[q]!, tr = TR(q), iq = sink.ti[q]!;
      const aq = book.sentFirst[book.sent[q]!]!;
      let top = iq;
      if (q > aq) {
        const f = claimBack(t, iq, book.pos[q]! - book.pos[aq]!, q - aq, numbered(book.sent[q]!));
        if (f >= 0) top = f;
      }
      const f = top > 0 ? claimBack(t, top, chars, len, numbered(s)) : -1;
      if (f >= 0 && edgeOk(s, t, f, top - 1)) {
        const start = tr.start[f]!;
        head = { s, t, start, lastEnd: Math.max(start + 1, tr.end[top - 1]!), firstTimedStart: tr.start[iq]!, cls: 'interpolated', by: 'edge', conf, cont: false, end: 0 };
        headDist = q - z - 1;
      }
    }
    if (p >= 0 && book.sentSection[book.sent[p]!] === sec && a - p - 1 <= o.edgeMaxWords) {
      // closing a track whose last timed word is p; the untimed rest of p's sentence claims
      // the transcript words nearest to p first
      const t = sink.track[p]!, tr = TR(p), ip = sink.ti[p]!;
      const sp = book.sent[p]!, zp = book.sentFirst[sp]! + book.sentLen[sp]! - 1;
      let bottom = ip;
      if (zp > p && sp !== s) {
        const f = claimFwd(t, ip, book.sentPosEnd[sp]! - book.posEnd[p]!, zp - p, numbered(sp));
        if (f >= 0) bottom = f;
      }
      const f = bottom + 1 < tr.n ? claimFwd(t, bottom, chars, len, numbered(s)) : -1;
      if (f > bottom && edgeOk(s, t, bottom + 1, f)) {
        const start = tr.start[bottom + 1]!;
        tail = { s, t, start, lastEnd: Math.max(start + 1, tr.end[f]!), firstTimedStart: start, cls: 'interpolated', by: 'edge', conf, cont: false, end: 0 };
        tailDist = a - p - 1;
      }
    }
    const pick = head && (!tail || headDist < tailDist) ? head : tail;
    if (pick) {
      items[pick.t]!.push(pick);
      primaries.push(pick);
    } else uncovered++;
  }

  // per track: order, optional snapping, monotone starts, ends
  let nonMonotone = 0, snapped = 0;
  for (let t = 0; t < T; t++) {
    const L = items[t]!;
    if (!L.length) continue;
    L.sort((x, y) => x.s - y.s || (x.cont === y.cont ? 0 : x.cont ? -1 : 1));
    // only tracks with a transcript carry items
    const tr = trs[t]!;
    if (o.snap !== 'none') {
      const cand = snapCandidates(tr, o);
      const atoms = o.snap === 'silence' && o.snapGapMs > 0 && tr.atoms && tr.atoms.length ? tr.atoms : null;
      for (let x = 0; x < L.length; x++) {
        const it = L[x]!;
        if (it.by === 'match' && !o.snapAll) continue;
        if (atoms) {
          // a start inside a VAD silence moves forward to where speech resumes (guilt ch18:
          // zipformer-small put a sentence's first word 530 ms before the speech onset,
          // beyond the reach of the nearest-onset rule)
          // Not when two or more words start in the "silence" more than 150 ms before the
          // onset: then the VAD missed soft speech (guilt ch27, parakeet: a sentence's first words lay
          // 0.4 to 0.7 s before the atom, and the word times were the right ones).
          const k = atomAfter(atoms, it.start);
          if (k >= 0 && atoms[k]![0]! > it.start && wordsIn(tr, it.start, atoms[k]![0]! - 150) < 2) {
            const v = atoms[k]![0]!;
            const lo = x > 0 ? L[x - 1]!.start + 1 : 0;
            let hi = x + 1 < L.length ? L[x + 1]!.start - 1 : Infinity;
            if (it.by !== 'match' && it.by !== 'sub') hi = Math.min(hi, Math.max(it.start, it.firstTimedStart));
            if (v - it.start <= o.snapGapMs && v >= lo && v <= hi) {
              it.start = v;
              snapped++;
              continue;
            }
          }
        }
        const c = nearest(cand, it.start);
        if (c < 0 || Math.abs(cand[c]! - it.start) > o.snapMs) continue;
        const lo = x > 0 ? L[x - 1]!.start + 1 : 0;
        const hi = it.by === 'match' || it.by === 'sub' ? it.start + o.snapMs : it.firstTimedStart;
        const v = cand[c]!;
        if (v >= lo && v <= hi) {
          it.start = v;
          snapped++;
        }
      }
    }
    for (let x = 1; x < L.length; x++) {
      if (L[x]!.start < L[x - 1]!.start) {
        L[x]!.start = L[x - 1]!.start;
        nonMonotone++;
      }
    }
    const dSec = tracks[t]!.durationSec;
    const durMs = tr.durationMs || (dSec ? dSec * 1000 : Infinity);
    for (let x = 0; x < L.length; x++) {
      const it = L[x]!, nx = x + 1 < L.length ? L[x + 1]! : null;
      let end: number;
      // the next sentence follows directly when every sentence in between has no words
      let direct = false;
      if (nx && !it.cont && !nx.cont) {
        direct = true;
        for (let s = it.s + 1; s < nx.s; s++) {
          if (book.sentLen[s]! > 0) {
            direct = false;
            break;
          }
        }
      }
      if (nx && direct && nx.start - it.lastEnd <= o.pauseMs) end = nx.start;
      else end = it.lastEnd + o.tailMs;
      if (nx) end = Math.min(end, nx.start);
      end = Math.min(end, durMs);
      if (end <= it.start) end = Math.min(durMs, it.start + 1);
      it.end = end;
    }
  }

  const cues: Cue[] = [];
  const byCount: Record<CueSource, number> = { match: 0, sub: 0, interp: 0, edge: 0 };
  let anchored = 0, interpolated = 0, confSum = 0, withCont = 0;
  for (const it of primaries) {
    const sen = sentences[it.s]!;
    const c: Cue = {
      i: sen.i, cfi: sen.cfi, track: tracks[it.t]!.id,
      startMs: Math.round(it.start), endMs: Math.round(it.end), cls: it.cls, conf: Math.round(it.conf * 100) / 100, by: it.by,
    };
    cues.push(c);
    it.cue = c;
    byCount[it.by]++;
    if (it.cls === 'anchored') anchored++;
    else interpolated++;
    confSum += it.conf;
  }
  for (let t = 0; t < T; t++) {
    for (const it of items[t]!) {
      if (!it.cont) continue;
      const c = it.primary!.cue!;
      if (!c.cont) {
        c.cont = { track: tracks[t]!.id, startMs: Math.round(it.start), endMs: Math.round(it.end) };
        withCont++;
      }
    }
  }

  // audio with no text
  const audioOnly: AudioOnlySpan[] = [];
  let audioOnlyMs = 0;
  for (let t = 0; t < T; t++) {
    const tr = trs[t];
    if (!tr) continue;
    const durMs = tr.durationMs || (tracks[t]!.durationSec || 0) * 1000;
    const iv = items[t]!.map((it): [number, number] => [it.start, it.end]).sort((x, y) => x[0] - y[0]);
    let cur = 0;
    // the word starts sorted once, so a span's word count is two binary searches (a sorted
    // copy: the transcript keeps segment order, which need not be time order)
    let starts: Float64Array | null = null;
    const emit = (a: number, b: number): void => {
      if (b - a < o.minAudioOnlyMs) return;
      if (!starts) starts = tr.start.slice().sort();
      const words = lowerBound(starts, b) - lowerBound(starts, a);
      audioOnly.push({ track: tracks[t]!.id, startMs: Math.round(a), endMs: Math.round(b), words });
      audioOnlyMs += b - a;
    };
    for (const [a, b] of iv) {
      if (a > cur) emit(cur, a);
      cur = Math.max(cur, b);
    }
    if (durMs > cur) emit(cur, durMs);
  }

  const n = cues.length;
  return {
    cues, audioOnly,
    stats: {
      sentences: S, sentencesWithWords: S - emptySent, cues: n, anchored, interpolated,
      anchoredPct: n ? round2((100 * anchored) / n) : 0,
      by: byCount, unreadInSpan: unread, notCovered: uncovered, withCont,
      meanConf: n ? round2(confSum / n) : 0, nonMonotoneFixed: nonMonotone, snapped,
      audioOnlySpans: audioOnly.length, audioOnlySec: round2(audioOnlyMs / 1000),
    },
  };
}

/** Times a start may snap to: segment starts, or speech onsets after a silence. */
export function snapCandidates(tr: Transcript, o: Pick<CueOpts, 'snap' | 'minSilenceMs'>): number[] {
  if (o.snap === 'segment') return tr.segStarts.slice().sort((a, b) => a - b);
  if (tr.atoms && tr.atoms.length) return tr.atoms.map((a) => a[0]!);
  const out: number[] = [];
  for (let i = 0; i < tr.n; i++) if (i === 0 || tr.start[i]! - tr.end[i - 1]! >= o.minSilenceMs) out.push(tr.start[i]!);
  return out;
}

/** @param arr sorted @returns index of the first value >= v (arr.length if none) */
function lowerBound(arr: ArrayLike<number>, v: number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** transcript words that start in [a, b) */
function wordsIn(tr: Transcript, a: number, b: number): number {
  let n = 0;
  for (let i = lowerBound(tr.start, a); i < tr.n && tr.start[i]! < b; i++) n++;
  return n;
}

/** @param atoms sorted [startMs, endMs] @returns first atom that ends after v, -1 if none */
function atomAfter(atoms: readonly number[][], v: number): number {
  let lo = 0, hi = atoms.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (atoms[mid]![1]! <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo < atoms.length ? lo : -1;
}

/** @param arr sorted @returns index of the nearest value, -1 if empty */
function nearest(arr: readonly number[], v: number): number {
  if (!arr.length) return -1;
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(arr[lo - 1]! - v) <= Math.abs(arr[lo]! - v)) return lo - 1;
  return lo;
}
