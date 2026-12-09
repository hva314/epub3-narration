#!/usr/bin/env bash
# The website's speech engine end to end, in real browsers: a 30-second cut of the sample
# audiobook goes through the built site in Chromium and Firefox (Playwright), and each browser's
# transcript is compared with the CLI's transcript of the same cut. Also checks that the page
# and its worker request nothing but the site's own files.
# Needs ffmpeg, a built CLI (pnpm build), the engine from scripts/build-sherpa-wasm.sh, and
# Playwright's Chromium and Firefox (pnpm exec playwright install chromium firefox).
#   scripts/e2e-web.sh [work-dir]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
WORK="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/epub3-narration/e2e}"

bash "$HERE/sample.sh" "$WORK"
out="$WORK/web"
rm -rf "$out"
mkdir -p "$out"

# A cut on MP3 frame boundaries, without re-encoding, as a browser would get it from a user.
ffmpeg -nostdin -loglevel error -ss 60 -t 30 -i "$WORK/stave1-5min.mp3" -c copy "$out/clip.mp3"
node "$ROOT/packages/cli/bin/epub3-narration.mjs" transcribe "$out/clip.mp3" --lang en --threads 1 \
  --quiet -o "$out/clip.cli.json"

pnpm --dir "$ROOT/packages/web" build
status=0
E2E_WEB_CLIP="$out/clip.mp3" E2E_WEB_REFERENCE="$out/clip.cli.json" E2E_WEB_OUT="$out" \
  pnpm --dir "$ROOT" exec vitest run --config packages/web/vitest.e2e.config.ts || status=$?
cat "$out/summary.txt" 2>/dev/null || true
exit "$status"
