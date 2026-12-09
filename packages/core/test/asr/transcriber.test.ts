import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE, Transcriber, VAD_WINDOW, type Recognition, type SpeechDetector, type SpeechRegion } from '../../src/asr/transcriber.ts';

/** A VAD stand-in that records the windows it is fed and hands out the regions it is told to. */
class FakeVad implements SpeechDetector {
  windows: number[] = [];
  flushed = 0;
  queue: SpeechRegion[] = [];
  /** Regions to release after the window with this index (0-based) or on flush (-1). */
  constructor(private readonly plan: Map<number, SpeechRegion[]>) {}
  acceptWaveform(samples: Float32Array): void {
    this.windows.push(samples.length);
    this.queue.push(...(this.plan.get(this.windows.length - 1) ?? []));
  }
  isEmpty(): boolean {
    return this.queue.length === 0;
  }
  front(): SpeechRegion {
    return this.queue[0]!;
  }
  pop(): void {
    this.queue.shift();
  }
  flush(): void {
    this.flushed += 1;
    this.queue.push(...(this.plan.get(-1) ?? []));
  }
}

const region = (startSec: number, seconds: number): SpeechRegion => ({ start: startSec * SAMPLE_RATE, samples: new Float32Array(seconds * SAMPLE_RATE) });
const heard = (text: string): Recognition => ({ text, tokens: text.split(' ').map((word) => ` ${word}`), timestamps: text.split(' ').map((_, i) => i * 0.3) });

describe('Transcriber', () => {
  it('feeds whole VAD windows across calls and pads the tail', () => {
    const vad = new FakeVad(new Map());
    const t = new Transcriber({ track: 0, model: 'm', vad, recognize: () => heard('x') });
    t.feed(new Float32Array(700));
    t.feed(new Float32Array(400));
    expect(vad.windows).toEqual([VAD_WINDOW, VAD_WINDOW]);
    t.end();
    expect(vad.windows).toEqual([VAD_WINDOW, VAD_WINDOW, VAD_WINDOW]);
    expect(vad.flushed).toBe(1);
    expect(t.samples).toBe(1100);
    expect(t.transcript().audioSec).toBe(0.069);
  });

  it('hears each region once, skips empty ones, and merges overlapping VAD regions in order', () => {
    const vad = new FakeVad(
      new Map([
        [0, [region(2, 1), { start: 0, samples: new Float32Array() }]],
        [1, [region(0, 1)]],
        [-1, [region(2.5, 1)]],
      ]),
    );
    const said: number[] = [];
    const regions: Array<[number, number]> = [];
    const t = new Transcriber({
      track: 3,
      model: 'en-test',
      vad,
      recognize: (samples) => {
        said.push(samples.length);
        return heard(said.length === 2 ? '' : 'hello there');
      },
      onRegion: (passages, endMs) => regions.push([passages, endMs]),
    });
    t.feed(new Float32Array(VAD_WINDOW * 2));
    t.end();
    const out = t.transcript();
    expect(said).toEqual([SAMPLE_RATE, SAMPLE_RATE, SAMPLE_RATE]);
    expect(regions).toEqual([
      [1, 3000],
      [1, 1000],
      [2, 3500],
    ]);
    expect(out).toMatchObject({ version: 1, track: '3', model: 'en-test', wordTimes: true });
    expect(out.segments.map((segment) => segment.text)).toEqual(['hello there', 'hello there']);
    expect(out.vad?.atomsMs).toEqual([
      [0, 1000],
      [2000, 3500],
    ]);
  });

  it('passes each passage on as it is heard, and stops when afterRecognition throws', () => {
    const vad = new FakeVad(new Map([[0, [region(0, 1), region(1, 1)]]]));
    const passages: string[] = [];
    let recognitions = 0;
    const t = new Transcriber({
      track: 0,
      model: 'm',
      vad,
      recognize: () => {
        recognitions += 1;
        return heard('one two');
      },
      onSegment: (segment) => passages.push(segment.text),
      afterRecognition: () => {
        if (recognitions === 1) throw new Error('stopped');
      },
    });
    expect(() => t.feed(new Float32Array(VAD_WINDOW))).toThrow('stopped');
    expect(recognitions).toBe(1);
    expect(passages).toEqual([]);
  });
});
