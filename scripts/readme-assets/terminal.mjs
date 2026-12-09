// Draws a terminal window, as SVG, showing a command and the output it printed. Lines wrap at
// the terminal's width as a real terminal would; runs of per-10-second progress lines are
// shortened to their last line after a dimmed "⋮", which is the only change to the output.
//   node scripts/readme-assets/terminal.mjs <command> <output.log> <out.svg>
import { readFileSync, writeFileSync } from 'node:fs';

const [command, logPath, out] = process.argv.slice(2);
if (!command || !logPath || !out) {
  console.error('usage: node scripts/readme-assets/terminal.mjs <command> <output.log> <out.svg>');
  process.exit(2);
}

const COLS = 96;
const FONT = 13;
const CW = FONT * 0.6; // monospace advance; every run gets textLength to match
const LH = 19;
const PAD = 18;
const BAR = 34;
const PROGRESS = /^ {2}\S.*: \d+ s$/;

/** @type {{ text: string, kind: 'prompt' | 'out' | 'dim' }[]} */
const lines = [{ text: command, kind: 'prompt' }];
const log = readFileSync(logPath, 'utf8').replace(/\n$/, '').split('\n');
for (let i = 0; i < log.length; i++) {
  if (PROGRESS.test(log[i]) && PROGRESS.test(log[i + 1] ?? '')) {
    let j = i;
    while (PROGRESS.test(log[j + 1] ?? '')) j++;
    lines.push({ text: '  ⋮', kind: 'dim' }, { text: log[j], kind: 'out' });
    i = j;
    continue;
  }
  lines.push({ text: log[i], kind: 'out' });
}
// Wrap at the terminal width.
const rows = lines.flatMap(({ text, kind }) => {
  const width = kind === 'prompt' ? COLS - 2 : COLS;
  const parts = [];
  for (let s = text; ; s = s.slice(width)) {
    parts.push(s.slice(0, width));
    if (s.length <= width) break;
  }
  return parts.map((t, k) => ({ text: t, kind, first: k === 0 }));
});

const W = PAD * 2 + COLS * CW;
const H = BAR + PAD + rows.length * LH + PAD - 4;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (x, y, text, cls) =>
  text.trim() === ''
    ? ''
    : `<text x="${x.toFixed(1)}" y="${y}" class="${cls}" textLength="${(text.length * CW).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${esc(text)}</text>`;
const body = rows
  .map(({ text, kind, first }, i) => {
    const y = BAR + PAD + i * LH + FONT;
    if (kind === 'prompt') {
      const x = PAD + 2 * CW;
      return (first ? run(PAD, y, '$', 'p') : '') + run(x, y, text, 'c');
    }
    // Keep leading spaces as an offset, since SVG would collapse them.
    const lead = text.length - text.trimStart().length;
    return run(PAD + lead * CW, y, text.trimStart(), kind === 'dim' ? 'd' : 'o');
  })
  .join('\n  ');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(0)}" height="${H}" viewBox="0 0 ${W.toFixed(0)} ${H}" role="img" aria-label="Terminal: ${esc(command)}">
  <style>
    text { font: ${FONT}px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace; white-space: pre; }
    .o { fill: #c9d1d9; } .d { fill: #6e7681; } .p { fill: #e3b341; } .c { fill: #f0f6fc; font-weight: 600; }
  </style>
  <rect width="100%" height="100%" rx="10" fill="#0d1117"/>
  <rect x="0.5" y="0.5" width="${(W - 1).toFixed(0)}" height="${H - 1}" rx="10" fill="none" stroke="#30363d"/>
  <path d="M0.5 ${BAR}H${(W - 0.5).toFixed(0)}" stroke="#21262d"/>
  <circle cx="20" cy="17" r="5.5" fill="#ff5f57"/><circle cx="38" cy="17" r="5.5" fill="#febc2e"/><circle cx="56" cy="17" r="5.5" fill="#28c840"/>
  ${body}
</svg>
`;
writeFileSync(out, svg);
console.log(`terminal: ${out}, ${rows.length} lines`);
