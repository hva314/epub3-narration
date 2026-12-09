#!/usr/bin/env node
// Checks the layout of a read-along EPUB, reading the zip bytes itself rather than trusting a
// zip library (the CLI runs it on every file it writes; it also runs on its own):
//   node packages/cli/src/inspect.mjs <file.epub>
// - mimetype is the first entry, STORED, flags 0, with no extra field in its local or central header;
// - every audio file (by its manifest media type) is STORED, so readers can play it in place;
// - every entry's CRC-32 is right;
// - no ZIP64 record in a file under 4 GiB;
// - the <par>s of each SMIL file are counted, and the overlays' media:duration values add up to
//   the book's total, to the ms as written.
// Prints the file's SHA-256 and a summary; exits 1 with every failure found. Runs locally and
// reads the file in pieces, so a book of several GB is fine.
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, inflateRawSync } from 'node:zlib';

const FOUR_GIB = 2 ** 32;
const PIECE = 1 << 20;
const MIMETYPE = 'application/epub+zip';
const SMIL = 'application/smil+xml';
const SIG = { local: 0x04034b50, central: 0x02014b50, end: 0x06054b50, end64: 0x06064b50, locator64: 0x07064b50 };

/** Bytes in memory, read like a file. */
export function bufferSource(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { size: buf.length, read: (pos, len) => buf.subarray(pos, Math.min(pos + len, buf.length)), close() {} };
}

/** A file, read in pieces. */
export function fileSource(path) {
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  return {
    size,
    read(pos, len) {
      const out = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
      let got = 0;
      while (got < out.length) {
        const n = readSync(fd, out, got, out.length - got, pos + got);
        if (n === 0) break;
        got += n;
      }
      return out.subarray(0, got);
    },
    close: () => closeSync(fd),
  };
}

class ZipError extends Error {}

/** Reads `len` bytes at `pos`, or fails naming `what`. */
function readExactly(src, pos, len, what) {
  const b = src.read(pos, len);
  if (b.length !== len) throw new ZipError(`${what} runs past the end of the file`);
  return b;
}

function u64(b, at, what) {
  if (at + 8 > b.length) throw new ZipError(`${what}: a ZIP64 field is missing`);
  return Number(b.readBigUInt64LE(at));
}

/** The [id, data] pairs of an extra field. */
function extraFields(extra, what) {
  const out = [];
  for (let p = 0; p < extra.length; ) {
    if (p + 4 > extra.length) throw new ZipError(`${what}: damaged extra field`);
    const len = extra.readUInt16LE(p + 2);
    if (p + 4 + len > extra.length) throw new ZipError(`${what}: damaged extra field`);
    out.push([extra.readUInt16LE(p), extra.subarray(p + 4, p + 4 + len)]);
    p += 4 + len;
  }
  return out;
}

/** The zip's entries in central-directory order, each with what its local header says. */
export function readZip(src) {
  // The end record is the last 22 bytes, or up to 64 KiB earlier when the zip has a comment.
  const tailLen = Math.min(src.size, 22 + 0xffff);
  const tailPos = src.size - tailLen;
  const tail = src.read(tailPos, tailLen);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG.end && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError('no end of central directory: not a zip file, or a cut-off one');
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0) throw new ZipError('a zip split over several disks');
  let count = tail.readUInt16LE(end + 10);
  let cdSize = tail.readUInt32LE(end + 12);
  let cdOffset = tail.readUInt32LE(end + 16);
  let zip64End = false;
  const endPos = tailPos + end;
  if (endPos >= 20) {
    const locator = src.read(endPos - 20, 20);
    if (locator.readUInt32LE(0) === SIG.locator64) {
      zip64End = true;
      const at = u64(locator, 8, 'ZIP64 locator');
      const record = readExactly(src, at, 56, 'the ZIP64 end record');
      if (record.readUInt32LE(0) !== SIG.end64) throw new ZipError('a ZIP64 locator that points at no ZIP64 end record');
      count = u64(record, 32, 'ZIP64 end record');
      cdSize = u64(record, 40, 'ZIP64 end record');
      cdOffset = u64(record, 48, 'ZIP64 end record');
    }
  }
  const cd = readExactly(src, cdOffset, cdSize, 'the central directory');
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG.central) throw new ZipError(`central directory entry ${i + 1} is damaged`);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    if (p + 46 + nameLen + extraLen + commentLen > cd.length) throw new ZipError(`central directory entry ${i + 1} is damaged`);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    const e = {
      name,
      flags: cd.readUInt16LE(p + 8),
      method: cd.readUInt16LE(p + 10),
      crc: cd.readUInt32LE(p + 16),
      compressed: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      offset: cd.readUInt32LE(p + 42),
      extraLen,
      zip64: false,
    };
    // ZIP64 extended information holds, in this order, each field written as 0xFFFFFFFF.
    for (const [id, data] of extraFields(cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen), name)) {
      if (id !== 0x0001) continue;
      e.zip64 = true;
      let q = 0;
      for (const field of ['size', 'compressed', 'offset']) {
        if (e[field] !== 0xffffffff) continue;
        e[field] = u64(data, q, name);
        q += 8;
      }
    }
    const head = readExactly(src, e.offset, 30, `the local header of ${name}`);
    if (head.readUInt32LE(0) !== SIG.local) throw new ZipError(`${name}: no local header where the central directory says`);
    const localNameLen = head.readUInt16LE(26);
    const localExtraLen = head.readUInt16LE(28);
    const rest = readExactly(src, e.offset + 30, localNameLen + localExtraLen, `the local header of ${name}`);
    e.local = {
      name: rest.toString('utf8', 0, localNameLen),
      flags: head.readUInt16LE(6),
      method: head.readUInt16LE(8),
      crc: head.readUInt32LE(14),
      compressed: head.readUInt32LE(18),
      size: head.readUInt32LE(22),
      extraLen: localExtraLen,
      zip64: extraFields(rest.subarray(localNameLen), name).some(([id]) => id === 0x0001),
    };
    e.dataOffset = e.offset + 30 + localNameLen + localExtraLen;
    entries.push(e);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, zip64End };
}

