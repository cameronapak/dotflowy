---
status: accepted
---

# Automated releases for the standalone CLI

The public `dotflowy` npm package has its own semver, changelog, Changesets
project, and release pipeline under `cli/`. App versioning and the app changelog
remain governed by [ADR 0046](./0046-changelog-and-release-versioning.md). The
CLI's package and compatibility contract remain governed by
[ADR 0061](./0061-cli-mcp-compatibility.md).

## Merging a CLI change approves its release

Packaged CLI behavior changes add a fragment under `cli/.changeset/`. Changes to
`cli/src/**`, the packaged `cli/README.md` or `cli/LICENSE`, or meaningful
published `cli/package.json` metadata fail CLI CI without one. The generated
version bump and development-only scripts/devDependencies are exempt, as are
tests and release machinery. Other repository docs do not invent a release. The
root app changeset remains a separate requirement for PRs and direct pushes.

Shipping the source to `main` approves npm publication. The separate release PR used to
sit unpublished behind stale checks. Automatically merging it would still let
two workflows race to change `main`, and a newer fragment could trigger another
bump before the previous version reached npm.

Instead, the serialized production workflow prepares one candidate from current
`main`. In CI, `scripts/release.ts` runs Changesets in `cli/` for pending CLI
fragments. It commits the CLI version, changelog and consumed fragments together
with any app release. CLI-only releases leave the app version and tag alone.
The same five checks and stale-base protections apply to every candidate.

After promotion, a CLI bump explicitly dispatches `CLI Release` on `main` with
the checked SHA. A `GITHUB_TOKEN` push alone would not trigger another workflow.
Publication can proceed independently of the subsequent Cloudflare deployment.
The publisher derives the version's first-parent commit from main history, checks
it against the dispatch when supplied and builds from that commit. A concurrent
source merge cannot slip unversioned code into the package.

Before another CLI bump, the production workflow checks the current version's
GitHub Release, the final record the publisher writes. A confirmed 404 triggers
reconciliation on `main`. A new CLI bump waits up to ten minutes for completion
and fails closed if recovery stalls. App-only runs can proceed after dispatch.
To recover manually, run `CLI Release` on `main` without inputs, verify the
[release handoff](../../CONTRIBUTING.md#cli-release-handoff), then rerun the
production workflow if a newer bump was blocked.

## Installed CLIs announce new releases

After a successful command, the CLI checks `registry.npmjs.org/dotflowy/latest`
and prints an upgrade notice to stderr at most once every 24 hours. It claims
the check in its configuration directory before requesting npm, so concurrent
commands and outages do not cause repeated checks. The timeout is 1.5 seconds.
It requires terminal stdout and stderr, and never checks with `--json`, `CI`,
or `DOTFLOWY_NO_UPDATE_NOTIFIER`, so scripts and agents see no new output.
`dotflowy upgrade` prints the update command. It does not install anything,
because the right command depends on how the CLI was installed.

## Compatibility CI is wider than the package directory

The CLI speaks the Worker's MCP contract and shares concepts with client data
code. Every PR runs the full four-job compatibility matrix (Linux and Windows, Node 22
and 24) and changeset check,
without path filtering, so required contexts exist even for unrelated PRs.
On `main`, deployment checks source changesets before versioning, then runs the
matrix once on the exact candidate. Every matrix job builds, typechecks, tests,
and inspects the npm package. This is intentionally broader than the set of
paths that require a CLI changeset: compatibility can change without changing
the installed package.

macOS stays a supported platform (ADR 0061) but has no CI job. Its only
macOS-specific paths are the browser `open` command and the Keychain backend of
`@napi-rs/keyring`, which every test mocks, so the POSIX behavior Linux checks
is the coverage macOS jobs gave. Hosted macOS runners often queued past the
45-minute candidate deadline and blocked releases.

App automation explicitly dispatches the same CLI workflow against its exact
prepared release candidate before promoting that SHA to main. It keeps
`GITHUB_TOKEN`, earns the real required checks, and never bypasses them. The
identity, failure handling, permissions, and protection rollout are specified in
[ADR 0073](./0073-exact-sha-checked-app-release-candidates.md). Candidate validation
does not enter the npm environment or publish a package.

## Publishing rebuilds and reconciles three durable records

A Linux Node 24 job installs from the frozen CLI lock,
then reruns build, typecheck, tests, and package inspection. npm authentication
uses Trusted Publishing bound to the exact `cli-release.yml` workflow and the
`npm` GitHub Environment. There is no long-lived npm publish token. Trusted
Publishing supplies provenance for this public package. Only a dispatch on
`main` can enter the npm environment and receive write/OIDC permissions.

The job reconciles, in order:

1. the immutable `dotflowy@X.Y.Z` tag at the first-parent commit that introduced
   that version in `cli/package.json`;
2. the `dotflowy@X.Y.Z` publication on npm; and
3. a GitHub Release with the same tag and the generated changelog section.

If npm already contains the version, publishing is skipped. If the tag or release
is absent, it is created. If the tag exists at another commit, the job fails and
never moves it. This makes reruns repair partial releases without treating an
immutable package version as disposable metadata.

## Native downloads follow publication independently

Each `native` matrix job checks out the publisher's exact source SHA after the
GitHub Release exists. The release remains the completion record for npm and
the next promotion. A missing binary must not hold either one up.

Use Bun 1.5.0 `compile` on Linux x64 glibc and macOS ARM64 for faster startup without a Node
install. AOT requires a matching host. Before attesting the archive, unpack it
and verify that it can refresh and delete a Node-saved login without Node on
PATH. Linux uses Secret Service. macOS uses a temporary Keychain with explicit
access for both test executables. Verify the ad hoc Mac signature and publish
GitHub provenance, without claiming Apple notarization. Keep npm as the default.

The native build has a separate daily check. It announces the npm version only
after GitHub lists both its archive and checksum. `upgrade` points to CLI releases.
Rerun the failed job to repair missing assets. It verifies an existing archive's
attestation and compares any existing checksum rather than overwriting files.

## `0.1.0` is a one-time bootstrap

npm cannot attach Trusted Publishing to an unclaimed package. A maintainer first
runs all publish checks and manually publishes `dotflowy@0.1.0` from a clean,
current `main` checkout with npm 2FA, recording that exact commit. Automation
explicitly refuses to publish an absent `0.1.0`. Configure Trusted Publishing,
disallow token publishing, and manually run `CLI Release` once with the recorded
commit as its `bootstrap_commit` input before another merge. The workflow then
reconciles the initial tag and GitHub Release. No synthetic `0.1.1` exists merely
to test the pipeline.

## Don't

Tie the CLI version to the app version; put CLI fragments in the root changeset
inbox; publish from a feature PR; use a PAT or npm token;
add a second environment approval; move an existing CLI
tag; or create an empty CLI release to exercise automation.
