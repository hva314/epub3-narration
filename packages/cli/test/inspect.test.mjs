// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildEpub, readAlongBook } from '@epub3-narration/test-epub';
import { bufferSource, inspect, parseClockMs, resolveHref } from '../src/inspect.mjs';

const SCRIPT = fileURLToPath(new URL('../src/inspect.mjs', import.meta.url).href);

// The books come from test-epub (fflate writes the zip), not from the code under test. Broken
// layouts are made by editing their bytes. fflate writes no zip comment, so the end record is
// the last 22 bytes.
const BOOK = readAlongBook({ chapters: 3, sentencesPerChapter: 4, audioOnlyPars: true });
const run = (bytes) => inspect(bufferSource(bytes));

function centralEntries(b) {
  const end = b.length - 22;
  const out = [];
  let p = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    out.push(p);
    p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  out.push(p);
  return out;
}

const EXTRA = Buffer.from([0x99, 0x99, 0, 0]); // an unknown extra block of no data

/** The book with an extra field in mimetype's local header; every later offset moves by 4. */
function localExtra(bytes) {
  const b = Buffer.from(bytes);
  const at = 30 + b.readUInt16LE(26) + b.readUInt16LE(28);
  const out = Buffer.concat([b.subarray(0, at), EXTRA, b.subarray(at)]);
  out.writeUInt16LE(b.readUInt16LE(28) + 4, 28);
  for (const p of centralEntries(b).slice(0, -1)) {
    const offset = out.readUInt32LE(p + 4 + 42);
    if (offset > 0) out.writeUInt32LE(offset + 4, p + 4 + 42);
  }
  out.writeUInt32LE(out.readUInt32LE(out.length - 22 + 16) + 4, out.length - 22 + 16);
  return out;
}

/** The book with an extra field in the first central directory entry (mimetype's). */
function centralExtra(bytes) {
  const b = Buffer.from(bytes);
  const [p] = centralEntries(b);
  const at = p + 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30);
  const out = Buffer.concat([b.subarray(0, at), EXTRA, b.subarray(at)]);
  out.writeUInt16LE(b.readUInt16LE(p + 30) + 4, p + 30);
  out.writeUInt32LE(out.readUInt32LE(out.length - 22 + 12) + 4, out.length - 22 + 12);
  return out;
}

/** The book after 4 other bytes: mimetype's local header no longer at offset 0. */
function leadingBytes(bytes) {
  const b = Buffer.from(bytes);
  const out = Buffer.concat([EXTRA, b]);
  for (const p of centralEntries(b).slice(0, -1)) out.writeUInt32LE(out.readUInt32LE(p + 4 + 42) + 4, p + 4 + 42);
  out.writeUInt32LE(out.readUInt32LE(out.length - 22 + 16) + 4, out.length - 22 + 16);
  return out;
}

/** The book with its first two central directory entries swapped. */
function mimetypeSecond(bytes) {
  const b = Buffer.from(bytes);
  const [p0, p1, p2] = centralEntries(b);
  const out = Buffer.from(b);
  Buffer.concat([b.subarray(p1, p2), b.subarray(p0, p1)]).copy(out, p0);
  return out;
}

/** The book with a ZIP64 end record and locator before its end record (valid, needless). */
function zip64End(bytes) {
  const b = Buffer.from(bytes);
  const end = b.length - 22;
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(b.readUInt16LE(end + 8)), 24);
  record.writeBigUInt64LE(BigInt(b.readUInt16LE(end + 10)), 32);
  record.writeBigUInt64LE(BigInt(b.readUInt32LE(end + 12)), 40);
  record.writeBigUInt64LE(BigInt(b.readUInt32LE(end + 16)), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(end), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([b.subarray(0, end), record, locator, b.subarray(end)]);
}

/** Where an entry's data starts (its local header comes before the central directory). */
function dataOf(b, name) {
  const header = b.indexOf(Buffer.from(name)) - 30;
  return header + 30 + b.readUInt16LE(header + 26) + b.readUInt16LE(header + 28);
}

