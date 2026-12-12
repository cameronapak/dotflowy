# 0101: ChatGPT frames the real app with a ticketed, outline-only session

## Decision

ChatGPT's show tools display the real app, not a second editor. The widget
resource is one frame of `/embed/<node>`. The app boots there with a router
rewrite that keeps every route under `/embed`, hides its chrome in inline
cards, and drops account menus in fullscreen. Sync, saving, daily notes,
mirrors, locks, and link titles all follow the app's own code paths.

`show_outline`, `show_search`, and `show_today` return text for the model and
for hosts without views. In `_meta`, which hosts keep from the model, they add
the embed path and a single-use ticket. The ticket is 32 random bytes, stored
in D1 (`mcp_embed`) only as a SHA-256 digest, and expires after 60 seconds.
Browser WebMCP gets no ticket.

The frame posts the ticket to `POST /api/embed/session`. The Worker requires
the app's own Origin and spends the ticket in one D1 batch. It answers with a
`__Host-` cookie marked `HttpOnly; Secure; SameSite=None; Partitioned` that
lasts an hour. A partitioned cookie only reaches the app under the top-level
site that framed it, so the session exists only inside ChatGPT. The exchange
reports which account signed in. A different account on a later ticket
reloads the page so no data layer carries across.

A reopened conversation replays a spent ticket. The widget then calls the
app-only `embed_ticket` tool once for a fresh one. Its `_meta.ui.visibility`
is `["app"]`. Its result carries nothing useful to a model.

## Limits

The embed session keeps the scope of the credential that minted the ticket.
An OAuth grant is `write`, and so is a Read and write key. A Read-only key is
`read`. A read session may load and sync but gets 403 on every other method.
Lock changes stay with the browser session (`outline.lock`).

The cookie opens only the outline routes in `EMBED_ROUTES`: sync, nodes, kv,
week start, link titles, and embeds. Every other route ignores it and asks for
the browser session. That covers billing, API keys, membership, connections,
feedback, admin, MCP, and Better Auth's own endpoints, including account
deletion. The embed gate blocks the app's account pages client-side as well.

Each request rechecks the credential. An OAuth session needs its grant's
epoch and consent, so revoking the connection in Settings ends it. A ticket
reads that epoch in the same statement that requires consent, so a
disconnect during a tool call mints nothing. A key session is bound to the
key's secret, not only its id, so revoking, rotating, or expiring the key, or
changing the password, ends it.

An open sync socket is not rechecked. Like a browser tab after sign-out, it
keeps receiving changes until it disconnects; every reconnect and write is
checked. Closing sockets on revocation is a separate change to the Durable
Object.

## Framing

`/embed` alone allows `frame-ancestors 'self' https://chatgpt.com
https://*.web-sandbox.oaiusercontent.com`. Every other page keeps `'self'
https://dotflowy.com`. The OAuth consent page keeps `frame-ancestors 'none'`.
The embed gate renders no login, consent, or other public page, so a framed
`/embed` cannot overlay a credential form. Without a ticket it shows a spinner
and then a notice.

Every frame under chatgpt.com shares the cookie's partition, including other
apps' widgets. Two rules follow:

- CORS keeps their fetches from reading responses, but not WebSocket
  upgrades or `text/plain` POSTs. The Worker requires the app's own Origin on
  any embed request that is not a plain GET.
- Another app can frame `/embed` itself and exchange a ticket for its own
  account, replacing the cookie. The embed page therefore names the account
  it signed into on every request (`x-dotflowy-account`, or `?account=` on
  the sync socket). The Worker answers 409 when the cookie belongs to anyone
  else, and the frame asks its widget for a fresh ticket. Requests that name
  no account are the browser's and use the browser session.

The widget sandbox origin differs per app and is not published, so the frame
policy cannot pin Dotflowy's own sandbox. A hostile app can still show a
frame signed into its own account. It cannot reach the user's outline.

The widget resource declares `csp.frameDomains` for the app, `ui.domain`,
`prefersBorder`, and `appCapabilities.availableDisplayModes`
`["inline", "fullscreen"]`. ChatGPT has no picture-in-picture, so there is no
Pop out control. The resource URI is versioned (`outline-v3`) because hosts
cache it.

## Considered

**A second editor in the widget.** It loaded a redacted copy of the outline
through `editor_page` and saved diffs through `save_editor`. Review found
stale saves after link-title upgrades, duplicate daily notes, and a missing
mirror-cycle check. Each came from re-implementing a server rule on a copy.
Framing the app removes the copy.

**A bearer token in the frame.** Passing an access token into page
JavaScript widens its reach to every MCP tool and outlives the view. The
ticket is single-use, and the session it opens is narrower than the grant.

**The browser session.** ChatGPT's frame is third-party and cannot see the
app's first-party cookies. Asking users to sign in inside the frame would put
a login form in a framable page.

## Risks

Whether ChatGPT's iOS and Android apps keep a partitioned cookie in a nested
frame is unconfirmed. Desktop browsers support CHIPS: Chrome 114, Firefox 141,
and Safari 26.2. If mobile apps drop it, the ticket can instead travel as the
sync socket's first message, held only in memory.

OpenAI reviews iframes individually and may slow or refuse approval. The show
tools' text results keep the plugin useful without the frame.
