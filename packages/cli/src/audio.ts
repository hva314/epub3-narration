// The CLI's audio helpers around ffmpeg: a track's duration through ffprobe, and whether ffmpeg
// is installed. Which formats a book can carry is decided in core (audioTypeOf).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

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
