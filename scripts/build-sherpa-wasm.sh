#!/usr/bin/env bash
# Builds the speech engine the website runs: sherpa-onnx's vad-asr WebAssembly target, without
# a bundled model (the page's worker writes the pinned model files into the WASM file system at
# run time), with FS exported and a small initial heap that can grow. sherpa-onnx and emsdk are
# pinned by commit; sherpa-onnx's CMake fetches a prebuilt onnxruntime static library and its
# other dependencies by URL with a SHA-256 each, so only sherpa-onnx itself is compiled.
#   scripts/build-sherpa-wasm.sh [work-dir]
#   → <work-dir>/out/: sherpa-onnx-{asr,vad}.js, sherpa-onnx-wasm-main-vad-asr.{js,wasm}
# The site build (packages/web) copies them from $XDG_CACHE_HOME/epub3-narration/wasm-build/out,
# or from $EPUB3_NARRATION_WASM.
set -euo pipefail
SHERPA_TAG=v2.0.4
SHERPA_COMMIT=4d40f91e0ddedf4bc7937aee5a2ca5862785a745
EMSDK_COMMIT=2c80083f8681c68a48b4a298348d0076230da33f
EMSDK_VERSION=4.0.23
WORK="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/epub3-narration/wasm-build}"
mkdir -p "$WORK"
cd "$WORK"

if [[ ! -d emsdk ]]; then git clone --quiet https://github.com/emscripten-core/emsdk.git; fi
( cd emsdk && git fetch --quiet origin && git checkout --quiet "$EMSDK_COMMIT" \
  && ./emsdk install "$EMSDK_VERSION" >/dev/null && ./emsdk activate "$EMSDK_VERSION" >/dev/null )
# shellcheck disable=SC1091
source emsdk/emsdk_env.sh >/dev/null 2>&1
emcc --version | head -1

if [[ ! -d sherpa-onnx ]]; then
  git clone --quiet --depth 1 --branch "$SHERPA_TAG" https://github.com/k2-fsa/sherpa-onnx.git
fi
cd sherpa-onnx
if [[ "$(git rev-parse HEAD)" != "$SHERPA_COMMIT" ]]; then
  echo "sherpa-onnx is at $(git rev-parse HEAD), not the pinned $SHERPA_COMMIT ($SHERPA_TAG); remove $WORK/sherpa-onnx and run again" >&2
  exit 1
fi
git checkout --quiet -- wasm/vad-asr/CMakeLists.txt
python3 - wasm/vad-asr/CMakeLists.txt <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
s = re.sub(r'if\(NOT EXISTS "\$\{CMAKE_CURRENT_SOURCE_DIR\}/assets/silero_vad.onnx".*?endif\(\)\n', '', s, flags=re.S)
s = s.replace('-s INITIAL_MEMORY=512MB', '-s INITIAL_MEMORY=64MB')
s = s.replace('string(APPEND MY_FLAGS "--preload-file ${CMAKE_CURRENT_SOURCE_DIR}/assets@. ")\n', '')
s = s.replace("'HEAPF64']", "'HEAPF64','FS']")
s = '\n'.join(l for l in s.split('\n') if 'sherpa-onnx-wasm-main-vad-asr.data' not in l)
assert '--preload-file' not in s and 'INITIAL_MEMORY=64MB' in s and "'FS'" in s and '.data' not in s
open(p, 'w').write(s)
PY
./build-wasm-simd-vad-asr.sh
mkdir -p "$WORK/out"
cp -f build-wasm-simd-vad-asr/install/bin/wasm/vad-asr/sherpa-onnx-wasm-main-vad-asr.{js,wasm} \
  build-wasm-simd-vad-asr/install/bin/wasm/vad-asr/sherpa-onnx-{asr,vad}.js "$WORK/out/"
( cd "$WORK/out" && sha256sum sherpa-onnx-*.js sherpa-onnx-*.wasm )
