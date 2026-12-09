// Turns a book's content documents and the cues of its narration into the files of an EPUB 3
// Media Overlay book: each cued sentence wrapped in a <span id>, one SMIL file per narrated
// section, a stylesheet, and the edited package document. The desktop CLI supplies documents
// upgraded to EPUB 3 and cues from the aligner.
import {
  MAX_ENTRY_NAME,
  MAX_OVERLAY_AUDIO as MAX_TRACKS,
  MAX_RA_FILE_BYTES as MAX_FILE_BYTES,
  MAX_RA_FILES as MAX_FILES,
  MAX_RA_TOTAL_BYTES as MAX_TOTAL_BYTES,
  type ReadAlongStats,
} from '../limits.ts';
import { MAX_NUMBERED, allocateFolder, audioEntry, cssEntry, relativeHref, smilEntry, type ReadAlongAudioType } from './names.ts';
import { READALONG_CSS, checkPackage, editPackage, type PackageRefusal } from './opf.ts';
import { sentencesOf, type Sentence } from './sentences.ts';
import { buildSmil, clipsDuration, type SmilClip } from './smil.ts';
import { idPrefix, wrapPieces } from './wrap.ts';
import { XmlSerializeError } from './serialize.ts';
import { prepareXhtml, selfCheck, serializeXhtml } from './xhtml.ts';

const XHTML_TYPE = 'application/xhtml+xml';
// The size, file and track limits are in limits.ts.
/** Longest narrator name written to the package document. */
const MAX_NARRATOR = 500;

export type ReadAlongBuildRefusal = PackageRefusal | 'no_cues' | 'bad_cues' | 'stale_cues' | 'internal';

const REFUSALS: Record<PackageRefusal, string> = {
  epub2: 'This book is an EPUB 2 book. Only EPUB 3 books can carry narration.',
  has_overlays: 'This book already has its own narration.',
  fixed_layout: 'This book has a fixed page layout, which read-along does not support.',
};

export class ReadAlongBuildError extends Error {
  override name = 'ReadAlongBuildError';
  constructor(
    readonly reason: ReadAlongBuildRefusal,
    message: string,
  ) {
    super(message);
  }
}

/** One spine section, as the builder needs it. */
export interface ReadAlongBuildSection {
  /** Zip entry of the section's content document. */
  entry: string;
  /** Manifest id, as the package document declares it. */
  manifestId: string | null;
  /** As the package document declares it. */
  mediaType: string | null;
  /** Whether the text `open()` yields is UTF-8, as the build requires. */
  utf8: boolean;
  /** A fresh parse of the section document, or null when it cannot be read. */
  open(): Document | null;
}

/** The parts of an upgraded book that a build reads. */
export interface ReadAlongBuildSource {
  /** The spine, in reading order (section indexes are positions in it). */
  sections: readonly ReadAlongBuildSection[];
  /** Every entry name in the book's zip. */
  entries: readonly string[];
  /** Zip entry of the package document. */
  opfPath: string;
  /** The package document, as the upgrader or reader read it (not changed here). */
  opf: Document;
  /** The book's title, for a document that has none. */
  title: string;
  /** Locale for sentence segmentation (the book's language, or a user's choice). */
  locale: string;
}

/** One cued sentence, by its place in the upgraded book. */
export interface ReadAlongBuildCue {
  /** Position in the spine. */
  section: number;
  /** Position in the section's sentences (`sentencesOf`). */
  sentence: number;
  /** Index into the build's audio tracks. */
  track: number;
  startMs: number;
  endMs: number;
}

export interface ReadAlongBuildAudio {
  mediaType: ReadAlongAudioType;
}

export interface ReadAlongBuildOptions {
  cues: readonly ReadAlongBuildCue[];
  /** In track order; cue.track indexes this. */
  audio: readonly ReadAlongBuildAudio[];
  /** dcterms:modified, `2026-12-03T01:02:03Z`. */
  modified: string;
  /** Optional narrator name, written as media:narrator. */
  narrator?: string;
  /** Sections built so far, of those with cues. */
  onProgress?: (done: number, total: number) => void;
}

export interface GeneratedFile {
  kind: 'replace' | 'add';
  entry: string;
  text: string;
}

export interface ReadAlongBuildResult {
  /** In the order they should be assembled: sections, SMIL files, CSS, the package document. */
  files: GeneratedFile[];
  /** The zip entry of each track's audio file, in track order. */
  audio: string[];
  stats: ReadAlongStats;
}

interface Matched {
  sentence: Sentence;
  cue: ReadAlongBuildCue;
}

const wholeMs = (ms: number): boolean => Number.isSafeInteger(ms) && ms >= 0;

