import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES, findViolations } from './check-repo.mjs';

const file = (path, size = 10) => ({ path, size });

describe('findViolations', () => {
  it('accepts ordinary source files and .env.example', () => {
    expect(findViolations([file('src/index.ts'), file('apps/mobile/.env.example'), file('README.md')])).toEqual([]);
  });

  it.each([
    'apps/mobile/android/app/release.keystore',
    'upload.JKS',
    'certs/dist.p12',
    'AuthKey.p8',
    'server.pem',
    'private.key',
    'ios/app.mobileprovision',
  ])('rejects signing material: %s', (path) => {
    expect(findViolations([file(path)])).toEqual([{ path, reason: 'signing key or certificate' }]);
  });

  it.each(['.env', 'apps/mobile/.env', '.env.local', '.env.production'])('rejects env file %s', (path) => {
    expect(findViolations([file(path)])).toEqual([
      { path, reason: 'environment file (only .env.example may be committed)' },
    ]);
  });

  it.each(['android/app/google-services.json', 'ios/GoogleService-Info.plist', 'credentials.json'])(
    'rejects credentials file %s',
    (path) => {
      expect(findViolations([file(path)])).toEqual([{ path, reason: 'credentials file' }]);
    },
  );

  it('does not flag look-alike names', () => {
    expect(findViolations([file('keystore-notes.md'), file('src/env.ts'), file('docs/keys.txt')])).toEqual([]);
  });

  it('allows a file of exactly the size limit and rejects one byte more', () => {
    expect(findViolations([file('fixtures/a.epub', MAX_FILE_BYTES)])).toEqual([]);
    expect(findViolations([file('fixtures/b.epub', MAX_FILE_BYTES + 1)])).toEqual([
      { path: 'fixtures/b.epub', reason: `larger than 5 MB (${MAX_FILE_BYTES + 1} bytes)` },
    ]);
  });

  it('reports both problems for a large key file', () => {
    expect(findViolations([file('big.jks', MAX_FILE_BYTES + 1)]).map((v) => v.reason)).toEqual([
      'signing key or certificate',
      `larger than 5 MB (${MAX_FILE_BYTES + 1} bytes)`,
    ]);
  });
});
