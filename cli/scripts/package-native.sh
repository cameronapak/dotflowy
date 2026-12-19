#!/usr/bin/env bash
set -euo pipefail

case $(uname -sm) in
  'Linux x86_64') target=linux-x64-gnu; getconf GNU_LIBC_VERSION ;;
  'Darwin arm64') target=darwin-arm64 ;;
  *) exit 1 ;;
esac
[[ $1 == *-"$target".tar.gz ]]
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bun compile ./src/main.ts --define globalThis.DOTFLOWY_NATIVE=true --outfile "$work/dotflowy"
cp LICENSE README.md "$work/"
mkdir "$work/licenses"
for package in effect @effect/platform-node @effect/platform-node-shared @napi-rs/keyring undici ws; do
  cp "node_modules/$package/LICENSE" "$work/licenses/${package##*/}.txt"
done
curl -fsSL --retry 3 "https://raw.githubusercontent.com/oven-sh/bun/bun-v$(bun --version)/LICENSE.md" -o "$work/licenses/Bun.md"
COPYFILE_DISABLE=1 tar -czf "$1" -C "$work" dotflowy LICENSE README.md licenses

mkdir -m700 "$work/unpacked" "$work/run"
tar -xzf "$1" -C "$work/unpacked"
if [[ $target == darwin-arm64 ]]; then
  codesign --verify --strict "$work/unpacked/dotflowy"
  original=$(security default-keychain -d user | cut -d '"' -f2)
  keychain="$work/fixture.keychain-db"
  security create-keychain -p fixture "$keychain"
  trap 'security default-keychain -d user -s "$original"; security delete-keychain "$keychain"; rm -rf "$work"' EXIT
  security unlock-keychain -p fixture "$keychain"
  security default-keychain -d user -s "$keychain"
  node scripts/check-native.mjs "$work/unpacked/dotflowy" "$keychain"
  exit 0
fi
export HOME="$work" XDG_RUNTIME_DIR="$work/run" XDG_DATA_HOME="$work/data"
dbus-run-session -- bash -ec '
  printf fixture | gnome-keyring-daemon --unlock --components=secrets
  node scripts/check-native.mjs "$HOME/unpacked/dotflowy"
'
