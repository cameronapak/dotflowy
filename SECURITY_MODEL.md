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

MCP `get_image` returns stored images as content. The Worker binds the read to the authenticated account's storage prefix, and the tool serves only an image whose Markdown appears in a live note after spoiler redaction, so it discloses nothing `get_outline` withholds. Attached files are not served.

WebMCP exposes a separate, allowlisted set of site tools to compatible browsers from a signed-in top-level tab. `/api/webmcp` requires exact same-origin JSON requests and binds each call to the tab's account in addition to validating the session. It uses the same per-user outline, entitlement, and admin checks as MCP. Browser tool annotations are advisory; direct deletion, bulk import, and feedback submission are blocked by the server allowlist.

ChatGPT can frame only `/embed` and its outline routes. A single-use OAuth ticket opens an outline-only session on `/api/embed/<frame>/`. Bind the cookie path and server session to the same random frame ID so a second frame cannot replace the account receiving edits. Never fall back to the browser login. Recheck consent, grant epoch, live token and plan on each request. Limit sync sockets to one minute before reauthorization to bound revocation lag without a D1 read per keystroke. The editor syncs the full outline. Redact spoilers before model search and output so a match cannot disclose hidden text. This limits accidental disclosure, not access by the account owner.

Build permissions from server-owned facts using the billing user ID, not the resolved storage ID. Check permissions at execution even when discovery hides an operation. Node locks, limits and redaction still apply independently.

Private attachments live under the signed-in outline's Durable Object ID in R2. Bind management requests, upload receipts, non-image downloads and streamed ZIP exports to the tab's initiating account as well as the current session. Check the origin on writes. Upload IDs identify retries within one account, never authorize reads. Only validated raster images may be served inline. Other files are extension-allowlisted, not content-validated: serve untrusted bytes only as `application/octet-stream` attachments. Use generated storage names in HTTP headers and ZIP paths. Only the browser's Save dialog may suggest a sanitized label with the stored extension. Apply no sniffing, a sandbox policy and private, no-store caching to both images and files.

Only reviewed, bundled plugins can render in the outline. An unreviewed integration belongs in an isolated panel, even if its author also ships a trusted plugin. The [owner-only feedback widget](./docs/feedback-widget.md) runs in the host document and must never load for other accounts.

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
