import { defineConfig } from 'vitest/config';
import { projectConfig } from '../../test/vitest.shared.ts';

// Unit tests of the page's pure parts; the browser tests run from vitest.browser.config.ts.
export default defineConfig(projectConfig('web'));
