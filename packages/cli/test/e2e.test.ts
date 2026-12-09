import { buildEpub } from '@epub3-narration/test-epub';
import { mkdtemp, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { main as runInspector } from '../src/inspect.mjs';
import { runCli } from '../src/main.ts';
import type { ModelPaths } from '../src/asr/models.ts';
import type { TranscriptFile } from '@epub3-narration/core/book';

const MODIFIED = '2026-12-04T00:00:00Z';
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const SENTENCES = [
  ['Alpha', 'river', 'flows', 'quietly', 'under', 'the', 'old', 'bridge'],
  ['Bravo', 'harbor', 'lights', 'shimmer', 'across', 'the', 'dark', 'water'],
  ['Charlie', 'garden', 'smells', 'sweet', 'after', 'the', 'summer', 'rain'],
  ['Delta', 'market', 'opens', 'early', 'beside', 'the', 'stone', 'square'],
  ['Echo', 'mountain', 'keeps', 'its', 'snow', 'through', 'the', 'warm', 'months'],
  ['Foxtrot', 'library', 'closes', 'late', 'on', 'weekday', 'evenings'],
];

function transcript(): TranscriptFile {
  const segments = [];
  let t = 0;
  for (const words of SENTENCES) {
    const ws = words.map((w, i) => ({ w: w.toLowerCase(), startMs: t + i * 250, endMs: t + i * 250 + 200 }));
    segments.push({ startMs: t, endMs: t + words.length * 250, text: words.join(' '), words: ws });
    t += words.length * 250 + 100;
  }
  return { version: 1, track: '0', wordTimes: true, audioSec: t / 1000, segments };
}

async function fixture(options: { version?: 2 | 3; fixedLayout?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-e2e-'));
  dirs.push(dir);
  const chapters = [0, 1].map((c) => ({
    id: `ch${c + 1}`,
    title: `Chapter ${c + 1}`,
    body: `<h1>Chapter ${c + 1}</h1>${SENTENCES.slice(c * 3, c * 3 + 3).map((words) => `<p>${words.join(' ')}.</p>`).join('')}`,
  }));
  const book = join(dir, 'book.epub');
  await writeFile(book, buildEpub({ version: options.version ?? 2, fixedLayout: options.fixedLayout === true, meta: { title: 'Plain Book', language: 'en' }, chapters }));
  const tx = join(dir, 'book.json');
  await writeFile(tx, JSON.stringify(transcript()));
  const audio = join(dir, 'book.m4a');
  await writeFile(audio, new Uint8Array(4096));
  return { dir, book, tx, audio };
}

function run(argv: string[], cwd: string) {
  const logs: string[] = [];
  const warnings: string[] = [];
  return runCli(argv, { cwd, log: (line) => logs.push(line), warn: (line) => warnings.push(line) }).then((code) => ({ code, logs, warnings }));
}

function inspect(path: string): string {
  const lines: string[] = [];
  const code = runInspector([path], (line: string) => lines.push(line), (line: string) => lines.push(line));
  if (code !== 0) throw new Error(`the inspector failed:\n${lines.join('\n')}`);
  return lines.join('\n');
}

/** A made-up word per number, letters only: every five words of the long book occur once. */
const madeUp = (prefix: string, n: number): string => {
  let s = '';
  for (let x = n + 26; x > 0; x = Math.floor(x / 26)) s = String.fromCharCode(97 + (x % 26)) + s;
  return `${prefix}${s}`;
};
const LONG = Array.from({ length: 80 }, (_, s) => Array.from({ length: 8 }, (_, x) => madeUp('b', s * 8 + x)));
const OTHER = Array.from({ length: 70 }, (_, s) => Array.from({ length: 8 }, (_, x) => madeUp('z', s * 8 + x)));

/** Passages read 250 ms a word, one per sentence; `track` names the transcript. */
function spokenTranscript(sentences: readonly string[][], track = 0): TranscriptFile {
  const segments = [];
  let t = 0;
  for (const words of sentences) {
    const ws = words.map((w, i) => ({ w, startMs: t + i * 250, endMs: t + i * 250 + 200 }));
    segments.push({ startMs: t, endMs: t + words.length * 250, text: words.join(' '), words: ws });
    t += words.length * 250 + 100;
  }
  return { version: 1, track: String(track), wordTimes: true, audioSec: t / 1000, segments };
}

async function longBook(audioFiles = 1) {
  const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-live-'));
  dirs.push(dir);
  const chapters = [0, 1].map((c) => ({
    id: `ch${c + 1}`,
    title: `Chapter ${c + 1}`,
    body: LONG.slice(c * 40, c * 40 + 40).map((words) => `<p>${words.join(' ')}.</p>`).join(''),
  }));
  const book = join(dir, 'long.epub');
  await writeFile(book, buildEpub({ version: 3, meta: { title: 'Long Book', language: 'en' }, chapters }));
  const audio: string[] = [];
  for (let i = 0; i < audioFiles; i++) {
    audio.push(join(dir, `part${i + 1}.m4a`));
    await writeFile(audio[i]!, new Uint8Array(4096));
  }
  return { dir, book, audio };
}

/** `make` with a fake recogniser that hands over each passage as the real one does. */
async function makeWith(transcripts: TranscriptFile[], extra: string[] = []) {
  const { dir, book, audio } = await longBook(transcripts.length);
  const logs: string[] = [];
  const warnings: string[] = [];
  const paths: ModelPaths = { spec: null, encoder: 'e', decoder: 'd', joiner: 'j', tokens: 't', vad: 'v' };
  const code = await runCli(['make', book, ...audio.flatMap((a) => ['--audio', a]), '--lang', 'en', '--modified', MODIFIED, ...extra], {
    cwd: dir,
    log: (line) => logs.push(line),
    warn: (line) => warnings.push(line),
    ensureModel: async () => paths,
    transcribe: async (_path, track, options) => {
      const tx = transcripts[track]!;
      for (const segment of tx.segments) options.onSegment?.(segment);
      return tx;
    },
  });
  return { code, logs, warnings };
}

describe('the live match check while transcribing', () => {
  it('reports how much of the book it has found, and warns of nothing for the right audio', async () => {
    const result = await makeWith([spokenTranscript(LONG)]);
    expect(result.code).toBe(0);
    expect(result.warnings).toEqual([]);
    const lines = result.logs.filter((l) => l.startsWith('  match so far:'));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.at(-1)).toMatch(/^ {2}match so far: \d+ sentences, 100% of words in the book$/);
  });

  it('warns once when the audio seems to be another book’s, and fails when nothing matches', async () => {
    const result = await makeWith([spokenTranscript(OTHER)]);
    const warned = result.warnings.filter((w) => w.startsWith('warning: the audio does not seem to match the book'));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/\(0% of \d[\d,]* transcribed words are in its text\); check --audio, or press Ctrl\+C to stop$/);
    expect(result.code).toBe(1);
  });

  it('takes the warning back when the book starts after a long introduction', async () => {
    const result = await makeWith([spokenTranscript([...OTHER.slice(0, 60), ...LONG])]);
    expect(result.code).toBe(0);
    expect(result.warnings.map((w) => w.split(' ')[0])).toEqual(['warning:', 'note:']);
    expect(result.warnings[1]).toMatch(/^note: the audio matches the book after all/);
  });

  it('keeps the warning with --quiet and leaves out the progress lines', async () => {
    const result = await makeWith([spokenTranscript(OTHER)], ['--quiet']);
    expect(result.warnings.some((w) => w.startsWith('warning: the audio does not seem to match the book'))).toBe(true);
    expect(result.logs.filter((l) => l.startsWith('  match so far:'))).toEqual([]);
  });

  it('warns when the finished match says most of the audio is another book’s', async () => {
    // one short file of the book among five of other speech
    const tracks = [spokenTranscript(LONG.slice(0, 5), 0), ...[0, 1, 2, 3, 4].map((x) => spokenTranscript(OTHER.slice(x * 14, x * 14 + 14), x + 1))];
    const result = await makeWith(tracks);
    expect(result.code).toBe(0);
    expect(result.warnings.at(-1)).toMatch(/^warning: most of the audio does not match the book's text \(1 of \d+ tracks matched\); check that --audio is this book's audiobook$/);
  });
});

