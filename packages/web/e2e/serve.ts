// The site's static server for the browser tests: dist/ under BASE, as GitHub Pages serves it,
// recording every request it gets. A test can have it refuse requests (everything from a moment
// on), or serve the page without its Content-Security-Policy (a control run, to show what the
// policy stops).
import { readFile, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

export const BASE = '/epub3-narration/';
const DIST = process.env['E2E_WEB_DIST'] ?? join(import.meta.dirname, '..', 'dist');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

export interface Seen {
  method: string;
  /** Path and query. */
  url: string;
  served: boolean;
  /** Bytes in the request's body. */
  body: number;
  /** It came while the server was refusing everything. */
  refused: boolean;
}

export interface ServeOptions {
  /** Asked with each request's path and query as it arrives: when it says true, the request is recorded and refused. */
  refusing?: (url: string) => boolean;
  /** Serves the page without its Content-Security-Policy <meta>. */
  withoutCsp?: boolean;
}

const CSP_META = /<meta http-equiv="Content-Security-Policy"[^>]*>/;

/** The page without its policy; throws when it has none, so a control run is never the real page by mistake. */
function stripCsp(html: string): string {
  if (!CSP_META.test(html)) throw new Error('the page has no Content-Security-Policy <meta> to take out');
  return html.replace(CSP_META, '');
}

/** Serves dist/ under BASE, as GitHub Pages would, and records every request it gets. */
export function serve(seen: Seen[], options: ServeOptions = {}): Promise<Server> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const asked = url.pathname + url.search;
    const record: Seen = { method: request.method ?? '', url: asked, served: false, body: 0, refused: options.refusing?.(asked) ?? false };
    seen.push(record);
    request.on('data', (chunk: Buffer) => (record.body += chunk.length));
    request.on('end', async () => {
      if (record.refused) {
        response.writeHead(503, { connection: 'close' }).end();
        return;
      }
      if (request.method !== 'GET' || record.body > 0 || !url.pathname.startsWith(BASE)) {
        response.writeHead(405).end();
        return;
      }
      const relative = normalize(decodeURIComponent(url.pathname.slice(BASE.length)) || 'index.html');
      if (relative.startsWith('..') || relative.includes(`${sep}..`)) {
        response.writeHead(404).end();
        return;
      }
      const path = join(DIST, relative.endsWith(sep) || relative === '.' ? 'index.html' : relative);
      let bytes: Buffer;
      try {
        if (!(await stat(path)).isFile()) throw new Error('not a file');
        bytes = await readFile(path);
      } catch {
        response.writeHead(404).end();
        return;
      }
      if (options.withoutCsp && extname(path) === '.html') bytes = Buffer.from(stripCsp(bytes.toString('utf8')));
      record.served = true;
      response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(bytes);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
