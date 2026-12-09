import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { frameHeader, GaplessTrim, headerFrame, Mp3Demuxer } from '../src/engine/mp3.ts';

/** MPEG 2 Layer III, 22050 Hz, 64 kbit/s, mono: 208 bytes a frame (LibriVox's usual). */
const MPEG2_MONO = [0xff, 0xf3, 0x80, 0xc0];
/** MPEG 1 Layer III, 44100 Hz, 128 kbit/s, stereo: 417 bytes a frame. */
const MPEG1_STEREO = [0xff, 0xfb, 0x90, 0x00];

/** A frame of `length` bytes with `header`, its body filled with `fill`. */
function frame(header: number[], length: number, fill: number): Uint8Array {
  const bytes = new Uint8Array(length).fill(fill);
  bytes.set(header, 0);
  return bytes;
}

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/**
 * An Info/Xing header frame: the tag after the side information, a frame count, then (when
 * `encoder` is given) the LAME extension with `delay` and `padding`.
 */
function infoFrame(header: number[], length: number, tagAt: number, options: { name?: string; frames?: number; encoder?: string; delay?: number; padding?: number } = {}): Uint8Array {
  const bytes = frame(header, length, 0);
  const view = new DataView(bytes.buffer);
  bytes.set(ascii(options.name ?? 'Info'), tagAt);
  view.setUint32(tagAt + 4, options.frames === undefined ? 0 : 1);
  let at = tagAt + 8;
  if (options.frames !== undefined) {
    view.setUint32(at, options.frames);
    at += 4;
  }
  if (options.encoder !== undefined) {
    bytes.set(ascii(options.encoder.padEnd(9, '\0')), at);
    const delay = options.delay ?? 0;
    const padding = options.padding ?? 0;
    bytes[at + 21] = delay >> 4;
    bytes[at + 22] = ((delay & 0x0f) << 4) | (padding >> 8);
    bytes[at + 23] = padding & 0xff;
  }
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** An ID3v2.4 tag with `size` bytes of body. */
function id3(size: number): Uint8Array {
  const tag = new Uint8Array(10 + size).fill(0xff);
  tag.set([0x49, 0x44, 0x33, 4, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f], 0);
  return tag;
}

describe('MP3 frame headers', () => {
  it('reads the frame length, rate, channels and samples of MPEG 1 and MPEG 2 Layer III', () => {
    expect(frameHeader(new Uint8Array(MPEG2_MONO), 0)).toEqual({ length: 208, sampleRate: 22050, channels: 1, samples: 576 });
    expect(frameHeader(new Uint8Array(MPEG1_STEREO), 0)).toEqual({ length: 417, sampleRate: 44100, channels: 2, samples: 1152 });
    // The padding bit adds a byte.
    expect(frameHeader(new Uint8Array([0xff, 0xfb, 0x92, 0x00]), 0)?.length).toBe(418);
  });

  it('refuses what is not a Layer III frame header', () => {
    expect(frameHeader(new Uint8Array([0xff, 0xfd, 0x90, 0x00]), 0)).toBeNull(); // Layer II
    expect(frameHeader(new Uint8Array([0xff, 0xfb, 0x00, 0x00]), 0)).toBeNull(); // free format
    expect(frameHeader(new Uint8Array([0xff, 0xfb, 0xf0, 0x00]), 0)).toBeNull(); // bad bitrate
    expect(frameHeader(new Uint8Array([0xff, 0xfb, 0x9c, 0x00]), 0)).toBeNull(); // reserved rate
    expect(frameHeader(new Uint8Array([0xff, 0xeb, 0x90, 0x00]), 0)).toBeNull(); // reserved version
    expect(frameHeader(new Uint8Array([0xff, 0xfb, 0x90]), 0)).toBeNull(); // cut short
  });
});

describe('the Info/Xing header frame', () => {
  it('trims LAME encoder delay plus the decoder delay, and the padding', () => {
    const info = infoFrame(MPEG2_MONO, 208, 13, { frames: 68804, encoder: 'LAME3.99r', delay: 576, padding: 1147 });
    // ffmpeg's start_time for this file is 1105 samples: 576 of encoder delay, 529 of decoder delay.
    expect(headerFrame(info)).toEqual({ start: 1105, length: 68804 * 576 - 576 - 1147 });
  });

  it('trims only the decoder delay when ffmpeg wrote the tag with no encoder delay', () => {
    const info = infoFrame(MPEG2_MONO, 208, 13, { frames: 1150, encoder: 'Lavf', delay: 0, padding: 0 });
    expect(headerFrame(info)).toEqual({ start: 529, length: 1150 * 576 });
  });

  it('finds the tag after MPEG 1 stereo side information, under either name', () => {
    const info = infoFrame(MPEG1_STEREO, 417, 36, { name: 'Xing', frames: 10, encoder: 'Lavc62.11', delay: 576, padding: 1634 });
    expect(headerFrame(info)).toEqual({ start: 1105, length: 10 * 1152 - 576 - 1634 });
  });

  it('drops the frame without trimming when the tag has no LAME extension or no frame count', () => {
    expect(headerFrame(infoFrame(MPEG2_MONO, 208, 13, { frames: 5, encoder: 'GOGO' }))).toEqual({ start: 0, length: null });
    expect(headerFrame(infoFrame(MPEG2_MONO, 208, 13, { encoder: 'LAME3.100', delay: 576 }))).toEqual({ start: 1105, length: null });
    const vbri = frame(MPEG1_STEREO, 417, 0);
    vbri.set(ascii('VBRI'), 36);
    expect(headerFrame(vbri)).toEqual({ start: 0, length: null });
  });

  it('takes an ordinary first frame for audio', () => {
    expect(headerFrame(frame(MPEG2_MONO, 208, 0x55))).toBeNull();
    expect(headerFrame(frame(MPEG2_MONO, 30, 0x55))).toBeNull();
  });
});

describe('the MP3 demuxer', () => {
  const audio = [frame(MPEG2_MONO, 208, 1), frame(MPEG2_MONO, 208, 2), frame([0xff, 0xf3, 0x82, 0xc0], 209, 3)];
  const info = infoFrame(MPEG2_MONO, 208, 13, { frames: 3, encoder: 'LAME3.99r', delay: 576, padding: 100 });
  const stream = concat(id3(300), info, new Uint8Array([0x00, 0xff, 0x12]), ...audio, new Uint8Array(128).fill(0x54));

  function demux(bytes: Uint8Array, pieces: number[]): { frames: Uint8Array[]; demuxer: Mp3Demuxer } {
    const demuxer = new Mp3Demuxer();
    const frames: Uint8Array[] = [];
    let at = 0;
    for (const piece of pieces) {
      frames.push(...demuxer.push(bytes.subarray(at, at + piece)).map((f) => f.data));
      at += piece;
    }
    frames.push(...demuxer.push(bytes.subarray(at)).map((f) => f.data));
    return { frames, demuxer };
  }

  it('skips the ID3 tag, the header frame and junk, and hands out each audio frame whole', () => {
    const { frames, demuxer } = demux(stream, []);
    expect(frames).toEqual(audio);
    expect(demuxer.gapless).toEqual({ start: 1105, length: 3 * 576 - 576 - 100 });
  });

  it('gives the same frames however the bytes are split', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 12 }), (pieces) => {
        expect(demux(stream, pieces).frames).toEqual(audio);
      }),
    );
  });

  it('keeps every frame, and trims nothing, when there is no header frame', () => {
    const { frames, demuxer } = demux(concat(...audio), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(frames).toEqual(audio);
    expect(demuxer.gapless).toEqual({ start: 0, length: null });
  });

  it('sends nothing that only looks like a frame: other formats, or a header with no frame after it', () => {
    // Cover art or tag data full of sync-like bytes after the last frame, then the end.
    let seed = 7;
    const noise = Uint8Array.from({ length: 65_536 }, () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24);
    const lookalike = concat(frame(MPEG1_STEREO, 417, 9), new Uint8Array(3));
    const { frames } = demux(concat(...audio, new Uint8Array([0x54, 0x41, 0x47]), noise, lookalike, frame(MPEG2_MONO, 208, 4)), [1000, 5000, 20_000]);
    // The MPEG 1 look-alike is another format; the last MPEG 2 frame follows junk and nothing
    // confirms it, so it is dropped rather than risked.
    expect(frames).toEqual(audio);
  });

  it('picks the stream up again after junk once a second frame confirms the first', () => {
    const later = [frame(MPEG2_MONO, 208, 5), frame(MPEG2_MONO, 208, 6)];
    // Junk with a header-like run inside it, out of step with the last frame.
    const { frames } = demux(concat(audio[0]!, new Uint8Array([0x00, 0xff, 0xf3, 0x80]), new Uint8Array(40).fill(0x11), ...later), [3, 250]);
    expect(frames).toEqual([audio[0], ...later]);
  });

  it('knows nothing about trimming before it has seen a frame', () => {
    const demuxer = new Mp3Demuxer();
    expect(demuxer.push(id3(50).subarray(0, 20))).toEqual([]);
    expect(demuxer.gapless).toBeNull();
  });
});

