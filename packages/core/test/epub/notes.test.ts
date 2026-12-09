import { MAX_NOTE_TEXT } from '../../src/limits.ts';
import { describe, expect, it } from 'vitest';
import { epubTypes, isDeclaredNoteRef, isNote, isNoteRef, noteText, roles, tokens } from '../../src/epub/notes.ts';

function xhtml(body: string): Document {
  return new DOMParser().parseFromString(
    `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`,
    'application/xhtml+xml',
  );
}
const html = (body: string) => new DOMParser().parseFromString(`<html><body>${body}</body></html>`, 'text/html');
const first = (d: Document, selector: string) => d.querySelector(selector)!;

describe('token helpers', () => {
  it('splits on any whitespace and copes with null', () => {
    expect(tokens(' a \n b\tc ')).toEqual(['a', 'b', 'c']);
    expect(tokens(null)).toEqual([]);
    expect(tokens('')).toEqual([]);
  });

  it('reads epub:type from XHTML (namespaced) and from a document re-parsed as HTML', () => {
    expect(epubTypes(first(xhtml('<a epub:type="noteref footnote">1</a>'), 'a'))).toEqual(['noteref', 'footnote']);
    expect(epubTypes(first(html('<a epub:type="noteref">1</a>'), 'a'))).toEqual(['noteref']);
    expect(epubTypes(first(html('<a>1</a>'), 'a'))).toEqual([]);
  });

  it('reads ARIA roles', () => {
    expect(roles(first(html('<a role="doc-noteref other">1</a>'), 'a'))).toEqual(['doc-noteref', 'other']);
  });
});

describe('isDeclaredNoteRef', () => {
  it('trusts epub:type noteref and role doc-noteref only', () => {
    expect(isDeclaredNoteRef(first(xhtml('<a href="#n" epub:type="noteref">see</a>'), 'a'))).toBe(true);
    expect(isDeclaredNoteRef(first(html('<a href="#n" role="doc-noteref">see</a>'), 'a'))).toBe(true);
  });

  it('does not take a superscript marker for a declaration', () => {
    expect(isDeclaredNoteRef(first(html('<p><sup><a href="#n">1</a></sup></p>'), 'a'))).toBe(false);
  });
});

describe('isNoteRef', () => {
  it('accepts an epub:type of noteref and the doc-noteref role', () => {
    expect(isNoteRef(first(xhtml('<a href="#n" epub:type="noteref">see</a>'), 'a'))).toBe(true);
    expect(isNoteRef(first(html('<a href="#n" role="doc-noteref">see</a>'), 'a'))).toBe(true);
  });

  it.each(['1', '12', '[3]', '(4)', '*', '†', '‡', '§', '¶', '**', 'a', '[b]'])('accepts the marker %s inside a superscript', (marker) => {
    expect(isNoteRef(first(html(`<p>word<sup><a href="#n">${marker}</a></sup></p>`), 'a'))).toBe(true);
    expect(isNoteRef(first(html(`<p>word<a href="#n"><sup>${marker}</sup></a></p>`), 'a'))).toBe(true);
  });

  it.each(['1234', 'ab', 'see note', '', '1.', '[]'])('rejects the text "%s" even in a superscript', (text) => {
    expect(isNoteRef(first(html(`<p><sup><a href="#n">${text}</a></sup></p>`), 'a'))).toBe(false);
  });

  it('rejects a marker that is not in a superscript, and an ordinary link', () => {
    expect(isNoteRef(first(html('<p>word <a href="#n">1</a></p>'), 'a'))).toBe(false);
    expect(isNoteRef(first(html('<p><a href="chapter2.xhtml">Chapter 2</a></p>'), 'a'))).toBe(false);
  });

  it('does not take another epub:type or role for a note reference', () => {
    expect(isNoteRef(first(xhtml('<a href="#n" epub:type="backlink">back</a>'), 'a'))).toBe(false);
    expect(isNoteRef(first(html('<a href="#n" role="doc-backlink">back</a>'), 'a'))).toBe(false);
  });
});

