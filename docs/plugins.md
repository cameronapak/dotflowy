# Plugin architecture

The editor is a clean core extended by **plugins**: modules compiled into the bundle via an internal registry, not runtime-loaded, one per `src/plugins/<name>/`. `code`, `links`, `tags`, `todos`, `daily`, and `route-bible` are themselves plugins, so the core carries no feature-specific branches.

Only reviewed code compiled into the bundle (Lane A) may draw on nodes, regardless of author. Unreviewed runtime code (Lane B) must stay in a sandboxed, user-opened panel, never in the outline or host document. See [trust boundaries](../SECURITY_MODEL.md#trust-boundaries-and-entry-points).

For plugin controls, menus and inline marks, follow the [app design guide](../DESIGN.md).

The images plugin renders files and images outside editable text in rows, zoomed titles and Quick add. The editor keeps their relative Markdown references in display order after the editable source for history, sync and mirrors. Caret offsets and text selections exclude them. Splitting or pasting multiple lines keeps attachments on the original node. Use the attachment menu to remove one with Undo.

An image’s optional title stores the saved size and uploaded dimensions (`"thumbnail 720x405"` or `"60% 720x405"`). Percentage-only titles still work. No title means 60% width. Expanding an image never changes its saved size.

The browser optimizes static, opaque JPEGs and PNGs within the upload limits. It caps the long edge at 2,560 pixels, tries WebP at quality 0.8 and falls back to JPEG at 0.85 if WebP is unavailable. It keeps the input unless the result saves at least 20%. Each queued upload reuses the same bytes on retry because the server binds the upload ID to their fingerprint. Downloads and ZIP exports use the stored file.

The plugin recognizes relative Markdown links to `files/uuid.ext` before ordinary links. The label stores the filename and the quoted title stores its size in bytes. Rename edits the label, never the storage key or extension. The Worker serves these files as private downloads. Only the PDF viewer turns verified PDF headers into a temporary PDF URL. Keep uploads out of text-only capture and embed routes.

Quick add binds uploads and retries to the invoking draft. A single failed file keeps its place while later files finish. Enter and Cmd+Enter leave rejected files behind when they require replacement, but keep the draft open for active, paused or retryable uploads. A lost reply can be checked by upload ID before resending bytes. Offline, sign-in and storage limits pause uploads together. After the last reference disappears, Settings → Data can restore a file to Home for 30 days.

Images and files share 250 MB on Free (10 MB per file) or 5 GB on Pro and Founding (25 MB per file). Active and removed bytes together may use twice that space. All plans have the same formats, ZIP export and recovery. HEIC, HEIF, JSON, YAML, YML, XML, OPML, ICS and VCF are downloads, never inline previews. The Worker limits uploads to 15 files and 50 MB per rolling minute.

For slash commands that defer work to a dialog or picker, call `ctx.onCommandApplied?.()` only after the choice takes effect. Opening, filtering or dismissing a picker does not count as learning a command. The caret menu handles text replacements itself.

- **`types.ts`** — the typed contract (`definePlugin`, `El`/`WidgetEl`, `TokenSpec`, `InteractionSpec`, `CommandSpec`, `KeymapSpec`, `SlotSpec`, `HeaderSlotSpec`, `SubheaderSlotSpec`, `ExternalDropTargetSpec`, `NodeProtection`, `ViewTransform`, `MenuSpec`, `InputSpec`, the Seam-J `Search*` types, `PluginContext`).
- **`index.ts`** — the one explicit ordered array `plugins = [todos, provenance, code, links, embeds, nodeLinks, routeBible, tags, emphasis, highlight, spoiler, quote, daily, scribble, presentation, focus, images]`. Embeds omit `focus` and `images`. Add a plugin = add a folder + one line. Array order is the precedence tiebreak and dispatch order. `editorFeaturePlugins` maps the reviewed optional plugins to their account preference keys.
- **`registry.ts`** — derives the token regex, dispatch, transforms, menus, commands, keymaps, slots, protection, search providers, and input chain from that array. Optional Bible, Daily, and Embeds editor seams refresh when account preferences change; widget registration, protection, and preloads remain unconditional. React consumers read dynamic slots and commands through `usePluginChrome`. The core consumes these and stays generic.

Seams wired today (each row: the contract, who owns it):

| Seam                        | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Owners                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **A** inline token          | regex fragment + `render → El \| WidgetEl`, composed into one `gu` regex; core owns escaping. Folding token emits a `data-src` atom (`contenteditable="false"`); React mode mounts a `<dotflowy-widget>` TSX atom. Precedence: links 0 < node-links 5 < daily date 6 < code 10 < route-bible 15 < tags 20 < emphasis 30 < highlight 35 < spoiler 40 < quote 45.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | code, links, node-links, daily (date token), tags, route-bible, emphasis, highlight, spoiler, quote                                     |
| **B** delegated interaction | one set of content-container handlers, dispatched by `target.closest(selector)`; core has zero feature knowledge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | links, node-links, daily (date chip), tags, route-bible, highlight (right-click recolor)                                                |
| **C** `/` command           | `CommandSpec`; the `/` list is `[...commandSpecs, ...CORE_COMMANDS]` (`src/data/core-commands.ts`). `/move`, `/mirror`, `/paragraph`, `/delete` stay core (`/delete` delegates to the `onDeleteNode` funnel).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | todos (`/todo`,`/bullet`), daily ("Send to Today"), emphasis (`/bold` etc.), highlight (`/highlight`)                                   |
| **D** keymap                | `{hotkey, run}`; reserved-key denylist guarded at load.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | todos (`Mod+Enter`/`Mod+D`), emphasis (`Mod+B`/`Mod+I`/`Mod+U`/`Mod+Shift+X`), highlight (`Mod+Shift+H`)                                |
| **E** side-collection       | plugin-owned data, no `Node` field (see Tag colors, below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | tags                                                                                                                                    |
| **F** node slot             | `{position:"row:before-text" \| "title:before-text" \| "row:after-text" \| "title:after-text", render(node,getCtx)}`, real JSX in rows and zoomed titles. `before-text` leads the node; `after-text` is the **budgeted trailing zone** (`NodeDecorations`), clipped to `--node-deco-budget` with an overflow panel. `slotsAt(position)` returns the precomputed-stable array.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | todos (checkbox), daily (date badge), focus (remaining-time pie)                                                                        |
| **F** header slot           | `{id, render(getCtx)}`, real JSX, no node — persistent actions in the header's right cluster.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | daily ("Today")                                                                                                                         |
| **F** subheader slot        | `{id, placement?, render(getCtx)}`, contextual chrome below the header. `placement: "full-width"` renders above the shared view-specific row. The whole band collapses when empty and sticks with the header.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | focus (full-width band), daily (week calendar), core filter bar                                                                         |
| **G** view transform        | per-node `hidesNode` predicate, composed into the one `isHidden`. Whole-tree DQL filtering belongs to the core (`buildQueryFilter`), with feature predicates supplied through Seam K.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | todos (hide-completed)                                                                                                                  |
| **H** caret menu            | `MenuSpec` (`trigger` + `entries`), driven by the generic `useMenus` engine.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | tags (`#`), node-links (`[[`)                                                                                                           |
| **I** input                 | `input.onPaste` (replacement string; sees the node's full `source`) + `input.autoformat` (rewrite just-typed text) + `input.afterPaste` (post-insert side effect with the clipboard `plain` text, may write back via `ctx.mutations`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | links (paste + title unfurl and re-paste refresh), todos (`[]`)                                                                         |
| **J** search providers      | `searchAliases`/`searchActions`/`searchAnnotation`; ctx is the minimal `{index, goTo}`, not a `PluginContext`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | daily                                                                                                                                   |
| **K** filter operator       | `filterOperators`: `{key, values?, bare?, anyValue?, swatch?, description, predicate(node,index,value)}` on `definePlugin` — the `key:value` terms a plugin owns in the `?q=` grammar. Core parses STRUCTURE (spaces=AND, `-`=NOT, uppercase `OR`, `"quotes"`, `key:value`, `#tag` in `src/data/filter-query.ts`); each predicate supplies MEANING. Folded into one `(key,value)→op` map at load (`buildFilterOperatorMap` THROWS on a duplicate (key,value) claim — the keymap guard's stricter twin), and the SAME list drives the autocomplete cheat sheet (`collectOperatorKeyInfos`). A KEY can have many owners (the guard is per-pair): core, todos, and provenance all extend `is`. One `anyValue` owner per key can match unlisted values after exact pairs. Core registers the node-kind operators (`is:todo\|bullet\|paragraph\|mirror`, `src/data/core-filter-operators.ts`), composed beside the plugin ones in `registry.ts`.                                                               | core (kinds), todos (`is:complete`), links (`has:link`), highlight (color values), provenance (`is:agent`, `from:`), quote (`is:quote`) |
| **L** capture destination   | `captureDestination(): CaptureDestination \| null` — quick-add's default target. **LAZY:** `label` is known synchronously (the `Today ▾` chip the instant the overlay opens), but `resolve()` get-or-creates the parent node **SEED-FREE** (like Send to Today) only at born-on-first-keystroke — so an abandoned open mints nothing. First non-null wins; no provider → top level (`resolve` yields null). Core (quick-add) never imports daily.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | daily (Today)                                                                                                                           |
| **M** external drop target  | `ExternalDropTargetSpec` exposes a reviewed Lane-A plugin control to the core-owned bullet drag. Core hit-tests the pointer center, gives an external target precedence over outline-gap projection, stamps `data-external-drop-active`, and passes the ordered structural roots to the plugin at drop time. The plugin owns styling and commits async work through `ctx.run`; there is no global-event bridge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | daily (the seven visible week-calendar days)                                                                                            |
| **N** view stream           | `viewStream(rootId): ViewStream \| null` + `viewStreamChanged(cb)`. The plugin names the sections around a zoom root (keys, emptiness, placeholder titles, folds, create-on-first-keystroke); core owns the one flat list, scroll, `?day=` URL sync, and the caret walk across sections. Commands target the focused section via `getViewRootId()`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | daily (Day stream)                                                                                                                      |
| —                           | **overlay host** `ctx.openOverlay(node\|null)` (self-positioning popover) + **Tier-3 panel host** `ctx.openPanel(node\|null)` (a `Sheet` slide-in with backdrop + dismiss, mounted in `OutlineEditor` — the contained home for rich UI, the node-decoration overflow target, and the only surface a future Lane-B MCP App may render into); **protected nodes** `protects(id) → boolean \| NodeProtection` — the plugin only _declares which_ nodes; the **core enforces all four rules** (no delete / blank / to-do / complete) in `components/protection.tsx` (`guardProtected` on the command funnels, `signalRejection` on the blur heal) with a shake (`rejectRow`) + toast. A bare `true` is enough (core supplies default copy and a shield); the descriptor is **all overrides** (`reason`, `blankReason`/`taskReason`/`completeReason`, `canonicalText`, optional plugin-owned `indicator`). Reactive `<ProtectionIndicator>` via `useIsProtected` tracks async protection like the daily index. | tags (picker), daily (container)                                                                                                        |

Feature → seams: **code** A · **links** A+B+C+D+I+K · **node-links** A(widget)+B+H · **route-bible** A(widget)+B · **tags** A+B+E+H (plus a `#tag` term into the CORE `?q=` filter on chip click) · **provenance** F+K · **emphasis** A(folding)+C+D · **highlight** A(folding)+B+C+D+K · **spoiler** A(folding)+C+D · **quote** A(folding)+C+K · **todos** C+D+F(row+title)+G+I+K · **daily** A(widget)+B+C+F(header)+F(subheader)+F(row+title)+J+L+M+N+protected. The `?q=` filter grammar itself is CORE (Seam K operators + `buildQueryFilter`), not a plugin. Seam **L** feeds the CORE quick-add surface, not a plugin render path.

**Presentations** use a whole-node command (`Present` in `/`, row actions and Find)
and a page action (`Present this page` in the desktop header, View, mobile More
and Find). Both open a read-only overlay. It snapshots nodes, linked labels,
numbering and mirror counts, including folded branches, through the visible
row walk with mirrors, visibility preferences and the current filter. The optional
third argument to `CommandSpec.run` preserves the selected render key so a
filtered mirror branch shows only that occurrence's points. A heading
appears alone before its points. Each branch becomes a heading in turn, with a
clickable parent breadcrumb above it. Navigating slides never changes editor
zoom, folds or locks. Slides reuse editor text decorations, glyphs and permitted embeds.
Editing controls stay inert, lock indicators are omitted and spoilers stay redacted.
Presentation settings hide AI and app icons by default. Presenters can show
them or hide mirror counts, the parent breadcrumb, the step counter or the
Dotflowy wordmark. The account remembers all five choices, including dismissing
the logo, in `account-prefs` under `presentation:display`. They never edit the outline.
Hover over the wordmark or tab to its close button to dismiss it. Arrow keys
and Page Up/Down fade the navigation buttons until pointer movement, touch
or focus returns to the controls.
Reveals move the group together. Zoom uses the editor's native `zoom-target`
transition between row and title. Reduced motion skips both movements.

The links keymap uses `Mod+K` only for a formattable text selection in a focused
node editor. Otherwise, the command center keeps the shortcut. Quick-add hosts
the create-link overlay inside its dialog's focus trap and restores its draft
DOM when the overlay closes.

**Global actions and editor font.** `globalActions()` returns node-less
Cmd+K commands; IDs are namespaced by plugin. `menuLabel` projects an action into
the View menu; adding `checked` makes it a toggle. Use `mobileMenuLabel` instead
for a shortcut that belongs only in the phone's More sheet because the desktop
toolbar already exposes it. `available(rootId)` gates a
page action in both surfaces, and `run(rootId)` receives the route-owned page
root, never the Day stream's caret section. These actions remain available when optional
editor seams are off, so Bible, Daily, and Embeds can be re-enabled. Daily also
exposes its existing calendar preferences. External-embed permission opens
Settings with its existing disclosure rather than granting consent directly.
`editorFont()` supplies only a font family (first non-null wins); core applies
it to `.node-text` and inline descendants in all three writing paths, plus
the Day stream's empty-section entry line and node drag previews. Selection
counts, navigation and embed bodies keep their own fonts.
`chromeChanged` publishes changes to browser-local
mode state without rebuilding tokens. Scribble uses these seams plus an
existing header slot for its active-only off-switch. No arbitrary CSS seam.

Redacted Script covers Latin and Latin Extended. Keep Dotflowy Scribble next
in the font stack so other scripts use pen strokes before the browser tries
readable system fonts. Rebuild it with `uv run scripts/scribble-font.py`.
Unsupported glyphs and font load failures can still reveal text. Scribble is
a writing aid, not a privacy guarantee.

**Mobile destinations.**
Daily renders the same Today button on desktop and phone. Its header slot sets
`hideInInlineEmbed` so narrow inline cards omit Today until expanded. Turning
off Daily removes its header slot on both layouts.

**Focus sessions.** `focus` uses C, F (full-width subheader and
row/title after-text), and global actions. Its picker and PiP card use the kit.
The session is account-keyed browser-local state shared across tabs, with absolute
deadlines and focus time excluding pauses and breaks. Pomodoro moves to a break
at the focus deadline, then waits for a click before the next round. Done ends
the whole session. Reflection appends one ordinary child under the true source
through an atomic structural write. `focus:settings` lives in `account-prefs`,
beside its `editor-feature:focus` switch; turning it off ends a running session.
Document PiP opens only by a click in desktop
Chrome and is unavailable in Safari and on phones.

**Still core-wired (deliberately, awaiting future seams):** fade-inheritance (`faded`/`ancestorCompleted`) and Backspace kind demotion still read `completed`/`isTask`/`kind` in the row and its keymap; the bullet-vs-paragraph glyph and paragraph-to-bullet `- ` autoformat read `kind` there too (core's own field), and the quote bar reads `isQuoteText` on the text, as do the quote's Enter and Backspace rules; the `/` palette still runs `useSlashMenu` (only its command _list_ is registry-driven).

Numbered nodes are core-owned too: `/numbered`, row-only `1. ` conversion,
Enter/Backspace, and the position-local number handle. Numbered Kind takes glyph precedence
over a quote bar; quote marker editing still takes keyboard precedence.

Emphasis, highlights, and revealed spoilers opt into
`TokenView.renderInline(text, start)`, reusing the combined candidate scan on
strictly smaller slices with absolute UTF-16 source offsets. `TokenSpec.matchEnd`
optionally resolves a balanced candidate's extent. Nested `El` children may
include widget descriptors. Formatted link labels restrict this scan to tokens
with `formatting: true`, preventing nested interactive controls. Code and
concealed spoilers stay opaque.

Manual and fetched link titles keep non-nested bracket pairs, as in `[[DEMO-123] Fix login](url)`.
For unmatched, nested or link-shaped brackets, use Markdown escapes (`\[`, `\]`,
`\\`). Literal HTML entities stay literal. Decode once for display and Edit Link, after parsing the
destination. The inline source editor keeps the original offsets and spelling.
The next `](` starts a destination. A complete `[[id]](url)` or `[[date]](url)`
is an external link, so search, backlinks and exports must not resolve its title
as a native reference. An unmatched opening bracket in preceding prose stays
outside the link. Legacy `[[APP-1 fix](url)` titles still parse. When the escaped
grammar fails, a balanced path such as `C:\[Archive]\report` keeps its literal
backslashes. Embed conversion requires the first link to span the whole trimmed
bullet, so a second destination cannot replace the first.

A paste that replaces a selection cancels pending titles for the links it
touches, even if the replacement starts with identical text. A rejected paste
keeps those requests. While Quick Add waits for its node ID, another edit
invalidates queued explicit refreshes. Refreshing a different URL is not an edit.

Tags start at a text boundary or after whitespace. A name uses Unicode letters,
numbers, `_`, or `-` and needs at least one letter. `#123` stays searchable
text, while `#3D` is a tag. Autocomplete accepts a numeric prefix so typing `#3`
can still suggest `#3D`. Six- and eight-character hex colors containing a digit
stay text (`#ff5733`, `#ff573380`). Short names, letters-only names and longer
tags like `#ff5733-plan` remain tags. Use inline code for a literal `#example`.

The pure tag parser walks complete formatting interiors using the same grammar,
so `**#tag**`, `_#tag_`, and `==#tag==` contribute the chip's exact tag name to
filters, autocomplete, and counts. Closing underscores are formatting fences,
not tag-name characters. Code and link labels do not contribute tags. Human tag
filters can still find their own concealed spoiler interiors.

**Constraints when touching this:** keep token `render` output byte-stable (the `decorate` cache compares strings) and allocation-light (runs per keystroke); never hand the core raw HTML (return `El`/`WidgetEl`); don't reintroduce N separate token scans. **Shared token helpers live in `src/plugins/token-kit.ts`** (`isRevealed` fold/reveal predicate, verbatim-match-or-drop write-back, `spliceToken` re-export) — use them, don't re-copy the predicate; `spliceToken` itself lives in the dependency-free `token-splice.ts` so worker-reachable data modules can import it without dragging DOM types into the Workers tsconfig. **Plugin UI comes from `src/plugins/kit.ts`** — the curated shadcn surface a Lane-A plugin may use; a plugin importing `@/components/ui/*` directly is an oxlint error (`no-restricted-imports` override on `src/plugins/**`). Add a component to the kit when a plugin needs it; there is no plugin `styles` seam (style via Tailwind utilities on your `El`/JSX). **Paint with theme tokens, never literal colors** (`text-muted-foreground`, `bg-(--tag-blue)`, `text-primary-ink`, `bg-(--spoiler)`): a color theme recolors the tokens and blends the accent palette toward its background, and a literal `oklch()` or `#hex` breaks on every theme but one.

Add a new side-collection to `KV_COLLECTIONS` in `worker/index.ts`. The e2e kv mock accepts any name.

## Icons

App UI and plugin icons come from `src/lib/icons.tsx`: free Hugeicons Stroke
Rounded artwork, rendered at its default 1.5 stroke. The shared module binds icon
data to components once, so command and plugin contracts still accept ordinary
components. Use those exports rather than new per-plugin wrappers or stroke
adjustments. Sizes and hitboxes remain owned by their existing surfaces.

`components.json` selects Hugeicons for new shadcn components. Route generated
icons through the shared module and remove any generated `strokeWidth={2}`.
The two text-free CSS masks in `src/styles.css` use the matching Hugeicons pencil
and highlighter paths at 1.5; masks keep token markup and caret offsets unchanged.
Brand marks and the live Focus progress pie are not UI-library icons. The
separate landing package is outside this app convention. License notices live
in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

## Optional editor features

Settings → Plugins controls Bible references, Daily notes, Embeds, and Focus
sessions, all on by default. Each row's options open in a one-at-a-time
accordion; `/settings#daily`, `#embeds`, and `#focus` open one directly. Plugin
options use `SettingsOptionRow` from the kit so they share one layout.
`src/data/editor-features.ts` stores `editor-feature:bible`,
`editor-feature:daily`, `editor-feature:embeds`, and `editor-feature:focus` in
the per-user `account-prefs` namespace. Local
changes apply optimistically, failed saves roll back, and other tabs and devices
refresh on focus. Optional controls wait for the initial preference read.

New email and Google accounts start with contextual tips enabled. Existing
accounts can opt in under Settings → Editor. Missing, pending or failed reads
of `tips:enabled` keep tips quiet without hiding empty prompts or menu labels.
Show at most one unsolicited hint per account per tab session. Retire basic
hints when shown or performed and the slash prompt after three successful
invocations. Merge `tips:progress` by generation and deduplicate invocation IDs
so retries cannot retire it early. Reset advances the generation to reject late
saves without changing the switch, notes or launch preference.

Turning a feature off changes tokens, interactions, commands, chrome, search
providers, and the default capture destination, not stored text or mappings.
Daily scaffold protection and preloads stay active. The node-link picker also
omits Daily date suggestions. All three editor render paths redecorate from DOM
source text while preserving the caret; composing text waits until IME ends.
CLI and MCP daily operations remain available.

Daily notes open one day at a time unless the account opts into Day Stream
under Settings → Experiments. The old opt-in stays untouched and has no effect.
The experiment includes Empty days options. Browsing dates creates no notes
in either mode. The first keystroke creates the missing day. Keep a single editor
and virtualized list across sections: separate editors split focus, selection and
drag handling at every boundary. Track the visible day with `?day=` through the
router. Changing the zoom root on scroll remounts the editor and loses the caret.

Embeds also requires the independent `external-embeds` account permission,
off by default. Approval must persist before provider requests start. The reviewed
`row:body` and `title:body` positions render below editable text through
`NodeBody`; these block slots are outside the trailing decoration budget.
Quick-add does not render them. Core preserves the source link with the plugin
off. Provider HTML never enters the authenticated app document.

## Editor render paths

**A node renders in three places**, with three keymaps: `OutlineRow` /
`useBulletKeymap`, `ZoomedTitle`'s inline `useHotkeys`, and `MiniNodeEditor`.
Delegated pointers, `/`, and caret menus already reach all three. Keymaps and
slots do not. The `refs` registry maps a node id to its contentEditable span;
the zoomed title registers under `rootId`.

`el.textContent` is not the source. Folding tokens render `data-src` atoms.
Read with `readSource(el)`. Caret offsets are SOURCE offsets through
`getCaretOffset` / `setCaretOffset`.
Stored text writes to the DOM only when it differs.

`editor-decoration.ts` shares three responsibilities without owning the editor
DOM, mutations, history, or keymaps:

- `useInputDecoration` pauses input decoration during composition, then reads
  source, writes it through the surface's callback, and decorates on composition
  end. Input writes and menu updates still happen during composition. Only rows
  run autoformat, only on text insertion; the input includes the source caret
  offset so plugins can require a just-completed marker. Deletion and edits
  elsewhere must leave literal markers alone. Task markers strip no following
  source whitespace. All source/range math stays in `inline-code.ts`; decoration
  preserves both selection endpoints and forward/backward direction.
- `useCaretReveal` replaces the previous watcher on focus and disposes it on
  blur or unmount, including disconnects without blur. Deferred focus reveal
  still reads live source at frame time. Rows and titles check stored text for
  folding tokens; Quick-add checks its draft DOM.
- `useStoredTextDecoration` reconciles rows and titles after every render,
  skipping composition, already-painted text, and focused echoes unless history
  is restoring. The title retains its existing focused-prefix hold; rows accept
  local shrinks. Quick-add does not use store-to-DOM reconciliation: its draft
  adoption, clearing, restoration, and history scope remain capture-owned.

Row mount-time seeding still precedes virtualized pending-focus claims. Mirror
text writes use the content id; focus uses the render path. Enter/type/Enter
stays synchronous, and persistence ordering and rollback remain data-layer
responsibilities. No host reuse or DOM attribute changes belong in these hooks.

Regression coverage: `emphasis.spec.ts` and `enter-split.spec.ts` cover source
ranges and immediate typing; `quick-add.spec.ts` covers listener lifetime and
capture adoption; `undo-redo.spec.ts` covers IME, rollback, and history isolation;
`mirror-editing.spec.ts`, `multi-frame-echo.spec.ts`, and
`virtualized-windowing.spec.ts` cover mirrors, echoes, and offscreen focus.

`OutlineEditor` and `SwitcherDialog` carry `"use no memo"`. Keep the hand-tuned
`memo` / `useMemo` on the contentEditable hot path.

The visible-neighbor walk must mirror render visibility. Assert nesting through
`data-parent-id` and `data-depth` — the windowed list is flat.
