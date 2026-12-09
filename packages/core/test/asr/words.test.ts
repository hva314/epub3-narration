import { describe, expect, it } from 'vitest';
import { buildWords, groupTokens, interpolate, normText, normWord, regroupByText, segment } from '../../src/asr/words.ts';

const TOKENS = [' AFTER', ' E', 'AR', 'LY', ' NIGHT', 'F', 'A', 'LL', ' THE', ' YE', 'LL', 'OW', ' LA', 'M', 'P', 'S', ' WOULD', ' LIGHT', ' UP', ' HE'];
const TIMES = [0, 0.64, 0.76, 0.84, 1.08, 1.36, 1.44, 1.56, 1.72, 1.84, 1.96, 2.04, 2.2, 2.32, 2.36, 2.44, 2.6, 2.76, 3.04, 3.24];

describe('normalising words', () => {
  it('handles case, curly apostrophes and edge punctuation', () => {
    expect(normWord(' “Hello,” ')).toBe('hello');
    expect(normWord('DON’T')).toBe("don't");
    expect(normWord('…')).toBe('');
    expect(normText('  A\n b\tc ')).toBe('A b c');
  });
});

describe('token grouping', () => {
  it('merges SentencePiece pieces into the words the model spoke', () => {
    expect(groupTokens(TOKENS).map((g) => g.raw)).toEqual([
      'AFTER',
      'EARLY',
      'NIGHTFALL',
      'THE',
      'YELLOW',
      'LAMPS',
      'WOULD',
      'LIGHT',
      'UP',
      'HE',
    ]);
  });

  it('starts a new word for CJK characters and drops special pieces', () => {
    const groups = groupTokens(['▁你', '好', '▁', '<unk>', '▁世', '界']);
    expect(groups.map((g) => g.raw)).toEqual(['你', '好', '世', '界']);
  });

  it('aligns pieces to the text when the vocabulary has no word markers', () => {
    const groups = regroupByText(['af', 'ter', 'ni', 'ght'], 'after night');
    expect(groups?.map((g) => g.raw)).toEqual(['after', 'night']);
    expect(regroupByText(['a'], 'two words')).toBeNull();
  });
});

describe('word times', () => {
  it('gives every word a start and an end inside the chunk', () => {
    const words = buildWords(TOKENS, TIMES, 'After early nightfall the yellow lamps would light up he', 1000, 4000);
    expect(words.slice(0, 2)).toEqual([
      { w: 'after', startMs: 1000, endMs: 1250 },
      { w: 'early', startMs: 1640, endMs: 2080 },
    ]);
    expect(words.map((word) => word.w).slice(0, 4)).toEqual(['after', 'early', 'nightfall', 'the']);
    for (const word of words) expect(word.endMs).toBeGreaterThanOrEqual(word.startMs);
    for (let i = 1; i < words.length; i += 1) expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.startMs);
    expect(words.at(-1)!.endMs).toBeLessThanOrEqual(5000);
  });

  it('interpolates when the pieces cannot be used', () => {
    expect(interpolate('One two', 0, 1000)).toEqual([
      { w: 'one', startMs: 0, endMs: 500 },
      { w: 'two', startMs: 500, endMs: 1000 },
    ]);
  });

  it('lower-cases all-caps model output and refuses empty speech', () => {
    expect(segment('HELLO THERE', [' HEL', 'LO', ' THERE'], [0, 0.2, 0.5], 0, 1000)).toMatchObject({
      text: 'hello there',
      words: [{ w: 'hello' }, { w: 'there' }],
    });
    expect(segment('   ', [], [], 0, 1000)).toBeNull();
  });
});
