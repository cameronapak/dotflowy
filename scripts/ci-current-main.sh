#!/usr/bin/env bash
set -euo pipefail

# Older workflow reruns check out current main but still use this as a shell.
if [[ $# == 1 && $1 != --watch ]]; then
  exec bash -e "$1"
fi

runs="repos/$GITHUB_REPOSITORY/actions/runs"
main_sha() {
  local ref
  ref=$(git ls-remote --exit-code origin refs/heads/main) || return 1
  [[ $ref =~ ^([0-9a-f]{40})[[:space:]]refs/heads/main$ ]] || return 1
  echo "${BASH_REMATCH[1]}"
}

# Read jobs after the ref. A test can already have failed while the runner
# is still uploading diagnostics and has no job conclusion yet.
still_running() {
  gh api "$runs/$1/attempts/$2/jobs?per_page=100" | jq -e '
    (.jobs | length) > 0 and all(.jobs[];
      (.conclusion == null or .conclusion == "success" or .conclusion == "skipped") and
      (.name != "quality / quality" or .status != "completed") and
      all(.steps[]?; .conclusion != "failure" and .conclusion != "timed_out"))
  ' >/dev/null
}

# Only call before promotion. Afterwards this run itself has moved main.
if [[ ${1:-} == --watch ]]; then
  for _ in {1..90}; do
    current=$(main_sha) || current=''
    still_running "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" || exit 0
    if [[ -n $current && $current != "${RELEASE_BASE:?}" ]]; then
      break
    fi
    sleep 20
  done
  [[ -n $current ]] || exit 0
else
  current=$(main_sha)
fi
[[ $current != "${RELEASE_BASE:?}" ]] || exit 0
if [[ ${1:-} == --candidate ]]; then
  # Let the validation loop report a failing child rather than cancelling it.
  still_running "$2" "$3" || exit 0
fi

echo '::notice::Main advanced. Cancelling this run so the queued run can validate current main.'
gh api --method POST "$runs/$GITHUB_RUN_ID/cancel"
# A 202 is asynchronous. Let the runner receive cancellation instead of
# reporting a failed step immediately. Never proceed if the signal is lost.
sleep 60
echo '::error::GitHub did not stop the superseded run.'
exit 1
