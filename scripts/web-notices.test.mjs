import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PINS, lockedVersion, pinProblems } from './web-notices.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PINNED = ['scripts/build-sherpa-wasm.sh', 'pnpm-lock.yaml', 'packages/core/src/asr/models.ts'];
const PAGE = readFileSync(join(ROOT, 'packages/web/notices.html'), 'utf8');

describe('lockedVersion', () => {
  const lock = [
    'importers:',
    '',
    '  packages/cli:',
    '    dependencies:',
    '      fflate:',
    '        specifier: 0.8.2',
    '        version: 0.8.2',
    '',
    '  packages/core:',
    '    dependencies:',
    '      fflate:',
    '        specifier: 0.8.3',
    '        version: 0.8.3(peer@1.0.0)',
    '',
    'packages:',
    '',
    '  fflate@0.8.3:',
  ].join('\n');

  it("reads the version of one workspace package's dependency, without its peer suffix", () => {
    expect(lockedVersion(lock, 'packages/core', 'fflate')).toBe('0.8.3');
    expect(lockedVersion(lock, 'packages/cli', 'fflate')).toBe('0.8.2');
  });

  it('gives null for an importer or a dependency the lock does not have', () => {
    expect(lockedVersion(lock, 'packages/web', 'fflate')).toBeNull();
    expect(lockedVersion(lock, 'packages/core', 'jsdom')).toBeNull();
  });
});

describe('pinProblems', () => {
  let root;

  // A copy of the files that pin the page's versions, changed one at a time.
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'web-notices-'));
    for (const path of PINNED) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      copyFileSync(join(ROOT, path), join(root, path));
    }
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const change = (path, from, to) => {
    const text = readFileSync(join(root, path), 'utf8');
    expect(text).toContain(from);
    writeFileSync(join(root, path), text.replace(from, to));
  };

  it('finds nothing when the page and its pins agree', () => {
    expect(pinProblems(root, PAGE)).toEqual([]);
  });

  it('catches a sherpa-onnx tag the page does not name', () => {
    change('scripts/build-sherpa-wasm.sh', `SHERPA_TAG=v${PINS.sherpa}\n`, 'SHERPA_TAG=v9.9.9\n');
    expect(pinProblems(root, PAGE)).toEqual([`sherpa-onnx: the page says ${PINS.sherpa}, scripts/build-sherpa-wasm.sh builds v9.9.9`]);
  });

  it('catches an Emscripten version the page does not name', () => {
    change('scripts/build-sherpa-wasm.sh', `EMSDK_VERSION=${PINS.emscripten}\n`, 'EMSDK_VERSION=9.9.9\n');
    expect(pinProblems(root, PAGE)).toEqual([`Emscripten: the page says ${PINS.emscripten}, scripts/build-sherpa-wasm.sh uses 9.9.9`]);
  });

  it("catches packages/core's fflate moving in the lock", () => {
    const entry = (version) => `  packages/core:\n    dependencies:\n      fflate:\n        specifier: ${version}\n        version: ${version}\n`;
    change('pnpm-lock.yaml', entry(PINS.fflate), entry('9.9.9'));
    expect(pinProblems(root, PAGE)).toEqual([`fflate: the page says ${PINS.fflate}, pnpm-lock.yaml has 9.9.9 for packages/core`]);
  });

  it('catches an English model revision the page does not name', () => {
    change('packages/core/src/asr/models.ts', `/resolve/${PINS.englishModel}`, '/resolve/0000000');
    const problems = pinProblems(root, PAGE);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^English model: the page says .* at ${PINS.englishModel}, packages/core/src/asr/models.ts pins .*/resolve/0000000`));
  });

  it.each([
    ['sherpa-onnx', PINS.sherpa, 'In the speech engine'],
    ['fflate', PINS.fflate, 'In the page'],
  ])('catches a hand edit of the %s version cell in the page', (_name, version, table) => {
    const cell = `<td>${version}</td>`;
    expect(PAGE).toContain(cell);
    expect(pinProblems(root, PAGE.replace(cell, '<td>9.9.9</td>'))).toEqual([
      `packages/web/notices.html: the "${table}" table is not as this script writes it; run node scripts/web-notices.mjs`,
    ]);
  });
});
