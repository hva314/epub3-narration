#!/usr/bin/env node
// Builds packages/web/notices.html, the site's third-party notices, from licence files on disk:
// the repository's licenses/ folder, fflate's package, and the sources scripts/build-sherpa-wasm.sh
// compiles (sherpa-onnx's fetched dependencies and emsdk, in its work directory).
//   node scripts/web-notices.mjs [wasm-build-dir]           write the page
//   node scripts/web-notices.mjs --check [wasm-build-dir]   fail if the page is out of date or a pin disagrees
//   node scripts/web-notices.mjs --pins                     fail if a version on the page disagrees with
//                                                           its pin (needs no engine build)
// Where each runs: --pins in pnpm check (so in CI, on pull requests and on main); --check in
// .github/workflows/pages.yml, after a run that built the engine; the write by hand, after
// scripts/build-sherpa-wasm.sh, whenever a pin below changes.
// wasm-build-dir is build-sherpa-wasm.sh's work directory: by default
// $XDG_CACHE_HOME/epub3-narration/wasm-build, as there.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'packages/web/notices.html');
const DEFAULT_WASM = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'epub3-narration', 'wasm-build');

/**
 * The versions the page names that a file in this repository pins; pinProblems() checks each
 * against that file. The rows for sherpa-onnx's dependencies (ONNX Runtime, the kaldi libraries,
 * OpenFst and the rest) are not pinned here: sherpa-onnx's CMake files at SHERPA_TAG fetch them
 * by URL and SHA-256, so the tag check covers them. With an engine build at hand, --check and a
 * write also confirm each of those rows against the URL in its CMake file.
 */
export const PINS = {
  /** SHERPA_TAG in scripts/build-sherpa-wasm.sh, without its "v". */
  sherpa: '2.0.4',
  /** EMSDK_VERSION in scripts/build-sherpa-wasm.sh. */
  emscripten: '4.0.23',
  /** packages/core's fflate in pnpm-lock.yaml (the page bundles core's). */
  fflate: '0.8.3',
  /** The start of the revision in EN_BASE, packages/core/src/asr/models.ts. */
  englishModel: 'e8add53',
};
const ENGLISH_MODEL_REPO = 'https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-small-en-2023-06-26';

const GH = (path) => `https://github.com/${path}`;
const sameAsEmscripten = `as in Emscripten ${PINS.emscripten}`;

/**
 * The page's tables. `cmake` is the file in sherpa-onnx's cmake/ that fetches the row's code, and
 * the tag, version or commit its URL must name.
 */
