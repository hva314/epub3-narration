#!/usr/bin/env bash
# The website end to end, in real browsers: the sample book and a 30-second cut of its audiobook
# go through the built site in Chromium and Firefox (Playwright). From the CLI's transcript the
# site must make the CLI's book byte for byte; listening itself, its words must be the CLI's and
# its book must pass the CLI's checks. Also checks that the page and its worker request nothing
# but the site's own files, and the privacy promise (packages/web/e2e/privacy.e2e.ts): nothing
# leaves the browser once the engine is ready, the page's policy blocks other hosts, a hostile
# book reaches no one, and Stop leaves nothing behind (on the whole first stave).
# Needs ffmpeg, a built CLI (pnpm build), the engine from scripts/build-sherpa-wasm.sh, and
# Playwright's Chromium and Firefox (pnpm exec playwright install chromium firefox).
#   scripts/e2e-web.sh [work-dir]          (E2E_WEB_DIST=<dir> builds the site there)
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

# The CLI's book from that transcript, with a fixed date: the site must make the same bytes.
modified=2026-01-01T00:00:00Z
node "$ROOT/packages/cli/bin/epub3-narration.mjs" make "$WORK/carol.epub" --audio "$out/clip.mp3" \
  --transcript "$out/clip.cli.json" --modified "$modified" --quiet -o "$out/clip.cli.epub"

# The site, built into E2E_WEB_DIST when set (so several builds can be tested side by side).
dist="${E2E_WEB_DIST:-$ROOT/packages/web/dist}"
pnpm --dir "$ROOT/packages/web" build --outDir "$dist" --emptyOutDir
status=0
E2E_WEB_DIST="$dist" E2E_WEB_CLIP="$out/clip.mp3" E2E_WEB_REFERENCE="$out/clip.cli.json" E2E_WEB_BOOK="$WORK/carol.epub" \
  E2E_WEB_BOOK_REFERENCE="$out/clip.cli.epub" E2E_WEB_MODIFIED="$modified" E2E_WEB_OUT="$out" \
  E2E_WEB_LONG="$WORK/stave1.mp3" \
  pnpm --dir "$ROOT" exec vitest run --config packages/web/vitest.e2e.config.ts || status=$?
cat "$out/summary.txt" 2>/dev/null || true
exit "$status"