function centralOf(b, name) {
  return centralEntries(b).find((p) => b.toString('utf8', p + 46, p + 46 + b.readUInt16LE(p + 28)) === name);
}

describe('inspect', () => {
  it('passes a read-along book in Storyteller layout, counting its pars and adding up its durations', () => {
    const report = run(BOOK.bytes);
    expect(report.failures).toEqual([]);
    expect(report.sha256).toBe(createHash('sha256').update(BOOK.bytes).digest('hex'));
    // one audio-only par before each heading, then one par per sentence
    expect(report.overlays.map((o) => [o.entry, o.pars])).toEqual(
      BOOK.chapters.map((c) => [`OEBPS/${c.smilHref}`, c.sentences.length + 1]),
    );
    expect(report.pars).toBe(18);
    expect(report.totalMs).toBe(BOOK.durationMs);
    expect(report.audio.map((a) => [a.entry, a.stored])).toEqual(BOOK.audio.map((a) => [`OEBPS/${a.href}`, true]));
  });

  it('passes one audio file for the whole book, and word mode (a par per word)', () => {
    expect(run(readAlongBook({ splitAudio: false, clockStyle: 'mixed' }).bytes).failures).toEqual([]);
    const words = readAlongBook({ chapters: 1, sentencesPerChapter: 2, wordMode: true });
    const report = run(words.bytes);
    expect(report.failures).toEqual([]);
    expect(report.pars).toBe(words.chapters[0].sentences.reduce((n, s) => n + s.text.split(' ').length, 0));
  });

  it('fails deflated audio', () => {
    const book = readAlongBook({ chapters: 2, audioCompression: 'deflated' });
    expect(run(book.bytes).failures).toEqual(book.audio.map((a) => `OEBPS/${a.href}: audio not stored (compression method 8)`));
  });

  it('fails audio the manifest lists and the zip lacks', () => {
    const book = readAlongBook({ chapters: 1, textOnly: true });
    expect(run(book.bytes).failures).toEqual([`OEBPS/${book.audio[0].href}: audio in the manifest, not in the zip`]);
  });

  it.each([
    ['flags in its local header', (b) => (b.writeUInt16LE(0x0800, 6), b), ['mimetype has flags set (local or central header)']],
    ['flags in its central header', (b) => (b.writeUInt16LE(0x0800, centralEntries(b)[0] + 8), b), ['mimetype has flags set (local or central header)']],
    ['an extra field in its local header', localExtra, ['mimetype has an extra field in its local header']],
    ['an extra field in its central header', centralExtra, ['mimetype has an extra field in its central header']],
    ['second in the central directory', mimetypeSecond, ['mimetype is not the first entry']],
    ['not at the start of the file', leadingBytes, ['mimetype is not the first entry']],
  ])('fails mimetype with %s', (_name, edit, expected) => {
    const failures = run(edit(Buffer.from(BOOK.bytes))).failures;
    expect(failures).toEqual(expect.arrayContaining(expected));
    // a flag set on one header only also makes the two headers differ
    expect(failures.every((f) => f.startsWith('mimetype'))).toBe(true);
  });

  it('fails mimetype deflated', () => {
    const b = Buffer.from(BOOK.bytes);
    b.writeUInt16LE(8, 8);
    b.writeUInt16LE(8, centralEntries(b)[0] + 10);
    expect(run(b).failures).toContain('mimetype is not stored');
  });

  it('fails a stored entry whose bytes changed, and a CRC the central directory gets wrong', () => {
    const audio = `OEBPS/${BOOK.audio[1].href}`;
    const b = Buffer.from(BOOK.bytes);
    b[dataOf(b, audio) + 1000] ^= 0xff;
    const p = centralOf(b, 'META-INF/container.xml');
    b.writeUInt32LE((b.readUInt32LE(p + 16) ^ 1) >>> 0, p + 16);
    const failures = run(b).failures;
    expect(failures).toEqual(
      expect.arrayContaining([expect.stringMatching(new RegExp(`^${audio}: CRC-32 is [0-9a-f]{8}, the zip says`)), expect.stringMatching(/^META-INF\/container.xml: CRC-32 is/)]),
    );
  });

  it('fails ZIP64 records in a file under 4 GiB, though they are valid', () => {
    expect(run(zip64End(BOOK.bytes)).failures).toEqual(['ZIP64 records in a file under 4 GiB']);
  });

  it('fails what is no zip, or a cut-off one', () => {
    expect(run(Buffer.from('not a zip at all, just text')).failures).toEqual([expect.stringMatching(/^no end of central directory/)]);
    expect(run(BOOK.bytes.subarray(0, BOOK.bytes.length - 30)).failures).toEqual([expect.stringMatching(/^no end of central directory/)]);
    expect(run(BOOK.bytes.subarray(1000)).failures).toEqual([expect.stringMatching(/runs past the end|damaged|no local header/)]);
  });

  describe('durations', () => {
    const smil = (pars) =>
      `<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><seq>` +
      '<par><text src="ch1.xhtml#x"/><audio src="a.mp3" clipBegin="0s" clipEnd="1s"/></par>'.repeat(pars) +
      `<!-- <par/> --></seq></body></smil>`;
    const book = (meta) =>
      buildEpub({
        chapters: [
          { title: 'One', body: '<p>x</p>', mediaOverlay: 'mo1' },
          { title: 'Two', body: '<p>y</p>', mediaOverlay: 'mo2' },
        ],
        resources: [
          { id: 'mo1', href: 'mo1.smil', mediaType: 'application/smil+xml', data: smil(2) },
          { id: 'mo2', href: 'mo2.smil', mediaType: 'application/smil+xml', data: smil(3) },
        ],
        metaExtra: meta.map(([refines, value]) => `<meta property="media:duration"${refines ? ` refines="#${refines}"` : ''}>${value}</meta>`).join(''),
      });

    it('adds up values written in different clock forms, to the ms', () => {
      const report = run(book([[null, '0:00:03.500'], ['mo1', '1250ms'], ['mo2', '00:02.25']]));
      expect(report.failures).toEqual([]);
      expect(report.overlays.map((o) => o.pars)).toEqual([2, 3]);
      expect(report.totalMs).toBe(3500);
    });

    it.each([
      ['a total one ms off', [[null, '0:00:03.501'], ['mo1', '1.250s'], ['mo2', '2.25s']], "the overlays' media:duration values add up to 0:00:03.500, the book's is 0:00:03.501 (0:00:03.501)"],
      ['no value for an overlay', [[null, '0:00:03.500'], ['mo1', '1.250s']], 'OEBPS/mo2.smil: no media:duration for overlay #mo2'],
      ['no total', [['mo1', '1.250s'], ['mo2', '2.25s']], 'no media:duration for the whole book'],
      ['a value that is no clock value', [[null, 'soon'], ['mo1', '1.250s'], ['mo2', '2.25s']], 'media:duration "soon" is no clock value'],
      ['two totals', [[null, '3.5s'], [null, '3.5s'], ['mo1', '1.250s'], ['mo2', '2.25s']], 'more than one media:duration for the whole book'],
    ])('fails %s', (_name, meta, failure) => {
      expect(run(book(meta)).failures).toContain(failure);
    });
  });

  it('reads a prefixed package document with either quote style, entities and percent-escapes', () => {
    const opf =
      `<?xml version='1.0'?><opf:package xmlns:opf='http://www.idpf.org/2007/opf' version='3.0'><opf:metadata>` +
      `<!-- <opf:meta property='media:duration'>9:99</opf:meta> -->` +
      `<opf:meta property='media:duration'>0:00:02.000</opf:meta>` +
      `<opf:meta property="media:duration" refines='#mo&amp;1'>2s</opf:meta></opf:metadata><opf:manifest>` +
      `<opf:item id='mo&amp;1' href='Over%20lays/ch&amp;1.smil' media-type='application/smil+xml'/>` +
      `<opf:item id="au" href="../Audio/track%201.mp3" media-type="audio/mpeg"/>` +
      `</opf:manifest></opf:package>`;
    const bytes = buildEpub({
      chapters: [{ title: 'One', body: '<p>x</p>' }],
      rawOpf: opf,
      extraEntries: {
        'OEBPS/Over lays/ch&1.smil': `<s:smil xmlns:s="http://www.w3.org/ns/SMIL"><s:body><s:par/><s:par></s:par><s:parallel/></s:body></s:smil>`,
        'Audio/track 1.mp3': new Uint8Array(64),
      },
    });
    const report = run(bytes);
    // found through ../ and %20, and deflated by fflate's extraEntries
    expect(report.failures).toEqual(['Audio/track 1.mp3: audio not stored (compression method 8)']);
    expect(report.overlays).toEqual([{ id: 'mo&1', entry: 'OEBPS/Over lays/ch&1.smil', pars: 2, duration: '2s', ms: 2000 }]);
  });
});

