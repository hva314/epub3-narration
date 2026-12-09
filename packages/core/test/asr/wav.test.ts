import { describe, expect, it } from 'vitest';
import { WavError, WavParser, type WavFormat } from '../../src/asr/wav.ts';

function bytesParts(parts: Array<[string, Uint8Array]>): Uint8Array {
  const length = parts.reduce((sum, [, data]) => sum + data.length, 0);
  const out = new Uint8Array(length);
  let at = 0;
  for (const [, data] of parts) {
    out.set(data, at);
    at += data.length;
  }
  return out;
}

const u16 = (value: number) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff);
const u32 = (value: number) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
const ascii = (text: string) => new TextEncoder().encode(text);

function wav(samples: readonly number[], options: { rate?: number; channels?: number; bits?: number; unknown?: boolean; list?: boolean } = {}): Uint8Array {
  const rate = options.rate ?? 16_000;
  const channels = options.channels ?? 1;
  const bits = options.bits ?? 16;
  const data = new Uint8Array(samples.length * 2);
  samples.forEach((value, i) => {
    data[i * 2] = value & 0xff;
    data[i * 2 + 1] = (value >> 8) & 0xff;
  });
  const fmt = bytesParts([
    ['fmt ', ascii('fmt ')],
    ['size', u32(16)],
    ['format', u16(1)],
    ['channels', u16(channels)],
    ['rate', u32(rate)],
    ['byteRate', u32(rate * channels * 2)],
    ['block', u16(channels * 2)],
    ['bits', u16(bits)],
  ]);
  const list = options.list ? bytesParts([['id', ascii('LIST')], ['size', u32(4)], ['info', ascii('INFO')]]) : new Uint8Array(0);
  const dataChunk = bytesParts([['id', ascii('data')], ['size', u32(options.unknown ? 0xffffffff : data.length)], ['data', data]]);
  const body = bytesParts([
    ['wave', ascii('WAVE')],
    ['fmt', fmt],
    ['list', list],
    ['data', dataChunk],
  ]);
  const size = options.unknown ? 0xffffffff : body.length;
  return bytesParts([
    ['riff', ascii('RIFF')],
    ['size', u32(size)],
    ['body', body],
  ]);
}

class Capture {
  format: WavFormat | null = null;
  values: number[] = [];
}

const capture = () => {
  const c = new Capture();
  const parser = new WavParser({
    onFormat: (format) => (c.format = format),
    onSamples: (samples) => c.values.push(...samples),
  });
  return { c, parser };
};

describe('WavParser', () => {
  it('reads 16-bit PCM across arbitrary chunk boundaries', () => {
    const values = [-32768, -1, 0, 1, 32767, -1234, 1234];
    const data = wav(values);
    const { c, parser } = capture();
    for (let at = 0; at < data.length; at += 3) parser.feed(data.subarray(at, Math.min(data.length, at + 3)));
    parser.end();
    expect(c.format).toEqual({ sampleRate: 16_000, channels: 1, bitsPerSample: 16 });
    expect(c.values.map((v) => Math.round(v * 32768))).toEqual(values);
    expect(parser.totalSamples).toBe(values.length);
  });

  it('accepts the unknown data size a pipe writes, and a LIST chunk before the data', () => {
    const values = [100, -100, 200, -200];
    const data = wav(values, { unknown: true, list: true });
    const { c, parser } = capture();
    parser.feed(data.subarray(0, 20));
    parser.feed(data.subarray(20, data.length - 2));
    parser.feed(data.subarray(data.length - 2));
    parser.end();
    expect(c.values.map((v) => Math.round(v * 32768))).toEqual(values);
  });

  it('refuses non-PCM and non-16-bit audio', () => {
    const float = wav([0], { bits: 32 });
    expect(() => {
      const { parser } = capture();
      parser.feed(float);
      parser.end();
    }).toThrow(/16-bit/);
  });

  it('refuses a stream that ends before its data chunk does', () => {
    const data = wav([1, 2, 3, 4]);
    expect(() => {
      const { parser } = capture();
      parser.feed(data.subarray(0, data.length - 3));
      parser.end();
    }).toThrow(/short/);
  });

  it('refuses something that is not a WAV', () => {
    expect(() => {
      const { parser } = capture();
      parser.feed(ascii('not a wave at all'));
      parser.end();
    }).toThrow(WavError);
  });
});
