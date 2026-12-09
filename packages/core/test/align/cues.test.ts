import { describe, expect, it } from 'vitest';
import { alignBook } from '../../src/align/align.ts';
import type { AlignOptions, Cue, FullStats, SentenceIn, TranscriptIn, TxWord } from '../../src/align/types.ts';
import { readAloud, sentencesOf, spoken, txOf } from './fixtures.ts';

const byI = (cues: readonly Cue[]): Map<number, Cue> => new Map(cues.map((c) => [c.i, c]));
const full = (s: unknown): FullStats => s as FullStats;

function alignOne(sentences: readonly SentenceIn[], tx: TranscriptIn, durationSec: number, o: Partial<AlignOptions> = {}) {
  return alignBook({ sentences, tracks: [{ id: 'ch01', durationSec }], transcripts: [tx] }, o);
}

describe('cue starts', () => {
  it('a heading followed by a pause is placed at the heard word; an unread closing sentence gets no cue', () => {
    const { sents, sentWords } = sentencesOf(40);
    const book: SentenceIn[] = [
      { i: 0, section: 1, cfi: 'h', text: 'Epilogue' },
      ...sents.map((s, x) => ({ ...s, i: x + 1 })),
      { i: 41, section: 1, cfi: 'z', text: 'Later printings may correct small errors that were found in this one.' },
    ];
    // "chapter seventeen" is the narrator's own heading; the book's heading is misheard
    const pre = [{ w: 'chapter', startMs: 1000, endMs: 1400 }, { w: 'seventeen', startMs: 1500, endMs: 2100 }, { w: 'epiloge', startMs: 2600, endMs: 3200 }];
    const { groups, atoms, t } = readAloud(sentWords, 5200); // 2 s pause after the heading
    const post = spoken(['end', 'of', 'the', 'recording', 'thank', 'you', 'for', 'listening'], t + 500);
    const tx = txOf([pre, ...groups, post], [[1000, 3200], ...atoms, [post[0]!.startMs, post[post.length - 1]!.endMs]]);
    const res = alignOne(book, tx, t / 1000 + 10);
    const cue = byI(res.cues);
    expect(res.chapterMap[0]!.status).toBe('matched');
    expect(cue.get(0)).toMatchObject({ startMs: 2600, by: 'edge', cls: 'interpolated' });
    expect(cue.has(41)).toBe(false);
    expect(cue.get(1)).toMatchObject({ startMs: 5200, by: 'match', cls: 'anchored' });
  });

  it('snap silence: a start inside a VAD silence moves to the onset, unless several words sit there', () => {
    const { sents, sentWords } = sentencesOf(40, 32);
    const { groups, atoms, t } = readAloud(sentWords);
    // sentence 10: first word 530 ms early, inside the silence (zipformer-small, guilt ch18)
    const g10 = groups[10]!;
    g10[0] = { ...g10[0]!, startMs: g10[0]!.startMs - 530 };
    // sentence 20: first three words early (the VAD missed soft speech; parakeet, guilt ch27)
    const g20 = groups[20]!;
    for (let x = 0; x < 3; x++) g20[x] = { ...g20[x]!, startMs: g20[x]!.startMs - 700 + x * 50, endMs: g20[x]!.endMs - 700 + x * 50 };
    const tx = txOf(groups, atoms);
    const run = (o: Partial<AlignOptions>) => byI(alignOne(sents, tx, t / 1000 + 5, o).cues);
    const plain = run({}), snapped = run({ snap: 'silence', snapAll: true }), off = run({ snap: 'silence', snapAll: true, snapGapMs: 0 });
    expect(plain.get(10)!.startMs).toBe(atoms[10]![0]! - 530);
    expect(snapped.get(10)!.startMs).toBe(atoms[10]![0]!);
    expect(off.get(10)!.startMs).toBe(atoms[10]![0]! - 530); // beyond snapMs for the nearest-onset rule
    expect(snapped.get(20)!.startMs).toBe(plain.get(20)!.startMs);
    // anchored starts move only with snapAll
    expect(run({ snap: 'silence' }).get(10)!.startMs).toBe(atoms[10]![0]! - 530);
  });

  it('snap silence without VAD atoms moves a start to a word after a pause; snap segment to a segment start', () => {
    const { sents, sentWords } = sentencesOf(30, 33);
    const { groups, t } = readAloud(sentWords);
    // sentence 12 starts 200 ms after the segment (the recogniser's first word is late)
    const segments = groups.map((g, x) => ({ startMs: g[0]!.startMs - (x === 12 ? 200 : 0), endMs: g[g.length - 1]!.endMs, text: '', words: g }));
    const tx: TranscriptIn = { track: 'ch01', segments };
    const seg = byI(alignOne(sents, tx, t / 1000 + 2, { snap: 'segment', snapAll: true }).cues);
    expect(seg.get(12)!.startMs).toBe(groups[12]![0]!.startMs - 200);
    // no atoms: the onsets are words after a gap of minSilenceMs; sentence 12's start is one
    const sil = byI(alignOne(sents, tx, t / 1000 + 2, { snap: 'silence', snapAll: true }).cues);
    expect(sil.get(12)!.startMs).toBe(groups[12]![0]!.startMs);
    // with no gap long enough, only the transcript's first word is an onset (sentence 0 snaps onto itself)
    expect(full(alignOne(sents, tx, t / 1000 + 2, { snap: 'silence', snapAll: true, minSilenceMs: 5000 }).stats).snapped).toBe(1);
  });

  it('a start with unmatched first words is interpolated between the timed words around it', () => {
    const { sents, sentWords } = sentencesOf(30, 34);
    const { groups, t } = readAloud(sentWords);
    // the first two words of sentence 8 misheard as words not in the book
    const g = groups[8]!;
    g[0] = { ...g[0]!, w: 'zqxa' };
    g[1] = { ...g[1]!, w: 'zqxb' };
    const res = alignOne(sents, txOf(groups, null), t / 1000 + 2);
    const c = byI(res.cues).get(8)!;
    expect(c.by).toBe('interp');
    expect(c.cls).toBe('interpolated');
    const prevEnd = groups[7]![groups[7]!.length - 1]!.endMs, third = g[2]!.startMs;
    expect(c.startMs).toBeGreaterThanOrEqual(prevEnd);
    expect(c.startMs).toBeLessThan(third);
    expect(c.conf).toBeLessThan(1);
  });

  it('subTiming decides which substituted words give a start', () => {
    const { sents, sentWords } = sentencesOf(30, 35);
    const { groups, t } = readAloud(sentWords);
    // sentence 6's first word misheard; the words on both sides are matched
    const g = groups[6]!;
    g[0] = { ...g[0]!, w: 'zqxc' };
    const tx = txOf(groups, null);
    const at = (o: Partial<AlignOptions>) => byI(alignOne(sents, tx, t / 1000 + 2, o).cues).get(6)!;
    expect(at({})).toMatchObject({ by: 'sub', startMs: g[0]!.startMs, cls: 'interpolated' });
    expect(at({ subTiming: 'all' }).by).toBe('sub');
    expect(at({ subTiming: true }).by).toBe('sub');
    expect(at({ subTiming: 'none' }).by).toBe('interp');
    expect(at({ subTiming: false }).by).toBe('interp');
  });
});

