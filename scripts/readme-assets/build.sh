#!/usr/bin/env bash
# Rebuilds the README's pictures in docs/img from the public-domain sample (scripts/sample.sh):
#   read-along.gif       the sample's first paragraph playing in foliate-js, a real reading engine
#   anatomy-{light,dark}.svg  how one sentence is wired up, with the sample's real values
#   terminal.svg         a real `make` run on the sample's 5-minute cut
# Playing the book also checks it: the engine must highlight each sentence in order.
# Needs ffmpeg, a built CLI (pnpm build) and Playwright's Chromium
# (pnpm exec playwright install chromium). Downloads the sample, the speech model and
# foliate-js once, all pinned by SHA-256.
#   scripts/readme-assets/build.sh [work-dir]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/epub3-narration/readme}"
IMG="$ROOT/docs/img"
COMMAND='epub3-narration make carol.epub --audio stave1-5min.mp3'
FIRST='Marley was dead'
LAST='Old Marley was as dead'

bash "$ROOT/scripts/sample.sh" "$WORK"

# Run `make` as the README shows it, in a folder of its own, so the output has no personal paths.
demo=/tmp/epub3-narration-demo
rm -rf "$demo"
mkdir -p "$demo" "$IMG"
cp "$WORK/carol.epub" "$WORK/stave1-5min.mp3" "$demo/"
(cd "$demo" && node "$ROOT/packages/cli/bin/epub3-narration.mjs" make carol.epub --audio stave1-5min.mp3) 2>&1 \
  | tee "$WORK/make.log"
book="$demo/carol (read-along).epub"

node "$HERE/terminal.mjs" "$COMMAND" "$WORK/make.log" "$IMG/terminal.svg"
node "$HERE/anatomy.mjs" "$book" "$FIRST" "$IMG"
node "$HERE/playback.mjs" "$book" "$FIRST" "$LAST" "$WORK/playback"
node "$HERE/gif.mjs" "$WORK/playback" "$IMG/read-along.gif" 1080

if grep -lF -e "$HOME" -e "$WORK" "$IMG"/*.svg; then
  echo "readme-assets: a picture above contains a local path" >&2
  exit 1
fi
du -ch "$IMG"/* | tail -1
echo "readme-assets: OK"
