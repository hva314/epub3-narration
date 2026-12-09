#!/usr/bin/env node
// Builds THIRD_PARTY_NOTICES.md from the CLI's production dependencies, the native libraries
// inside sherpa-onnx, and the speech models the CLI downloads.
//   node scripts/notices.mjs           write the file
//   node scripts/notices.mjs --check   fail if it is out of date or a license is not allowed
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'THIRD_PARTY_NOTICES.md');

/** Licenses the tool may ship. Copyleft licenses (GPL, AGPL, LGPL) are not on it. */
export const ALLOWED = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC-BY-4.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MPL-2.0',
  'OFL-1.1',
  'Python-2.0',
  'Unlicense',
  'Zlib',
]);

/**
 * Whether an SPDX expression can be met with allowed licenses: any side of
 * an OR, every side of an AND.
 */
export function licenseAllowed(expression) {
  const expr = String(expression ?? '').trim().replace(/^\((.*)\)$/, '$1').trim();
  if (!expr) return false;
  if (/ OR /i.test(expr)) return expr.split(/ OR /i).some((part) => licenseAllowed(part));
  if (/ AND /i.test(expr)) return expr.split(/ AND /i).every((part) => licenseAllowed(part));
  return ALLOWED.has(expr);
}

/** Code inside the CLI's dependencies that pnpm cannot see. */
const EXTRA = [
  {
    // Optional dependencies of sherpa-onnx-node: npm installs the one for this platform.
    name: 'sherpa-onnx platform packages (sherpa-onnx-{linux,darwin,win}-*: native addon and library)',
    version: '2.0.3',
    license: 'Apache-2.0',
    file: 'licenses/sherpa-onnx.txt',
  },
  {
    name: 'ONNX Runtime (libonnxruntime, inside sherpa-onnx-node\'s platform package)',
    version: '1.28.2',
    license: 'MIT',
    file: 'licenses/onnxruntime.txt',
  },
  {
    // Compiled into sherpa-onnx's native library (see the sherpa-onnx repository's cmake/ files).
    name: 'Libraries inside sherpa-onnx\'s native library: kissfft, utf8proc, nlohmann-json, hclust-cpp, Eigen',
    version: 'as pinned by sherpa-onnx 2.0.3',
    license: 'BSD-3-Clause AND MIT AND MPL-2.0',
    text: `sherpa-onnx 2.0.3 compiles these libraries into its native library:
- kissfft: BSD-3-Clause, Copyright (c) 2003-2010 Mark Borgerding
- utf8proc: MIT, Copyright (c) 2014-2021 Steven G. Johnson, Jiahao Chen, Tony Kelman, Jonas Fonseca, and other contributors
- nlohmann/json: MIT, Copyright (c) 2013-2022 Niels Lohmann
- hclust-cpp: BSD-2-Clause style, Copyright (c) Daniel Muellner, Christoph Dalitz
- Eigen: MPL-2.0 (source available at https://gitlab.com/libeigen/eigen)
Their full licence texts are in the sherpa-onnx source distribution (https://github.com/k2-fsa/sherpa-onnx, tag v2.0.3).`,
  },
];

/** Not in this repository: the CLI downloads them on first use (packages/cli/src/asr/models.ts). */
export const DOWNLOADED = [
  {
    name: 'English speech model: sherpa-onnx-zipformer-small-en-2023-06-26',
    source: 'https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-small-en-2023-06-26',
    license: 'Apache-2.0',
  },
  {
    name: 'Vietnamese speech model: gipformer1.5-68M-rnnt',
    source: 'https://huggingface.co/g-group-ai-lab/gipformer1.5-68M-rnnt',
    license: 'MIT',
  },
  {
    name: 'Silero VAD (voice activity detection)',
    source: 'https://github.com/snakers4/silero-vad',
    license: 'MIT',
    file: 'licenses/silero-vad.txt',
  },
];

/** License texts for packages that ship without one. */
const LICENSE_FILES = { 'sherpa-onnx-node': 'licenses/sherpa-onnx.txt' };

function licenseText(dir) {
  if (!dir || !existsSync(dir)) return null;
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i.test(f));
  return file ? readFileSync(join(dir, file), 'utf8') : null;
}

function pnpmLicenses(filter) {
  const out = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json', '--filter', filter], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const entries = [];
  for (const [license, list] of Object.entries(JSON.parse(out))) {
    for (const pkg of list) {
      pkg.versions.forEach((version, i) => entries.push({ name: pkg.name, version, license, dir: pkg.paths[i] }));
    }
  }
  return entries;
}

export function collect() {
  const seen = new Map();
  for (const e of pnpmLicenses('epub3-narration')) {
    if (e.name.startsWith('@epub3-narration/') || e.name === 'epub3-narration') continue;
    const own = LICENSE_FILES[e.name];
    seen.set(`${e.name}@${e.version}`, { ...e, text: own ? readFileSync(join(ROOT, own), 'utf8') : licenseText(e.dir) });
  }
  for (const e of EXTRA) {
    seen.set(`${e.name}@${e.version}`, { ...e, text: e.text ?? readFileSync(join(ROOT, e.file), 'utf8') });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function render(packages) {
  const lines = [
    '# Third-party notices',
    '',
    'The epub3-narration CLI uses the software listed below. Each keeps its own license; the',
    'license texts follow the lists, each text shown once for every package that uses it.',
    '',
    'Generated by `node scripts/notices.mjs` from the lockfile. Do not edit by hand.',
    '',
    '| Package | Version | License |',
    '|---|---|---|',
    ...packages.map((p) => `| ${p.name} | ${p.version} | ${p.license} |`),
    '',
    '## Downloaded on first use',
    '',
    'Not part of this repository: the CLI downloads these pinned files into its cache the first time',
    'it transcribes audio.',
    '',
    '| Model | Source | License |',
    '|---|---|---|',
    ...DOWNLOADED.map((m) => `| ${m.name} | ${m.source} | ${m.license} |`),
    '',
    '## License texts',
    '',
  ];
  const groups = new Map();
  for (const p of packages) {
    const key = (p.text ?? `(no license file in the package; license: ${p.license})`).replace(/\r\n/g, '\n').trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(`${p.name}@${p.version}`);
  }
  for (const [text, names] of [...groups].sort((a, b) => a[1][0].localeCompare(b[1][0]))) {
    lines.push(`### ${names.join(', ')}`, '', '```text', text.replace(/```/g, "'''"), '```', '');
  }
  for (const m of DOWNLOADED.filter((d) => d.file)) {
    lines.push(`### ${m.name}`, '', '```text', readFileSync(join(ROOT, m.file), 'utf8').replace(/\r\n/g, '\n').trim(), '```', '');
  }
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const packages = collect();
  const bad = packages.filter((p) => !licenseAllowed(p.license));
  for (const p of bad) console.error(`notices: ${p.name}@${p.version} has a license that is not allowed: ${p.license}`);
  const text = render(packages);
  if (process.argv.includes('--check')) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (current !== text) console.error('notices: THIRD_PARTY_NOTICES.md is out of date; run node scripts/notices.mjs');
    if (bad.length > 0 || current !== text) process.exit(1);
    console.log(`notices: ${packages.length} packages OK`);
  } else {
    if (bad.length > 0) process.exit(1);
    writeFileSync(OUT, text);
    console.log(`notices: wrote ${packages.length} packages to THIRD_PARTY_NOTICES.md`);
  }
}
