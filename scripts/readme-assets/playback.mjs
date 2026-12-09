// Plays a read-along EPUB in foliate-js (a real reading engine) inside headless Chromium, and
// records what it shows: one screenshot each time the narration moves to the next sentence.
// It doubles as a check that the book plays: the engine must highlight every sentence from the
// first to the last, in order, with the book's media:active-class.
//   node scripts/readme-assets/playback.mjs <read-along.epub> <first-words> <last-words> <out-dir>
// <first-words> and <last-words> are the start of the first and last sentence to record, such as
// "Marley was dead". Writes <out-dir>/frames/NNN.png and <out-dir>/frames.json
// ({ file, id, text, begin, end }[]).
// Needs Chromium for Playwright: pnpm exec playwright install chromium
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { openBook, resolveIn } from './book.mjs';
import { ensureFoliate } from './foliate.mjs';

const [epub, firstWords, lastWords, outDir] = process.argv.slice(2);
if (!epub || !firstWords || !lastWords || !outDir) {
  console.error('usage: node scripts/readme-assets/playback.mjs <read-along.epub> <first-words> <last-words> <out-dir>');
  process.exit(2);
}
const WAIT_MS = 30_000;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };

const HARNESS = `<!doctype html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; background: #f3ede3; }
  #frame { width: 720px; padding: 20px 22px 16px; box-sizing: border-box; }
  #page { height: 470px; background: #fffdf8; border-radius: 10px; overflow: hidden;
    box-shadow: 0 1px 2px rgba(60, 40, 20, .18), 0 10px 28px rgba(60, 40, 20, .10); }
  foliate-view { display: block; width: 100%; height: 100%; }
  #bar { display: flex; align-items: center; gap: 10px; margin-top: 14px;
    font: 13px/1 ui-sans-serif, system-ui, sans-serif; color: #5d5246; font-variant-numeric: tabular-nums; }
  #play { width: 26px; height: 26px; border-radius: 50%; background: #b9832a; color: #fff;
    display: grid; place-items: center; font-size: 11px; }
  #track { flex: 1; height: 4px; background: #e3d9ca; border-radius: 2px; position: relative; }
  #fill { position: absolute; inset: 0 auto 0 0; background: #b9832a; border-radius: 2px; }
</style>
<div id="frame">
  <div id="page"><foliate-view id="view"></foliate-view></div>
  <div id="bar"><div id="play">&#9646;&#9646;</div><span id="time">0:00</span>
    <div id="track"><div id="fill"></div></div><span id="total"></span></div>
</div>
<script type="module">
  import '/foliate/view.js';
  const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  const view = document.getElementById('view');
  const blob = await (await fetch('/book.epub')).blob();
  await view.open(new File([blob], 'book.epub', { type: 'application/epub+zip' }));
  const r = view.renderer;
  r.setAttribute('flow', 'paginated');
  r.setAttribute('max-column-count', '1');
  r.setAttribute('margin', '36px');
  r.setAttribute('gap', '7%');
  r.setStyles?.('html { font-size: 19px; line-height: 1.55; } p { text-align: left; }');
  const total = window.TOTAL_SECONDS;
  document.getElementById('total').textContent = clock(total);
  window.activeClass = view.book.media?.activeClass ?? null;
  await view.goTo(window.START_HREF);
  let current = null;
  view.mediaOverlay.addEventListener('highlight', (e) => {
    const { text, begin, end } = e.detail;
    // foliate-js highlights the current sentence again each time playback resumes.
    if (text === current) return;
    current = text;
    // Hold the audio while the frame is checked and captured, so a short sentence cannot be
    // overtaken by the next one on a slow machine.
    view.mediaOverlay.pause();
    document.getElementById('time').textContent = clock(begin);
    document.getElementById('fill').style.width = (100 * begin / total) + '%';
    window.onHighlight({ id: text.split('#')[1] ?? '', begin, end });
  });
  window.view = view;
  window.ready = true;
</script>`;

