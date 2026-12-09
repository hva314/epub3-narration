import { defineConfig } from 'vitest/config';
import { projectConfig } from '../../test/vitest.shared.ts';

export default defineConfig(projectConfig('test-epub', 'node'));
