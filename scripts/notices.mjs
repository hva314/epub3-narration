#!/usr/bin/env node
// Builds THIRD_PARTY_NOTICES.md from the app's production dependencies, the
// code compiled into the reading page, and the vendored foliate-js and fonts.
//   node scripts/notices.mjs           write the file
//   node scripts/notices.mjs --check   fail if it is out of date or a license is not allowed
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'THIRD_PARTY_NOTICES.md');

/** Licenses the app may ship. Copyleft licenses (GPL, AGPL, LGPL) are not on it. */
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

/** Packages compiled into the app that pnpm cannot see. */
const EXTRA = [
  {
    name: 'foliate-js',
    version: '78914aef (vendored in packages/foliate)',
    license: 'MIT',
    file: 'packages/foliate/LICENSE',
  },
  {
    name: 'zip.js',
    version: '(vendored in foliate-js)',
    license: 'BSD-3-Clause',
    text: `Copyright (c) 2023 Gildas Lormeau. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  },
  {
    name: 'Literata (font, via @fontsource/literata)',
    version: '5.3.0',
    license: 'OFL-1.1',
    file: 'packages/reader-web/node_modules/@fontsource/literata/LICENSE',
  },
  {
    name: 'Atkinson Hyperlegible (font, via @fontsource/atkinson-hyperlegible)',
    version: '5.3.0',
    license: 'OFL-1.1',
    file: 'packages/reader-web/node_modules/@fontsource/atkinson-hyperlegible/LICENSE',
  },
  {
    // Gradle dependency of the read-aloud module (apps/mobile/modules/read-aloud/android/build.gradle).
    name: 'AndroidX Media3 (media3-exoplayer, media3-session)',
    version: '1.11.1',
    license: 'Apache-2.0',
    file: 'apps/mobile/modules/read-aloud/LICENSE-media3.txt',
  },
  {
    // Speech recognition for audiobook matching (apps/mobile/modules/narration/android/build.gradle
    // extracts the release AAR's Kotlin classes and JNI libraries).
    name: 'sherpa-onnx (Android AAR: Kotlin API and JNI library)',
    version: '2.0.3',
    license: 'Apache-2.0',
    file: 'apps/mobile/modules/narration/LICENSE-sherpa-onnx.txt',
  },
  {
    name: 'ONNX Runtime (libonnxruntime.so, inside the sherpa-onnx AAR)',
    version: '1.28.2',
    license: 'MIT',
    file: 'apps/mobile/modules/narration/LICENSE-onnxruntime.txt',
  },
  {
    // Compiled into libsherpa-onnx-jni.so (see the sherpa-onnx repository's cmake/ files).
    name: 'Libraries inside libsherpa-onnx-jni.so: kissfft, utf8proc, nlohmann-json, hclust-cpp, Eigen',
    version: 'as pinned by sherpa-onnx 2.0.3',
    license: 'BSD-3-Clause AND MIT AND MPL-2.0',
    text: `sherpa-onnx 2.0.3 compiles these libraries into its JNI library:
- kissfft: BSD-3-Clause, Copyright (c) 2003-2010 Mark Borgerding
- utf8proc: MIT, Copyright (c) 2014-2021 Steven G. Johnson, Jiahao Chen, Tony Kelman, Jonas Fonseca, and other contributors
- nlohmann/json: MIT, Copyright (c) 2013-2022 Niels Lohmann
- hclust-cpp: BSD-2-Clause style, Copyright (c) Daniel Muellner, Christoph Dalitz
- Eigen: MPL-2.0 (source available at https://gitlab.com/libeigen/eigen)
Their full licence texts are in the sherpa-onnx source distribution (https://github.com/k2-fsa/sherpa-onnx, tag v2.0.3).`,
  },
];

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
  for (const e of [...pnpmLicenses('mobile'), ...pnpmLicenses('@focus/reader-web')]) {
    if (e.name.startsWith('@focus/') || e.name === 'mobile') continue;
    seen.set(`${e.name}@${e.version}`, { ...e, text: licenseText(e.dir) });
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
    'Focus Reader includes the software listed below. Each keeps its own license; the',
    'license texts follow the list, each text shown once for every package that uses it.',
    '',
    'Generated by `node scripts/notices.mjs` from the lockfile. Do not edit by hand.',
    '',
    '| Package | Version | License |',
    '|---|---|---|',
    ...packages.map((p) => `| ${p.name} | ${p.version} | ${p.license} |`),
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
