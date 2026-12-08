import { useSelector } from "@xstate/react";
import { Schema } from "effect";
import { createActor, setup } from "xstate";

import { walkQueryNodes } from "./filter-query";
import { isMirrorsEnabled } from "./flags";
import { getLiveNodes } from "./live-nodes";
import { buildTreeIndex, childrenOf, type Node, type TreeIndex } from "./tree";
import { getTreeIndex } from "./tree-store";
import { getViewFilter, getViewIsHidden, getViewRootId } from "./view-state";
import {
  buildVisibleRows,
  focusKeyAfterEdit,
  instanceIdForKey,
  parentKeyOf,
  rowKeyFor,
} from "./visible-order";

/**
 * Node multi-selection state (ADR 0018), modelled as an XState v6 machine whose
 * context + events are typed by Effect Schema (ADR 0020). A second editing mode
 * where whole *nodes* are selected (distinct from selecting text inside one
 * bullet), so an action can act on several subtrees at once.
 *
 * Why a state machine: the mode is genuinely two-state -- `idle` (a text caret,
 * no selection) and `selecting` (a run of nodes, no caret) -- and the
 * while-selected keys are pure event-routing-by-state. Making that explicit is
 * the legibility win; the gnarly tree derivation (mirroring the render's visible
 * prune, walking by depth at a sibling boundary) stays in the pure helpers
 * below, which the transitions call at EVENT time via the live getters
 * (`getTreeIndex`/`getViewRootId`/...), exactly the ADR 0004 idiom.
 *
 * Shape: the actor is a MODULE SINGLETON (`createActor(...).start()`), NOT a
 * `useMachine` -- it's mirrored like {@link view-state} and the tree store. The
 * stable command/keyboard closures read it live at event time (`getSnapshot`),
 * and each row subscribes to its OWN slice via {@link "./selection-fill"}'s
 * `useSelectionFill` (a `useSyncExternalStore` keyed by row, fed by
 * {@link subscribeSelection}), so a selection change re-renders only the rows
 * entering or leaving it -- preserving ADR 0014's per-node-render budget.
 * Selection is NEVER threaded as a prop.
 *
 * Model: a selection is a **contiguous run of visible siblings under one parent**
 * (`rootIds`), and selecting a node implies its whole subtree (you select roots;
 * descendants come along). The fixed end is the `anchorId`; Shift+arrow moves the
 * `focusId` end. Because the run is always sibling-scoped, every operation on it
 * (copy, delete, move) has an unambiguous meaning. See ADR 0018.
 *
 * Caret and selection are mutually exclusive: while nodes are selected there is
 * no text caret. The editor enforces that (focusing any bullet clears the
 * selection); this module just holds the data.
 */

/** Where a selected ROOT sits in the slab: the first/last get rounded outer
 *  corners, the lone root rounds all four, middles round nothing. Only roots
 *  carry an edge -- a root's `<li>` background tints its whole subtree, so
 *  descendants need no per-row marker. Null means "not a selected root". */
export type SelectionEdge = "top" | "bottom" | "middle" | "single";

/**
 * Effect Schema for one live selection. It TYPES the machine context (via
 * `toStandardSchemaV1` -> XState's Standard Schema slot); there is no untrusted
 * input here, so it's a type source, not a runtime guard. `rootIds` is anchor..
 * focus inclusive, in visible display order; subtrees are implied, not listed.
 */
const SelectionDataSchema = Schema.Struct({
  /** The shared parent of every selected root (the run is sibling-scoped). */
  parentId: Schema.NullOr(Schema.String),
  /** Render key of the fixed end (where the selection started). */
  anchorId: Schema.String,
  /** Render key of the moving end (Shift+arrow walks this). */
  focusId: Schema.String,
  /** The selected sibling roots, in visible display order. */
  rootIds: Schema.Array(Schema.String),
});
/** Exported for {@link "./selection-fill"}'s coverage walk -- a type-only need,
 *  not a widening of the frozen function API (ADR 0020). */
export type SelectionData = Schema.Schema.Type<typeof SelectionDataSchema>;

/** Machine context: the current selection, or null while idle. One field, so a
 *  transition just replaces it; a no-op transition returns nothing and the
 *  reference is preserved (which is what keeps the store snapshots stable). */
const ContextSchema = Schema.Struct({
  data: Schema.NullOr(SelectionDataSchema),
});

// --- pure derivation (reads the live tree at event time) --------------------

