#!/usr/bin/env node
// Runs the built CLI (dist/cli.js, made by `pnpm build`).
import { existsSync } from 'node:fs';

const built = new URL('../dist/cli.js', import.meta.url);
if (!existsSync(built)) {
  process.stderr.write('epub3-narration is not built yet: run `pnpm install && pnpm build` in the repository first.\n');
  process.exit(1);
}
const { main } = await import(built.href);
process.exitCode = await main(process.argv.slice(2));
