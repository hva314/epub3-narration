// Reads the audio of an MP4 file (.m4a, .m4b, .mp4) for WebCodecs' AudioDecoder: the codec
// configuration and the encoded samples in decode order. The file is read through Blob.slice
// ranges: the moov box whole (it holds the sample tables, wherever it sits in the file), then the
// samples in bounded batches, so a book of several GB never has to fit in memory.
//
// The CLI decodes with ffmpeg, so the track and the trimming are ffmpeg's (8.0, measured with its
// mov demuxer's debug log and by matching its decoded samples against an untrimmed decode):
// - the audio is the first trak whose handler is 'soun', as `-map 0:a:0` takes it;
// - empty edits (media time -1) change nothing, unless every edit is empty: then nothing plays;
// - with one edit at media time M, decoding starts at the last sample at or before M minus one
//   second, and M minus that sample's time is dropped from the decoded audio, counted in decoded
//   samples even where the media's timescale is not the decoder's rate. So an ffmpeg-made file
//   loses its 1024 samples of AAC priming (1105 for MP3 in MP4: LAME's 576 plus the decoder's 529)
//   and nothing else. Samples that start at or after the edit's end are not decoded; the last
//   decoded sample is kept whole, even where its duration says it is shorter;
// - an iTunSMPB tag gives the samples to drop instead (when 0 < priming < 16384) if it follows
//   the audio trak in the moov box, as ffmpeg gives it to the last stream opened; one inside the
//   trak counts only when the trak has no edit list. Samples wholly before M are dropped anyway;
// - with no edit list and no iTunSMPB, nothing is trimmed: the priming stays, as ffmpeg keeps it.
// Edit lists with more than one non-empty edit are refused: ffmpeg splices them, this does not.
import { frameHeader, type Gapless } from './mp3.ts';

/** What reading an MP4 needs from a File. */
export interface ByteSource {
  readonly size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** The AudioDecoder configuration of the track. */
export interface Mp4AudioConfig {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  /** The AudioSpecificConfig, for AAC. */
  description?: Uint8Array<ArrayBuffer>;
}

/** One encoded sample, ready for an EncodedAudioChunk. Times are microseconds. */
export interface Mp4Packet {
  data: Uint8Array<ArrayBuffer>;
  timestamp: number;
  duration: number;
}

/** The sample tables of a track, as views over the moov box. */
interface SampleTable {
  /** stts: (count, delta) pairs. */
  times: DataView;
  /** stsc: (first chunk, samples per chunk, description index) triples. */
  chunks: DataView;
  /** stsz: one size for all samples, or 0 and a table. */
  constantSize: number;
  sizes: DataView;
  count: number;
  /** stco or co64. */
  offsets: DataView;
  offsetBytes: 4 | 8;
}

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const AAC_OBJECT_TYPES = new Set([0x40, 0x66, 0x67, 0x68]);
const MP3_OBJECT_TYPES = new Set([0x69, 0x6b]);
const ENCRYPTED_ENTRIES = new Set(['enca', 'drms', 'aavd']);
const CODEC_NAMES: Record<string, string> = { alac: 'Apple Lossless (ALAC)', Opus: 'Opus', fLaC: 'FLAC', 'ac-3': 'AC-3', 'ec-3': 'E-AC-3', '.mp3': 'QuickTime MP3', lpcm: 'PCM', sowt: 'PCM', twos: 'PCM' };
const MP4_NAME = /\.(m4a|m4b|mp4|m4v|mov)$/i;
/** How many bytes one read may span, and how far apart two samples may be to share a read. */
const BATCH_BYTES = 1 << 20;
const BATCH_GAP = 1 << 16;
const BATCH_SAMPLES = 4096;

/** Whether a file is MP4 rather than MP3, from its first 12 bytes and its name. */
export function isMp4(head: Uint8Array, name: string): boolean {
  if (fourcc(head, 4) === 'ftyp') return true;
  const id3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
  if (id3 || frameHeader(head, 0)) return false;
  return MP4_NAME.test(name);
}

/** A box that is not what its header or its kind says it should be. */
class Damaged extends Error {}

function fourcc(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}

function typeAt(view: DataView, at: number): string {
  return String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
}

interface Box {
  type: string;
  /** Where the box starts, where its body starts and where it ends, in the view. */
  start: number;
  body: number;
  end: number;
}

/** The boxes in view[from, to), in order. */
function* boxes(view: DataView, from: number, to: number): Generator<Box> {
  let at = from;
  while (at + 8 <= to) {
    let size = view.getUint32(at);
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = Number(view.getBigUint64(at + 8));
      body = at + 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < body - at || at + size > to) throw new Damaged('its moov box is damaged');
    yield { type: typeAt(view, at + 4), start: at, body, end: at + size };
    at += size;
  }
}

