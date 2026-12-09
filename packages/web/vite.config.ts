// The site is static and served from GitHub Pages under /epub3-narration/. The engine and model
// files are copied into public/ and checked against their pins first (assets.ts). Two plugins
// hold the privacy design in place:
// - The Content-Security-Policy is the first element of <head> in the built page. It allows
//   requests only to this site, scripts only from it (plus WebAssembly), and workers only from
//   blob: URLs, so no worker can be loaded by URL and no service worker can be registered: a
//   <meta> policy reaches neither (measured in the B0 spike), so the page must not have them.
// - Workers are bundled by esbuild into a string the page turns into a blob: worker itself, so
//   there is no fallback that loads a worker another way.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { defineConfig, type Plugin } from 'vite';
import { defaultAssetOptions, siteAssets } from './assets.ts';

export const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  'worker-src blob:',
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
        if (!/<head>/.test(html)) throw new Error('index.html has no <head>');
        return html.replace('<head>', `<head>\n    ${meta}`);
      },
    },
  };
}

const SUFFIX = '?blob-worker';

function blobWorkers(): Plugin {
  let minify = false;
  return {
    name: 'blob-workers',
    configResolved(config) {
      minify = config.command === 'build';
    },
    async load(id) {
      if (!id.endsWith(SUFFIX)) return null;
      const entry = id.slice(0, -SUFFIX.length);
      const result = await build({
        entryPoints: [entry],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
        write: false,
        minify,
        metafile: true,
        logLevel: 'silent',
      });
      for (const input of Object.keys(result.metafile.inputs)) this.addWatchFile(input);
      return `export default ${JSON.stringify(result.outputFiles[0]!.text)};`;
    },
  };
}

export default defineConfig({
  base: '/epub3-narration/',
  plugins: [siteAssets(defaultAssetOptions(fileURLToPath(new URL('public', import.meta.url)))), contentSecurityPolicy(), blobWorkers()],
  build: {
    target: 'es2022',
    sourcemap: false,
    modulePreload: { polyfill: false },
    // Two pages: the converter, and the third-party notices.
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL('index.html', import.meta.url)),
        notices: fileURLToPath(new URL('notices.html', import.meta.url)),
      },
    },
  },
});
