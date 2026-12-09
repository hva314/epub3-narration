import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readableText, sentencesOf, speakable } from '../../src/epub/sentences.ts';
import { idPrefix, wrapPieces, type WrapOutcome } from '../../src/epub/wrap.ts';
import { selfCheck, serializeXhtml } from '../../src/epub/xhtml.ts';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

function xhtml(body: string): Document {
  const doc = new DOMParser().parseFromString(
    `<?xml version="1.0"?><html xmlns="${XHTML_NS}" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`,
    'application/xhtml+xml',
  );
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  return doc;
}

/** The body's markup, serialized with the document so prefixes keep their declarations. */
const bodyOf = (doc: Document) => /<body>([\s\S]*)<\/body>/.exec(new XMLSerializer().serializeToString(doc))![1];

/** Wraps the pieces numbered in `which` (all when omitted) as fr-s1, fr-s2, ... */
function wrap(doc: Document, which?: number[]): { outcomes: WrapOutcome[]; texts: string[] } {
  const pieces = sentencesOf(doc, 'en').sentences;
  const chosen = which ? which.map((k) => pieces[k]!) : pieces;
  const outcomes = wrapPieces(
    doc,
    chosen.map((p, k) => ({ range: p.range, id: `fr-s${k + 1}` })),
  );
  return { outcomes, texts: chosen.map((p) => p.text) };
}

/** Each span's text as read aloud. */
const spanTexts = (doc: Document) => Array.from(doc.querySelectorAll('span[id^="fr-s"]'), (s) => speakable(readableText(s)));

