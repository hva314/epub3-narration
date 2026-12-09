// Names of the files a read-along build adds to the book, and the relative hrefs between book
// files. The native writer accepts only added names of this exact shape (EntryRules), so these
// stay in one place.
import type { CoreAudioType } from '../limits.ts';

/**
 * Audio types a read-along book may carry. The app's own writer uses the core types; the
 * desktop CLI also accepts the other types the app's importer can play (`BookAudio.MIME_TYPES`).
 */
export type ReadAlongAudioType = CoreAudioType | 'audio/ogg' | 'audio/opus' | 'audio/aac';

/** File extension of each audio type inside the book. */
const EXT: Record<ReadAlongAudioType, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg; codecs=opus': 'opus',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/aac': 'aac',
};

/** Highest number a four-digit SMIL or audio name can carry. */
export const MAX_NUMBERED = 9999;

export const pad4 = (n: number): string => String(n).padStart(4, '0');

/** The folder of a zip entry ('' at the root). */
export function folderOf(entry: string): string {
  const at = entry.lastIndexOf('/');
  return at < 0 ? '' : entry.slice(0, at);
}

/**
 * The folder the added files go in: `readalong` next to the package document, or `readalong-2`
 * up to `readalong-99` when the book already has a file or folder of that name (in any case).
 */
export function allocateFolder(opfPath: string, entries: readonly string[]): string {
  const dir = folderOf(opfPath);
  const taken = entries.map((e) => e.toLowerCase());
  for (let n = 1; n <= 99; n++) {
    const name = `${dir ? `${dir}/` : ''}readalong${n === 1 ? '' : `-${n}`}`;
    const lower = name.toLowerCase();
    if (!taken.some((e) => e === lower || e.startsWith(`${lower}/`))) return name;
  }
  throw new Error('the book already has folders named readalong to readalong-99');
}

export const cssEntry = (folder: string): string => `${folder}/readalong.css`;
/** The k-th SMIL file (1-based). */
export const smilEntry = (folder: string, k: number): string => `${folder}/${pad4(k)}.smil`;
/** Track i's audio file (0-based track, 1-based name). */
export const audioEntry = (folder: string, i: number, type: ReadAlongAudioType): string => `${folder}/audio/${pad4(i + 1)}.${EXT[type]}`;

/**
 * One path segment as an href segment. Percent-encoded as encodeURIComponent does, except for
 * the characters decodeURI leaves encoded (; : @ & = + $ ,), which stay literal: readers resolve
 * book hrefs with decodeURI (foliate's resolveURL), so %26 would never come back as '&'.
 */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%(3B|3A|40|26|3D|2B|24|2C)/g, (m) => decodeURIComponent(m));
}

/**
 * The href from the file `fromEntry` to `toEntry` (both zip entry names), each segment encoded,
 * with `#fragment` when given. A first segment holding ':' gets './' so it is not read as a scheme.
 */
export function relativeHref(fromEntry: string, toEntry: string, fragment?: string): string {
  const from = folderOf(fromEntry);
  const fromParts = from ? from.split('/') : [];
  const toParts = toEntry.split('/');
  let common = 0;
  while (common < fromParts.length && common < toParts.length - 1 && fromParts[common] === toParts[common]) common++;
  const up = fromParts.slice(common).map(() => '..');
  const down = toParts.slice(common).map(encodeSegment);
  let href = [...up, ...down].join('/');
  if (up.length === 0 && down[0]!.includes(':')) href = `./${href}`;
  return fragment === undefined ? href : `${href}#${fragment}`;
}
