import { defineConfig } from 'vitest/config';
import { projectConfig } from '../test/vitest.shared.ts';

const base = projectConfig('scripts');
export default defineConfig({ ...base, test: { ...base.test, include: ['**/*.test.mjs'] } });