function child(view: DataView, parent: Box, type: string): Box | undefined {
  for (const box of boxes(view, parent.body, parent.end)) if (box.type === type) return box;
  return undefined;
}

/** Follows a path of box types down from `parent`. */
function find(view: DataView, parent: Box, ...path: string[]): Box | undefined {
  let box: Box | undefined = parent;
  for (const type of path) box = box && child(view, box, type);
  return box;
}

async function read(source: ByteSource, from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await source.slice(from, to).arrayBuffer());
}

/** Walks the top-level boxes, reading only their headers, and reads the moov box whole. */
async function readMoov(source: ByteSource, name: string): Promise<DataView> {
  let at = 0;
  while (at + 8 <= source.size) {
    const head = await read(source, at, Math.min(at + 16, source.size));
    const view = new DataView(head.buffer);
    let size = view.getUint32(0);
    let header = 8;
    if (size === 1 && head.length === 16) {
      size = Number(view.getBigUint64(8));
      header = 16;
    } else if (size === 0) {
      size = source.size - at;
    }
    if (size < header) break;
    if (fourcc(head, 4) === 'moov') {
      if (at + size > source.size) throw new Error(`${name} is cut short: its moov box runs past the end of the file`);
      const moov = await read(source, at, at + size);
      return new DataView(moov.buffer);
    }
    at += size;
  }
  throw new Error(`${name} has no moov box: it is not an MP4 file, or it is cut short`);
}

