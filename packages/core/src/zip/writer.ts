// Writes a zip archive entry by entry to an async sink. Large entries come from a ZipSource and
// pass through one chunk at a time, so memory stays flat however much audio a book carries.
//
// The bytes match fflate's zipSync for the same entries in the same order: full local headers
// (CRC and sizes written before the data, no data descriptors, which some readers cannot follow
// for stored entries), DOS times in the local time zone, the UTF-8 flag only on names that are
// not ASCII, no extra fields or comments. A ZipSource is read twice: once for its CRC, once to
// write it; it must give the same bytes both times or the write fails.
import { deflateSync } from 'fflate';
import { crc32 } from './crc32.ts';

/** Bytes too large to hold at once: their exact size, and a way to read them from the start. */
export interface ZipSource {
  readonly size: number;
  /** Yields the bytes in order; called once for the CRC and once to write them. */
  chunks(): AsyncIterable<Uint8Array>;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array | ZipSource;
  /** Store bytes as they are instead of deflating them. A ZipSource is always stored. */
  store?: boolean;
}

/** Receives the archive in order. The writer waits for each call before making the next. */
export type ZipSink = (chunk: Uint8Array) => Promise<void>;

export interface ZipOptions {
  /** Time written into every entry: a DOS time in the local time zone, 1980 to 2099. */
  mtime: Date;
  /** Largest archive allowed, in bytes; at most MAX_ZIP_BYTES. */
  maxBytes?: number;
}

/** The most a zip without ZIP64 records can hold: every offset and size must fit in 32 bits. */
export const MAX_ZIP_BYTES = 0xfffffffe;
/** 0xFFFF in the end record means "see the ZIP64 record". */
const MAX_ENTRIES = 0xfffe;
const LOCAL = 30;
const CENTRAL = 46;
const END = 22;

/** The archive would not fit the limits of a zip without ZIP64. */
export class ZipLimitError extends Error {}

