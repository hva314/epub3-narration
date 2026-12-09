// Turns decoded audio of any rate and channel count into the 16 kHz mono the VAD and the
// recognizer take, the way the CLI's ffmpeg does (libswresample with its defaults), so that both
// hear the same signal: channels are averaged first, then a windowed-sinc low-pass filter
// resamples (cutoff 0.97 of the lower Nyquist frequency, Kaiser window with beta 9, 32 taps at
// the lower rate, one exact phase per output position), with the signal mirrored at both ends,
// and each sample is rounded to 16 bits as the CLI's PCM is. Without the low-pass, the band
// above 8 kHz folds into speech: measured on a 44.1 kHz copy of the sample, linear interpolation
// left 292 of 450 cue starts identical to the CLI's, against 376 on the 22.05 kHz original.
//
// Output sample j is centred on input position j * rate / 16000, computed from integers, so a
// ten-hour book does not drift.
import { SAMPLE_RATE } from '@epub3-narration/core/asr';

const CUTOFF = 0.97;
const KAISER_BETA = 9;
const FILTER_SIZE = 32;
/** libswresample keeps at most 2^10 phases. */
const MAX_PHASES = 1 << 10;

/** Averages planar channels into one. */
export function downmix(planes: readonly Float32Array[]): Float32Array {
  if (planes.length === 1) return planes[0]!;
  const length = planes[0]!.length;
  const mono = new Float32Array(length);
  const weight = 1 / planes.length;
  for (const plane of planes) for (let i = 0; i < length; i++) mono[i]! += plane[i]! * weight;
  return mono;
}

function gcd(a: number, b: number): number {
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

/** The modified Bessel function of the first kind, order 0, by its power series. */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const quarter = (x * x) / 4;
  for (let k = 1; term > sum * 1e-17; k++) {
    term *= quarter / (k * k);
    sum += term;
  }
  return sum;
}

/** As the CLI's s16 PCM: rounded to 1/32768 and clipped. */
function toPcm16(value: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(value * 32768))) / 32768;
}

interface Filter {
  /** Input samples per output sample, as the fraction step / phases. */
  step: number;
  phases: number;
  taps: number;
  /** The filter tap the output position falls on. */
  centre: number;
  /** phases × taps coefficients, phase-major. */
  bank: Float32Array;
}

function designFilter(rate: number): Filter {
  const divisor = gcd(rate, SAMPLE_RATE);
  const phases = SAMPLE_RATE / divisor;
  const step = rate / divisor;
  if (phases > MAX_PHASES) throw new Error(`audio at ${rate} Hz cannot be resampled to ${SAMPLE_RATE} Hz exactly; convert it with ffmpeg first`);
  const factor = Math.min((SAMPLE_RATE * CUTOFF) / rate, 1);
  let taps = Math.max(Math.ceil(FILTER_SIZE / factor), 1);
  if (taps > 1) taps += taps % 2;
  const centre = (taps - 1) >> 1;
  const bank = new Float32Array(phases * taps);
  let norm = 0;
  const raw = new Float64Array(phases * taps);
  for (let phase = 0; phase < phases; phase++) {
    for (let i = 0; i < taps; i++) {
      const x = Math.PI * (i - centre - phase / phases) * factor;
      const w = (2 * x) / (factor * taps * Math.PI);
      const y = (x === 0 ? 1 : Math.sin(x) / x) * besselI0(KAISER_BETA * Math.sqrt(Math.max(1 - w * w, 0)));
      raw[phase * taps + i] = y;
      if (phase === 0) norm += y;
    }
  }
  for (let i = 0; i < raw.length; i++) bank[i] = raw[i]! / norm;
  return { step, phases, taps, centre, bank };
}

export class Resampler {
  #rate = 0;
  #filter: Filter | null = null;
  /** Input samples kept for the filter; #buffer[0] is input sample #base. */
  #buffer = new Float32Array(4096);
  #base = 0;
  #length = 0;
  /** Input samples received. */
  #received = 0;
  /** Output samples produced. */
  #produced = 0;
  #ended = false;

  /** Resamples the next chunk of mono audio at `rate` Hz. The rate cannot change mid-stream. */
  push(samples: Float32Array, rate: number): Float32Array {
    if (this.#ended) throw new Error('the resampler has ended');
    if (this.#rate === 0) {
      this.#rate = rate;
      if (rate !== SAMPLE_RATE) this.#filter = designFilter(rate);
    } else if (rate !== this.#rate) {
      throw new Error(`the audio changes sample rate from ${this.#rate} Hz to ${rate} Hz partway through`);
    }
    if (!this.#filter) return samples.map(toPcm16);
    this.#append(samples);
    return this.#run(this.#received - 1);
  }

  /** The last samples, once all the audio has been pushed. */
  end(): Float32Array {
    this.#ended = true;
    if (!this.#filter || this.#received === 0) return new Float32Array(0);
    // ffmpeg mirrors the end too (resample_flush), by half of what it still holds: the input from
    // the next output's window on (not the mirrored start), at most a filter's worth.
    const { step, phases, taps, centre } = this.#filter;
    const held = this.#received - Math.max(Math.floor((this.#produced * step) / phases) - centre, 0);
    return this.#run(this.#received - 1 + ((Math.min(held, taps) + 1) >> 1));
  }

  #append(samples: Float32Array): void {
    if (this.#length + samples.length > this.#buffer.length) {
      const grown = new Float32Array(Math.max(this.#buffer.length * 2, this.#length + samples.length));
      grown.set(this.#buffer.subarray(0, this.#length));
      this.#buffer = grown;
    }
    this.#buffer.set(samples, this.#length);
    this.#length += samples.length;
    this.#received += samples.length;
  }

  /** Input sample n, mirrored before the start and after the end. */
  #at(n: number): number {
    if (n < 0) n = -n;
    else if (n >= this.#received) n = 2 * this.#received - 1 - n;
    return this.#buffer[n - this.#base]!;
  }

  /** Produces every output whose filter window ends at or before input sample `last`. */
  #run(last: number): Float32Array {
    const { step, phases, taps, centre, bank } = this.#filter!;
    const out: number[] = [];
    for (;;) {
      const position = this.#produced * step;
      const whole = Math.floor(position / phases);
      const first = whole - centre;
      if (first + taps - 1 > last) break;
      const coefficients = (position - whole * phases) * taps;
      let sum = 0;
      if (first >= 0 && first + taps <= this.#received) {
        const offset = first - this.#base;
        for (let i = 0; i < taps; i++) sum += this.#buffer[offset + i]! * bank[coefficients + i]!;
      } else {
        for (let i = 0; i < taps; i++) sum += this.#at(first + i) * bank[coefficients + i]!;
      }
      out.push(toPcm16(sum));
      this.#produced += 1;
    }
    this.#discard();
    return Float32Array.from(out);
  }

  /** Drops input the next output's window no longer reaches (the start mirror needs 0..centre). */
  #discard(): void {
    const { step, phases, centre } = this.#filter!;
    const next = Math.floor((this.#produced * step) / phases) - centre;
    const keepFrom = Math.min(Math.max(next, 0), this.#received);
    const drop = keepFrom - this.#base;
    if (drop <= 0) return;
    this.#buffer.copyWithin(0, drop, this.#length);
    this.#length -= drop;
    this.#base = keepFrom;
  }
}