/** The sibling run is contiguous in the filtered view, not storage order.
 * Query membership uses render keys, so another mirror's revealed children
 * cannot leak into this instance's selection. Roots still imply whole subtrees. */
function visibleSiblings(
  index: TreeIndex,
  parentId: string | null,
  prefix: string | null = null,
): Node[] {
  const isHidden = getViewIsHidden();
  const filter = getViewFilter();
  const mirrorsEnabled = isMirrorsEnabled();
  return childrenOf(index, parentId).filter((n) => {
    const content =
      mirrorsEnabled && n.mirrorOf ? index.byId.get(n.mirrorOf) : n;
    // The renderer keeps a broken mirror as a visible, non-expandable leaf.
    if (!content) return true;
    return (
      !isHidden(content) &&
      (!filter || filter.visibleIds.has(rowKeyFor(prefix, n.id)))
    );
  });
}

/**
 * The visible sibling run between `anchorId` and `focusId` (inclusive), under
 * the anchor's parent. If the two aren't siblings (or the focus has scrolled out
 * of the visible set) the run collapses to the anchor. Returns null (-> clear)
 * if the anchor is gone. Pure: no mutation, no notify -- the machine owns those.
 */
function computeRange(
  anchorId: string,
  focusId: string,
  index: TreeIndex = getTreeIndex(),
): SelectionData | null {
  const anchor = index.byId.get(instanceIdForKey(anchorId));
  if (!anchor) return null;
  const parentId = anchor.parentId;
  const prefix = parentKeyOf(anchorId);
  const sibs = visibleSiblings(index, parentId, prefix);
  const ai = sibs.findIndex((n) => n.id === anchor.id);
  if (ai === -1) return null;
  let fi = sibs.findIndex((n) => rowKeyFor(prefix, n.id) === focusId);
  if (fi === -1) fi = ai; // focus not a visible sibling -> collapse to anchor
  const lo = Math.min(ai, fi);
  const hi = Math.max(ai, fi);
  const rootIds = sibs.slice(lo, hi + 1).map((n) => n.id);
  return {
    parentId,
    anchorId,
    focusId: rowKeyFor(prefix, sibs[fi]!.id),
    rootIds,
  };
}

/**
 * Move the focus end one visible sibling in `direction` (Shift+arrow). Reversing
 * direction shrinks back toward the anchor before extending the other way -- a
 * property of the anchor/focus model, not special-cased.
 *
 * At the first/last visible sibling the run can't extend further among siblings.
 * For a MULTI-root run that edge is a no-op (returns the same data) -- the run
 * never spans parents (ADR 0018). For a SINGLE-root selection it instead MOVES by
 * depth: Up selects the parent, Down dives into the first visible child. Climbing
 * stops at the zoom root; diving needs an expanded node with a visible child.
 * Never returns null -- extension never clears.
 */
function computeExtend(
  data: SelectionData,
  direction: "up" | "down",
): SelectionData {
  const index = getTreeIndex();
  const prefix = parentKeyOf(data.anchorId);
  const sibs = visibleSiblings(index, data.parentId, prefix);
  const fi = sibs.findIndex((n) => rowKeyFor(prefix, n.id) === data.focusId);
  if (fi === -1) return data;
  const ni = direction === "down" ? fi + 1 : fi - 1;
  if (ni >= 0 && ni < sibs.length) {
    return (
      computeRange(data.anchorId, rowKeyFor(prefix, sibs[ni]!.id), index) ??
      data
    );
  }
  // Sibling boundary. Single-root selections walk by depth; multi-root no-ops.
  if (data.rootIds.length !== 1) return data;
  if (direction === "up") {
    // Climb to the parent. Stop at the zoom root (parentId === the view root, or
    // null at the top level) -- the view root isn't a selectable node.
    const parentKey = prefix ?? data.parentId;
    if (parentKey === null || parentKey === getViewRootId()) return data;
    return computeRange(parentKey, parentKey, index) ?? data;
  }
  // The rendered walk owns collapsed context, mirror children, and cycle caps.
  const rows = buildVisibleRows(
    index,
    getViewRootId(),
    getViewIsHidden(),
    getViewFilter(),
    isMirrorsEnabled(),
  );
  const rowIndex = rows.findIndex((row) => row.key === data.focusId);
  const row = rows[rowIndex];
  const child = rows[rowIndex + 1];
  if (!row || !child || child.depth <= row.depth) return data;
  return computeRange(child.key, child.key, index) ?? data;
}

