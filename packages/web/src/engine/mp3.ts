// Splits an MP3 byte stream into frames for WebCodecs' AudioDecoder, which takes one frame per
// chunk. ID3v2 tags at the start and any bytes that are not a valid MPEG audio Layer III header
// (ID3v1, APE tags, junk) are skipped.
//
// The CLI decodes with ffmpeg, so the browser trims the decoded audio as ffmpeg does, or every
// cue would start late: an Info/Xing or VBRI header frame is not audio and is dropped, and when
// it carries a LAME-style tag (encoder LAME, Lavf or Lavc), the encoder delay plus the decoder's
// own 529 samples are cut from the start and the padding from the end. Measured on the sample
// audiobook, Chromium and Firefox otherwise run 1105 samples (50 ms) ahead of ffmpeg.

export interface Mp3Frame {
  data: Uint8Array;
  sampleRate: number;
  channels: number;
  /** Samples per channel the frame decodes to. */
  samples: number;
}

const BITRATES_KBPS: Record<'v1' | 'v2', readonly number[]> = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
/** Sample rates by MPEG version bits: 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5. */
const RATES: Record<number, readonly number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** Samples an MP3 decoder outputs before the first encoded sample (ffmpeg's 528 + 1). */
const DECODER_DELAY = 529;

/** Which decoded samples are the audio, counted per channel from the first decoded sample. */
export interface Gapless {
  /** Samples to drop at the start. */
  start: number;
  /** Samples to keep after those, or null to keep the rest. */
  length: number | null;
}

const NO_TRIM: Gapless = { start: 0, length: null };

/**
 * Reads the Info/Xing or VBRI header a first frame may be, as ffmpeg's demuxer does. Returns
 * null when the frame is audio.
 */
export function headerFrame(frame: Uint8Array): Gapless | null {
  const text = (at: number, length: number): string => String.fromCharCode(...frame.subarray(at, at + length));
  const u32 = (at: number): number => ((frame[at]! << 24) | (frame[at + 1]! << 16) | (frame[at + 2]! << 8) | frame[at + 3]!) >>> 0;
  if (frame.length < 40) return null;
  const mpeg1 = ((frame[1]! >> 3) & 3) === 3;
  const mono = frame[3]! >> 6 === 3;
  // The tag follows the 4-byte header and the side information.
  const tag = 4 + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17);
  if (text(36, 4) === 'VBRI') return NO_TRIM;
  const name = text(tag, 4);
  if (name !== 'Xing' && name !== 'Info') return null;
  const flags = u32(tag + 4);
  let at = tag + 8;
  let frames = 0;
  if (flags & 1) {
    frames = u32(at);
    at += 4;
  }
  if (flags & 2) at += 4;
  if (flags & 4) at += 100;
  if (flags & 8) at += 4;
  // The LAME extension: a 9-byte encoder name, 12 bytes of other fields, then 12 bits of
  // encoder delay and 12 bits of padding.
  if (at + 24 > frame.length || !['LAME', 'Lavf', 'Lavc'].includes(text(at, 4))) return NO_TRIM;
  const delay = (frame[at + 21]! << 4) | (frame[at + 22]! >> 4);
  const padding = ((frame[at + 22]! & 0x0f) << 8) | frame[at + 23]!;
  const samplesPerFrame = mpeg1 ? 1152 : 576;
  return { start: delay + DECODER_DELAY, length: frames > 0 ? frames * samplesPerFrame - delay - padding : null };
}

/** Cuts decoded audio down to what `gapless` says is the audio, one decoded chunk at a time. */
export class GaplessTrim {
  readonly #gapless: Gapless;
  #position = 0;

  constructor(gapless: Gapless) {
    this.#gapless = gapless;
  }

