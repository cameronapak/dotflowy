# Architecture

How Dotflowy stores, syncs, and renders an outline. Agent pointers live in
[`AGENTS.md`](../AGENTS.md). Each load-bearing decision has a write-up in
[`docs/adr/`](./adr/).

## Task map

Start with the owners and tests for your task. Before changing a shared
function's contract, find all its callers. Test commands and build modes live
in [the contributor guide](../CONTRIBUTING.md#package-checks).

| Task                                      | Owners and relationships                                                                                                                                                                                                                                                                                                                                                    | Focused checks and context                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Zoom, collapse, and focus                 | [`OutlineEditor.tsx`](../src/components/OutlineEditor.tsx) owns `useZoomNavigation`; [`visible-order.ts`](../src/data/visible-order.ts) builds visible rows; [`virtual-nav.ts`](../src/data/virtual-nav.ts) scrolls visible but unmounted rows. A missing DOM ref alone does not mean a row is hidden.                                                                      | [`zoom-navigation.spec.ts`](../e2e/zoom-navigation.spec.ts), [`zoom-perf.spec.ts`](../e2e/zoom-perf.spec.ts); ADRs [0019](./adr/0019-virtualized-outline-rendering.md), [0022](./adr/0022-node-mirrors.md).                                                                                                                                      |
| Mobile keyboard and quick-add positioning | [`use-keyboard-viewport.ts`](../src/hooks/use-keyboard-viewport.ts) is shared by [`MobileActionsBar.tsx`](../src/components/MobileActionsBar.tsx) and [`quick-add.tsx`](../src/components/quick-add.tsx). The outline owns vertical scrolling through `.outline-scroll`; leave Safari viewport panning native. Check both consumers.                                        | [`mobile-actions-bar.spec.ts`](../e2e/mobile-actions-bar.spec.ts), [`quick-add.spec.ts`](../e2e/quick-add.spec.ts); ADRs [0030](./adr/0030-mobile-actions-bar.md), [0077](./adr/0077-screen-height-editor-shell.md).                                                                                                                             |
| Share target (OS share sheet)             | [`manifest.webmanifest`](../public/manifest.webmanifest) declares it; [`capture.ts`](../worker/capture.ts) owns the `POST /share` handoff and the session-only `/api/share`; [`share.tsx`](../src/routes/share.tsx) shows the preview and saves only on Add to Today. Loading `/share` must never write.                                                                    | [`capture-real.test.ts`](../worker/capture-real.test.ts), [`workflow.spec.ts`](../e2e/worker-browser/workflow.spec.ts); [ADR 0085](./adr/0085-pwa-share-target.md).                                                                                                                                                                              |
| Selection formatting (desktop and touch)  | [`selection-format.tsx`](../src/components/selection-format.tsx) owns the button set and target read for [`SelectionFormatToolbar.tsx`](../src/components/SelectionFormatToolbar.tsx) and the format mode of [`MobileActionsBar.tsx`](../src/components/MobileActionsBar.tsx). Both call `useSelectionFormatActions` in `OutlineEditor.tsx`.                                | [`selection-format-toolbar.spec.ts`](../e2e/selection-format-toolbar.spec.ts), [`mobile-actions-bar.spec.ts`](../e2e/mobile-actions-bar.spec.ts), [`selection-format-webkit.spec.ts`](../e2e/selection-format-webkit.spec.ts); ADR [0036](./adr/0036-desktop-selection-formatting-toolbar.md), [0069](./adr/0069-touch-selection-formatting.md). |
| MCP and CLI                               | [`mcp-tools.ts`](../worker/mcp-tools.ts) owns server contracts; [`commands.ts`](../cli/src/commands.ts) maps CLI commands; [`auth.ts`](../cli/src/auth.ts) handles CLI OAuth.                                                                                                                                                                                               | [`mcp.test.ts`](../worker/mcp.test.ts), [`CLI tests`](../cli/test), [`CLI guide`](../cli/README.md); ADRs [0026](./adr/0026-agent-native-mcp-server.md), [0061](./adr/0061-cli-mcp-compatibility.md), [0062](./adr/0062-automated-cli-releases.md).                                                                                              |
| Stream and Voicenotes capture connections | [`capture-webhooks.ts`](../worker/capture-webhooks.ts) adapts webhooks to shared [`capture.ts`](../worker/capture.ts) intake and [`capture-keys.ts`](../worker/capture-keys.ts) lifecycle; [`webhook-setup-dialog.tsx`](../src/components/webhook-setup-dialog.tsx) owns setup.                                                                                             | [`capture-real.test.ts`](../worker/capture-real.test.ts), [`api-key-reminders.test.ts`](../worker/api-key-reminders.test.ts); [ADR 0097](./adr/0097-stream-capture-connection.md), [ADR 0105](./adr/0105-voicenotes-summaries.md).                                                                                                               |
| Settings and editor features              | [`settings.tsx`](../src/routes/settings.tsx) owns setup and switches; [`editor-features.ts`](../src/data/editor-features.ts) persists namespaced `account-prefs` rows; [`registry.ts`](../src/plugins/registry.ts) projects optional editor seams. Protection and external-tool permissions stay independent.                                                               | [`settings.spec.ts`](../e2e/settings.spec.ts), [`editor-features.spec.ts`](../e2e/editor-features.spec.ts); [ADR 0064](./adr/0064-account-wide-editor-feature-preferences.md).                                                                                                                                                                   |
| Color themes and accent colors            | [`styles.css`](../src/styles.css) owns the tokens and blended accents; [`scripts/gen-themes.ts`](../scripts/gen-themes.ts) generates [`themes.css`](../src/themes.css); [`color-theme.ts`](../src/components/color-theme.ts) applies and syncs the choice; [`custom-theme.ts`](../src/data/custom-theme.ts) derives Custom themes. Paint with tokens, never literal colors. | [`color-themes.spec.ts`](../e2e/color-themes.spec.ts); [ADR 0082](./adr/0082-color-themes.md), [0088](./adr/0088-custom-themes.md).                                                                                                                                                                                                              |
| Allo font experiment                      | [`typeface.ts`](../src/components/typeface.ts) applies, caches, and syncs the font; [`typeface-picker.tsx`](../src/components/typeface-picker.tsx) owns the knobs; [`allo-font.ts`](../src/data/allo-font.ts) decodes the account row; [`styles.css`](../src/styles.css) owns the `@font-face` rules, which must match [`allo-subsets.sh`](../scripts/allo-subsets.sh).     | [`allo-font.spec.ts`](../e2e/allo-font.spec.ts); [ADR 0104](./adr/0104-allo-font-experiment.md).                                                                                                                                                                                                                                                 |
| Landing page                              | [`SiteChrome.tsx`](../landing/src/components/SiteChrome.tsx) owns shared navigation/footer; [`landing/src/routes/`](../landing/src/routes) owns pages. The landing app has its own package and Vite configuration.                                                                                                                                                          | Landing typecheck/build and rendered desktop/mobile checks; [local loops](../CONTRIBUTING.md#running-locally).                                                                                                                                                                                                                                   |

## The shape of the system

Your outline is stored in a TanStack DB collection. By default that's backed by
a per-user **Cloudflare Durable Object** (its colocated SQLite) through a
Worker — writes go to `/api/nodes`, live reads over `/api/sync` (WebSocket) —
so edits show up on your other tabs/devices without refocusing. See
[the sync design](./adr/0008-sync-via-a-per-user-durable-object.md). The
flat-row data model means swapping the backend is a collection-options change,
not a rewrite.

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
  origin,                             // null if you wrote it; else its source: an MCP sourceApp, or a non-AI external source such as Sandbar Stream, Apple Shortcut, or the CLI (ADR 0081)
  createdAt, updatedAt
}
```

A bullet, a to-do, a paragraph, a numbered node, and an Embed are the five **kinds** of node — mutually
exclusive presentations of the same thing, converted between but never
combined. `completed` is orthogonal: any node can be done. See
[paragraph nodes](./adr/0045-paragraph-node-kind.md) and
[Embed nodes](./adr/0016-link-title-unfurl.md), and
[numbered nodes](./adr/0080-numbered-nodes.md). An Embed stores only its URL in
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
`createNode()` — a schema default makes the field optional in the encoded type
([ADR 0003](./adr/0003-no-schema-defaults.md)). Also update any MCP/CLI output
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
Daily plugin's view stream renders it as a placeholder (ADR 0070, issue #608). The editor remounts per zoom via `key={nodeId}`.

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
overlay is held until the socket echoes the committed change. See
[the sync design](./adr/0008-sync-via-a-per-user-durable-object.md) and
[atomic structural writes](./adr/0009-atomic-structural-writes.md).

Plugin **side-collections** (tag colors, the daily index, the changelog
cursor) are query collections over a generic `/api/kv` store (one `kv` table
in the same DO, namespaced by collection), reconciling on tab focus — so a
custom tag color or a daily note follows you across devices too.

### Where sync stands

The collection interface is backend-agnostic — that's how moving the backend
(localStorage → D1 → a per-user Durable Object) touched only `collection.ts`
and the Worker, leaving every component and the tree logic unchanged.

Today, **nodes sync live** over a per-user WebSocket (`/api/sync`): optimistic
writes still POST/PATCH/DELETE `/api/nodes`, and the DO broadcasts deltas to
every connected tab/device. **Side-collections** (tag colors, daily index)
still reconcile on tab focus (`refetchOnWindowFocus`). Not yet built:

- **Sharing** — a node + subtree shared with another user (a future "mount"
  pointer; see [the sync design](./adr/0008-sync-via-a-per-user-durable-object.md)).

A returning owner's pre-DO outline is carried over **server-side**: the Worker
does a one-time, non-destructive copy of any pre-DO D1 rows into the owner's
Durable Object on first `/api/sync` connect (`ensureSeeded`). There is no
client-side `localStorage` migration — localStorage is browser-scoped but
accounts are per-user, so importing it would leak one browser's leftover
outline into every new account that signed in there.

See [the sync design](./adr/0008-sync-via-a-per-user-durable-object.md) for the
design and rejected alternatives (incl. why a Durable Object over D1-direct or
ElectricSQL).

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
[the plugin architecture](./adr/0001-plugin-architecture.md).

## Stack

| Layer         | Choice                                                 | Why                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework     | TanStack Start (SPA mode)                              | File-based routing, no SSR needed for a local-first app                                                                                                                                                                                                                                                                                                                       |
| Data          | TanStack DB collections over a per-user Durable Object | Optimistic mutations, schema-validated; the flat-row model swaps backends by changing collection options. Nodes ride a custom sync collection (live `/api/sync` WebSocket, writes via `/api/nodes`); plugin side data (tag colors, daily index) rides query collections over a generic `/api/kv` store ([the sync design](./adr/0008-sync-via-a-per-user-durable-object.md)). |
| Backend       | Cloudflare Worker + Durable Objects                    | One Worker serves the SPA and routes the `/api/nodes` + `/api/kv` sync APIs to a per-user Durable Object ([the auth gate](./adr/0011-the-auth-gate.md))                                                                                                                                                                                                                       |
| Auth          | Better Auth (email + password)                         | Its `user` table is the identity store and `user.id` keys each user's DO. Sessions in D1                                                                                                                                                                                                                                                                                      |
| Validation    | Effect Schema                                          | Standard-schema compatible (via `toStandardSchemaV1`), drives the collection's item type; one schema language across client + Worker                                                                                                                                                                                                                                          |
| Build         | Vite 8                                                 | What Start uses                                                                                                                                                                                                                                                                                                                                                               |
| Runtime       | Bun (dev/install)                                      | Fast; npm/pnpm/yarn work too                                                                                                                                                                                                                                                                                                                                                  |
| Observability | Sentry (errors-only)                                   | The browser, Worker and DO report exceptions only when configured. The official build gets the browser DSN from GitHub Actions. The Worker and DO read a Worker secret. Forks default to no reporting. Outline node text never rides an error payload.                                                                                                                        |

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
  plugins/            # the editor's plugin layer (see docs/adr/0001-plugin-architecture.md)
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
docs/adr/             # one ADR per load-bearing decision (history in git log)
vite.config.ts        # SPA mode + /api dev proxy
```