/** An entry's bytes, inflated; checked against its size. */
function entryBytes(src, e) {
  const raw = readExactly(src, e.dataOffset, e.compressed, e.name);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new ZipError(`${e.name}: compression method ${e.method}, neither stored nor deflated`);
  let out;
  try {
    out = inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size + 1) });
  } catch {
    throw new ZipError(`${e.name}: does not inflate to its ${e.size} bytes`);
  }
  if (out.length !== e.size) throw new ZipError(`${e.name}: inflates to ${out.length} bytes, not ${e.size}`);
  return out;
}

/** CRC-32 of an entry's data, read in pieces when it is stored. */
function entryCrc(src, e) {
  if (e.method !== 0) return crc32(entryBytes(src, e));
  if (e.compressed !== e.size) throw new ZipError(`${e.name}: stored, but its sizes differ`);
  let crc = 0;
  for (let at = 0; at < e.size; at += PIECE) {
    crc = crc32(readExactly(src, e.dataOffset + at, Math.min(PIECE, e.size - at), e.name), crc);
  }
  return crc;
}

function sha256(src) {
  const hash = createHash('sha256');
  for (let at = 0; at < src.size; at += PIECE) hash.update(src.read(at, Math.min(PIECE, src.size - at)));
  return hash.digest('hex');
}

// ------------------------------------------------------------------ XML, just enough

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, e) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? whole;
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
  });
}

function attributes(s) {
  const out = {};
  for (const m of s.matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeEntities(m[2] ?? m[3]);
  return out;
}

const withoutComments = (xml) => xml.replace(/<!--[\s\S]*?-->/g, '');

/** Elements named `name` under any prefix: their attributes and text. */
function elements(xml, name) {
  const re = new RegExp(`<((?:[\\w.-]+:)?${name})(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</\\1\\s*>)`, 'g');
  return [...xml.matchAll(re)].map((m) => ({ attrs: attributes(m[2]), text: decodeEntities(m[3] ?? '').trim() }));
}

/** The zip entry an href names, relative to the folder of `fromEntry` (percent-escapes decoded). */
export function resolveHref(fromEntry, href) {
  const parts = fromEntry.split('/').slice(0, -1);
  for (const segment of href.split(/[?#]/)[0].split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else {
      try {
        parts.push(decodeURIComponent(segment));
      } catch {
        parts.push(segment);
      }
    }
  }
  return parts.join('/');
}

// ------------------------------------------------------------------ clock values

const FULL_CLOCK = /^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d+))?$/;
const PARTIAL_CLOCK = /^([0-5]\d):([0-5]\d)(?:\.(\d+))?$/;
const TIMECOUNT = /^(\d+)(?:\.(\d+))?(h|min|s|ms)?$/;

/** A decimal fraction of one unit as whole thousandths, rounded half up. */
function thousandths(frac) {
  if (!frac) return 0;
  const whole = Number(frac.slice(0, 3).padEnd(3, '0'));
  return (frac[3] ?? '0') >= '5' ? whole + 1 : whole;
}

