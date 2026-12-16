# Dotflowy

Dotflowy is an outliner: nested bullets, per-user sync, and a plugin-extended editor. It is a React SPA with no SSR, on Cloudflare Workers. Each user's outline lives in its own Durable Object.

Keep this file brief. Put task-specific guidance behind a pointer.

## Gotchas

- **Local dev is `bun run cf:dev` on port 8787.** `bun run dev` on :3000 has a broken database on Cam's machine. Why, and the rest of setup: [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## Guardrails

- **Own technical decisions.** New plugin, route, seam, `Node` field, side-collection, or ADR-worthy behavior: read the matching ADRs, then make and document technical decisions independently. Update affected ADRs, docs, tests, and contracts in the same change. Ask Cam only for unresolved product, policy, irreversible, security, or materially ambiguous decisions. Existing delivery approvals and verification requirements still apply.
- **Grilling is optional.** Use `/grill-with-docs` when Cam requests it; recommend it when you identify a genuinely consequential unresolved tradeoff. Use [domain-modeling](./.agents/skills/domain-modeling/SKILL.md) independently for terminology and ADRs.
- **There is no client-side data migration.**
- **Key the DO through `resolveUserId`**, never the email. The one exception is the owner-continuity bridge to `'default'`.
- **The `/api` session check trusts the server session.**
- **The SSRF guard in `worker/unfurl.ts` revalidates every redirect hop.**
- **Google uses `disableSignUp: !isSignupOpen(env)`**, never `disableImplicitSignUp`. Signup gates fail closed: `SIGNUP_OPEN` must be the exact literal `"true"`. There are no invite codes. Admin routes return 404.
- **Send all transactional email through `worker/email.ts`.** Park sends on `ctx.waitUntil`.
- **Decode request bodies against Effect Schema.**
- **The app is a pure static SPA.** Code that touches `nodesCollection` stays off the server and render pass.
- **Classic is the only browser and MCP backend.** Retained storage, applied migration history, and backups need separate approval for destructive cleanup ([ADR 0075](./docs/adr/0075-finalize-backend-retirement.md)).
- **Documentation Freshness.** If `AGENTS.md` or `README.md` becomes false about a path, command, or tool, correct it in the same change. Ask first before changing policy, philosophy, or positioning.
- **Run the app before calling an observable change done.** Drive it in `bun run cf:dev` or an e2e spec.

## Design

For app UI changes and reviews, read [DESIGN.md](./DESIGN.md) for tokens, interaction patterns and responsive checks.

New feature or design: `ls docs/adr/` and read the ADRs that match the surface. Filenames name their surface except:

| Surface                                                | ADR                                                    |
| ------------------------------------------------------ | ------------------------------------------------------ |
| Plugin seams, adding a plugin                          | 0001, 0031, and [`docs/plugins.md`](./docs/plugins.md) |
| Structural write atomicity, and why field edits differ | 0009, 0010                                             |
| Auth gate, Google sign-in, email verification          | 0011                                                   |
| Effect: errore removal, sync socket, schemas, fiber    | 0012, 0013, 0021, 0053                                 |
| Touch targets, reading size, and the bullet dot        | 0029                                                   |
| Spotlight dim + breathing room                         | 0033, 0060                                             |
| Focus sessions, Pomodoro, and Document PiP             | 0074, 0002                                             |
| Retired backend storage and restore guards             | 0075                                                   |
| Row ⋯ menu, Mod+Shift+., and node action surfaces      | 0094, 0034                                             |

## Architecture

Find owners and tests by task: [`architecture task map`](./docs/architecture.md#task-map). Data model, new `Node` field, tree reads: [`docs/architecture.md`](./docs/architecture.md). **`rootId` is route-owned.** Setup and local dev: [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## Task guidance

Use the matching local skills together when a change crosses boundaries. If a skill isn't listed by your agent, read its linked file directly. Use Intent for package guidance the local skills don't cover.

- Browser, Worker, MCP or CLI operation: [add-a-capability](./.agents/skills/add-a-capability/SKILL.md). Trace each affected caller to the shared rule and check permissions at the server.
- Lost edits, retries, Undo or reconnects: [durability](./.agents/skills/durability/SKILL.md). Distinguish server commit, HTTP acknowledgement, sync cursor and visible rows.
- Worker SQL, pagination or slow reads: [query-design](./.agents/skills/query-design/SKILL.md). For browser collections use [db-core](./.agents/skills/db-core/SKILL.md).
- Editor modes and transitions: [ADR 0020](./docs/adr/0020-node-selection-as-an-xstate-machine.md). Keep selection transitions in XState and socket lifetime in Effect.
- Plugin, seam, token, kit UI, caret or keymap: [plugins guide](./docs/plugins.md). **A node renders in three places.**

## Verification

- Reproducing failures or writing, reviewing or pruning tests: [test-behaviour](./.agents/skills/test-behaviour/SKILL.md) and [testing rules](./CONTRIBUTING.md#testing). **A perf guard asserts a countable invariant.**
- Test a user-visible failure no cheaper check catches, especially auth, destructive writes, retries, resolution and external formats. Extend an existing case first. Cover each behavior at the lowest layer that can reproduce it. For bug fixes, watch the regression test fail without the fix.
- Effect code: [effect](./.agents/skills/effect/SKILL.md) and [focused Effect feedback](./CONTRIBUTING.md#focused-effect-feedback) for before/after diagnostics and verification. **The typed-error channel is the error model.** Keep `check:effect` as the errors-only gate. See [conventions](./CONTRIBUTING.md#conventions-worth-knowing) for opensrc and the `kv-api.ts` throw.
- Code review: use `/code-review` when available. For auth, SSRF, Worker-to-DO trust or signup gates, use `/security-review` when available and check the [security model](./SECURITY_MODEL.md) directly.

## Billing

Entitlements and checkout: [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## Release

Every direct push to `main` or PR needs a new root changeset, including an empty one for changes that are not news. Follow [local checks and shipping](./CONTRIBUTING.md#before-you-ship-or-open-a-pr). App version bump or changelog: [ADR 0046](./docs/adr/0046-changelog-and-release-versioning.md). CLI version or npm release: [ADR 0062](./docs/adr/0062-automated-cli-releases.md).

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
Neither fff nor codegraph reaches `~/.opensrc/`.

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
