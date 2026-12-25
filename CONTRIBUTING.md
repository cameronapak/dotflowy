# Contributing to Dotflowy

Thanks for hacking on Dotflowy. This is the practical "get it running and ship a
change" guide. Companion docs go deeper:

- **[`README.md`](./README.md)** — what Dotflowy is, at a glance. Read it
  first, then **[`docs/architecture.md`](./docs/architecture.md)** for the data
  model, the sync design, and the project layout.
- **[App design](./DESIGN.md)** covers shared controls, themes and what to check on phones and desktop.
- **[`AGENTS.md`](./AGENTS.md)** (symlinked as `CLAUDE.md`) — always-on
  identity, guardrails, and pointers. Task landmines live in the doc each
  pointer names.

## Prerequisites

- **[Bun](https://bun.com)** — use the version pinned by `packageManager` in
  `package.json`. Bun is the package manager and script runner.
  npm/pnpm/yarn also work, but every command below assumes Bun.
- **Node.js** ≥ 22.19.0 — required for the CLI and compatible with the app's
  Vite and Wrangler toolchains. Installing Bun does not install Node.
- **Wrangler** — Cloudflare's CLI. It's a dev dependency (`bunx wrangler …`), so
  `bun install` gets it; nothing to install globally.
- **A Cloudflare account** — only needed to deploy or run migrations against the
  _remote_ database. Local development runs fully offline (Wrangler's local
  Worker + a local SQLite-backed D1 + Durable Objects). No account required.
- macOS or Linux. Windows via WSL should work but is untested.

## First-time setup

```sh
bun install
bun run setup    # copies .dev.vars, generates BETTER_AUTH_SECRET, applies local D1 schema
```

`setup` is idempotent — safe to re-run any time. Signup is open locally, as in
production (`SIGNUP_OPEN` in `wrangler.jsonc`). Set `SIGNUP_OPEN=false` in
`.dev.vars` to try the paused-signup state.

### Worktrees provision themselves

Claude Code and Superset run `scripts/bootstrap.ts` when they create a worktree.
It copies the entries listed in
`.worktreeinclude` (e.g. `.dev.vars`, `.codegraph`) from the base repo, then
runs `bun install` and `bun run setup`. A fresh worktree can run `typecheck`,
`lint`, and `test` immediately.

- **Claude Code** (`claude --worktree`, or an agent running with
  `isolation: "worktree"`) — the `WorktreeCreate` hook
  (`.claude/hooks/create-worktree.ts`, wired up in `.claude/settings.json`).
- **Superset** runs `.superset/setup.sh` through `.superset/config.json`.

Anywhere else — a plain clone included — `bun run bootstrap` does the same
three steps by hand. It's idempotent, and it never overwrites a file the
checkout already has.

The one thing it can't do is `bun run seed:user`, which signs up through the
live Worker and so needs `bun run dev` already running. Seed the worktree's D1
by hand the first time you want to sign in there.

## Running locally

Dotflowy is a static SPA that talks to a Cloudflare Worker over `/api/*`, so the
real local setup runs both: Vite for the UI and Wrangler for the Worker + the
per-user Durable Object it routes to.

### Fast loop — the default

```sh
bun run dev      # vite (:3000) + wrangler (:8787) together; HMR for the UI
```

Open http://localhost:3000. Vite gives you HMR; the Worker reloads on its own
edits. This is the loop for almost all work. `bun run dev:api` + `bun run dev:web`
still exist if you want the two servers in separate terminals with isolated logs.

On Cam's machine `bun run dev` on :3000 has a broken database. Agents use
`bun run cf:dev` on :8787 (one origin, closer to prod). Vite proxies for `/api`
need `ws: true` — the string shorthand does not upgrade WebSockets
(`vite.config.ts` already sets this).

### Sign in

`bun run seed:user` creates a ready-to-use dev account
(`dev@dotflowy.local` / `dotflowy-dev`) through the real sign-up endpoint —
run it once the Worker is up and sign in with those credentials. Prefer your
own account? Sign up in the app.

### Check local HTTP and WebSocket sync

If Vite chooses another port because :3000 is busy, open the URL from the Vite
log. The browser should talk to the Worker through Vite's `/api` proxy, so check
both paths when debugging local setup:

```sh
curl -i http://localhost:3000/api/nodes
# unauthenticated curl may return 401, but it should be a Worker response
```

HTTP success is not enough; the outline sync path is a WebSocket. After signing
in locally, run this in the browser console at the actual app URL. It works
through Vite or on the single-origin `cf:dev` server:

```js
console.log((await fetch("/api/nodes")).status); // 200
const socket = new WebSocket(
  `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/sync`,
);
socket.onopen = () =>
  socket.send(JSON.stringify({ type: "hello", since: null }));
socket.onmessage = (event) => {
  console.log(JSON.parse(event.data).type); // snapshot
  socket.close();
};
```

The server sends the snapshot only after the `hello` handshake. If the
browser logs "WebSocket is closed before the connection is established" or
bootstrap says "sync socket closed before initial data", inspect the Worker
logs and the `/api/sync` upgrade. The Vite proxy needs WebSocket support for `/api`
(`ws: true` in object form), and Vite must be restarted after any
`vite.config.ts` proxy edit.

In `bun run cf:dev` and Vite dev, filter the browser console for
`[dotflowy:sync]` (enable Verbose). Agents can also collect these single-line
JSON records with Playwright's `page.on("console", ...)` before navigation:

| Event     | How to read it                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------- |
| `connect` | The client is attempting a full snapshot or resume.                                               |
| `applied` | The snapshot or resume actually reached the outline collection.                                   |
| `retry`   | The socket dropped or timed out; includes the retry delay and whether a handshake ever completed. |
| `resync`  | A sequence gap or missing write echo triggered snapshot recovery.                                 |

The records contain no frames, outline text, IDs, URLs, or raw errors. They
stay in the local browser console and are omitted from release builds.

Local auth testing should use a real local account, created in the app or with
`bun run seed:user`. If you temporarily add an auth bypass for manual
testing, keep it uncommitted and exclude it from PRs unless the PR is explicitly
about productizing that bypass.

### Production-like loop (one server)

```sh
bun run cf:dev    # vite build + wrangler dev, rebuilding on src/ changes
```

Serves the built SPA and the Worker from a single origin on :8787 — closer to
prod, slower (~1–2s full build per save). Use it when you're debugging the real
Worker/DO/asset path rather than UI. See `scripts/cf-dev.ts` for the details.

This preview combines client JavaScript into one bundle to avoid chunk-request
waves over high-latency portals. It downloads more code up front, including
rarely used routes. Normal `build` and `build:cf` keep production code splitting;
the preview-only setting is passed by `scripts/cf-dev.ts` to its build process.

### Landing page

`bun run --cwd landing dev` serves the separate marketing site on :3100.
It uses `landing/vite.config.ts`, not the app's Vite configuration. In an orb,
start a supervised service with `--port 3100` so its portal matches Vite's port.

### Visual feedback with Amp

The [feedback widget guide](./docs/feedback-widget.md) covers owner-only live
review, public versus secret configuration, access controls, and the
review-to-update workflow. It stays disabled until `AMP_FEEDBACK_USER_ID` and
`AMP_FEEDBACK_CLIENT_ID` are configured on the Worker. Amp enablement and deployment remain separate.

### Testing the MCP OAuth flow locally

The MCP endpoint (`/mcp`) is OAuth-gated. `bun run cf:dev` and `bun run dev:api`
keep Wrangler's upstream URL and request `Origin` on localhost, so auth and
discovery work without a `BETTER_AUTH_URL` override. When invoking Wrangler
directly, use the same local routing flags:

```sh
bunx wrangler dev --port 8787 --local-upstream localhost:8787 --upstream-protocol http
```

Without these flags, Wrangler simulates the production custom domain over HTTP,
which the MCP provider correctly rejects. Pinning only `BETTER_AUTH_URL` leaves
the rewritten `Origin` mismatched and can fail the CSRF check. Production still
requires HTTPS; do not broaden trusted origins to work around local routing.

### Testing Stripe billing locally

Before releasing changes to the external payment flow, get approval, run a
Stripe test-mode checkout and verify its signed webhook. Signed fixtures in
`worker/capture-real.test.ts` exercise the real Better Auth endpoints but
intercept all Stripe requests, so they cannot replace this check.

Billing is optional in dev — with no Stripe vars set, everything except the
billing endpoints works. To exercise checkout/webhooks locally you need the
[Stripe CLI](https://docs.stripe.com/stripe-cli) and a test-mode API key:

```sh
stripe listen --forward-to localhost:8787/api/auth/stripe/webhook
```

Put the test key and the `whsec_…` secret that `stripe listen` prints into
`.dev.vars` as `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` (see
`.dev.vars.example`), then restart `bun run dev:api`. Test-mode Prices must
carry the lookup keys in `worker/auth.ts` (`STRIPE_LOOKUP_KEYS`) — the code
references prices by lookup key, never by id, so test and live mode need no
config difference.

Create those Prices (and their Products) with the idempotent setup script
instead of hand-running `stripe prices create`:

```sh
STRIPE_SECRET_KEY=sk_test_… bun scripts/stripe-setup.ts            # test mode
STRIPE_SECRET_KEY=sk_test_… bun scripts/stripe-setup.ts --dry-run  # plan only, no writes
```

The public recurring plan is **Dotflowy Pro**. The internal `unlimited` plan
name and `dotflowy_unlimited_*` lookup keys remain stable for existing subscriptions.
Renaming an existing Stripe Product is a separate, approved in-place name change,
not a new Product or Price. The setup script does not rename existing Products.

The lookup keys are the state (no state file); re-running only creates what's
missing. Test mode skips the webhook endpoint (that's what `stripe listen` is
for). For prod, run it once against the live key with the explicit `--live`
guard — `STRIPE_SECRET_KEY=sk_live_… bun scripts/stripe-setup.ts --live` — which
also registers the `app.dotflowy.com` webhook endpoint and prints the `whsec_…`
signing secret once (feed it to `wrangler secret put STRIPE_WEBHOOK_SECRET`).

The managed webhook must also subscribe to
`checkout.session.async_payment_succeeded` and `invoice.paid` so delayed-payment
success and the first paid trial conversion can queue the personal membership
thank-you. Existing endpoints are not modified by the setup script: it reports
event mismatches. With explicit approval, add missing events to the existing
endpoint without changing its URL, signing secret,
existing events, Prices, or subscriptions.

Stripe also needs an active default Billing Portal configuration. Enable
payment-method updates, invoice history and subscription cancellation at period
end. The trial's **Continue Pro** action uses this portal to add a payment method;
Better Auth does not create its configuration. Inspect the existing default
before changing anything, and keep plan/price switching disabled unless separately
approved. Provision the configuration in test mode as well as live mode.

The opt-in 14-day Pro trial uses hosted Checkout with no card required. Only
`POST /api/membership/trial` reserves trial setup; ordinary monthly/yearly
purchases do not silently receive trial days. Apply migration 0021 locally for
the account-scoped retry/eligibility claim. Checkout sets
`payment_method_collection: if_required` and cancels at trial end without a
payment method. A saved or added payment method can enable the disclosed
$5/month renewal. Do not set plan-wide `freeTrial` or create a separate trial
Price.

For the trial, separately verify cardless completion, expiry, billing-portal
conversion and first paid invoice in Stripe test mode before release. Local tests
do not authorize test-mode or live Stripe writes, production migration or deployment.

Earned rewards use **Give 30 days of Pro** on completed bugs in
`/admin/feedback`, or the standalone **Pro codes** page linked from `/admin`.
Code generation needs only an internal reason/comment, not an account or
in-app report. History shows creation/expiry dates, use status, redeemer and
redemption time. Codes are single-use, claimable for 90 days, shown once and
stored hash-only. Send them privately: the first verified account to redeem
one at `/redeem` claims it. Send the redemption link with the code. No email is sent implicitly.
Free gifts never create a subscription or renew; ordinary
monthly/yearly Pro subscriptions retain their plan with renewal moved beyond
verified coverage, and existing cancellations stay canceled. Apply migration
0022 before code deployment, with separate approval for production.

If a reward is pending, check/retry that same reward, never create a replacement
to repair uncertain billing. Confirm its Stripe metadata, Price, trial end,
billing anchor, invoices and cancellation before manual intervention. Do not
delete its ledger row or forgive an invoice to make the action succeed. After
23 hours an unconfirmed Stripe write is not retried automatically. Unclaimed
codes can be replaced or revoked; delivered time requires manual review.

Entitlement reads never call Stripe. `getPlan(userId, env)` is one D1 query on
`referenceId = user.id`, `status IN ('active','trialing')`, unioned with effective,
unexpired `pro_reward` gifts. Free is neither an entitled subscription nor a
current gift. An operator-comped user is a hand-inserted active row with no Stripe ids.
Keep the founding seat cap in `getCheckoutSessionParams` at checkout-creation
time. Webhooks and `subscription.list()` resolve plans from that same list.

## One-time reconnect notice (operators)

After deploying the Better Auth 1.7 update, use the approved private CSV with an
`email` column (other columns and quoted CSV fields are supported). Keep it outside
the repository. The script uses the same `DOTFLOWY_SESSION_COOKIE` or
`DOTFLOWY_ADMIN_EMAIL` + `DOTFLOWY_ADMIN_PASSWORD` authentication as `scripts/announce.ts`.
The account must be on the admin allowlist.

Alternatively, enable a temporary bearer credential scoped **only** to this
endpoint. Keep the token out of shell tracing, logs, CSVs, and the repository.
The Worker secret and presented token must each be at least 32 characters;
unset or short secrets disable bearer access. Invalid tokens do not authorize
requests; existing admin sessions continue to work independently.

```sh
export DOTFLOWY_RECONNECT_TOKEN="$(openssl rand -hex 32)"
printf '%s' "$DOTFLOWY_RECONNECT_TOKEN" | bunx --no-install wrangler secret put RECONNECT_NOTICE_TOKEN
bun scripts/reconnect-notice.ts /home/ubuntu/private/reconnect-cohort.csv --api https://app.dotflowy.com --dry-run
bun scripts/reconnect-notice.ts /home/ubuntu/private/reconnect-cohort.csv --api https://app.dotflowy.com --send
bunx --no-install wrangler secret delete RECONNECT_NOTICE_TOKEN
unset DOTFLOWY_RECONNECT_TOKEN
```

Run this sequence only as an authorized operator after deployment and review.
The script prefers `DOTFLOWY_RECONNECT_TOKEN` when set, requiring no cookie or
password. Remove the Worker secret promptly after sending, even if a batch
fails, and investigate outcomes before enabling it again for failure-only retries.
With the secret unset, only the existing admin-session gate is available and
non-admin requests return 404. Token comparison uses constant-time comparison
of SHA-256 digests. Wrong, short, or malformed bearer credentials also return
404 unless independently authorized by an admin session.

```sh
bun scripts/reconnect-notice.ts /home/ubuntu/private/reconnect-cohort.csv --api https://app.dotflowy.com --dry-run
bun scripts/reconnect-notice.ts /home/ubuntu/private/reconnect-cohort.csv --api https://app.dotflowy.com --send
```

The default is dry-run; only explicit `--send` can send. Review the dry-run copy
and recipient count first. The route accepts 1–50 email entries and normalizes
and deduplicates them. Results are masked and numbered in CSV order after
deduplication. No recipient addresses are logged by this flow. Missing email
bindings return `simulated` without logging the message. Sends are sequential
and awaited so the response contains each recipient's accepted/failed/simulated
outcome; using `ctx.waitUntil` alone would return before those outcomes exist.
`accepted` means provider acceptance, not inbox delivery.

There is no database tracking or automatic retry. Save the results privately.
For failures, prepare a new CSV containing **only failed recipients** and run
dry-run then send on that file; never resend the original successful batch.
If a response is lost, outcomes are unknown: investigate before retrying to
avoid duplicate mail. The endpoint never reads the old OAuth tables and does
not reuse waitlist notification flags. No notice is sent by deployment itself.

## Testing

A test earns its place by catching a regression nothing cheaper would catch.
More green checks are not more confidence: every test costs run time and edit
time. Write fewer, longer tests. While you build, write whatever tests check
your work; a later pruning pass decides which ones stay. These rules adapt Kent C. Dodds'
[testing principles](https://github.com/kentcdodds/kody/blob/main/docs/contributing/testing-principles.md).

### Pick the lightest flavor that can falsify the behavior

| Flavor                              | Use it for                                                                                                                 | Command                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Unit, `*.test.ts` beside its module | Pure logic: `tree.ts`, parsers, tokens, the Worker planners and schemas.                                                   | `bun run test`          |
| Worker, `worker/*-real.test.ts`     | The bundled Worker and its Durable Objects under Miniflare, with no browser: HTTP, auth, and storage together.             | `bun run test`          |
| CLI, `cli/test/`                    | The built executable against loopback fixtures.                                                                            | `bun run test:cli`      |
| Contract, `contract/`               | The built CLI against the real Worker MCP handler, including search pagination and moves with a lost reply.                | `bun run test:contract` |
| Playwright, `e2e/*.spec.ts`         | A few user-critical journeys, and behavior only a real browser shows: caret, contentEditable, layout, the collection path. | `bun run test:e2e`      |

Unit tests reach pure functions; the DOM path belongs to Playwright, because a
mocked DOM proves only the mock. When an e2e case is really exercising a parser
or planner, test that function in `bun test` and keep only the journey in the
browser.

### Write each test as one workflow

- **One test is one workflow**: setup, actions, then every assertion that
  proves it. Read it like a manual tester's script.
- Write flat top-level `test(...)` calls with the setup inline, so each test
  reads top to bottom on its own. For many input-output pairs of one function,
  use one table test (`test.each`).
- **Every assertion needs an independent oracle**: a literal, or a value you
  derive by hand. An expected value from the code under test, an exported
  constant, or a copy of the production helper agrees with the bug. Write
  `NOW - 30 * DAY_MS`, not `NOW - RESTORE_WINDOW_MS`.
- **One behavior, one home.** Test it beside the module that owns it. A
  re-export inherits its source's tests.
- Assert on what callers and users rely on. Copy, error message wording,
  styling, animation timing, and facts the type checker enforces stay unpinned.
- Test paths a caller can reach. An edge case or fallback that no input can
  trigger stays untested.
- An absence assertion runs on a path that can still show the thing: empty
  versus populated, admin versus user.
- **A perf guard asserts a countable invariant**, such as a render or
  registration count, never a wall clock.

### Hold Playwright to a high bar

- Grow an existing journey before you add a spec. Add a spec only when the flow
  is user-critical and no faster test can cover it.
- A bug fix gets its regression test at the lowest layer that reproduces it.
- Locate by role or label (`getByRole`, `getByLabel`); reach for a CSS locator
  only when no accessible one exists. Press `ControlOrMeta+…`, never a bare
  `Meta+`.
- Wait on state (`expect(...)` retries, `expect.poll`), never on a fixed
  `waitForTimeout`. CI warns on new `waitForTimeout` and `Bun.sleep` calls in tests.
- A full `goto` or `reload` completes before the lazy editor and initial sync.
  For a seeded outline, use `openSeededOutline` for navigation, or explicitly wait
  for a surviving editor/title anchor after `reload`, **then** assert saved
  content, identity and absence. Use the existing test budget for mounting,
  not an interaction assertion's five seconds. Do not reseed on reload, widen
  budgets, or replace persistence assertions with readiness alone. Deliberately
  held loading/redirect tests keep their own state gates.
  `e2e/bootstrap-readiness.spec.ts` holds one lazy bootstrap to check this
  contract; run it with `bun run test:e2e:app e2e/bootstrap-readiness.spec.ts`.
- **CI's `quality` gate requires all checks and the full browser regression.**
  Nonbrowser checks and the real-Worker suite each run once on their own runner,
  alongside ten isolated app runners: eight run one shard of the Chromium project
  each, and two split the WebKit projects. The Chromium shards use two workers and
  the WebKit runners one. All use zero retries and
  retained failure traces. Every app test runs on exactly one of them, which
  `bun run check:e2e-lanes` verifies; each stops at its first failure without
  canceling the others. `scripts/e2e-shards.ts` fills the Chromium shards by
  the recorded time in `e2e/shard-timings.json`, whole spec files at a time. A
  spec with no timing still lands in a shard. Stale timings unbalance the
  shards but cannot drop a test. To refresh them, download a green run's
  reports with `gh run download <run-id> -D <dir>` and run
  `bun scripts/e2e-shards.ts record <dir>`. Per-test JSON timing reports
  are uploaded on every run. Deployment requires `quality` to succeed before
  preparing a release, even when the source push bypassed local hooks.
  PRs run CI directly; `main` uses deployment's exact-commit call, not a second
  standalone CI run. New PR revisions cancel superseded CI and CLI runs;
  a separate production job watches `main` every 20 seconds for up to 30 minutes
  during quality checks. If `main` advances, it asks GitHub to cancel the stale
  run. The release job checks again before preparation, during candidate validation
  and before promotion. Once promoted, publishing and migrations run uninterrupted.
  The full app run includes the editor performance cases; use `bun run test:perf`
  for focused local iteration, not a duplicate CI run.
  `bun run test:e2e:app` is the app-only run;
  `bun run test:e2e` also runs the isolated real-Worker suite. Use
  `--workers=2` only when the machine has spare capacity. Both suites default to
  one worker; `bun run test:e2e:serial` also explicitly pins the app worker count.
  Investigate contention failures rather than masking them with retries.
  The app suite builds and serves its own bundle
  on port 3210; kill a zombie or set `E2E_PORT`. For a caret, set the
  Selection range directly. `toHaveText` normalizes whitespace.

### Test within a medium Orb's budget

A medium Orb exposes 4 CPUs and 8 GB of host RAM, but command workloads can have
a smaller cgroup limit: the investigated Orb allowed 6 GiB. Inspect
`/proc/self/cgroup` and the ancestor slice's `memory.max`, `memory.current`, and
`memory.events`; host free memory and summed process RSS do not measure that
budget. The cgroup count includes filesystem cache; inspect `memory.stat`'s
`anon` and `file` values and event deltas before attributing usage to live
processes. CPU at 100% alone does not establish memory pressure.

Root build, test, and typecheck scripts automatically share one heavy-work lane
when `AMP_ORB` is set. The native `flock` lock is shared across worktrees and
lives in the Orb's shared temporary directory. It is released when the command
exits; nested commands inherit it. `cf:dev` rebuilds use the same build script.
Outside an Orb, the wrapper runs commands directly.
For direct tools or package-local commands, use
`bun scripts/heavy-lane.ts <command> [args...]`. Different `E2E_PORT` values
prevent port collisions, not resource contention.

- During iteration, run the affected files before the full gate:
  `bun scripts/heavy-lane.ts bun test ./src/data/tree.test.ts` or
  `bun run test:e2e:app e2e/keyboard-nav.spec.ts e2e/typing-suggestions-webkit.spec.ts`.
  Each default app invocation builds a fresh bundle. Group specs that need the
  same revision and flags, even across browsers. Keep before/after runs separate.
- Keep the one-worker browser default. Each extra worker adds a test process
  and a browser process tree alongside the shared app server. The real-Worker
  suite already uses one worker, and `test:e2e` runs the two suites in sequence.
  CI sharding uses separate machines, not additional workers inside one Orb.
- Stop idle development services before the full browser run. Playwright owns
  its app server; the app fixtures mock the data API, and the real-Worker suite
  owns an isolated Miniflare runtime. Neither needs a separate `cf:dev` server.
  In an Orb, inspect `amp orb service list` and stop only services you own with
  `amp orb service stop <name>`.
- Keep coverage, Playwright UI mode, and traces off during routine runs.
  The existing config records a trace on the first retry, not for every test.
  For a focused failure, opt in with `--trace=retain-on-failure`.
- Orb setup selects the pinned Bun for both login and non-login shells and
  installs Chromium Headless Shell, WebKit, and their Linux dependencies.
  For headed Chromium or Playwright UI mode, run `bunx playwright install chromium`
  first. Resume does not reinstall browsers. Verify `command -v bun` and
  `bun --version` before benchmarking.

Sustained memory pressure, killed processes, and contention-induced timeouts
are reasons to reduce overlap, not to increase retries or timeouts. Lowering
browser concurrency trades throughput for memory headroom without skipping tests.

### Keep test seams out of production

Ask: would production keep this code if every test were deleted? If not, it
belongs in the test file or `e2e/fixtures.ts`. Reach behavior through public
interfaces, the Effect `TestClock`, and fixture route mocks.

### Prune

A test that was valuable when written is not valuable forever. When asked to
prune or tighten tests:

1. Read each test in scope against every rule in this section.
2. Rewrite or move a test that breaks a rule while preserving distinct reachable
   setups. Delete it only when another test provides equivalent coverage or the
   path is no longer reachable. Move an e2e case that only exercises logic down
   to `bun test`. Delete a test that only checked work in progress, such as one
   proving a removed feature is gone.
3. Run `bun run test`, plus each e2e spec you changed.

The pass is done when every remaining test satisfies every rule, the PR
description lists what you deleted, consolidated, and kept (each deletion names
the rule it broke; each kept test that looks borderline says why it stays), and
the gates are green. Line reduction is not a completion criterion.

## Before you ship or open a PR

Run the tests and browser specs for the behavior you changed. Inspect visible
changes. Keep staged formatting and linting on commit. After integrating the
latest `main`, push from a clean checkout of the exact outgoing commit. Husky
compares it with the remote tip, checks changesets, and runs relevant typechecks,
Effect diagnostics and affected tests. A topic push leaves these to PR checks.
GitHub runs the full suite before deployment. A push can succeed while the
release fails. Check the production workflow before calling a change live.

Use these commands for focused checks and to reproduce CI failures:

```sh
bun run fmt:check       # Bun formatter with .oxfmtrc.json
bun run lint            # Bun lint over src, worker, contracts and CLI
bun run typecheck       # app (DOM libs)
bun run typecheck:worker # worker/ (workers-types)
bun run typecheck:test  # unit tests (Bun types)
bun run typecheck:e2e   # app Playwright specs and fixtures, no browser
bun run check:effect    # errors-only Effect diagnostics (install CLI deps first)
bun run test            # bun test — unit tests plus the Miniflare Worker suite (src + worker/)
bun test scripts/pre-push.test.ts scripts/release.test.ts scripts/shortcut.test.ts scripts/heavy-lane.test.ts
bun run check:docs      # doc links, skill names and descriptions, Claude skill links
bun run check:e2e-lanes # every app browser test runs in exactly one CI lane
bunx changeset          # describe your change for the changelog (see below)
bun run check:changeset # verify the committed branch carries that decision
```

CI and orb setup read the Bun version from the root `package.json`. Each
typecheck uses `bun check -i` with its own tsconfig and ignored incremental
cache. Pass `--force` to recheck every file. The CLI uses `bun build --check`
to emit separate JavaScript modules for Node. Editors and other tools can still use `typescript`.

`bun run fmt` formats files with Bun. The pre-commit hook uses `lint-staged`
to keep unstaged edits out of partially staged files. The required `bun run lint`
runs `bun lint --no-script` with `.oxlintrc.json` and Outtrue’s recommended preset.
Shared controls live in [the UI index](src/components/ui/INDEX.md). Plugins
consume the subset exported by `src/plugins/kit.ts`.

`bun run lint:promises [base]` reports floating promises as warnings using
`bun lint --no-script --type-aware`. `--no-script` bypasses the root `lint` script.
Install CLI dependencies as below for CLI changes.
It checks whole JS/TS files in the normal lint paths changed since the merge
base with `origin/main` (or the supplied ref), including staged, unstaged and
non-ignored untracked files. Use `HEAD` for local edits only. Git and tool
failures exit nonzero locally. CI times the report against the PR base SHA or,
for direct pushes, the previous `deploy/validated-source` checkpoint. The
report never blocks deployment.

Findings can predate the diff. Check who handles rejection and whether the
caller depends on completion. Note confirmed defects and intentional exceptions
in review before considering a gate. Don't add `void` just to silence a warning.

`check:effect` runs the pinned Effect language service separately from `bun check`,
without modifying installed tools. It catches valid TypeScript that fails to
run an Effect, including a discarded call or `yield` where `yield*` is needed.
CI runs it against the app, Worker, and unit and CLI test programs; warnings
and style suggestions are not gating. To run it locally, first install CLI deps
with `bun install --cwd cli --frozen-lockfile`. The root frozen install supplies
both the diagnostic binary and Effect's source and examples.

When changing checkers, compare project-owned file membership and introduce a
deliberate type error in each program (app, Worker, unit tests, e2e, landing,
CLI source and CLI tests). Check that a warm cache catches the error and
clears it after the fix. Treat any nonzero status as failure. The CLI matrix
also checks the built package on Linux and Windows with Node 22 and 24.

Then **run the app**: before calling an observable change done, drive it in
`bun run cf:dev` — or exercise it through an e2e spec — and confirm the
behavior. Green gates are necessary, not sufficient. Skip only for changes with
no runtime surface (docs, types, tooling).

For a visible change, derive a state matrix from every styling branch the diff
adds or changes. Exercise and inspect each visually distinct state; the default
state cannot verify selected, active, loading, error, or responsive variants.

E2E tests use Chromium, plus a WebKit regression for touch selection in typing
suggestions. Install both with `bunx playwright install chromium webkit`.
Linux WebKit does not reproduce the iPhone keyboard or safe-area behavior.

### Focused Effect feedback

After `bun install --frozen-lockfile`, run `root=$(bun run effect:src)` and read `"$root/AGENTS.md"`. Follow its links into `ai-docs/src/` and check the implementation in `src/` under that same root. For example, `src/http/HttpClient.ts` marks APIs unstable and `ai-docs/src/50_http-client/10_basics.ts` shows the public import from `effect/http`.

The installed package omits upstream tests. Get the installed version with `bun -p 'require("effect/package.json").version'` and read `packages/effect/test/` at the matching `effect@<version>` tag in [Effect-TS/effect](https://github.com/Effect-TS/effect). If the tag is missing, rely on the installed source rather than assuming `main` matches.

`bun run effect:review --file src/data/effect-bridge.ts` prints JSON from the same locked `@effect/tsgo` and plugin configuration as CI. It includes warnings and suggestions for review. Only errors fail the check.

To try the checker without editing application code, run this disposable example from the repository root. The first scan should report `floatingEffect` and exit 1 because the log never runs. The second should exit 0 after `yield*` runs the log.

```sh
(
  mkdir -p .amp/in/orb-backup || exit 1
  dir=$(mktemp -d .amp/in/orb-backup/effect-review.XXXXXX) || exit 1
  trap 'rm -f "$dir/example.ts"; rmdir "$dir"' EXIT
  for prefix in '' 'yield* '; do
    printf 'import { Effect } from "effect";\nexport const save = Effect.gen(function* () {\n  %sEffect.log("saved");\n});\n' "$prefix" > "$dir/example.ts"
    status_code=0
    bun run effect:review --file "$dir/example.ts" || status_code=$?
    echo "exit=$status_code"
  done
)
```

From the repository root, set `target` to the source file you will change and run this block with `phase=before`. After editing, run it again with `phase=after`, keeping the target and plugin options unchanged. Use a task-specific output directory so another task's captures stay intact. If you already edited without a baseline, say that the before capture is unavailable rather than claiming a before/after improvement.

```sh
phase=before
target=src/data/effect-bridge.ts
out=.amp/in/orb-backup/effect-review
mkdir -p "$out"
exit_code=0
bun run effect:review --file "$target" \
  > "$out/$phase.json" 2> "$out/$phase.stderr" || exit_code=$?
printf '%s\n' "$exit_code" > "$out/$phase.exit"
printf 'Effect diagnostics exit=%s; output=%s\n' "$exit_code" "$out/$phase.json"
```

The `.exit` file records the status even though the block continues. Read `.stderr` if execution fails or JSON is missing. Run `bun run effect-tsgo --version` to identify the tool. Use exactly one scope per scan.

- **Check coverage first.** Read `summary.filesChecked`, `totalFiles`, and `filesWithoutPlugin`, then the `files` list and its detected/supported Effect versions. Confirm the intended files were checked with a supported version and no plugin skips. A zero exit status alone is insufficient.
- **Choose the owning program.** `--file` checks only that file. For test files, shared changes or program-specific types, run `bun run effect:review --project tsconfig.test.json` or substitute the owning tsconfig. Inspect findings on touched paths and affected consumers. The regular gate covers app, Worker, unit tests and CLI source/tests. Scan other Effect code, such as e2e or standalone scripts, separately.
- **Compare findings, not offsets.** Compare before/after entries by file, rule `name`, and `message`; line numbers can move. Inspect new or changed findings on touched paths, including shared consumers when applicable. Prioritize schema acceptance, error-channel specificity, and runtime/lifetime boundaries. Suggestions about spelling or unstable APIs are not proof of a bug. Check the surrounding contract before changing an intentional throw adapter, `waitUntil` boundary, or guarded sync decoder; record why retained findings are acceptable. JSON provides source ranges and explanations, not automatic edits.
- **Close the loop.** Run `bun run check:effect`, the affected ordinary typechecks, and behavioral tests for the change. Report the scope and tool version, before/after findings and exit statuses, which checks passed or failed, retained findings with reasons, coverage gaps, and the next action (or none). Separate checks you ran from checks you could not run. Diagnostics mode emits only Effect findings, not ordinary TypeScript errors; a clean scan does not establish persistence, cancellation, concurrency, authorization, or product behavior. Those still need tests and review.

### Package checks

Run the root gate above, plus the checks for the package you changed. Commands
below run from the repository root. Root CI's `quality` job already runs CLI
lint through `bun run lint`; `lint:cli` is the focused local command.

| Surface | Additional checks                                                                                                       | Runtime or fixtures                                                                                                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Editor  | `bun run test:e2e:app e2e/<name>.spec.ts --workers=1`                                                                   | Playwright builds and serves a development-mode bundle on `E2E_PORT` (default 3210). [`e2e/fixtures.ts`](./e2e/fixtures.ts) mocks the data API.                                                                     |
| CLI     | `bun run lint:cli`, `bun run build:cli`, `bun run typecheck:cli`, `bun run test:cli`, `bun run --cwd cli check:package` | Install `cli/` dependencies first with `bun install --cwd cli --frozen-lockfile`. Tests run the Node executable against loopback fixtures. The [live test](./cli/README.md#development-and-verification) is opt-in. |
| Landing | `bun run --cwd landing typecheck`, `bun run --cwd landing build`                                                        | Install `landing/` dependencies first. Inspect the rendered change at desktop and mobile widths.                                                                                                                    |

E2E tests run against a development-mode bundle.
`scripts/e2e-bundle.ts` builds it once per run into
`node_modules/.cache/e2e-bundle` and serves it; `dist/` is untouched. Set
`E2E_SERVER=dev` to drive the Vite development server instead while you iterate
on one spec. `import.meta.env.DEV` is true in both. A spec may import a source
module inside the page by URL, such as `import("/src/data/history.ts")`; the
bundle emits every `"/src/…"` path that appears in `e2e/*.ts`. Before you record
a position to compare against later, call `outlineRevealed(page)`: the outline
rises 4px as it replaces the skeleton. Quick-add's deferred-resolve tests
hold the real Daily claim request through `holdDailyClaims` in the fixture;
they do not require development-only app hooks. The server rejects a busy port
instead of adopting another checkout's server; set `E2E_PORT` for concurrent runs.

### Profile editor performance

Run `bun run test:perf` after changing editor rendering, subscriptions, or
virtualization. This browser suite runs locally and in CI. It checks render isolation, layout-cache
reuse, resize behavior, mounted-row bounds, and hotkey registration counts.
The day-stream guard must observe real editor renders before asserting that
unchanged content and layout stay cached. It adds no production counters.

Use [React Doctor](https://www.react.doctor/docs/overview/quickstart) for two
different tasks:

- **Static audit:** `bunx react-doctor@0.9.18 --scope changed --base HEAD --verbose --no-score --no-supply-chain`
  checks uncommitted tracked changes against `HEAD`. For a branch audit, use
  `--base origin/main`. Treat findings as hypotheses, not measured costs. Keep
  the editor's manual memos: removing them caused about 600 row renders per
  keystroke instead of two in a 300-node outline. Recheck typing with the
  performance harness before changing memo boundaries. Removing the compiler
  opt-out in [OutlineEditor](./src/components/OutlineEditor.tsx) froze the
  virtualized window. Check that scrolling renders new rows before changing it.
- **Runtime profile:** with `bun run cf:dev` running, use
  `bunx react-doctor@0.9.18 scan http://localhost:8787 --trace-out /tmp/dotflowy-scroll.json.gz`.
  Sign in in the profiler's browser, open a populated Daily note, reproduce one
  interaction, then press Enter in the terminal to finish. Profile typing and
  scrolling separately. Chrome DevTools Performance and React DevTools Profiler
  are alternatives. Keep traces private: they can contain URLs and outline data.

Compare the same outline, viewport, and interaction before and after a fix.
Distinguish viewport renders, new mounts, and real resizes from unchanged-content
renders and full-list rebuilds. Test a populated day, empty days, loading earlier
days, and viewport resizing. Preserve a countable regression guard rather than
a machine-dependent millisecond budget. React Doctor remains a manual audit;
CI includes these guards in the full app suite, without a duplicate focused run.
Failed shards retain browser diagnostics, including first-failure traces, for
seven days in the `e2e-failure-traces-<shard>` artifact.

For repeatable large-outline measurements, run `bun run bench:outline` against
`bun run cf:dev` (or a production build served by `vite preview` on port 8787).
If you use `vite preview`, restart it after each build so it loads the new assets.
The harness uses synthetic 10k and 100k outlines with mixed and wide sibling
lists. It mocks auth, HTTP, and WebSocket transport through `e2e/fixtures.ts`;
it does not write to your account or measure backend latency.

```sh
LABEL=before bun run bench:outline
# Rebuild with the change, then repeat with no other benchmarks running.
LABEL=after bun run bench:outline
# Optional CPU profile of one action, separate from the timing comparison:
LABEL=profile REPEATS=1 SIZES=100000 TOPOLOGIES=mixed PROFILE_ACTION=drag bun run bench:outline
```

JSON results go to `/tmp/dotflowy-benchmark` (`BENCH_OUT` overrides it).
`BENCH_URL`, `CHROME_PATH`, `SIZES`, `TOPOLOGIES`, and `REPEATS` override the server,
browser executable, node counts, tree topologies, and repetitions. Defaults use three
fresh browser contexts per topology and size. Actions cover typing, filtering,
keyboard reorder, drag, paste, undo, and redo; paste/history checks compare all
persisted fields except `updatedAt`. Set `TYPING_ONLY=true` for a focused load
and typing comparison. `PROFILE_ACTION` accepts comma-separated action names.
CDP `taskMs` includes the action, its DOM
check, and two animation frames. It measures main-thread CPU, not INP or actual
paint latency. Compare medians and raw samples; three repetitions cannot
establish p95. Keep CPU profiles separate because profiling adds overhead.

The default seed uses `updatedAt: 0`, like the other browser fixtures. Also run
with `SEED_UPDATED_AT=1700000000000` to compare timestamp-sized inputs. The first
edit changes zero into an epoch timestamp; Chromium's object-copy costs can
differ substantially between these cases. Keep both results rather than
discarding the zero-timestamp stress case.

### Review and release conventions

Rules of thumb:

- **Every direct push to main or PR carries a new changeset.** `bunx changeset` writes a fragment saying what
  changed and how loudly — `major` when a reader has to _do_ something, `minor` for
  a new capability, `patch` for a fix. If the change isn't news (a `chore:`, a refactor),
  say so with `bunx changeset --empty`. Commit the fragment, then run
  `bun run check:changeset` for PRs. Direct pushes and deployment run
  `bun scripts/check-source-changesets.ts <base-sha> <head-sha>` against committed
  history. Releases are cut with `bun run release` — **never
  `changeset version` directly**, which would delete the fragments before they're
  archived.

- **The CLI has a second, independent Changesets project.** A change to packaged
  CLI behavior also runs `cd cli && bun run changeset`. This includes `cli/src/**`,
  the packaged `cli/README.md` and `cli/LICENSE`, and meaningful published package
  metadata. The generated version bump and development-only scripts,
  devDependencies, tests, and release machinery are exempt. The root fragment
  describes the app/repository change; the CLI fragment chooses the public npm
  package's semver and feeds `cli/CHANGELOG.md`. Shipping the source to `main`
  approves publication. The production workflow promotes the checked version
  and starts `CLI Release` without a second PR. See
  [CLI release handoff](#cli-release-handoff).

- **react-doctor is an occasional manual audit, not a gate** — its accepted
  editor false-positives (the deliberately kept manual memos) are known noise
  on every run, so it stays out of the recurring validation set.
- **Session handoffs.** `HANDOFF.md` is transient branch-local build state.
  Commit it on the branch; delete it in the shipping PR. It must not reach
  `main`.
- **`src/routeTree.gen.ts` is generated** — never hand-edit. After adding or
  renaming a file in `src/routes/`, run `bun run dev` once to regenerate it.
- **Documentation Freshness.** If you change a documented fact (a command, a
  path, repo structure), fix the affected doc (`AGENTS.md` and/or `README.md`)
  in the same change. Ask first before changing policy, philosophy, or
  positioning.

## CLI release handoff

After shipping packaged CLI changes to `main`:

1. Follow `App Release and Deploy` through promotion. Its summary identifies
   the CLI version and commit dispatched for publication. If a newer merge
   supersedes this run, follow the queued run on current `main` instead.
2. Follow `CLI Release` on `main` through its publish job. Verify the exact
   version from the promoted `cli/package.json` with
   `npm view dotflowy@<version> version` and verify the matching
   `dotflowy@<version>` GitHub Release. Report **published** only after those
   checks succeed; otherwise report the failed or pending stage. For partial
   release recovery, [rerun the publish job](#cli-release-setup) for the same version. Never move an existing tag.
   If dispatch failed before creating a run, start `CLI Release` on `main` with
   no inputs to recover the current version. Verify npm and the GitHub Release
   before restarting any production deployment blocked on the next CLI bump.

## CLI release setup

The repository contains the whole pipeline, but these account-level settings
must be configured before it can publish. Do not store a
PAT or npm token as a workaround.

1. Allow the production workflow to dispatch `CLI Release` with `GITHUB_TOKEN`
   (`actions: write`). No separate GitHub App is required.
2. Create a GitHub Environment named exactly `npm`. Restrict deployment branches
   to `main`, but add no required reviewers or wait timer. Approval to ship to `main`
   is the human approval, so the environment must not add a second approval.
3. Verify exact candidate validation and promotion as described in
   [deployment checks](./docs/deploying.md).
   Requiring hosted checks before source pushes would block direct shipping.
   Deployment requires the five CLI results on the prepared candidate instead.
4. After this pipeline is on `main`, bootstrap the unclaimed npm package once
   from a clean, current `main` checkout. Use Node 24 and npm 11.5.1+ with an npm
   owner account protected by 2FA. Record `git rev-parse HEAD` as the bootstrap
   commit, and do not commit or merge anything between this publish and step 6.

   ```sh
   cd cli
   bun install --frozen-lockfile
   bun run build
   bun run typecheck
   bun run test
   bun run check:package
   git rev-parse HEAD
   npm publish --access public
   ```

5. On npmjs.com, open `dotflowy` package settings and add a GitHub Actions Trusted
   Publisher with organization/user `cameronapak`, repository `dotflowy`, workflow
   filename `cli-release.yml`, environment `npm`, and direct `npm publish`
   allowed. Then set Publishing access to **Require two-factor authentication and
   disallow tokens**. No npm credential belongs in GitHub.
6. Manually run the `CLI Release` workflow once with `bootstrap_commit` set to
   the exact SHA recorded in step 4. It verifies the published `0.1.0`, creates
   `dotflowy@0.1.0` at that commit if absent, and creates the matching GitHub
   Release. Later releases need no manual dispatch or commit input.

The publish job is safe to rerun. It rebuilds and retests on Linux Node 24, skips
an npm version that already exists, repairs a missing tag or GitHub Release, and
fails rather than moving a conflicting tag.

## Conventions worth knowing

- **Skills first.** Use matching skills already listed in context. If none
  matches, run `bunx @tanstack/intent@latest list` once and load a relevant skill
  if one fits (see the Skill Loading block in `AGENTS.md`).
- **The typed-error channel in Effect is the error model.** See [focused Effect feedback](#focused-effect-feedback) for source and diagnostics. `kv-api.ts` must keep throwing because TanStack DB rolls back on throw.
- **Plugins** live in `src/plugins/<name>/`; adding a feature is a folder plus one
  line in `src/plugins/index.ts`.
- **Structural edits are atomic; field edits are direct.** Tree-shape changes
  go through `runStructural` at the call site, not inside `mutations.ts`.
  Field edits stay a direct PATCH.
- **After `bun add` of a React-importing package**, clear `node_modules/.vite`
  if the dev server dies on an invalid hook call.
- **Capture a repeated incantation** in a `package.json` script or a config
  file. Reach for `scripts/*.ts` only when there is no config home.

## Deploying

Pushing or merging to `main` approves automatic app release and deployment: quality checks,
both builds, five real CLI checks on the exact candidate SHA, atomic promotion,
GitHub Release, landing deploy, D1 migrations, then app deploy. Pending runs use the newest
`main`; failures stop without automatic rollback. Setup and retry steps:
[`docs/deploying.md`](./docs/deploying.md#automatic-production-deployment).

For a manual or self-hosted deploy: `wrangler login`, set the production secrets,
run `bun run db:migrate:remote` **before** the first deploy, then `bun run deploy`.
The separate landing command is `bun run --cwd landing deploy`. Manual deploys
ship whatever is checked out. CI applies pending D1 migrations before deploying
the app; the Cloudflare CI token needs account-level D1 Edit permission.
Data backfills remain separately approved manual operations.

## Questions

Open a GitHub issue. Agents should follow the [issue tracker conventions](./docs/agents/issue-tracker.md).
