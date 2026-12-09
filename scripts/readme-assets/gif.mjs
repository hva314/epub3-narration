// Turns the frames from playback.mjs into an animated GIF, each frame shown for as long as the
// narration stays on its sentence (from the SMIL clip times), the last one held a little longer.
//   node scripts/readme-assets/gif.mjs <playback-dir> <out.gif> [width]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, out, width = '640'] = process.argv.slice(2);
if (!dir || !out) {
  console.error('usage: node scripts/readme-assets/gif.mjs <playback-dir> <out.gif> [width]');
  process.exit(2);
}
const HOLD_LAST = 2.5;

const frames = JSON.parse(readFileSync(join(dir, 'frames.json'), 'utf8'));
const lines = [];
for (const [i, frame] of frames.entries()) {
  const next = frames[i + 1];
  const seconds = next ? next.begin - frame.begin : frame.end - frame.begin + HOLD_LAST;
  lines.push(`file '${join(dir, 'frames', frame.file)}'`, `duration ${seconds.toFixed(3)}`);
}
// The concat demuxer needs the last file listed again for its duration to count.
lines.push(`file '${join(dir, 'frames', frames.at(-1).file)}'`);
const list = join(dir, 'frames.txt');
writeFileSync(list, `${lines.join('\n')}\n`);

execFileSync('ffmpeg', [
  '-nostdin', '-loglevel', 'error', '-y',
  '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', `scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none`,
  '-fps_mode', 'vfr', '-loop', '0', out,
]);
const total = frames.reduce((s, f, i) => s + ((frames[i + 1]?.begin ?? f.end + HOLD_LAST) - f.begin), 0);
console.log(`gif: ${out}, ${frames.length} frames, ${total.toFixed(1)} s`);
