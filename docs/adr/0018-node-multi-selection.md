---
status: accepted
---

# Node multi-selection

**What.** A second editing mode where whole **nodes** are selected (distinct from selecting _text_
inside one bullet), so an action can act on several subtrees at once — copy-as-markdown today,
delete today, and indent/move/cut/paste later. Designed in full here; build plan in
`.scratch/node-multi-selection/PRD.md`. The first consumer is selection-copy, which reuses the
[ADR 0017](./0017-markdown-export.md) serializer verbatim.

**Model — sibling-scoped, subtree-implied.** A selection is a **contiguous run of siblings under
one parent**, and selecting a node **implies its whole subtree** (you select roots; descendants come
along). _Why not a free visual range across levels/parents?_ Because every operation on the list —
delete, indent, move, copy — only has an unambiguous meaning on a single-parent run. A visual range
makes "indent these into what?" and "move this run where?" undefined, and creates the paradox of
selecting a node together with its own descendant. Sibling-scoping is the deliberate simplification
of Workflowy's "shift+down just keeps going down visually," traded for operations that are never
ambiguous. The one allowed cross-level move is a **single-root** selection walking by depth at a
sibling boundary (climb to parent / dive to first child) — it's still exactly one subtree, so no
operation is ever ambiguous; the rejection is specifically of **multi-root** ranges that span parents.