/** Bits of a byte array, most significant first. */
class Bits {
  #at = 0;
  constructor(readonly bytes: Uint8Array) {}
  get(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++, this.#at++) {
      const byte = this.bytes[this.#at >> 3];
      if (byte === undefined) throw new Damaged('its AAC configuration is cut short');
      value = value * 2 + ((byte >> (7 - (this.#at & 7))) & 1);
    }
    return value;
  }
}

/** The decoder configuration an AudioSpecificConfig describes. */
function aacConfig(asc: Uint8Array<ArrayBuffer>, entryChannels: number): Mp4AudioConfig {
  const bits = new Bits(asc);
  const objectType = (): number => {
    const type = bits.get(5);
    return type === 31 ? 32 + bits.get(6) : type;
  };
  const rate = (): number => {
    const index = bits.get(4);
    return index === 15 ? bits.get(24) : (AAC_RATES[index] ?? 0);
  };
  const type = objectType();
  let sampleRate = rate();
  const channelConfig = bits.get(4);
  // Explicit SBR (HE-AAC) or parametric stereo (HE-AAC v2): the output rate follows.
  if (type === 5 || type === 29) sampleRate = rate();
  let channels = channelConfig === 7 ? 8 : channelConfig > 0 && channelConfig < 7 ? channelConfig : entryChannels;
  if (type === 29 && channels === 1) channels = 2;
  if (sampleRate === 0 || channels === 0) throw new Damaged('its AAC configuration gives no sample rate or channel count');
  return { codec: `mp4a.40.${type}`, sampleRate, numberOfChannels: channels, description: asc };
}

/** An MPEG-4 descriptor's tag, body and end; lengths take up to four 7-bit bytes. */
function descriptor(bytes: Uint8Array, at: number): { tag: number; body: number; end: number } {
  const tag = bytes[at] ?? 0;
  let length = 0;
  let i = at + 1;
  for (let n = 0; n < 4; n++) {
    const byte = bytes[i++] ?? 0;
    length = length * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) break;
  }
  return { tag, body: i, end: i + length };
}

/** Reads an esds box: the object type and, for AAC, the AudioSpecificConfig. */
function readEsds(esds: Uint8Array<ArrayBuffer>): { objectType: number; specific: Uint8Array<ArrayBuffer> | null } {
  // Version and flags, then the ES descriptor.
  const es = descriptor(esds, 4);
  if (es.tag !== 0x03) throw new Damaged('its esds box has no ES descriptor');
  const flags = esds[es.body + 2] ?? 0;
  let at = es.body + 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + (esds[at] ?? 0);
  if (flags & 0x20) at += 2;
  const config = descriptor(esds, at);
  if (config.tag !== 0x04) throw new Damaged('its esds box has no decoder configuration');
  const objectType = esds[config.body] ?? 0;
  // Object type, stream type, buffer size, maximum and average bitrate: 13 bytes.
  const specificAt = config.body + 13;
  if (specificAt < Math.min(config.end, esds.length) && esds[specificAt] === 0x05) {
    const specific = descriptor(esds, specificAt);
    return { objectType, specific: esds.slice(specific.body, Math.min(specific.end, esds.length)) };
  }
  return { objectType, specific: null };
}

/** The decoder configuration of the first sample entry, or an error naming what it found. */
function sampleEntry(view: DataView, stsd: Box, name: string): { config: Mp4AudioConfig; format: 'AAC' | 'MP3' } {
  const entry = boxes(view, stsd.body + 8, stsd.end).next().value;
  if (!entry) throw new Error(`${name} has an audio track with no sample description`);
  if (ENCRYPTED_ENTRIES.has(entry.type)) throw new Error(`${name} is encrypted ('${entry.type}' audio, DRM), so it cannot be read here`);
  if (entry.type !== 'mp4a') throw new Error(`${name} has ${CODEC_NAMES[entry.type] ?? `'${entry.type}'`} audio; this site reads AAC and MP3 (in .m4a, .m4b, .mp4 or .mp3 files)`);
  if (entry.end - entry.start < 36) throw new Damaged('its audio sample description is cut short');
  const version = view.getUint16(entry.start + 16);
  const channels = view.getUint16(entry.start + 24);
  const rate = view.getUint32(entry.start + 32) >>> 16;
  const childrenAt = entry.start + 36 + (version === 1 ? 16 : version === 2 ? 36 : 0);
  const inner: Box = { type: 'mp4a', start: entry.start, body: childrenAt, end: entry.end };
  // QuickTime files keep the esds in a 'wave' box.
  const esds = child(view, inner, 'esds') ?? find(view, inner, 'wave', 'esds');
  if (!esds) throw new Error(`${name} has 'mp4a' audio with no esds box`);
  const { objectType, specific } = readEsds(new Uint8Array(view.buffer, view.byteOffset + esds.body, esds.end - esds.body).slice());
  if (MP3_OBJECT_TYPES.has(objectType)) return { config: { codec: 'mp3', sampleRate: rate, numberOfChannels: channels }, format: 'MP3' };
  if (!AAC_OBJECT_TYPES.has(objectType)) throw new Error(`${name} has MPEG-4 audio of object type 0x${objectType.toString(16)}; this site reads AAC and MP3`);
  if (!specific) throw new Error(`${name} has AAC audio with no AudioSpecificConfig`);
  return { config: aacConfig(specific, channels), format: 'AAC' };
}

/** The timescale of an mvhd or mdhd box, after its version, flags and two times. */
function timescaleOf(view: DataView, box: Box): number {
  return view.getUint32(box.body + 4 + (view.getUint8(box.body) === 1 ? 16 : 8));
}

function table(view: DataView, box: Box, at: number): DataView {
  return new DataView(view.buffer, view.byteOffset + at, box.end - at);
}

function sampleTable(view: DataView, stbl: Box, name: string): SampleTable {
  const need = (type: string): Box => {
    const box = child(view, stbl, type);
    if (!box) throw new Error(`${name} has an audio track with no '${type}' box`);
    return box;
  };
  const stts = need('stts');
  const stsc = need('stsc');
  const stsz = child(view, stbl, 'stsz');
  if (!stsz) throw new Error(child(view, stbl, 'stz2') ? `${name} uses a compact sample size table (stz2), which this site cannot read` : `${name} has an audio track with no 'stsz' box`);
  const co64 = child(view, stbl, 'co64');
  const stco = co64 ?? need('stco');
  const count = view.getUint32(stsz.body + 8);
  const entries = (box: Box, size: number): DataView => {
    const length = Math.min(view.getUint32(box.body + 4), Math.floor((box.end - box.body - 8) / size));
    return new DataView(view.buffer, view.byteOffset + box.body + 8, length * size);
  };
  return {
    times: entries(stts, 8),
    chunks: entries(stsc, 12),
    constantSize: view.getUint32(stsz.body + 4),
    sizes: table(view, stsz, stsz.body + 12),
    count,
    offsets: entries(stco, co64 ? 8 : 4),
    offsetBytes: co64 ? 8 : 4,
  };
}

/** Each sample's byte offset and size, in decode order. */
function* sampleRanges(t: SampleTable): Generator<[offset: number, size: number]> {
  const chunkCount = t.offsets.byteLength / t.offsetBytes;
  const runs = t.chunks.byteLength / 12;
  let sample = 0;
  for (let run = 0; run < runs && sample < t.count; run++) {
    const first = t.chunks.getUint32(run * 12) - 1;
    const next = run + 1 < runs ? t.chunks.getUint32((run + 1) * 12) - 1 : chunkCount;
    const perChunk = t.chunks.getUint32(run * 12 + 4);
    for (let chunk = first; chunk < Math.min(next, chunkCount) && sample < t.count; chunk++) {
      let offset = t.offsetBytes === 8 ? Number(t.offsets.getBigUint64(chunk * 8)) : t.offsets.getUint32(chunk * 4);
      for (let i = 0; i < perChunk && sample < t.count; i++, sample++) {
        const size = t.constantSize || (sample * 4 + 4 <= t.sizes.byteLength ? t.sizes.getUint32(sample * 4) : 0);
        yield [offset, size];
        offset += size;
      }
    }
  }
}

/** Each sample's decode time and duration, in the track's timescale. */
function* sampleTimes(t: SampleTable): Generator<[time: number, duration: number]> {
  let time = 0;
  let delta = 0;
  let sample = 0;
  for (let run = 0; run < t.times.byteLength / 8 && sample < t.count; run++) {
    delta = t.times.getUint32(run * 8 + 4);
    for (let i = t.times.getUint32(run * 8); i > 0 && sample < t.count; i--, sample++) {
      yield [time, delta];
      time += delta;
    }
  }
  // A short stts: the last duration goes on.
  for (; sample < t.count; sample++) {
    yield [time, delta];
    time += delta;
  }
}

/**
 * Which samples ffmpeg decodes for an edit, [first, end): from the last sample at or before a
 * second ahead of the edit, to the first that starts at or after the edit's end. `skip` is the
 * edit's start, and `dropped` the start of the first sample that ends after it, both measured from
 * the first sample's time: ffmpeg drops the samples before that one whole.
 */
function editRange(t: SampleTable, edit: Edit | null, timescale: number): { first: number; end: number; skip: number; dropped: number } {
  if (!edit) return { first: 0, end: t.count, skip: 0, dropped: 0 };
  const from = Math.max(edit.start - timescale, 0);
  const until = edit.start + edit.duration;
  let first = 0;
  let firstTime = 0;
  let keptTime: number | null = null;
  let index = 0;
  for (const [time, duration] of sampleTimes(t)) {
    if (time <= from) [first, firstTime] = [index, time];
    if (keptTime === null && time + duration > edit.start) keptTime = time;
    if (time >= until) break;
    index++;
  }
  return { first, end: index, skip: edit.start - firstTime, dropped: Math.max((keptTime ?? firstTime) - firstTime, 0) };
}

/** The priming an iTunSMPB tag gives, as ffmpeg reads it, inside a udta or meta box. */
function itunesPriming(view: DataView, box: Box): number | null {
  const meta = box.type === 'meta' ? box : child(view, box, 'meta');
  if (!meta) return null;
  // An ISO meta box has a version and flags before its children; a QuickTime one does not.
  const body = typeAt(view, meta.body + 4) === 'hdlr' ? meta.body : meta.body + 4;
  const ilst = child(view, { ...meta, body }, 'ilst');
  if (!ilst) return null;
  let priming: number | null = null;
  for (const item of boxes(view, ilst.body, ilst.end)) {
    if (item.type !== '----') continue;
    const text = (type: string, skip: number): string | null => {
      const part = child(view, item, type);
      return part ? new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + part.body + skip, part.end - part.body - skip)) : null;
    };
    if (text('name', 4) !== 'iTunSMPB') continue;
    const fields = (text('data', 8) ?? '').trim().split(/\s+/);
    const values = fields.slice(1, 4).map((field) => (/^[0-9a-f]+$/i.test(field) ? parseInt(field, 16) : NaN));
    if (values.length === 3 && values.every((value) => !Number.isNaN(value)) && values[0]! > 0 && values[0]! < 16384) priming = values[0]!;
  }
  return priming;
}

interface Edit {
  /** Where the edit starts in the media and how long it runs, in the media's timescale. */
  start: number;
  duration: number;
}

/** The track's one non-empty edit, null without an edit list, or an error for several. */
function readEdit(view: DataView, trak: Box, movieScale: number, mediaScale: number, name: string): Edit | null {
  const elst = find(view, trak, 'edts', 'elst');
  if (!elst) return null;
  const version = view.getUint8(elst.body);
  const at = elst.body + 4;
  const count = view.getUint32(at);
  const size = version === 1 ? 20 : 12;
  const edits: Edit[] = [];
  for (let i = 0; i < count && at + 4 + (i + 1) * size <= elst.end; i++) {
    const p = at + 4 + i * size;
    const duration = version === 1 ? Number(view.getBigUint64(p)) : view.getUint32(p);
    const start = version === 1 ? Number(view.getBigInt64(p + 8)) : view.getInt32(p + 4);
    if (start === -1) continue;
    // ffmpeg rounds the movie-timescale duration to the media's timescale, to nearest.
    edits.push({ start, duration: movieScale > 0 ? Math.round((duration * mediaScale) / movieScale) : 0 });
  }
  if (edits.length > 1) throw new Error(`${name} has an edit list of ${edits.length} parts, which this site cannot follow; re-encode it with ffmpeg first`);
  // Only empty edits: ffmpeg plays none of the media.
  if (edits.length === 0 && count > 0) return { start: 0, duration: 0 };
  return edits[0] ?? null;
}

/** The first audio track of an MP4 file: its decoder configuration, trimming and samples. */
export class Mp4Audio {
  readonly config: Mp4AudioConfig;
  /** 'AAC' or 'MP3', for messages. */
  readonly format: 'AAC' | 'MP3';
  readonly #source: ByteSource;
  readonly #name: string;
  readonly #table: SampleTable;
  readonly #timescale: number;
  /** Samples [first, end) are decoded. */
  readonly #first: number;
  readonly #end: number;
  /** How to trim the decoded audio. */
  readonly gapless: Gapless;

