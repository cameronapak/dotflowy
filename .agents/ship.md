Ship only this thread's Dotflowy changes directly to `origin/main`. Follow the release guidance in `AGENTS.md` and “Before you ship or open a PR” in `CONTRIBUTING.md`.

Commit the intended changes, including the required changesets. Fetch origin and rebase onto `origin/main`. Stop and ask before resolving a conflict that changes behavior or including unrelated work.

Verify the affected behavior, including relevant browser scenarios. Reuse focused checks already passed in this thread when their inputs are unchanged. Rerun checks affected by the rebase. Leave the full regression suite to GitHub Actions.

From a clean checkout with Husky enabled, run `git push origin HEAD:main`. Let the pre-push hook run its checks once. Never bypass hooks or force-push. Fix failures caused by this work. If main advances, fetch, rebase, recheck affected behavior and push again.

Follow App Release and Deploy for the pushed commit. If a newer run supersedes it, verify the promoted commit includes this work. Report the push and deployment separately, with links. Confirm the live version and production checks before calling it live. For packaged CLI changes, complete the CLI release handoff in `CONTRIBUTING.md`. If blocked, report the failed stage rather than retrying until green.