describe('isNote', () => {
  it.each(['footnote', 'endnote', 'rearnote', 'note', 'footnotes', 'endnotes', 'rearnotes'])('accepts epub:type %s', (type) => {
    expect(isNote(first(xhtml(`<aside epub:type="${type}" id="n">x</aside>`), '#n'))).toBe(true);
  });

  it.each(['doc-footnote', 'doc-endnote', 'doc-endnotes'])('accepts role %s', (role) => {
    expect(isNote(first(html(`<div role="${role}" id="n">x</div>`), '#n'))).toBe(true);
  });

  it('accepts an element inside a note, up to the body', () => {
    expect(isNote(first(xhtml('<section epub:type="endnotes"><ol><li><p><span id="n">x</span></p></li></ol></section>'), '#n'))).toBe(true);
    // a whole endnotes file marks its body
    const file = new DOMParser().parseFromString('<html><body epub:type="endnotes"><div id="n">x</div></body></html>', 'text/html');
    expect(isNote(first(file, '#n'))).toBe(true);
  });

  it('rejects ordinary text and other types', () => {
    expect(isNote(first(xhtml('<p id="n">x</p>'), '#n'))).toBe(false);
    expect(isNote(first(xhtml('<aside epub:type="sidebar" id="n">x</aside>'), '#n'))).toBe(false);
  });
});

describe('noteText: what the note is', () => {
  it('reads a note that is a block of its own', () => {
    const d = xhtml('<aside id="n1" epub:type="footnote"><p>The <i>first</i> note.</p></aside>');
    expect(noteText(first(d, '#n1'))).toEqual({ text: 'The first note.', truncated: false });
  });

  it('climbs from an inline target to the paragraph around it', () => {
    const d = xhtml('<p>Intro.</p><p><a id="n1"/>The note body. <a href="#r1">back</a></p><p>Other.</p>');
    expect(noteText(first(d, '#n1'))?.text).toBe('The note body. back');
  });

  it.each(['li', 'dd', 'dt', 'div', 'blockquote'])('climbs to the nearest %s', (tag) => {
    const d = xhtml(`<${tag}><span><b id="n1">1</b></span> The text.</${tag}>`);
    expect(noteText(first(d, '#n1'))?.text).toBe('1 The text.');
  });

  it('climbs to a table cell', () => {
    const d = html('<table><tbody><tr><td><span id="n1">*</span> Cell note.</td></tr></tbody></table>');
    expect(noteText(first(d, '#n1'))?.text).toBe('* Cell note.');
  });

  it('never climbs up to a section or the body: an inline target alone then stands for itself', () => {
    const d = xhtml('<section><span id="n1">Just this.</span> And other text of the section.</section>');
    expect(noteText(first(d, '#n1'))?.text).toBe('Just this.');
  });

  it('reads a section that is itself the note', () => {
    const d = xhtml('<section id="n1" epub:type="footnote"><p>One.</p><p>Two.</p></section>');
    expect(noteText(first(d, '#n1'))?.text).toBe('One.Two.');
  });

  it('has no note when the target is the body or the root', () => {
    const d = xhtml('<p>Text.</p>');
    expect(noteText(d.body)).toBeNull();
    expect(noteText(d.documentElement)).toBeNull();
  });

  it('uses the next element when the target block is empty, once', () => {
    const d = xhtml('<p id="n1"/><p>The real note.</p><p>Not this.</p>');
    expect(noteText(first(d, '#n1'))?.text).toBe('The real note.');
    const none = xhtml('<p id="n1"/><p/><p>Too far.</p>');
    expect(noteText(first(none, '#n1'))).toBeNull();
  });

  it('is null for an empty note at the end of the document', () => {
    expect(noteText(first(xhtml('<p id="n1">  </p>'), '#n1'))).toBeNull();
  });
});

