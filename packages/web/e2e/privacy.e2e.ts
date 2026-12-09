// The site's promise, tested in Chromium and Firefox: the book and the audiobook are processed
// on this device, and nothing is sent anywhere. The page may only claim what these tests show:
// - once the speech engine is ready the page needs no network at all: the server refuses every
//   request from then on, and the book is still made (and nothing was asked for after);
// - the page's Content-Security-Policy stops the page, and a blob: worker like the engine's, from
//   reaching another host in every way tried; the same tries from the page without its policy
//   all get through, so they are real tries;
// - a book written to reach a server in every way a book can makes no request at all while the
//   site converts it; the same chapter opened as a web page does reach that server;
// - Stop ends the work: the worker is gone and the book being written is removed.
// Run by scripts/e2e-web.sh, which prepares the inputs and the build.
import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { chromium, firefox, type Browser, type BrowserContext, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildEpub } from '@epub3-narration/test-epub';
import { BASE, serve, type Seen } from './serve.ts';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this through scripts/e2e-web.sh`);
  return value;
};
/** A 30-second cut of the audiobook, the CLI's transcript of it, and the book it is from. */
const clip = env('E2E_WEB_CLIP');
const reference = env('E2E_WEB_REFERENCE');
const book = env('E2E_WEB_BOOK');
/**
 * The whole first stave, half an hour: the engine needs minutes for it, so a Stop that only
 * waited for the engine to finish would miss the tests' bounds by far.
 */
const long = env('E2E_WEB_LONG');
const out = env('E2E_WEB_OUT');

const ENGINES: Array<[string, BrowserType]> = [
  ['chromium', chromium],
  ['firefox', firefox],
];

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

const originOf = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The request the page makes, in the first test, the moment it says the engine is ready (see announceReady). */
const READY = `${BASE}__test/engine-ready`;

interface Site {
  origin: string;
  /** Every request the server got. */
  seen: Seen[];
  close(): Promise<void>;
}

/** The site, refusing every request from READY on. */
async function site(options: { withoutCsp?: boolean } = {}): Promise<Site> {
  const seen: Seen[] = [];
  let refusing = false;
  const server = await serve(seen, { refusing: (url) => (refusing ||= url === READY), ...options });
  return { origin: originOf(server), seen, close: () => closeServer(server) };
}

/**
 * Runs in the page before its own scripts. When the page sets data-engine="ready" on <body>
 * (through dataset or setAttribute), it first requests `marker` with a synchronous
 * XMLHttpRequest: the server starts refusing on that request, and the page cannot make another
 * one until the server has it, so every later request counts as "after ready".
 */
function announceReady(marker: string): void {
  if (window !== window.top) return;
  let sent = false;
  const announce = (value: unknown): void => {
    if (sent || value !== 'ready') return;
    sent = true;
    const request = new XMLHttpRequest();
    request.open('GET', marker, false);
    request.send();
  };
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string): void {
    if (this === document.body && name.toLowerCase() === 'data-engine') announce(value);
    setAttribute.call(this, name, value);
  };
  const dataset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'dataset')!;
  Object.defineProperty(HTMLElement.prototype, 'dataset', {
    ...dataset,
    get(this: HTMLElement): DOMStringMap {
      const real = dataset.get!.call(this) as DOMStringMap;
      if (this !== document.body) return real;
      return new Proxy(real, {
        get: (target, key) => (typeof key === 'string' ? target[key] : Reflect.get(target, key)),
        set: (target, key, value) => {
          if (typeof key !== 'string') return Reflect.set(target, key, value);
          if (key === 'engine') announce(String(value));
          target[key] = String(value);
          return true;
        },
      });
    },
  });
}

/** A 1x1 GIF, so an image that is let through loads. */
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/** What the attacker answers: something each kind of request would accept, so a request let through succeeds. */
function answer(path: string): [string, string | Buffer] {
  if (path.endsWith('.js')) return ['text/javascript', 'globalThis.attackerRan = (globalThis.attackerRan ?? 0) + 1;'];
  if (path.endsWith('.css')) return ['text/css', 'p { color: red }'];
  if (/\.(gif|png|jpg)$/.test(path)) return ['image/gif', GIF];
  if (path.endsWith('.svg')) return ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect id="x" width="1" height="1"/></svg>'];
  if (path.endsWith('/sse')) return ['text/event-stream', 'retry: 3600000\ndata: attacker\n\n'];
  if (path.endsWith('.html')) return ['text/html; charset=utf-8', '<!doctype html><title>attacker</title><p>attacker</p>'];
  return ['text/plain; charset=utf-8', 'attacker'];
}

interface Attacker {
  origin: string;
  /** `<method> <path>` of every request, WebSocket handshakes as `UPGRADE <path>`. */
  hits: string[];
  /** TCP connections made to it: a preconnect opens one without a request. */
  connections(): number;
  close(): Promise<void>;
}

/**
 * A server on another port, so another origin, that answers anything as openly as a browser
 * allows (any origin may read it) and records every connection and request.
 */
async function attacker(): Promise<Attacker> {
  const hits: string[] = [];
  let connections = 0;
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    hits.push(`${request.method} ${path}`);
    request.resume();
    const [type, body] = answer(path);
    response
      .writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' })
      .end(body);
  });
  server.on('connection', (socket: Socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  // Completes a WebSocket handshake, so a socket that is let through opens.
  server.on('upgrade', (request, socket: Socket) => {
    hits.push(`UPGRADE ${new URL(request.url ?? '/', 'http://localhost').pathname}`);
    const key = String(request.headers['sec-websocket-key'] ?? '');
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.on('error', () => undefined);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    origin: originOf(server),
    hits,
    connections: () => connections,
    async close() {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    },
  };
}

interface Violation {
  directive: string;
  uri: string;
}

/** Runs in every page and frame before its own scripts: keeps each Content-Security-Policy violation. */
function recordViolations(): void {
  const seen: Violation[] = [];
  Object.defineProperty(globalThis, '__violations', { value: seen });
  addEventListener('securitypolicyviolation', (event) => seen.push({ directive: event.effectiveDirective, uri: event.blockedURI }));
}

/** The policy violations the page saw; null if the recorder did not run. */
const violations = (page: Page): Promise<Violation[] | null> =>
  page.evaluate(() => (globalThis as unknown as { __violations?: Violation[] }).__violations ?? null);

interface Asked {
  url: string;
  method: string;
  body: string | null;
}

interface Opened {
  context: BrowserContext;
  page: Page;
  /** Every request of the context's pages and workers, to any host, as Playwright sees them. */
  requests: Asked[];
  /** WebSockets the page opened (request events do not show them). */
  sockets: string[];
  errors: string[];
}

async function open(browser: Browser): Promise<Opened> {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(recordViolations);
  const requests: Asked[] = [];
  context.on('request', (request) => requests.push({ url: request.url(), method: request.method(), body: request.postData() }));
  const page = await context.newPage();
  const sockets: string[] = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, requests, sockets, errors };
}

/** URLs that never reach the network: data: and the page's own blob: URLs. */
const offNetwork = (url: string, origin: string): boolean => url.startsWith('data:') || url.startsWith(`blob:${origin}/`);

/** Waits for the page to finish, and returns its error, or null when the book was made. */
async function finished(page: Page, timeout = 240_000): Promise<string | null> {
  await page.waitForFunction(() => document.body.dataset['done'] || document.body.dataset['error'], undefined, { timeout });
  return page.evaluate(() => document.body.dataset['error'] ?? null);
}

/** Nothing but the site's own files was asked for, each by a plain GET the server answered, and no socket was opened. */
function onlyTheSite(at: Site, run: Opened): void {
  expect(run.sockets).toEqual([]);
  expect(run.requests.filter((request) => !offNetwork(request.url, at.origin) && !request.url.startsWith(`${at.origin}${BASE}`))).toEqual([]);
  expect(run.requests.filter((request) => request.method !== 'GET' || request.body !== null)).toEqual([]);
  expect(at.seen.filter((request) => request.method !== 'GET' || request.body > 0 || !request.served || request.refused || request.url.includes('?'))).toEqual([]);
}

interface Transcript {
  segments: Array<{ text: string }>;
}

/** The staged book's files in the origin private file system (any name the site gives them). */
const stagedBooks = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const root = (await navigator.storage.getDirectory()) as unknown as { keys(): AsyncIterable<string> };
    const names: string[] = [];
    for await (const name of root.keys()) if (name.startsWith('book-')) names.push(name);
    return names;
  });

/** The locks the page holds for books it may still write or save. */
const stagedLocks = (page: Page): Promise<string[]> =>
  page.evaluate(async () => ((await navigator.locks.query()).held ?? []).map((lock) => lock.name ?? '').filter((name) => name.startsWith('book-')));

const summary = (line: string): Promise<void> => appendFile(join(out, 'summary.txt'), `${line}\n`);

// --- The CSP probes -------------------------------------------------------------------------

const PAGE_WAYS = ['fetch', 'xhr', 'eventsource', 'websocket', 'img', 'script', 'stylesheet'] as const;
const WORKER_WAYS = ['fetch', 'xhr', 'websocket', 'importScripts'] as const;
/** What the attacker sees when every way gets through. */
const ALL_HITS = [
  'GET /page/fetch',
  'GET /page/xhr',
  'GET /page/sse',
  'UPGRADE /page/ws',
  'GET /page/img.gif',
  'GET /page/script.js',
  'GET /page/style.css',
  'GET /worker/fetch',
  'GET /worker/xhr',
  'UPGRADE /worker/ws',
  'GET /worker/import.js',
].sort();

interface Probed {
  page: Record<string, string>;
  /** What the worker reported; `{ error }` if it failed to run. */
  worker: Record<string, string>;
}

/**
 * Runs in the page: tries each way the page, and a worker it starts from a blob: URL as the site
 * starts the engine's, could reach `attacker`, and says for each whether it got through
 * ('reached') or not ('blocked'). The worker reports back, so a worker that never ran fails.
 */
async function probe(attacker: string): Promise<Probed> {
  const at = (path: string): string => `${attacker}/page/${path}`;
  const loaded = (element: HTMLElement & { onload: unknown; onerror: unknown }, attach: () => void): Promise<string> =>
    new Promise((resolve) => {
      element.onload = () => resolve('reached');
      element.onerror = () => resolve('blocked');
      attach();
    });
  const page: Record<string, string> = {};
  page['fetch'] = await fetch(at('fetch')).then(
    async (response) => ((await response.text()) === 'attacker' ? 'reached' : 'answered'),
    () => 'blocked',
  );
  page['xhr'] = await new Promise<string>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.onload = () => resolve(xhr.responseText === 'attacker' ? 'reached' : 'answered');
    xhr.onerror = () => resolve('blocked');
    xhr.open('GET', at('xhr'));
    xhr.send();
  });
  page['eventsource'] = await new Promise<string>((resolve) => {
    try {
      const source = new EventSource(at('sse'));
      source.onopen = () => {
        source.close();
        resolve('reached');
      };
      source.onerror = () => {
        source.close();
        resolve('blocked');
      };
    } catch {
      resolve('blocked');
    }
  });
  page['websocket'] = await new Promise<string>((resolve) => {
    try {
      const socket = new WebSocket(at('ws').replace(/^http/, 'ws'));
      socket.onopen = () => {
        socket.close();
        resolve('reached');
      };
      socket.onerror = () => resolve('blocked');
    } catch {
      resolve('blocked');
    }
  });
  const img = new Image();
  page['img'] = await loaded(img, () => (img.src = at('img.gif')));
  const script = document.createElement('script');
  page['script'] = await loaded(script, () => {
    script.src = at('script.js');
    document.head.append(script);
  });
  const style = document.createElement('link');
  page['stylesheet'] = await loaded(style, () => {
    style.rel = 'stylesheet';
    style.href = at('style.css');
    document.head.append(style);
  });

  const source = `
    const at = (path) => ${JSON.stringify(`${attacker}/worker/`)} + path;
    (async () => {
      const out = {};
      out.fetch = await fetch(at('fetch')).then(async (r) => ((await r.text()) === 'attacker' ? 'reached' : 'answered'), () => 'blocked');
      out.xhr = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.onload = () => resolve(xhr.responseText === 'attacker' ? 'reached' : 'answered');
        xhr.onerror = () => resolve('blocked');
        xhr.open('GET', at('xhr'));
        xhr.send();
      });
      out.websocket = await new Promise((resolve) => {
        try {
          const socket = new WebSocket(at('ws').replace(/^http/, 'ws'));
          socket.onopen = () => { socket.close(); resolve('reached'); };
          socket.onerror = () => resolve('blocked');
        } catch {
          resolve('blocked');
        }
      });
      try {
        importScripts(at('import.js'));
        out.importScripts = self.attackerRan ? 'reached' : 'ran nothing';
      } catch {
        out.importScripts = 'blocked';
      }
      postMessage(out);
    })();`;
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(url);
  const reported = await new Promise<Record<string, string>>((resolve) => {
    worker.onmessage = (event: MessageEvent<Record<string, string>>) => resolve(event.data);
    worker.onerror = (event) => {
      event.preventDefault();
      resolve({ error: event.message || 'the worker failed' });
    };
  });
  worker.terminate();
  URL.revokeObjectURL(url);
  return { page, worker: reported };
}

const every = (ways: readonly string[], outcome: string): Record<string, string> => Object.fromEntries(ways.map((way) => [way, outcome]));

// --- The hostile book -----------------------------------------------------------------------

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
const paragraphs = (texts: string[]): string => texts.map((text) => `<p>${sentence(text)}</p>`).join('\n');

/** Markup in a chapter's <head> that would fetch from `at` if a browser rendered it. */
const hostileHead = (at: string): string => `
<meta http-equiv="refresh" content="0; url=${at}/refresh.html"/>
<link rel="stylesheet" href="${at}/link.css"/>
<link rel="stylesheet" href="hostile.css"/>
<link rel="preconnect" href="${at}"/>
<link rel="dns-prefetch" href="${at}"/>
<link rel="prefetch" href="${at}/prefetch.txt"/>
<link rel="preload" as="image" href="${at}/preload.png"/>
<link rel="icon" href="${at}/icon.png"/>
<style>@import url("${at}/style-import.css"); body { background-image: url("${at}/style-url.png"); }</style>
<script src="${at}/script.js"></script>
<script>fetch("${at}/inline-fetch"); new Image().src = "${at}/inline-image.png";</script>`;

/** Markup in a chapter's <body> that would fetch from `at` if a browser rendered it (well-formed XML). */
const hostileBody = (at: string): string => `
<img src="${at}/img.png" srcset="${at}/srcset.png 2x" alt=""/>
<img src="missing.png" onerror="fetch('${at}/onerror')" alt=""/>
<picture><source srcset="${at}/picture-source.png"/><img src="${at}/picture-img.png" alt=""/></picture>
<iframe src="${at}/iframe.html"></iframe>
<object data="${at}/object.svg" type="image/svg+xml"></object>
<embed src="${at}/embed.svg" type="image/svg+xml"/>
<video poster="${at}/poster.png" src="${at}/video.mp4" autoplay="autoplay" preload="auto"></video>
<audio src="${at}/audio.mp3" autoplay="autoplay" preload="auto"><source src="${at}/audio-source.mp3"/></audio>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10">
  <image href="${at}/svg-image.png" width="1" height="1"/><image xlink:href="${at}/svg-xlink-image.png" width="1" height="1"/>
  <use href="${at}/svg-use.svg#x"/>
