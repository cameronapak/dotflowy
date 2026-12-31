#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
mode=${1:-sim}
if [ "$mode" != sim ] && [ "$mode" != mac ]; then
  echo "usage: bash experiments/blood/ios/build.sh [mac]" >&2
  exit 2
fi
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
if [ "$mode" = mac ]; then
  sdk=$(xcrun --sdk macosx --show-sdk-path)
  export BLOOD_MACCATALYST_SDK=${BLOOD_MACCATALYST_SDK:-$sdk}
  blood --frozen build desk --target maccatalyst-arm64 --emit staticlib --emit-header BloodApp.h -o libnote.a --dev
  app="$work/Dotflowy Blood.app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  xcrun --sdk macosx clang -std=c23 -fobjc-arc -target arm64-apple-ios17.4-macabi \
    -isysroot "$sdk" -iframework "$sdk/System/iOSSupport/System/Library/Frameworks" \
    -I. -I"$ui" -I"$ui/ios" -I"$ui/mac" "$root/ios/main.m" "$ui/ios/BloodViewController.m" "$ui/mac/metal_mac.m" libnote.a \
    -lsqlite3 -lz -framework AVFoundation -framework UIKit -framework QuickLook -framework UserNotifications \
    -framework WebKit -framework Foundation -framework Metal -framework QuartzCore -framework CoreText \
    -framework CoreGraphics -framework ImageIO -framework UniformTypeIdentifiers -framework CoreVideo -framework IOSurface \
    -o "$app/Contents/MacOS/Note"
  mkdir -p "$work/sounds/Note.app"
  (cd "$work/sounds" && node "$root/ios/sounds.mjs")
  cp "$work/sounds/Note.app"/*.wav "$app/Contents/Resources/"
  cp "$root"/ios/{Creators.json,Cuelume-LICENSE,*.ttf,*.wav} "$root"/web/{*.ttf,*-LICENSE,map.png} "$app/Contents/Resources/"
  cp "$root/ios/Info.plist" "$app/Contents/Info.plist"
  info="$app/Contents/Info.plist"
  set_plist() {
    plutil -replace "$1" "$2" "$3" "$info" 2>/dev/null || plutil -insert "$1" "$2" "$3" "$info"
  }
  set_plist CFBundleIdentifier -string dev.dotflowy.bloodnote.mac
  set_plist CFBundleName -string "Dotflowy Blood"
  set_plist CFBundleDisplayName -string "Dotflowy Blood"
  set_plist CFBundleExecutable -string Note
  set_plist CFBundleSupportedPlatforms -json '["MacOSX"]'
  set_plist CFBundleInfoDictionaryVersion -string 6.0
  set_plist LSMinimumSystemVersion -string 14.4
  set_plist UIDeviceFamily -json '[2,6]'
  printf 'APPL????' > "$app/Contents/PkgInfo"
  entitlements="$work/entitlements.plist"
  cat > "$entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.app-sandbox</key><true/>
  <key>com.apple.security.files.user-selected.read-write</key><true/>
</dict>
</plist>
PLIST
  plutil -lint "$info" >/dev/null
  plutil -lint "$entitlements" >/dev/null
  codesign -fs - --entitlements "$entitlements" "$app"
  rm -rf "$root/dist/Dotflowy Blood.app"
  mv "$app" "$root/dist/"
else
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
fi
