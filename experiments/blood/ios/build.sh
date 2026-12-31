#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
# The Wasm target cannot link Blood UI. Add the surface and UI dependency
# only to this disposable copy of the shared packages.
mkdir -p dist
work=$(mktemp -d "$root/dist/native-XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp -R model desktop workspace.blood ios/package.lock "$work/"
cp ios/{surface,package}.blood "$work/desktop/"
cd "$work"
blood pkg fetch
ui=$(blood --json pkg info ui | node -e 'const ui = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!ui.cached || !ui.cache_path) throw Error("Missing Blood UI"); process.stdout.write(ui.cache_path)')
blood --frozen check desktop/ model/
blood --frozen lint desktop/ model/
blood --frozen build desk --target ios-sim-arm64 --emit staticlib --emit-header BloodApp.h -o libnote.a --dev
mkdir Note.app
node "$root/ios/sounds.mjs"
xcrun --sdk iphonesimulator clang -std=c23 -fobjc-arc -target arm64-apple-ios17.4-simulator \
  -I. -I"$ui" -I"$ui/ios" -I"$ui/mac" "$root/ios/main.m" "$ui/ios/BloodViewController.m" "$ui/mac/metal_mac.m" libnote.a \
  -lsqlite3 -lz -framework AVFoundation -framework UIKit -framework QuickLook -framework UserNotifications \
  -framework WebKit -framework Foundation -framework Metal -framework QuartzCore -framework CoreText \
  -framework CoreGraphics -framework ImageIO -framework UniformTypeIdentifiers -framework CoreVideo -framework IOSurface -o Note.app/Note
cp "$root"/ios/{Info.plist,Creators.json,*.ttf,*.wav,Cuelume-LICENSE} "$root"/web/{*.ttf,*-LICENSE,map.png} Note.app/
codesign -fs - Note.app
rm -rf "$root/dist/Note.app"
mv Note.app "$root/dist/"