/** A SMIL clock value in ms, rounded as the reading page rounds it (overlays.ts); null if it is none. */
export function parseClockMs(value) {
  const v = value.trim();
  let m;
  let ms;
  if ((m = FULL_CLOCK.exec(v))) ms = Number(m[1]) * 3_600_000 + Number(m[2]) * 60_000 + Number(m[3]) * 1000 + thousandths(m[4]);
  else if ((m = PARTIAL_CLOCK.exec(v))) ms = Number(m[1]) * 60_000 + Number(m[2]) * 1000 + thousandths(m[3]);
  else if ((m = TIMECOUNT.exec(v))) {
    const [, int, frac, unit = 's'] = m;
    if (unit === 's') ms = Number(int) * 1000 + thousandths(frac);
    else if (unit === 'ms') ms = Number(int) + ((frac?.[0] ?? '0') >= '5' ? 1 : 0);
    else ms = Math.round(Number(`${int}.${frac ?? '0'}`) * (unit === 'h' ? 3_600_000 : 60_000));
  } else return null;
  return Number.isSafeInteger(ms) ? ms : null;
}

const clock = (ms) =>
  `${Math.floor(ms / 3_600_000)}:${String(Math.floor(ms / 60_000) % 60).padStart(2, '0')}:` +
  `${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;

// ------------------------------------------------------------------ the checks

/**
 * Everything the tool checks, on a source from bufferSource or fileSource. Never throws for a
 * bad book: what is wrong is in `failures`.
 */
export function inspect(src) {
  const failures = [];
  const report = { sha256: sha256(src), bytes: src.size, entries: 0, audio: [], overlays: [], pars: 0, totalMs: null, failures };
  let zip;
  try {
    zip = readZip(src);
  } catch (e) {
    if (!(e instanceof ZipError)) throw e;
    failures.push(e.message);
    return report;
  }
  const { entries } = zip;
  report.entries = entries.length;
  const byName = new Map(entries.map((e) => [e.name, e]));

  // mimetype
  const first = entries[0];
  if (!first || first.name !== 'mimetype' || first.offset !== 0) failures.push('mimetype is not the first entry');
  const mimetype = byName.get('mimetype');
  if (mimetype) {
    if (mimetype.method !== 0 || mimetype.local.method !== 0) failures.push('mimetype is not stored');
    if (mimetype.flags !== 0 || mimetype.local.flags !== 0) failures.push('mimetype has flags set (local or central header)');
    if (mimetype.extraLen !== 0) failures.push('mimetype has an extra field in its central header');
    if (mimetype.local.extraLen !== 0) failures.push('mimetype has an extra field in its local header');
  }

  // ZIP64 only where 32 bits cannot hold an offset or size
  if (src.size < FOUR_GIB && (zip.zip64End || entries.some((e) => e.zip64 || e.local.zip64))) {
    failures.push('ZIP64 records in a file under 4 GiB');
  }

  // each entry: local header matches the central one, CRC right
  const text = new Map();
  for (const e of entries) {
    const l = e.local;
    if (l.name !== e.name || l.method !== e.method || l.flags !== e.flags) {
      failures.push(`${e.name}: the local header differs from the central directory`);
    } else if ((e.flags & 8) === 0 && (l.crc !== e.crc || (!l.zip64 && (l.compressed !== e.compressed || l.size !== e.size)))) {
      failures.push(`${e.name}: the local header's CRC or sizes differ from the central directory`);
    }
    try {
      const crc = entryCrc(src, e);
      if (crc !== e.crc) failures.push(`${e.name}: CRC-32 is ${hex(crc)}, the zip says ${hex(e.crc)}`);
    } catch (err) {
      if (!(err instanceof ZipError)) throw err;
      failures.push(err.message);
    }
  }
  if (mimetype && mimetype.method === 0 && mimetype.compressed === mimetype.size) {
    const content = readExactly(src, mimetype.dataOffset, mimetype.size, 'mimetype').toString('latin1');
    if (content !== MIMETYPE) failures.push(`mimetype holds ${JSON.stringify(content)}, not ${MIMETYPE}`);
  }

  const readText = (name) => {
    if (!text.has(name)) {
      const e = byName.get(name);
      text.set(name, e ? new TextDecoder().decode(entryBytes(src, e)) : null);
    }
    return text.get(name);
  };

  // package document
  let opfPath;
  let opf;
  try {
    const container = readText('META-INF/container.xml');
    opfPath = container && elements(withoutComments(container), 'rootfile')[0]?.attrs['full-path'];
    opf = opfPath ? readText(opfPath) : null;
  } catch (err) {
    if (!(err instanceof ZipError)) throw err;
  }
  if (!opf) {
    failures.push('no package document (META-INF/container.xml and its rootfile)');
    return report;
  }
  const pkg = withoutComments(opf);
  const items = elements(pkg, 'item').map(({ attrs }) => ({
    id: attrs.id ?? '',
    entry: resolveHref(opfPath, attrs.href ?? ''),
    mediaType: (attrs['media-type'] ?? '').toLowerCase(),
  }));

  for (const item of items.filter((i) => i.mediaType.startsWith('audio/'))) {
    const e = byName.get(item.entry);
    report.audio.push({ entry: item.entry, mediaType: item.mediaType, bytes: e?.size ?? 0, stored: e?.method === 0 });
    if (!e) failures.push(`${item.entry}: audio in the manifest, not in the zip`);
    else if (e.method !== 0) failures.push(`${item.entry}: audio not stored (compression method ${e.method})`);
  }

  // overlays: pars and durations
  const durations = new Map();
  for (const { attrs, text: value } of elements(pkg, 'meta')) {
    if (attrs.property !== 'media:duration') continue;
    const ms = parseClockMs(value);
    if (ms === null) failures.push(`media:duration ${JSON.stringify(value)} is no clock value`);
    if (attrs.refines) durations.set(attrs.refines.replace(/^#/, ''), { value, ms });
    else {
      if (report.totalMs !== null) failures.push('more than one media:duration for the whole book');
      report.totalMs = ms;
      report.total = value;
    }
  }
  for (const item of items.filter((i) => i.mediaType === SMIL)) {
    const overlay = { id: item.id, entry: item.entry, pars: 0, duration: durations.get(item.id)?.value ?? null, ms: durations.get(item.id)?.ms ?? null };
    report.overlays.push(overlay);
    let smil = null;
    try {
      smil = readText(item.entry);
    } catch (err) {
      if (!(err instanceof ZipError)) throw err;
    }
    if (smil === null) failures.push(`${item.entry}: media overlay in the manifest, not readable in the zip`);
    else overlay.pars = (withoutComments(smil).match(/<(?:[\w.-]+:)?par(?=[\s/>])/g) ?? []).length;
    if (overlay.duration === null) failures.push(`${item.entry}: no media:duration for overlay #${item.id}`);
  }
  report.pars = report.overlays.reduce((sum, o) => sum + o.pars, 0);
  if (report.overlays.length === 0) failures.push('no media overlays in the manifest');
  else if (report.totalMs === null) failures.push('no media:duration for the whole book');
  else if (report.overlays.every((o) => o.ms !== null)) {
    const sum = report.overlays.reduce((s, o) => s + o.ms, 0);
    report.sumMs = sum;
    if (sum !== report.totalMs) {
      failures.push(`the overlays' media:duration values add up to ${clock(sum)}, the book's is ${report.total} (${clock(report.totalMs)})`);
    }
  }
  return report;
}

const hex = (n) => n.toString(16).padStart(8, '0');

export function main(args, out = console.log, err = console.error) {
  if (args.length !== 1) {
    err('usage: node packages/cli/src/inspect.mjs <file.epub>');
    return 2;
  }
  let src;
  try {
    src = fileSource(args[0]);
  } catch (e) {
    err(`inspect: cannot read ${args[0]}: ${e.message}`);
    return 1;
  }
  let report;
  try {
    report = inspect(src);
  } finally {
    src.close();
  }
  out(`${basename(args[0])}: ${report.bytes} bytes, ${report.entries} entries`);
  out(`  sha256 ${report.sha256}`);
  const stored = report.audio.filter((a) => a.stored).length;
  out(`  audio: ${report.audio.length} files, ${stored} stored, ${report.audio.reduce((s, a) => s + a.bytes, 0)} bytes`);
  for (const o of report.overlays) out(`  ${o.entry}: ${o.pars} pars, media:duration ${o.duration ?? 'none'}`);
  out(`  ${report.pars} pars in ${report.overlays.length} overlays; media:duration of the book ${report.total ?? 'none'}`);
  if (report.failures.length > 0) {
    for (const f of report.failures) err(`FAIL ${f}`);
    return 1;
  }
  out('OK: mimetype first and stored, audio stored, CRCs right, no ZIP64, durations add up');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