export const GROUPS = [
  {
    title: 'In the page',
    intro: 'The page’s own script, with the libraries bundled into it.',
    rows: [{ name: 'fflate', version: PINS.fflate, what: 'Reads the EPUB’s zip and compresses the new book’s text', licence: 'MIT', text: 'fflate', url: GH('101arrowz/fflate') }],
  },
  {
    title: 'In the speech engine',
    intro: `The files under <code>engine/</code>: sherpa-onnx’s speech recognition and voice activity detection, built for WebAssembly with Emscripten ${PINS.emscripten} by the repository’s <code>scripts/build-sherpa-wasm.sh</code>. These are compiled into it.`,
    rows: [
      { name: 'sherpa-onnx', version: PINS.sherpa, what: 'Speech recognition and voice activity detection', licence: 'Apache-2.0', text: 'apache', url: GH('k2-fsa/sherpa-onnx') },
      { name: 'ONNX Runtime', version: '1.28.2', what: 'Runs the speech models (static WebAssembly library)', licence: 'MIT', text: 'onnxruntime', url: GH('microsoft/onnxruntime'), cmake: ['onnxruntime-wasm-simd.cmake', 'v1.28.2'] },
      { name: 'kaldi-native-fbank', version: '1.23.3', what: 'Audio features for the model', licence: 'Apache-2.0', text: 'apache', url: GH('csukuangfj/kaldi-native-fbank'), cmake: ['kaldi-native-fbank.cmake', 'v1.23.3'] },
      { name: 'kaldi-decoder', version: '0.6.5', what: 'Decoding support', licence: 'Apache-2.0', text: 'apache', url: GH('k2-fsa/kaldi-decoder'), cmake: ['kaldi-decoder.cmake', 'v0.6.5'] },
      { name: 'kaldi-hmm-gmm', version: '1.4.0', what: 'Decoding support', licence: 'Apache-2.0', text: 'kaldi', url: GH('csukuangfj/kaldi-hmm-gmm'), cmake: ['kaldi-hmm-gmm.cmake', 'v1.4.0'] },
      { name: 'kaldi_native_io', version: '1.23.2', what: 'Input and output support', licence: 'Apache-2.0', text: 'kaldi', url: GH('csukuangfj/kaldi_native_io'), cmake: ['kaldi-native-io.cmake', 'v1.23.2'] },
      { name: 'kaldifst', version: '1.9.2', what: 'Finite-state transducer support', licence: 'Apache-2.0', text: 'kaldi', url: GH('k2-fsa/kaldifst'), cmake: ['kaldifst.cmake', 'v1.9.2'] },
      { name: 'OpenFst', version: '1.8.5 (tag v1.8.5-2026-11-21 of csukuangfj/openfst)', what: 'Finite-state transducers', licence: 'Apache-2.0', text: 'openfst', url: GH('csukuangfj/openfst'), cmake: ['openfst.cmake', 'v1.8.5-2026-11-21'] },
      { name: 'simple-sentencepiece', version: '0.7', what: 'Tokens for the speech model', licence: 'Apache-2.0', text: 'apache', url: GH('pkufool/simple-sentencepiece'), cmake: ['simple-sentencepiece.cmake', 'v0.7'] },
      { name: 'KISS FFT', version: 'commit febd4ca', what: 'Fast Fourier transform', licence: 'BSD-3-Clause', text: 'kissfft', url: GH('mborgerding/kissfft'), cmake: ['kissfft.cmake', 'febd4caeed32e33ad8b2e0bb5ea77542c40f18ec'] },
      { name: 'utf8proc', version: '2.12.0', what: 'Unicode text handling', licence: 'MIT', text: 'utf8proc', url: GH('JuliaStrings/utf8proc'), cmake: ['utf8proc.cmake', 'v2.12.0'] },
      { name: 'Eigen', version: '5.0.1', what: 'Linear algebra (header library)', licence: 'MPL-2.0', text: 'eigen', url: 'https://gitlab.com/libeigen/eigen', cmake: ['eigen.cmake', 'eigen-5.0.1'] },
      { name: 'nlohmann/json', version: '3.12.0', what: 'JSON (header library)', licence: 'MIT', text: 'json', url: GH('nlohmann/json'), cmake: ['json.cmake', 'v3.12.0'] },
      { name: 'hclust-cpp', version: '2026-02-25', what: 'Clustering (fastcluster)', licence: 'BSD-2-Clause', text: 'hclust', url: GH('csukuangfj/hclust-cpp'), cmake: ['hclust-cpp.cmake', '2026-02-25'] },
      { name: 'Emscripten', version: PINS.emscripten, what: 'The engine’s JavaScript glue and C runtime', licence: 'MIT or NCSA', text: 'emscripten', url: GH('emscripten-core/emscripten') },
      { name: 'musl libc', version: sameAsEmscripten, what: 'C standard library', licence: 'MIT', text: 'musl', url: 'https://musl.libc.org/' },
      { name: 'LLVM libc++, libc++abi, compiler-rt', version: sameAsEmscripten, what: 'C++ standard library and runtime', licence: 'Apache-2.0 WITH LLVM-exception', text: 'llvm', url: 'https://llvm.org/' },
      { name: 'dlmalloc', version: `2.8.6, ${sameAsEmscripten}`, what: 'Memory allocator', licence: 'CC0-1.0 (public domain)', text: 'dlmalloc', url: 'https://gee.cs.oswego.edu/dl/html/malloc.html' },
    ],
  },
  {
    title: 'Speech models',
    intro: 'The files under <code>models/</code>, each checked against the size and SHA-256 pinned in the repository before the site is built, and again in your browser before it is used.',
    rows: [
      { name: `English speech model: ${ENGLISH_MODEL_REPO.split('/').pop()}`, version: `commit ${PINS.englishModel}`, what: 'Recognises English speech', licence: 'Apache-2.0', text: 'apache', url: ENGLISH_MODEL_REPO },
      { name: 'Silero VAD', version: 'silero_vad.onnx from sherpa-onnx’s asr-models release', what: 'Finds where speech is in the audio', licence: 'MIT', text: 'silero', url: GH('snakers4/silero-vad') },
    ],
  },
];