describe('gapless trimming', () => {
  it('cuts the start and the end across decoded chunks', () => {
    const trim = new GaplessTrim({ start: 1105, length: 2000 });
    expect([trim.take(576), trim.take(576), trim.take(576), trim.take(576), trim.take(576), trim.take(576), trim.take(576)]).toEqual([
      [576, 576],
      [529, 576],
      [0, 576],
      [0, 576],
      [0, 576],
      [0, 225],
      [0, 0],
    ]);
  });

  it('keeps exactly the samples the header names, however the decoder chunks them', () => {
    fc.assert(
      fc.property(fc.nat(3000), fc.option(fc.nat(5000)), fc.array(fc.integer({ min: 1, max: 1500 }), { maxLength: 20 }), (start, length, chunks) => {
        const trim = new GaplessTrim({ start, length });
        const total = chunks.reduce((sum, n) => sum + n, 0);
        let kept = 0;
        let position = 0;
        let firstKept = Infinity;
        for (const count of chunks) {
          const [from, to] = trim.take(count);
          expect(0 <= from && from <= to && to <= count).toBe(true);
          if (to > from) firstKept = Math.min(firstKept, position + from);
          kept += to - from;
          position += count;
        }
        expect(firstKept).toBeGreaterThanOrEqual(start);
        expect(kept).toBe(Math.max(0, Math.min(total, length === null ? Infinity : start + length) - start));
      }),
    );
  });
});
