import { describe, expect, it } from 'vitest';
import { parseCli } from '../src/args.ts';
import { UsageError } from '../src/errors.ts';

const NOW = () => new Date('2026-12-04T00:00:00Z');
const parse = (argv: string[]) => parseCli(argv, NOW);

describe('parseCli', () => {
  it('treats a bare book as make and keeps the audio order', () => {
    const o = parse(['book.epub', '--audio', 'a.m4a', '--audio', 'b.mp3']);
    expect(o.command).toBe('make');
    expect(o.book).toBe('book.epub');
    expect(o.audio).toEqual(['a.m4a', 'b.mp3']);
    expect(o.output).toBeNull();
    expect(o.modified).toBe('2026-12-04T00:00:00Z');
    expect(o.verify).toBeNull();
    expect(o.download).toBe(true);
  });

  it('reads the split commands and their required inputs', () => {
    expect(parse(['align', 'b.epub', '--audio', 'a.m4b', '-o', 'b.cues.json'])).toMatchObject({ command: 'align', output: 'b.cues.json' });
    expect(parse(['build', 'b.epub', '--cues', 'b.cues.json'])).toMatchObject({ command: 'build', cues: 'b.cues.json' });
    expect(parse(['transcribe', 'a.m4b', '--lang', 'vi'])).toMatchObject({ command: 'transcribe', book: 'a.m4b', lang: 'vi' });
  });

  it('parses the flags that change the build', () => {
    const o = parse([
      'make',
      'b.epub',
      '--audio',
      'a.m4b',
      '--transcript',
      'a.json',
      '--lang',
      'en',
      '--locale',
      'en-GB',
      '--model',
      'en',
      '--threads',
      '2',
      '--narrator',
      'Reader',
      '--modified',
      '2026-01-02T03:04:05Z',
      '--force',
      '--quiet',
      '--verbose',
      '--no-verify',
      '--no-download',
      '--allow-different-book',
    ]);
    expect(o).toMatchObject({
      lang: 'en',
      locale: 'en-GB',
      model: 'en',
      threads: 2,
      narrator: 'Reader',
      modified: '2026-01-02T03:04:05Z',
      force: true,
      quiet: true,
      verbose: true,
      verify: false,
      download: false,
      allowDifferentBook: true,
    });
    expect(parse(['make', 'b.epub', '--audio', 'a', '--verify']).verify).toBe(true);
  });

  it('refuses malformed combinations', () => {
    expect(() => parse(['make', 'b.epub'])).toThrow(/at least one --audio/);
    expect(() => parse(['align', 'b.epub', '--audio', 'a', '--cues', 'c.json'])).toThrow(/only for build/);
    expect(() => parse(['build', 'b.epub'])).toThrow(/needs --cues/);
    expect(() => parse(['make', 'b.epub', '--audio', 'a', '--transcript', 't', '--transcript', 'u'])).toThrow(/more --transcript/);
    expect(() => parse(['transcribe', 'a.m4b', '--transcript', 't.json'])).toThrow(/does not read one/);
    expect(() => parse(['make', 'b.epub', '--audio', 'a', '--lang', 'fr'])).toThrow(/--lang/);
    expect(() => parse(['make', 'b.epub', '--audio', 'a', '--threads', '0'])).toThrow(/--threads/);
    expect(() => parse(['make', 'b.epub', '--audio', 'a', '--modified', 'yesterday'])).toThrow(/not a date/);
    expect(() => parse(['make', 'b.epub', '--audio', 'a', '--unknown'])).toThrow(UsageError);
    expect(() => parse(['make', 'b.epub', '--audio', 'a', '--trust-cue-paths'])).toThrow(/--trust-cue-paths is only for build/);
  });

  it('trusts a cue file\'s audio paths only when asked', () => {
    expect(parse(['build', 'b.epub', '--cues', 'c.json']).trustCuePaths).toBe(false);
    expect(parse(['build', 'b.epub', '--cues', 'c.json', '--trust-cue-paths']).trustCuePaths).toBe(true);
  });

  it('prints help and version without requiring a command', () => {
    expect(parse(['--help']).help).toBe(true);
    expect(parse(['--version']).version).toBe(true);
    expect(parse(['make', '--help']).help).toBe(true);
  });
});
