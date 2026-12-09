import { describe, expect, it } from 'vitest';
import { parseTranscript, TranscriptError } from '../../src/book/transcripts.ts';

describe('parseTranscript', () => {
  it('reads its own transcript JSON, including VAD atoms', () => {
    const parsed = parseTranscript(
      JSON.stringify({
        version: 1,
        track: 2,
        audioSec: 12.5,
        segments: [
          { startMs: 0, endMs: 1000, text: 'One two.', words: [{ w: 'one', startMs: 0, endMs: 400 }, { w: 'two', startMs: 500, endMs: 900 }] },
          { startMs: 1200, endMs: 2000, text: 'Three.', words: [{ w: 'three', startMs: 1250, endMs: 1900 }] },
        ],
        vad: { atomsMs: [[0, 1000], [1200, 2000]] },
      }),
    );
    expect(parsed.format).toBe('epub3-narration transcript JSON');
    expect(parsed.transcript).toMatchObject({ track: '2', audioSec: 12.5, wordTimes: true });
    expect(parsed.transcript.segments[0]!.words).toHaveLength(2);
    expect(parsed.transcript.vad?.atomsMs).toEqual([[0, 1000], [1200, 2000]]);
  });

  it('reads Whisper JSON in seconds', () => {
    const parsed = parseTranscript(
      JSON.stringify({
        segments: [
          { start: 0.25, end: 2.5, text: ' Hello there.', words: [{ word: ' Hello', start: 0.25, end: 1 }, { word: ' there', start: 1.1, end: 2.4 }] },
        ],
      }),
    );
    expect(parsed.format).toBe('Whisper JSON');
    expect(parsed.transcript.segments[0]).toMatchObject({ startMs: 250, endMs: 2500, text: 'Hello there.' });
    expect(parsed.transcript.segments[0]!.words?.map((w) => [w.w, w.startMs, w.endMs])).toEqual([
      [' Hello', 250, 1000],
      [' there', 1100, 2400],
    ]);
  });

  it('reads whisper.cpp JSON', () => {
    const parsed = parseTranscript(
      JSON.stringify({
        transcription: [
          { offsets: { from: 0, to: 1200 }, text: ' First line.' },
          { offsets: { from: 1500, to: 3000 }, text: ' Second line.' },
        ],
      }),
    );
    expect(parsed.format).toBe('whisper.cpp JSON');
    expect(parsed.transcript.segments.map((s) => [s.startMs, s.endMs, s.text])).toEqual([
      [0, 1200, 'First line.'],
      [1500, 3000, 'Second line.'],
    ]);
  });

  it('reads SRT and WebVTT', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,500\nHello <i>there</i>.\n\n2\n00:00:03,000 --> 00:00:04,000\nSecond.\n';
    expect(parseTranscript(srt).transcript.segments).toEqual([
      { startMs: 1000, endMs: 2500, text: 'Hello there.' },
      { startMs: 3000, endMs: 4000, text: 'Second.' },
    ]);
    const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.500\nHello.\n\n00:03.000 --> 00:04.000\nSecond.\n';
    const parsed = parseTranscript(vtt);
    expect(parsed.format).toBe('WebVTT');
    expect(parsed.transcript.segments.map((s) => [s.startMs, s.endMs, s.text])).toEqual([
      [1000, 2500, 'Hello.'],
      [3000, 4000, 'Second.'],
    ]);
  });

  it('refuses empty, malformed and impossible input', () => {
    expect(() => parseTranscript('')).toThrow(TranscriptError);
    expect(() => parseTranscript('{')).toThrow(/invalid JSON/);
    expect(() => parseTranscript('plain text')).toThrow(/not JSON/);
    expect(() => parseTranscript('{"segments":[]}')).toThrow(/no timed speech/);
    expect(() => parseTranscript('{"segments":[{"start":0,"end":0,"text":"x"}]}')).toThrow(/no timed speech/);
    expect(() => parseTranscript('{"segments":[{"start":-1,"end":1,"text":"x"}]}')).toThrow(/outside/);
    expect(() => parseTranscript('1\n00:00:02,000 --> 00:00:01,000\nBackwards.\n')).toThrow(/no timed captions/);
  });
});
