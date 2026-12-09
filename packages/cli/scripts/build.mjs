// Bundles the CLI and the core package into dist/cli.js. The runtime dependencies (jsdom, fflate
// and the native sherpa-onnx addon) stay external and load from node_modules.
import { build } from 'esbuild';

await build({
  entryPoints: [new URL('../src/main.ts', import.meta.url).pathname],
  outfile: new URL('../dist/cli.js', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['jsdom', 'fflate', 'sherpa-onnx-node'],
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
});
