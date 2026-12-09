// A small streaming WAV reader for the PCM ffmpeg writes to its standard output. A pipe gives
// the RIFF and data sizes as 0xFFFFFFFF, and chunks arrive at arbitrary boundaries, so the
// parser keeps its place across feeds; it accepts 16-bit PCM, mono or not, at any rate.
export interface WavFormat {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

export interface WavSink {
  onFormat(format: WavFormat): void;
  /** Interleaved samples in [-1, 1]. */
  onSamples(samples: Float32Array): void;
}

export class WavError extends Error {
  override name = 'WavError';
}

const UNKNOWN = 0xffffffff;

export class WavParser {
  private pending: Uint8Array = new Uint8Array(0);
  private started = false;
  private format: WavFormat | null = null;
  private dataRemaining: number | null = null;
  private dataSize = 0;
  private dataDone = false;
  private oddByte: number | null = null;
  private ended = false;
  totalSamples = 0;

  constructor(private readonly sink: WavSink) {}

  feed(chunk: Uint8Array): void {
    if (this.ended) throw new WavError('the WAV stream has already ended');
    if (chunk.length === 0) return;
    const joined = new Uint8Array(this.pending.length + chunk.length);
    joined.set(this.pending, 0);
    joined.set(chunk, this.pending.length);
    this.pending = joined;
    this.parse();
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.parse();
    if (!this.started) throw new WavError('the audio is not a WAV stream');
    if (!this.format) throw new WavError('the WAV stream has no fmt chunk');
    if (!this.dataDone && this.dataRemaining !== null && this.dataRemaining !== UNKNOWN && this.dataRemaining > 0) {
      throw new WavError(`the WAV stream ends ${this.dataRemaining} bytes short`);
    }
    if (!this.dataDone && this.dataRemaining !== null) {
      this.consumeData(this.pending, 0);
    }
    if (this.oddByte !== null) throw new WavError('the WAV stream ends in the middle of a sample');
  }

  private parse(): void {
    let pos = 0;
    const buf = this.pending;
    if (!this.started) {
      if (buf.length < 12) return;
      if (String.fromCharCode(...buf.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...buf.subarray(8, 12)) !== 'WAVE') {
        throw new WavError('the audio is not a RIFF/WAVE stream');
      }
      this.started = true;
      pos = 12;
    }
    // Once the data chunk starts, every remaining byte is PCM until its size is used up.
    if (this.dataRemaining !== null && !this.dataDone) {
      this.consumeData(buf, pos);
      return;
    }
    while (pos + 8 <= buf.length) {
      const id = String.fromCharCode(...buf.subarray(pos, pos + 4));
      const size = readU32(buf, pos + 4);
      const body = pos + 8;
      if (id === 'data') {
        if (!this.format) throw new WavError('the WAV data comes before its fmt chunk');
        this.dataRemaining = size;
        this.dataSize = size;
        this.dataDone = size === 0;
        this.pending = buf.subarray(body);
        if (!this.dataDone) this.consumeData(this.pending, 0);
        return;
      }
      if (body + size > buf.length) break;
      if (id === 'fmt ') {
        if (size < 16) throw new WavError('the WAV fmt chunk is too short');
        this.readFormat(buf.subarray(body, body + size));
      }
      pos = body + size + (size & 1);
    }
    this.pending = buf.subarray(pos);
  }

  /** Consumes PCM from `buf` at `pos`, remembering the rest for the next feed. */
  private consumeData(buf: Uint8Array, pos: number): void {
    const available = buf.length - pos;
    const take = this.dataRemaining === UNKNOWN ? available : Math.min(available, this.dataRemaining!);
    if (take > 0) {
      this.pushPcm(buf.subarray(pos, pos + take));
      pos += take;
      if (this.dataRemaining !== UNKNOWN) this.dataRemaining! -= take;
    }
    if (this.dataRemaining === 0) {
      this.dataDone = true;
      // A data chunk with an odd size is followed by one padding byte.
      if (pos < buf.length && (this.dataSize & 1) === 1) pos += 1;
    }
    this.pending = buf.subarray(pos);
  }

  private readFormat(bytes: Uint8Array): void {
    const audioFormat = readU16(bytes, 0);
    const channels = readU16(bytes, 2);
    const sampleRate = readU32(bytes, 4);
    const bitsPerSample = readU16(bytes, 14);
    if (audioFormat !== 1) throw new WavError(`the WAV stream is not PCM (format ${audioFormat}); ffmpeg should write pcm_s16le`);
    if (bitsPerSample !== 16) throw new WavError(`the WAV stream is ${bitsPerSample}-bit, not 16-bit PCM`);
    if (channels < 1 || sampleRate < 1) throw new WavError('the WAV stream has no usable channels or sample rate');
    this.format = { sampleRate, channels, bitsPerSample };
    this.sink.onFormat(this.format);
  }

  private pushPcm(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    const samples: number[] = [];
    let start = 0;
    if (this.oddByte !== null) {
      samples.push((((bytes[0]! << 8) | this.oddByte) << 16) >> 16);
      this.oddByte = null;
      start = 1;
    }
    for (let i = start; i + 1 < bytes.length; i += 2) {
      const value = (bytes[i]! | (bytes[i + 1]! << 8)) << 16 >> 16;
      samples.push(value);
    }
    if ((bytes.length - start) & 1) this.oddByte = bytes[bytes.length - 1]!;
    if (samples.length === 0) return;
    this.totalSamples += samples.length;
    this.sink.onSamples(Float32Array.from(samples, (value) => value / 32768));
  }
}

function readU16(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8);
}

function readU32(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}
