// Draws how one narrated sentence is wired up in a read-along EPUB, as two SVGs (light and
// dark): the sentence's <span id> in the chapter, the SMIL <par> that points at it, the clip of
// the audio it plays (a real waveform), and the package entries that tie them together. Every
// value comes from the given EPUB; only the chapter's long file name is shortened.
//   node scripts/readme-assets/anatomy.mjs <read-along.epub> <sentence-words> <out-dir>
// Writes <out-dir>/anatomy-light.svg and <out-dir>/anatomy-dark.svg. Needs ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBook } from './book.mjs';

const [epub, words, outDir] = process.argv.slice(2);
if (!epub || !words || !outDir) {
  console.error('usage: node scripts/readme-assets/anatomy.mjs <read-along.epub> <sentence-words> <out-dir>');
  process.exit(2);
}

// ---- the values, all from the book ----
const book = openBook(epub);
const sentence = book.find(words);
const next = book.sentences[book.sentences.indexOf(sentence) + 1];
const pars = book.pars.filter((p) => p.smil === book.pars.find((q) => q.id === sentence.id)?.smil);
const at = pars.findIndex((p) => p.id === sentence.id);
if (at < 1 || at > pars.length - 2) throw new Error(`#${sentence.id} needs a narrated sentence before and after it`);
const [prev, par, after] = [pars[at - 1], pars[at], pars[at + 1]];

const opf = book.text(book.opfPath);
const opfDir = book.opfPath.slice(0, book.opfPath.lastIndexOf('/') + 1);
const rel = (path) => (path.startsWith(opfDir) ? path.slice(opfDir.length) : path);
const chapterHref = rel(sentence.file);
const chapterItem = [...opf.matchAll(/<item\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`href="${chapterHref}"`));
const overlayId = /media-overlay="([^"]+)"/.exec(chapterItem ?? '')?.[1];
if (!overlayId) throw new Error(`the package gives ${chapterHref} no media-overlay`);
const smilHref = rel(par.smil);
const smilItem = [...opf.matchAll(/<item\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`id="${overlayId}"`));
if (!smilItem?.includes(`href="${smilHref}"`)) throw new Error(`${overlayId} is not ${smilHref}`);
const activeClass = /<meta property="media:active-class">([^<]+)</.exec(opf)?.[1];
if (!activeClass) throw new Error('the package declares no media:active-class');

const CHAPTER = 'chapter.xhtml';
const textSrc = par.textSrc.replace(/[^/]+$/, CHAPTER);
const s = (n) => `${n.toFixed(3)}s`;

// ---- the waveform: RMS of the real audio around the clip ----
const from = prev.begin - 0.8;
const to = after.end + 0.8;
const BIN = 0.035;
const tmp = mkdtempSync(join(tmpdir(), 'epub3-narration-anatomy-'));
let levels;
try {
  const audio = join(tmp, par.audio.split('/').pop());
  writeFileSync(audio, book.entries[par.audio]);
  const pcm = execFileSync('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-ss', String(from), '-t', String(to - from), '-i', audio,
    '-ac', '1', '-ar', '8000', '-f', 'f32le', '-',
  ], { maxBuffer: 64 * 1024 * 1024 });
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
  const per = Math.round(8000 * BIN);
  levels = [];
  for (let i = 0; i + per <= samples.length; i += per) {
    let sum = 0;
    for (let j = i; j < i + per; j++) sum += samples[j] * samples[j];
    levels.push(Math.sqrt(sum / per));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const peak = Math.max(...levels);

// ---- drawing ----
const W = 880;
const CARD_X = 24;
const CARD_W = W - 2 * CARD_X;
const PAD = 18;
const FONT = 13.5;
const CW = FONT * 0.6;
const LH = 22;
const COLS = Math.floor((CARD_W - 2 * PAD - 40) / CW);
const GUTTER = CARD_X + CARD_W - 18;

const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fit = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);

/** XML-ish source line → coloured runs, each pinned to its column. */
function code(line, x, y) {
  const out = [];
  let col = 0;
  for (const m of line.matchAll(/<\/?[\w:]+|\/?>|[\w:-]+=|"[^"]*"|\s+|[^<>"\s][^<>"]*?(?=<|$)|./g)) {
    const t = m[0];
    const cls = /^<|^\/?>$/.test(t) ? 'tag' : /=$/.test(t) ? 'attr' : /^"/.test(t) ? 'val' : 'txt';
    if (t.trim() !== '') {
      out.push(`<text x="${(x + col * CW).toFixed(1)}" y="${y}" class="code ${cls}" textLength="${(t.length * CW).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${esc(t)}</text>`);
    }
    col += t.length;
  }
  return out.join('');
}
/** Where a piece of a line starts and ends, in pixels. */
function span(line, piece, x) {
  const i = line.indexOf(piece);
  if (i < 0) throw new Error(`"${piece}" is not in "${line}"`);
  return { x0: x + i * CW, x1: x + (i + piece.length) * CW };
}

