import { describe, expect, it, vi } from 'vitest';
import { F_ABBR, F_NUM, enCardinal, foldKey, guessLang, isNumberWord, normalizeText, romanValue, spellNumberToken, viCardinal, viToneKey, type Lang } from '../../src/align/normalize.ts';
import { isMarkCodePoint, isWordCodePoint } from '../../src/align/unicode.ts';

const tok = (s: string, lang: Lang = 'en', o?: { headings?: boolean }): string => normalizeText(s, lang, o).tokens.join(' ');

describe('English normalisation', () => {
  it('lower-cases, drops apostrophes and punctuation, expands abbreviations', () => {
    expect(tok('“Don’t,” said Mr. O’Neil’s dog—quietly.')).toBe('dont said mister oneils dog quietly');
    expect(tok('Dr. Yukawa & Prof. Kusanagi-san')).toBe('doctor yukawa and professor kusanagi san');
    expect(tok('It’s 5% of the TV')).toBe('its five percent of the t v');
  });

  it('spells digits out and flags them as number wildcards', () => {
    const r = normalizeText('In 1984 the 21st of 3.5% and 1,000 in the 1990s at 10:05', 'en');
    expect(r.tokens.join(' ')).toBe('in nineteen eighty four the twenty first of three point five percent and one thousand in the nineteen nineties at ten oh five');
    expect(r.flags[1]).toBe(F_NUM);
    expect(r.flags[0]).toBe(0);
    expect(enCardinal(2307)).toEqual(['two', 'thousand', 'three', 'hundred', 'seven']);
  });

  it('spells years, times, plurals, ordinals and long digit strings', () => {
    expect(tok('1900 1905 2005 2050 1066')).toBe('nineteen hundred nineteen oh five two thousand five twenty fifty one thousand sixty six');
    expect(tok('at 7:00 and 7:30 and 12:00:05')).toBe('at seven and seven thirty and twelve oh five');
    expect(tok('the 20s, the 2nd, the 3rd, the 11th, the 40th')).toBe('the twenties the second the third the eleventh the fortieth');
    expect(tok('007 and 1234567890123456')).toBe('zero zero seven and one two three four five six seven eight nine zero one two three four five six');
    expect(tok('3x4 2nd-floor')).toBe('three x four second floor');
    expect(tok('1.2.3')).toBe('one point two point three');
    expect(enCardinal(7_000_000_012)).toEqual(['seven', 'billion', 'twelve']);
    expect(enCardinal(Number.NaN)).toEqual(['NaN']);
  });

  it('keeps letters next to digits and expands an abbreviation inside a number token', () => {
    const r = normalizeText('mr2', 'en');
    expect(r.tokens).toEqual(['mister', 'two']);
    expect(r.flags).toEqual([F_ABBR, F_NUM]);
    expect(spellNumberToken('3rd', 'en')).toEqual({ words: ['third'], num: [true] });
    expect(spellNumberToken('3rd', 'vi')).toEqual({ words: ['ba', 'rd'], num: [true, false] });
  });

  it('spells roman numerals only after a heading word, or as a whole book heading', () => {
    expect(tok('CHAPTER IV.')).toBe('chapter four');
    expect(tok('IV.', 'en', { headings: true })).toBe('four');
    expect(tok('I', 'en')).toBe('i'); // a transcript word is never a heading
    expect(tok('I did it, I mix.', 'en', { headings: true })).toBe('i did it i mix');
    expect(romanValue('did')).toBe(0);
    expect(romanValue('xlii')).toBe(42);
    expect(romanValue('iiii')).toBe(0);
    expect(romanValue('mmmdccclxxxviii')).toBe(0); // longer than 9 letters
  });

  it('treats words that are Object.prototype members as plain words', () => {
    // an early version threw a TypeError on "constructor" (the abbreviation table was a plain object)
    expect(tok('The constructor of 3 toString')).toBe('the constructor of three tostring');
    expect(tok('Constructor 2constructor', 'vi')).toBe('constructor hai constructor');
  });

  it('keeps character offsets of the tokens', () => {
    const r = normalizeText('ab 12 cd', 'en');
    expect(r.tokens).toEqual(['ab', 'twelve', 'cd']);
    expect(r.offs).toEqual([0, 3, 6]);
    expect(r.length).toBe(8);
    const two = normalizeText('dr x', 'en', {});
    expect(two.tokens).toEqual(['doctor', 'x']);
  });
});

