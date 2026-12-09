// What the page shows about the chosen book before anything is made: its title, author and
// language from the package document, and whether this site can listen to its audiobook. The
// language decision is core's (planLanguages, as makeBook calls it); this only words it.
import { baseLanguage, NoSpeechModelError, planLanguages, readEpub } from '@epub3-narration/core/book';

const DC_NS = 'http://purl.org/dc/elements/1.1/';
const README = 'https://github.com/hva314/epub3-narration#readme';

export interface BookInfo {
  title: string;
  authors: string[];
  /** The language tag as the book writes it ('' when it has none). */
  language: string;
  /** The language in English words, when the tag names one. */
  languageName: string | null;
  /** Why this site cannot listen to the audiobook for this book, or null when it can. */
  problem: { text: string; link: { href: string; label: string } } | null;
}

function languageName(tag: string): string | null {
  if (!tag) return null;
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) ?? null;
  } catch {
    return null;
  }
}

function problemOf(language: string, name: string | null): BookInfo['problem'] {
  const readme = { href: README, label: 'its README' };
  let speech: string | null;
  try {
    speech = planLanguages(language, { choice: 'auto', model: 'auto', transcribe: true }).speech;
  } catch (error) {
    if (!(error instanceof NoSpeechModelError)) throw error;
    if (!language) {
      return {
        text: 'This book does not say what language it is in, and this site only listens to audiobooks of books marked as English. The command-line tool can be told the language.',
        link: readme,
      };
    }
    return {
      text: `This book is in ${name ?? language}. This site can only listen to English audiobooks. The command-line tool also listens to Vietnamese, and works with other languages when you bring transcripts.`,
      link: readme,
    };
  }
  if (speech === 'en') return null;
  return {
    text: `This book is in ${name ?? language}. This site can only listen to English audiobooks; the command-line tool listens to ${baseLanguage(language) === 'vi' ? 'Vietnamese' : 'this language'} too.`,
    link: readme,
  };
}

/** Reads the book's package document. Throws when the file is not an EPUB core can read. */
export async function describeBook(file: File): Promise<BookInfo> {
  const loaded = await readEpub(new Uint8Array(await file.arrayBuffer()), file.name);
  const { doc, title, language } = loaded.pkg;
  const authors = Array.from(doc.getElementsByTagNameNS(DC_NS, 'creator'), (creator) => (creator.textContent ?? '').trim()).filter(Boolean);
  const name = languageName(language);
  return { title: title || file.name, authors, language, languageName: name, problem: problemOf(language, name) };
}
