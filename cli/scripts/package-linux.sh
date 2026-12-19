#!/usr/bin/env bash
set -euo pipefail

[[ $(uname -sm) == 'Linux x86_64' ]]
getconf GNU_LIBC_VERSION
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bun compile ./src/main.ts --define globalThis.DOTFLOWY_NATIVE=true --outfile "$work/dotflowy"
cp LICENSE README.md "$work/"
mkdir "$work/licenses"
for package in effect @effect/platform-node @effect/platform-node-shared @napi-rs/keyring undici ws; do
  cp "node_modules/$package/LICENSE" "$work/licenses/${package##*/}.txt"
done
curl -fsSL --retry 3 "https://raw.githubusercontent.com/oven-sh/bun/bun-v$(bun --version)/LICENSE.md" -o "$work/licenses/Bun.md"
tar -czf "$1" -C "$work" dotflowy LICENSE README.md licenses

mkdir -m700 "$work/unpacked" "$work/run"
tar -xzf "$1" -C "$work/unpacked"
export HOME="$work" XDG_RUNTIME_DIR="$work/run" XDG_DATA_HOME="$work/data"
dbus-run-session -- bash -ec '
  printf fixture | gnome-keyring-daemon --unlock --components=secrets
  node scripts/check-linux.mjs "$HOME/unpacked/dotflowy"
'
