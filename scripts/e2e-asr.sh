#!/usr/bin/env bash
# End to end with real speech recognition: the sample book plus a 5-minute cut of its
# audiobook through `epub3-narration make`, then checks on the result:
#   - the CLI's own zip/SMIL check passes (it runs on every file the CLI writes);
#   - at least MIN_CUES sentences got narration;
#   - EPUBCheck finds no error that the input book did not already have.
# Needs ffmpeg, Java 11+, and a built CLI (pnpm build). Downloads the sample, the English
# speech model and EPUBCheck on the first run, all pinned by SHA-256.
#   scripts/e2e-asr.sh [work-dir]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
WORK="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/epub3-narration/e2e}"
MIN_CUES=50

bash "$HERE/sample.sh" "$WORK"
out="$WORK/out"
rm -rf "$out"
mkdir -p "$out"

node "$ROOT/packages/cli/bin/epub3-narration.mjs" make "$WORK/carol.epub" \
  --audio "$WORK/stave1-5min.mp3" --modified 2026-01-01T00:00:00Z --verify \
  -o "$out/carol (read-along).epub" | tee "$out/make.log"

cues="$(sed -nE 's/^  ([0-9]+) cues, .*/\1/p' "$out/make.log" | tail -1)"
if [[ -z "$cues" || "$cues" -lt "$MIN_CUES" ]]; then
  echo "e2e-asr: only ${cues:-no} cues, expected at least $MIN_CUES" >&2
  exit 1
fi

errors() { grep -oE '^  (FATAL|ERROR) [A-Z]+-[0-9]+' "$1" | sort -u || true; }
bash "$HERE/epubcheck.sh" "$WORK/carol.epub" >"$out/input.epubcheck" || true
bash "$HERE/epubcheck.sh" "$out/carol (read-along).epub" >"$out/output.epubcheck" || true
cat "$out/output.epubcheck"
new="$(comm -13 <(errors "$out/input.epubcheck") <(errors "$out/output.epubcheck"))"
if [[ -n "$new" ]]; then
  echo "e2e-asr: EPUBCheck errors the input book did not have:" >&2
  echo "$new" >&2
  exit 1
fi
echo "e2e-asr: OK ($cues cues; no new EPUBCheck errors)"
