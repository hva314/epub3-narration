import { describe, expect, it } from 'vitest';
import { baseLanguage, NoSpeechModelError, planLanguages } from '../../src/book/languages.ts';

const auto = { choice: 'auto', model: 'auto', transcribe: true } as const;

describe('planLanguages', () => {
  it("follows the book's language when nothing is asked for", () => {
    expect(planLanguages('en-GB', auto)).toEqual({ speech: 'en', model: 'en', locale: 'en-GB', book: 'en', aligner: 'en' });
    expect(planLanguages('vi', auto)).toEqual({ speech: 'vi', model: 'vi', locale: 'vi', book: 'vi', aligner: 'vi' });
  });

  it('lets the language asked for, then the model asked for, decide the speech model', () => {
    expect(planLanguages('fr', { ...auto, choice: 'vi' })).toMatchObject({ speech: 'vi', model: 'vi', book: 'fr', aligner: 'vi', locale: 'fr' });
    expect(planLanguages('fr', { ...auto, model: 'en-zipformer-small' })).toMatchObject({ speech: 'en', book: 'fr', aligner: 'auto' });
    expect(planLanguages('en', { ...auto, model: 'vi' })).toMatchObject({ speech: 'vi', aligner: 'en' });
  });

  it('refuses to transcribe a book in a language without a model, but plans one that needs no transcription', () => {
    expect(() => planLanguages('fr-CA', auto)).toThrow(new NoSpeechModelError('fr-CA'));
    expect(() => planLanguages('', auto)).toThrow("the book's language (unknown) has no built-in speech model");
    expect(planLanguages('fr-CA', { ...auto, transcribe: false })).toEqual({ speech: null, model: 'en', locale: 'fr-CA', book: 'fr', aligner: 'auto' });
  });

  it('uses the locale asked for, and leaves an empty book language to the upgrade', () => {
    expect(planLanguages('en', { ...auto, locale: 'en-US' }).locale).toBe('en-US');
    expect(planLanguages('', { ...auto, choice: 'vi' })).toEqual({ speech: 'vi', model: 'vi', locale: '', book: 'vi', aligner: 'vi' });
    expect(planLanguages('', { ...auto, transcribe: false })).toEqual({ speech: null, model: 'en', locale: '', book: 'en', aligner: 'auto' });
  });

  it('reads the primary subtag of a tag', () => {
    expect([baseLanguage('EN_us'), baseLanguage('vi-VN'), baseLanguage('')]).toEqual(['en', 'vi', '']);
  });
});
