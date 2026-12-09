import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelPaths } from '../src/asr/models.ts';
import type { SpeechSegmentView } from '../src/asr/sherpa.ts';
import { transcribeAudio } from '../src/asr/transcribe.ts';
import type { TxSegment } from '@epub3-narration/core/book';

const RATE = 16_000;
/** The fake VAD reports one speech region per this many samples it is given. */
const REGION = RATE * 2;

vi.mock('../src/asr/sherpa.ts', () => ({
  loadSherpa: async () => {
    let seen = 0;
    let next = 0;
    const queue: SpeechSegmentView[] = [];
    return {
      createVad: () => ({
        acceptWaveform(samples: Float32Array) {
          seen += samples.length;
          for (; seen >= next + REGION; next += REGION) queue.push({ start: next, samples: new Float32Array(REGION) });
        },
        isEmpty: () => queue.length === 0,
        front: () => queue[0]!,
        pop: () => void queue.shift(),
        flush() {},
      }),
      recognize: () => {
        const words = ['alpha', 'river', 'flows'];
        return { text: words.join(' '), tokens: words.map((w) => ` ${w}`), timestamps: [0, 0.5, 1] };
      },
    };
  },
}));

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** 16 kHz mono 16-bit PCM WAV of silence. */
function wav(seconds: number): Uint8Array {
  const samples = seconds * RATE;
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples * 2, true);
  return out;
}

describe('transcribeAudio', () => {
  it('hands over each passage as soon as it is recognised', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'epub3-narration-tx-'));
    dirs.push(dir);
    // A stand-in for ffmpeg that writes the decoded audio to its standard output.
    const audio = join(dir, 'decoded.wav');
    await writeFile(audio, wav(7));
    const ffmpeg = join(dir, 'ffmpeg');
    await writeFile(ffmpeg, `#!/bin/sh\ncat '${audio}'\n`);
    await chmod(ffmpeg, 0o755);
    const paths: ModelPaths = { spec: null, encoder: 'e', decoder: 'd', joiner: 'j', tokens: 't', vad: 'v' };

    const handed: TxSegment[] = [];
    const tx = await transcribeAudio(join(dir, 'book.m4a'), 0, { paths, threads: 1, ffmpeg, onSegment: (s) => handed.push(s) });
    expect(tx.segments).toHaveLength(3);
    expect(handed).toEqual(tx.segments);
    expect(handed.map((s) => s.startMs)).toEqual([0, 2000, 4000]);
  });
});
