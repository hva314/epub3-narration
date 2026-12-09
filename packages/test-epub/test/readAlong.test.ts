import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildEpub, clockValue, fullClock, readAlongBook, toneWav, type ReadAlongAudioFile } from '../src/index.ts';

/** Compression method of every entry, from the zip's central directory. */
function methods(zip: Uint8Array): Map<string, number> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(at + 10, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    out.set(strFromU8(zip.subarray(at + 46, at + 46 + nameLength)), method);
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

const text = (files: Record<string, Uint8Array>, name: string) => strFromU8(files[name]!);
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

describe('buildEpub additions', () => {
  it('places a chapter at its own href and links its media overlay', () => {
    const files = unzipSync(
      buildEpub({
        chapters: [{ id: 'c1', href: 'Text/one.xhtml', title: 'One', body: '<p>x</p>', mediaOverlay: 'c1_mo' }],
        resources: [{ id: 'c1_mo', href: 'MO/one.smil', mediaType: 'application/smil+xml', data: '<smil/>' }],
      }),
    );
    const opf = text(files, 'OEBPS/content.opf');
    expect(files['OEBPS/Text/one.xhtml']).toBeDefined();
    expect(opf).toContain('<item id="c1" href="Text/one.xhtml" media-type="application/xhtml+xml" media-overlay="c1_mo"/>');
    expect(text(files, 'OEBPS/nav.xhtml')).toContain('href="Text/one.xhtml"');
  });

  it('stores a resource uncompressed when asked, and leaves a missing one out of the zip only', () => {
    const data = new Uint8Array(4096).fill(7);
    const zip = buildEpub({
      chapters: [{ title: 'One', body: '<p>x</p>' }],
      resources: [
        { id: 'a', href: 'a.bin', mediaType: 'audio/mp4', data, store: true },
        { id: 'b', href: 'b.bin', mediaType: 'audio/mp4', data },
        { id: 'c', href: 'c.bin', mediaType: 'audio/mp4', data, missing: true },
      ],
    });
    const m = methods(zip);
    expect([m.get('OEBPS/a.bin'), m.get('OEBPS/b.bin'), m.has('OEBPS/c.bin')]).toEqual([0, 8, false]);
    expect(text(unzipSync(zip), 'OEBPS/content.opf')).toContain('<item id="c" href="c.bin" media-type="audio/mp4"/>');
  });

  it('adds raw metadata', () => {
    const opf = text(
      unzipSync(buildEpub({ chapters: [{ title: 'One', body: '' }], metaExtra: '<meta property="media:duration">0:00:01.000</meta>' })),
      'OEBPS/content.opf',
    );
    expect(opf).toMatch(/<metadata[^>]*>.*<meta property="media:duration">0:00:01\.000<\/meta><\/metadata>/s);
  });
});

describe('toneWav', () => {
  it('is a mono 16-bit PCM WAV of the asked length, the same bytes every time', () => {
    const wav = toneWav(1500, { sampleRate: 8000 });
    const view = new DataView(wav.buffer);
    expect(strFromU8(wav.subarray(0, 4))).toBe('RIFF');
    expect(strFromU8(wav.subarray(8, 16))).toBe('WAVEfmt ');
    expect([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)]).toEqual([1, 1, 8000, 16]);
    expect(view.getUint32(40, true)).toBe(12_000 * 2);
    expect(wav.length).toBe(44 + 24_000);
    expect(view.getUint32(4, true)).toBe(wav.length - 8);
    expect(toneWav(1500, { sampleRate: 8000 })).toEqual(wav);
    // not silence
    expect(new Set(Array.from({ length: 100 }, (_, i) => view.getInt16(44 + i * 2, true))).size).toBeGreaterThan(10);
  });
});

describe('clock values', () => {
  it('writes full clocks and every form in the mixed style', () => {
    expect(fullClock(3_723_456)).toBe('1:02:03.456');
    const forms = Array.from({ length: 7 }, (_, turn) => clockValue(61_234, 'mixed', turn));
    expect(forms).toEqual(['0:01:01.234', '01:01.234', '61.234s', '61.234', '61234ms', '1.0205666667min', '0.017009444444h']);
    expect(clockValue(61_234, 'seconds')).toBe('61.234s');
    expect(clockValue(61_234, 'clock')).toBe('0:01:01.234');
  });
});