interface Prepared {
  name: string;
  nameBytes: Uint8Array;
  utf8: boolean;
  method: 0 | 8;
  crc: number;
  size: number;
  /** In-memory entries: the bytes to write (deflated or not). */
  payload: Uint8Array | null;
  source: ZipSource | null;
  offset: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function dosTime(date: Date): number {
  const year = date.getFullYear() - 1980;
  if (!(year >= 0 && year <= 119)) throw new RangeError('zip entry times must fall between 1980 and 2099');
  return (
    ((year << 25) | ((date.getMonth() + 1) << 21) | (date.getDate() << 16) | (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) >>>
    0
  );
}

function isSource(data: Uint8Array | ZipSource): data is ZipSource {
  return !ArrayBuffer.isView(data);
}

function prepare(entry: ZipEntry): Prepared {
  const nameBytes = encoder.encode(entry.name);
  if (nameBytes.length > 0xffff) throw new ZipLimitError(`zip entry name is longer than 65535 bytes: ${entry.name.slice(0, 80)}…`);
  const base = { name: entry.name, nameBytes, utf8: nameBytes.length !== entry.name.length, offset: 0 };
  if (isSource(entry.data)) {
    const size = entry.data.size;
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`${entry.name}: the size ${size} is not a byte count`);
    return { ...base, method: 0, crc: 0, size, payload: null, source: entry.data };
  }
  const bytes = entry.data;
  const method = entry.store ? 0 : 8;
  return { ...base, method, crc: crc32(bytes), size: bytes.length, payload: method ? deflateSync(bytes) : bytes, source: null };
}

function compressedSize(entry: Prepared): number {
  return entry.payload ? entry.payload.length : entry.size;
}

function header(entry: Prepared, dos: number, central: boolean): Uint8Array {
  const out = new Uint8Array((central ? CENTRAL : LOCAL) + entry.nameBytes.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
  let at = 4;
  if (central) {
    view.setUint16(at, 20, true); // made by: zip 2.0, MS-DOS attributes
    at += 2;
  }
  view.setUint16(at, 20, true); // needed to extract: zip 2.0
  view.setUint16(at + 2, entry.utf8 ? 0x0800 : 0, true); // bit 11: the name is UTF-8
  view.setUint16(at + 4, entry.method, true);
  view.setUint32(at + 6, dos, true);
  view.setUint32(at + 10, entry.crc, true);
  view.setUint32(at + 14, compressedSize(entry), true);
  view.setUint32(at + 18, entry.size, true);
  view.setUint16(at + 22, entry.nameBytes.length, true);
  at += 26; // extra field length stays 0
  if (central) {
    // comment length, disk number, internal and external attributes stay 0
    view.setUint32(at + 10, entry.offset, true);
    at += 14;
  }
  out.set(entry.nameBytes, at);
  return out;
}

function endRecord(count: number, centralSize: number, centralOffset: number): Uint8Array {
  const out = new Uint8Array(END);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, count, true);
  view.setUint16(10, count, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, centralOffset, true);
  return out;
}

async function sourceCrc(entry: Prepared, source: ZipSource): Promise<number> {
  let crc = 0;
  let read = 0;
  for await (const chunk of source.chunks()) {
    read += chunk.length;
    if (read > entry.size) break;
    crc = crc32(chunk, crc);
  }
  if (read !== entry.size) throw new Error(`${entry.name}: read ${read} bytes, but its size is ${entry.size}`);
  return crc;
}

/**
 * Writes `entries` as a zip, in order, to `sink`; returns the archive's size in bytes.
 * Every limit is checked before the first byte is written. Throws ZipLimitError when the
 * archive would need ZIP64, and Error when a source changes between its two reads.
 */
export async function writeZip(entries: readonly ZipEntry[], sink: ZipSink, options: ZipOptions): Promise<number> {
  const dos = dosTime(options.mtime);
  const limit = options.maxBytes ?? MAX_ZIP_BYTES;
  if (!(limit >= 0)) throw new RangeError(`maxBytes must be a byte count, not ${limit}`);
  const maxBytes = Math.min(limit, MAX_ZIP_BYTES);
  if (entries.length > MAX_ENTRIES) throw new ZipLimitError(`a zip without ZIP64 holds at most ${MAX_ENTRIES} entries, not ${entries.length}`);
  const prepared = entries.map(prepare);
  // Compare names as written: lone surrogates in different strings encode to the same bytes.
  const seen = new Set<string>();
  for (const entry of prepared) {
    const written = decoder.decode(entry.nameBytes);
    if (seen.has(written)) throw new Error(`two zip entries are named ${written}`);
    seen.add(written);
  }
  let offset = 0;
  let centralSize = 0;
  for (const entry of prepared) {
    entry.offset = offset;
    offset += LOCAL + entry.nameBytes.length + compressedSize(entry);
    centralSize += CENTRAL + entry.nameBytes.length;
  }
  const total = offset + centralSize + END;
  if (total > maxBytes) throw new ZipLimitError(`the zip would be ${total} bytes (${(total / 2 ** 30).toFixed(2)} GiB); without ZIP64 it can be at most ${maxBytes} bytes`);

  let written = 0;
  const put = async (bytes: Uint8Array) => {
    if (bytes.length === 0) return;
    written += bytes.length;
    await sink(bytes);
  };
  for (const entry of prepared) {
    if (entry.payload) {
      await put(header(entry, dos, false));
      await put(entry.payload);
      continue;
    }
    const source = entry.source!;
    entry.crc = await sourceCrc(entry, source);
    await put(header(entry, dos, false));
    let crc = 0;
    let read = 0;
    for await (const chunk of source.chunks()) {
      read += chunk.length;
      if (read > entry.size) break;
      crc = crc32(chunk, crc);
      await put(chunk);
    }
    if (read !== entry.size || crc !== entry.crc) throw new Error(`${entry.name}: the bytes changed while the zip was being written`);
  }
  const central = new Uint8Array(centralSize);
  let at = 0;
  for (const entry of prepared) {
    const record = header(entry, dos, true);
    central.set(record, at);
    at += record.length;
  }
  await put(central);
  await put(endRecord(prepared.length, centralSize, offset));
  return written;
}
