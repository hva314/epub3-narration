import { describe, expect, it } from 'vitest';
import { isMp4, openMp4, type ByteSource, type Mp4Audio, type Mp4Packet } from '../src/engine/mp4.ts';

type Bytes = Uint8Array | readonly number[];

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));
const u16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n: number): number[] => [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u64 = (n: number): number[] => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];

function concat(...parts: Bytes[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function box(type: string, ...parts: Bytes[]): Uint8Array<ArrayBuffer> {
  const body = concat(...parts);
  return concat(u32(8 + body.length), ascii(type), body);
}

/** A box with a version and flags before its body. */
const fullBox = (type: string, version: number, ...parts: Bytes[]): Uint8Array<ArrayBuffer> => box(type, [version, 0, 0, 0], ...parts);

/** An MPEG-4 descriptor whose length takes `width` bytes, 0x80 marking all but the last. */
function descriptor(tag: number, body: Bytes, width = 1): number[] {
  const length: number[] = [];
  for (let i = width - 1; i >= 0; i--) length.push(((body.length >> (7 * i)) & 0x7f) | (i > 0 ? 0x80 : 0));
  return [tag, ...length, ...body];
}

/** AAC-LC, 22050 Hz, mono: what ffmpeg writes for the sample audiobook. */
const ASC_LC_22050_MONO = [0x13, 0x88];

function esds(objectType: number, specific: number[] | null, options: { width?: number; esFlags?: number } = {}): Uint8Array {
  const width = options.width ?? 1;
  const flags = options.esFlags ?? 0;
  const decoderSpecific = specific ? descriptor(0x05, specific, width) : [];
  const config = descriptor(0x04, [objectType, 0x15, 0, 0, 0, ...u32(64000), ...u32(64000), ...decoderSpecific], width);
  const es = [...u16(1), flags, ...(flags & 0x80 ? u16(7) : []), ...(flags & 0x40 ? [3, ...ascii('a:b')] : []), ...config, ...descriptor(0x06, [2], width)];
  return fullBox('esds', 0, descriptor(0x03, es, width));
}

/** A sound sample entry; QuickTime's version 1 adds 16 bytes before the children. */
function soundEntry(type: string, options: { channels?: number; rate?: number; version?: number } = {}, ...children: Bytes[]): Uint8Array {
  const version = options.version ?? 0;
  const extra = version === 1 ? new Uint8Array(16) : [];
  return box(type, new Uint8Array(6), u16(1), u16(version), u16(0), u32(0), u16(options.channels ?? 1), u16(16), u16(0), u16(0), u32((options.rate ?? 22050) * 65536), extra, ...children);
}

const AAC_ENTRY = soundEntry('mp4a', {}, esds(0x40, ASC_LC_22050_MONO));

interface TrackSpec {
  handler?: string;
  entry?: Uint8Array;
  timescale?: number;
  /** stts: (count, delta). */
  times: [number, number][];
  /** stsc: (first chunk, samples per chunk). */
  chunks: [number, number][];
  sizes: number[] | { constant: number; count: number };
  offsets: number[];
  co64?: boolean;
  /** elst: (duration in the movie's timescale, media time). */
  edits?: { version?: 0 | 1; entries: [number, number][] };
  udta?: Uint8Array;
}

function trak(t: TrackSpec): Uint8Array {
  const stsz = Array.isArray(t.sizes) ? fullBox('stsz', 0, u32(0), u32(t.sizes.length), ...t.sizes.map(u32)) : fullBox('stsz', 0, u32(t.sizes.constant), u32(t.sizes.count));
  const stco = t.co64 ? fullBox('co64', 0, u32(t.offsets.length), ...t.offsets.map(u64)) : fullBox('stco', 0, u32(t.offsets.length), ...t.offsets.map(u32));
  const stbl = box(
    'stbl',
    fullBox('stsd', 0, u32(1), t.entry ?? AAC_ENTRY),
    fullBox('stts', 0, u32(t.times.length), ...t.times.map(([count, delta]) => [...u32(count), ...u32(delta)])),
    fullBox('stsc', 0, u32(t.chunks.length), ...t.chunks.map(([first, count]) => [...u32(first), ...u32(count), ...u32(1)])),
    stsz,
    stco,
  );
  const mdhd = fullBox('mdhd', 0, u32(0), u32(0), u32(t.timescale ?? 22050), u32(0), u32(0));
  const hdlr = fullBox('hdlr', 0, u32(0), ascii(t.handler ?? 'soun'), new Uint8Array(12), [0]);
  const version = t.edits?.version ?? 0;
  const edit = ([duration, time]: [number, number]): number[] =>
    version === 1 ? [...u64(duration), ...(time < 0 ? new Array<number>(8).fill(0xff) : u64(time)), ...u16(1), ...u16(0)] : [...u32(duration), ...u32(time >>> 0), ...u16(1), ...u16(0)];
  const edts = t.edits ? box('edts', fullBox('elst', version, u32(t.edits.entries.length), ...t.edits.entries.map(edit))) : [];
  return box('trak', fullBox('tkhd', 0, new Uint8Array(80)), edts, box('mdia', mdhd, hdlr, box('minf', stbl)), t.udta ?? []);
}

function moov(traks: Uint8Array[], ...after: Bytes[]): Uint8Array {
  return box('moov', fullBox('mvhd', 0, u32(0), u32(0), u32(1000), u32(0), new Uint8Array(80)), ...traks, ...after);
}

/** iTunes' gapless tag in a udta box. */
function itunSmpb(text: string, isoMeta = true): Uint8Array {
  const hdlr = fullBox('hdlr', 0, u32(0), ascii('mdir'), ascii('appl'), u32(0), u32(0), [0]);
  const item = box('----', fullBox('mean', 0, ascii('com.apple.iTunes')), fullBox('name', 0, ascii('iTunSMPB')), box('data', u32(1), u32(0), ascii(text)));
  const meta = isoMeta ? fullBox('meta', 0, hdlr, box('ilst', item)) : box('meta', hdlr, box('ilst', item));
  return box('udta', meta);
}

const FTYP = box('ftyp', ascii('M4A '), u32(0), ascii('isomM4A '));

/** Sample `index`, `size` bytes: its index, then filler. */
function sample(index: number, size: number): Uint8Array {
  const bytes = new Uint8Array(size).fill(index & 0xff);
  bytes.set(u16(index).slice(0, size), 0);
  return bytes;
}

/** Samples laid out in chunks of `perChunk` samples, `gap` filler bytes before each chunk. */
function layout(sizes: number[], perChunk: number[], gap = 0): { data: Uint8Array; offsets: number[] } {
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let at = 0;
  let index = 0;
  for (const count of perChunk) {
    parts.push(new Uint8Array(gap).fill(0xee));
    at += gap;
    offsets.push(at);
    for (let i = 0; i < count; i++, index++) {
      parts.push(sample(index, sizes[index]!));
      at += sizes[index]!;
    }
  }
  return { data: concat(...parts), offsets };
}

/** A file whose mdat holds `data`; `build` makes the moov for where that data starts. */
function file(build: (dataAt: number) => Uint8Array, data: Uint8Array, moovFirst = false): Blob {
  if (!moovFirst) return new Blob([concat(FTYP, box('mdat', data), build(FTYP.length + 8))]);
  const moovSize = build(0).length;
  return new Blob([concat(FTYP, build(FTYP.length + moovSize + 8), box('mdat', data))]);
}

async function collect(audio: Mp4Audio): Promise<Mp4Packet[]> {
  const out: Mp4Packet[] = [];
  for await (const batch of audio.packets()) out.push(...batch);
  return out;
}

const indices = (packets: Mp4Packet[]): number[] => packets.map((p) => (p.data[0]! << 8) | p.data[1]!);

/** A simple AAC file: `count` samples of 1024, sizes 20 + i, `perChunk` samples a chunk. */
function simple(count: number, perChunk: number[], options: Partial<TrackSpec> & { moovFirst?: boolean; gap?: number; after?: Bytes[] } = {}): Blob {
  const sizes = Array.from({ length: count }, (_, i) => 20 + i);
  const { data, offsets } = layout(sizes, perChunk, options.gap ?? 0);
  const runs: [number, number][] = perChunk.map((n, i) => [i + 1, n]);
  return file((at) => moov([trak({ times: [[count, 1024]], chunks: runs, sizes, offsets: offsets.map((o) => o + at), ...options })], ...(options.after ?? [])), data, options.moovFirst);
}

describe('telling MP4 from MP3', () => {
  it('takes a file with an ftyp box for MP4, whatever its name', () => {
    expect(isMp4(concat(u32(28), ascii('ftypM4B ')), 'chapter.mp3')).toBe(true);
  });

  it('takes ID3 or an MP3 frame header for MP3, even in a file named .m4a', () => {
    expect(isMp4(concat(ascii('ID3'), [4, 0, 0, 0, 0, 0, 0, 0, 0]), 'book.m4a')).toBe(false);
    expect(isMp4(Uint8Array.of(0xff, 0xf3, 0x80, 0xc0, 0, 0, 0, 0, 0, 0, 0, 0), 'book.m4b')).toBe(false);
  });

  it('goes by the name when the start says neither', () => {
    expect(isMp4(concat(u32(8), ascii('free'), [0, 0, 0, 0]), 'Book.M4B')).toBe(true);
    expect(isMp4(concat(u32(8), ascii('free'), [0, 0, 0, 0]), 'book.mp3')).toBe(false);
  });
});

describe('the MP4 sample tables', () => {
  it('finds the moov box before or after the mdat box, and reads the same samples', async () => {
    for (const moovFirst of [false, true]) {
      const audio = await openMp4(simple(5, [2, 3], { moovFirst }), 'a.m4a');
      const packets = await collect(audio);
      expect(indices(packets)).toEqual([0, 1, 2, 3, 4]);
      expect(packets.map((p) => p.data.length)).toEqual([20, 21, 22, 23, 24]);
    }
  });

  it('expands stsc runs over several chunks, honouring each chunk offset', async () => {
    // Chunks 1-2 hold 3 samples, chunk 3 holds 2, chunks 4-6 hold 1: 11 samples.
    const perChunk = [3, 3, 2, 1, 1, 1];
    const sizes = Array.from({ length: 11 }, (_, i) => 30 + i);
    const { data, offsets } = layout(sizes, perChunk, 7);
    const blob = file((at) => moov([trak({ times: [[11, 1024]], chunks: [[1, 3], [3, 2], [4, 1]], sizes, offsets: offsets.map((o) => o + at) })]), data);
    const packets = await collect(await openMp4(blob, 'a.m4a'));
    expect(indices(packets)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(packets.map((p) => p.data.length)).toEqual(sizes);
    packets.forEach((p, i) => expect(p.data).toEqual(sample(i, sizes[i]!)));
  });

  it('reads one size for all samples when stsz has one', async () => {
    const { data, offsets } = layout([10, 10, 10, 10], [4]);
    const blob = file((at) => moov([trak({ times: [[4, 1024]], chunks: [[1, 4]], sizes: { constant: 10, count: 4 }, offsets: offsets.map((o) => o + at) })]), data);
    const packets = await collect(await openMp4(blob, 'a.m4a'));
    expect(indices(packets)).toEqual([0, 1, 2, 3]);
    expect(packets.every((p) => p.data.length === 10)).toBe(true);
  });

  it('reads 64-bit chunk offsets past 4 GB, after an mdat with a 64-bit size', async () => {
    const dataAt = 4.5 * 2 ** 30;
    const moovAt = 5 * 2 ** 30;
    const sizes = [40, 41, 42];
    const { data, offsets } = layout(sizes, [2, 1], 5);
    const box64 = moov([trak({ times: [[3, 1024]], chunks: [[1, 2], [2, 1]], sizes, offsets: offsets.map((o) => o + dataAt), co64: true })]);
    const head = concat(FTYP, u32(1), ascii('mdat'), u64(moovAt - FTYP.length));
    const source = sparse(moovAt + box64.length, [
      [0, head],
      [dataAt, data],
      [moovAt, box64],
    ]);
    const packets = await collect(await openMp4(source, 'big.m4b'));
    expect(indices(packets)).toEqual([0, 1, 2]);
    expect(packets.map((p) => p.data)).toEqual([sample(0, 40), sample(1, 41), sample(2, 42)]);
  });

  it('reads the samples in bounded batches, skipping what lies between distant chunks', async () => {
    const sizes = Array.from({ length: 24 }, () => 200_000);
    const { data, offsets } = layout(sizes, [12, 12], 300_000);
    const blob = file((at) => moov([trak({ times: [[24, 1024]], chunks: [[1, 12]], sizes, offsets: offsets.map((o) => o + at) })]), data);
    const reads: [number, number][] = [];
    const source: ByteSource = {
      size: blob.size,
      slice: (from, to) => {
        reads.push([from, to]);
        return blob.slice(from, to);
      },
    };
    const audio = await openMp4(source, 'a.m4a');
    reads.length = 0;
    const packets = await collect(audio);
    expect(indices(packets)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(reads.length).toBeGreaterThanOrEqual(6);
    for (const [from, to] of reads) expect(to - from).toBeLessThanOrEqual(1 << 20);
    // Nothing in the 300 kB between the two chunks is read.
    const gapStart = offsets[0]! + 12 * 200_000 + FTYP.length + 8;
    expect(reads.some(([from, to]) => from < gapStart + 300_000 && to > gapStart)).toBe(false);
  });

  it('times each sample from its integer position, the last one by its own duration', async () => {
    const sizes = [10, 10, 10, 10];
    const { data, offsets } = layout(sizes, [4]);
    const blob = file((at) => moov([trak({ times: [[3, 1024], [1, 367]], chunks: [[1, 4]], sizes, offsets: offsets.map((o) => o + at) })]), data);
    const packets = await collect(await openMp4(blob, 'a.m4a'));
    expect(packets.map((p) => p.timestamp)).toEqual([0, 46440, 92880, 139320]);
    expect(packets.map((p) => p.duration)).toEqual([46440, 46440, 46440, 16644]);
  });

  it('refuses an mdat that is cut short', async () => {
    const bytes = new Uint8Array(await simple(4, [4], { moovFirst: true }).arrayBuffer());
    const audio = await openMp4(new Blob([bytes.subarray(0, bytes.length - 30)]), 'cut.m4b');
    await expect(collect(audio)).rejects.toThrow('cut.m4b is cut short: its audio runs past the end of the file');
  });
});

describe('the MP4 decoder configuration', () => {
  it('reads AAC from an esds whatever width its descriptor lengths take', async () => {
    for (const width of [1, 2, 4]) {
      const entry = soundEntry('mp4a', {}, esds(0x40, ASC_LC_22050_MONO, { width }));
      const audio = await openMp4(simple(2, [2], { entry }), 'a.m4a');
      expect(audio.format).toBe('AAC');
      expect(audio.config).toEqual({ codec: 'mp4a.40.2', sampleRate: 22050, numberOfChannels: 1, description: Uint8Array.from(ASC_LC_22050_MONO) });
    }
  });

  it('skips the optional fields of the ES descriptor', async () => {
    const entry = soundEntry('mp4a', {}, esds(0x40, [0x12, 0x10], { esFlags: 0xc0 }));
    const audio = await openMp4(simple(2, [2], { entry }), 'a.m4a');
    expect(audio.config).toMatchObject({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2 });
  });

  it('reads HE-AAC with explicit SBR at the extended rate', async () => {
    // Object type 5, 22050 Hz core, stereo, extension 44100 Hz, then AAC-LC.
    const entry = soundEntry('mp4a', { channels: 2 }, esds(0x40, [0x2b, 0x92, 0x08, 0x00]));
    const audio = await openMp4(simple(2, [2], { entry }), 'a.m4a');
    expect(audio.config).toMatchObject({ codec: 'mp4a.40.5', sampleRate: 44100, numberOfChannels: 2 });
  });

  it("finds the esds in a QuickTime 'wave' box after a version 1 sound entry", async () => {
    const entry = soundEntry('mp4a', { version: 1 }, box('wave', box('frma', ascii('mp4a')), esds(0x40, ASC_LC_22050_MONO)));
    const audio = await openMp4(simple(2, [2], { entry }), 'a.m4a');
    expect(audio.config.codec).toBe('mp4a.40.2');
  });

  it('decodes MP3 inside MP4 as MP3, at the rate and channels of its sample entry', async () => {
    for (const objectType of [0x6b, 0x69]) {
      const entry = soundEntry('mp4a', { rate: 22050, channels: 1 }, esds(objectType, null));
      const audio = await openMp4(simple(2, [2], { entry }), 'a.mp4');
      expect(audio.format).toBe('MP3');
      expect(audio.config).toEqual({ codec: 'mp3', sampleRate: 22050, numberOfChannels: 1 });
    }
  });

  it('takes the first audio track, as ffmpeg -map 0:a:0 does', async () => {
    const sizes = [20, 21, 22, 23];
    const { data, offsets } = layout(sizes, [2, 2]);
    const blob = file(
      (at) =>
        moov([
          trak({ handler: 'vide', entry: box('mp4v'), times: [[2, 1]], chunks: [[1, 2]], sizes: [20, 21], offsets: [offsets[0]! + at] }),
          trak({ times: [[2, 1024]], chunks: [[1, 2]], sizes: [22, 23], offsets: [offsets[1]! + at] }),
          trak({ entry: soundEntry('mp4a', {}, esds(0x6b, null)), times: [[2, 1152]], chunks: [[1, 2]], sizes: [20, 21], offsets: [offsets[0]! + at] }),
        ]),
      data,
    );
    const audio = await openMp4(blob, 'a.mp4');
    expect(audio.config.codec).toBe('mp4a.40.2');
    expect(indices(await collect(audio))).toEqual([2, 3]);
  });
});

describe('refusing what cannot be decoded', () => {
  const refuse = (entry: Uint8Array) => openMp4(simple(2, [2], { entry }), 'book.m4b');

  it('names Apple Lossless, Opus and other sample entries', async () => {
    await expect(refuse(soundEntry('alac', {}, box('alac', new Uint8Array(28))))).rejects.toThrow("book.m4b has Apple Lossless (ALAC) audio; this site reads AAC and MP3");
    await expect(refuse(soundEntry('Opus'))).rejects.toThrow('book.m4b has Opus audio');
    await expect(refuse(soundEntry('xyz1'))).rejects.toThrow("book.m4b has 'xyz1' audio");
  });

  it('says when the audio is encrypted', async () => {
    await expect(refuse(soundEntry('enca', {}, esds(0x40, ASC_LC_22050_MONO)))).rejects.toThrow("book.m4b is encrypted ('enca' audio, DRM)");
    await expect(refuse(soundEntry('drms'))).rejects.toThrow('is encrypted');
  });

  it('names an MPEG-4 object type that is neither AAC nor MP3', async () => {
    await expect(refuse(soundEntry('mp4a', {}, esds(0xa5, null)))).rejects.toThrow('book.m4b has MPEG-4 audio of object type 0xa5');
  });

  it('says what is missing from a file that has no audio to read', async () => {
    await expect(openMp4(new Blob([concat(FTYP, box('mdat', [1, 2, 3]))]), 'a.m4a')).rejects.toThrow('a.m4a has no moov box');
    const video = file((at) => moov([trak({ handler: 'vide', entry: box('mp4v'), times: [[1, 1]], chunks: [[1, 1]], sizes: [3], offsets: [at] })]), Uint8Array.of(1, 2, 3));
    await expect(openMp4(video, 'v.mp4')).rejects.toThrow('v.mp4 has no audio track');
    const empty = file(() => moov([trak({ times: [], chunks: [], sizes: [], offsets: [] })]), new Uint8Array(0));
    await expect(openMp4(empty, 'e.m4a')).rejects.toThrow('e.m4a has an audio track with no samples');
    const fragmented = file(() => moov([trak({ times: [], chunks: [], sizes: [], offsets: [] })], box('mvex')), new Uint8Array(0));
    await expect(openMp4(fragmented, 'f.mp4')).rejects.toThrow('f.mp4 is a fragmented MP4');
  });

  it('names the file when a box inside its moov is damaged', async () => {
    const noEs = soundEntry('mp4a', {}, fullBox('esds', 0, descriptor(0x04, [0x40])));
    await expect(refuse(noEs)).rejects.toThrow('book.m4b cannot be read: its esds box has no ES descriptor');
    await expect(refuse(box('mp4a', new Uint8Array(12)))).rejects.toThrow('book.m4b cannot be read: its audio sample description is cut short');
    const overlong = concat(u32(64), ascii('free'));
    await expect(openMp4(simple(2, [2], { udta: overlong }), 'a.m4a')).rejects.toThrow('a.m4a cannot be read: its moov box is damaged');
  });

  it('refuses a moov box that runs past the end of the file', async () => {
    const whole = concat(FTYP, moov([trak({ times: [[1, 1024]], chunks: [[1, 1]], sizes: [1], offsets: [0] })]));
    await expect(openMp4(new Blob([whole.subarray(0, whole.length - 10)]), 'cut.m4a')).rejects.toThrow('cut.m4a is cut short');
  });
});

describe('trimming as ffmpeg does', () => {
  it('keeps everything when there is no edit list', async () => {
    const audio = await openMp4(simple(4, [4]), 'a.m4a');
    expect(audio.gapless).toEqual({ start: 0, length: null });
    expect(await collect(audio)).toHaveLength(4);
  });

  it('drops the edit media time from the start, and keeps the last sample whole', async () => {
    // ffmpeg's own AAC: 1024 samples of priming; the edit ends 367 samples into the last packet.
    for (const version of [0, 1] as const) {
      const audio = await openMp4(simple(4, [4], { edits: { version, entries: [[93, 1024]] } }), 'a.m4a');
      expect(audio.gapless).toEqual({ start: 1024, length: null });
      expect(indices(await collect(audio))).toEqual([0, 1, 2, 3]);
    }
  });

  it('ignores empty edits', async () => {
    const audio = await openMp4(simple(4, [4], { edits: { entries: [[500, -1], [93, 1500]] } }), 'a.m4a');
    expect(audio.gapless).toEqual({ start: 1500, length: null });
  });

  it("counts the media time as decoded samples, whatever the media's timescale", async () => {
    // Measured: an AAC file at 22050 Hz given a timescale of 44100 and an edit at 2048 loses
    // 2048 decoded samples, not 1024.
    const audio = await openMp4(simple(4, [4], { timescale: 44100, times: [[4, 2048]], edits: { entries: [[93, 2048]] } }), 'a.m4a');
    expect(audio.gapless).toEqual({ start: 2048, length: null });
  });

  it('plays nothing when every edit is empty', async () => {
    const audio = await openMp4(simple(4, [4], { edits: { entries: [[500, -1]] } }), 'a.m4a');
    expect(await collect(audio)).toEqual([]);
  });

  it('starts a second before a late edit and stops at the first sample past its end', async () => {
    // Timescale 1000, 100 samples of 100: the edit runs from 2.05 s for 3 s of movie time.
    const audio = await openMp4(simple(100, [100], { timescale: 1000, times: [[100, 100]], edits: { entries: [[3000, 2050]] } }), 'a.m4a');
    const packets = await collect(audio);
    // The last sample at or before 1.05 s is sample 10 (1.0 s); the first at or after 5.05 s is sample 51.
    expect(indices(packets)).toEqual(Array.from({ length: 41 }, (_, i) => 10 + i));
    expect(packets[0]!.timestamp).toBe(0);
    expect(audio.gapless).toEqual({ start: 1050, length: null });
  });

  it('stops before a sample that starts exactly where the edit ends', async () => {
    // Measured: an edit ending on packet 442's start decodes packets 0 to 441.
    const audio = await openMp4(simple(10, [10], { timescale: 1000, times: [[10, 100]], edits: { entries: [[300, 0]] } }), 'a.m4a');
    expect(indices(await collect(audio))).toEqual([0, 1, 2]);
  });

  it('refuses an edit list of several parts', async () => {
    await expect(openMp4(simple(4, [4], { edits: { entries: [[20, 1024], [20, 3072]] } }), 'two.m4a')).rejects.toThrow('two.m4a has an edit list of 2 parts');
  });

  it("takes iTunSMPB's priming over the edit list", async () => {
    const tag = ' 00000000 00000840 000001CA 0000000000000BB6 00000000 00000000';
    for (const isoMeta of [true, false]) {
      const audio = await openMp4(simple(4, [4], { edits: { entries: [[93, 1024]] }, after: [itunSmpb(tag, isoMeta)] }), 'a.m4a');
      expect(audio.gapless).toEqual({ start: 2112, length: null });
    }
    const untrimmed = await openMp4(simple(4, [4], { after: [itunSmpb(tag)] }), 'a.m4a');
    expect(untrimmed.gapless).toEqual({ start: 2112, length: null });
  });

  it('takes iTunSMPB inside the audio trak only when the trak has no edit list', async () => {
    const tag = itunSmpb(' 00000000 00000840 000001CA 0000000000000BB6');
    expect((await openMp4(simple(4, [4], { udta: tag }), 'a.m4a')).gapless).toEqual({ start: 2112, length: null });
    expect((await openMp4(simple(4, [4], { udta: tag, edits: { entries: [[93, 1024]] } }), 'a.m4a')).gapless).toEqual({ start: 1024, length: null });
    expect((await openMp4(simple(4, [4], { udta: tag, edits: { entries: [[186, 0]] } }), 'a.m4a')).gapless).toEqual({ start: 0, length: null });
  });

  it('drops the samples wholly before a late edit even when iTunSMPB asks for less', async () => {
    // Timescale 1000, samples of 100, edit at 2.05 s: decoding starts at sample 10 (1.0 s), and
    // samples 10 to 19 end by 2.0 s, so 1000 are dropped whatever the tag says.
    const tag = itunSmpb(' 00000000 00000840 000001CA 0000000000000BB6');
    const audio = await openMp4(simple(100, [100], { timescale: 1000, times: [[100, 100]], edits: { entries: [[3000, 2050]] }, after: [tag] }), 'a.m4a');
    expect(audio.gapless).toEqual({ start: 2112, length: null });
    const small = itunSmpb(' 00000000 00000100 000001CA 0000000000000BB6');
    const less = await openMp4(simple(100, [100], { timescale: 1000, times: [[100, 100]], edits: { entries: [[3000, 2050]] }, after: [small] }), 'a.m4a');
    expect(less.gapless).toEqual({ start: 1000, length: null });
  });

  it('ignores iTunSMPB priming of 0 or of 16384 and more, as ffmpeg does', async () => {
    for (const priming of ['00000000', '00004000']) {
      const audio = await openMp4(simple(4, [4], { edits: { entries: [[93, 1024]] }, after: [itunSmpb(` 00000000 ${priming} 000001CA 0000000000000BB6`)] }), 'a.m4a');
      expect(audio.gapless).toEqual({ start: 1024, length: null });
    }
  });

  it('gives iTunSMPB only to the track read just before it, as ffmpeg does', async () => {
    // An .m4b with a chapter track after the audio: the tag goes to the chapters.
    const sizes = [20, 21];
    const { data, offsets } = layout(sizes, [2]);
    const audioTrak = (at: number): Uint8Array => trak({ times: [[2, 1024]], chunks: [[1, 2]], sizes, offsets: [offsets[0]! + at], edits: { entries: [[93, 1024]] } });
    const text = trak({ handler: 'text', entry: box('text'), times: [[1, 1]], chunks: [[1, 1]], sizes: [1], offsets: [0] });
    const tag = itunSmpb(' 00000000 00000840 000001CA 0000000000000BB6');
    const chaptersLast = await openMp4(file((at) => moov([audioTrak(at), text], tag), data), 'book.m4b');
    expect(chaptersLast.gapless).toEqual({ start: 1024, length: null });
    const audioLast = await openMp4(file((at) => moov([text, audioTrak(at)], tag), data), 'book.m4b');
    expect(audioLast.gapless).toEqual({ start: 2112, length: null });
  });
});

/** A source of `size` bytes, zero but for `parts`, as a file of several GB would be. */
function sparse(size: number, parts: [number, Uint8Array][]): ByteSource {
  return {
    size,
    slice: (from, to) => ({
      arrayBuffer: () => {
        const end = Math.min(to, size);
        const out = new Uint8Array(Math.max(end - from, 0));
        for (const [at, bytes] of parts) {
          const start = Math.max(at, from);
          const stop = Math.min(at + bytes.length, end);
          if (start < stop) out.set(bytes.subarray(start - at, stop - at), start - from);
        }
        return Promise.resolve(out.buffer);
      },
    }),
  };
}
