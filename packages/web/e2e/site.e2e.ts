// The built site in Chromium and Firefox: make a read-along book from the sample's EPUB and a
// clip of its audiobook, once from the CLI's transcript (the book must be the CLI's, byte for
// byte) and once listening with the speech engine (the words must be the CLI's, the book must
// pass the CLI's checks), while recording every request the browser makes. Run by
// scripts/e2e-web.sh, which prepares the inputs, the CLI's results and the build.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { chromium, firefox, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const BASE = '/epub3-narration/';
/** The CLI's check of a finished book (zip layout, stored audio, CRCs, overlay durations). */
const INSPECT = join(import.meta.dirname, '..', '..', 'cli', 'src', 'inspect.mjs');
const DIST = process.env['E2E_WEB_DIST'] ?? join(import.meta.dirname, '..', 'dist');
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this through scripts/e2e-web.sh`);
  return value;
};
const clip = env('E2E_WEB_CLIP');
const reference = env('E2E_WEB_REFERENCE');
const book = env('E2E_WEB_BOOK');
const bookReference = env('E2E_WEB_BOOK_REFERENCE');
const modified = env('E2E_WEB_MODIFIED');
const out = env('E2E_WEB_OUT');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

interface Seen {
  method: string;
  url: string;
  served: boolean;
}

/** Serves dist/ under BASE, as GitHub Pages would, and records every request it gets. */
function serve(seen: Seen[]): Promise<Server> {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const record: Seen = { method: request.method ?? '', url: url.pathname + url.search, served: false };
    seen.push(record);
    let body = 0;
    request.on('data', (chunk: Buffer) => (body += chunk.length));
    request.on('end', async () => {
      if (request.method !== 'GET' || body > 0 || !url.pathname.startsWith(BASE)) {
        response.writeHead(405).end();
        return;
      }
      const relative = normalize(decodeURIComponent(url.pathname.slice(BASE.length)) || 'index.html');
      if (relative.startsWith('..') || relative.includes(`${sep}..`)) {
        response.writeHead(404).end();
        return;
      }
      const path = join(DIST, relative.endsWith(sep) || relative === '.' ? 'index.html' : relative);
      try {
        if (!(await stat(path)).isFile()) throw new Error('not a file');
        const bytes = await readFile(path);
        record.served = true;
        response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(bytes);
      } catch {
        response.writeHead(404).end();
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

interface Transcript {
  segments: Array<{ text: string; words?: Array<{ w: string; startMs: number }> }>;
  audioSec: number;
}

/**
 * For each word the CLI heard, the browser's same word nearest in time (within 300 ms): how
 * many were found, and the median of browser start minus CLI start. A decoder that runs ahead
 * or behind shifts the median; MP3 decoder delay alone is 25-50 ms.
 */
function timing(expected: Transcript, actual: Transcript): { found: number; total: number; medianMs: number } {
  const heard = actual.segments.flatMap((segment) => segment.words ?? []);
  const deltas: number[] = [];
  const wanted = expected.segments.flatMap((segment) => segment.words ?? []);
  for (const word of wanted) {
    let best: number | null = null;
    for (const other of heard) {
      const delta = other.startMs - word.startMs;
      if (other.w === word.w && Math.abs(delta) <= 300 && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
    }
    if (best !== null) deltas.push(best);
  }
  deltas.sort((x, y) => x - y);
  return { found: deltas.length, total: wanted.length, medianMs: deltas[deltas.length >> 1] ?? NaN };
}

const words = (transcript: Transcript): string[] =>
  transcript.segments.flatMap((segment) => segment.text.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean));

/** Words the two lists share (as multisets), over the longer list. */
function agreement(a: string[], b: string[]): number {
  const counts = new Map<string, number>();
  for (const word of a) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) {
    const left = counts.get(word) ?? 0;
    if (left > 0) {
      shared += 1;
      counts.set(word, left - 1);
    }
  }
  return shared / Math.max(a.length, b.length, 1);
}

let server: Server;
let origin: string;
const seen: Seen[] = [];

beforeAll(async () => {
  server = await serve(seen);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const ENGINES: Array<[string, BrowserType]> = [
  ['chromium', chromium],
  ['firefox', firefox],
];

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

interface Run {
  page: Page;
  workers: string[];
  requested: string[];
  errors: string[];
  seconds: number;
  epub: Uint8Array;
  transcripts: Transcript[];
}

/** Makes the book on the site's page, saves it as a person would, and returns what happened. */
async function make(browser: Browser, inputs: { transcripts?: string }): Promise<Run> {
  const context = await browser.newContext({ acceptDownloads: true });
  const requested: string[] = [];
  context.on('request', (request) => requested.push(request.url()));
  const page = await context.newPage();
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${BASE}`);
  await page.setInputFiles('#book', book);
  await page.setInputFiles('#audio', clip);
  if (inputs.transcripts) await page.setInputFiles('#transcripts', inputs.transcripts);
  await page.$eval('#modified', (input, value) => ((input as HTMLInputElement).value = value), modified);
  const started = performance.now();
  await page.click('#start');
  await page.waitForFunction(() => document.body.dataset['done'] || document.body.dataset['error'], undefined, { timeout: 240_000 });
  const seconds = (performance.now() - started) / 1000;
  expect(await page.evaluate(() => document.body.dataset['error'] ?? null)).toBeNull();
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  expect(download.suggestedFilename()).toBe('carol (read-along).epub');
  const epub = new Uint8Array(await readFile((await download.path())!));
  const transcripts = JSON.parse((await page.evaluate(() => document.body.dataset['transcripts']))!) as Transcript[];
  return { page, workers, requested, errors, seconds, epub, transcripts };
}