**Filtered selection (2026-10-26, issue #245).** Contiguity means visible sibling
order, not stored adjacency. Shift+arrow and Cmd+A skip roots excluded by the
active query or hide-completed setting. Matches, dimmed context, and revealed
descendants are selectable; a collapsed context node can lead to a revealed
child. Selecting a root still includes its whole subtree, including descendants
hidden by collapse or filtering. Filters never change stored collapse state.

Anchor and focus are render keys; mutation roots remain instance node IDs.
This keeps a mirror's visible sibling run separate from another instance's
revealed children. Selection fill, caret exits, and undo use the same path.
Reversing direction shrinks toward the anchor. If a view update prunes a selected
root, the selection clears; scrolling it out of the virtual window does not.
Batch operations receive only the selected roots. Indent still targets the first
root's actual previous sibling, and outdent still lands after the real parent.
Hidden siblings between selected roots remain in place.

**Caret and selection are mutually exclusive.** While nodes are selected there is no text caret;
while you have a caret you're editing one bullet. The transitions are the whole interaction:

- **Enter via `Shift+↑/↓`** from a focused bullet: anchor/focus model. The **first press selects
  ONLY the focused node** (it enters selection mode on that one node — direction-agnostic, the same
  as `Cmd+A` rung 2; it never extends to a sibling or jumps off the node). That node is the fixed
  **anchor**; **subsequent** Shift+arrow presses move the **focus** end, the selection being the
  inclusive sibling range between anchor and focus. Reversing direction **shrinks back toward the
  anchor** before extending the other way. At the first/last sibling a **multi-root** run can't
  extend further — that edge is a **no-op**, never jumping into another parent's run. A **single-root**
  selection instead **walks by depth** there: Shift+↑ selects the **parent**, Shift+↓ dives into the
  **first visible child** (climbing stops at the zoom root — the view root isn't a selectable node —
  and a collapsed/childless node can't dive). That keeps the selection one unambiguous subtree, so it
  is _not_ the rejected multi-parent visual range.
- **Enter via `Cmd+A` — a bounded 3-rung ladder:** (1) all text in the bullet (native), (2) this
  node + its subtree, (3) the whole current view (the zoom root's subtree). The rung is **derived
  from the current selection state, not a press counter** (counters desync the instant the user does
  anything between presses); an empty or already-fully-selected bullet skips rung 1. There is
  **deliberately no per-level climb** — `Cmd+A` is the big-jump scope tool, `Shift+arrow` is the
  surgical sibling tool, and overlapping them (both doing sibling-level work) was the rejected
  design.
- **Enter with the mouse (2026-12-04, issue #476).** Three mouse gestures send one
  `select.span(anchor, focus)` event (`use-drag-select.ts`): a **gutter drag** from a row's
  empty space (indent, padding, right of the text, or either outer margin); a **text drag** that stays native text
  selection inside its own row and switches to node selection once the pointer enters another
  row; and **Shift-click**, which extends from the selection's anchor, or from the row holding
  the caret. During a node drag, a faint rectangle in the theme's primary color shows
  pointer travel. The highlight shows the actual selection, and a count beside the
  pointer includes descendants, even when collapsed. On release, only the highlight
  remains and the actions menu appears. The virtualizer locates the row by y, so the
  edge auto-scroll reaches rows outside the window. Ends under different parents **snap**:
  each end lifts to its ancestor among the children of the lowest common render parent, so a
  drag from a child of one parent into a child of another selects both parents. If one end
  contains the other, only the containing row is selected. The result is always one sibling
  run. That is a deliberate choice: the alternative, stopping at the anchor's siblings, left
  the drag looking broken past a group's end. Dragging back shrinks the run again. A bullet
  press stays drag-to-reorder, and a plain click still clears. Touch gets none of this: a
  long press already belongs to reorder and native text selection.
- **Enter with touch (2026-12-04, issue #476).** Two visible entries, plus the swipe and
  selection circles of [ADR 0099](./0099-swipe-to-select.md): a
  **Select** button at the end of the mobile actions bar (ADR 0030), and a core `/select`
  command, the phone's per-bullet menu (ADR 0094). Both select the caret's row and drop the
  caret, so the keyboard closes. While selected on a coarse pointer, a **tap on a row
  extends the run** from the anchor to it through the same `select.span` (snapping
  included), instead of focusing it; the tap's `touchend` is cancelled so no caret, zoom,
  or click follows. Scrolls and multi-finger touches pass through. On a coarse pointer the floating actions menu splits in two: the **subheader band** shows
  the count (every selected bullet, descendants included, as the delete confirmation counts), a hint, and **Done**, and the actions render as the `/` menu's **docked list**
  at the bottom edge (no descriptions, three rows visible, scrolls). A menu over the rows
  would cover the rows a tap adds, and a custom bottom card read as a different control. Done clears
  without restoring the caret. Dismissing the Move or Mirror picker without a pick restores
  the same run, so another action or tap can follow; a pick still ends the selection. Long press stays with reorder and native text selection;
  drag handles on the slab are a possible later addition.
- **While selected:** the actions menu takes focus. Plain `↑/↓`, `Home`/`End`, and
  typeahead navigate its actions; `Enter`/`Space` activates one. These keys must
  not clear the selection or move the editor caret (issue #191). `Shift+↑/↓`
  still extends the selection. `Tab`/`Shift+Tab` **indent/outdent the whole run** (see
  Operations); the selection **persists** so you can keep nudging. A printable key
  only searches menu labels; it must **never** replace-on-type the way a text editor does,
  or a stray keypress would delete whole subtrees. `Escape` clears → caret returns; a click clears →
  normal edit. Tab remains an editor bulk shortcut rather than a menu exit;
  Escape restores the caret before normal tab navigation resumes. IME composition
  keys, including Safari's key-code 229, never run selection or menu commands.

**Operations (this ADR's v1):** **Copy as Markdown** (`Cmd+C`, reuses the ADR 0017 serializer over
the selected roots), **Delete** (`Backspace`/`Delete`, `removeManyNodes` over the selected roots
inside one `runStructural` batch), and **Indent / Outdent** (`Tab` / `Shift+Tab`, `indentManyNodes` /
`outdentManyNodes`). Indent moves the run under the first root's previous sibling; outdent lands it
immediately after its former parent (a no-op at the zoom-root boundary). Both are one `runStructural`
batch and **keep the selection** (`refreshSelection` re-derives the run's new parent so the next
nudge reads accurate state). **Deferred:** drag, cut, paste — paste needs a node-clipboard format and
insertion logic that doesn't exist, and drag is a single-node imperative system
(`use-drag-reorder.ts`) that needs real surgery to carry a selection.

_Amended by ADR 0054:_ the week calendar's external date target is the first
selection-aware drag path. Starting a drag anywhere inside the selected slab
carries the selected roots in order as one batch; an ordinary unselected drag
remains single-node. This deliberately reuses the selection actor's imperative
root-id API rather than moving pointer state into that actor. General
multi-selection drag among outline gaps remains outside this amendment.

**Keyboard movement (2026-11-09).** While nodes are selected,
`Cmd/Ctrl+Shift+↑/↓` moves the whole run one visible sibling position, preserving
its order, subtrees, and selection. The leading edge uses the single-node move's
boundary behavior: at the first or last sibling, move into the parent's previous
or next sibling, but never outside the zoom root. Filtered-out siblings are not
move targets or added to the selection. Each gesture is one atomic structural
write and one undo step; a boundary no-op creates no undo step. Bulk shortcuts
take precedence over actions-menu navigation. Selection still starts with
`Shift+↑/↓`; `Cmd/Ctrl+↑/↓` remains collapse/expand while editing text.

**The actions menu, and `runMany`.** When a selection exists, a menu **auto-appears anchored to the
active (focus) edge — the newest node a `Shift+arrow` just added — and re-anchors to it on every
extension**, so it tracks the node you're selecting instead of parking over the run's text.
**Positioning is delegated to Base UI's floating-ui-backed menu**:
its preferred side is the **outer edge** of the run (below the focus row when the run grows down,
above when it grows up; below for a lone single node) so it stays off the selected text, while
`flip()` + `shift()` keep it **fully on screen at any viewport edge** — flipping below the top node
rather than clipping off-screen — and `autoUpdate` re-solves on scroll/resize. The focus row itself
is kept on screen with a stock `el.scrollIntoView({ block: "nearest" })`, since selection extension
never focuses a row (caret and selection are mutually exclusive, so nothing else scrolls it). It
keeps the slash menu's appearance, but uses Base UI's `menu`/`menuitem` semantics,
focus, roving navigation, typeahead, and activation. Typing suggestions keep their
separate caret-preserving listbox. The selection listener handles only bulk
shortcuts from the selection menu or the unfocused body; other controls own their
keys. Handled bulk keys stop before menu navigation. Selection owns dismissal
and caret restoration, including the selected-dot drag exception; the menu's
automatic return focus is disabled so it cannot steal focus from a destination
dialog or the restored caret. `Escape` dismisses and clears. It lists core **Copy** +
**Move** + **Delete** plus every plugin command that opts in. A single-node
`CommandSpec.run(nodeId, ctx)` **cannot** simply be looped over a set — `Move` opens a destination
picker (looping fires N dialogs) and daily's "Send to Today" navigates (looping navigates N times).
So `CommandSpec` gains an **optional `runMany(rootIds, ctx)`**, mirroring how `available(node)`
already gates per-node fitness: the selection menu shows **only** commands that define it, and each
plugin **explicitly declares its command is set-aware and how** (`Move` → one dialog, N moves;
todos' To-do → batch `setIsTask`; daily's Send to Today → one batch + one nav). `runMany` receives
the **selected root ids only** (subtrees implied).

**Implementation invariants (don't regress these):**

- Selection state is a **module singleton mirrored like `view-state.ts`**; each row reads a per-node
  **`useIsSelected(id)`** (the shape `useIsProtected` already uses), so a selection change
  re-renders only the rows entering/leaving it — preserving the per-node-render guarantee of
  [ADR 0014](./0004-localized-rendering-via-the-tree-store.md). **Don't** thread selection as props.
- Every multi-node mutation (delete, future move/indent) goes through **one `runStructural` batch**
  ([ADR 0009](./0009-atomic-structural-writes.md)) — never a loop of independent writes.

**Visual.** The contiguous selected block (selected roots + every descendant row) gets a subtle,
theme-aware accent/selection tint at **full row width**, with the **outer corners rounded** (top of
the first row, bottom of the last) so it reads as one slab, not a stack of stripes. Text stays
normally rendered (it isn't natively selected) and must stay readable on the tint; no marker on the
moving (focus) edge; composes with the faded/completed and filter-dimmed states. The exact token
(`accent` vs a `primary` tint vs a dedicated `--selection`) is a polish call made by eye in both
themes at build time.

**Don't:** use a multi-root visual-flatten range that spans parents (a single-root depth walk at a
boundary is fine — it stays one subtree); loop `run(nodeId)` over a set; let typing replace a
selection; thread selection through props; or route the batch delete outside `runStructural`.
