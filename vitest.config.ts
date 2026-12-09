import { defineConfig } from 'vitest/config';

// One root config: every package with its own vitest.config.ts is a project, plus the repo
// scripts. Coverage thresholds are per package.
export default defineConfig({
  test: {
    projects: ['packages/*/vitest.config.ts', 'scripts/vitest.config.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.d.ts', '**/index.ts', 'packages/test-epub/**'],
      reporter: ['text-summary', 'html', 'lcov'],
      thresholds: {
        'packages/core/src/**': { lines: 90, branches: 85 },
      },
    },
  },
});