function checkOptions(options: ReadAlongBuildOptions): void {
  if (options.cues.length === 0) throw new ReadAlongBuildError('no_cues', 'there are no narrated sentences to build');
  if (options.audio.length === 0) throw new ReadAlongBuildError('bad_cues', 'the build has no audio tracks');
  if (options.audio.length > MAX_TRACKS) throw new ReadAlongBuildError('bad_cues', `the build has more than ${MAX_TRACKS} audio tracks`);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(options.modified)) {
    throw new ReadAlongBuildError('internal', 'the modification time is not an ISO-8601 UTC timestamp');
  }
  if (options.narrator !== undefined && options.narrator.length > MAX_NARRATOR) {
    throw new ReadAlongBuildError('internal', 'the narrator name is too long');
  }
  const seen = new Set<string>();
  options.cues.forEach((c, n) => {
    if (!Number.isSafeInteger(c.section) || c.section < 0) throw new ReadAlongBuildError('bad_cues', `cue ${n} names no section`);
    if (!Number.isSafeInteger(c.sentence) || c.sentence < 0) throw new ReadAlongBuildError('bad_cues', `cue ${n} names no sentence`);
    if (!Number.isSafeInteger(c.track) || c.track < 0 || c.track >= options.audio.length) {
      throw new ReadAlongBuildError('bad_cues', `cue ${n} names a track the build does not have`);
    }
    if (!wholeMs(c.startMs) || !wholeMs(c.endMs) || c.endMs <= c.startMs) {
      throw new ReadAlongBuildError('bad_cues', `cue ${n} does not end after it starts`);
    }
    const key = `${c.section}:${c.sentence}`;
    if (seen.has(key)) throw new ReadAlongBuildError('bad_cues', `cue ${n} repeats a sentence`);
    seen.add(key);
  });
}

/**
 * Builds the read-along files for `source`. Throws ReadAlongBuildError when the book or the
 * cues cannot give one. The caller copies the audio bytes into the returned entries and the
 * rest of the book around the returned files.
 */
