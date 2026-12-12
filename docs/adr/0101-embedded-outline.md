# Embed the live outline in ChatGPT

Accepted, December 2026. Extends [MCP](./0026-agent-native-mcp-server.md), [the auth gate](./0011-the-auth-gate.md) and [scope permissions](./0100-one-permission-table.md).

## Decision

ChatGPT's show tools display the real app, not a second editor. The widget is one frame of `/embed/<node>` on the deployment that served the resource. That route mounts the normal editor, so sync, saving, the DQL filter, daily notes, mirrors, locks and link titles follow the app's own code. A node or query picks a starting view; it does not narrow the grant. The human sees the real outline, including spoilers. The model gets spoiler-redacted text. Opening an empty daily note creates nothing.

`show_outline`, `show_search` and `show_today` return text for the model and for hosts without views. In `_meta`, which hosts keep from the model, an OAuth call also gets a single-use ticket. Any OAuth client can mint one, not only ChatGPT; its session reaches less than the client's own token already does. API keys and browser WebMCP get text only.

Only `show_outline` advertises ChatGPT's global and thread entrypoints. Both launch with `{}`, so they reuse the root view and its normal ticket flow without a prompt. The host controls fullscreen sizing. A model invocation still prefers an inline card. Search and daily views stay prompt-driven.

On the ChatGPT endpoint, a signed-in account without AI access gets a static account screen for the three views and editor renewal. The Worker returns a fixed state before running any outline handler or issuing a ticket. It repeats the marker in structured content and widget metadata for hosts that keep only one. Background operations report a tool error. Switching accounts requires a fresh OAuth connection. An iframe cannot replace the user's grant.

## The session belongs to one frame

A ticket is a random UUID stored in D1 (`outlineEmbed`) only as a SHA-256 digest. It lives 60 seconds and records the OAuth grant that minted it: user, client and grant epoch. The widget passes it to the app origin by `postMessage`, never in a URL.

Each page load picks a random frame id and sends every outline request under `/api/embed/<frame>/`. Redeeming a ticket there is one conditional D1 update: only one request wins, and the row's digest becomes the session's. The Worker answers with a `__Secure-` cookie marked `HttpOnly; Secure; SameSite=None; Partitioned` whose path is that frame's prefix. The session lasts 30 minutes.

Every app's frame inside chatgpt.com shares one cookie partition, so the frame boundary matters:

- **Another frame cannot use the cookie.** The browser sends it only on its own frame's path, and the Worker also requires the stored frame id to match. A hostile app does not know the id; it exists only in Dotflowy's page.
- **Another frame cannot replace the cookie.** A hostile app can frame `/embed` and redeem a ticket for its own account, but that sets a cookie on its own random path. It never reaches the user's frame, so the user's edits cannot be redirected to another account.
- **Cross-site requests cannot reach the session.** Writes, the redeem and the sync upgrade require the app's own Origin. CORS keeps other frames from reading responses.

A hostile app can still show a frame signed into its own account. The widget sandbox origin differs per app and is not published, so the frame policy cannot pin Dotflowy's own sandbox.

## Revocation and renewal

Each request rechecks the grant: the epoch the ticket recorded must still be current, consent must still exist, and the client must still hold an unrevoked access or refresh token. Disconnecting the app in Settings bumps the epoch and drops consent. A replayed refresh token deletes the token family, which bumps the epoch too. A client that revokes its own token through the OAuth revoke endpoint holds no live token afterwards. A ticket reads the epoch in the same statement that checks the token and consent, so a disconnect during a tool call mints nothing. A normal token refresh keeps the grant, so an open card keeps working while ChatGPT rotates its token.

Every request also rechecks the plan (`agent.use`) and, for writes, `outline.write`. An open read socket gets a lease of at most one minute. The Durable Object closes it before sending anything after the lease, and the client reconnects through the Worker. This bounds revocation lag without putting D1 on the per-keystroke broadcast path.