/** A row key's render ancestors, nearest first, stopping below the zoom root
 *  (the view root isn't a selectable node). Inside a mirror the render parent is
 *  the key's path prefix; elsewhere it is the tree parent, whose key is its id. */
function renderAncestors(index: TreeIndex, key: string): string[] {
  const viewRoot = getViewRootId();
  const chain: string[] = [];
  let parent =
    parentKeyOf(key) ?? index.byId.get(instanceIdForKey(key))?.parentId ?? null;
  while (parent !== null && parent !== viewRoot && chain.length < 512) {
    chain.push(parent);
    parent =
      parentKeyOf(parent) ??
      index.byId.get(instanceIdForKey(parent))?.parentId ??
      null;
  }
  return chain;
}

/**
 * The sibling run a pointer range from `anchorId` to `focusId` covers (drag-
 * select and Shift-click). Ends under different parents SNAP: each end lifts to
 * its ancestor among the children of the two rows' lowest common render parent,
 * so the run stays one sibling run (ADR 0018). When one end contains the other,
 * the containing row alone is selected; its subtree already covers both.
 */
function computeSpan(anchorId: string, focusId: string): SelectionData | null {
  const index = getTreeIndex();
  const a = [anchorId, ...renderAncestors(index, anchorId)];
  const f = [focusId, ...renderAncestors(index, focusId)];
  const inF = new Map(f.map((key, i) => [key, i]));
  const ai = a.findIndex((key) => inF.has(key));
  if (ai === -1) return computeRange(a[a.length - 1]!, f[f.length - 1]!, index);
  const fi = inF.get(a[ai]!)!;
  if (ai === 0 || fi === 0) return computeRange(a[ai]!, a[ai]!, index);
  return computeRange(a[ai - 1]!, f[fi - 1]!, index);
}

/** Every visible top-level child of the current view (Cmd+A rung 3 -- the zoom
 *  root's subtree). Null when the view is empty. */
function computeAllInView(): SelectionData | null {
  const index = getTreeIndex();
  const sibs = visibleSiblings(index, getViewRootId());
  if (sibs.length === 0) return null;
  return computeRange(sibs[0]!.id, sibs[sibs.length - 1]!.id, index);
}

// --- the machine ------------------------------------------------------------