export function buildReadAlong(source: ReadAlongBuildSource, options: ReadAlongBuildOptions): ReadAlongBuildResult {
  const refusal = checkPackage(source.opf);
  if (refusal) throw new ReadAlongBuildError(refusal, REFUSALS[refusal]);
  checkOptions(options);

  let folder: string;
  try {
    folder = allocateFolder(source.opfPath, source.entries);
  } catch (error) {
    throw new ReadAlongBuildError('internal', error instanceof Error ? error.message : String(error));
  }
  const entries = new Set(source.entries);
  /** Entries already replaced, lower-cased: a spine that lists one document twice gets one overlay. */
  const replaced = new Set<string>([source.opfPath.toLowerCase()]);
  const audio = options.audio.map((a, i) => audioEntry(folder, i, a.mediaType));
  const css = cssEntry(folder);
  if (audio.some((a) => a.length > MAX_ENTRY_NAME) || smilEntry(folder, 1).length > MAX_ENTRY_NAME || source.opfPath.length > MAX_ENTRY_NAME) {
    throw new ReadAlongBuildError('internal', 'the book’s folder names are too long');
  }

  const stats: ReadAlongStats = {
    cues: options.cues.length,
    included: 0,
    notFound: 0,
    unwrappable: 0,
    sectionFallback: 0,
    sections: source.sections.length,
    overlays: 0,
    durationMs: 0,
  };
  /** Fewer than half the cues found: the book's sentences changed since the matching. */
  const checkStale = () => {
    if (stats.notFound * 2 > stats.cues) {
      throw new ReadAlongBuildError('stale_cues', 'the narrated sentences no longer fit this book’s text');
    }
  };

  // Cues by section, in book order.
  const bySection = new Map<number, Map<number, ReadAlongBuildCue>>();
  for (const cue of options.cues) {
    const section = source.sections[cue.section];
    if (!section) {
      stats.notFound += 1;
      continue;
    }
    let cues = bySection.get(cue.section);
    if (!cues) bySection.set(cue.section, (cues = new Map()));
    cues.set(cue.sentence, cue);
  }
  checkStale();

  const order = [...bySection.keys()].sort((a, b) => a - b);
  const total = order.length;
  const files: GeneratedFile[] = [];
  const overlays: Array<{ docManifestId: string; smilEntry: string; durationMs: number }> = [];
  let totalBytes = 0;
  let done = 0;

  const addFile = (file: GeneratedFile) => {
    const bytes = new TextEncoder().encode(file.text).length;
    if (bytes > MAX_FILE_BYTES) throw new ReadAlongBuildError('internal', `generated file ${file.entry} is too large`);
    totalBytes += bytes;
    if (totalBytes > MAX_TOTAL_BYTES) throw new ReadAlongBuildError('internal', 'the generated files are too large');
    if (files.length + 1 > MAX_FILES) throw new ReadAlongBuildError('internal', 'the book has too many narrated sections');
    files.push(file);
  };

  for (const index of order) {
    const cues = bySection.get(index)!;
    const section = source.sections[index]!;
    const eligible =
      section.mediaType === XHTML_TYPE &&
      section.manifestId !== null &&
      section.entry.length <= MAX_ENTRY_NAME &&
      entries.has(section.entry) &&
      !replaced.has(section.entry.toLowerCase()) &&
      section.utf8;
    const doc = eligible ? sectionDocument(section) : null;
    const sentences = doc ? sentencesOf(doc, source.locale).sentences : [];
    if (!doc || sentences.length === 0) {
      stats.sectionFallback += cues.size;
      done += 1;
      options.onProgress?.(done, total);
      checkStale();
      continue;
    }
    const matched: Matched[] = [];
    for (const [sentence, cue] of [...cues.entries()].sort((a, b) => a[0] - b[0])) {
      const piece = sentences[sentence];
      if (!piece) {
        stats.notFound += 1;
        continue;
      }
      matched.push({ sentence: piece, cue });
    }
    if (matched.length < cues.size) checkStale();
    const shipped = buildSection(section, doc, sentences, matched);
    if (shipped) {
      if (overlays.length + 1 > MAX_NUMBERED) throw new ReadAlongBuildError('internal', 'the book has too many narrated sections');
      const smil = smilEntry(folder, overlays.length + 1);
      const text = buildSmil({ smilEntry: smil, docEntry: section.entry, clips: shipped.clips });
      replaced.add(section.entry.toLowerCase());
      addFile({ kind: 'replace', entry: section.entry, text: shipped.markup });
      addFile({ kind: 'add', entry: smil, text });
      overlays.push({ docManifestId: section.manifestId!, smilEntry: smil, durationMs: clipsDuration(shipped.clips) });
      stats.included += shipped.clips.length;
    }
    done += 1;
    options.onProgress?.(done, total);
    checkStale();
  }

  if (overlays.length === 0) throw new ReadAlongBuildError('internal', 'none of the narrated sentences could be marked in the book’s text');
  addFile({ kind: 'add', entry: css, text: READALONG_CSS });
  const edited = editPackage(source.opf, {
    opfPath: source.opfPath,
    cssEntry: css,
    overlays,
    audio: options.audio.map((a, i) => ({ entry: audio[i]!, mediaType: a.mediaType })),
    modified: options.modified,
    ...(options.narrator === undefined ? {} : { narrator: options.narrator }),
  });
  addFile({ kind: 'replace', entry: source.opfPath, text: edited.text });
  stats.overlays = overlays.length;
  stats.durationMs = edited.durationMs;
  return { files, audio, stats };

  /** The section's XHTML with the matched sentences wrapped, checked, and its clips. */
  function buildSection(
    section: ReadAlongBuildSection,
    doc: Document,
    sentences: readonly Sentence[],
    matched: readonly Matched[],
  ): { markup: string; clips: SmilClip[] } | null {
    const prefix = idPrefix(doc);
    const targets = matched.map((m, k) => ({ range: m.sentence.range, id: `${prefix}${k + 1}` }));
    const outcomes = wrapPieces(doc, targets);
    const wrapped = matched.flatMap((m, k) => (outcomes[k] === 'wrapped' ? [{ ...m, id: targets[k]!.id }] : []));
    stats.unwrappable += matched.length - wrapped.length;
    if (wrapped.length === 0) return null;

    prepareXhtml(doc, { cssHref: relativeHref(section.entry, css), title: source.title, lang: source.locale });
    let markup: string;
    try {
      markup = serializeXhtml(doc);
    } catch (error) {
      // Namespaces the section cannot be written with: it stays as the book has it, as when the check fails.
      if (!(error instanceof XmlSerializeError)) throw error;
      stats.sectionFallback += wrapped.length;
      return null;
    }
    const spans = new Map(wrapped.map((w) => [w.id, w.sentence.text]));
    if (!selfCheck(markup, source.locale, sentences.map((s) => s.text), spans)) {
      stats.sectionFallback += wrapped.length;
      return null;
    }
    const clips = wrapped.map(({ id, cue }) => ({ spanId: id, audioEntry: audio[cue.track]!, startMs: cue.startMs, endMs: cue.endMs }));
    return { markup, clips };
  }
}

/** The section document, or null when it cannot be read (counted as a fallback). */
function sectionDocument(section: ReadAlongBuildSection): Document | null {
  try {
    return section.open();
  } catch {
    return null;
  }
}
