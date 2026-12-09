import { defineConfig } from 'vitest/config';
import { projectConfig } from '../../test/vitest.shared.ts';

const base = projectConfig('cli', 'jsdom');
export default defineConfig({ ...base, test: { ...base.test, include: ['test/**/*.test.ts', 'test/**/*.test.mjs'] } });
