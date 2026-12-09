// Audio a read-along EPUB can carry: the file extension decides the EPUB media type. Nothing is
// transcoded; a format reading systems cannot play is refused with a conversion hint.
import type { ReadAlongAudioType } from '../index.ts';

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
