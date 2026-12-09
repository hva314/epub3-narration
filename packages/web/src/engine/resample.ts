// Turns decoded audio of any rate and channel count into the 16 kHz mono the VAD and the
// recognizer take: channels are averaged, then samples are linearly interpolated. Output sample
// j sits at input position j * inRate / 16000, computed from integer counts so a ten-hour book
// does not drift.
import { SAMPLE_RATE } from '@epub3-narration/core/asr';

/** Averages planar channels into one. */
export function downmix(planes: readonly Float32Array[]): Float32Array {
  if (planes.length === 1) return planes[0]!;
  const length = planes[0]!.length;
  const mono = new Float32Array(length);
  for (const plane of planes) for (let i = 0; i < length; i++) mono[i]! += plane[i]!;
  for (let i = 0; i < length; i++) mono[i]! /= planes.length;
  return mono;
}

export class Resampler {
  #rate = 0;
  /** Input samples before the current chunk. */
  #consumed = 0;
  /** Output samples produced so far. */
  #produced = 0;
  /** The last input sample of the previous chunk, at index -1 of the current one. */
  #previous = 0;

  /** Resamples the next chunk of mono audio at `rate` Hz. The rate cannot change mid-stream. */
  push(samples: Float32Array, rate: number): Float32Array {
    if (this.#rate === 0) this.#rate = rate;
    else if (rate !== this.#rate) throw new Error(`the audio changes sample rate from ${this.#rate} Hz to ${rate} Hz partway through`);
    if (rate === SAMPLE_RATE) {
      this.#consumed += samples.length;
      this.#produced += samples.length;
      return samples;
    }
    const length = samples.length;
    if (length === 0) return samples;
    // Output samples whose position falls before the chunk's last sample: their right-hand
    // neighbour is in this chunk. The rest wait for the next chunk.
    const limit = this.#consumed + length - 1;
    const out = new Float32Array(Math.ceil(((length + 1) * SAMPLE_RATE) / rate) + 1);
    let count = 0;
    for (;;) {
      const scaled = this.#produced * rate;
      const whole = Math.floor(scaled / SAMPLE_RATE);
      if (whole >= limit) break;
      const fraction = (scaled - whole * SAMPLE_RATE) / SAMPLE_RATE;
      const index = whole - this.#consumed;
      const left = index < 0 ? this.#previous : samples[index]!;
      const right = samples[index + 1]!;
      out[count++] = left + (right - left) * fraction;
      this.#produced += 1;
    }
    this.#consumed += length;
    this.#previous = samples[length - 1]!;
    return out.subarray(0, count);
  }
}
