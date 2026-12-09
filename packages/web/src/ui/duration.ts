// How long an audio file plays, read from its first bytes so the page can show progress as
// "time heard of time in all" before the speech engine has heard it. The page cannot ask the
// browser (its Content-Security-Policy has no media-src, so no <audio> element plays a file),
// so this reads the headers itself: an MP3's Xing/Info or VBRI frame count, or the bit rate of a
// constant-bit-rate file; an MP4's (M4A, M4B, MP4) movie header, which for a video is the longest
// track's length. It is an estimate for display only; each track's real length comes from the
// engine when it finishes.
import { frameHeader } from '../engine/mp3.ts';
import { isMp4 } from '../engine/mp4.ts';

const HEAD_BYTES = 64 * 1024;

async function bytesOf(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

const u32 = (bytes: Uint8Array, at: number): number => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
const text = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));

async function mp3Duration(file: File): Promise<number | null> {
  let start = 0;
  const id3 = await bytesOf(file, 0, 10);
  if (text(id3, 0, 3) === 'ID3' && id3.length === 10) {
    // A 28-bit syncsafe size; a footer adds 10 bytes.
    start = 10 + ((id3[6]! << 21) | (id3[7]! << 14) | (id3[8]! << 7) | id3[9]!) + (id3[5]! & 0x10 ? 10 : 0);
  }
  const head = await bytesOf(file, start, start + HEAD_BYTES);
  for (let at = 0; at + 4 <= head.length; at++) {
    const frame = frameHeader(head, at);
    // A header counts when the next frame's header follows it.
    if (!frame || !frameHeader(head, at + frame.length)) continue;
    const mpeg1 = ((head[at + 1]! >> 3) & 3) === 3;
    const mono = head[at + 3]! >> 6 === 3;
    const tag = at + 4 + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17);
    let frames: number | null = null;
    if ((text(head, tag, 4) === 'Xing' || text(head, tag, 4) === 'Info') && u32(head, tag + 4) & 1) frames = u32(head, tag + 8);
    else if (text(head, at + 36, 4) === 'VBRI') frames = u32(head, at + 36 + 14);
    // No frame count: a constant bit rate, so the size says how many frames there are.
    frames ??= (file.size - start - at) / frame.length;
    return (frames * frame.samples * 1000) / frame.sampleRate;
  }
  return null;
}

/** An MP4's movie header (moov/mvhd): its duration over its time scale. */
async function mp4Duration(file: File): Promise<number | null> {
  let at = 0;
  // Top-level boxes, in order; moov may come after the audio data.
  for (let boxes = 0; at + 8 <= file.size && boxes < 64; boxes++) {
    const header = await bytesOf(file, at, at + 16);
    let size = u32(header, 0);
    const type = text(header, 4, 4);
    let body = 8;
    if (size === 1) {
      size = u32(header, 8) * 2 ** 32 + u32(header, 12);
      body = 16;
    } else if (size === 0) {
      size = file.size - at;
    }
    if (size < body) return null;
    if (type === 'moov') {
      const moov = await bytesOf(file, at + body, Math.min(at + size, at + body + HEAD_BYTES));
      for (let child = 0; child + 8 <= moov.length; ) {
        const childSize = u32(moov, child);
        if (text(moov, child + 4, 4) === 'mvhd') {
          const version = moov[child + 8]!;
          const fields = child + 12;
          const timescale = version === 1 ? u32(moov, fields + 16) : u32(moov, fields + 8);
          const duration = version === 1 ? u32(moov, fields + 20) * 2 ** 32 + u32(moov, fields + 24) : u32(moov, fields + 12);
          return timescale > 0 ? (duration * 1000) / timescale : null;
        }
        if (childSize < 8) return null;
        child += childSize;
      }
      return null;
    }
    at += size;
  }
  return null;
}

/** The file's playing time in milliseconds, or null when its headers do not say. */
export async function probeDuration(file: File): Promise<number | null> {
  try {
    // MP4 or MP3 as the engine decides it: from the first bytes, then the name.
    const ms = isMp4(await bytesOf(file, 0, 12), file.name) ? await mp4Duration(file) : await mp3Duration(file);
    return ms !== null && Number.isFinite(ms) && ms > 0 ? ms : null;
  } catch {
    return null;
  }
}
