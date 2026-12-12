---
status: accepted
---

# One permission table, checked with Permix

Who may do what is decided in one pure module, `src/data/permissions.ts`. It
follows the `spoiler.ts` cross-tsconfig pattern
([ADR 0014](./0014-validate-the-worker-do-trust-boundary.md)) so the client
imports the same rules. It declares a
typed [Permix](https://permix.letstri.dev) definition and one `rulesFor(principal)`
function. Cam chose Permix over a hand-written `can()` module in December 2026.

## What a permission is

A permission is a yes/no question about the caller: their plan, admin role, and
credential scope. The `Principal` holds only server-owned facts: `plan`,
`admin`, `scope` (`session`, or the API-key presets `capture`, `read`, `write`
from [ADR 0086](./0086-scoped-expiring-api-keys.md); OAuth MCP tokens are
`write`), and the one legacy Leaf account. The Worker builds it with
`getPrincipal` in `worker/plan.ts` from the billing `user.id`, never the
resolved DO id. Admin comes only from `isAdminSession`, applied to the browser
session or, for MCP, to the token owner's `user` row read fresh per request.

`isPaidPlan` is the single definition of a paid plan. Every Worker gate, the
node ceiling, and trial eligibility read it, so a new plan name cannot be paid
at one site and free at another. Email copy and plan labels still name plans,
because they describe a plan rather than gate one.

These stay outside the table because they are not yes/no facts about the
caller: lock validation ([ADR 0067](./0067-owner-controlled-node-locking.md)),
the node ceiling count, spoiler redaction
([ADR 0043](./0043-spoilers-redacted-from-agents.md)), and key authentication,
expiry, and rotation.

## Enforcement

The Worker is the only enforcement. Client checks show or hide controls
([ADR 0090](./0090-admin-navigation.md), [ADR 0098](./0098-webmcp-signed-in-site-tools.md)).

Build a checker per request with `permissionsFor(principal)`, which wraps
Permix's stateless `createCheck`. Never call `setup()` on a shared instance in
the Worker: one isolate serves many users at once. Do not use Permix's
hydration to send rules to the client either: function rules such as
`theme.save({ theme })` become booleans and lose their data. When the client
moves to the table, send it the principal's facts and run the same `rulesFor`.

A denied check keeps each route's existing status code and message; Permix
answers the question, and the route still owns its response. Plan gates build
their checker with `getPrincipal` and `permissionsFor`.

Admin surfaces use `sessionRole` instead, which checks `admin.access` (browser
session only) and `admin.readFeedback` without reading billing storage. An
admin check therefore adds no D1 read and cannot turn a 404 into a 500 when D1
fails. `rolePermissionsFor` shares its rules with the full table.

Hot paths that must not read the account use `scopePermissionsFor(scope)`,
which shares the credential rules with the full table. The editor's field and
batch writes pass `outline.lock` from it to the Durable Object instead of a
bare `true`, so only a session can change locks (ADR 0067).

## MCP tools

Each tool declares `requires`, the permission paths a caller must hold. One
declaration drives discovery, direct calls, and the published `readOnlyHint`:

- Without `agent.use` (a free plan), outline access is denied. The ChatGPT route returns account help for interactive views and a tool error for other outline requests. Other clients retain the existing plan error. Bearer
  discovery still lists paid tools so a client can explain why; the browser
  hides them. A tool that does not require `agent.use` is open on every plan.
- Without `outline.write` (a Read-only key), discovery hides the tool and a
  direct call gets the read-only message. A tool that does not require it is
  published read-only.
- Without `admin.readFeedback` (not an admin), the tool is hidden and a direct
  call is an unknown tool.

The browser allowlist from ADR 0098 stays separate: it names which tools a
surface exposes, not what a caller may do.

## Migration

1. Done: the table, its test, and the Worker plan gates (themes, feedback kinds,
   Sandbar Stream, MCP and WebMCP agent access and key scope).
2. Done: admin routes, per-tool `requires` in the MCP registry, and the lock
   right passed as `outline.lock`.
3. Done, client hints: `membershipPermissions` in `src/data/permissions.ts`
   builds the same checker from the server's `/api/membership` answer (plan and
   the legacy Leaf flag), so no new endpoint is needed. Theme locks, the theme
   preview fallback, feedback kinds, and the command palette's paid actions use
   it. Admin hints stay with `AdminAccessProvider` (ADR 0090). `membership.plan`
   stays for labels, billing, and upgrade copy.
4. Done: the client's four copies of the Leaf rule are gone; `rulesFor` holds
   the only one.