</svg>
<div style="background-image: url('${at}/inline-style.png')"><a href="${at}/link.html">a link</a></div>
<form action="${at}/form" method="post"><input type="image" src="${at}/input-image.png" alt=""/></form>`;

const XHTML_ROOT =
  '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">';

/** A well-formed chapter: read as XML. External DTD, stylesheet processing instruction, a <base> on the attacker. */
const chapterA = (at: string, text: string[]): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<?xml-stylesheet href="${at}/pi.css" type="text/css"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "${at}/xhtml11.dtd">
${XHTML_ROOT}
<head><title>Stave One</title><base href="${at}/base/"/>${hostileHead(at)}</head>
<body onload="fetch('${at}/onload')"><h1>Stave One</h1>
${paragraphs(text)}
${hostileBody(at)}
</body></html>`;

/** External entities in the internal subset, one referenced in the text, and an XSLT processing instruction. */
const chapterB = (at: string, text: string[]): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<?xml-stylesheet href="${at}/pi.xsl" type="text/xsl"?>
<!DOCTYPE html [
  <!ENTITY % remote SYSTEM "${at}/parameter-entity.dtd">
  <!ENTITY external SYSTEM "${at}/general-entity.xml">
]>
${XHTML_ROOT}
<head><title>Stave One, continued</title>${hostileHead(at)}</head>
<body><h1>Continued</h1>
${paragraphs(text)}
<p>&external;</p>
${hostileBody(at)}
</body></html>`;

/**
 * A parameter entity reference on the attacker, which may stand for declarations no engine here
 * reads: core leaves this chapter as it is (no cues), and fetches nothing for it.
 */
const chapterD = (at: string): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html [
  <!ENTITY % remote SYSTEM "${at}/parameter-entity-reference.dtd">
  %remote;
  <!ENTITY aside "An aside">
]>
${XHTML_ROOT}
<head><title>Stave One, aside</title>${hostileHead(at)}</head>
<body><h1>&aside;</h1>
<p>&aside;, which this tool leaves as it is.</p>
${hostileBody(at)}
</body></html>`;