const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const anchor = (title) => title.toLowerCase().replace(/\W+/g, '-');

/** One table, as it appears in the page. */
function table(group) {
  return `
      <section aria-labelledby="${anchor(group.title)}">
        <h2 id="${anchor(group.title)}">${group.title}</h2>
        <p>${group.intro}</p>
        <table>
          <thead><tr><th scope="col">Software</th><th scope="col">Version</th><th scope="col">What it does here</th><th scope="col">Licence</th></tr></thead>
          <tbody>
${group.rows.map((r) => `            <tr><td><a href="${r.url}" rel="noreferrer">${esc(r.name)}</a></td><td>${esc(r.version)}</td><td>${esc(r.what)}</td><td><a href="#licence-${r.text}">${esc(r.licence)}</a></td></tr>`).join('\n')}
          </tbody>
        </table>
      </section>`;
}

/** The value of `NAME=value` in a shell script. */
function shellVar(script, name) {
  return script.match(new RegExp(`^${name}=(\\S+)$`, 'm'))?.[1] ?? null;
}

/** The version pnpm-lock.yaml records for a dependency of one workspace package. */
export function lockedVersion(lock, importer, dependency) {
  const lines = lock.split('\n');
  let at = lines.indexOf(`  ${importer}:`);
  if (at < 0) return null;
  for (at++; at < lines.length && !/^ {0,2}\S/.test(lines[at]); at++) {
    if (lines[at] === `      ${dependency}:`) return lines[at + 2]?.match(/^ {8}version: ([^(\s]+)/)?.[1] ?? null;
  }
  return null;
}

/**
 * Where the versions on the page disagree with the files that pin them, and whether the page
 * on disk shows the tables as this script would write them. Needs no engine build.
 */
export function pinProblems(root = ROOT, page = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '') {
  const problems = [];
  const build = readFileSync(join(root, 'scripts/build-sherpa-wasm.sh'), 'utf8');
  const tag = shellVar(build, 'SHERPA_TAG');
  if (tag !== `v${PINS.sherpa}`) problems.push(`sherpa-onnx: the page says ${PINS.sherpa}, scripts/build-sherpa-wasm.sh builds ${tag}`);
  const emsdk = shellVar(build, 'EMSDK_VERSION');
  if (emsdk !== PINS.emscripten) problems.push(`Emscripten: the page says ${PINS.emscripten}, scripts/build-sherpa-wasm.sh uses ${emsdk}`);
  const fflate = lockedVersion(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'), 'packages/core', 'fflate');
  if (fflate !== PINS.fflate) problems.push(`fflate: the page says ${PINS.fflate}, pnpm-lock.yaml has ${fflate} for packages/core`);
  const models = readFileSync(join(root, 'packages/core/src/asr/models.ts'), 'utf8');
  const base = models.match(/EN_BASE = '([^']+)'/)?.[1] ?? '';
  const [repo, revision] = base.split('/resolve/');
  if (repo !== ENGLISH_MODEL_REPO || !revision?.startsWith(PINS.englishModel)) {
    problems.push(`English model: the page says ${ENGLISH_MODEL_REPO} at ${PINS.englishModel}, packages/core/src/asr/models.ts pins ${base || 'no EN_BASE'}`);
  }
  for (const group of GROUPS) {
    if (!page.includes(table(group))) problems.push(`packages/web/notices.html: the "${group.title}" table is not as this script writes it; run node scripts/web-notices.mjs`);
  }
  return problems;
}

/** The whole page, with the licence texts read from the repository and the engine build. */
export function render(wasm) {
  const deps = join(wasm, 'sherpa-onnx/build-wasm-simd-vad-asr/_deps');
  const emlib = join(wasm, 'emsdk/upstream/emscripten/system/lib');
  const read = (path) => readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!existsSync(deps) || !existsSync(emlib)) {
    throw new Error(`no engine build in ${wasm}: run scripts/build-sherpa-wasm.sh, or pass its work directory`);
  }

  // The build is the one the page names.
  const sherpa = read(join(wasm, 'sherpa-onnx/CMakeLists.txt')).match(/set\(SHERPA_ONNX_VERSION "([^"]+)"\)/)?.[1];
  if (sherpa !== PINS.sherpa) throw new Error(`the engine build in ${wasm} is sherpa-onnx ${sherpa}, not ${PINS.sherpa}`);
  const emscripten = JSON.parse(read(join(wasm, 'emsdk/upstream/emscripten/emscripten-version.txt')));
  if (emscripten !== PINS.emscripten) throw new Error(`the engine build in ${wasm} used Emscripten ${emscripten}, not ${PINS.emscripten}`);
  for (const row of GROUPS.flatMap((group) => group.rows).filter((r) => r.cmake)) {
    const [file, version] = row.cmake;
    const urls = read(join(wasm, 'sherpa-onnx/cmake', file)).match(/https?:\/\/[^\s"]+/g) ?? [];
    const named = new RegExp(`/${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\.tar|\\.zip|/)`);
    if (!urls.some((url) => named.test(url))) {
      throw new Error(`${row.name}: the page says ${row.version}, but sherpa-onnx's cmake/${file} fetches no ${version}`);
    }
  }
  let fflateDir;
  try {
    fflateDir = dirname(createRequire(join(ROOT, 'packages/core/package.json')).resolve('fflate/package.json'));
  } catch {
    throw new Error('packages/core cannot resolve fflate, whose licence the page copies: run pnpm install first');
  }
  const fflate = JSON.parse(read(join(fflateDir, 'package.json'))).version;
  if (fflate !== PINS.fflate) throw new Error(`packages/core resolves fflate ${fflate}, not ${PINS.fflate}; run pnpm install`);

  // The dlmalloc notice is in the source file's header comment.
  const dlmalloc = read(join(emlib, 'dlmalloc.c')).split('\n');
  const dlStart = dlmalloc.findIndex((line) => line.includes('This is a version (aka dlmalloc)'));
  const dlNotice = dlmalloc.slice(dlStart, dlStart + 4).map((line) => line.replace(/^\s*\*?\s?/, '')).join('\n');

  const texts = {
    apache: { title: 'Apache License 2.0', text: read(join(ROOT, 'licenses/sherpa-onnx.txt')) },
    kaldi: { title: 'Kaldi’s legal notices and the Apache License 2.0', text: read(join(deps, 'kaldifst-src/LICENSE')) },
    openfst: { title: 'OpenFst', text: read(join(deps, 'openfst-src/COPYING')) },
    onnxruntime: { title: 'ONNX Runtime (MIT)', text: read(join(ROOT, 'licenses/onnxruntime.txt')) },
    fflate: { title: 'fflate (MIT)', text: read(join(fflateDir, 'LICENSE')) },
    json: { title: 'nlohmann/json (MIT)', text: read(join(deps, 'json-src/LICENSE.MIT')) },
    utf8proc: { title: 'utf8proc (MIT, and the Unicode data licence)', text: read(join(deps, 'utf8proc-src/LICENSE.md')) },
    kissfft: { title: 'KISS FFT (BSD-3-Clause)', text: `${read(join(deps, 'kissfft-src/COPYING'))}\n\n${read(join(deps, 'kissfft-src/LICENSES/BSD-3-Clause'))}` },
    hclust: { title: 'hclust-cpp (BSD-2-Clause)', text: read(join(deps, 'hclust_cpp-src/LICENSE')) },
    eigen: {
      title: 'Eigen (MPL-2.0, with some files under BSD or MINPACK terms)',
      text: ['COPYING.README', 'COPYING.MPL2', 'COPYING.BSD', 'COPYING.MINPACK'].map((name) => read(join(deps, 'eigen-src', name))).join('\n\n----------------------------------------------------------------------\n\n'),
    },
    emscripten: { title: 'Emscripten (MIT or University of Illinois/NCSA)', text: read(join(wasm, 'emsdk/upstream/emscripten/LICENSE')) },
    musl: { title: 'musl libc (MIT)', text: read(join(emlib, 'libc/musl/COPYRIGHT')) },
    llvm: {
      title: 'LLVM libc++, libc++abi and compiler-rt (Apache License 2.0 with LLVM Exceptions)',
      note: 'The text below is libc++’s; libc++abi’s and compiler-rt’s are the same apart from the library’s name in the legacy licence section.',
      text: read(join(emlib, 'libcxx/LICENSE.TXT')),
    },
    dlmalloc: { title: 'dlmalloc (public domain, CC0)', text: dlNotice },
    silero: { title: 'Silero VAD (MIT)', text: read(join(ROOT, 'licenses/silero-vad.txt')) },
  };

  // The Apache texts the build's sources carry are the same as sherpa-onnx's, word for word.
  const words = (text) => createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex');
  for (const path of ['kaldi_native_fbank-src/LICENSE', 'kaldi_decoder-src/LICENSE', 'simple-sentencepiece-src/LICENSE']) {
    if (words(read(join(deps, path))) !== words(texts.apache.text)) throw new Error(`${path} is not the same Apache text as licenses/sherpa-onnx.txt`);
  }
  for (const path of ['kaldi_hmm_gmm-src/LICENSE', 'kaldi_native_io-src/LICENSE']) {
    if (words(read(join(deps, path))) !== words(texts.kaldi.text)) throw new Error(`${path} is not the same Kaldi text as kaldifst's`);
  }

  const used = new Map();
  for (const row of GROUPS.flatMap((group) => group.rows)) used.set(row.text, [...(used.get(row.text) ?? []), row.name]);
  const licence = (key) => {
    const entry = texts[key];
    return `
        <h3 id="licence-${key}">${esc(entry.title)}</h3>
        <p>For ${esc(new Intl.ListFormat('en').format(used.get(key)))}.${entry.note ? ` ${esc(entry.note)}` : ''}</p>
        <pre>${esc(entry.text)}</pre>`;
  };

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="referrer" content="no-referrer">
    <meta name="color-scheme" content="light dark">
    <link rel="icon" href="data:,">
    <link rel="stylesheet" href="/src/ui/site.css">
    <title>Third-party software and licences (epub3-narration)</title>
  </head>
  <body>
    <!-- The licence texts below are copied from the files of the site's build: the repository's licenses/ folder, node_modules, and the sources scripts/build-sherpa-wasm.sh compiles (sherpa-onnx v${PINS.sherpa} and its fetched dependencies, emsdk ${PINS.emscripten}). -->
    <main class="notices">
      <p class="wordmark"><a href="./">epub3-narration</a></p>
      <h1>Third-party software and licences</h1>
      <p>This site sends your browser the software and speech models listed here. Each keeps its own licence; the licence texts follow the lists, each shown once for everything that uses it. epub3-narration itself is under the MIT licence: see <a href="https://github.com/hva314/epub3-narration/blob/main/LICENSE" rel="noreferrer">LICENSE</a> in its repository.</p>
${GROUPS.map(table).join('\n')}
      <section aria-labelledby="texts">
        <h2 id="texts">Licence texts</h2>
${[...used.keys()].map(licence).join('\n')}
      </section>
      <footer class="footer">
        <p><a href="./">Back to the converter</a></p>
        <p><a href="https://github.com/hva314/epub3-narration" rel="noreferrer">Source code on GitHub</a></p>
      </footer>
    </main>
  </body>
</html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flags = args.filter((arg) => arg.startsWith('--'));
  const unknown = flags.filter((flag) => flag !== '--check' && flag !== '--pins');
  if (unknown.length > 0 || flags.length > 1) {
    console.error(`web-notices: usage: node scripts/web-notices.mjs [--check | --pins] [wasm-build-dir]`);
    process.exit(2);
  }
  const wasm = resolve(args.find((arg) => !arg.startsWith('--')) ?? DEFAULT_WASM);
  const fail = (message) => {
    console.error(`web-notices: ${message}`);
    process.exit(1);
  };
  const problems = pinProblems();
  if (flags[0] === '--pins') {
    for (const problem of problems) console.error(`web-notices: ${problem}`);
    if (problems.length > 0) process.exit(1);
    console.log(`web-notices: the page's versions match their pins (${Object.keys(PINS).join(', ')})`);
  } else {
    let html;
    try {
      html = render(wasm);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    // A write fixes the tables; a pin that disagrees with its source needs PINS changed first.
    const pins = problems.filter((problem) => !problem.startsWith('packages/web/notices.html'));
    if (flags[0] === '--check') {
      const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
      for (const problem of pins) console.error(`web-notices: ${problem}`);
      if (current !== html) console.error('web-notices: packages/web/notices.html is out of date; run node scripts/web-notices.mjs');
      if (pins.length > 0 || current !== html) process.exit(1);
      console.log(`web-notices: packages/web/notices.html is up to date with ${wasm}`);
    } else {
      for (const problem of pins) console.error(`web-notices: ${problem}`);
      if (pins.length > 0) process.exit(1);
      writeFileSync(OUT, html);
      console.log(`web-notices: wrote packages/web/notices.html (${html.length} bytes)`);
    }
  }
}
