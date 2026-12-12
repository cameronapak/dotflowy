# Embed the live outline in ChatGPT

Accepted, December 2026. Extends [MCP](./0026-agent-native-mcp-server.md), [the auth gate](./0011-the-auth-gate.md) and [scope permissions](./0100-one-permission-table.md).

The widget frames `/embed/<node>` on the deployment that served the resource. The route uses the normal editor, DQL filter, sync socket and mutation handlers. A separate snapshot and diff would duplicate the editor's handling of concurrent edits, daily mappings and mirrors. A node or query selects a starting view; it does not narrow the grant. The human sees the real outline, including spoilers. The model receives redacted text. Proposed changes stay in conversation until approved. Opening an empty daily note creates nothing.

## The credential belongs to one frame

Only OAuth calls can mint tickets. API keys retain text reads. A successful show result includes a 60-second ticket in `_meta`. The widget passes it to the app origin by `postMessage`, never in a URL. One app-only `refresh_embed` call can retry a stale ticket. Tool visibility is not authorization: the Worker requires the same OAuth and plan checks on renewal.

Migration 0027 stores a digest linked to the access token. A single conditional D1 update replaces the ticket digest with a new session digest. The Worker returns a Secure, HttpOnly, SameSite=None, Partitioned cookie scoped to `/api/embed/<frame>/`. Each document generates its own path so concurrent frames cannot switch each other's account. The session lasts at most 30 minutes and ends earlier when its token expires or rotates. New tickets clear expired rows.

The embedded API never reads the browser login. It checks the grant, plan, origin for writes and upgrades, and outline permissions before routing by `resolveUserId`. It permits sync, nodes and editor collections, with preferences read-only. No lock management, account, billing, admin or key endpoints. Every write rechecks access. An existing read socket can receive updates for up to one minute after revocation: the DO checks a lease before sending and the client reconnects through the Worker. This keeps D1 off the per-keystroke broadcast path.

## Framing stays narrow

Only `/embed` allows ChatGPT and its web sandbox. The landing demo keeps its own policy. Other pages deny framing. The embedded shell also limits SPA navigation to outline views, since navigating in a document does not reload its framing policy. ChatGPT controls inline and fullscreen sizing. The editor omits account navigation and Focus sessions in both modes because Focus uses the browser account and picture-in-picture.

Before distribution, confirm iframe approval and partitioned cookies in ChatGPT web, iOS and Android. If framing, ticket issuance or cookie storage fails, the text result remains usable. Do not fall back to the normal browser session.
