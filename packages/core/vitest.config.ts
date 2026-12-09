import { defineConfig } from 'vitest/config';
import { projectConfig } from '../../test/vitest.shared.ts';

// jsdom for the overlay builder's DOM work; the aligner tests are pure and run there too.
export default defineConfig(projectConfig('core', 'jsdom'));
