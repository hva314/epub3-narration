import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { describe, expect, it } from 'vitest';
import { MAX_ZIP_BYTES, ZipLimitError, crc32, writeZip, type ZipEntry, type ZipSource } from '../../src/zip/index.ts';

const MTIME = new Date('2026-01-02T03:04:05Z');

/** Deterministic bytes that deflate poorly, like audio. */
function noise(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** A source that hands its bytes out in the given chunk sizes, repeating the last one. */
function chunked(bytes: Uint8Array, sizes: number[]): ZipSource & { reads: number } {
  const source = {
    size: bytes.length,
    reads: 0,
    async *chunks() {
      source.reads += 1;
      let at = 0;
      for (let i = 0; at < bytes.length; i++) {
        const size = sizes[Math.min(i, sizes.length - 1)]!;
        yield bytes.slice(at, at + size);
        at += size;
      }
    },
  };
  return source;
}

async function collect(entries: ZipEntry[], options: { maxBytes?: number } = {}): Promise<{ bytes: Uint8Array; calls: number; returned: number }> {
  const parts: Uint8Array[] = [];
  const returned = await writeZip(entries, async (chunk) => void parts.push(chunk.slice()), { mtime: MTIME, ...options });
  const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return { bytes, calls: parts.length, returned };
}

/** fflate's own CRC-32 of `bytes`, read from the local header zipSync writes. */
function fflateCrc(bytes: Uint8Array): number {
  const zip = zipSync({ a: [bytes, { level: 0 }] });
  return new DataView(zip.buffer, zip.byteOffset).getUint32(14, true);
}

describe('crc32', () => {
  it('gives the standard check value and agrees with fflate, whole and continued across uneven pieces', () => {
    expect(crc32(strToU8('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    const bytes = noise(100_003, 7);
    expect(crc32(bytes)).toBe(fflateCrc(bytes));
    let crc = 0;
    for (const [from, to] of [
      [0, 1],
      [1, 4097],
      [4097, 4097],
      [4097, 100_003],
    ] as const)
      crc = crc32(bytes.subarray(from, to), crc);
    expect(crc).toBe(fflateCrc(bytes));
  });
});

describe('writeZip', () => {
  it('writes the same bytes as fflate zipSync, streaming a source in uneven chunks', async () => {
    const audio = noise(300_001, 3);
    const text = strToU8('<html>'.repeat(5000));
    const oracle: Zippable = Object.create(null) as Zippable;
    oracle.mimetype = [strToU8('application/epub+zip'), { level: 0 }];
    oracle['OEBPS/ch1.xhtml'] = text;
    oracle['OEBPS/Ünïcödé ✓ 日本.xhtml'] = strToU8('<p>non-ASCII name</p>');
    oracle['OEBPS/empty.css'] = new Uint8Array();
    oracle['OEBPS/empty-stored.bin'] = [new Uint8Array(), { level: 0 }];
    oracle['OEBPS/audio/0001.mp3'] = [audio, { level: 0 }];
    const source = chunked(audio, [7, 1, 65_536, 1000]);
    const { bytes, returned } = await collect([
      { name: 'mimetype', data: strToU8('application/epub+zip'), store: true },
      { name: 'OEBPS/ch1.xhtml', data: text },
      { name: 'OEBPS/Ünïcödé ✓ 日本.xhtml', data: strToU8('<p>non-ASCII name</p>') },
      { name: 'OEBPS/empty.css', data: new Uint8Array() },
      { name: 'OEBPS/empty-stored.bin', data: new Uint8Array(), store: true },
      { name: 'OEBPS/audio/0001.mp3', data: source },
    ]);
    expect(bytes).toEqual(zipSync(oracle, { mtime: MTIME }));
    expect(returned).toBe(bytes.length);
    expect(source.reads).toBe(2);
    expect(strFromU8(unzipSync(bytes)['OEBPS/Ünïcödé ✓ 日本.xhtml']!)).toBe('<p>non-ASCII name</p>');
  });

  it('keeps the order it was given, where zipSync moves a name like "1" ahead of mimetype', async () => {
    const entries: ZipEntry[] = [
      { name: 'mimetype', data: strToU8('application/epub+zip'), store: true },
      { name: '1', data: strToU8('one') },
    ];
    const { bytes } = await collect(entries);
    expect(new TextDecoder().decode(bytes.subarray(30, 38))).toBe('mimetype');
    const oracle = zipSync({ mimetype: [strToU8('application/epub+zip'), { level: 0 }], 1: strToU8('one') }, { mtime: MTIME });
    expect(new TextDecoder().decode(oracle.subarray(30, 31))).toBe('1');
  });

  it('waits for each sink call before the next', async () => {
    let busy = false;
    let overlaps = 0;
    await writeZip(
      [
        { name: 'a', data: strToU8('a') },
        { name: 'b', data: chunked(noise(10_000), [3000]) },
      ],
      async () => {
        if (busy) overlaps += 1;
        busy = true;
        await new Promise((resolve) => setTimeout(resolve, 1));
        busy = false;
      },
      { mtime: MTIME },
    );
    expect(overlaps).toBe(0);
  });

  it('checks the size limit before writing anything', async () => {
    const entries: ZipEntry[] = [
      { name: 'small', data: strToU8('x') },
      { name: 'big', data: { size: 1000, chunks: () => (async function* () {})() } },
    ];
    let calls = 0;
    await expect(writeZip(entries, async () => void (calls += 1), { mtime: MTIME, maxBytes: 1100 })).rejects.toBeInstanceOf(ZipLimitError);
    expect(calls).toBe(0);
    const huge: ZipEntry[] = [{ name: 'huge', data: { size: MAX_ZIP_BYTES, chunks: () => (async function* () {})() } }];
    await expect(writeZip(huge, async () => undefined, { mtime: MTIME })).rejects.toThrow(/without ZIP64/);
  });

  it('refuses a size limit that is not a byte count', async () => {
    for (const maxBytes of [Number.NaN, -1]) await expect(collect([{ name: 'a', data: strToU8('abc') }], { maxBytes })).rejects.toBeInstanceOf(RangeError);
  });

  it('accepts an archive of exactly the limit', async () => {
    const { bytes } = await collect([{ name: 'a', data: strToU8('abc'), store: true }]);
    await expect(collect([{ name: 'a', data: strToU8('abc'), store: true }], { maxBytes: bytes.length })).resolves.toBeDefined();
    await expect(collect([{ name: 'a', data: strToU8('abc'), store: true }], { maxBytes: bytes.length - 1 })).rejects.toBeInstanceOf(ZipLimitError);
  });

  it('refuses more entries than a zip without ZIP64 can count, and over-long names', async () => {
    const many: ZipEntry[] = Array.from({ length: 0xffff }, (_, i) => ({ name: `e${i}`, data: new Uint8Array() }));
    await expect(collect(many)).rejects.toThrow(/at most 65534 entries/);
    await expect(collect([{ name: 'n'.repeat(0x10000), data: new Uint8Array() }])).rejects.toBeInstanceOf(ZipLimitError);
  });

  it('refuses duplicate names and times a DOS date cannot hold', async () => {
    await expect(
      collect([
        { name: 'a', data: strToU8('1') },
        { name: 'a', data: strToU8('2') },
      ]),
    ).rejects.toThrow(/two zip entries are named a/);
    // Two different lone surrogates both encode as U+FFFD: the same name in the zip.
    await expect(
      collect([
        { name: 'x\uD800', data: strToU8('1') },
        { name: 'x\uDC00', data: strToU8('2') },
      ]),
    ).rejects.toThrow(/two zip entries are named x\uFFFD/);
    await expect(writeZip([], async () => undefined, { mtime: new Date('1979-12-31T00:00:00') })).rejects.toBeInstanceOf(RangeError);
    await expect(writeZip([], async () => undefined, { mtime: new Date(Number.NaN) })).rejects.toBeInstanceOf(RangeError);
  });

  it('fails when a source gives different bytes the second time', async () => {
    let read = 0;
    const changing: ZipSource = {
      size: 4,
      async *chunks() {
        read += 1;
        yield read === 1 ? Uint8Array.of(1, 2, 3, 4) : Uint8Array.of(1, 2, 3, 5);
      },
    };
    await expect(collect([{ name: 'a', data: changing }])).rejects.toThrow(/changed while the zip was being written/);
  });

  it('fails when a source is shorter or longer than its size, before writing its header', async () => {
    for (const actual of [3, 5]) {
      let calls = 0;
      const wrong: ZipSource = {
        size: 4,
        async *chunks() {
          yield new Uint8Array(actual);
        },
      };
      await expect(writeZip([{ name: 'a', data: wrong }], async () => void (calls += 1), { mtime: MTIME })).rejects.toThrow(/read \d bytes, but its size is 4/);
      expect(calls).toBe(0);
    }
  });

  it('refuses a source whose size is not a byte count', async () => {
    const bad: ZipSource = { size: -1, chunks: () => (async function* () {})() };
    await expect(collect([{ name: 'a', data: bad }])).rejects.toThrow(/not a byte count/);
  });
});