The frame asks its widget for a fresh ticket a minute before the session ends, and never in the session's first half. `/status` reports time left, not a timestamp, so a device clock cannot skew renewal. The widget reads both initial and renewed tickets from direct or wrapped MCP results. The widget calls the app-only `refresh_embed` tool, which mints a ticket with the same checks as the show tools, and the redeem replaces the frame's cookie without remounting the editor. A reopened conversation replays a spent ticket and renews the same way. Each signed-in session may renew once. If renewal fails, the widget shows the text result. Tool visibility is not authorization: `refresh_embed` is hidden from, and refused for, callers without OAuth.

## What the session reaches

The embed path serves sync, nodes, the editor's kv collections, week start, link titles and embed lookups, through the same handlers as the browser session. It routes by `resolveUserId`. It never reads the browser login and has no route for locks, account, billing, keys, feedback, admin or MCP; anything else under `/api/embed/` is a 404.

The client stays on outline views. The gate renders no login, consent or public page, so a framed `/embed` cannot overlay a credential form. The header keeps its breadcrumb, Find and view options, so the user can zoom back out on any width, but it drops the account menu. The Focus plugin stays out because it needs the browser account and picture-in-picture.

## Framing

Only `/embed` and `/embed/<node>` allow `https://chatgpt.com https://*.web-sandbox.oaiusercontent.com`. Every other page, including login and OAuth consent, keeps `'self' https://dotflowy.com`, so ChatGPT cannot frame them and the landing demo still reloads inside its frame after zooming.

The widget resource declares `csp.frameDomains` for the app, `ui.domain`, `prefersBorder`, and display modes `inline` and `fullscreen`. It repeats the frame domain and app domain under ChatGPT's compatibility keys, `openai/widgetCSP.frame_domains` and `openai/widgetDomain`, because ChatGPT blocks a nested frame unless its allowlist names the frame's origin. ChatGPT has no picture-in-picture, so there is no Pop out control. The resource URI is versioned (`outline-v9`) because hosts cache it.

## Considered

**A second editor in the widget.** It loaded a redacted copy through `editor_page` and saved diffs through `save_editor`. Review found stale saves after link-title upgrades, duplicate daily notes and a missing mirror-cycle check, each from re-implementing a server rule on a copy. Framing the app removes the copy.

**One cookie per partition, with each request naming its account.** The app would patch `fetch` and `WebSocket` to send the account, and the Worker would refuse a swapped cookie. That detects a swap after the fact, lets a hostile frame knock the card offline, and changes global browser APIs. A per-frame path prevents the swap.

**Tickets for API keys.** ChatGPT connects with OAuth. Key-backed sessions would need their own rotation and password checks for no current client.

**Binding the session to one access token.** A token refresh deletes the old token, which would end the card mid-edit. The grant outlives refreshes and ends on disconnect.

**A bearer token in the frame.** An access token in page JavaScript reaches every MCP tool and outlives the view. The ticket is single-use, and its session is narrower than the grant.

## Risks

Whether ChatGPT's iOS and Android apps keep a partitioned cookie in a nested frame is unconfirmed. Desktop browsers support it: Chrome 114, Firefox 141 and Safari 26.2. If a webview drops it, `/status` fails and the widget shows the text result; it never falls back to the browser session. The fallback design sends the session as the sync socket's first message, held only in memory.

A hostile ChatGPT app with its own Dotflowy account could fill the shared partition's cookie quota with sessions of its own and evict the user's cookie. The card then renews once and falls back to the text result. It cannot be switched to another account.

Any script injected into `app.dotflowy.com` would share the origin with the user's `/embed` window in the same chat and could read its frame id. A hostile app can show its own outline content at that origin, so an outline-rendering XSS that is harmless today would become cross-account. Node rendering is compiled-in code (ADR 0031); keep it that way.

OpenAI reviews iframes individually and may slow or refuse approval. The text results keep the plugin useful without the frame.
