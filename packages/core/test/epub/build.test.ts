import { buildEpub, sentenceParagraphs } from '@epub3-narration/test-epub';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ReadAlongBuildError,
  buildReadAlong,
  opfPathOf,
  sentencesOf,
  type ReadAlongBuildSection,
  type ReadAlongBuildSource,
} from '../../src/epub/index.ts';

const XHTML = 'application/xhtml+xml' satisfies DOMParserSupportedType;
const parse = (text: string, type: DOMParserSupportedType = 'application/xml') => new DOMParser().parseFromString(text, type);

function sourceOf(bytes: Uint8Array, locale = 'en'): ReadAlongBuildSource {
  const files = unzipSync(bytes);
  const text = (name: string): string | null => (files[name] ? strFromU8(files[name]!) : null);
  const opfPath = opfPathOf(text('META-INF/container.xml')!)!;
  const opf = parse(text(opfPath)!);
  const items = new Map(
    Array.from(opf.getElementsByTagNameNS('*', 'item'), (el) => [
      el.getAttribute('id')!,
      { href: el.getAttribute('href')!, mediaType: el.getAttribute('media-type')! },
    ]),
  );
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const entryOf = (href: string) => decodeURI(`${dir}${href}`);
  const sections: ReadAlongBuildSection[] = [];
  for (const ref of Array.from(opf.getElementsByTagNameNS('*', 'itemref'))) {
    const item = items.get(ref.getAttribute('idref')!);
    if (!item) continue;
    const entry = entryOf(item.href);
    sections.push({
      entry,
      manifestId: ref.getAttribute('idref'),
      mediaType: item.mediaType,
      utf8: true,
      open: () => (text(entry) === null ? null : parse(text(entry)!, XHTML)),
    });
  }
  return { sections, entries: Object.keys(files), opfPath, opf, title: 'Test Book', locale };
}

function book(chapters: number, sentences = 4) {
  return buildEpub({
    chapters: Array.from({ length: chapters }, (_, i) => ({
      id: `ch${i + 1}`,
      title: `Chapter ${i + 1}`,
      body: `<h1>Chapter ${i + 1}</h1>${sentenceParagraphs(i + 1, 2, sentences)}`,
    })),
  });
}

