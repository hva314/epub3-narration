import { defineConfig } from 'vitest/config';

// The browser tests (scripts/e2e-web.sh): they need the built site, the engine and a sample
// clip, so they are not part of the unit test projects.
export default defineConfig({
  test: {
    name: 'web-e2e',
    root: import.meta.dirname,
    include: ['e2e/**/*.e2e.ts'],
    environment: 'node',
    testTimeout: 300_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