describe('noteText: untrusted content becomes plain text', () => {
  it('returns text, never markup', () => {
    const d = xhtml('<p id="n"><b>Bold</b> &lt;img src=x onerror=alert(1)&gt; <a href="javascript:alert(1)">link</a></p>');
    const note = noteText(first(d, '#n'))!;
    expect(note.text).toBe('Bold <img src=x onerror=alert(1)> link');
  });

  it('leaves out script, style, ruby annotations, hidden parts and other non-text', () => {
    const d = html(
      '<p id="n">A<script>evil()</script><style>p{x:y}</style> <ruby>漢<rt>kan</rt><rp>(</rp></ruby><span hidden>secret</span><svg><text>vector</text></svg><template>tpl</template> end</p>',
    );
    expect(noteText(first(d, '#n'))?.text).toBe('A 漢 end');
  });

  it('still reads a note that is itself hidden, as the popup footnote pattern has it', () => {
    const d = html('<aside id="n" hidden>Hidden until asked.</aside>');
    expect(noteText(first(d, '#n'))?.text).toBe('Hidden until asked.');
  });

  it('collapses whitespace and drops invisible and control characters', () => {
    const d = html('<p id="n">  A\n\n  b\u00ADc\u200Bd \u0007e\u0000   f  </p>');
    expect(noteText(first(d, '#n'))?.text).toBe('A bcd e f');
  });

  it('does not run scripts or fetch resources from the document it reads', () => {
    const d = html('<p id="n"><img src="http://example.invalid/x.png" onerror="globalThis.__ran = true">Safe.</p>');
    expect(noteText(first(d, '#n'))?.text).toBe('Safe.');
    expect((globalThis as { __ran?: boolean }).__ran).toBeUndefined();
  });
});

describe('noteText: size caps', () => {
  const para = (n: number, id = 'n') => xhtml(`<p id="${id}">${'x'.repeat(n)}</p>`);

  it('keeps a note of exactly the cap whole', () => {
    const note = noteText(first(para(MAX_NOTE_TEXT), '#n'))!;
    expect(note.text).toHaveLength(MAX_NOTE_TEXT);
    expect(note.truncated).toBe(false);
  });

  it('cuts a note one character over, ends it with an ellipsis and stays within the cap', () => {
    const note = noteText(first(para(MAX_NOTE_TEXT + 1), '#n'))!;
    expect(note.truncated).toBe(true);
    expect(note.text).toHaveLength(MAX_NOTE_TEXT);
    expect(note.text.endsWith('…')).toBe(true);
  });

  it('does not split a surrogate pair at the cut', () => {
    const d = xhtml(`<p id="n">${'x'.repeat(MAX_NOTE_TEXT - 2)}😀😀</p>`);
    const note = noteText(first(d, '#n'))!;
    expect(note.truncated).toBe(true);
    expect(note.text.endsWith('…')).toBe(true);
    expect(note.text).not.toMatch(/[\ud800-\udbff]…$/);
    expect(note.text.length).toBeLessThanOrEqual(MAX_NOTE_TEXT);
  });

  it('bounds the work on a huge target: a million-character text node and ten thousand nested nodes', () => {
    const big = noteText(first(para(1_000_000), '#n'))!;
    expect(big.truncated).toBe(true);
    expect(big.text.length).toBeLessThanOrEqual(MAX_NOTE_TEXT);

    const many = html(`<div id="n">${'<span> </span>'.repeat(30_000)}<b>late text</b></div>`);
    expect(noteText(first(many, '#n'))).toBeNull(); // gave up before any text: nothing to show
  });

  it('collapses before counting: spaces do not eat into the cap', () => {
    const d = xhtml(`<p id="n">${'a   '.repeat(600)}</p>`);
    const note = noteText(first(d, '#n'))!;
    expect(note.text.length).toBeLessThanOrEqual(MAX_NOTE_TEXT);
    expect(note.text.startsWith('a a a')).toBe(true);
  });
});
