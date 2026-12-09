// Fetches foliate-js (the e-book library used by the Foliate reader, MIT) at a pinned
// commit into the cache, checked by SHA-256. It is used only to play the sample book for the
// README renders; nothing from it is committed or shipped.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const FOLIATE_COMMIT = '78914aef4466eb960965702401634c2cb348e9b1';
const SHA256 = '4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38';
const URL_ = `https://codeload.github.com/johnfactotum/foliate-js/tar.gz/${FOLIATE_COMMIT}`;

/** The folder holding view.js and the rest of foliate-js. */
export async function ensureFoliate() {
  const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'epub3-narration');
  const dir = join(cache, `foliate-js-${FOLIATE_COMMIT}`);
  if (existsSync(join(dir, 'view.js'))) return dir;
  console.error('foliate: downloading foliate-js (once)');
  const response = await fetch(URL_);
  if (!response.ok) throw new Error(`foliate-js download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== SHA256) throw new Error(`foliate-js has SHA-256 ${got}, expected ${SHA256}`);
  mkdirSync(cache, { recursive: true });
  const part = `${dir}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part);
  const tarball = join(part, 'foliate.tar.gz');
  writeFileSync(tarball, bytes);
  execFileSync('tar', ['-xzf', tarball, '-C', part, '--strip-components=1']);
  rmSync(tarball);
  renameSync(part, dir);
  return dir;
}
