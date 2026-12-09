// Shared Vitest setup for every package: tests must never touch the network or
// depend on the machine's time zone.
import { beforeAll } from 'vitest';

process.env.TZ = 'UTC';

beforeAll(() => {
  const blocked = (what: string) => () => {
    throw new Error(`${what} is blocked in unit tests; inject a fake instead.`);
  };
  globalThis.fetch = blocked('fetch') as typeof fetch;
  if ('XMLHttpRequest' in globalThis) {
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = blocked('XMLHttpRequest');
  }
});