describe('unread text, track edges and audio without text', () => {
  it('a passage the narrator skips gets no cue', () => {
    const { sents, sentWords } = sentencesOf(40, 36);
    const read = sentWords.map((w, x) => (x >= 15 && x < 19 ? null : w)).filter((w): w is string[] => w !== null);
    const { groups, t } = readAloud(read);
    const res = alignOne(sents, txOf(groups, null), t / 1000 + 2);
    const cue = byI(res.cues);
    expect([15, 16, 17, 18].filter((s) => cue.has(s))).toEqual([]);
    expect(cue.has(14) && cue.has(19)).toBe(true);
    expect(full(res.stats).unreadInSpan).toBe(4);
  });

  it('a closing sentence heard after the last timed word gets an edge cue', () => {
    const { sents, sentWords } = sentencesOf(30, 37);
    const book: SentenceIn[] = [...sents, { i: 30, section: 1, cfi: 'end', text: 'Finis.' }];
    const { groups, t } = readAloud(sentWords);
    const tail = [{ w: 'phinnis', startMs: t + 800, endMs: t + 1300 }];
    const res = alignOne(book, txOf([...groups, tail], null), t / 1000 + 4);
    expect(byI(res.cues).get(30)).toMatchObject({ startMs: t + 800, by: 'edge' });
  });

  it('a sentence read across two tracks has its cue in the first and a cont part in the second', () => {
    const { sents, sentWords } = sentencesOf(40, 38);
    const { groups, t } = readAloud(sentWords);
    const g20 = groups[20]!, half = Math.ceil(g20.length / 2);
    const cut = g20[half]!.startMs - 50;
    const first = [...groups.slice(0, 20), g20.slice(0, half)];
    const rebase = (ws: readonly TxWord[]) => ws.map((x) => ({ ...x, startMs: x.startMs - cut, endMs: x.endMs - cut }));
    const second = [rebase(g20.slice(half)), ...groups.slice(21).map(rebase)];
    const res = alignBook({ sentences: sents, tracks: [{ id: 'a', durationSec: cut / 1000 }, { id: 'b', durationSec: (t - cut) / 1000 + 1 }], transcripts: [txOf(first, null, 'a'), txOf(second, null, 'b')] });
    const c = byI(res.cues).get(20)!;
    expect(c.track).toBe('a');
    expect(c.cont).toEqual({ track: 'b', startMs: 50, endMs: expect.any(Number) });
    expect(c.endMs).toBeLessThanOrEqual(cut);
    expect(byI(res.cues).get(21)!.track).toBe('b');
    expect(full(res.stats).withCont).toBe(1);
  });

  it('lists audio with no text: an introduction and the silence at the end', () => {
    const { sents, sentWords } = sentencesOf(30, 39);
    const intro = spoken(['zqone', 'zqtwo', 'zqthree', 'zqfour', 'zqfive', 'zqsix'], 200);
    const { groups, t } = readAloud(sentWords, 4000);
    const res = alignOne(sents, txOf([intro, ...groups], null), t / 1000 + 10);
    expect(res.audioOnly[0]).toMatchObject({ track: 'ch01', startMs: 0, words: 6 });
    const last = res.audioOnly[res.audioOnly.length - 1]!;
    expect(last).toMatchObject({ endMs: t + 10_000, words: 0 });
    expect(full(res.stats).audioOnlySpans).toBe(res.audioOnly.length);
    // shorter than minAudioOnlyMs: not listed
    expect(alignOne(sents, txOf([intro, ...groups], null), t / 1000 + 10, { minAudioOnlyMs: 60_000 }).audioOnly).toEqual([]);
  });
});