function card(y, h, file, note) {
  return `<text x="${CARD_X + 2}" y="${y - 9}" class="label"><tspan class="file">${esc(file)}</tspan><tspan class="note" dx="10">${esc(note)}</tspan></text>
  <rect x="${CARD_X}" y="${y}" width="${CARD_W}" height="${h}" rx="10" class="card"/>`;
}

function draw(theme) {
  const parts = [];
  const cx = CARD_X + PAD;
  let y = 30;

  // 1. The chapter: each narrated sentence wrapped in a span with an id.
  const xhtml = [
    '<p>',
    `  <span id="${sentence.id}">${fit(sentence.text, COLS - 28)}</span>`,
    `  <span id="${next.id}">${fit(next.text, COLS - 28)}</span>`,
    '</p>',
  ];
  const c1 = y;
  parts.push(card(y, PAD * 2 + xhtml.length * LH - 6, `${CHAPTER}`, 'each narrated sentence gets a <span> with an id'));
  const lineY = (top, i) => top + PAD + FONT + i * LH - 2;
  const said = span(xhtml[1], sentence.text, cx);
  parts.push(`<rect x="${said.x0 - 3}" y="${lineY(c1, 1) - FONT}" width="${said.x1 - said.x0 + 6}" height="${FONT + 6}" rx="3" class="said"/>`);
  xhtml.forEach((line, i) => parts.push(code(line, cx, lineY(c1, i))));
  y += PAD * 2 + xhtml.length * LH - 6 + 44;

  // 2. The SMIL: one <par> per sentence, pointing at the text and a clip of the audio.
  const smil = [
    `<par id="${par.par}">`,
    `  <text src="${textSrc}#${sentence.id}"/>`,
    `  <audio src="${par.audioSrc}" clipBegin="${s(par.begin)}" clipEnd="${s(par.end)}"/>`,
    '</par>',
  ];
  const c2 = y;
  parts.push(card(y, PAD * 2 + smil.length * LH - 6, smilHref, 'one <par> per sentence: the text to show, the audio to play'));
  const ref = span(smil[1], `#${sentence.id}`, cx);
  const clip = span(smil[2], `clipBegin="${s(par.begin)}" clipEnd="${s(par.end)}"`, cx);
  for (const r of [ref, clip]) {
    parts.push(`<rect x="${r.x0 - 3}" y="${lineY(c2, r === ref ? 1 : 2) - FONT}" width="${r.x1 - r.x0 + 6}" height="${FONT + 6}" rx="3" class="pill"/>`);
  }
  smil.forEach((line, i) => parts.push(code(line, cx, lineY(c2, i))));
  y += PAD * 2 + smil.length * LH - 6 + 44;

  // 3. The audio: the clip on a real waveform, with the sentences either side.
  const c3 = y;
  const H3 = 150;
  parts.push(card(y, H3, rel(par.audio), 'the audiobook, stored as it is; nothing is re-encoded'));
  const wx0 = cx;
  const wx1 = CARD_X + CARD_W - PAD;
  const tx = (t) => wx0 + ((t - from) / (to - from)) * (wx1 - wx0);
  const mid = c3 + 30 + 34;
  for (const p of [prev, par, after]) {
    parts.push(`<rect x="${tx(p.begin) + 1}" y="${mid - 36}" width="${tx(p.end) - tx(p.begin) - 2}" height="72" rx="5" class="${p === par ? 'clip' : 'other'}"/>`);
  }
  const step = (wx1 - wx0) / levels.length;
  levels.forEach((v, i) => {
    const t = from + (i + 0.5) * BIN;
    const h = 2 + 30 * Math.sqrt(v / peak);
    const inClip = t >= par.begin && t < par.end;
    parts.push(`<rect x="${(wx0 + i * step + 0.6).toFixed(1)}" y="${(mid - h).toFixed(1)}" width="${(step - 1.2).toFixed(1)}" height="${(2 * h).toFixed(1)}" rx="1" class="${inClip ? 'bar on' : 'bar'}"/>`);
  });
  for (const p of [prev, par, after]) {
    const centre = (tx(p.begin) + tx(p.end)) / 2;
    parts.push(`<text x="${centre.toFixed(1)}" y="${mid + 54}" text-anchor="middle" class="id${p === par ? ' on' : ''}">${p.id}</text>`);
  }
  for (const t of [prev.begin, par.begin, par.end, after.end]) {
    parts.push(`<text x="${tx(t).toFixed(1)}" y="${mid + 72}" text-anchor="middle" class="time${t === par.begin || t === par.end ? ' on' : ''}">${t.toFixed(3)} s</text>`);
  }
  y += H3 + 44;

  // 4. The package: the chapter names its overlay, and the class readers add while it plays.
  const pkg = [
    `<item href="${CHAPTER}" media-overlay="${overlayId}" …/>`,
    `<item id="${overlayId}" href="${smilHref}" media-type="application/smil+xml"/>`,
    `<meta property="media:active-class">${activeClass}</meta>`,
  ];
  const c4 = y;
  parts.push(card(y, PAD * 2 + pkg.length * LH - 6, rel(book.opfPath), 'ties each chapter to its overlay; names the highlight class'));
  pkg.forEach((line, i) => parts.push(code(line, cx, lineY(c4, i))));
  y += PAD * 2 + pkg.length * LH - 6 + 20;

  // Connectors in the right gutter: the span's id → the <par>'s text, the clip → the audio.
  const r = 8;
  const elbow = (x1, y1, x2, y2) =>
    `M${x1} ${y1}H${GUTTER - r}Q${GUTTER} ${y1} ${GUTTER} ${y1 + r}V${y2 - r}Q${GUTTER} ${y2} ${GUTTER - r} ${y2}H${x2}`;
  const end1 = cx + xhtml[1].length * CW + 10;
  const end2 = cx + smil[1].length * CW + 12;
  parts.push(`<path d="${elbow(end1, lineY(c1, 1) - 4.5, end2, lineY(c2, 1) - 4.5)}" class="link" marker-end="url(#arrow)"/>`);
  const end3 = cx + smil[2].length * CW + 10;
  const lane = c3 + 16;
  const clipMid = (tx(par.begin) + tx(par.end)) / 2;
  parts.push(`<path d="M${end3} ${lineY(c2, 2) - 4.5}H${GUTTER - r}Q${GUTTER} ${lineY(c2, 2) - 4.5} ${GUTTER} ${lineY(c2, 2) - 4.5 + r}V${lane - r}Q${GUTTER} ${lane} ${GUTTER - r} ${lane}H${clipMid + r}Q${clipMid} ${lane} ${clipMid} ${lane + r}V${mid - 40}" class="link" marker-end="url(#arrow)"/>`);

  const H = y;
  const t = theme;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="How one sentence is narrated: its span id in the chapter, the SMIL par pointing at it with clipBegin ${s(par.begin)} and clipEnd ${s(par.end)}, that clip in the audio, and the package entries linking them.">
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" fill="${t.accent}"/></marker></defs>
  <style>
    .label { font: 12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; }
    .file { font-weight: 600; fill: ${t.text}; } .note { fill: ${t.muted}; }
    .card { fill: ${t.card}; stroke: ${t.border}; }
    .code { font: ${FONT}px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace; }
    .tag { fill: ${t.tag}; } .attr { fill: ${t.attr}; } .val { fill: ${t.val}; } .txt { fill: ${t.text}; }
    .said { fill: ${t.said}; } .pill { fill: none; stroke: ${t.accent}; stroke-width: 1.5; }
    .clip { fill: ${t.said}; } .other { fill: none; stroke: ${t.border}; stroke-dasharray: 3 3; }
    .bar { fill: ${t.bar}; } .bar.on { fill: ${t.accent}; }
    .id, .time { font: 11px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace; fill: ${t.muted}; }
    .id.on, .time.on { fill: ${t.accentText}; font-weight: 600; }
    .link { fill: none; stroke: ${t.accent}; stroke-width: 1.5; }
  </style>
  ${parts.join('\n  ')}
</svg>
`;
}

const LIGHT = {
  text: '#1f2328', muted: '#59636e', card: '#ffffff', border: '#d1d9e0', tag: '#8250df', attr: '#953800',
  val: '#0a3069', said: 'rgba(255, 214, 102, 0.55)', accent: '#b9832a', accentText: '#8a5a00', bar: '#c8d1da',
};
const DARK = {
  text: '#e6edf3', muted: '#9198a1', card: '#151b23', border: '#3d444d', tag: '#d2a8ff', attr: '#ffa657',
  val: '#a5d6ff', said: 'rgba(227, 179, 65, 0.28)', accent: '#e3b341', accentText: '#e3b341', bar: '#3d444d',
};
writeFileSync(join(outDir, 'anatomy-light.svg'), draw(LIGHT));
writeFileSync(join(outDir, 'anatomy-dark.svg'), draw(DARK));
console.log(`anatomy: #${sentence.id} "${sentence.text}" ${s(par.begin)}–${s(par.end)} in ${outDir}`);
