import { fileURLToPath } from 'node:url';
import type { ViteUserConfig } from 'vitest/config';

const setup = fileURLToPath(new URL('./setup.ts', import.meta.url));

/** Common per-project settings: random order, isolated, network blocked. */
export function projectConfig(name: string, environment: 'node' | 'jsdom' = 'node'): ViteUserConfig {
  return {
    test: {
      name,
      environment,
      include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
      setupFiles: [setup],
      sequence: { shuffle: true },
      restoreMocks: true,
      unstubGlobals: true,
    },
  };
}
