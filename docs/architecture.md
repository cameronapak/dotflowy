# Architecture

How Dotflowy stores, syncs, and renders an outline. Agent pointers live in
[`AGENTS.md`](../AGENTS.md).

## Task map

Start with the owners and tests for your task. Before changing a shared
function's contract, find all its callers. Test commands and build modes live
in [the contributor guide](../CONTRIBUTING.md#package-checks).

| Task                                      | Owners and relationships                                                                                                                                                                                                                                                                                                                                                    | Focused checks and context                                                                                                                                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Zoom, collapse, and focus                 | [`OutlineEditor.tsx`](../src/components/OutlineEditor.tsx) owns `useZoomNavigation`; [`visible-order.ts`](../src/data/visible-order.ts) builds visible rows; [`virtual-nav.ts`](../src/data/virtual-nav.ts) scrolls visible but unmounted rows. A missing DOM ref alone does not mean a row is hidden.                                                                      | [`zoom-navigation.spec.ts`](../e2e/zoom-navigation.spec.ts), [`zoom-perf.spec.ts`](../e2e/zoom-perf.spec.ts).                                                                                                                  |
| Mobile keyboard and quick-add positioning | [`use-keyboard-viewport.ts`](../src/hooks/use-keyboard-viewport.ts) is shared by [`MobileActionsBar.tsx`](../src/components/MobileActionsBar.tsx) and [`quick-add.tsx`](../src/components/quick-add.tsx). The outline owns vertical scrolling through `.outline-scroll`; leave Safari viewport panning native. Check both consumers.                                        | [`mobile-actions-bar.spec.ts`](../e2e/mobile-actions-bar.spec.ts), [`quick-add.spec.ts`](../e2e/quick-add.spec.ts).                                                                                                            |
| Share target (OS share sheet)             | [`manifest.webmanifest`](../public/manifest.webmanifest) declares it; [`capture.ts`](../worker/capture.ts) owns the `POST /share` handoff and the session-only `/api/share`; [`share.tsx`](../src/routes/share.tsx) shows the preview and saves only on Add to Today. Loading `/share` must never write.                                                                    | [`capture-real.test.ts`](../worker/capture-real.test.ts), [`workflow.spec.ts`](../e2e/worker-browser/workflow.spec.ts).                                                                                                        |
| Selection formatting (desktop and touch)  | [`selection-format.tsx`](../src/components/selection-format.tsx) owns the button set and target read for [`SelectionFormatToolbar.tsx`](../src/components/SelectionFormatToolbar.tsx) and the format mode of [`MobileActionsBar.tsx`](../src/components/MobileActionsBar.tsx). Both call `useSelectionFormatActions` in `OutlineEditor.tsx`.                                | [`selection-format-toolbar.spec.ts`](../e2e/selection-format-toolbar.spec.ts), [`mobile-actions-bar.spec.ts`](../e2e/mobile-actions-bar.spec.ts), [`selection-format-webkit.spec.ts`](../e2e/selection-format-webkit.spec.ts). |
| MCP and CLI                               | [`mcp-tools.ts`](../worker/mcp-tools.ts) owns server contracts; [`commands.ts`](../cli/src/commands.ts) maps CLI commands; [`auth.ts`](../cli/src/auth.ts) handles CLI OAuth.                                                                                                                                                                                               | [`mcp.test.ts`](../worker/mcp.test.ts), [`CLI tests`](../cli/test), [`CLI guide`](../cli/README.md).                                                                                                                           |
| Stream and Voicenotes capture connections | [`capture-webhooks.ts`](../worker/capture-webhooks.ts) adapts webhooks to shared [`capture.ts`](../worker/capture.ts) intake and [`capture-keys.ts`](../worker/capture-keys.ts) lifecycle; [`webhook-setup-dialog.tsx`](../src/components/webhook-setup-dialog.tsx) owns setup.                                                                                             | [`capture-real.test.ts`](../worker/capture-real.test.ts), [`api-key-reminders.test.ts`](../worker/api-key-reminders.test.ts).                                                                                                  |
| Settings and editor features              | [`settings.tsx`](../src/routes/settings.tsx) owns setup and switches; [`editor-features.ts`](../src/data/editor-features.ts) persists namespaced `account-prefs` rows; [`registry.ts`](../src/plugins/registry.ts) projects optional editor seams. Protection and external-tool permissions stay independent.                                                               | [`settings.spec.ts`](../e2e/settings.spec.ts), [`editor-features.spec.ts`](../e2e/editor-features.spec.ts).                                                                                                                    |
| Color themes and accent colors            | [`styles.css`](../src/styles.css) owns the tokens and blended accents; [`scripts/gen-themes.ts`](../scripts/gen-themes.ts) generates [`themes.css`](../src/themes.css); [`color-theme.ts`](../src/components/color-theme.ts) applies and syncs the choice; [`custom-theme.ts`](../src/data/custom-theme.ts) derives Custom themes. Paint with tokens, never literal colors. | [`color-themes.spec.ts`](../e2e/color-themes.spec.ts).                                                                                                                                                                         |
| Allo font experiment                      | [`typeface.ts`](../src/components/typeface.ts) applies, caches, and syncs the font; [`typeface-picker.tsx`](../src/components/typeface-picker.tsx) owns the knobs; [`allo-font.ts`](../src/data/allo-font.ts) decodes the account row; [`styles.css`](../src/styles.css) owns the `@font-face` rules, which must match [`allo-subsets.sh`](../scripts/allo-subsets.sh).     | [`allo-font.spec.ts`](../e2e/allo-font.spec.ts).                                                                                                                                                                               |
| Landing page                              | [`SiteChrome.tsx`](../landing/src/components/SiteChrome.tsx) owns shared navigation/footer; [`landing/src/routes/`](../landing/src/routes) owns pages. The landing app has its own package and Vite configuration.                                                                                                                                                          | Landing typecheck/build and rendered desktop/mobile checks; [local loops](../CONTRIBUTING.md#running-locally).                                                                                                                 |

## The shape of the system

Your outline is stored in a TanStack DB collection. By default that's backed by
a per-user **Cloudflare Durable Object** (its colocated SQLite) through a
Worker. Writes go to `/api/nodes` and live reads use `/api/sync` (WebSocket),
so edits show up on your other tabs/devices without refocusing. The
flat-row data model means swapping the backend is a collection-options change,
not a rewrite.

[Link title lookups](../worker/unfurl.ts) fetch public metadata for each paste.
Browser, MCP and capture deduplicate identical URLs within a batch, but never
share title results across requests. A late response cannot supply the title
for a later paste. If a lookup fails, the existing label stays in place.

## Data model

Every bullet is one row in a single TanStack DB collection. The outline tree is
reconstructed in memory at read time.

```
Node {
  id, parentId, prevSiblingId,        // tree shape + sibling order
  text, isTask, completed, collapsed, // content + UI state
  kind,                               // null (bullet/task), "paragraph", "embed", or "numbered"
  bookmarkedAt,                       // null, or the ms it was pinned (also the bookmark sort key)
  locked,                             // direct owner lock; effective state inherits through subtrees and mirrors
  mirrorOf,                           // null, or the id of the node this one windows
  origin,                             // null if you wrote it; else its source: an MCP sourceApp, or a non-AI external source such as Sandbar Stream, Apple Shortcut, or the CLI
  createdAt, updatedAt
}
```

A bullet, a to-do, a paragraph, a numbered node, and an Embed are the five **kinds** of node — mutually
exclusive presentations of the same thing, converted between but never
combined. `completed` is orthogonal: any node can be done.
An Embed stores only its URL in
`text`; provider content and dimensions are not outline data.

Sibling order is a linked list via `prevSiblingId` (the Workflowy/Notion
approach). Inserting between two bullets is O(1) and never requires
persisted renumbering. Reordering is relinking pointers. Numbered nodes derive
their displayed ordinals from complete sibling runs, not mounted or filtered rows.

See `src/data/tree.ts` for the index builder and `src/data/mutations.ts` for
the structural operations — insert, indent / outdent, the fused `moveNode`
(drag reorder + reparent), move up / down, delete — plus the field setters
(text, task, completed, collapsed, bookmark, lock). Each preserves the linked-list
invariant.

### Adding a Node field

A new field touches at least seven places: `src/data/wire-schema.ts`, `src/data/schema.ts`,
`createNode()`, `withNodeDefaults` in `collection.ts`, a DO `ADD COLUMN` migration,
`e2e/fixtures.ts`, and the R2 snapshot boundary in `worker/backup.ts`. Miss the
fixtures and inbound-frame decode rejects every snapshot. Build nodes with
`createNode()` — a schema default makes the field optional in the encoded type.
Also update any MCP/CLI output
schema that exposes the field.

### Reading the tree

The tree index mutates in place and notifies synchronously. Read sibling state
before you mutate. Multi-node mutations rebuild the index from the live
collection between each step.

Read event-time values through the getters (`getTreeIndex()`, `getViewRootId()`,
`getViewIsHidden()`, `getViewFilter()`). Write view state in effects.

Read side-collections with `subscribeChanges` and `useSyncExternalStore`.
`useLiveQuery` hard-fails the `/` prerender. Readiness rides `toArrayWhenReady()`.

`rootId` is route-owned: `routes/index.tsx` gives `null`; `routes/$nodeId.tsx`
gives `nodeId`. A `YYYY-MM-DD` `nodeId` is a date with no Daily note yet: the
Daily plugin's view stream renders it as a placeholder (issue #608). The editor remounts per zoom via `key={nodeId}`.

With Show completed off, zooming out of a completed title keeps that row in the
parent's visible order until focus leaves it. The normal completion fade then
removes it. This exception belongs to the returning row, not its other mirrors,
and never opens a collapsed ancestor or changes the saved preference.

### Why flat, not nested

A flat list of rows maps cleanly onto a sync backend. Nested JSON would force
deep-merge on every keystroke. Flat rows keep moves cheap and made each backend
move (localStorage → D1 → a per-user Durable Object) a `nodes` table swap, not
a rewrite.

## Persistence and sync

`nodesCollection` (`src/data/collection.ts`) is a TanStack DB **custom sync
collection**: on connect, the Worker **routes `/api/sync` to the caller's
Durable Object**, which streams a `snapshot` of the outline and then live
`change` deltas over the WebSocket — no window-focus refetch. Writes are
optimistic locally (`collection.insert / update / delete`) and persist through
the same Worker into the DO's colocated SQLite: field edits (text, completed,
…) PATCH `/api/nodes` directly, while structural edits (insert / move /
delete) land as **one atomic batch** (`POST /api/nodes {ops}`) whose optimistic
overlay is held until the socket echoes the committed change. Inserting a node
and repointing its follower in separate requests can leave two siblings with
the same predecessor. Keep the sibling chain connected, acyclic and rooted at
one head. Commit the batch, sequence and changelog together before broadcasting.

Field edits serialize and coalesce while a PATCH is in flight. The HTTP reply
releases the send queue. Remember acknowledged fields even if the new bullet's
insert hasn't arrived yet. Keep the optimistic edit active until earlier online
batches touching that row settle, so a pending indent cannot repaint empty text
and reset the caret. Typing never waits for its own echo. A rewind of the applied
sync cursor invalidates queued writes and replies from the old timeline.

Plugin **side-collections** (tag colors, the daily index, the changelog
cursor) are query collections over a generic `/api/kv` store (one `kv` table
in the same DO, namespaced by collection), reconciling on tab focus — so a
custom tag color or a daily note follows you across devices too.

### Recovery foundations

Production uses `RECOVERY_MODE=all` for every signed-in account on every plan.
Build with `DOTFLOWY_OFFLINE_SHELL=true bun run build:cf`. Pin `BETTER_AUTH_URL`
to the exact HTTPS origin (HTTP loopback proxies are allowed in development).
Each request still routes through `resolveUserId` using the authenticated session.
The browser's account headers can reject a mismatch, never select an outline.
Only deployments without `RECOVERY_MODE` use the original single-account
`NODE_HISTORY_USER_ID` and matching `LOCAL_TEXT_USER_ID` settings.

Better Auth marks the pinned origin's signed-in session response with `recovery: true`.
The top-level editor pins the account before starting its draft watcher. The
build contains no account ID. The localStorage `dotflowy:local-text` switch
is only for Vite loopback fixtures. Neither the session hint nor a browser
preference authorizes a server operation. After the account snapshot loads,
[`editor-recovery.ts`](../src/data/editor-recovery.ts) queues single-bullet text
edits, task completion, plain inserts and splits, single-bullet sibling reorders
and moves to another list's tail in [`localTextQueueFor`](../src/data/local-text-queue.ts)
when offline or after a socket disconnect, even if the browser reports online.
At startup and reconnect, keep edits in order through the last pending append
and server echo. If local rows remain without an echo, replace them with a
socket snapshot and clear Undo before resuming live writes. A peer may already
have resolved the refusal, leaving no draft to signal the need for a refresh.
Clear Undo when a frame displaces a local edit, even a lock-only change.
Live tabs also check the shared queue before sending. If a peer has pending
work, roll back the live action and retain failed text for review.
Before a disconnect is visible, the enrolled writer takes a shared cleanup
lock and stages nonblank text in account-specific localStorage before waiting
for the PATCH lane. A Web Lock keeps other tabs from presenting an in-flight
copy as recovered. The HTTP reply releases the lane. Only the latest draft
can retire its copy after the socket covers the write on the same timeline.
An unknown outcome calls for checking the outline before saving a copy.
If the renderer
dies, the next reader offers the text for comparison, never automatic replay:
the server may already have committed it. A storage warning means later words
may exist only in memory. Keep the tab open and copy them before leaving.
The personal socket upgrade checks the pinned account against the session.
The enrolled handshake and authenticated read must agree on the timeline.
On mismatch, request a full socket snapshot even if the sequence is unchanged.
Live writes carry their original timeline through transport retries. The DO
checks it under the restore lock before committing or accepting a receipt.
An old acknowledgment cannot retire work on a new timeline.
Refused text and captures stay in IndexedDB until confirmed discard or a saved
copy. A mirror cannot accept a fresh edit to its hidden text. Moves and task changes
stay on the device for review. Deferring keeps the receipt. Keeping the current
version discards only the confirmed receipt without writing to the server.
Sign-out and account deletion
require connectivity and confirmation before discarding pending edits.
An IndexedDB transaction
stores the text, its expected predecessor and a stable receipt together per
account. Continuous typing in the same tab can replace the last unsent edit
against the same base. The first delivery seals it in IndexedDB before sending.
A lost reply leaves the edit pending. Retry the same payload: the DO
checks the receipt before checking current text, so a later peer edit survives.
Store terminal refusals separately with the receipt ID, intent digest, base
sequence and reason, never the text. A delayed duplicate cannot commit after
an unlock or Undo. Prune below the retry floor. If all 1,000 slots are still
needed, fail without a final decision and leave the device copy pending.
Stored text requires `x-dotflowy-account` to match the session user. A mismatch
(412) leaves the edit pending. The header never selects the outline. The body
omits `updates` so an older Worker or a request missing the header cannot
silently apply it as a regular PATCH.

For a new receipt, matching text alone cannot prove the target survived.
Check the retained changelog inside the write transaction. A gap, a delete
or insert of that ID, or more than 4 MiB of intervening stored evidence sends the
edit and its continuations to drafts. The byte limit bounds JSON parsing after
large imports. A full queue refuses new edits without evicting old ones. Never
report local success before the transaction commits.

With delivery enabled, the enrolled DO broadcasts full changes but stores
only receipts, sequence and authoring metadata, and operation kinds and IDs for
the last 1,000 frames. Previously stored frames age out normally. `resume_floor`
prevents a socket from reading reduced frames even after enrollment ends. For
up to 500 distinct bullet IDs across consecutive frames, one indexed query reads
inserted and updated bullets and checks that deleted ones are absent.
The DO restores the original sequence, order and client
of each frame. Repeating an ID would substitute today's row for an intermediate
edit. Repetitions, inconsistent rows, legacy markers, empty frames, oversized
markers or missing evidence fall back to a snapshot instead.
`retry_floor` preserves the earlier evidence boundary for retries and Undo.
Permanent removal clears that evidence and resets both to the removal boundary.

Explicit replay reserves the same send lane as typing and structural edits,
then takes an exclusive per-account delivery lock across tabs. Hold it from
receipt selection through settlement. Undo waits for that delivery. The Worker
binds the receipt to its original intent. A retry can return an older receipt,
so don't paint its text over a newer edit.

Each outline's DO records before and after node state for browser
PATCH, gated batches and upserts, deletes, MCP batches, daily capture, automatic
text updates and calendar migrations in the write transaction. The channel identifies the write path,
not the person, agent or task. Source links, capture receipts, daily mappings and
preferences are outside this history. Never infer a complete reversal from node
images alone. Each revision stands alone: ordinary updates store the prior node,
a Unicode text splice and changed fields. Large updates use two rows. Read both
rows of a revision together by sequence and operation index. The DO initializes
history on first use. It doesn't reconstruct changes from before enrollment.
[`node-history.ts`](../worker/node-history.ts) schedules expiry after 30 days.
Replacing a snapshot clears those revisions. They are separate from session
Undo and aren't part of exported snapshots. Internal reads page through unexpired
revisions on one timeline, keeping both halves of a large revision together.
`restoreNodeText` takes an exact retained image of a live plain bullet and
commits its text as a new edit only if the reviewed outline is still current.
`history_live` records the earliest eligible operation for each tracked live
bullet. SQLite cascades deletion even while recording is off, so reusing an ID
cannot make an earlier lifetime restorable. Expiry of the short sync log alone
doesn't block a valid restore.

On the pinned origin, the enrolled editor can open **Version history**
from a plain bullet's menu (on a phone, zoom in and open **More**). The
[history client](../src/data/version-history-client.ts) waits for pending writes
and their echoes. The Worker checks session, origin and account and projects only
eligible text from the live lifetime. A spoiler marker, even an unfinished one,
excludes that image. A changed outline requires a new comparison. Restoration
uses the reviewed revision key, never client-supplied text, and never retries
automatically. A lost reply requires a fresh read. Agents have no history API.
The picker groups consecutive live text edits on one bullet from the same
authenticated session. A pause of 60 seconds, another write or DO restart
starts a new group. Only the starting sequence is stored, never the session
identifier. Each revision remains selectable. Embedded, replayed and tool writes
stay separate: the session at delivery doesn't identify the original writer.
The picker names the source of a change, not the author of the previous text.
Individual agent and task attribution and structural recovery remain open.

A 401 or 412 pauses the queue across tabs until the same account resumes.
Only a 403 on the initial recovery read with no queued work or drafts permits
the editor to fall back to ordinary writes. Cleanup still runs.
By default, the browser retains the resume cursor and unsynced work,
including the text needed to check for conflicts. It does not keep a full
outline. A trusted profile stores a full snapshot separately from pending edits.
Reopening reads both in one transaction. Pending text that cannot safely
overlay the snapshot stays available to copy without changing delivery state.
Even an empty trusted snapshot can open Review without seeding new bullets.
After an acknowledgment, require an authenticated read covering the commit
on the original timeline before removing the receipt. An interrupted read
leaves the sealed request available for retry.
A changed timeline turns the edit and its dependent work into drafts. Pending
text must still match its base, timeline, target and expected predecessor.
Session expiry leaves the original account's draft writer available for late
failures. If another tab is signing out, a returning writer waits for the
cleanup decision and checks its generation again before exposing the editor.
A tab with a memory-only draft holds a shared Web Lock so cleanup can
warn about it without sharing its text. An opaque revision lock changes with
each temporary edit. Opted-in sign-out checks the session, queue revision,
temporary revisions and stored drafts across tabs. A changed review blocks
sign-out. Live writes and offline appends take a
shared per-account Web Lock through any draft fallback. Sign-out and deletion
take the same lock exclusively through the auth response. A fresh tab that cannot take the shared
startup lock hides the editor until a fresh authenticated reload. Failed auth
after cleanup also requires a reload. Old
tabs recheck their draft generation before opening a queue. IndexedDB and
localStorage cannot commit together: a
late draft can still block sign-out after the confirmed queue is cleared.
Old handles cannot write after cleanup. Live outline writes in the experiment,
the final auth request and Save as new bullet send `x-dotflowy-expected-account`.
The Worker rejects a changed session
before invoking the action. This header never selects the account.

Open online first in a secure top-level browser with Web Locks. The default
build does not publish `/offline-worker.js`. In recovery builds, a signed-in
installed app (standalone, window controls overlay or iOS Home Screen) starts
offline setup after the first successful recovery read. A browser tab requires
**Settings → Account → Available offline**. Installation from a tab
alone doesn't enable access. Either path grants access only after the static
build installs and an account-checked full read commits. Automatic setup then
shows a one-time notice linking to Account settings. If setup fails, the
switch stays off and the next online app launch retries.

Anyone using the same unlocked storage profile can read the copy without a PIN.
An explicit opt-out in Settings prevents automatic setup across launches and
sign-outs in that profile until someone turns the switch back on.
Turning the switch off revokes offline tabs and removes the base and incremental
changes. It preserves the cursor, pending actions, drafts and up to 128 creation
receipts (IDs and sequence only) for live tabs still waiting for an echo.
Resolve memory-only drafts before turning off access: locking a tab would hide them. If
removal fails, retry in Settings. The next authenticated start also cleans up
an interrupted removal. Remote revocation cannot reach a disconnected device.

The service worker caches only the static build. Installation uses same-origin
cookies for private hosts, rejects redirects and checks every file against its
build hash. Neither API data nor navigation responses enter the cache.
Offline Home and node launches
read the device copy without opening a socket. An absent or paused copy blocks
the editor. The fallback document blocks API connections even when connectivity
returns. On reconnect, resume or a missed-signal check, the visible editor
starts a [dedicated worker](../src/data/offline-sync.worker.ts). It accepts only
the account and queue generation. It verifies the trusted copy, authenticates
through the recovery read, then delivers stored edits through the same guarded
queue as an online launch. Its Effect socket wakes the editor for peer changes.
Closing the page stops the worker. A lost reply leaves the sealed edit retryable.

Opening the fallback or losing a socket immediately protects the write path.
If the browser reports a connection, give it 1.5 seconds in the foreground to
reconnect before showing Offline. A quiet check doesn't announce a sync.
Confirmed offline events, pending edits and save failures don't wait for this timer.
On a cold fallback launch, keep the opening screen for at most 150 ms of that
check so a quick refusal places the notice before the first row paints. Later
checks never hide the editor.

The editor keeps using that queue without navigating. It applies the committed
device changes together, after composition and local saves finish. If a change
would replace the focused text or hide the bullet, it waits for blur before
advancing the visible cursor. Conflicting text stays available in Review.
Open a new online tab for actions outside the offline editor, such as Version
history. If neither store accepts an edit, copy the
temporary draft before closing the tab. Losing the local account
marker locks an open offline tab without reloading it. Stored edits resume
after an online, signed-in reload, so the locked page offers Reload. With a
tab-only draft it hides Reload instead: keep that tab open and restore trust
from the same account in another tab to recover temporary words.
Confirmed sign-out cleanup permanently retires that document, even on re-trust.
This is not device authentication.

**Pausing delivery:** deploy `RECOVERY_MODE=paused` with the compatible client
and Worker. This preserves history and reviewed sign-out, including for the
original pilot account. The Worker refuses recovery reads (403) and delivery
(503). It doesn't revoke a disconnected browser. Turn off **Available offline**
on each profile to remove its full copy while preserving pending work.
Restore `RECOVERY_MODE=all` and retry online to drain the queue.
Verify the server contents and resolve drafts before retiring that client.
Never roll back by deleting `/offline-worker.js` or replacing it with the SPA:
Chromium kept the last installed worker in both cases. A build without recovery
cannot do the reviewed sign-out cleanup or deliver stranded edits.

Socket frames trigger a coalesced account-checked GET rather than supplying
cached rows directly. Send the device cursor and timeline. A matching timeline
can use the same bounded reconstruction as socket resume. Commit the latest
operation per changed ID and the cursor in one transaction. On reopen, apply
these rows before pending edits. After 500 operations
request a new full base. A restore, repeated IDs in a gap or missing evidence
also needs a snapshot. Closing before refresh finishes can leave a stale copy.

[`planOfflineAction`](../worker/offline-action.ts) computes sibling links from
the saved base on reopen and from the live tree on delivery. The Worker checks
identity continuity and binds each receipt to the request. An unsent create can
absorb immediate typing. Once sent, retry it unchanged until an authenticated
refresh covers the acknowledged sequence. Sibling moves check both anchors
and replan follower links against current rows; they never replay whole stale
nodes. An edit targeting an offline-created bullet carries that insertion's
receipt. The Worker verifies the insertion and uninterrupted lifetime of each
dependency. A split also needs the exact joined text and neighboring bullets.
Keep later typing separate so retrying the split cannot change either half.
Multi-selection, deletion and Undo are outside the offline experiment.

Sequence numbers can repeat after a restore. Keep a random outline timeline in
R2 outside the database rollback, and invalidate it before either restore. An
edit from a previous timeline becomes a draft even if the text matches. Verify
this on deployed, disposable storage before enabling replay.

Internal removal covers one deleted node's history and fences its ID against
reinsertion. It clears changelog operations across the outline while preserving
receipts, so older clients must fetch a snapshot. It does not erase linked
side data, other devices or existing backups. No removal endpoint is exposed.

### Where sync stands

The collection interface is backend-agnostic — that's how moving the backend
(localStorage → D1 → a per-user Durable Object) touched only `collection.ts`
and the Worker, leaving every component and the tree logic unchanged.

Today, **nodes sync live** over a per-user WebSocket (`/api/sync`): optimistic
writes still POST/PATCH/DELETE `/api/nodes`, and the DO broadcasts deltas to
every connected tab/device. **Side-collections** (tag colors, daily index)
still reconcile on tab focus (`refetchOnWindowFocus`). Not yet built:

- **Sharing** — a node + subtree shared with another user (a future "mount"
  pointer).

A returning owner's pre-DO outline is carried over **server-side**: the Worker
does a one-time, non-destructive copy of any pre-DO D1 rows into the owner's
Durable Object on first `/api/sync` connect (`ensureSeeded`). There is no
client-side `localStorage` migration — localStorage is browser-scoped but
accounts are per-user, so importing it would leak one browser's leftover
outline into every new account that signed in there.

The per-user object keeps the write order and connected sockets with the same
SQLite database. A client that misses broadcasts can resume from its applied
sequence or replace its base with a snapshot.

## Plugins

The editor is a small core extended by **plugins** compiled into the bundle (an
internal registry, not runtime-loaded). `code`, `links`, `node-links`,
`route-bible`, `tags`, `todos`, `daily`, `emphasis`, `highlight`, `spoiler`,
and `provenance` are each a plugin built on the same public API, so the core
carries no feature-specific branches. A plugin registers against a fixed set of
_seams_ — inline tokens, delegated clicks, `/` commands, keymap, row slots,
view transforms, autocomplete menus, paste / autoformat, and side-collections.
Adding a feature is a folder under `src/plugins/<name>/` plus one line in
`src/plugins/index.ts`. See
[the plugin guide](./plugins.md).

## Stack

| Layer         | Choice                                                 | Why                                                                                                                                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework     | TanStack Start (SPA mode)                              | File-based routing, no SSR needed for a local-first app                                                                                                                                                                                                                                                 |
| Data          | TanStack DB collections over a per-user Durable Object | Optimistic mutations, schema-validated; the flat-row model swaps backends by changing collection options. Nodes ride a custom sync collection (live `/api/sync` WebSocket, writes via `/api/nodes`); plugin side data (tag colors, daily index) rides query collections over a generic `/api/kv` store. |
| Backend       | Cloudflare Worker + Durable Objects                    | One Worker serves the SPA and routes the `/api/nodes` + `/api/kv` sync APIs to a per-user Durable Object                                                                                                                                                                                                |
| Auth          | Better Auth (email + password)                         | Its `user` table is the identity store and `user.id` keys each user's DO. Sessions in D1                                                                                                                                                                                                                |
| Validation    | Effect Schema                                          | Standard-schema compatible (via `toStandardSchemaV1`), drives the collection's item type; one schema language across client + Worker                                                                                                                                                                    |
| Build         | Vite 8                                                 | What Start uses                                                                                                                                                                                                                                                                                         |
| Runtime       | Bun (dev/install)                                      | Fast; npm/pnpm/yarn work too                                                                                                                                                                                                                                                                            |
| Observability | Sentry (errors-only)                                   | The browser, Worker and DO report exceptions only when configured. The official build gets the browser DSN from GitHub Actions. The Worker and DO read a Worker secret. Forks default to no reporting. Outline node text never rides an error payload.                                                  |

## Project layout

```
src/
  routes/
    __root.tsx        # HTML shell, global CSS, app-wide providers
    index.tsx         # the outline at the top level (Home)
    $nodeId.tsx       # the same outline zoomed into one bullet
  lib/
    auth-client.ts    # Better Auth browser client (useSession / signIn / signUp / signOutAndReload — sign-out always hard-navigates)
    utils.ts          # cn() and small helpers
  components/
    auth-screen.tsx     # login / signup screen (shown by the root AuthGate when signed out)
    # sign out lives in the header More menu (header-more-menu.tsx) and the Cmd+K command center (command-actions.tsx)
    OutlineEditor.tsx   # reads tree, focus + command dispatch, the zoom view
    OutlineRow.tsx      # the outline row (flat windowed list — virtualized rendering)
    inline-code.ts      # contentEditable decorate / caret engine (source-offset aware)
    menu-engine.tsx     # generic caret-autocomplete engine
    slash-menu.tsx      # the `/` command palette
    node-switcher.tsx   # Cmd+K quick-switcher
    move-dialog.tsx     # the `/move` destination picker
    bookmarks.tsx       # the header star (browsing lives in the Cmd+K empty state)
    use-drag-reorder.ts # bullet-dot drag (reorder + reparent)
    Header.tsx, paste.ts, flash-node.ts, *-provider.tsx, *-toggle.tsx, ui/
  data/
    schema.ts         # Effect Schema, Node type
    wire-schema.ts    # shared wire schemas (one leaf imported by client + Worker)
    collection.ts     # TanStack DB custom sync collection (live /api/sync + /api/nodes writes)
    realtime.ts       # the sync socket as an Effect scoped resource
    structural.ts     # runStructural: atomic structural batches + echo hold
    api.ts            # REST client for the /api/nodes Worker
    kv-api.ts         # REST client for the generic /api/kv side-collection store
    query-client.ts   # shared TanStack Query client (focus refetch = sync)
    tree.ts           # flat-list -> TreeIndex, trail / id / time helpers
    tree-store.ts     # per-node subscriptions (useNode / useVisibleChildIds)
    mutations.ts      # insert / move / delete / field setters
    history.ts        # undo / redo capture
    tags.ts, tag-colors.ts, links.ts  # pure parsing + the tag-color side-collection (synced via /api/kv)
    seed.ts           # first-run bootstrap: seed welcome bullets when the outline is empty
    sentry-scrub.ts   # shared scrub leaf: strip node text / ?q= from error payloads (client + Worker)
    useTree.ts        # useLiveQuery hook
  plugins/            # the editor's plugin layer (see docs/plugins.md)
    index.ts          # the one ordered array (todos, provenance, code, links, node-links, …)
    types.ts          # the typed seam contract (definePlugin)
    registry.ts       # composes every plugin's registrations once at load
    code/ links/ node-links/ route-bible/ tags/ todos/ daily/
    emphasis/ highlight/ spoiler/ provenance/   # one folder per plugin
  instrument.client.ts # Sentry init (errors-only), imported first in __root.tsx; no-op in dev/prerender
  router.tsx
  styles.css
worker/               # Cloudflare Worker: serves the SPA + routes /api/nodes + /api/kv to per-user DOs
  index.ts            #   session gate + resolveUserId + routes /api to the user's DO (own tsconfig)
  wire.ts             #   request-body schemas: the validated Worker->DO trust boundary
  auth.ts             #   createAuth(env): Better Auth (email + password + the MCP OAuth provider), sessions in D1
  outline-do.ts       #   UserOutlineDO: per-user SQLite (nodes + kv), the outline store
  mcp.ts              #   the MCP endpoint: stateless JSON-RPC over /mcp (Effect pipeline)
  mcp-tools.ts        #   the MCP tool registry (Effect Schema inputs + handlers over the user's DO)
  outline-ops.ts      #   pure server-side outline planners (snapshot -> atomic ChangeOp batch)
  sentry.ts           #   errors-only Sentry options for the Worker + DO (dormant when SENTRY_DSN is unset)
cli/                  # standalone public npm package (own lockfile, tests, Changesets, and changelog)
  src/                # commands, OAuth, MCP transport, and credential storage
  test/               # pure logic and Node executable/loopback integration tests
  scripts/            # package inspection, changeset gate, and release reconciliation
landing/              # dotflowy.com marketing site (own package, Vite config, and Worker)
  src/components/     # shared SiteChrome and page components
  src/routes/         # landing pages
e2e/                  # browser behavior tests; fixtures mock the data API
migrations/           # D1 SQL migrations (0001 nodes, 0002 kv = DO import source; 0003 Better Auth; 0004 OAuth/MCP; 0005 waitlist, retired)
wrangler.jsonc        # Worker + assets + Durable Object + D1 bindings (+ nodejs_compat)
vite.config.ts        # SPA mode + /api dev proxy
```