const root = await ensureFoliate();
const book = openBook(epub);
const first = book.find(firstWords);
const last = book.find(lastWords);
const firstPar = book.pars.find((p) => p.id === first.id);
if (!firstPar) throw new Error(`no SMIL <par> narrates #${first.id}`);
// Every sentence from the first to the last, in book order: what the engine must highlight.
const narrated = book.sentences.filter((s) => book.pars.some((p) => p.id === s.id));
const expected = narrated.slice(narrated.indexOf(first), narrated.indexOf(last) + 1);
if (expected.length === 0) throw new Error(`"${lastWords}" comes before "${firstWords}"`);
const total = (() => {
  // media:duration of the whole book, for the progress bar
  const m = /<meta property="media:duration">(\d+):(\d+):(\d+(?:\.\d+)?)</.exec(book.text(book.opfPath));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 1;
})();

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/') return send(res, 200, 'text/html', HARNESS);
  if (url.pathname === '/book.epub') return send(res, 200, 'application/epub+zip', book.bytes);
  if (url.pathname.startsWith('/foliate/')) {
    const rel = normalize(url.pathname.slice('/foliate/'.length));
    if (rel.startsWith('..')) return send(res, 403, 'text/plain', 'no');
    try {
      return send(res, 200, TYPES[extname(rel)] ?? 'application/octet-stream', readFileSync(join(root, rel)));
    } catch {
      return send(res, 404, 'text/plain', 'not found');
    }
  }
  send(res, 404, 'text/plain', 'not found');
});
function send(res, status, type, body) {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
}
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const failures = [];
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 560 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
  const events = [];
  let wake = () => {};
  await page.exposeFunction('onHighlight', (detail) => {
    events.push(detail);
    wake();
  });
  await page.addInitScript(([seconds, start]) => {
    window.TOTAL_SECONDS = seconds;
    window.START_HREF = start;
  }, [total, `${resolveIn(firstPar.smil, firstPar.textSrc)}#${first.id}`]);
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.ready === true, null, { timeout: WAIT_MS });
  const activeClass = await page.evaluate(() => window.activeClass);
  if (!activeClass) failures.push('the book declares no media:active-class');

  // Start the narration at the first sentence, not at the top of its chapter.
  await page.evaluate((id) => {
    const { index } = window.view.renderer.getContents()[0];
    return window.view.mediaOverlay.start(index, (item) => item.text.endsWith(`#${id}`));
  }, first.id);
  const frames = [];
  const dir = join(outDir, 'frames');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (;;) {
    if (events.length === 0) {
      const timedOut = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(true), WAIT_MS);
        wake = () => {
          clearTimeout(timer);
          resolve(false);
        };
      });
      if (timedOut) {
        failures.push(`no sentence was highlighted for ${WAIT_MS / 1000} s`);
        break;
      }
    }
    const event = events.shift();
    // Let the engine turn the page and set the class, then check what it shows.
    await page.waitForTimeout(300);
    const highlighted = await page.evaluate((cls) => {
      const docs = window.view.renderer.getContents().map((c) => c.doc);
      return docs.flatMap((d) => [...d.getElementsByClassName(cls)].map((el) => el.id));
    }, activeClass);
    if (!highlighted.includes(event.id)) failures.push(`${event.id} was announced but not highlighted (highlighted: ${highlighted.join(', ') || 'none'})`);
    const file = `${String(frames.length).padStart(3, '0')}.png`;
    await page.locator('#frame').screenshot({ path: join(dir, file) });
    const text = book.sentences.find((s) => s.id === event.id)?.text ?? '';
    frames.push({ file, id: event.id, text, begin: event.begin, end: event.end });
    if (event.id === last.id || frames.length > expected.length) break;
    await page.evaluate(() => window.view.mediaOverlay.resume());
  }
  writeFileSync(join(outDir, 'frames.json'), `${JSON.stringify(frames, null, 2)}\n`);
  const got = frames.map((f) => f.id).join(', ');
  const want = expected.map((s) => s.id).join(', ');
  if (got !== want) failures.push(`highlighted ${got}; expected ${want}`);
  console.log(`playback: foliate-js highlighted ${frames.length} sentences in order (${first.id} … ${last.id}) with class ${activeClass}`);
} finally {
  await browser.close();
  server.close();
}
if (failures.length > 0) {
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
