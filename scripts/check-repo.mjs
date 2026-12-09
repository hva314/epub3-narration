#!/usr/bin/env node
// Fails if the repo would publish something it must not: signing keys, env files,
// or large files (audio, models and EPUBs are downloaded, never committed). Checks tracked files plus untracked files git would add.
//   node scripts/check-repo.mjs
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

const FORBIDDEN_EXTENSIONS = ['.keystore', '.jks', '.p8', '.p12', '.pem', '.key', '.mobileprovision'];
const FORBIDDEN_NAMES = ['google-services.json', 'GoogleService-Info.plist', 'credentials.json'];

/**
 * @param {{ path: string, size: number }[]} files
 * @returns {{ path: string, reason: string }[]}
 */
export function findViolations(files) {
  const violations = [];
  for (const { path, size } of files) {
    const name = basename(path);
    const lower = name.toLowerCase();
    if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      violations.push({ path, reason: 'signing key or certificate' });
    } else if (FORBIDDEN_NAMES.includes(name)) {
      violations.push({ path, reason: 'credentials file' });
    } else if ((lower === '.env' || lower.startsWith('.env.')) && lower !== '.env.example') {
      violations.push({ path, reason: 'environment file (only .env.example may be committed)' });
    }
    if (size > MAX_FILE_BYTES) {
      violations.push({ path, reason: `larger than ${MAX_FILE_BYTES / 1024 / 1024} MB (${size} bytes)` });
    }
  }
  return violations;
}

function gitFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  });
  return [...new Set(out.split('\0').filter(Boolean))].flatMap((path) => {
    try {
      return [{ path, size: statSync(`${root}/${path}`).size }];
    } catch {
      return []; // deleted in the working tree
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = gitFiles(root);
  const violations = findViolations(files);
  if (violations.length > 0) {
    for (const v of violations) console.error(`check-repo: ${v.path}: ${v.reason}`);
    process.exit(1);
  }
  console.log(`check-repo: ${files.length} files OK`);
}