describe('buildReadAlong', () => {
  it('leaves a section it cannot write as XML as the book has it, and builds the rest', () => {
    const source = sourceOf(book(2, 3));
    const [first, second] = source.sections as [ReadAlongBuildSection, ReadAlongBuildSection];
    // An element whose own declaration contradicts its namespace: no XML says that.
    const broken: ReadAlongBuildSection = {
      ...first,
      open: () => {
        const doc = first.open()!;
        doc.getElementsByTagName('h1')[0]!.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns', 'urn:other');
        return doc;
      },
    };
    const result = buildReadAlong(
      { ...source, sections: [broken, second] },
      {
        cues: [
          { section: 0, sentence: 0, track: 0, startMs: 0, endMs: 1500 },
          { section: 1, sentence: 0, track: 0, startMs: 1500, endMs: 3000 },
        ],
        audio: [{ mediaType: 'audio/mpeg' }],
        modified: '2026-12-04T00:00:00Z',
      },
    );
    expect(result.stats).toMatchObject({ overlays: 1, sectionFallback: 1 });
    expect(result.files.filter((f) => f.kind === 'replace').map((f) => f.entry)).toEqual(['OEBPS/ch2.xhtml', 'OEBPS/content.opf']);
  });

  it('wraps cued sentences and declares the overlays, audio and durations', () => {
    const source = sourceOf(book(2, 3));
    const first = sentencesOf(source.sections[0]!.open()!, 'en').sentences;
    const second = sentencesOf(source.sections[1]!.open()!, 'en').sentences;
    const result = buildReadAlong(source, {
      cues: [
        { section: 0, sentence: 0, track: 0, startMs: 0, endMs: 1500 },
        { section: 0, sentence: 1, track: 0, startMs: 1500, endMs: 3000 },
        { section: 1, sentence: 0, track: 0, startMs: 3000, endMs: 4500 },
      ],
      audio: [{ mediaType: 'audio/mp4' }],
      modified: '2026-12-04T00:00:00Z',
      narrator: 'A Narrator',
    });

    expect(result.audio).toEqual(['OEBPS/readalong/audio/0001.m4a']);
    expect(result.stats).toMatchObject({ cues: 3, included: 3, notFound: 0, unwrappable: 0, overlays: 2, sections: 2, durationMs: 4500 });
    expect(result.files.map((f) => [f.kind, f.entry])).toEqual([
      ['replace', 'OEBPS/ch1.xhtml'],
      ['add', 'OEBPS/readalong/0001.smil'],
      ['replace', 'OEBPS/ch2.xhtml'],
      ['add', 'OEBPS/readalong/0002.smil'],
      ['add', 'OEBPS/readalong/readalong.css'],
      ['replace', 'OEBPS/content.opf'],
    ]);

    const ch1 = result.files.find((f) => f.entry === 'OEBPS/ch1.xhtml')!.text;
    expect(ch1).toContain('<span id="fr-s1">Chapter 1</span>');
    expect(ch1).toContain('<span id="fr-s2">S1x1x1 ');
    expect(ch1).toContain('readalong/readalong.css');
    expect(ch1).toContain('<!DOCTYPE html>');
    expect(sentencesOf(parse(ch1, XHTML), 'en').sentences.map((s) => s.text)).toEqual(first.map((s) => s.text));

    const smil = result.files.find((f) => f.entry === 'OEBPS/readalong/0001.smil')!.text;
    expect(smil).toContain('<text src="../ch1.xhtml#fr-s1"/>');
    expect(smil).toContain('<audio src="audio/0001.m4a" clipBegin="0.000s" clipEnd="1.500s"/>');

    const opfText = result.files.find((f) => f.entry === 'OEBPS/content.opf')!.text;
    const opf = parse(opfText);
    expect(opf.getElementsByTagNameNS('*', 'package')[0]!.getAttribute('version')).toBe('3.0');
    const overlays = Array.from(opf.getElementsByTagNameNS('*', 'item')).filter((el) => el.hasAttribute('media-overlay'));
    expect(overlays.map((el) => [el.getAttribute('id'), el.getAttribute('media-overlay')])).toEqual([
      ['ch1', 'fr-ra-mo-0001'],
      ['ch2', 'fr-ra-mo-0002'],
    ]);
    const metas = Array.from(opf.getElementsByTagNameNS('*', 'meta'), (el) => [el.getAttribute('property'), el.getAttribute('refines'), el.textContent]);
    expect(metas).toContainEqual(['media:duration', null, '0:00:04.500']);
    expect(metas).toContainEqual(['media:active-class', null, '-epub-media-overlay-active']);
    expect(metas).toContainEqual(['media:narrator', null, 'A Narrator']);
    expect(opfText).toContain('media-type="application/smil+xml"');
    expect(opfText).toContain('media-type="audio/mp4"');
    expect(second.length).toBeGreaterThan(0);
  });

  it('follows the audio type to its entry extension', () => {
    const source = sourceOf(book(1, 1));
    const result = buildReadAlong(source, {
      cues: [{ section: 0, sentence: 0, track: 0, startMs: 0, endMs: 100 }],
      audio: [
        { mediaType: 'audio/mpeg' },
        { mediaType: 'audio/ogg; codecs=opus' },
        { mediaType: 'audio/ogg' },
        { mediaType: 'audio/opus' },
        { mediaType: 'audio/aac' },
      ],
      modified: '2026-12-04T00:00:00Z',
    });
    expect(result.audio).toEqual([
      'OEBPS/readalong/audio/0001.mp3',
      'OEBPS/readalong/audio/0002.opus',
      'OEBPS/readalong/audio/0003.ogg',
      'OEBPS/readalong/audio/0004.opus',
      'OEBPS/readalong/audio/0005.aac',
    ]);
  });

  it('refuses an EPUB 2 package, a fixed layout and a book that already has overlays', () => {
    const build = (source: ReadAlongBuildSource) =>
      buildReadAlong(source, { cues: [{ section: 0, sentence: 0, track: 0, startMs: 0, endMs: 1 }], audio: [{ mediaType: 'audio/mp4' }], modified: '2026-12-04T00:00:00Z' });
    expect(() => build(sourceOf(buildEpub({ version: 2, chapters: [{ title: 'One', body: '<p>One sentence.</p>' }] })))).toThrow(/EPUB 2/);
    expect(() => build(sourceOf(buildEpub({ fixedLayout: true, chapters: [{ title: 'One', body: '<p>One sentence.</p>' }] })))).toThrow(/fixed/i);
    expect(() =>
      build(
        sourceOf(
          buildEpub({
            chapters: [{ title: 'One', body: '<p>One sentence.</p>', mediaOverlay: 'ov' }],
            resources: [{ id: 'ov', href: 'ov.smil', mediaType: 'application/smil+xml', data: '<smil/>' }],
          }),
        ),
      ),
    ).toThrow(/narration/);
  });

  it('refuses when no cue can be placed and when fewer than half are found', () => {
    const source = sourceOf(book(1, 2));
    expect(() =>
      buildReadAlong(source, { cues: [{ section: 0, sentence: 99, track: 0, startMs: 0, endMs: 100 }], audio: [{ mediaType: 'audio/mpeg' }], modified: '2026-12-04T00:00:00Z' }),
    ).toThrow(ReadAlongBuildError);
    expect(() => buildReadAlong(source, { cues: [], audio: [{ mediaType: 'audio/mpeg' }], modified: '2026-12-04T00:00:00Z' })).toThrow(/no narrated sentences/);
  });

  it('reports bad cues before touching the book', () => {
    const source = sourceOf(book(1, 1));
    const build = (cues: Parameters<typeof buildReadAlong>[1]['cues']) =>
      buildReadAlong(source, { cues, audio: [{ mediaType: 'audio/mpeg' }], modified: '2026-12-04T00:00:00Z' });
    expect(() => build([{ section: 0, sentence: 0, track: 1, startMs: 0, endMs: 1 }])).toThrow(/track/);
    expect(() => build([{ section: 0, sentence: 0, track: 0, startMs: 10, endMs: 10 }])).toThrow(/end after/);
    expect(() => build([{ section: 0, sentence: 0, track: 0, startMs: 0, endMs: 1 }, { section: 0, sentence: 0, track: 0, startMs: 1, endMs: 2 }])).toThrow(/repeats/);
  });
});