describe('readAlongBook', () => {
  it('lays a book out as Storyteller does', () => {
    const book = readAlongBook({ chapters: 2, sentencesPerChapter: 4, sentenceMs: 1000 });
    const files = unzipSync(book.bytes);
    expect(Object.keys(files).sort()).toEqual(
      [
        'META-INF/container.xml',
        'OEBPS/Audio/00000-00001.wav',
        'OEBPS/Audio/00000-00002.wav',
        'OEBPS/MediaOverlays/ch1.smil',
        'OEBPS/MediaOverlays/ch2.smil',
        'OEBPS/Styles/storyteller-readaloud.css',
        'OEBPS/Text/ch1.xhtml',
        'OEBPS/Text/ch2.xhtml',
        'OEBPS/content.opf',
        'OEBPS/nav.xhtml',
        'mimetype',
      ].sort(),
    );
    const chapter = text(files, 'OEBPS/Text/ch1.xhtml');
    expect(count(chapter, /<span id="ch1-s\d+" epub:type="storyteller:sentence-span">/g)).toBe(5);
    expect(chapter).toContain('<h1><span id="ch1-s0" epub:type="storyteller:sentence-span">Chapter 1</span></h1>');
    expect(chapter).toContain('href="../Styles/storyteller-readaloud.css"');
    const smil = text(files, 'OEBPS/MediaOverlays/ch1.smil');
    expect(smil).toContain('<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">');
    expect(smil).toContain('<seq id="ch1_overlay_seq" epub:type="chapter" epub:textref="../Text/ch1.xhtml">');
    expect(smil).toContain(
      '<par id="ch1-s1"><text src="../Text/ch1.xhtml#ch1-s1"/><audio src="../Audio/00000-00001.wav" clipBegin="1.000s" clipEnd="2.000s"/></par>',
    );
    expect(count(smil, /<par /g)).toBe(5);
    const opf = text(files, 'OEBPS/content.opf');
    expect(opf).toContain('<item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml" media-overlay="ch1_overlay"/>');
    expect(opf).toContain('<item id="ch1_overlay" href="MediaOverlays/ch1.smil" media-type="application/smil+xml"/>');
    expect(opf).toContain('<item id="audio-1" href="Audio/00000-00001.wav" media-type="audio/wav"/>');
    expect(opf).toContain('<meta property="media:duration">0:00:10.000</meta>');
    expect(opf).toContain('<meta property="media:duration" refines="#ch1_overlay">0:00:05.000</meta>');
    expect(opf).toContain('<meta property="media:active-class">-epub-media-overlay-active</meta>');
    expect(text(files, 'OEBPS/Styles/storyteller-readaloud.css')).toContain('.-epub-media-overlay-active');
    expect(book.audio).toEqual([
      { id: 'audio-1', href: 'Audio/00000-00001.wav', mediaType: 'audio/wav', durationMs: 5000, index: 0 },
      { id: 'audio-2', href: 'Audio/00000-00002.wav', mediaType: 'audio/wav', durationMs: 5000, index: 1 },
    ]);
    expect(book.chapters[1]!.sentences.map((s) => [s.id, s.audio, s.beginMs, s.endMs])).toEqual([
      ['ch2-s0', 1, 0, 1000],
      ['ch2-s1', 1, 1000, 2000],
      ['ch2-s2', 1, 2000, 3000],
      ['ch2-s3', 1, 3000, 4000],
      ['ch2-s4', 1, 4000, 5000],
    ]);
    expect(files['OEBPS/Audio/00000-00001.wav']).toEqual(toneWav(5000));
  });

  it('can put one sentence in each paragraph, and the whole chapter inside one wrapper', () => {
    const book = readAlongBook({ chapters: 1, sentencesPerChapter: 4, sentencesPerParagraph: 1, wrapper: true });
    const chapter = text(unzipSync(book.bytes), 'OEBPS/Text/ch1.xhtml');
    const span = (n: number) => `<span id="ch1-s${n}" epub:type="storyteller:sentence-span">`;
    expect(chapter).toContain(`<body><div class="chapter"><h1>${span(0)}Chapter 1</span></h1><p>${span(1)}`);
    expect(count(chapter, /<p>/g)).toBe(4);
    expect(chapter).toContain(`</span></p><p>${span(4)}`);
    expect(chapter).toMatch(/<\/span><\/p><\/div><\/body>/);
    expect(book.chapters[0]!.sentences).toHaveLength(5);
    // the default: three sentences a paragraph, straight under <body>
    expect(text(unzipSync(readAlongBook({ chapters: 1, sentencesPerChapter: 4 }).bytes), 'OEBPS/Text/ch1.xhtml')).toContain(
      `<body><h1>${span(0)}Chapter 1</span></h1><p>${span(1)}`,
    );
  });

  it('gives the same bytes for the same options', () => {
    expect(readAlongBook({ wordMode: true }).bytes).toEqual(readAlongBook({ wordMode: true }).bytes);
  });

  it('stores audio by default and can deflate it', () => {
    expect(methods(readAlongBook().bytes).get('OEBPS/Audio/00000-00001.wav')).toBe(0);
    expect(methods(readAlongBook({ audioCompression: 'deflated' }).bytes).get('OEBPS/Audio/00000-00001.wav')).toBe(8);
    expect(methods(readAlongBook().bytes).get('mimetype')).toBe(0);
  });

  it('leaves the audio out of the text-only copy but keeps it in the manifest', () => {
    const files = unzipSync(readAlongBook({ textOnly: true }).bytes);
    expect(Object.keys(files).filter((n) => n.includes('Audio/'))).toEqual([]);
    expect(text(files, 'OEBPS/content.opf')).toContain('<item id="audio-1" href="Audio/00000-00001.wav"');
  });

  it('asks the audio provider for each file, with its declared type and extension', () => {
    const asked: ReadAlongAudioFile[] = [];
    const book = readAlongBook({
      chapters: 2,
      audioMediaType: 'audio/mp4',
      audioBytes: (file) => (asked.push(file), new Uint8Array([file.index])),
    });
    expect(asked.map((f) => [f.id, f.href, f.durationMs])).toEqual([
      ['audio-1', 'Audio/00000-00001.mp4', 7000],
      ['audio-2', 'Audio/00000-00002.mp4', 7000],
    ]);
    expect(unzipSync(book.bytes)['OEBPS/Audio/00000-00002.mp4']).toEqual(new Uint8Array([1]));
  });

  it('uses one audio file for the book when not split, its times running on', () => {
    const book = readAlongBook({ chapters: 2, sentencesPerChapter: 2, splitAudio: false });
    expect(book.audio.map((a) => [a.href, a.durationMs])).toEqual([['Audio/00000-00001.wav', 6000]]);
    expect(book.chapters[1]!.sentences.map((s) => [s.audio, s.beginMs])).toEqual([
      [0, 3000],
      [0, 4000],
      [0, 5000],
    ]);
    expect(text(unzipSync(book.bytes), 'OEBPS/MediaOverlays/ch2.smil')).toContain('clipBegin="3.000s"');
  });

  it('word mode: word spans inside sentence spans, a nested seq of word clips per sentence', () => {
    const book = readAlongBook({ chapters: 1, sentencesPerChapter: 1, wordMode: true });
    const files = unzipSync(book.bytes);
    const chapter = text(files, 'OEBPS/Text/ch1.xhtml');
    expect(chapter).toContain(
      '<span id="ch1-s0" epub:type="storyteller:sentence-span"><span id="ch1-s0-w0" epub:type="storyteller:word-span">Chapter</span> <span id="ch1-s0-w1" epub:type="storyteller:word-span">1</span></span>',
    );
    const smil = text(files, 'OEBPS/MediaOverlays/ch1.smil');
    expect(smil).toContain('<seq epub:type="text-range-small" epub:textref="../Text/ch1.xhtml#ch1-s0"><par id="ch1-s0-w0">');
    // "Chapter" and "1": the sentence's second split by word length, the last word ending with it
    expect(smil).toContain('clipBegin="0.000s" clipEnd="0.875s"');
    expect(smil).toContain('clipBegin="0.875s" clipEnd="1.000s"');
    expect(count(smil, /<par /g)).toBe(2 + 10);
  });

  it('audio-only clips before each heading, pointing at it', () => {
    const book = readAlongBook({ chapters: 1, sentencesPerChapter: 1, audioOnlyPars: true, sentenceMs: 1000 });
    const smil = text(unzipSync(book.bytes), 'OEBPS/MediaOverlays/ch1.smil');
    expect(smil).toContain(
      '<par id="ch1-ao" epub:type="storyteller:audio-only"><text src="../Text/ch1.xhtml#ch1-s0"/><audio src="../Audio/00000-00001.wav" clipBegin="0.000s" clipEnd="0.500s"/></par>',
    );
    expect(book.chapters[0]!.sentences.map((s) => [s.beginMs, s.endMs])).toEqual([
      [0, 1500],
      [1500, 2500],
    ]);
  });

  it('writes every clock form in the mixed style', () => {
    const smil = text(unzipSync(readAlongBook({ chapters: 1, clockStyle: 'mixed' }).bytes), 'OEBPS/MediaOverlays/ch1.smil');
    const values = [...smil.matchAll(/clip(?:Begin|End)="([^"]+)"/g)].map((m) => m[1]!);
    for (const form of [/^\d+:\d\d:\d\d\.\d{3}$/, /^\d\d:\d\d\.\d{3}$/, /^\d+\.\d{3}s$/, /^\d+\.\d{3}$/, /^\d+ms$/, /min$/, /h$/]) {
      expect(values.some((v) => form.test(v))).toBe(true);
    }
  });

  it('marks a fixed-layout book', () => {
    expect(text(unzipSync(readAlongBook({ fixedLayout: true }).bytes), 'OEBPS/content.opf')).toContain(
      '<meta property="rendition:layout">pre-paginated</meta>',
    );
  });
});
