#!/usr/bin/env bash
set -euo pipefail

# Wrangler appends JSON lines. Never infer the intended version from live state.
uuid='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\z'
if ! expected=$(jq -ser --arg uuid "$uuid" '
  map(select(.type == "deploy")) | select(length == 1) | .[0]
  | select(.version == 1 and .worker_name == "dotflowy") | .version_id
  | strings | select(test($uuid; "i"))
' "$1"); then
  echo 'Worker rollout unverified: no unique app version in the deploy receipt (possible no-op).'
  exit 0
fi

echo "Worker rollout for $expected (report only):"
for attempt in {1..4}; do
  if ! observation=$(timeout -k 1s 8s bunx --no-install wrangler deployments status --name dotflowy --json |
    jq -ser --arg expected "$expected" --arg uuid "$uuid" '
      select(length == 1) | .[0].versions | arrays | select(length > 0)
      | select(all(.[]; (.version_id | test($uuid; "i")) and (.percentage | type == "number")))
      | if length == 1 and .[0].version_id == $expected and .[0].percentage == 100
        then "matched at 100%"
        else map("\(.version_id) at \(.percentage)%") | join(", ") end
    '); then
    observation="readback unavailable"
  fi
  echo "- Attempt $attempt after ${SECONDS}s: $observation"
  if [[ $observation == 'matched at 100%' ]]; then exit 0; fi
  if (( attempt < 4 )); then sleep 3; fi
done
echo 'Worker rollout unverified within the readback window.'
