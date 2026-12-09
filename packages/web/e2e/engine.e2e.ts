// The built site's speech engine in Chromium and Firefox: transcribe a clip and compare the
// words with the CLI's transcript of the same clip, while recording every request the browser
// makes. Run by scripts/e2e-web.sh, which prepares the clip, the reference and the build.
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { chromium, firefox, type BrowserType } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const BASE = '/epub3-narration/';
const DIST = join(import.meta.dirname, '..', 'dist');
const clip = process.env['E2E_WEB_CLIP'];
const reference = process.env['E2E_WEB_REFERENCE'];
const out = process.env['E2E_WEB_OUT'];
if (!clip || !reference || !out) throw new Error('run this through scripts/e2e-web.sh');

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

describe.each(ENGINES)('the speech engine in %s', (name, engine) => {
  it('transcribes the clip like the CLI does, loading nothing but the site', async () => {
    const browser = await engine.launch();
    const requested: string[] = [];
    try {
      const context = await browser.newContext();
      context.on('request', (request) => requested.push(request.url()));
      const page = await context.newPage();
      const workers: string[] = [];
      page.on('worker', (worker) => workers.push(worker.url()));
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${origin}${BASE}`);
      await page.setInputFiles('#audio', clip);
      const started = performance.now();
      await page.click('#start');
      await page.waitForFunction(() => document.body.dataset['transcript'] || document.body.dataset['error'], undefined, { timeout: 240_000 });
      const seconds = (performance.now() - started) / 1000;
      const error = await page.evaluate(() => document.body.dataset['error'] ?? null);
      expect(error).toBeNull();
      expect(errors).toEqual([]);
      const transcript = JSON.parse((await page.evaluate(() => document.body.dataset['transcript']))!) as Transcript;
      await writeFile(join(out, `clip.${name}.json`), JSON.stringify(transcript, null, 2));

      const expected = JSON.parse(await readFile(reference, 'utf8')) as Transcript;
      const score = agreement(words(expected), words(transcript));
      const times = timing(expected, transcript);
      await appendFile(
        join(out, 'summary.txt'),
        `${name}: ${transcript.segments.length} passages (CLI ${expected.segments.length}), ${(score * 100).toFixed(1)}% of words shared, ` +
          `${times.found}/${times.total} words timed, median start ${times.medianMs} ms from the CLI's, ${transcript.audioSec} s of audio (CLI ${expected.audioSec} s) in ${seconds.toFixed(1)} s\n`,
      );
      expect(score).toBeGreaterThanOrEqual(0.9);
      // The same length to the millisecond or two, and words starting when the CLI's do: both
      // fail if the decoder's start delay is not trimmed as ffmpeg trims it.
      expect(Math.abs(transcript.audioSec - expected.audioSec)).toBeLessThanOrEqual(0.002);
      expect(times.found).toBeGreaterThanOrEqual(0.9 * times.total);
      expect(Math.abs(times.medianMs)).toBeLessThanOrEqual(5);

      // The only worker is the blob: one, and every request went to the site's own files.
      expect(workers.length).toBe(1);
      expect(workers.every((url) => url.startsWith('blob:'))).toBe(true);
      expect(requested.filter((url) => !url.startsWith(`${origin}${BASE}`) && !url.startsWith('blob:') && !url.startsWith('data:'))).toEqual([]);
      expect(seen.filter((request) => !request.served)).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
