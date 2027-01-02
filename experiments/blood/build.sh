#!/bin/bash
set -eu
cd "$(dirname "$0")"
mkdir -p build/site
# Requires Blood 0.0.26 and wasm-ld (or set BLOOD_WASM_LD).
(
  cd core
  blood check
  blood lint
  blood build node --target wasm32-unknown-unknown --emit cdylib -o ../build/site/node.wasm
  if [[ $(uname) == Darwin ]]; then
    blood build node --target ios-sim-arm64 --emit staticlib --emit-header ../build/node.h -o ../build/libnode.a
  fi
)
bun reference/build.ts
cp web/index.html web/compare.js build/site/
cp ../../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2 build/site/geist.woff2