const selectionMachine = setup({
  schemas: {
    context: Schema.toStandardSchemaV1(ContextSchema),
    events: {
      "select.single": Schema.toStandardSchemaV1(
        Schema.Struct({
          nodeId: Schema.String,
          focusId: Schema.optional(Schema.String),
        }),
      ),
      "select.all": Schema.toStandardSchemaV1(Schema.Struct({})),
      "select.span": Schema.toStandardSchemaV1(
        Schema.Struct({ anchorId: Schema.String, focusId: Schema.String }),
      ),
      extend: Schema.toStandardSchemaV1(
        Schema.Struct({ direction: Schema.Literals(["up", "down"]) }),
      ),
      refresh: Schema.toStandardSchemaV1(Schema.Struct({})),
      clear: Schema.toStandardSchemaV1(Schema.Struct({})),
    },
  },
}).createMachine({
  context: { data: null },
  initial: "idle",
  states: {
    // No caret-bound selection. `extend`/`refresh` don't exist here -- you can't
    // extend what doesn't exist -- so a stray Shift+arrow can't no-op into a bug.
    idle: {
      on: {
        "select.single": ({ event }) => {
          const d = computeRange(event.nodeId, event.focusId ?? event.nodeId);
          return d ? { target: "selecting", context: { data: d } } : undefined;
        },
        "select.all": () => {
          const d = computeAllInView();
          return d ? { target: "selecting", context: { data: d } } : undefined;
        },
        "select.span": ({ event }) => {
          const d = computeSpan(event.anchorId, event.focusId);
          return d ? { target: "selecting", context: { data: d } } : undefined;
        },
      },
    },
    // A run of nodes is selected; no text caret is focused.
    selecting: {
      on: {
        "select.single": ({ event }) => {
          const d = computeRange(event.nodeId, event.focusId ?? event.nodeId);
          return d
            ? { context: { data: d } }
            : { target: "idle", context: { data: null } };
        },
        "select.all": () => {
          const d = computeAllInView();
          // Empty view: keep the current selection (matches the old no-op).
          return d ? { context: { data: d } } : undefined;
        },
        "select.span": ({ context, event }) => {
          const d = computeSpan(event.anchorId, event.focusId);
          if (!d) return { target: "idle", context: { data: null } };
          const old = context.data;
          // Keep the reference for an unchanged run so a pointer move within
          // the same rows notifies no subscriber.
          if (
            old &&
            old.anchorId === d.anchorId &&
            old.focusId === d.focusId &&
            old.rootIds.length === d.rootIds.length
          )
            return undefined;
          return { context: { data: d } };
        },
        extend: ({ context, event }) => {
          if (!context.data) return undefined;
          return {
            context: { data: computeExtend(context.data, event.direction) },
          };
        },
        // Structural writes preserve roots and direction. Only their parent
        // and render addresses change. The current filter still has PRE-edit
        // keys; the next committed row model reconciles visibility instead.
        refresh: ({ context }) => {
          if (!context.data) return undefined;
          const index = buildTreeIndex(getLiveNodes());
          const { anchorId, focusId } = context.data;
          const anchor = index.byId.get(instanceIdForKey(anchorId));
          if (!anchor) return { target: "idle", context: { data: null } };
          // Query traversal includes collapsed context and caps mirror cycles.
          // It derives candidate addresses only, never query membership.
          const candidates =
            isMirrorsEnabled() && index.mirrorsBySource.size > 0
              ? Array.from(
                  walkQueryNodes(index, getViewRootId()),
                  ({ node, key }) => ({ id: node.id, key }),
                )
              : [];
          return {
            context: {
              data: {
                ...context.data,
                // Root subscribers also re-anchor the menu to the new path.
                rootIds: [...context.data.rootIds],
                parentId: anchor.parentId,
                anchorId:
                  focusKeyAfterEdit(candidates, anchor.id, anchorId) ??
                  anchor.id,
                focusId:
                  focusKeyAfterEdit(
                    candidates,
                    instanceIdForKey(focusId),
                    focusId,
                  ) ?? instanceIdForKey(focusId),
              },
            },
          };
        },
        clear: () => ({ target: "idle", context: { data: null } }),
      },
    },
  },
});

/** The one long-lived actor for this tab's selection. Started in `idle`; no
 *  transition runs (and so nothing touches the collection) until an event is
 *  sent, keeping module load side-effect-free (SPA/no-SSR safe). */
const selectionActor = createActor(selectionMachine).start();

const snapshot = () => selectionActor.getSnapshot();

// Whether a row's text held the caret when the current selection began. On a
// phone that means the keyboard was open; a swipe or circle tap starts with
// none, and an action that ends the selection must not raise it (ADR 0099).
// Every keyboard entry (Shift+arrow, Cmd+A) starts from a caret. Read at the
// idle -> selecting flip, synchronously inside the entry's send.
let startedFromCaret = false;
let wasSelecting = false;
selectionActor.subscribe((snap) => {
  const selecting = snap.value === "selecting";
  if (selecting && !wasSelecting) {
    const el = document.activeElement;
    startedFromCaret = el instanceof HTMLElement && !!el.closest(".node-text");
  }
  wasSelecting = selecting;
});

/** Whether the current (or just-cleared) selection began with the caret in a
 *  row's text, so ending it may put a caret back. */
export function selectionStartedFromCaret(): boolean {
  return startedFromCaret;
}

// --- public API (now backed by the actor) -----------------------------------

/** The selected ROOT ids (subtrees implied), in visible order. Empty when no
 *  selection. Stable identity per selection -- safe as a store snapshot (the
 *  context array is only replaced when the selection actually changes). */
const EMPTY_ROOTS: string[] = [];
export function getSelectionRootIds(): string[] {
  const d = snapshot().context.data;
  // Variance-only cast: callers read but never mutate (the schema types it
  // readonly); preserving the `string[]` public signature avoids a ripple.
  // SAFETY: the schema stores rootIds as an array of strings; this is a readonly-to-mutable variance cast only.
  return d ? (d.rootIds as string[]) : EMPTY_ROOTS;
}

/** The full selection state, read live at event time. Null when inactive. */
export function getSelectionState(): SelectionData | null {
  return snapshot().context.data;
}

/** Select `nodeId` and its subtree for Cmd+A rung 2 and the first Shift+arrow.
 *  An optional focus end restores a previously selected range after undo.
 *  Interactive extension/depth-walk uses {@link extendSelection}. */
