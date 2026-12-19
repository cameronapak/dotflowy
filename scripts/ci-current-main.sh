#!/usr/bin/env bash
# Preserve Actions' default Linux shell for PRs and for the step itself.
if [[ -z ${QUALITY_REF:-} ]]; then
  exec bash -e "$1"
fi

watch_main() {
  while true; do
    # A failed read is not evidence of a newer push. Deployment still checks
    # the selected SHA independently before doing any release work.
    if ref=$(git ls-remote --exit-code origin refs/heads/main) &&
      [[ $ref =~ ^([0-9a-f]{40})[[:space:]]refs/heads/main$ && ${BASH_REMATCH[1]} != "$QUALITY_REF" ]]; then
      echo '::error::Main advanced; stopping this quality step. The queued run will check current main.'
      return 1
    fi
    sleep 20
  done
}

# Separate process groups let us stop the losing side, including its children,
# without signaling the runner. Only the actual step can return success.
set -m
bash -e "$1" &
step=$!
watch_main &
watch=$!
trap 'kill -- "-$step" "-$watch" 2>/dev/null || true' EXIT
wait -n
