// Language-aware word normalisation shared by the book side and the transcript side.
// Pure functions, no dependencies. English ('en') and Vietnamese ('vi').
//
// normalizeText(text, lang) -> { tokens, offs, flags }
//   tokens: normalised words (lower case, NFKC, apostrophes removed, digits spelled out)
//   offs:   character offset of each token in the normalised text (for interpolation)
//   flags:  F_NUM for words that came from digits or a roman numeral heading (a wildcard
//           in the gap alignment), F_ABBR for words that came from the abbreviation table.
import { isMarkCodePoint, isWordCodePoint } from './unicode.ts';

export type Lang = 'en' | 'vi';

export interface NormResult {
  tokens: string[];
  offs: number[];
  flags: number[];
  length: number;
}

export const F_NUM = 1;
export const F_ABBR = 2;

/** Unicode normalisation; the text unchanged where the engine has none. */
function norm(s: string, f: 'NFC' | 'NFD' | 'NFKC'): string {
  try {
    return s.normalize(f);
  } catch {
    return s;
  }
}

const DIGIT = /[0-9]/;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const APOS = new Set(["'", '’', '‘', 'ʼ', '´', '`', '′']);

/** One character (a code unit, or a surrogate pair) is a letter, mark or number. */
function isWordChar(ch: string): boolean {
  const hi = ch.charCodeAt(0);
  if (ch.length === 1) return isWordCodePoint(hi);
  const lo = ch.charCodeAt(1);
  // a high surrogate followed by a low one is one code point; otherwise the high surrogate
  // is never a word character and the second unit decides
  if (lo >= 0xdc00 && lo <= 0xdfff) return isWordCodePoint((hi - 0xd800) * 0x400 + (lo - 0xdc00) + 0x10000);
  return isWordCodePoint(lo);
}

// ---------------------------------------------------------------- English numbers

const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_SCALES: Array<[number, string]> = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];

/** @param n integer >= 0 */
export function enCardinal(n: number): string[] {
  if (n < 20) return [EN_ONES[n]!];
  if (n < 100) return n % 10 ? [EN_TENS[(n / 10) | 0]!, EN_ONES[n % 10]!] : [EN_TENS[(n / 10) | 0]!];
  if (n < 1000) {
    const r = n % 100;
    return [EN_ONES[(n / 100) | 0]!, 'hundred', ...(r ? enCardinal(r) : [])];
  }
  for (const [v, w] of EN_SCALES) {
    if (n >= v) {
      const q = Math.floor(n / v), r = n - q * v;
      return [...enCardinal(q), w, ...(r ? enCardinal(r) : [])];
    }
  }
  return [String(n)];
}

const EN_ORD_IRREG: Record<string, string> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth',
};
function enOrdinal(words: string[]): string[] {
  const out = words.slice();
  const w = out[out.length - 1]!;
  out[out.length - 1] = EN_ORD_IRREG[w] || (w.endsWith('y') ? w.slice(0, -1) + 'ieth' : w + 'th');
  return out;
}
function enPlural(words: string[]): string[] {
  const out = words.slice();
  const w = out[out.length - 1]!;
  out[out.length - 1] = w.endsWith('y') ? w.slice(0, -1) + 'ies' : w + 's';
  return out;
}
/** Each digit as a word (characters that are not digits are left out). */
function digitsEach(d: string, lang: Lang): string[] {
  const out: string[] = [];
  for (const c of d) {
    const v = c.charCodeAt(0) - 48;
    if (v < 0 || v > 9) continue;
    out.push(lang === 'vi' ? VI_DIGITS[v]! : EN_ONES[v]!);
  }
  return out;
}
function enYear(y: number): string[] {
  if (y >= 2000 && y <= 2009) return enCardinal(y);
  const hi = (y / 100) | 0, lo = y % 100;
  if (lo === 0) return [...enCardinal(hi), 'hundred'];
  if (lo < 10) return [...enCardinal(hi), 'oh', EN_ONES[lo]!];
  return [...enCardinal(hi), ...enCardinal(lo)];
}

// ---------------------------------------------------------------- Vietnamese numbers

const VI_DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];