describe('wrapping sentence pieces in spans', () => {
  it('wraps sentences of one text node in spans of their own', () => {
    const doc = xhtml('<p>One sentence here. Another one.</p>');
    expect(wrap(doc).outcomes).toEqual(['wrapped', 'wrapped']);
    expect(bodyOf(doc)).toBe('<p><span id="fr-s1">One sentence here.</span> <span id="fr-s2">Another one.</span></p>');
  });

  it('splits an inline element a sentence starts or ends inside', () => {
    const doc = xhtml('<p>Before <em>it starts. Then</em> it ends.</p>');
    const { outcomes, texts } = wrap(doc);
    expect(outcomes).toEqual(['wrapped', 'wrapped']);
    expect(bodyOf(doc)).toBe(
      '<p><span id="fr-s1">Before <em>it starts.</em></span><em> </em><span id="fr-s2"><em>Then</em> it ends.</span></p>',
    );
    expect(spanTexts(doc)).toEqual(texts);
  });

  it('splits nested inline elements on both sides', () => {
    const doc = xhtml('<p>Start <em>a <strong>b. C</strong> d</em> end.</p>');
    expect(wrap(doc).outcomes).toEqual(['wrapped', 'wrapped']);
    expect(bodyOf(doc)).toBe(
      '<p><span id="fr-s1">Start <em>a <strong>b.</strong></em></span><em><strong> </strong></em>' +
        '<span id="fr-s2"><em><strong>C</strong> d</em> end.</span></p>',
    );
  });

  it('keeps an element’s id on its first part only', () => {
    const doc = xhtml('<p>One <em id="x" class="c">two. Three</em> four.</p>');
    wrap(doc);
    expect(bodyOf(doc)).toBe(
      '<p><span id="fr-s1">One <em id="x" class="c">two.</em></span><em class="c"> </em><span id="fr-s2"><em class="c">Three</em> four.</span></p>',
    );
    // and when the first part is outside the span
    const later = xhtml('<p>Zero. <b id="y">One two. Three</b> four.</p>');
    wrap(later, [2]);
    expect(bodyOf(later)).toBe('<p>Zero. <b id="y">One two. </b><span id="fr-s1"><b>Three</b> four.</span></p>');
  });

  it('encloses a note reference inside a sentence', () => {
    const doc = xhtml(
      '<p>A note<a epub:type="noteref" href="#n1">1</a> sits here. Next.</p><aside epub:type="footnote" id="n1"><p>Note text.</p></aside>',
    );
    const { outcomes, texts } = wrap(doc);
    expect(texts).toEqual(['A note sits here.', 'Next.']);
    expect(outcomes).toEqual(['wrapped', 'wrapped']);
    expect(bodyOf(doc)).toBe(
      '<p><span id="fr-s1">A note<a epub:type="noteref" href="#n1">1</a> sits here.</span> <span id="fr-s2">Next.</span></p>' +
        '<aside epub:type="footnote" id="n1"><p>Note text.</p></aside>',
    );
    expect(spanTexts(doc)).toEqual(texts);
  });

  it('wraps only the sentences asked for', () => {
    const doc = xhtml('<p>One. Two. Three.</p>');
    wrap(doc, [1]);
    expect(bodyOf(doc)).toBe('<p>One. <span id="fr-s1">Two.</span> Three.</p>');
  });

  it('wraps pieces with nothing between them (a long word cut in two)', () => {
    const word = 'a'.repeat(450);
    const doc = xhtml(`<p><em>${word}</em>.</p>`);
    const { outcomes, texts } = wrap(doc);
    expect(texts.map((t) => t.length)).toEqual([400, 51]);
    expect(outcomes).toEqual(['wrapped', 'wrapped']);
    expect(bodyOf(doc)).toBe(`<p><em><span id="fr-s1">${'a'.repeat(400)}</span></em><span id="fr-s2"><em>${'a'.repeat(50)}</em>.</span></p>`);
    expect(spanTexts(doc)).toEqual(texts);
  });

  it('wraps text in CDATA sections', () => {
    const doc = xhtml('<p>Text <![CDATA[inside. More]]> after.</p>');
    const { outcomes, texts } = wrap(doc);
    expect(outcomes).toEqual(['wrapped', 'wrapped']);
    expect(spanTexts(doc)).toEqual(texts);
    expect(texts).toEqual(['Text inside.', 'More after.']);
  });

  it('wraps a sentence directly in body and inside an inline element', () => {
    const doc = xhtml('Loose text here.<p><em>All emphasis.</em></p>');
    expect(wrap(doc).outcomes).toEqual(['wrapped', 'wrapped']);
    expect(bodyOf(doc)).toBe('<span id="fr-s1">Loose text here.</span><p><em><span id="fr-s2">All emphasis.</span></em></p>');
  });

  describe('leaves alone, unchanged', () => {
    const LEFT = { refused: true, unchanged: true };
    const refused = (body: string, which?: number[]) => {
      const doc = xhtml(body);
      const before = bodyOf(doc);
      const { outcomes } = wrap(doc, which);
      return { refused: outcomes.length > 0 && outcomes.every((o) => o === 'unwrappable'), unchanged: bodyOf(doc) === before };
    };

    it('a sentence that would split or sit inside a q', () => {
      expect(refused('<p>He said <q>go now. Then</q> stop.</p>')).toEqual(LEFT);
      expect(refused('<p><q>Inside the quote.</q></p>')).toEqual(LEFT);
    });

    it('a sentence that would split or enclose ruby', () => {
      expect(refused('<p>A <ruby>漢<rt>kan</rt>字<rt>ji</rt></ruby> word.</p>')).toEqual(LEFT);
      expect(refused('<p><ruby>漢字です。</ruby></p>')).toEqual(LEFT);
    });

    it('a sentence across or inside pre', () => {
      expect(refused('<div>Before the code <pre>x = 1</pre> after it.</div>', [0])).toEqual(LEFT);
      expect(refused('<pre>Inside pre text.</pre>')).toEqual(LEFT);
      expect(refused('<p>Starts <code>here <pre>then</pre></code> ends.</p>')).toEqual(LEFT);
    });

    it('a sentence that would enclose svg', () => {
      expect(refused('<p>An icon <svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg> here.</p>')).toEqual(LEFT);
    });

    it('a sentence that would split or enclose an element that is not plain inline markup', () => {
      expect(refused('<div>Text <center>centred. More</center> after.</div>')).toEqual(LEFT);
      expect(refused('<p>A <label>form. Label</label> end.</p>')).toEqual(LEFT);
      expect(refused('<p>A <custom>made up</custom> element.</p>')).toEqual(LEFT);
    });
  });

  it('wraps what it can and leaves the rest in the same section', () => {
    const doc = xhtml('<div>Plain sentence. Before the code <pre>x = 1</pre> after it. Another plain one.</div>');
    const { outcomes } = wrap(doc);
    expect(outcomes).toEqual(['wrapped', 'unwrappable', 'wrapped']);
    expect(bodyOf(doc)).toBe(
      '<div><span id="fr-s1">Plain sentence.</span> Before the code <pre>x = 1</pre> after it. <span id="fr-s3">Another plain one.</span></div>',
    );
  });
});

