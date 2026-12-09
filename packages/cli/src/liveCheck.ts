// The live match check while the audiobook is transcribed: how much of the text recognised so
// far is in the book (core LiveMatch, the aligner's own anchors). A wrong audiobook is reported
// within minutes instead of after hours of transcription; nothing is stopped.
import { LiveMatch, type LiveReport, type SentenceIn, type TxSegment } from '@epub3-narration/core';

/** A progress line per this much audio of a track. */
export const LIVE_LINE_MS = 60_000;

const share = (r: LiveReport): string => `${Math.round((100 * r.inBook) / Math.max(1, r.words))}%`;
const count = (n: number): string => n.toLocaleString('en');

export function verdictWarning(stats: { verdict: string; message: string }): string | null {
  if (stats.verdict !== 'wrong-book') return null;
  return `warning: most of the audio does not match the book's text (${stats.message}); check that --audio is this book's audiobook`;
}

export class LiveCheck {
  private readonly live: LiveMatch;
  private readonly log: ((line: string) => void) | null;
  private readonly warn: (line: string) => void;
  /** Audio before the current track (tracks are transcribed one after another). */
  private base = 0;
  private track: number | null = null;
  /** Where the current track's passages end so far. */
  private trackEnd = 0;
  /** Position in the whole audiobook of the last progress line. */
  private lastLine = -Infinity;
  private warned = false;
  private withdrawn = false;

  /** @param log progress lines (null with --quiet); warnings always go to `warn` */
  constructor(sentences: readonly SentenceIn[], lang: 'auto' | 'en' | 'vi', log: ((line: string) => void) | null, warn: (line: string) => void) {
    this.live = new LiveMatch(sentences, { lang });
    this.log = log;
    this.warn = warn;
  }

  /** A passage of `track` was recognised. */
  segment(track: number, segment: TxSegment): void {
    this.live.add(track, String(track), [segment]);
    const r = this.live.report();
    if (r.verdict === 'wrong' && !this.warned) {
      this.warned = true;
      this.warn(`warning: the audio does not seem to match the book (${share(r)} of ${count(r.words)} transcribed words are in its text); check --audio, or press Ctrl+C to stop`);
    } else if (r.verdict === 'match' && this.warned && !this.withdrawn) {
      // A long introduction without the book's text: the warning was early.
      this.withdrawn = true;
      this.warn(`note: the audio matches the book after all (${share(r)} of ${count(r.words)} transcribed words are in its text)`);
    }
    if (track !== this.track) {
      this.base += this.trackEnd;
      this.trackEnd = 0;
      this.track = track;
    }
    this.trackEnd = Math.max(this.trackEnd, segment.endMs);
    // The first line comes as soon as there is a verdict, then one a minute of audio, short
    // files or long.
    const at = this.base + segment.endMs;
    if (this.log && r.verdict !== 'early' && at - this.lastLine >= LIVE_LINE_MS) {
      this.lastLine = at;
      this.log(`  match so far: ${count(r.sentencesFound)} sentences, ${share(r)} of words in the book`);
    }
  }
}
