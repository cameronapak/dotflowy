# Security model — Dotflowy

What this system protects, who can reach it, and which attackers count. Security scans and reviewers use it to judge findings. Facts marked **(owner)** come from the repo owner; the rest is drawn from the code.

## Components

| Component           | Code                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Dotflowy Worker     | `worker/` (Better Auth, MCP + MCP OAuth, capture keys, Stripe, backup/restore, unfurl), `wrangler.jsonc`, `migrations/` |
| Dotflowy Web Client | `src/` (TanStack Start, local-first sync, plugins), `landing/`                                                          |
| Dotflowy CLI        | `cli/` (credentials, MCP client)                                                                                        |

## Trust boundaries and entry points

internet → Worker. Email/password sign-up (Better Auth, captcha; `SIGNUP_OPEN=true` in `wrangler.jsonc` opens it, any other value closes it; no invite codes). Each user's outline lives in a per-user Durable Object routed by `user.id`; cross-user access to another user's DO is the core boundary. MCP endpoint + MCP OAuth and capture API keys give outside agents access to an outline. Stripe webhooks. URL unfurl/embeds fetch attacker-supplied URLs (SSRF surface).

WebMCP exposes a separate, allowlisted set of site tools to compatible browsers from a signed-in top-level tab. `/api/webmcp` requires exact same-origin JSON requests and binds each call to the tab's account in addition to validating the session. It uses the same per-user outline, entitlement, and admin checks as MCP. Browser tool annotations are advisory; direct deletion, bulk import, and feedback submission are blocked by the server allowlist. See [ADR 0098](./docs/adr/0098-webmcp-signed-in-site-tools.md).

ChatGPT can frame only `/embed`. An OAuth-backed ticket opens an outline-only session on `/api/embed/<frame>/`, separate from Better Auth. The frame syncs the full outline; model-facing results redact spoilers. See [ADR 0101](./docs/adr/0101-embedded-outline.md) for per-frame cookie isolation, grant revocation and the one-minute socket lease.

Feedback from the app, MCP, and CLI lives in private D1 storage, not the outline DO. Agents can read only their authenticated account's submissions; cross-account inbox access requires the existing Dotflowy admin policy on both tool discovery and direct calls. MCP output excludes customer identity fields, diagnostics, and staff correspondence.

## Assets

All assets matter equally **(owner)**.

- Users' private outlines and notes.
- Private feedback reports, optional diagnostics, and staff correspondence.
- Stripe billing state.
- Deploy credentials and CI secrets.

## Attackers that matter

Every attacker below matters **(owner)**.

- Anonymous internet user.
- Signed-up user attacking other users' outlines (sign-up is public).
- Malicious URLs submitted for unfurl or embeds.
- Outside agents holding MCP/OAuth tokens or capture keys with limited scope.

## Existing controls

Better Auth sessions, captcha, fail-closed signup switch; per-user Durable Object routing by `user.id`; SSRF guard in `worker/unfurl.ts`.

## Out of scope / accepted risk

Nothing is out of scope; demo, prototype and tooling code count too **(owner)**.
