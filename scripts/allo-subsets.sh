#!/usr/bin/env bash
# Rebuild the Allo web font files for the Allo font experiment (ADR 0104).
#
# Usage: scripts/allo-subsets.sh <path to AlloVariable.woff2 from the Allo release zip>
#
# Fixes optical size at Text (14) and keeps the weight and roundness axes,
# then splits the font by script. The unicode ranges must match the
# @font-face rules in src/styles.css. Symbols that Allo lifts beside capitals,
# such as arrows and math signs, stay in the latin file: contextual lifting only
# works when the letters and the symbol come from the same file.
set -euo pipefail

src=${1:?path to AlloVariable.woff2}
out="$(dirname "$0")/../src/assets/fonts/allo"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fonttools() { uvx --with brotli --from fonttools "$@"; }

fonttools fonttools varLib.instancer "$src" opsz=14 -q -o "$tmp/allo-text.ttf"

subset() {
  fonttools pyftsubset "$tmp/allo-text.ttf" --unicodes="$2" \
    --layout-features='*' --flavor=woff2 --output-file="$out/allo-$1.woff2"
}

subset latin "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2190-2194,U+21D0-21D4,U+21E7,U+2212,U+2215,U+221E,U+2248,U+2260,U+2264-2265,U+2303,U+2318,U+2325,U+232B,U+23CE,U+2605,U+2665,U+26A0,U+2713,U+2715,U+2717,U+FEFF,U+FFFD"
subset latin-ext "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"
subset vietnamese "U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB"
subset cyrillic "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116,U+0460-052F"
subset symbols "U+2070-209F,U+2100-2115,U+2117-218F,U+2195-21CF,U+21D5-21E6,U+21E8-21FF,U+2200-2211,U+2213-2214,U+2216-221D,U+221F-2247,U+2249-225F,U+2261-2263,U+2266-22FF,U+2300-2302,U+2304-2317,U+2319-2324,U+2326-232A,U+232C-23CD,U+23CF-23FF,U+2423,U+25A0-25FF,U+2600-2604,U+2606-2664,U+2666-269F,U+26A1-2712,U+2714,U+2716,U+2718-27BF"

ls -l "$out"/*.woff2
