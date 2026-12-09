#!/usr/bin/env bash
# Downloads the public-domain sample used by the end-to-end check and the README renders:
#   - "A Christmas Carol" by Charles Dickens, EPUB 3 from Project Gutenberg (eBook #46);
#   - the matching LibriVox recording read by W. Blaine Dowler (version 10), Stave 1 only.
# Both are public domain in the United States. Every file is checked against its SHA-256; a
# mismatch means the upstream file changed, so the pin needs updating (never used unchecked).
#   scripts/sample.sh <dir>
# Writes <dir>/carol.epub, <dir>/stave1.mp3 and <dir>/stave1-5min.mp3 (a 5-minute cut, made
# with ffmpeg). Files already present with the right hash are kept.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: scripts/sample.sh <dir>" >&2
  exit 2
fi
dir="$1"
mkdir -p "$dir"

fetch() {
  local name="$1" url="$2" sha="$3"
  local path="$dir/$name"
  if [[ -f "$path" ]] && [[ "$(sha256sum "$path" | cut -d' ' -f1)" == "$sha" ]]; then return; fi
  echo "sample: downloading $name" >&2
  curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$path.part" "$url"
  local got
  got="$(sha256sum "$path.part" | cut -d' ' -f1)"
  if [[ "$got" != "$sha" ]]; then
    rm -f "$path.part"
    echo "sample: $name has SHA-256 $got, expected $sha (the upstream file changed: update the pin)" >&2
    exit 1
  fi
  mv "$path.part" "$path"
}

fetch carol.epub \
  https://www.gutenberg.org/cache/epub/46/pg46-images-3.epub \
  8557960c8d5e62e23ebfeedacad8ad0a4ebf8d056c1ad37210b2a528c2a2d6cb
fetch stave1.mp3 \
  https://archive.org/download/christmascarol_10_1702_librivox/christmascarol10_01_dickens_64kb.mp3 \
  3c29c0aa6b0aa41e3e1df2d946543587600e64c43586be73e31bd17c948667de

# The cut drops chapters and tags, or players would show the full file's length.
if [[ ! -f "$dir/stave1-5min.mp3" ]]; then
  ffmpeg -nostdin -loglevel error -y -i "$dir/stave1.mp3" -t 300 -map 0:a -map_chapters -1 -map_metadata -1 -c copy "$dir/stave1-5min.mp3.part.mp3"
  mv "$dir/stave1-5min.mp3.part.mp3" "$dir/stave1-5min.mp3"
fi
echo "sample: ready in $dir" >&2
