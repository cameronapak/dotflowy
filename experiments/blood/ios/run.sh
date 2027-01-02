#!/bin/bash
set -eu
cd "$(dirname "$0")"
device=${SIMULATOR_UDID:?Set SIMULATOR_UDID to an iPhone simulator from xcrun simctl list devices available}
app=.build/BloodNode.app
mkdir -p "$app"
cp Info.plist "$app/"
xcrun --sdk iphonesimulator clang -target arm64-apple-ios17.4-simulator \
  -fobjc-arc -Wall -Wextra -Werror -framework UIKit -framework Foundation \
  -framework QuartzCore -framework CoreGraphics main.m ../build/libnode.a -o "$app/BloodNode"
codesign --force --sign - "$app"
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$app"
bundle=com.dotflowy.experiment.bloodnode
if [[ ${1:-} == --probe ]]; then
  result="$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/probe.txt"
  rm -f "$result"
fi
xcrun simctl launch --terminate-running-process "$device" "$bundle" "$@"
if [[ ${1:-} == --probe ]]; then
  for _ in {1..100}; do
    if [[ -s "$result" ]]; then
      echo "$(cat "$result")"
      grep -q '^PASS:' "$result"
      exit 0
    fi
    sleep 0.1
  done
  echo 'Simulator probe timed out. Check the app crash log.' >&2
  exit 1
fi