/** @param n 0..999 @param full say the hundreds even when 0 */
function vi999(n: number, full: boolean): string[] {
  const h = (n / 100) | 0, t = ((n / 10) | 0) % 10, u = n % 10;
  const out: string[] = [];
  if (h > 0 || full) out.push(VI_DIGITS[h]!, 'trăm');
  if (t === 0) {
    if (u > 0) {
      if (h > 0 || full) out.push('lẻ');
      out.push(VI_DIGITS[u]!);
    }
  } else if (t === 1) {
    out.push('mười');
    if (u === 5) out.push('lăm');
    else if (u > 0) out.push(VI_DIGITS[u]!);
  } else {
    out.push(VI_DIGITS[t]!, 'mươi');
    if (u === 1) out.push('mốt');
    else if (u === 4) out.push('tư');
    else if (u === 5) out.push('lăm');
    else if (u > 0) out.push(VI_DIGITS[u]!);
  }
  return out;
}
const VI_SCALES = ['', 'nghìn', 'triệu', 'tỷ'];
/** @param n integer >= 0 */
export function viCardinal(n: number): string[] {
  if (n === 0) return ['không'];
  if (n >= 1e12) return digitsEach(String(n), 'vi');
  const groups: number[] = [];
  let x = n;
  while (x > 0) {
    groups.push(x % 1000);
    x = Math.floor(x / 1000);
  }
  const out: string[] = [];
  for (let g = groups.length - 1; g >= 0; g--) {
    const v = groups[g]!;
    if (v === 0) continue;
    out.push(...vi999(v, g < groups.length - 1));
    const scale = VI_SCALES[g];
    if (scale) out.push(scale);
  }
  return out;
}

// ---------------------------------------------------------------- number token -> words

/**
 * Spell one token that contains digits. The token may hold digit separators (".", ",", ":")
 * between digits and letters before or after the digits.
 */
export function spellNumberToken(tok: string, lang: Lang): { words: string[]; num: boolean[] } {
  const words: string[] = [], num: boolean[] = [];
  const parts = tok.match(/[0-9][0-9.,:]*[0-9]|[0-9]|[^0-9]+/g) || [];
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]!;
    if (!DIGIT.test(part[0]!)) {
      // letters: an English ordinal or plural suffix right after digits is folded into the number
      const prevDigits = p > 0 && DIGIT.test(parts[p - 1]![0]!);
      const fold = lang !== 'en' || !prevDigits ? null : /^(st|nd|rd|th)$/.test(part) ? enOrdinal : part === 's' ? enPlural : null;
      if (fold) {
        const last = words.length;
        let k = last - 1;
        while (k > 0 && num[k - 1]) k--;
        const folded = fold(words.slice(k));
        words.splice(k, last - k, ...folded);
        num.splice(k, last - k, ...folded.map(() => true));
        continue;
      }
      words.push(part);
      num.push(false);
      continue;
    }
    for (const w of spellDigits(part, lang)) {
      words.push(w);
      num.push(true);
    }
  }
  return { words, num };
}

const THOU_EN = /^[0-9]{1,3}(,[0-9]{3})+$/;
const THOU_VI = /^[0-9]{1,3}(\.[0-9]{3})+$/;

/** @param d digits with separators */
function spellDigits(d: string, lang: Lang): string[] {
  const card = lang === 'vi' ? viCardinal : enCardinal;
  const thouSep = lang === 'vi' ? '.' : ',';
  const decSep = lang === 'vi' ? ',' : '.';
  const point = lang === 'vi' ? 'phẩy' : 'point';
  // thousands separators: 1,000,000 (en) or 1.000.000 (vi)
  const thou = lang === 'vi' ? THOU_VI : THOU_EN;
  if (thou.test(d)) return card(Number(d.split(thouSep).join('')));
  if (d.includes(':')) {
    const out: string[] = [];
    const bits = d.split(':');
    for (let b = 0; b < bits.length; b++) {
      const v = bits[b]!;
      if (b > 0 && lang === 'en' && v === '00') continue;
      if (b > 0 && lang === 'en' && v.length === 2 && v[0] === '0') out.push('oh', EN_ONES[+v[1]!]!);
      else out.push(...card(Number(v)));
    }
    return out;
  }
  if (d.includes(decSep) && /^[0-9]+$/.test(d.split(decSep).join(''))) {
    const [a, ...rest] = d.split(decSep);
    const out = card(Number(a));
    for (const r of rest) out.push(point, ...digitsEach(r, lang));
    return out;
  }
  const plain = d.replace(/[.,:]/g, '');
  if (plain.length > 1 && plain[0] === '0') return digitsEach(plain, lang);
  if (plain.length > 15) return digitsEach(plain, lang);
  const n = Number(plain);
  if (lang === 'en' && plain.length === 4 && ((n >= 1100 && n <= 1999) || (n >= 2000 && n <= 2099))) return enYear(n);
  return card(n);
}

