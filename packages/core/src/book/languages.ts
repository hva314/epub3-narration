// Which languages a book is read in: the speech model's, the sentence segmenter's, the one
// written into upgraded chapters, and the aligner's. The CLI and the browser both decide here,
// from the book's dc:language and what the person asked for, so the two cannot drift apart.

export type SpeechLanguage = 'en' | 'vi';
export type LanguageChoice = 'auto' | SpeechLanguage;

/** The primary subtag of a language tag, lower-cased: 'en' for 'en-GB'. */
export const baseLanguage = (language: string): string => language.split(/[-_]/)[0]!.toLowerCase();

/** Whether a base language has a built-in speech model. */
export const hasSpeechModel = (value: string): value is SpeechLanguage => value === 'en' || value === 'vi';

/** Audio has to be transcribed, and neither the request nor the book names a language with a model. */
export class NoSpeechModelError extends Error {
  override name = 'NoSpeechModelError';
  constructor(readonly bookLanguage: string) {
    super(`the book's language (${bookLanguage || 'unknown'}) has no built-in speech model`);
  }
}

export interface LanguagePlan {
  /** The speech model's language; null when nothing is transcribed. */
  speech: SpeechLanguage | null;
  /** The language a model would be fetched for: `speech`, else the book's when it has a model, else English. */
  model: SpeechLanguage;
  /** The sentence segmenter's locale: the one asked for, else the book's (an empty one is left to the upgrade, which uses English). */
  locale: string;
  /** The language written into upgraded chapters that have none. */
  book: string;
  /** The language the aligner normalizes text in ('auto' guesses it from the sentences). */
  aligner: LanguageChoice;
}

export interface LanguageRequest {
  /** The language asked for. */
  choice: LanguageChoice;
  /** The speech model asked for ('auto', or a name such as 'en-zipformer-small'). */
  model: string;
  /** Whether any audio will be transcribed. */
  transcribe: boolean;
  /** A segmentation locale asked for. */
  locale?: string | undefined;
}

/** The languages for a book whose dc:language is `bookLanguage` ('' when it has none). Throws NoSpeechModelError. */
export function planLanguages(bookLanguage: string, request: LanguageRequest): LanguagePlan {
  const base = baseLanguage(bookLanguage);
  const speech = request.transcribe ? speechLanguage(base, request) : null;
  if (speech === null && request.transcribe) throw new NoSpeechModelError(bookLanguage);
  return {
    speech,
    model: speech ?? (hasSpeechModel(base) ? base : 'en'),
    locale: request.locale ?? bookLanguage,
    book: base || speech || 'en',
    aligner: request.choice !== 'auto' ? request.choice : hasSpeechModel(base) ? base : 'auto',
  };
}

function speechLanguage(base: string, request: LanguageRequest): SpeechLanguage | null {
  if (request.choice !== 'auto') return request.choice;
  const { model } = request;
  if (model === 'en' || model.startsWith('en-')) return 'en';
  if (model === 'vi' || model.startsWith('vi-')) return 'vi';
  return hasSpeechModel(base) ? base : null;
}
