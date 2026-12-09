#!/usr/bin/env bash
# Checks EPUB files with EPUBCheck, on this machine only: the books are never uploaded. The one
# network access is the first run's download of a pinned EPUBCheck release from its GitHub
# releases page; the zip is checked against its SHA-256 before it is unpacked, then kept in
# ~/.cache/epub3-narration/epubcheck-<version>/ (outside git: the jars are too large to commit).
# Needs Java 11 or later (java on PATH, or JAVA_HOME).
#   scripts/epubcheck.sh <file.epub> [more.epub ...]
# Prints each file's messages counted by severity and by message ID. Exits 1 when a file has an
# error or a fatal error, or EPUBCheck could not check it.
set -euo pipefail

VERSION=5.4.0
SHA256=33350c61038e71dfb3d45a76aed04bf5481e6d5500cb780f6e98db8bbd15a28c
URL="https://github.com/w3c/epubcheck/releases/download/v${VERSION}/epubcheck-${VERSION}.zip"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/epub3-narration/epubcheck-${VERSION}"

if [[ $# -eq 0 ]]; then
  echo "usage: scripts/epubcheck.sh <file.epub> [more.epub ...]" >&2
  exit 2
fi

if [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/java" ]]; then
  JAVA="$JAVA_HOME/bin/java"
elif command -v java >/dev/null 2>&1; then
  JAVA="$(command -v java)"
else
  echo "epubcheck: no Java found: install Java 11 or later, or set JAVA_HOME" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

install_epubcheck() {
  local tmp="$work/download"
  mkdir "$tmp"
  echo "epubcheck: downloading EPUBCheck ${VERSION} (once)" >&2
  curl -fsSL --proto '=https' --tlsv1.2 --retry 2 -o "$tmp/epubcheck.zip" "$URL"
  local got
  got="$(sha256sum "$tmp/epubcheck.zip" | cut -d' ' -f1)"
  if [[ "$got" != "$SHA256" ]]; then
    echo "epubcheck: the download has SHA-256 $got, expected $SHA256; not using it" >&2
    return 1
  fi
  mkdir -p "$tmp/unpacked" "$(dirname "$CACHE")"
  unzip -q "$tmp/epubcheck.zip" -d "$tmp/unpacked"
  # the jar needs its lib/ folder next to it
  rm -rf "$CACHE.part" "$CACHE"
  mv "$tmp/unpacked/epubcheck-${VERSION}" "$CACHE.part"
  mv "$CACHE.part" "$CACHE"
}

[[ -f "$CACHE/epubcheck.jar" ]] || install_epubcheck

failed=0
for file in "$@"; do
  if [[ ! -f "$file" ]]; then
    echo "epubcheck: no such file: $file" >&2
    failed=1
    continue
  fi
  out="$work/report.json"
  err="$work/stderr.txt"
  # EPUBCheck exits 1 when it finds errors: the summary below decides.
  status=0
  "$JAVA" -jar "$CACHE/epubcheck.jar" --json - "$file" >"$out" 2>"$err" || status=$?
  summary=0
  node --input-type=module - "$out" "$file" "$status" <<'JS' || summary=$?
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const [json, file, status] = process.argv.slice(2);
let report;
try {
  report = JSON.parse(readFileSync(json, 'utf8'));
} catch {
  console.error(`${basename(file)}: EPUBCheck gave no report (exit ${status})`);
  process.exit(2);
}
const ORDER = ['FATAL', 'ERROR', 'WARNING', 'USAGE', 'INFO'];
const rank = (severity) => (ORDER.includes(severity) ? ORDER.indexOf(severity) : ORDER.length);
// EPUBCheck reports a message once with every place it occurs.
const bySeverity = new Map();
const byId = new Map();
for (const m of report.messages ?? []) {
  bySeverity.set(m.severity, (bySeverity.get(m.severity) ?? 0) + 1);
  const key = `${m.severity} ${m.ID}`;
  const seen = byId.get(key) ?? { count: 0, places: 0, message: m.message, at: m.locations?.[0] };
  seen.count += 1;
  seen.places += Math.max(1, m.locations?.length ?? 0);
  byId.set(key, seen);
}
const counts = [...bySeverity].sort((a, b) => rank(a[0]) - rank(b[0]));
console.log(
  `${basename(file)}: EPUBCheck ${report.checker?.checkerVersion ?? '?'}: ` +
    (counts.length ? counts.map(([severity, n]) => `${n} ${severity}`).join(', ') : 'no messages'),
);
const ids = [...byId].sort((a, b) => rank(a[0].split(' ')[0]) - rank(b[0].split(' ')[0]) || a[0].localeCompare(b[0]));
for (const [key, { count, places, message, at }] of ids) {
  const where = at?.path ? `, first at ${at.path}${at.line > 0 ? `:${at.line}` : ''}` : '';
  const text = message.length > 240 ? `${message.slice(0, 240)}…` : message;
  console.log(`  ${key} x${count} (${places} ${places === 1 ? 'place' : 'places'}${where}): ${text}`);
}
process.exit((bySeverity.get('FATAL') ?? 0) + (bySeverity.get('ERROR') ?? 0) > 0 ? 1 : 0);
JS
  if [[ $summary -ne 0 ]]; then failed=1; fi
  if [[ $summary -eq 2 && -s "$err" ]]; then sed 's/^/  /' "$err" >&2; fi
done
exit "$failed"