/** Nothing but the site's own files was asked for, and the site served every one. */
function onlyTheSite(run: Run): void {
  expect(run.errors).toEqual([]);
  expect(run.requested.filter((url) => !url.startsWith(`${origin}${BASE}`) && !url.startsWith('blob:') && !url.startsWith('data:'))).toEqual([]);
  expect(seen.filter((request) => !request.served)).toEqual([]);
}

describe.each(ENGINES)('the site in %s', (name, engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await engine.launch();
  });
  afterAll(() => browser.close());

  it("makes the CLI's book, byte for byte, from the CLI's transcript, without starting the speech engine", async () => {
    const run = await make(browser, { transcripts: reference });
    const expected = new Uint8Array(await readFile(bookReference));
    await appendFile(join(out, 'summary.txt'), `${name}: book from the CLI's transcript: ${run.epub.length} bytes, sha256 ${sha256(run.epub).slice(0, 16)} (CLI ${sha256(expected).slice(0, 16)}) in ${run.seconds.toFixed(1)} s\n`);
    expect(sha256(run.epub)).toBe(sha256(expected));
    expect(run.workers).toEqual([]);
    onlyTheSite(run);
  });

  it('listens to the clip like the CLI does, and makes a book that passes its checks', async () => {
    const run = await make(browser, {});
    const transcript = run.transcripts[0]!;
    await writeFile(join(out, `clip.${name}.json`), JSON.stringify(transcript, null, 2));
    const path = join(out, `clip.${name}.epub`);
    await writeFile(path, run.epub);

    const expected = JSON.parse(await readFile(reference, 'utf8')) as Transcript;
    const score = agreement(words(expected), words(transcript));
    const times = timing(expected, transcript);
    const cliBook = sha256(new Uint8Array(await readFile(bookReference)));
    await appendFile(
      join(out, 'summary.txt'),
      `${name}: ${transcript.segments.length} passages (CLI ${expected.segments.length}), ${(score * 100).toFixed(1)}% of words shared, ` +
        `${times.found}/${times.total} words timed, median start ${times.medianMs} ms from the CLI's, ${transcript.audioSec} s of audio (CLI ${expected.audioSec} s); ` +
        `book ${sha256(run.epub) === cliBook ? "identical to the CLI's" : "differs from the CLI's"}, all in ${run.seconds.toFixed(1)} s\n`,
    );
    expect(score).toBeGreaterThanOrEqual(0.9);
    // The same length to the millisecond or two, and words starting when the CLI's do: both
    // fail if the decoder's start delay is not trimmed as ffmpeg trims it.
    expect(Math.abs(transcript.audioSec - expected.audioSec)).toBeLessThanOrEqual(0.002);
    expect(times.found).toBeGreaterThanOrEqual(0.9 * times.total);
    expect(Math.abs(times.medianMs)).toBeLessThanOrEqual(5);

    const inspected = await promisify(execFile)(process.execPath, [INSPECT, path]);
    expect(inspected.stdout).toContain('OK: ');

    // The only worker is the blob: one, and every request went to the site's own files.
    expect(run.workers.length).toBe(1);
    expect(run.workers.every((url) => url.startsWith('blob:'))).toBe(true);
    onlyTheSite(run);
  });
});
