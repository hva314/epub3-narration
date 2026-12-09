import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { downmix, Resampler } from '../src/engine/resample.ts';

/** A ramp: sample i is i, which linear interpolation reproduces exactly at any position. */
const ramp = (from: number, length: number): Float32Array => Float32Array.from({ length }, (_, i) => from + i);

function resampleInPieces(samples: Float32Array, rate: number, pieces: number[]): Float32Array {
  const resampler = new Resampler();
  const out: number[] = [];
  let at = 0;
  for (const piece of pieces) {
    out.push(...resampler.push(samples.subarray(at, at + piece), rate));
    at += piece;
  }
  out.push(...resampler.push(samples.subarray(at), rate));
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
  it('passes 16 kHz audio through unchanged', () => {
    const samples = ramp(0, 100);
    expect(new Resampler().push(samples, 16_000)).toBe(samples);
  });

  it('puts output sample j at input position j * rate / 16000', () => {
    const out = new Resampler().push(ramp(0, 4410), 44_100);
    expect(out.length).toBe(1600);
    for (let j = 0; j < out.length; j++) expect(out[j]).toBeCloseTo((j * 44_100) / 16_000, 3);
  });

  it('does not drift over a long stream', () => {
    // Ten million samples at 44.1 kHz in decoder-sized chunks: every output still sits on its
    // exact input position (a ramp stays within float32's integer range up to 2^24).
    const resampler = new Resampler();
    let produced = 0;
    let worst = 0;
    let fed = 0;
    for (let from = 0; from < 10_000_000; from += 1152) {
      fed += 1152;
      const out = resampler.push(ramp(from, 1152), 44_100);
      for (let k = 0; k < out.length; k++) worst = Math.max(worst, Math.abs(out[k]! - ((produced + k) * 44_100) / 16_000));
      produced += out.length;
    }
    // Every output whose right-hand neighbour has arrived: positions below the last input sample.
    expect(produced).toBe(Math.ceil(((fed - 1) * 16_000) / 44_100));
    expect(worst).toBeLessThanOrEqual(0.5);
  });

  it('gives the same samples however the input is chunked', () => {
    const samples = Float32Array.from({ length: 3000 }, (_, i) => Math.sin(i / 7));
    for (const rate of [22_050, 44_100, 48_000, 8_000]) {
      const whole = resampleInPieces(samples, rate, []);
      fc.assert(
        fc.property(fc.array(fc.integer({ min: 0, max: 700 }), { maxLength: 10 }), (pieces) => {
          expect(resampleInPieces(samples, rate, pieces)).toEqual(whole);
        }),
        { numRuns: 50 },
      );
    }
  });

  it('refuses a stream whose sample rate changes', () => {
    const resampler = new Resampler();
    resampler.push(ramp(0, 10), 44_100);
    expect(() => resampler.push(ramp(0, 10), 48_000)).toThrow('changes sample rate from 44100 Hz to 48000 Hz');
  });
});