  constructor(init: { source: ByteSource; name: string; config: Mp4AudioConfig; format: 'AAC' | 'MP3'; table: SampleTable; timescale: number; edit: Edit | null; priming: number | null }) {
    this.#source = init.source;
    this.#name = init.name;
    this.config = init.config;
    this.format = init.format;
    this.#table = init.table;
    this.#timescale = init.timescale;
    const range = editRange(init.table, init.edit, init.timescale);
    [this.#first, this.#end] = [range.first, range.end];
    // ffmpeg skips the media time as decoded samples, without converting between the media's
    // timescale and the decoder's rate.
    this.gapless = { start: Math.max(init.priming ?? range.skip, range.dropped), length: null };
  }

  /** The samples to decode, in batches each read with one slice of the file. */
  async *packets(): AsyncGenerator<Mp4Packet[]> {
    const ranges = sampleRanges(this.#table);
    const times = sampleTimes(this.#table);
    let firstTime: number | null = null;
    let batch: { offset: number; size: number; time: number; duration: number }[] = [];
    let from = 0;
    let to = 0;
    const flush = async (): Promise<Mp4Packet[]> => {
      const bytes = await read(this.#source, from, to);
      if (bytes.length < to - from) throw new Error(`${this.#name} is cut short: its audio runs past the end of the file`);
      const packets = batch.map(({ offset, size, time, duration }) => ({
        data: bytes.subarray(offset - from, offset - from + size),
        timestamp: Math.round((time * 1e6) / this.#timescale),
        duration: Math.round((duration * 1e6) / this.#timescale),
      }));
      batch = [];
      return packets;
    };
    for (let index = 0; index < this.#end; index++) {
      const range = ranges.next();
      const time = times.next();
      if (range.done || time.done) break;
      if (index < this.#first) continue;
      const [offset, size] = range.value;
      firstTime ??= time.value[0];
      const fits = offset >= from && offset <= to + BATCH_GAP && offset + size - from <= BATCH_BYTES && batch.length < BATCH_SAMPLES;
      if (batch.length > 0 && !fits) yield await flush();
      if (batch.length === 0) [from, to] = [offset, offset];
      to = Math.max(to, offset + size);
      batch.push({ offset, size, time: time.value[0] - firstTime, duration: time.value[1] });
    }
    if (batch.length > 0) yield await flush();
  }
}

/** Reads the moov box of an MP4 file and picks its audio as ffmpeg's `-map 0:a:0` does. */
export async function openMp4(source: ByteSource, name: string): Promise<Mp4Audio> {
  const view = await readMoov(source, name);
  try {
    return audioTrack(source, name, view);
  } catch (error) {
    // A table too short for what it claims to hold reads past the end of its DataView.
    if (error instanceof Damaged || error instanceof RangeError) throw new Error(`${name} cannot be read: ${error instanceof Damaged ? error.message : 'its moov box is damaged'}`, { cause: error });
    throw error;
  }
}

function audioTrack(source: ByteSource, name: string, view: DataView): Mp4Audio {
  const moov: Box = { type: 'moov', start: 0, body: 8, end: view.byteLength };
  if (view.getUint32(0) === 1) moov.body = 16;
  if (child(view, moov, 'cmov')) throw new Error(`${name} has a compressed moov box, which this site cannot read`);
  if (child(view, moov, 'mvex')) throw new Error(`${name} is a fragmented MP4, which this site cannot read; re-encode it with ffmpeg first`);
  const mvhd = child(view, moov, 'mvhd');
  const movieScale = mvhd ? timescaleOf(view, mvhd) : 0;
  let audio: { trak: Box; index: number } | null = null;
  let traks = 0;
  /** iTunSMPB priming from inside the audio trak, and from after it in the moov box. */
  let inside: number | null = null;
  let after: number | null = null;
  for (const box of boxes(view, moov.body, moov.end)) {
    if (box.type === 'trak') {
      const index = traks++;
      const hdlr = find(view, box, 'mdia', 'hdlr');
      if (!audio && hdlr && typeAt(view, hdlr.body + 8) === 'soun') {
        audio = { trak: box, index };
        const udta = child(view, box, 'udta');
        inside = udta ? itunesPriming(view, udta) : null;
      }
    } else if ((box.type === 'udta' || box.type === 'meta') && audio && audio.index === traks - 1) {
      after = itunesPriming(view, box) ?? after;
    }
  }
  if (!audio) throw new Error(`${name} has no audio track`);
  const mdia = find(view, audio.trak, 'mdia')!;
  const mdhd = child(view, mdia, 'mdhd');
  const stbl = find(view, mdia, 'minf', 'stbl');
  const stsd = stbl && child(view, stbl, 'stsd');
  if (!mdhd || !stbl || !stsd) throw new Error(`${name} has an audio track with no sample tables`);
  const timescale = timescaleOf(view, mdhd);
  if (timescale === 0) throw new Error(`${name} has an audio track with no timescale`);
  const { config, format } = sampleEntry(view, stsd, name);
  const table = sampleTable(view, stbl, name);
  if (table.count === 0) throw new Error(`${name} has an audio track with no samples`);
  const edit = readEdit(view, audio.trak, movieScale, timescale, name);
  // ffmpeg applies an edit list after reading the trak, over a tag inside it.
  const priming = after ?? (find(view, audio.trak, 'edts', 'elst') ? null : inside);
  return new Mp4Audio({ source, name, config, format, table, timescale, edit, priming });
}
