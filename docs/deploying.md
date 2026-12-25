# Deploying to Cloudflare

The repo deploys to **Cloudflare Workers**: one Worker (`worker/index.ts`)
serves the static SPA _and_ routes the `/api/nodes` + `/api/kv` sync APIs to a
**per-user Durable Object**, behind **Better Auth** accounts. Config is in `wrangler.jsonc`.
See [outline sync](./architecture.md#where-sync-stands).

Keep `e.dotflowy.com` on the independent `faith-tools-analytics` Worker.
Dotflowy deploys and rollbacks must not reclaim it. Cached and open faith.tools
pages still need to send event POSTs there without redirects. Retire the hostname
only after checking traffic and getting separate approval.

```sh
bun install
bun run setup        # generates BETTER_AUTH_SECRET + applies the local D1 schema
bun run dev          # starts the app (vite :3000 + worker :8787) in one command
bun run seed:user    # (optional) creates dev@dotflowy.local / dotflowy-dev to sign in with

# or a production-like single-server preview
bun run cf:dev             # build + wrangler dev

# ship it
wrangler secret put BETTER_AUTH_SECRET   # once: the auth signing secret
wrangler secret put SENTRY_DSN           # optional: your own Sentry project
bun run db:migrate:remote  # before the first deploy
bun run deploy             # build + wrangler deploy
```

Sign up in the app to create your own local account, or run
`bun run seed:user` for a ready-to-use one.

`build:cf` copies the TanStack Start shell (`_shell.html`) to `index.html` so
the root and client routes (e.g. `/<nodeId>` zoom views) resolve through the
SPA fallback.

On supported 3× portrait iPhones, an installed Home Screen app can show a
native launch image before the web spinner. The opaque PNGs in
`public/ios-startup/` use the dark favicon mark at 65 points on a charcoal
background. They are independent of the web theme because iOS paints them
before Dotflowy's theme code runs. The shell links by device width and pixel
ratio, not device height ([WebKit bug 326500](https://bugs.webkit.org/show_bug.cgi?id=326500)).
Verify changes with a fresh Home Screen install as well as a relaunch; an
existing install can retain an older image. No service worker is involved.

## Automatic production deployment

The **App Release and Deploy** workflow runs on every push to `main`. A direct
push or merge approves automatic release. The workflow selects current `main`,
runs CI including the full browser suite, checks source changesets, then:

1. Runs `bun scripts/release.ts --ci`. Nonempty app changesets produce a version,
   archived changelog, release commit, and annotated tag. No news means no bump.
2. Typechecks the landing site and builds both sites before publishing anything.
3. Pushes only the prepared commit to `release-candidate/<run-id>-<attempt>` and
   dispatches `CLI` against that branch. Waits up to 45 minutes for all five real
   jobs to succeed on that SHA in the identified run attempt. No-news deploys
   validate the selected main commit the same way.
4. Confirms main has not advanced, pushes the identical release commit and tag
   atomically, then publishes the GitHub Release.
5. Deploys the landing Worker (`dotflowy.com`), applies pending D1 migrations,
   then deploys the app Worker
   (`app.dotflowy.com`), using those builds.
6. Checks the version in both public `changelog.json` assets, both homepages,
   the app's public auth configuration, and the JavaScript type and exact bytes
   of `/offline-worker.js`. A missing script can return the HTML shell with 200.

The workflow builds with `DOTFLOWY_OFFLINE_SHELL=true` so later releases can
deliver pending edits and clean up device copies on sign-out. This does not
enroll an account or install a service worker. Keep the build compatible even
when [pausing delivery](./architecture.md#recovery-foundations).
Ordinary `bun run build:cf` builds omit `/offline-worker.js`. Vite may emit a
fingerprinted sync worker asset, but the ordinary client never loads it.

For recovery health, group Workers Logs by `event`. `sync.reconnect` counts
cursor handshakes by `result` (resume or full snapshot). `sync.refused` counts
failed recovery requests by operation and status. Separate expected conflicts
(409), session changes (401/412) and planned pauses (403/503) from unexpected
server errors. These signals cover requests that reach the server, not devices
that are still offline. Never log note text, IDs, headers or cursors. Compare
daily SQLite rows written and stored bytes for the `UserOutlineDO` namespace
in Cloudflare with the pre-deploy baseline. Include R2 operations on the backup
bucket when checking costs. Use the delivery pause if recovery writes appear
unsafe. Do not disable the compatible client or remove the mode binding.

Only one production workflow runs at a time. It finishes the active deployment;
intermediate waiting runs can be replaced by the newest run. The next run selects
current `main` and releases all pending app changesets together.

Reserve `deploy/validated-source` for the deployment workflow. It tracks the
last candidate promoted with the release tag, not the last healthy deployment.
Only an absent branch starts from `18c71c5a` (the last release before this gate).
Do not move or delete it: a writer could skip changes or replay old releases.
If a batch lacks a root or packaged CLI fragment, add the missing fragment on
`main` and let the next run check the whole range. For retries start a fresh
workflow on `main`; older workflow definitions can lack this check.

### GitHub configuration

Add these under **Settings → Secrets and variables → Actions → New repository
secret**:

| Name                    | Value                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Cloudflare deployment token, using the Edit Cloudflare Workers template plus account-level D1 Edit permission, scoped to the account and `dotflowy.com` zone. |
| `CLOUDFLARE_ACCOUNT_ID` | The account that owns both Workers.                                                                                                                           |
| `SENTRY_AUTH_TOKEN`     | Optional Sentry organization token for client source-map uploads.                                                                                             |

The workflow uses GitHub's built-in `GITHUB_TOKEN` with Contents write permission
for candidate branches, release commits, tags, and GitHub Releases. The deploy
job also has Actions write permission to dispatch, observe, and cancel candidate
validation. Both the deploy job and the separate `watch-main` job use Actions
write permission to cancel superseded runs before promotion. Pushes do not
recursively trigger workflows; the validation dispatch
is explicit. Validation has read-only repository permissions, no persisted Git
credentials, and no release secrets, npm environment, or OIDC permission.

The five required CLI checks must be earned on the generated SHA, not its
parent. Requiring those results before accepting a source push would prevent
direct shipping.
PR-required protection needs a different release approval flow. Never add a
bypass or force push. Runtime secrets such as `BETTER_AUTH_SECRET` and `SENTRY_DSN` stay in
Cloudflare; deployment authentication is unchanged.

The token template grants account-level Worker access, not access limited to
these two Workers. Keep account and zone resource scopes as narrow as possible.

### Verify production source maps

The app build sets `SENTRY_RELEASE` to the prepared candidate's Git SHA, after
release preparation. Sentry uses that value for both the uploaded artifacts and
the browser SDK. Do not use `GITHUB_SHA`: it identifies the triggering commit,
not necessarily the selected base or the generated release commit.

Source-map generation and a successful upload do not prove symbolication. With
authorized Sentry read access, verify a fresh, content-free synthetic exception
from the deployed app in a signed-out browser:

1. Match the deployed version, release commit, browser event's `release`, and
   upload log. Match its `debug_meta` ID to the uploaded artifact bundle.
2. Inspect the processed event in Sentry. Confirm an original `src/` filename,
   function, line, and source context, not just a minified asset frame. Confirm
   the matching artifact is available under the project's **Source Maps**.
3. Verify that public `.map` URLs do not return source maps. The SPA can return
   HTML with status 200 for a missing asset, so inspect the content type and body.

Use no account, outline content, cookies, query strings, or user breadcrumbs in
the sentinel. Keep `SENTRY_AUTH_TOKEN` build-time only. Local tokenless builds
still skip source maps; uploaded client maps are deleted before deployment.
Cloudflare's Worker source-map upload is separate and does not prove browser
symbolication in Sentry.

The Worker SDK uses the standard `CF_VERSION_METADATA` binding for its release
ID, independently of the browser's Git SHA. The existing API failure boundary
adds `operation=api.request` and `route=mcp` (both MCP aliases) or `route=api`.
These fixed categories identify the request boundary, not the failing database
operation. Shared request/body/credential scrubbing remains enabled.

Browser reporting is off by default. The official deploy workflow reads the
`VITE_DOTFLOWY_SENTRY_DSN` GitHub Actions repository variable during **Build app**.
That public DSN only initializes on `https://app.dotflowy.com`. Without the
variable, the official build skips browser reporting. Self-hosted builds can
opt in by setting `VITE_SENTRY_DSN` to their own DSN at build time. Never put
an auth token in a `VITE_` variable: browsers can read it. Worker/DO reporting
reads the `SENTRY_DSN` Worker secret, which the repository does not commit, so
a deployment reports server errors only after its owner runs
`wrangler secret put SENTRY_DSN`. Neither guard stops builds deployed before it
from sending events, and neither changes Sentry's external inbound filters.

Sentry documents [90-day idle retention for Debug ID artifacts](https://docs.sentry.io/platforms/javascript/sourcemaps/troubleshooting_js/debug-ids/#retention-policy),
renewed by event processing, not indefinite retention. An upload log is evidence
of upload at that time, not current availability. Without Sentry read access,
report processed frames, source context, and artifact availability as unverified;
an ingestion HTTP 200 alone is not enough to close the verification.

### Failures and retries

A failed step stops the run. If landing deploys but the app fails, the sites can
temporarily differ. The GitHub Release can also precede the live app. Neither
failure triggers an automatic rollback.

To retry, open **Actions → App Release and Deploy → Run workflow**, select `main`,
and run it. This validates current `main`, not an old failed commit. If no newer
news has merged, it reuses the pushed version/tag and skips an existing published
GitHub Release. It rebuilds and redeploys both sites. Prefer a fresh run over
rerunning only the failed job, which retains the earlier selected commit.

During quality checks, `watch-main` polls every 20 seconds for up to 30 minutes.
If `main` advances, it requests cancellation unless the checks already report
a failure or the quality gate finished. The deploy job waits for the watcher,
then checks `main` before release preparation, before candidate dispatch, while
awaiting validation and before promotion. The queued run handles newer `main`.

If another merge lands after the last check, Git can still reject the atomic
push. Treat that as a failed push. Never force or rebase the built candidate.
Once the push succeeds, newer merges cannot interrupt publishing or migrations.

Failed, missing, skipped, cancelled, or timed-out candidate checks stop before
promotion, with an error naming the run and attempt. The one exception: if every
unsuccessful job was cancelled before a hosted runner acquired it, such as a runner pool
at capacity, the workflow reruns that same validation run, up to attempt 3,
within the 45-minute deadline. A test that started is never retried. The workflow summary records the candidate SHA, captured base, and
validation run ID. Inspect that run rather than looking for any green check on
the branch. A lost dispatch response stops without redispatching automatically.

Cleanup attempts to cancel known unfinished validation and delete only that
attempt's temporary branch. Cleanup failures do not change the release outcome.
If the run ID is unknown or cancellation cannot settle, the branch is retained;
workflow termination can also leave an orphan. After confirming its validation
run has stopped, an authorized maintainer can delete that exact branch. Do not
delete another attempt's candidate, change its SHA, or move a release tag.

The workflow applies pending D1 SQL migrations immediately before the app deploy
with `bunx --no-install wrangler d1 migrations apply dotflowy-db --remote`.
`CI=true` makes confirmation non-interactive. A migration failure stops the app
deploy; already applied migrations are not automatically rolled back if a later
step fails. Review migrations before merging, including compatibility with the
currently running app during this interval. Data backfills remain separately
approved manual operations. Wrangler still applies
Durable Object class migrations declared in `wrangler.jsonc`; review changes to
that migration list before merging.

For migration 0026, repeat the [Google token cleanup SQL](../migrations/0026_clear_legacy_google_tokens.sql)
once after the new Worker is live and previous-version requests have drained.
The old Worker could still write plaintext between the migration and deployment.
An authorized operator can run:

```sh
bunx --no-install wrangler d1 execute dotflowy-db --remote --file migrations/0026_clear_legacy_google_tokens.sql
```

The cleanup also clears any new encrypted Google token values already written,
but preserves account links and sessions; signing in again replenishes the
encrypted values. Repeat after redeploying the fixed Worker if an intervening rollback
restored plaintext writes. D1 recovery history ages out under its normal retention.

## Auth

Identity is **Better Auth** (email + password, with email verification),
sessions in D1. Signup is **open** — `SIGNUP_OPEN="true"`, human-gated by
**Cloudflare Turnstile** (`TURNSTILE_SECRET_KEY` + the public
`TURNSTILE_SITE_KEY`). Set `SIGNUP_OPEN` to anything else to pause new
signups (email and Google); existing accounts still sign in. There are no
invite codes.

The static shell is public so the login screen loads; only `/api/nodes` +
`/api/kv` require a session. Set `BETTER_AUTH_SECRET`
(`wrangler secret put`) in prod and `.dev.vars` locally — without it the
Worker fails closed. To carry a pre-auth outline (the constant `'default'` DO)
into your real account, set the `OWNER_USER_ID` secret to your `user.id` after
signing up.
