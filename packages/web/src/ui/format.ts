// How the page writes times, sizes and the core's messages for a person reading them.

/** A position in audio, as a player shows it: 4:05 or 1:02:03. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** A length of time in words: 9 h 41 min, 41 min, 45 s. */
export function span(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
  if (minutes >= 1) return `${minutes} min`;
  return `${Math.max(1, Math.round(ms / 1000))} s`;
}

/** A file size in megabytes (10^6 bytes), as file managers show it. */
export function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb >= 100 ? Math.round(mb) : mb >= 0.1 ? mb.toFixed(1) : mb.toFixed(2)} MB`;
}

export const count = (n: number): string => n.toLocaleString('en');

/** First letter up: the engine and the core write their messages in lower case. */
export const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export interface Warning {
  /** A note is good news (an early warning withdrawn); a warning asks the person to check something. */
  kind: 'warning' | 'note';
  text: string;
}

/**
 * A warning from the core, reworded for this page: the core writes for the command line
 * (--audio, Ctrl+C), and prefixes its own lines with "warning:" or "note:".
 */
export function warning(line: string): Warning {
  const prefix = /^\s*(warning|note):\s*/i.exec(line);
  const kind = prefix?.[1]?.toLowerCase() === 'note' ? 'note' : 'warning';
  const text = line
    .slice(prefix?.[0].length ?? 0)
    .replace(/check --audio, or press Ctrl\+C to stop/i, 'check the audio files, or press Stop')
    .replace(/check that --audio is this book's audiobook/i, "check that these files are this book's audiobook")
    .replace(/--audio/g, 'the audio files');
  return { kind, text: sentence(text.trim()) };
}

/** The live check's progress line ("  match so far: 1,234 sentences, 92% of words in the book"), in words. */
export function matchLine(line: string): string | null {
  const found = /match so far:\s*([\d,]+) sentences?, (\d+)% of words in the book/i.exec(line);
  if (!found) return null;
  return `So far ${found[1]} of the book’s sentences have been found in the audio, and ${found[2]}% of the words heard are in its text.`;
}