describe('parseClockMs', () => {
  it.each([
    ['5:34:31.396', 20_071_396],
    ['12:19:03.120', 44_343_120],
    ['09:58', 598_000],
    ['76.2s', 76_200],
    ['7.75h', 27_900_000],
    ['13min', 780_000],
    ['2345ms', 2345],
    ['12.345', 12_345],
    ['0:00:00.0005', 1],
    ['0:00:00.0004', 0],
    [' 1.5s ', 1500],
  ])('%j → %d', (value, ms) => {
    expect(parseClockMs(value)).toBe(ms);
  });

  it.each(['', '1:60:00', '60:00', '-1s', '1e3s', '1.5 s', 'abc', '1:2:3', '.5s'])('refuses %j', (value) => {
    expect(parseClockMs(value)).toBeNull();
  });
});

describe('resolveHref', () => {
  it.each([
    ['OEBPS/content.opf', 'Text/a.xhtml', 'OEBPS/Text/a.xhtml'],
    ['content.opf', 'a%20b.smil', 'a b.smil'],
    ['OEBPS/content.opf', '../Audio/x.mp3', 'Audio/x.mp3'],
    ['OEBPS/content.opf', './a.xhtml#frag', 'OEBPS/a.xhtml'],
    ['OEBPS/content.opf', 'bad%zzname.smil', 'OEBPS/bad%zzname.smil'],
  ])('%s + %s → %s', (from, href, entry) => {
    expect(resolveHref(from, href)).toBe(entry);
  });
});