describe('Vietnamese normalisation', () => {
  it('gives one key for old and new tone placement; folding strips marks', () => {
    expect(tok('hòa thủy khỏe', 'vi')).toBe(tok('hoà thuỷ khoẻ', 'vi'));
    expect(tok('hoà', 'vi')).not.toBe(tok('hoá', 'vi'));
    expect(foldKey('đường', 'vi')).toBe('duong');
    expect(foldKey('kỹ', 'vi')).toBe(foldKey('kĩ', 'vi'));
    expect(foldKey('café', 'en')).toBe('cafe');
    expect(viToneKey('ba')).toBe('ba');
  });

  it('spells numbers', () => {
    expect(viCardinal(15)).toEqual(['mười', 'lăm']);
    expect(viCardinal(21)).toEqual(['hai', 'mươi', 'mốt']);
    expect(viCardinal(24)).toEqual(['hai', 'mươi', 'tư']);
    expect(viCardinal(35)).toEqual(['ba', 'mươi', 'lăm']);
    expect(viCardinal(10)).toEqual(['mười']);
    expect(viCardinal(11)).toEqual(['mười', 'một']);
    expect(viCardinal(0)).toEqual(['không']);
    expect(viCardinal(105)).toEqual(['một', 'trăm', 'lẻ', 'năm']);
    expect(viCardinal(2020)).toEqual(['hai', 'nghìn', 'không', 'trăm', 'hai', 'mươi']);
    expect(viCardinal(3_000_000)).toEqual(['ba', 'triệu']);
    expect(viCardinal(1_000_000_000_000)).toEqual(['một', 'không', 'không', 'không', 'không', 'không', 'không', 'không', 'không', 'không', 'không', 'không', 'không']);
    // beyond 1e21 String(n) has an exponent: an early version produced undefined words here
    expect(viCardinal(1e24)).toEqual(['một', 'hai', 'bốn']);
    expect(tok('1.000 và 3,5', 'vi')).toBe(tok('một nghìn và ba phẩy năm', 'vi'));
    expect(tok('v.v.', 'vi')).toBe(tok('vân vân', 'vi'));
    expect(tok('7:05 và 50% & 0123', 'vi')).toBe(tok('bảy năm và năm mươi phần trăm và không một hai ba', 'vi'));
    expect(tok('TP. Huế', 'vi')).toBe(tok('thành phố huế', 'vi'));
    expect(tok('Chương IV', 'vi')).toBe(tok('chương bốn', 'vi'));
  });

  it('knows the number words a recogniser writes', () => {
    expect(isNumberWord('twenty', 'en')).toBe(true);
    expect(isNumberWord('table', 'en')).toBe(false);
    expect(isNumberWord(viToneKey('mươi'), 'vi')).toBe(true);
  });
});

describe('language guess', () => {
  it('tells Vietnamese from English', () => {
    expect(guessLang(['Phúc Âm của Chúa Giê-xu, Đấng Mết-si-a, Con Đức Chúa Trời'])).toBe('vi');
    expect(guessLang(['It is a truth widely held that a single sentence makes a test'])).toBe('en');
    expect(guessLang([])).toBe('en');
    expect(guessLang(['123 !!!'])).toBe('en');
  });

  it('stops counting after 200,000 letters', () => {
    const en = 'abcdefghij'.repeat(25_000);
    expect(guessLang([en, 'đường'.repeat(100_000)])).toBe('en');
  });
});

describe('character classes', () => {
  it('match the Unicode letter, mark and number categories', () => {
    const word = ['a', 'Z', '5', 'é', 'ư', 'ß', 'Ω', 'ж', '中', 'ا', '٣', 'Ⅻ', '́', '\u{1D400}', '\u{10400}', '\u{20000}'];
    const other = [' ', '.', '-', '’', '“', '—', '€', '©', '\u00a0', '\u{1F600}', '\u{1F4A9}'];
    expect(word.filter((ch) => !isWordCodePoint(ch.codePointAt(0)!))).toEqual([]);
    expect(other.filter((ch) => isWordCodePoint(ch.codePointAt(0)!))).toEqual([]);
    expect(isMarkCodePoint(0x0301)).toBe(true);
    expect(isMarkCodePoint(0x0061)).toBe(false);
    expect(isMarkCodePoint(0x1ab0)).toBe(true);
    expect(isWordCodePoint(0)).toBe(false);
    expect(isWordCodePoint(0x10ffff)).toBe(false);
  });

  it('tokenises astral letters and survives lone surrogates', () => {
    expect(tok('a\u{20000}b c')).toBe('a\u{20000}b c');
    expect(tok('x\u{1F600}y')).toBe('x y');
    // a high surrogate followed by a letter: the letter decides, the surrogate stays with it
    expect(normalizeText('a\ud800b c', 'en').tokens).toEqual(['a\ud800b', 'c']);
    expect(normalizeText('a\ud800. c', 'en').tokens).toEqual(['a', 'c']);
    expect(normalizeText('a\udc00 b', 'en').tokens).toEqual(['a', 'b']);
    expect(normalizeText('\ud800', 'en').tokens).toEqual([]);
  });
});

describe('without Unicode normalisation in the engine', () => {
  it('leaves the text as it is', () => {
    vi.spyOn(String.prototype, 'normalize').mockImplementation(() => {
      throw new RangeError('no normalize');
    });
    expect(tok('Ｆｕｌｌ hòa')).toBe('ｆｕｌｌ hòa');
    expect(tok('hòa', 'vi')).not.toBe(tok('hoà', 'vi'));
    expect(foldKey('hòa', 'vi')).toBe('hòa');
  });
});
