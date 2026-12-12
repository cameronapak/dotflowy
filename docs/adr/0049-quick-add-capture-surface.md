# Quick-add: a distraction-free capture surface, defaulting to Today via a plugin seam

The pain: to add one thing to Today you open the app, click Today, and the day's existing clutter grabs your attention — so you forget the thing you came to write. Quick-add is a focused overlay that captures a real node in one uninterrupted gesture and **never shows you Today** unless you choose to look. It defaults to Today but can target any node; relocating is an optional after-the-fact step, not a decision on the hot path. This is deliberately **Today-default, not Inbox-default** — a divergence from the category norm (Workflowy/Todoist/Things all capture to an Inbox), coherent for a Today-centric user, with "relocate optional" as the pressure valve.

## The decisions

1. **Commit-immediately, relocate optional — not compose-then-place.** On confirm the node is already real and in its destination; placement is never a required step in the capture ritual. The stated pain is _distraction_, and the zero-decision default (everything to Today, untouched) is what removes friction at the exact moment it hurts. Rejected hold-in-buffer (forces a location decision every capture) and an Inbox bucket (adds a triage habit the user doesn't want).

2. **The surface is a full mini single-node editor, not a plain input.** Real editor machinery scoped to one node so `#tags`, `[[`links, `/paragraph`, emphasis/highlight/spoiler, folding, and the caret menus all work live while composing. It reuses the `ZoomedTitle` render path (source-offset caret, reveal watcher, caret menus) heavily. This makes quick-add a **third render path** for a node (list bullet → zoomed title → mini-editor); the two-render-paths trap becomes a three-path trap, and the curated-keymap wiring is the likeliest place for drift. We reuse via shared extraction where clean rather than hand-rolling a third path or over-abstracting for one consumer.

3. **The node is born on first keystroke in the current destination**, edited live-synced. Not born-on-open (guarantees an empty-node flicker + always needs cleanup). An untouched or fully-cleared capture leaves **nothing** in the tree — discard-if-empty, the daily seed-line discipline. Changing the destination mid-compose **live-moves** the node.

4. **Text-authoring keymap only.** Structural nav (indent/outdent, move up/down, zoom, cross-bullet arrows, expand/collapse) is suppressed in this surface — the node is a live child of Today, so those commands technically act on it in Today's context, which is confusing or actively breaks the flow (Tab would indent your capture under Today's previous child; zoom would navigate away). Curate the slash list + gate the structural hotkeys for this surface.