// ---------------------------------------------------------------- roman numerals

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
/** @param s lower case @returns 0 when not a well-formed roman numeral */
export function romanValue(s: string): number {
  if (!/^[ivxlcdm]+$/.test(s) || s.length > 9) return 0;
  let v = 0;
  for (let i = 0; i < s.length; i++) {
    const a = ROMAN[s[i]!]!, b = i + 1 < s.length ? ROMAN[s[i + 1]!]! : 0;
    v += a < b ? -a : a;
  }
  // round trip to reject things like "iiii" or "vx"
  return toRoman(v) === s ? v : 0;
}
const ROMAN_DIGITS: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function toRoman(n: number): string {
  let s = '';
  for (const [v, r] of ROMAN_DIGITS) {
    while (n >= v) {
      s += r;
      n -= v;
    }
  }
  return s;
}
export const HEADING_WORDS: ReadonlySet<string> = new Set(['chapter', 'part', 'book', 'volume', 'section', 'act', 'scene', 'letter', 'chương', 'phần', 'quyển', 'tập', 'hồi']);

// ---------------------------------------------------------------- abbreviations

/** Lower-case token -> words. Kept short on purpose; ambiguous ones (st, no, co) are left out. */
const ABBR: Record<Lang, Record<string, string>> = {
  en: {
    mr: 'mister', mrs: 'missus', messrs: 'messieurs', dr: 'doctor', prof: 'professor', jr: 'junior', sr: 'senior',
    vs: 'versus', etc: 'et cetera', capt: 'captain', col: 'colonel', gen: 'general', lt: 'lieutenant', sgt: 'sergeant',
    gov: 'governor', rev: 'reverend', mt: 'mount', ave: 'avenue', approx: 'approximately', dept: 'department',
    ok: 'okay', tv: 't v',
  },
  vi: {
    tp: 'thành phố', tphcm: 'thành phố hồ chí minh', hcm: 'hồ chí minh', ts: 'tiến sĩ', ths: 'thạc sĩ', gs: 'giáo sư',
    pgs: 'phó giáo sư', bs: 'bác sĩ', ubnd: 'ủy ban nhân dân', tw: 'trung ương', vn: 'việt nam', sđt: 'số điện thoại',
  },
};
/** Own entries only (a token such as "constructor" must not find Object.prototype members). */
function abbrOf(table: Record<string, string>, t: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(table, t) ? table[t] : undefined;
}
/** Text-level replacements applied before tokenising. */
const PRE: Record<Lang, Array<[RegExp, string]>> = {
  en: [[/&/g, ' and '], [/%/g, ' percent ']],
  vi: [[/&/g, ' và '], [/%/g, ' phần trăm '], [/\bv\.v\./g, ' vân vân ']],
};

// ---------------------------------------------------------------- Vietnamese tone placement

// The five tone marks as combining characters. Old-style ("hòa") and new-style ("hoà")
// spellings differ only in which vowel carries the tone; moving the tone mark to the end of
// the syllable (then recomposing) gives one key for both.
const VI_TONES = new Set(['̀', '́', '̃', '̉', '̣']);
/** @param w one syllable, lower case */
export function viToneKey(w: string): string {
  const d = norm(w, 'NFD');
  let tone = '', base = '';
  for (const c of d) {
    if (VI_TONES.has(c)) tone = c;
    else base += c;
  }
  if (!tone) return w;
  return norm(base + tone, 'NFC');
}

/** Diacritic-insensitive key: strip all marks, d-bar to d, y to i (vi spelling variants). */
export function foldKey(w: string, lang: Lang): string {
  let s = '';
  for (const ch of norm(w, 'NFD')) if (!isMarkCodePoint(ch.codePointAt(0)!)) s += ch;
  if (lang === 'vi') s = s.replace(/đ/g, 'd').replace(/y/g, 'i');
  return s;
}

/** Words that a recogniser may write for a number; used to accept a number wildcard. */
const NUM_WORDS_RAW: Record<Lang, string> = {
  en: 'zero oh o one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion and point a first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth hundredth thousandth millionth twenties thirties forties fifties sixties seventies eighties nineties hundreds thousands dozen',
  vi: 'không một hai ba bốn năm sáu bảy bẩy tám chín mười mươi mốt tư lăm nhăm trăm nghìn ngàn triệu tỷ tỉ lẻ linh phẩy chấm',
};
const NUM_WORDS: Record<Lang, Set<string>> = {
  en: new Set(NUM_WORDS_RAW.en.split(' ')),
  vi: new Set(NUM_WORDS_RAW.vi.split(' ').map((w) => viToneKey(norm(w, 'NFKC')))),
};
/** @param key normalised word */
export function isNumberWord(key: string, lang: Lang): boolean {
  return NUM_WORDS[lang].has(key);
}