export function selectSingle(nodeId: string, focusId: string = nodeId) {
  selectionActor.send({ type: "select.single", nodeId, focusId });
}

/** Enter selection on the bullet that holds the caret, else on `fallbackKey`,
 *  and drop the caret (caret and selection are mutually exclusive). The touch
 *  entries use it: the mobile bar's Select button and the `/select` command. */
export function selectFromCaret(fallbackKey: string) {
  const el =
    document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>(".node-text")
      : null;
  selectSingle(el?.dataset.historyKey ?? fallbackKey);
  el?.blur();
  window.getSelection()?.removeAllRanges();
}

/** Select the sibling run a pointer range covers, from the row key where it
 *  started to the row key under the pointer (drag-select, Shift-click). Ends
 *  under different parents snap to their common parent's children. */
export function selectSpan(anchorId: string, focusId: string) {
  selectionActor.send({ type: "select.span", anchorId, focusId });
}

/** Move the focus end one visible sibling in `direction` (Shift+arrow), once a
 *  selection exists. A no-op while idle (the `idle` state has no `extend`). */
export function extendSelection(direction: "up" | "down") {
  selectionActor.send({ type: "extend", direction });
}

/** Select every visible top-level child of the current view (Cmd+A rung 3). */
export function selectAllInView() {
  selectionActor.send({ type: "select.all" });
}

/** Whether the current selection already covers the whole current view -- the
 *  top rung of the Cmd+A ladder, so a further Cmd+A is bounded (a no-op). */
export function isWholeViewSelected(): boolean {
  const s = snapshot().context.data;
  if (!s) return false;
  const rootId = getViewRootId();
  if (s.parentId !== rootId) return false;
  const sibs = visibleSiblings(getTreeIndex(), rootId);
  return (
    sibs.length > 0 &&
    s.rootIds.length === sibs.length &&
    s.rootIds[0] === sibs[0]!.id &&
    s.rootIds[s.rootIds.length - 1] === sibs[sibs.length - 1]!.id
  );
}

/** Re-derive the selection from the LIVE collection, keeping the same
 *  anchor/focus. Call after a structural mutation that relocates the selected run
 *  (indent/outdent) so the next Shift+arrow or indent reads the run's NEW
 *  parent. Correct synchronously inside the same `runStructural` batch. */
export function refreshSelection() {
  selectionActor.send({ type: "refresh" });
}

/** Clear the selection (Escape, a click, a focus, after an op). No-op while idle
 *  -- guarding here keeps the hot focus/mousedown path (which calls this on every
 *  click to enforce caret/selection exclusivity) from notifying every selection
 *  subscriber when there's nothing to clear (an unhandled `clear` in `idle` still
 *  emits a snapshot in xstate v6), matching the pre-XState `if (!state) return`. */
export function clearSelection() {
  if (snapshot().value !== "selecting") return;
  selectionActor.send({ type: "clear" });
}

/** Reactive `rootIds` for the actions menu. `useSelector` re-renders only when the
 *  array value changes (`Object.is`); the context `rootIds` reference is stable
 *  across no-op transitions, so this never churns on an unrelated event. */
export function useSelectionRootIds(): string[] {
  return useSelector(
    selectionActor,
    // SAFETY: the schema stores rootIds as an array of strings; this is a readonly-to-mutable variance cast only.
    (snap) =>
      (snap.context.data?.rootIds as string[] | undefined) ?? EMPTY_ROOTS,
    Object.is,
  );
}

/** Reactive "is a node selection active". Re-renders only on the idle<->selecting
 *  flip, not on every selection change within `selecting`. */
export function useIsSelectionActive(): boolean {
  return useSelector(selectionActor, (snap) => snap.value === "selecting");
}

/** Raw subscribe to any selection change, outside React. The one consumer is
 *  {@link "./selection-fill"}'s module-singleton mirror (ADR 0019's windowed
 *  list has no DOM nesting for a root's tint to paint behind its descendants,
 *  so the fill map needs its own walk -- this is how it learns a selection
 *  changed without itself being a React subscriber). Not part of the
 *  consumer-facing API (selectSingle/extendSelection/...) -- an internal seam
 *  for the one other module in this slice. */
export function subscribeSelection(cb: () => void): () => void {
  const sub = selectionActor.subscribe(cb);
  return () => sub.unsubscribe();
}