/** Not well-formed (unclosed elements, unquoted attributes): read as HTML. */
const chapterC = (at: string, text: string[]): string =>
  `<!DOCTYPE html>
<html lang="en"><head><title>Stave One, the end</title>${hostileHead(at)}
<body><h1>The end</h1>
${text.map((line) => `<p>${sentence(line)}`).join('\n')}
<img src=${at}/c-img.png><br>
<iframe src=${at}/c-iframe.html></iframe>
<script>fetch("${at}/c-inline-fetch")</script>
<svg><image href=${at}/c-svg-image.png /></svg>
</html>`;

const HOSTILE_CSS = (at: string): string => `@import url("${at}/css-import.css");
@font-face { font-family: hostile; src: url("${at}/font.woff2"); }
body { background: url("${at}/css-url.png"); font-family: hostile; }`;

/**
 * A book whose every part points at `at`: container.xml and the package document with external
 * DTDs and stylesheet processing instructions, markup in the title and author, manifest items on
 * the attacker, a CSS file with @import and url(), and four chapters (well-formed XML, XML with
 * external entities, HTML, and XML with a parameter entity reference) full of remote resources
 * and scripts. The first three hold the clip's sentences, so the clip's transcript aligns with
 * them; the fourth is left as it is.
 */
function hostileBook(at: string, text: string[]): Uint8Array {
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<?xml-stylesheet href="${at}/opf-pi.css" type="text/css"?>
<!DOCTYPE package SYSTEM "${at}/opf.dtd">
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:00000000-0000-4000-8000-00000000beef</dc:identifier>
<dc:title>A Hostile Carol &lt;img src="${at}/title.png" onerror="fetch('${at}/title-onerror')"&gt;</dc:title>
<dc:creator>&lt;script src="${at}/creator.js"&gt;&lt;/script&gt;Charles Dickens</dc:creator>
<dc:language>en</dc:language>
<meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>
<link rel="record" href="${at}/record.xml" media-type="application/xml"/>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="a" href="a.xhtml" media-type="application/xhtml+xml" properties="remote-resources scripted svg"/>
<item id="b" href="b.xhtml" media-type="application/xhtml+xml" properties="remote-resources scripted svg"/>
<item id="c" href="c.xhtml" media-type="application/xhtml+xml" properties="remote-resources scripted svg"/>
<item id="d" href="d.xhtml" media-type="application/xhtml+xml" properties="remote-resources scripted svg"/>
<item id="css" href="hostile.css" media-type="text/css" properties="remote-resources"/>
<item id="remote-css" href="${at}/manifest.css" media-type="text/css"/>
<item id="remote-audio" href="${at}/manifest.mp3" media-type="audio/mpeg"/>
<item id="remote-image" href="${at}/manifest.png" media-type="image/png"/>
</manifest>
<spine><itemref idref="a"/><itemref idref="b"/><itemref idref="c"/><itemref idref="d"/></spine>
</package>`;
  const container = `<?xml version="1.0"?>
<?xml-stylesheet href="${at}/container-pi.css" type="text/css"?>
<!DOCTYPE container SYSTEM "${at}/container.dtd">
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const third = Math.ceil(text.length / 3);
  return buildEpub({
    chapters: [
      { id: 'a', title: 'Stave One', body: '', raw: chapterA(at, text.slice(0, third)) },
      { id: 'b', title: 'Continued', body: '', raw: chapterB(at, text.slice(third, 2 * third)) },
      { id: 'c', title: 'The end', body: '', raw: chapterC(at, text.slice(2 * third)) },
      { id: 'd', title: 'Aside', body: '', raw: chapterD(at) },
    ],
    toc: [
      { title: 'Stave One', href: 'a.xhtml' },
      { title: 'Continued', href: 'b.xhtml' },
      { title: 'The end', href: 'c.xhtml' },
      { title: 'Aside', href: 'd.xhtml' },
      { title: 'Elsewhere', href: `${at}/toc.html` },
    ],
    resources: [{ href: 'hostile.css', mediaType: 'text/css', data: HOSTILE_CSS(at) }],
    rawOpf: opf,
    extraEntries: { 'META-INF/container.xml': container },
  });
}