// ---------------------------------------------------------------- main entry

export interface NormalizeOptions {
  /**
   * A text that is only a roman numeral is a heading number (book sentences; never for single
   * transcript words, where "i" is a pronoun).
   */
  headings?: boolean;
}

interface RawToken {
  t: string;
  off: number;
  end: number;
}

export function normalizeText(text: string, lang: Lang, opt?: NormalizeOptions): NormResult {
  const headings = !!(opt && opt.headings);
  let s = norm(text, 'NFKC').toLowerCase();
  for (const [re, rep] of PRE[lang]) s = s.replace(re, rep);
  const tokens: string[] = [];
  const offs: number[] = [];
  const flags: number[] = [];
  const abbr = ABBR[lang];
  const raw: RawToken[] = [];
  const L = s.length;
  let cur = '', start = -1;
  for (let c = 0; c < L; c++) {
    const code = s.charCodeAt(c);
    const at = c;
    let ch: string, word: boolean;
    if (code < 128) {
      // ASCII fast path (the text is already lower case)
      word = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
      ch = s[c]!;
    } else {
      ch = code >= 0xd800 && code <= 0xdbff && c + 1 < L ? s.slice(c, c + 2) : s[c]!;
      if (ch.length === 2) c++;
      word = isWordChar(ch);
    }
    if (word) {
      if (start < 0) start = at;
      cur += ch;
      continue;
    }
    if (APOS.has(ch)) continue; // apostrophe: dropped, the word goes on ("don't" -> "dont")
    // digit separators between two digits stay inside the token
    if ((code === 46 || code === 44 || code === 58) && cur && isDigit(cur.charCodeAt(cur.length - 1)) && c + 1 < L && isDigit(s.charCodeAt(c + 1))) {
      cur += ch;
      continue;
    }
    if (cur) raw.push({ t: cur, off: start, end: at });
    cur = '';
    start = -1;
  }
  if (cur) raw.push({ t: cur, off: start, end: s.length });

  for (let r = 0; r < raw.length; r++) {
    const { t, off, end } = raw[r]!;
    const push = (ws: string[], flag: number): void => {
      const span = Math.max(1, end - off);
      for (let x = 0; x < ws.length; x++) {
        let w = ws[x]!;
        if (lang === 'vi') w = viToneKey(w);
        tokens.push(w);
        offs.push(off + (ws.length > 1 ? (x * span) / ws.length : 0));
        flags.push(flag);
      }
    };
    if (DIGIT.test(t)) {
      const { words, num } = spellNumberToken(t, lang);
      // expand letters through the abbreviation table, then spread all words over the token
      const ws: string[] = [], fl: number[] = [];
      for (let x = 0; x < words.length; x++) {
        const sub = words[x]!;
        if (num[x]) {
          ws.push(sub);
          fl.push(F_NUM);
          continue;
        }
        const ab = abbrOf(abbr, sub);
        for (const w of ab ? ab.split(' ') : [sub]) {
          ws.push(w);
          fl.push(ab ? F_ABBR : 0);
        }
      }
      const span = Math.max(1, end - off);
      for (let x = 0; x < ws.length; x++) {
        tokens.push(lang === 'vi' ? viToneKey(ws[x]!) : ws[x]!);
        offs.push(off + (x * span) / ws.length);
        flags.push(fl[x]!);
      }
      continue;
    }
    // roman numeral after a heading word, or a heading that is only a roman numeral
    const prev = r > 0 ? raw[r - 1]!.t : '';
    const rv = romanValue(t);
    if (rv > 0 && (HEADING_WORDS.has(prev) || (headings && raw.length === 1))) {
      push(lang === 'vi' ? viCardinal(rv) : enCardinal(rv), F_NUM);
      continue;
    }
    const ab = abbrOf(abbr, t);
    if (ab) {
      push(ab.split(' '), F_ABBR);
      continue;
    }
    push([t], 0);
  }
  return { tokens, offs, flags, length: s.length };
}

const VI_LETTERS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/;

/**
 * Guess the language of a list of texts: Vietnamese when more than 3% of the letters are
 * letters that only Vietnamese uses among en/vi.
 */
export function guessLang(texts: readonly string[]): Lang {
  let letters = 0, vi = 0;
  for (const t of texts) {
    for (const ch of t.toLowerCase()) {
      if (ch >= 'a' && ch <= 'z') letters++;
      else if (VI_LETTERS.test(ch)) {
        letters++;
        vi++;
      }
    }
    if (letters > 200000) break;
  }
  return letters > 0 && vi / letters > 0.03 ? 'vi' : 'en';
}
