// Reads what the README renders need from a read-along EPUB: its narrated sentences (the
// <span id> elements the tool wraps them in) and the SMIL <par> that times each one.
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';

export function openBook(path) {
  const bytes = readFileSync(path);
  const entries = unzipSync(bytes);
  const text = (name) => {
    if (!entries[name]) throw new Error(`${path} has no ${name}`);
    return strFromU8(entries[name]);
  };
  const opfPath = /full-path="([^"]+)"/.exec(text('META-INF/container.xml'))[1];
  return { bytes, entries, text, opfPath, ...narration(entries) };
}

/** A path inside the zip, relative to the file `from` sits in. */
export function resolveIn(from, href) {
  const dir = from.slice(0, from.lastIndexOf('/') + 1);
  return new URL(href, `http://x/${dir}`).pathname.slice(1);
}

function narration(entries) {
  // Each narrated sentence, with its text (tags removed), in document order per file.
  const sentences = [];
  for (const [name, bytes] of Object.entries(entries)) {
    if (!/\.(xhtml|html?)$/.test(name)) continue;
    for (const part of strFromU8(bytes).split(/(?=<span id="fr-s\d+">)/)) {
      const m = /^<span id="(fr-s\d+)">/.exec(part);
      if (!m) continue;
      // The sentence's own </span>, past any spans nested inside it.
      let depth = 1;
      let end = part.length;
      for (const tag of part.slice(m[0].length).matchAll(/<span\b|<\/span>/g)) {
        depth += tag[0] === '</span>' ? -1 : 1;
        if (depth === 0) {
          end = m[0].length + tag.index;
          break;
        }
      }
      const inner = part.slice(m[0].length, end).replace(/<[^>]*>/g, '');
      sentences.push({ id: m[1], file: name, text: decode(inner).replace(/\s+/g, ' ').trim() });
    }
  }
  // Each SMIL <par>, in order per SMIL file.
  const pars = [];
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.endsWith('.smil')) continue;
    const re = /<par id="([^"]+)"><text src="([^"#]+)#([^"]+)"\/><audio src="([^"]+)" clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"\/><\/par>/g;
    for (const m of strFromU8(bytes).matchAll(re)) {
      pars.push({
        smil: name, par: m[1], textSrc: m[2], id: m[3], audioSrc: m[4],
        audio: resolveIn(name, m[4]), begin: Number(m[5]), end: Number(m[6]),
      });
    }
  }
  /** The one sentence whose text starts with these words. */
  const find = (words) => {
    const want = words.replace(/\s+/g, ' ').trim();
    const hits = sentences.filter((s) => s.text.startsWith(want));
    if (hits.length !== 1) throw new Error(`${hits.length} sentences start with "${want}"; expected exactly 1`);
    return hits[0];
  };
  return { sentences, pars, find };
}

function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
