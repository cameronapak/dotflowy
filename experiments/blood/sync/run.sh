#!/bin/sh
set -eu
lab=$(dirname "$(realpath "$0")")
scratch=$(mktemp -d "$lab/run-XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch" TMPDIR="$scratch"
if [ "$#" = 0 ]; then set -- "$lab"/*.test.ts; fi
bun test "$@"