describe('epub3-narration end to end', () => {
  it('aligns, writes a cue file and builds a valid EPUB 3 from an EPUB 2 book', async () => {
    const { dir, book, tx, audio } = await fixture();
    const cues = join(dir, 'book.cues.json');
    const aligned = await run(['align', book, '--audio', audio, '--transcript', tx, '--lang', 'en', '--modified', MODIFIED, '-o', cues], dir);
    expect(aligned.code).toBe(0);
    expect(aligned.warnings).toEqual([]);
    expect((await stat(cues)).isFile()).toBe(true);
    const cue = JSON.parse(await readFile(cues, 'utf8')) as { cues: unknown[]; tracks: Array<{ path: string }>; book: { sha256: string }; segmentationLocale: string };
    expect(cue.cues).toHaveLength(6);
    expect(cue.tracks).toEqual([expect.objectContaining({ path: 'book.m4a' })]);
    expect(cue.book.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(cue.segmentationLocale).toBe('en');

    const out = join(dir, 'out.epub');
    const built = await run(['build', book, '--cues', cues, '-o', out], dir);
    expect(built.code).toBe(0);
    expect(built.warnings).toEqual([]);
    expect(inspect(out)).toContain('OK: mimetype first and stored');
    const files = unzipSync(await readFile(out));
    const opf = strFromU8(files['OEBPS/content.opf']!);
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain('properties="nav"');
    expect(opf).toContain('media-overlay=');
    expect(files['OEBPS/nav.xhtml']).toBeDefined();
    expect(files['OEBPS/toc.ncx']).toBeUndefined();
    expect(files['OEBPS/readalong/0001.smil']).toBeDefined();
    expect(opf).toContain('media-type="audio/mp4"');
  });

  it('make does the same in one command and defaults the output beside the book', async () => {
    const { dir, book, tx, audio } = await fixture();
    const result = await run(['make', book, '--audio', audio, '--transcript', tx, '--lang', 'en', '--modified', MODIFIED, '--quiet'], dir);
    expect(result.code).toBe(0);
    expect(result.warnings).toEqual([]);
    const out = join(dir, 'book (read-along).epub');
    expect((await stat(out)).isFile()).toBe(true);
    expect(inspect(out)).toContain('OK:');
  });

  it('refuses a cue file made for another book unless asked to continue', async () => {
    const { dir, book, tx, audio } = await fixture();
    const cues = join(dir, 'book.cues.json');
    expect((await run(['align', book, '--audio', audio, '--transcript', tx, '--lang', 'en', '-o', cues], dir)).code).toBe(0);
    const cue = JSON.parse(await readFile(cues, 'utf8'));
    cue.book.sha256 = '0'.repeat(64);
    await writeFile(cues, JSON.stringify(cue));
    const failed = await run(['build', book, '--cues', cues, '-o', join(dir, 'nope.epub')], dir);
    expect(failed.code).toBe(1);
    expect(failed.warnings.join('\n')).toMatch(/different book/);
    const forced = await run(['build', book, '--cues', cues, '--allow-different-book', '--modified', MODIFIED, '-o', join(dir, 'ok.epub')], dir);
    expect(forced.code).toBe(0);
    expect(forced.warnings.join('\n')).toMatch(/different book/);
  });

  /** A book and its cue file, plus a cue file track pointing at a private file elsewhere. */
  async function outsideTrack(kind: 'relative' | 'absolute' | 'symlink') {
    const { dir, book, tx, audio } = await fixture();
    const cues = join(dir, 'book.cues.json');
    expect((await run(['align', book, '--audio', audio, '--transcript', tx, '--lang', 'en', '-o', cues], dir)).code).toBe(0);
    const outside = await mkdtemp(join(tmpdir(), 'epub3-narration-private-'));
    dirs.push(outside);
    const secret = join(outside, 'voice-memo.m4a');
    await writeFile(secret, Uint8Array.from([0x53, 0x45, 0x43, 0x52, 0x45, 0x54]));
    await symlink(secret, join(dir, 'linked.m4a'));
    const path = kind === 'relative' ? relative(dir, secret) : kind === 'absolute' ? secret : 'linked.m4a';
    const cue = JSON.parse(await readFile(cues, 'utf8')) as { tracks: Array<{ path: string }> };
    cue.tracks.push({ ...cue.tracks[0]!, path });
    await writeFile(cues, JSON.stringify(cue));
    return { dir, book, cues };
  }

  // A cue file from someone else must not be able to copy the user's own files into the book.
  it.each(['relative', 'absolute', 'symlink'] as const)('refuses cue file audio outside its folder (%s path)', async (kind) => {
    const { dir, book, cues } = await outsideTrack(kind);
    const out = join(dir, 'out.epub');
    const refused = await run(['build', book, '--cues', cues, '--modified', MODIFIED, '-o', out], dir);
    expect(refused.code).toBe(1);
    expect(refused.warnings.join('\n')).toMatch(/outside the cue file's folder/);
    await expect(stat(out)).rejects.toThrow();
  });

  it('reads cue file audio in its folder whose name starts with two dots', async () => {
    const { dir, book, tx, audio } = await fixture();
    const cues = join(dir, 'book.cues.json');
    expect((await run(['align', book, '--audio', audio, '--transcript', tx, '--lang', 'en', '-o', cues], dir)).code).toBe(0);
    await writeFile(join(dir, '..intro.m4a'), await readFile(audio));
    const cue = JSON.parse(await readFile(cues, 'utf8')) as { tracks: Array<{ path: string }> };
    cue.tracks[0]!.path = '..intro.m4a';
    await writeFile(cues, JSON.stringify(cue));
    const built = await run(['build', book, '--cues', cues, '--modified', MODIFIED, '-o', join(dir, 'out.epub')], dir);
    expect(built.warnings.join('\n')).toBe('');
    expect(built.code).toBe(0);
  });

  it('reads cue file audio outside its folder with --trust-cue-paths, and lists it', async () => {
    const { dir, book, cues } = await outsideTrack('symlink');
    const trusted = await run(['build', book, '--cues', cues, '--trust-cue-paths', '--modified', MODIFIED, '-o', join(dir, 'out.epub')], dir);
    expect(trusted.code).toBe(0);
    expect(trusted.logs.join('\n')).toContain('audio 2: ');
    expect(trusted.logs.join('\n')).toContain('linked.m4a');
  });

  it('refuses a book of 4 GiB or more before writing it, and says what to do', async () => {
    const { dir, book, tx, audio } = await fixture();
    const cues = join(dir, 'book.cues.json');
    expect((await run(['align', book, '--audio', audio, '--transcript', tx, '--lang', 'en', '-o', cues], dir)).code).toBe(0);
    // A sparse file: 4 GiB long on paper, a few blocks on disk.
    await truncate(audio, 4 * 1024 ** 3);
    const out = join(dir, 'out.epub');
    const refused = await run(['build', book, '--cues', cues, '--modified', MODIFIED, '-o', out], dir);
    expect(refused.code).toBe(1);
    expect(refused.warnings.join('\n')).toMatch(/the book is too large: .*without ZIP64.*lower bit rate, or split the book/);
    await expect(stat(out)).rejects.toThrow();
    await expect(stat(`${out}.part`)).rejects.toThrow();
  });

  it('refuses a fixed-layout book and a missing transcript with --no-asr', async () => {
    const fixed = await fixture({ fixedLayout: true });
    const refused = await run(['align', fixed.book, '--audio', fixed.audio, '--transcript', fixed.tx, '--lang', 'en', '-o', join(fixed.dir, 'c.json')], fixed.dir);
    expect(refused.code).toBe(1);
    expect(refused.warnings.join('\n')).toMatch(/fixed page layout/);

    const plain = await fixture();
    const noAsr = await run(['make', plain.book, '--audio', plain.audio, '--no-asr', '-o', join(plain.dir, 'no.epub')], plain.dir);
    expect(noAsr.code).toBe(1);
    expect(noAsr.warnings.join('\n')).toMatch(/no transcript/);
  });

  it('transcribes through the injected runtime and writes a transcript', async () => {
    const { dir, audio } = await fixture();
    const tx = transcript();
    const paths: ModelPaths = { spec: null, encoder: 'e', decoder: 'd', joiner: 'j', tokens: 't', vad: 'v' };
    const out = join(dir, 'one.transcript.json');
    const logs: string[] = [];
    const code = await runCli(['transcribe', audio, '--lang', 'en', '-o', out], {
      cwd: dir,
      log: (line) => logs.push(line),
      ensureModel: async () => paths,
      transcribe: async (_path, track) => ({ ...tx, track: String(track) }),
    });
    expect(code).toBe(0);
    const written = JSON.parse(await readFile(out, 'utf8')) as TranscriptFile;
    expect(written.segments).toHaveLength(SENTENCES.length);
    expect(written.track).toBe('0');
  });
});
