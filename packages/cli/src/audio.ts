// Audio files the CLI can embed: the extension decides the EPUB media type, and ffprobe is
// used for a duration when it is installed. Nothing is transcoded; a format reading systems cannot
// play is refused with a conversion hint.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ReadAlongAudioType } from '@epub3-narration/core';

const run = promisify(execFile);

/** Media type by lower-case extension, in the set reading systems play. */
const TYPES: Record<string, ReadAlongAudioType> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.m4b': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg; codecs=opus',
  '.aac': 'audio/aac',
};

/** Extensions reading systems do not play, with the ffmpeg command that makes an M4A from one. */
const UNSUPPORTED = new Set(['.wav', '.flac', '.webm', '.wma', '.aiff', '.aif', '.caf', '.alac']);

export function extensionOf(path: string): string {
  const at = path.lastIndexOf('.');
  return at < 0 ? '' : path.slice(at).toLowerCase();
}

/** The EPUB media type for an audio path; throws with a conversion hint for anything else. */
export function audioTypeOf(path: string): ReadAlongAudioType {
  const ext = extensionOf(path);
  const type = TYPES[ext];
  if (type) return type;
  if (UNSUPPORTED.has(ext)) {
    throw new Error(`${path}: ${ext} is not a format EPUB reading systems play; convert it first, e.g. ffmpeg -i … -c:a aac -b:a 128k out.m4a`);
  }
  throw new Error(`${path}: unknown audio extension${ext ? ` ${ext}` : ''}; use MP3, M4A/M4B/MP4, Ogg/Opus or AAC`);
}

/** A track's length in ms through ffprobe, or null when ffprobe is missing or cannot read it. */
export async function probeDurationMs(path: string): Promise<number | null> {
  try {
    const { stdout } = await run(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
      { timeout: 20_000, maxBuffer: 1024 * 1024 },
    );
    const seconds = Number(stdout.trim());
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
  } catch {
    return null;
  }
}

/** Whether ffmpeg can be run; the transcription path needs it. */
export async function hasFfmpeg(): Promise<boolean> {
  try {
    await run('ffmpeg', ['-version'], { timeout: 10_000, maxBuffer: 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}