describe('command line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'epub3-narration-inspect-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('prints the SHA-256 and the counts, and exits 0 for a good book read in pieces', () => {
    // over 1 MiB of audio per chapter: the CRCs and the hash take several reads
    const book = readAlongBook({ chapters: 2, sentencesPerChapter: 7, sentenceMs: 10_000 });
    expect(book.bytes.length).toBeGreaterThan(2 * 1024 * 1024);
    const path = join(dir, 'good.epub');
    writeFileSync(path, book.bytes);
    const r = cli(path);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`sha256 ${createHash('sha256').update(book.bytes).digest('hex')}`);
    expect(r.stdout).toContain('16 pars in 2 overlays');
    expect(r.stdout).toMatch(/^OK: /m);
  });

  it('exits 1 naming each failure', () => {
    const path = join(dir, 'bad.epub');
    writeFileSync(path, readAlongBook({ chapters: 2, audioCompression: 'deflated' }).bytes);
    const r = cli(path);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split('\n')).toEqual([
      'FAIL OEBPS/Audio/00000-00001.wav: audio not stored (compression method 8)',
      'FAIL OEBPS/Audio/00000-00002.wav: audio not stored (compression method 8)',
    ]);
  });

  it('exits 1 for a missing file and 2 without one', () => {
    expect(cli(join(dir, 'none.epub')).status).toBe(1);
    expect(cli().status).toBe(2);
  });
});
