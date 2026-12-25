#!/usr/bin/env bash
set -eu

# Only call before promotion. Afterwards this run itself has moved main.
if ! ref=$(git ls-remote --exit-code origin refs/heads/main) ||
  [[ ! $ref =~ ^([0-9a-f]{40})[[:space:]]refs/heads/main$ ]]; then
  # Polls may retry a failed read. Release checkpoints must fail closed.
  [[ ${1:-} == --poll ]] && exit 0
  exit 1
fi
[[ ${BASH_REMATCH[1]} != "${RELEASE_BASE:?}" ]] || exit 0

echo '::notice::Main advanced. Cancelling this run so the queued run can validate current main.'
gh api --method POST "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/cancel"
# A 202 is asynchronous. Let the runner receive cancellation instead of
# reporting a failed step immediately. Never proceed if the signal is lost.
sleep 60
echo '::error::GitHub did not stop the superseded run.'
exit 1