/**
 * What Chromium and Firefox both fetch from `at` when they render chapter A as a page (Chromium
 * also follows the refresh, the prefetch and the onload handler). base/ is the <base> at work.
 */
const CHAPTER_A_REACHES = [
  '/pi.css',
  '/link.css',
  '/base/hostile.css',
  '/style-import.css',
  '/style-url.png',
  '/preload.png',
  '/script.js',
  '/inline-fetch',
  '/inline-image.png',
  '/img.png',
  '/base/missing.png',
  '/picture-source.png',
  '/iframe.html',
  '/object.svg',
  '/embed.svg',
  '/video.mp4',
  '/poster.png',
  '/audio.mp3',
  '/svg-image.png',
  '/svg-xlink-image.png',
  '/inline-style.png',
  '/input-image.png',
];

// --- The tests ------------------------------------------------------------------------------

describe.each(ENGINES)('privacy in %s', (name, engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await engine.launch();
  });
  afterAll(() => browser.close());

  it('needs nothing from the network once the engine is ready: the server refuses everything from then on, and the book is still made', async () => {
    const at = await site();
    const run = await open(browser);
    const { page } = run;
    // The server refuses everything from the moment the page says the engine is ready.
    await run.context.addInitScript(announceReady, READY);
    try {
      await page.goto(`${at.origin}${BASE}`);
      await page.setInputFiles('#book', book);
      await page.setInputFiles('#audio', clip);
      const started = performance.now();
      await page.click('#start');
      expect(await finished(page)).toBeNull();
      // The page said "ready" once, as the contract says; that request is the line between before and after.
      expect(at.seen.filter((request) => request.url === READY)).toHaveLength(1);
      const ready = run.requests.findIndex((request) => request.url === `${at.origin}${READY}`);
      expect(ready).toBeGreaterThan(0);
      const seconds = (performance.now() - started) / 1000;
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
      const epub = await readFile((await download.path())!);
      // The engine listened (with the server refusing), and the book is an EPUB.
      const heard = JSON.parse((await page.evaluate(() => document.body.dataset['transcripts']))!) as Transcript[];
      expect(heard[0]!.segments.length).toBeGreaterThan(0);
      expect(epub.subarray(30, 58).toString('latin1')).toBe('mimetypeapplication/epub+zip');

      // After "ready": not one request, to the site or anywhere else.
      const late = at.seen.filter((request) => request.refused && request.url !== READY);
      const lateAsked = run.requests.slice(ready + 1).filter((request) => !offNetwork(request.url, at.origin));
      expect(late).toEqual([]);
      expect(lateAsked).toEqual([]);

      // Before: plain GETs of the site's own files, the engine and the model among them.
      const early = at.seen.filter((request) => !request.refused);
      expect(early.filter((request) => request.method !== 'GET' || request.body > 0 || !request.served || request.url.includes('?') || !request.url.startsWith(BASE))).toEqual([]);
      expect(early.some((request) => request.url.startsWith(`${BASE}engine/`))).toBe(true);
      expect(early.some((request) => request.url.startsWith(`${BASE}models/`))).toBe(true);
      const earlyAsked = run.requests.slice(0, ready);
      expect(earlyAsked.filter((request) => !offNetwork(request.url, at.origin) && !request.url.startsWith(`${at.origin}${BASE}`))).toEqual([]);
      expect(earlyAsked.filter((request) => request.method !== 'GET' || request.body !== null)).toEqual([]);

      expect(run.sockets).toEqual([]);
      // No service worker either: a <meta> policy would not reach one.
      expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
      expect(await violations(page)).toEqual([]);
      expect(run.errors).toEqual([]);
      await summary(
        `${name}: privacy: ${early.length} requests before the engine was ready, all GETs of the site's files; ` +
          `${late.length} to the site and ${lateAsked.length} anywhere after it, while the server refused everything; book made in ${seconds.toFixed(1)} s`,
      );
    } finally {
      await run.context.close();
      await at.close();
    }
  });

  it("blocks every way to another host, from the page and from a blob: worker like the engine's, by the page's policy", async () => {
    const evil = await attacker();
    const canary = await attacker();
    const real = await site();
    const control = await site({ withoutCsp: true });
    const run = await open(browser);
    const bare = await open(browser);
    try {
      await run.page.goto(`${real.origin}${BASE}`);
      await run.page.waitForSelector('#start', { state: 'attached' });
      const blocked = await run.page.evaluate(probe, evil.origin);
      expect(blocked).toEqual({ page: every(PAGE_WAYS, 'blocked'), worker: every(WORKER_WAYS, 'blocked') });
      // Blocked by the policy: the page reports a violation of the directive for each kind.
      const directives = new Set((await violations(run.page))!.map((violation) => violation.directive.replace(/-(elem|attr)$/, '')));
      expect([...directives].sort()).toEqual(['connect-src', 'img-src', 'script-src', 'style-src']);

      // The same tries from the same page without its policy all get through to an attacker
      // just like the first: so the tries are real, and nothing but the policy stopped them.
      await bare.page.goto(`${control.origin}${BASE}`);
      await bare.page.waitForSelector('#start', { state: 'attached' });
      const reached = await bare.page.evaluate(probe, canary.origin);
      expect(reached).toEqual({ page: every(PAGE_WAYS, 'reached'), worker: every(WORKER_WAYS, 'reached') });
      expect([...new Set(canary.hits)].sort()).toEqual(ALL_HITS);

      // And the first attacker, checked last: not a request, not even a connection.
      expect(evil.hits).toEqual([]);
      expect(evil.connections()).toBe(0);
      expect(real.seen.filter((request) => request.method !== 'GET' || request.body > 0 || !request.served)).toEqual([]);
      // What Playwright's events show of the tries (the other tests count on them for other hosts).
      const shown = (requests: Asked[], origin: string): number => requests.filter((request) => request.url.startsWith(origin)).length;
      const unseen = ALL_HITS.filter((hit) => !bare.requests.some((request) => request.url === `${canary.origin}${hit.split(' ')[1]!}`));
      await summary(
        `${name}: privacy: the page's policy blocked all ${PAGE_WAYS.length} ways from the page and ${WORKER_WAYS.length} from a blob: worker ` +
          `(Playwright's request events showed ${shown(run.requests, evil.origin)} of the blocked tries); without it all reached the attacker ` +
          `(${canary.hits.length} requests; the request events missed ${unseen.join(', ') || 'none'}; websocket events showed ${bare.sockets.length})`,
      );
    } finally {
      await run.context.close();
      await bare.context.close();
      await Promise.all([evil.close(), canary.close(), real.close(), control.close()]);
    }
  });

  it('makes no request at all for a book written to reach a server in every way a book can', async () => {
    const evil = await attacker();
    const canary = await attacker();
    const at = await site();
    const control = await site({ withoutCsp: true });
    const run = await open(browser);
    const bare = await open(browser);
    try {
      const transcript = JSON.parse(await readFile(reference, 'utf8')) as Transcript;
      const text = transcript.segments.map((segment) => segment.text);
      const { page } = run;
      await page.goto(`${at.origin}${BASE}`);
      await page.setInputFiles('#book', { name: 'hostile.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(hostileBook(`${evil.origin}/book`, text)) });
      await page.setInputFiles('#audio', clip);
      await page.setInputFiles('#transcripts', reference);
      await page.click('#start');
      expect(await finished(page, 60_000)).toBeNull();
      // Chapters A to C were read: each one's sentences were matched to the audio. Chapter D,
      // with its parameter entity reference, was left as it is.
      const cue = JSON.parse((await page.evaluate(() => document.body.dataset['cue']))!) as { cues: Array<{ section: number }> };
      expect([...new Set(cue.cues.map((entry) => entry.section))].sort()).toEqual([0, 1, 2]);
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
      expect((await readFile((await download.path())!)).subarray(30, 58).toString('latin1')).toBe('mimetypeapplication/epub+zip');
      // Chromium applies the page's policy to the documents the site parses the chapters into,
      // and reports chapter A's <base> on the attacker as a base-uri violation: a base URL
      // refused, not a request. Nothing else may be reported.
      const reported = (await violations(page))!;
      expect(reported.filter((violation) => violation.directive !== 'base-uri' || violation.uri !== `${evil.origin}/book/base/`)).toEqual([]);
      expect(run.errors).toEqual([]);
      onlyTheSite(at, run);

      // The same chapter opened as a page (without the site's policy) does reach a server.
      await bare.page.goto(`${control.origin}${BASE}`);
      await bare.page.evaluate((xhtml) => {
        const frame = document.createElement('iframe');
        frame.src = URL.createObjectURL(new Blob([xhtml], { type: 'application/xhtml+xml' }));
        document.body.append(frame);
      }, chapterA(`${canary.origin}/book`, text.slice(0, 3)));
      const missing = (): string[] => CHAPTER_A_REACHES.filter((path) => !canary.hits.includes(`GET /book${path}`));
      await expect.poll(missing, { timeout: 30_000 }).toEqual([]);

      expect(evil.hits).toEqual([]);
      expect(evil.connections()).toBe(0);
      await summary(
        `${name}: privacy: a hostile book (its chapter, opened as a page, made ${canary.hits.length} requests to a server) was made with cues in chapters A to C (D, with a parameter entity, left as it is), ` +
          `and nothing was sent: ${evil.hits.length} requests, ${evil.connections()} connections to that server; ${reported.length} base-uri violations reported`,
      );
    } finally {
      await run.context.close();
      await bare.context.close();
      await Promise.all([evil.close(), canary.close(), at.close(), control.close()]);
    }
  });

  it('stops: "stopped", the worker is gone, no staged book or its lock is left, and the next run makes the book', async () => {
    const at = await site();
    const run = await open(browser);
    const { page } = run;
    try {
      await page.goto(`${at.origin}${BASE}`);
      await page.setInputFiles('#book', book);
      await page.setInputFiles('#audio', long);
      await page.click('#start');
      await page.waitForFunction(() => document.body.dataset['engine'] === 'ready' || document.body.dataset['error'], undefined, { timeout: 120_000 });
      expect(await page.evaluate(() => document.body.dataset['error'] ?? null)).toBeNull();
      // Under way: the engine is listening in its worker, and the book's lock is held. Its file is
      // not made until listening is over (Chromium drops a file left unwritten for ten minutes in
      // a private window).
      await expect.poll(() => page.workers().length).toBe(1);
      const worker = page.workers()[0]!;
      expect(await stagedLocks(page)).toEqual([expect.stringMatching(/^book-.+\.epub$/)]);
      expect(await stagedBooks(page)).toEqual([]);
      const gone = worker.waitForEvent('close', { timeout: 10_000 });
      gone.catch(() => undefined); // awaited below; this only keeps an earlier failure from leaving it unhandled
      await page.click('#stop');
      expect(await finished(page, 10_000)).toBe('stopped');
      expect(await page.evaluate(() => document.body.dataset['done'] ?? null)).toBeNull();
      await gone;
      expect(page.workers()).toEqual([]);
      await expect.poll(() => stagedBooks(page), { timeout: 10_000 }).toEqual([]);
      await expect.poll(() => stagedLocks(page), { timeout: 10_000 }).toEqual([]);

      // Again, on the clip: a new engine starts, listens and the book is made.
      await page.setInputFiles('#audio', clip);
      await page.click('#start');
      await page.waitForFunction(() => !document.body.dataset['error']);
      expect(await finished(page)).toBeNull();
      const heard = JSON.parse((await page.evaluate(() => document.body.dataset['transcripts']))!) as Transcript[];
      expect(heard[0]!.segments.length).toBeGreaterThan(0);
      expect(await violations(page)).toEqual([]);
      expect(run.errors).toEqual([]);
      onlyTheSite(at, run);
      await summary(`${name}: privacy: Stop while listening to the first stave (30 min): "stopped", worker closed, no staged book or lock left; the next run made the book`);
    } finally {
      await run.context.close();
      await at.close();
    }
  });
});