5. **Rapid-fire: Enter = commit & next, Esc closes.** Single node per commit; Enter clears the editor for the next capture and the overlay stays open for a burst. Each thought is its own sibling, appended at the **bottom** of today (chronological log). Rejected Enter = new line (reintroduces the full outline's complexity into a distraction-free surface) and Enter = commit & close (re-press the hotkey per thought, worse for a burst).

6. **Destination resets to Today on each new node**, and an inline `Today ▾` chip retargets the current node via a compact fuzzy picker reusing `MoveDialogInner`'s target search (not its modal chrome — no modal-over-modal). Reset keeps the zero-decision default sacred; per-node override is the exception. Rejected session-sticky destinations (silent mis-filing after one context shift).

7. **Proof-of-capture without the clutter: a quiet running list of _this session's_ captures** inside the overlay, with inline relocate per row, cleared when the overlay closes. Fire five thoughts fast and still confirm they landed — without peeking at Today, which is the whole point. Rejected toast-only (nothing to glance at) and pure-void (the "did that save?" itch pulls you out to check Today).

8. **Every commit and live-move is one `runStructural` batch** (ADR 0009) → one Cmd+Z each. Today is get-or-created **seed-free** (like Send to Today, ADR 0041 — quick-add is a "leaves structure untouched" path, not one of the three write-intent surfaces that seed an entry line), so a freshly-created day gets the capture as its first child with no stray empty line. The destination is resolved **lazily, on the first keystroke — not on open**: the seam provider exposes a `label` (shown in the chip immediately) plus a `resolve()` that get-or-creates the node, invoked only at born time. So opening quick-add and typing nothing mints **no** today's note — an abandoned open leaves zero trace, the same discard-if-empty guarantee that governs the capture node itself. Because `resolve()` is async (the daily claim) while a keystroke is synchronous, the typed character lands in the DOM immediately and the node id settles a moment later against the draft's own buffered text; a fast Enter waits for that id before filing, and an in-flight born still saves its capture if the overlay closes mid-claim (commit-immediately).

## Architecture: core surface, Today-default via a new plugin seam

Quick-add is **core chrome**, mounted in `__root.tsx` like the Cmd+K command center — a general capture surface (own hotkey, own overlay, a phone header button, a Cmd+K action) is a category error inside the daily plugin, and the plugin seams don't cleanly host a global overlay + hotkey.

But "default to Today" is a **daily-plugin concept**, and the clean-core rule (ADR 0001) forbids core importing a plugin. So the default destination is resolved through a **new seam — a "default capture destination" provider** the daily plugin fills ("the capture default is today's note; get-or-create it seed-free"). The provider is a **lazy** shape — `{ label, resolve() }` — so core can show the chip's label without creating anything and only invoke `resolve()` at born time (see decision 8). Core never imports `daily`; if the seam has no provider, quick-add falls back to the **top level** (`resolve` yields `null`). This seam goes in `src/plugins/types.ts` + `registry.ts` alongside the others. Rejected a direct `goToDate` import from core (the exact core→plugin coupling ADR 0001 forbids — a precedent that erodes the boundary) and shipping quick-add inside the daily plugin.

The overlay is rendered in the shared shadcn `Dialog` frame (the same one the Cmd+K command center uses) so quick-add reads as its sibling — Base UI's dialog owns focus-trap/Escape/backdrop/a11y, positioned `top-1/3` on a fine pointer and keyboard-anchored (ADR 0030) on a coarse one. Behavior is unchanged; only the shell chrome was restyled.

## Reach

- **Desktop:** the bare **`q`** hotkey (Todoist parity) + a Cmd+K action. `q` fires only when you're not typing (no modifier, focus not in a contentEditable/input, no dialog open), so it can't misfire mid-edit. It **superseded `Opt+Cmd+N`** (Workflowy parity): that chord is swallowed by browsers and macOS — including the in-app browser — so it never reliably fired, while single-key capture is the established web-app idiom (Todoist/Linear/Gmail) and needs no chord the browser can claim. **No new desktop header button** — Cmd+K already has one and quick-add is a Cmd+K action, so the header stays exactly as it is.
- **Mobile:** below 768px, a trailing Quick-add button in the outline header replaces the floating capture button ([ADR 0076](./0076-mobile-navigation-dock.md)). There is no floating capture button anywhere: Cameron removed it in December 2026 because it appeared on pages without the outline header and on wider touch screens, where it read as stray chrome. Those surfaces reach capture through the header, Cmd+K, or `q`. Full rapid-fire parity, keyboard-anchored like the mobile actions bar (ADR 0030).

## Opening focus on touch

Once account preferences are ready, opening Quick-add synchronously mounts the
portaled editor and focuses it before the opening tap returns. Do not put that
focus behind a promise, a passive effect, or an animation frame: iOS Safari
requires the user gesture to raise its software keyboard. Focus runs immediately
after the flushed mount, once the portal and editor focus handlers exist.
Quick-add opts out of the Dialog's
deferred initial focus, but retains its focus trap and close-focus restoration.
Desktop openers use the same path. Keyboard viewport positioning is unchanged.

The initial preference gate from [ADR 0064](./0064-account-wide-editor-feature-preferences.md)
remains: if the first account read is still pending, wait before opening rather
than guessing a destination. That delayed first open cannot promise to raise the
iOS keyboard; subsequent taps use the synchronous path. Browser regression tests
observe focus before the opening click finishes on the mobile header button. Emulated WebKit cannot prove a physical iPhone keyboard opens.

## Non-goals (v1) and deferred

- **In-app only.** A web SPA can't do OS-global capture the way Workflowy's Electron app does (`Opt+Cmd+N` fires app-unfocused there). The stated pain is in-app anyway. True from-anywhere capture (desktop shell / browser extension) is a separate, much larger effort.
- **No clipboard magic** (auto-insert clipboard text, HTML→Markdown, page-title grab on open). Pasting a URL still unfurls its title via the links plugin; you just paste manually.
- **The mobile bottom tab bar** is separate navigation, now specified in [ADR 0076](./0076-mobile-navigation-dock.md). Quick-add remains an action, not a tab.

## Amendment (2026-07): Enter commits & closes, Cmd+Enter is the burst key, an off-page toast, inline before-text slots

Decision 5's "Enter = commit & next, overlay stays open" was **reconsidered and inverted**. The overlay proved to read as one-and-done far more often than as a burst, so the low-friction default should be the one-thing capture, with the burst behind a modifier. Four decisions supersede/augment the originals; the async capture engine (decisions 3 & 8) is unchanged.

1. **Enter = commit & CLOSE (supersedes decision 5's Enter).** Enter files the single current draft and dismisses the overlay. An empty Enter just closes (nothing born, no toast). This is the zero-friction "capture one thing and get back to what I was doing" path — the overlay never lingers when you only had one thought.

2. **Cmd+Enter = commit & NEXT, always (supersedes decision 5's rapid-fire; resolves the Mod+Enter conflict).** Cmd+Enter takes the old Enter behavior: commit, clear the editor, keep the overlay open, append to the session list. It is claimed **outright** inside quick-add's `MiniNodeEditor`, so the mini-editor **drops** the two Mod+Enter behaviors the title path carries — the inline-link-open special case AND todos' `Mod+Enter` toggle-task keymap contribution. Todo toggle stays reachable via `/todo` and `Mod+D`, so losing `Mod+Enter`→toggle **in the capture surface only** is acceptable. The suppression is scoped to `MiniNodeEditor` (a `keymapSpecs.filter(k => k.hotkey !== "Mod+Enter")`); OutlineRow/ZoomedTitle keep their bindings untouched.

3. **Off-page toast (augments decision 7).** When Enter files a capture and you are **not currently viewing its destination** — the destination's parent node id (read back off the born node, so a mid-flight retarget is reflected) differs from the current zoom root (`getViewRootId()`) — a sonner `toast.success("Added to {label}")` fires with a **"Go there"** action that zooms/navigates to the destination (`navigate({ to: "/$nodeId" })`, or `"/"` for top level). Copies the daily "Send to Today" / move-dialog "Go" pattern. When you **are** on the destination view, the capture is already on screen, so no toast. The label is snapshotted at Enter time so a resolve that settles mid-flight can't rewrite the copy. The `.then(notify)` off the born is a NEW async path. Deferred-resolve tests hold the real Daily claim request in `e2e/fixtures.ts`, without an app-installed test seam. The session list (decision 7) survives but is now only meaningful in the Cmd+Enter multi-capture flow — Enter closes before it's useful.

4. **Inline before-text slots once born (satisfies flow 3, "turn the capture into a todo → see the checkbox inline").** `MiniNodeEditor` now renders `slotsAt("title:before-text")` ahead of the text, mirroring how `ZoomedTitle` wires the Seam-F node slots (the AGENTS.md "a node renders in TWO paths" duality — the mini-editor is the **third** path). Two deliberate divergences from the title: (a) slots render **only once the draft is BORN** (a real node id + `getCtx`); while the draft is the `PLACEHOLDER_NODE`, no slots render (todo-ness is queued as an intent via `runNodeIntent` until born, so `/todo` on an unborn draft shows the checkbox the instant the node is real); (b) only the **plugin** slots render — the core paragraph-mark/protection-indicator/mirror-badge decorations `ZoomedTitle` adds are omitted, since a fresh capture is never a paragraph title, protected, or a mirror source. The checkbox stays a **decoration** — no structural nav capability leaks into the capture surface (decision 4's text-authoring-only rule holds).

## Amendment (2026-07): `q` opens it, the destination picker is an anchored popover, the shortcut legend is fine-pointer only

Three UI refinements after dogfooding the restyle. None touches the capture engine (born/discard/session-list/atomic batch semantics are unchanged).

1. **The desktop hotkey is bare `q` (Todoist parity), replacing `Opt+Cmd+N`.** The old chord is swallowed by browsers and macOS — including the in-app browser, where it never fired at all — so it was dead weight. Single-key capture is the established web-app idiom (Todoist/Linear/Gmail) and, crucially, is a key the browser can't claim. It's the same global capture-phase `keydown` registered like Cmd+K, gated so it fires **only when you're not typing**: no modifier held, `document.activeElement` is not a contentEditable/input/textarea/select, and no `[role="dialog"]` is open. So typing "q" in a bullet, a filter, or another dialog is untouched. (True OS-global capture — firing while the app is unfocused, as Workflowy's Electron `Opt+Cmd+N` does — remains the deferred non-goal; this is in-app only.)

2. **The destination picker moved from an in-place swap to an anchored popover.** Decision 6's "inline `Today ▾` chip" opened the `CaptureTargetPicker` by swapping the chip / pushing a row into the overlay, which shoved the capture text around (destination labels are node titles and grow long). It's now a Base UI `Popover` (`src/components/ui/popover.tsx`) anchored to the trigger and origin-aware (`--transform-origin`), so picking floats **over** the overlay and never reflows the text. Still "no modal-over-modal" (a popover isn't a modal) and still reuses `MoveDialogInner`'s target search — the decision-6 constraint holds; only the presentation changed. Both the current-draft chip and each session-row destination button share the one `DestinationButton` (trigger + popover). Base UI tracks the popover as a child popup of the Quick-add Dialog, so the dialog's focus trap lets the picker input take focus.

3. **The keyboard-shortcut legend is fine-pointer only** (`!useCoarsePointer()`). The Enter / Cmd+Enter / Esc hints are meaningless on a software keyboard, so they're dropped on a coarse pointer — the ADR 0030 presence discipline applied to inert chrome.