  /** The part of the next `count` decoded samples to keep, as [from, to) within them. */
  take(count: number): [number, number] {
    const begin = this.#position;
    this.#position += count;
    const keepTo = this.#gapless.length === null ? Infinity : this.#gapless.start + this.#gapless.length;
    const from = Math.min(Math.max(this.#gapless.start - begin, 0), count);
    const to = Math.max(Math.min(keepTo - begin, count), from);
    return [from, to];
  }
}

/** The Layer III frame whose header starts at `at`, or null when there is none. */
export function frameHeader(bytes: Uint8Array, at: number): Omit<Mp3Frame, 'data'> & { length: number } | null {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1]! & 0xe0) !== 0xe0) return null;
  const version = (bytes[at + 1]! >> 3) & 3;
  const layer = (bytes[at + 1]! >> 1) & 3;
  const bitrateIndex = bytes[at + 2]! >> 4;
  const rateIndex = (bytes[at + 2]! >> 2) & 3;
  const padding = (bytes[at + 2]! >> 1) & 1;
  // Reserved version, not Layer III, free-format or bad bitrate, reserved rate.
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const bitrate = BITRATES_KBPS[version === 3 ? 'v1' : 'v2'][bitrateIndex]! * 1000;
  const sampleRate = RATES[version]![rateIndex]!;
  const length = Math.floor(((version === 3 ? 144 : 72) * bitrate) / sampleRate) + padding;
  return { length, sampleRate, channels: bytes[at + 3]! >> 6 === 3 ? 1 : 2, samples: version === 3 ? 1152 : 576 };
}

/** The header bits every frame of a stream shares: sync, version, layer and sample rate. */
const SAME_HEADER_MASK = (0xffe00000 | (3 << 19) | (3 << 17) | (3 << 10)) >>> 0;

function headerBits(bytes: Uint8Array, at: number): number {
  return ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
}

/**
 * Feeds bytes in any pieces; hands back whole frames in order. As in ffmpeg, a frame must share
 * the first frame's version, layer and sample rate, and after bytes that are not a frame (tags,
 * cover art, junk) a frame header only counts when another matching one follows it, so data
 * that merely looks like a header is not sent to the decoder.
 */
export class Mp3Demuxer {
  #pending = new Uint8Array(0);
  #skip = 0;
  #started = false;
  #gapless: Gapless | null = null;
  #format: number | null = null;
  /** Whether the pending bytes start where a frame is expected (no bytes were skipped). */
  #inStep = true;

  /** How to trim the decoded audio; known once the first frame has been seen. */
  get gapless(): Gapless | null {
    return this.#gapless;
  }

  push(bytes: Uint8Array): Mp3Frame[] {
    let buffer = bytes;
    if (this.#pending.length > 0) {
      buffer = new Uint8Array(this.#pending.length + bytes.length);
      buffer.set(this.#pending, 0);
      buffer.set(bytes, this.#pending.length);
    }
    let at = Math.min(this.#skip, buffer.length);
    this.#skip -= at;
    if (!this.#started && this.#skip === 0) {
      if (buffer.length - at < 10) {
        this.#pending = buffer.slice(at);
        return [];
      }
      this.#started = true;
      // ID3v2: "ID3", version, flags, then a 28-bit syncsafe size; a footer adds 10 bytes.
      if (buffer[at] === 0x49 && buffer[at + 1] === 0x44 && buffer[at + 2] === 0x33) {
        const size = (buffer[at + 6]! << 21) | (buffer[at + 7]! << 14) | (buffer[at + 8]! << 7) | buffer[at + 9]!;
        const total = 10 + size + (buffer[at + 5]! & 0x10 ? 10 : 0);
        const available = Math.min(total, buffer.length - at);
        at += available;
        this.#skip = total - available;
      }
    }
    const frames: Mp3Frame[] = [];
    while (at + 4 <= buffer.length) {
      const header = frameHeader(buffer, at);
      const format = header ? (headerBits(buffer, at) & SAME_HEADER_MASK) >>> 0 : null;
      if (!header || (this.#format !== null && format !== this.#format)) {
        at += 1;
        this.#inStep = false;
        continue;
      }
      if (at + header.length > buffer.length) break;
      if (!this.#inStep) {
        const next = at + header.length;
        // Wait for the bytes that confirm it; at the end of the file it is dropped.
        if (next + 4 > buffer.length) break;
        if (!frameHeader(buffer, next) || (headerBits(buffer, next) & SAME_HEADER_MASK) >>> 0 !== format) {
          at += 1;
          continue;
        }
      }
      this.#format = format;
      this.#inStep = true;
      const data = buffer.slice(at, at + header.length);
      at += header.length;
      if (!this.#gapless) {
        const info = headerFrame(data);
        this.#gapless = info ?? NO_TRIM;
        if (info) continue;
      }
      frames.push({ data, sampleRate: header.sampleRate, channels: header.channels, samples: header.samples });
    }
    this.#pending = buffer.slice(at);
    return frames;
  }
}
