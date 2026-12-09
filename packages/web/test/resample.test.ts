import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { downmix, Resampler } from '../src/engine/resample.ts';

const tone = (hz: number, rate: number, length: number, amplitude = 0.5, from = 0): Float32Array =>
  Float32Array.from({ length }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * (from + i)) / rate));

const rms = (samples: Float32Array): number => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);

function resampleInPieces(samples: Float32Array, rate: number, pieces: number[]): Float32Array {
  const resampler = new Resampler();
  const out: number[] = [];
  let at = 0;
  for (const piece of pieces) {
    out.push(...resampler.push(samples.subarray(at, at + piece), rate));
    at += piece;
  }
  out.push(...resampler.push(samples.subarray(at), rate));
  out.push(...resampler.end());
  return Float32Array.from(out);
}

describe('downmix', () => {
  it('averages the channels', () => {
    expect(downmix([Float32Array.of(1, 0, -1), Float32Array.of(0, 1, 1)])).toEqual(Float32Array.of(0.5, 0.5, 0));
  });

  it('hands a single channel back as it is', () => {
    const mono = Float32Array.of(0.25, -0.5);
    expect(downmix([mono])).toBe(mono);
  });
});

describe('the resampler', () => {
  it('rounds 16 kHz audio to 16-bit steps, as the CLI gets it from ffmpeg, and changes nothing else', () => {
    const resampler = new Resampler();
    expect(resampler.push(Float32Array.of(0.1, -1.5, 2, 1 / 32768), 16_000)).toEqual(Float32Array.of(3277 / 32768, -1, 32767 / 32768, 1 / 32768));
    expect(resampler.end()).toEqual(new Float32Array(0));
  });

  it('keeps speech frequencies in place, centred on input position j * rate / 16000', () => {
    for (const rate of [22_050, 44_100, 48_000, 11_025]) {
      const out = resampleInPieces(tone(1000, rate, rate), rate, []);
      const expected = tone(1000, 16_000, 16_000);
      // Away from the mirrored ends, within a few 16-bit steps of the ideal 16 kHz tone.
      const middle = out.subarray(200, 15_800);
      const error = middle.map((x, i) => x - expected[200 + i]!);
      expect(Math.max(...error.map(Math.abs))).toBeLessThan(0.002);
    }
  });

  it('filters out what lies above 8 kHz instead of folding it into speech', () => {
    // A 10 kHz tone at 44.1 kHz would alias to 6 kHz; the low-pass removes it.
    expect(rms(resampleInPieces(tone(10_000, 44_100, 44_100), 44_100, []).subarray(200, -200))).toBeLessThan(0.002);
    // A 7 kHz tone is inside the band and passes nearly whole.
    expect(rms(resampleInPieces(tone(7000, 44_100, 44_100), 44_100, []).subarray(200, -200))).toBeGreaterThan(0.33);
  });

  it('does not drift over a long stream', () => {
    // Two million samples at 44.1 kHz in decoder-sized pieces: the last part still lines up
    // with the ideal tone to the sample, so chunk boundaries lose or add nothing.
    const resampler = new Resampler();
    const length = 2_000_000;
    let produced = 0;
    const tail: number[] = [];
    for (let from = 0; from < length; from += 1152) {
      const out = resampler.push(tone(440, 44_100, Math.min(1152, length - from), 0.5, from), 44_100);
      produced += out.length;
      if (from > length - 20_000) for (const x of out) tail.push(x);
    }
    const start = produced - tail.length;
    const expected = tone(440, 16_000, tail.length, 0.5, start);
    let worst = 0;
    for (let i = 0; i < tail.length; i++) worst = Math.max(worst, Math.abs(tail[i]! - expected[i]!));
    expect(tail.length).toBeGreaterThan(7000);
    expect(worst).toBeLessThan(0.002);
  });

  it('gives as many samples as the audio lasts, to within one, and the same samples however it is chunked', () => {
    const samples = tone(300, 44_100, 5000).map((x, i) => x + 0.1 * Math.sin(i / 3));
    for (const rate of [22_050, 44_100, 48_000, 8000]) {
      const whole = resampleInPieces(samples, rate, []);
      expect(Math.abs(whole.length - (samples.length * 16_000) / rate)).toBeLessThan(1);
      fc.assert(
        fc.property(fc.array(fc.integer({ min: 0, max: 900 }), { maxLength: 10 }), (pieces) => {
          expect(resampleInPieces(samples, rate, pieces)).toEqual(whole);
        }),
        { numRuns: 40 },
      );
    }
  });

  // ffmpeg 8.0.1's counts: ffmpeg -f f32le -ar <rate> -ac 1 -i - -ac 1 -ar 16000 -f s16le -.
  // The count depends only on the rate and the length. At the end ffmpeg mirrors half of the input
  // it still holds, not half a filter: before that, 44.1 and 48 kHz audio could end one sample long.
  it.each([
    [44100, 609928, 221289],
    [44100, 467824, 169732],
    [44100, 13230080, 4800029],
    [44100, 100000, 36281],
    [48000, 149881, 49960],
    [48000, 42511, 14170],
    [48000, 302149, 100716],
    [48000, 96000, 32000],
    [22050, 1000003, 725626],
    [22050, 777777, 564374],
    [24000, 500001, 333334],
    [32000, 333333, 166667],
    [11025, 123457, 179167],
    [8000, 99999, 199998],
  ])('ends %d Hz audio of %d samples where ffmpeg does, after %d samples', (rate, length, expected) => {
    const resampler = new Resampler();
    const frame = new Float32Array(1152);
    let produced = 0;
    for (let at = 0; at < length; at += frame.length) produced += resampler.push(frame.subarray(0, Math.min(frame.length, length - at)), rate).length;
    produced += resampler.end().length;
    expect(produced).toBe(expected);
  });

  it('refuses a stream whose sample rate changes, and audio after the end', () => {
    const resampler = new Resampler();
    resampler.push(tone(440, 44_100, 10), 44_100);
    expect(() => resampler.push(tone(440, 48_000, 10), 48_000)).toThrow('changes sample rate from 44100 Hz to 48000 Hz');
    resampler.end();
    expect(() => resampler.push(tone(440, 44_100, 10), 44_100)).toThrow('has ended');
  });

  it('refuses a rate it cannot resample exactly', () => {
    expect(() => new Resampler().push(tone(440, 44_101, 10), 44_101)).toThrow('44101 Hz cannot be resampled');
  });
});
