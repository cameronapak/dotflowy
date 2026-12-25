# Dotflowy

Dotflowy is an outliner: nested bullets, per-user sync, and a plugin-extended editor. It is a React SPA with no SSR, on Cloudflare Workers. Each user's outline lives in its own Durable Object.

Keep this file brief. Put task-specific guidance behind a pointer.

## Gotchas

- **Local dev is `bun run cf:dev` on port 8787.** `bun run dev` on :3000 has a broken database on Cam's machine. Why, and the rest of setup: [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## Guardrails

- **Own technical decisions.** Make reversible choices within the requested scope. A past preference alone doesn't require approval to try a compatible alternative. Ask Cam about unresolved product, policy, irreversible, security, or materially ambiguous decisions. Existing delivery approvals and verification requirements still apply.
- **Keep constraints with their owners.** Update affected tests, contracts and guides together. Where the reason isn't obvious, explain the failure a change could cause beside the code or in the relevant runbook. Leave decision history in Git.
- **Grilling is optional.** Use `/grill-with-docs` when Cam requests it; recommend it when you identify a genuinely consequential unresolved tradeoff. Use [domain-modeling](./.agents/skills/domain-modeling/SKILL.md) independently for terminology.
- **There is no client-side data migration.**
- **Key the DO through `resolveUserId`**, never the email. The one exception is the owner-continuity bridge to `'default'`.
- **The `/api` session check trusts the server session.**
- **The SSRF guard in `worker/unfurl.ts` revalidates every redirect hop.**
- **Google uses `disableSignUp: !isSignupOpen(env)`**, never `disableImplicitSignUp`. Signup gates fail closed: `SIGNUP_OPEN` must be the exact literal `"true"`. There are no invite codes. Admin routes return 404.
- **Send all transactional email through `worker/email.ts`.** Park sends on `ctx.waitUntil`.
- **Decode request bodies against Effect Schema.**
- **The app is a pure static SPA.** Code that touches `nodesCollection` stays off the server and render pass.
- **Classic is the only browser and MCP backend.** Retained storage, applied migration history, and backups need separate approval for destructive cleanup ([retention safeguards](./docs/runbooks/offsite-backup-r2.md#retired-storage)).
- **Documentation Freshness.** If `AGENTS.md` or `README.md` becomes false about a path, command, or tool, correct it in the same change. Ask first before changing policy, philosophy, or positioning.
- **Run the app before calling an observable change done.** Drive it in `bun run cf:dev` or an e2e spec.

## Design

For app UI changes and reviews, read [DESIGN.md](./DESIGN.md) for tokens, interaction patterns and responsive checks.

## Architecture

Find owners and tests by task: [`architecture task map`](./docs/architecture.md#task-map). Data model, new `Node` field, tree reads: [`docs/architecture.md`](./docs/architecture.md). **`rootId` is route-owned.** Setup and local dev: [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## Task guidance

Use the matching local skills together when a change crosses boundaries. If a skill isn't listed by your agent, read its linked file directly. Use Intent for package guidance the local skills don't cover.

- Browser, Worker, MCP or CLI operation: [add-a-capability](./.agents/skills/add-a-capability/SKILL.md). Trace each affected caller to the shared rule and check permissions at the server.
- Lost edits, retries, Undo or reconnects: [durability](./.agents/skills/durability/SKILL.md). Distinguish server commit, HTTP acknowledgement, sync cursor and visible rows.
- Worker SQL, pagination or slow reads: [query-design](./.agents/skills/query-design/SKILL.md). For browser collections use [db-core](./.agents/skills/db-core/SKILL.md).
- Keep selection transitions in XState and socket lifetime in Effect.
- Plugin, seam, token, kit UI, caret or keymap: [plugins guide](./docs/plugins.md). **A node renders in three places.**

## Verification

- In an Orb, pass compatible app specs to one `bun run test:e2e:app` command so they share a build. See the [Orb test budget](./CONTRIBUTING.md#test-within-a-medium-orbs-budget).
- Reproducing failures or writing, reviewing or pruning tests: [test-behaviour](./.agents/skills/test-behaviour/SKILL.md) and [testing rules](./CONTRIBUTING.md#testing). **A perf guard asserts a countable invariant.**
- Test a user-visible failure no cheaper check catches, especially auth, destructive writes, retries, resolution and external formats. Extend an existing case first. Cover each behavior at the lowest layer that can reproduce it. For bug fixes, watch the regression test fail without the fix.
- Effect code: load [effect](./.agents/skills/effect/SKILL.md) and read `$(bun run effect:src)/AGENTS.md` before editing. Use Effect for effectful work, including unstable APIs when they fit. **The typed-error channel is the error model.** Run [effect:review before and after](./CONTRIBUTING.md#focused-effect-feedback), then `bun run check:effect`.
- Code review: use `/code-review` when available. For auth, SSRF, Worker-to-DO trust or signup gates, use `/security-review` when available and check the [security model](./SECURITY_MODEL.md) directly.

## Billing

Entitlements and checkout: [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## Release

Every direct push to `main` or PR needs a new root changeset, including an empty one for changes that are not news. Follow [local checks and shipping](./CONTRIBUTING.md#before-you-ship-or-open-a-pr). Use `bun run release` for app bumps so changesets are archived before deletion.

- **CLI delivery:** shipping packaged CLI changes to `main` starts automatic npm publication. Follow the [CLI release handoff](./CONTRIBUTING.md#cli-release-handoff) and report the verified npm version or the failed stage; an app deploy or green version job is not CLI publication.

## Landing

Landing site (`landing/`, dotflowy.com): Geist only, no mono. Accents match the app palette. Feature bullets stay vertical on desktop. Keep "Workflowy alternative" out of the H1 and the footer brand row. Icons in the app: free MIT Hugeicons (`@hugeicons/react`, `@hugeicons/core-free-icons`) at default stroke.

## Tooling

**Availability takes precedence over the generated guidance below.** Use FFF
and CodeGraph when their tools are available in this session. If absent, use
scoped `rg` / `rg --files` for exact searches. Use Finder for behavior-level
discovery when available. A `.codegraph/` directory alone does not provide an MCP tool.

Apple Shortcut authoring: load the repo-local
[Cherri skill](./.agents/skills/cherri/SKILL.md) and follow
[`docs/ios-shortcut.md`](./docs/ios-shortcut.md) for the pinned compiler and
Apple-only signing workflow.

The three blocks below are written by their own tools. The `:start` and `:end`
markers are how each tool finds its block to replace. Never hand-edit inside
them, and never drop the markers: without them the next run appends a duplicate.

<!-- intent-skills:start -->

## Skill Loading

Before substantial work:

- Skill check: run `bunx @tanstack/intent@latest list`, or use skills already listed in context.
- Skill guidance: if one local skill clearly matches the task, run `bunx @tanstack/intent@latest load <package>#<skill>` and follow the returned `SKILL.md`.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.

<!-- intent-skills:end -->

<!-- codegraph:start -->

## CodeGraph

This project has a CodeGraph MCP server (`codegraph_*` tools) configured. CodeGraph is a tree-sitter-parsed knowledge graph of every symbol, edge, and file. Reads are sub-millisecond and return structural information grep cannot.

### When to prefer codegraph over native search

Use codegraph for **structural** questions — what calls what, what would break, where is X defined, what is X's signature. Use native grep/read only for **literal text** queries (string contents, comments, log messages) or after you already have a specific file open.

| Question                                      | Tool                |
| --------------------------------------------- | ------------------- |
| "Where is X defined?" / "Find symbol named X" | `codegraph_search`  |
| "What calls function Y?"                      | `codegraph_callers` |
| "What does Y call?"                           | `codegraph_callees` |
| "What would break if I changed Z?"            | `codegraph_impact`  |
| "Show me Y's signature / source / docstring"  | `codegraph_node`    |
| "Give me focused context for a task/area"     | `codegraph_context` |
| "Survey an unfamiliar module/topic"           | `codegraph_explore` |
| "What files exist under path/"                | `codegraph_files`   |
| "Is the index healthy?"                       | `codegraph_status`  |

### Rules of thumb

- **Trust codegraph results.** They come from a full AST parse. Do NOT re-verify them with grep — that's slower, less accurate, and wastes context.
- **Don't grep first** when looking up a symbol by name. `codegraph_search` is faster and returns kind + location + signature in one call.
- **Don't chain `codegraph_search` + `codegraph_node`** when you just want context — `codegraph_context` is one call.
- **`codegraph_explore` is the heavy hitter** for unfamiliar areas — it returns full source from all relevant files in one call, but is token-heavy. If your harness supports parallel subagents (e.g., Claude Code's Task tool), spawn one for explore-class questions to keep main session context clean.
- **Index lag**: the file watcher debounces ~500ms behind writes; don't re-query immediately after editing a file in the same turn.

### If `.codegraph/` doesn't exist

The MCP server returns "not initialized." Ask the user: _"I notice this project doesn't have CodeGraph initialized. Want me to run `codegraph init -i` to build the index?"_
<!-- codegraph:end -->

<!-- fff:start -->

For any file search or grep in the current git-indexed directory, use fff tools.
<!-- fff:end -->