describe('the id prefix', () => {
  it('is fr-s unless the document already uses ids of that shape', () => {
    expect(idPrefix(xhtml('<p id="fr-s">a</p><p id="fr-x1">b</p><p id="xfr-s1">c</p>'))).toBe('fr-s');
    expect(idPrefix(xhtml('<p id="fr-s3">a</p>'))).toBe('fr2-s');
    expect(idPrefix(xhtml('<p id="fr-s3">a</p><p id="fr2-s1">b</p>'))).toBe('fr3-s');
    expect(idPrefix(xhtml('<p id="fr2-s1">b</p>'))).toBe('fr-s');
  });
});

// ------------------------------------------------------------------ property

const INLINE_TAGS = ['em', 'strong', 'span', 'b', 'i', 'a', 'small', 'sup'] as const;

/** Text made of words, spaces and sentence ends, sometimes a word too long for one piece. */
const textArb = fc
  .array(fc.constantFrom('alpha', 'Beta', 'gamma', ' ', ' ', '. ', '! ', '? ', 'Mr. ', ', ', 'x'.repeat(430), '\n', 'é'), {
    minLength: 1,
    maxLength: 8,
  })
  .map((parts) => parts.join('').replace(/&/g, '&amp;'));

const { node: nodeArb } = fc.letrec<{ node: string; element: string }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    textArb,
    tie('element'),
    fc.constant('<a epub:type="noteref" href="#n">7</a>'),
    fc.constant('<span hidden="hidden">hidden</span>'),
  ),
  element: fc
    .record({ tag: fc.constantFrom(...INLINE_TAGS), id: fc.boolean(), children: fc.array(tie('node'), { maxLength: 4 }) })
    .map(({ tag, id, children }) => `<${tag}${id ? ' id="keep"' : ''}>${children.join('')}</${tag}>`),
}));

const bodyArb = fc
  .array(fc.array(nodeArb, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 3 })
  .map((paragraphs) => paragraphs.map((p) => `<p>${p.join('')}</p>`).join(''));

describe('wrapping, for any inline markup and any choice of sentences', () => {
  it('keeps the text and the sentences, and each span holds exactly its piece', () => {
    fc.assert(
      fc.property(bodyArb, fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }), (body, mask) => {
        const doc = xhtml(body);
        const text = doc.body!.textContent;
        const before = sentencesOf(doc, 'en').sentences;
        const pieces = before.map((p) => p.text);
        const chosen = before.filter((_, k) => mask[k % mask.length]);
        const ids = chosen.map((_, k) => `fr-s${k + 1}`);
        const outcomes = wrapPieces(doc, chosen.map((p, k) => ({ range: p.range, id: ids[k]! })));

        // only plain inline markup: everything can be wrapped
        expect(outcomes.every((o) => o === 'wrapped')).toBe(true);
        expect(doc.body!.textContent).toBe(text);
        expect(sentencesOf(doc, 'en').sentences.map((s) => s.text)).toEqual(pieces);
        const spans = Array.from(doc.querySelectorAll('span[id^="fr-s"]'));
        expect(spans.map((s) => s.id).sort()).toEqual([...ids].sort());
        for (const [k, id] of ids.entries()) {
          const span = doc.getElementById(id)!;
          expect(speakable(readableText(span))).toBe(chosen[k]!.text);
          expect(span.attributes).toHaveLength(1);
        }
        const all = Array.from(doc.querySelectorAll('[id]'), (e) => e.id).filter((id) => id !== 'keep');
        expect(new Set(all).size).toBe(all.length);
        // no element gained an id; "keep" stays on as many elements as before
        expect(doc.querySelectorAll('[id="keep"]').length).toBe(xhtml(body).querySelectorAll('[id="keep"]').length);
        // and what is shipped reads back the same
        expect(selfCheck(serializeXhtml(doc), 'en', pieces, new Map(ids.map((id, k) => [id, chosen[k]!.text])))).toBe(true);
      }),
      { numRuns: 150 },
    );
  }, 60_000);
});
