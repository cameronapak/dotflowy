import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import { hasNativeHost, NativeView } from "@/host/native";
import {
  CopyIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CircleCheckIcon,
  CircleIcon,
  CopyPlusIcon,
  ForwardIcon,
  LinkIcon,
  TrashIcon,
} from "@/lib/icons";

import type { SelectionData } from "../data/selection-state";
import type { CommandSpec, PluginContext } from "../plugins/types";
import type { MenuListItem } from "./slash-menu-list";

import { copyAsMarkdown, copyNodeLinks } from "../data/command-center";
import {
  lockCommand,
  MOVE_TO_EDGE_COMMANDS,
  numberedCommand,
  paragraphCommand,
  unlockCommand,
} from "../data/core-commands";
import { isMirrorsEnabled } from "../data/flags";
import { capture } from "../data/history";
import {
  indentManyNodes,
  moveNodesToEdge,
  outdentManyNodes,
  removeManyNodes,
  reorderManyNodes,
} from "../data/mutations";
import {
  clearSelection,
  extendSelection,
  getSelectionRootIds,
  getSelectionState,
  isWholeViewSelected,
  refreshSelection,
  selectAllInView,
  selectionStartedFromCaret,
  selectSingle,
  selectSpan,
  useIsSelectionActive,
  useSelectionRootIds,
} from "../data/selection-state";
import { runStructural } from "../data/structural";
import {
  countSubtreeNodes,
  orphanedMirrorsBy,
  subtreeContainsLocked,
  trueSourceOf,
} from "../data/tree";
import { getTreeIndex, useTreeIndex } from "../data/tree-store";
import {
  getViewFilter,
  getViewIsHidden,
  getViewRootId,
} from "../data/view-state";
import { scrollRowIntoView } from "../data/virtual-nav";
import {
  buildVisibleRows,
  findVisibleNeighbor,
  instanceIdForKey,
  lastVisibleDescendant,
  parentKeyOf,
  rowKeyFor,
} from "../data/visible-order";
import { useCoarsePointer } from "../hooks/use-coarse-pointer";
import { useKeyboardViewport } from "../hooks/use-keyboard-viewport";
import { isProtected, usePluginChrome } from "../plugins/registry";
import { placeCaretAtEnd } from "./caret-place";
import {
  DELETE_CONFIRM_THRESHOLD,
  openDeleteConfirm,
} from "./delete-confirm-opener";
import { rejectRow } from "./flash-node";
import { openMoveDialog } from "./move-dialog-opener";
import { SlashMenuList } from "./slash-menu-list";
import { typingSuggestionsHeight } from "./typing-suggestions";
import { Menu } from "./ui/menu";

/**
 * Node multi-selection's runtime half: the while-selected keyboard
 * (no caret is focused, so it's a window-level handler) and the actions menu.
 * The selection MODEL lives in `data/selection-state.ts`; this is the editor
 * side that needs DOM access -- the refs registry to land the caret on exit, and
 * the pending-focus ref to focus a neighbor after a delete.
 *
 * Caret and selection are mutually exclusive: entering selection blurs the
 * bullet (use-bullet-keymap), then the actions menu takes focus. A capture-phase
 * window listener owns bulk shortcuts; the menu owns its navigation. Leaving
 * selection (Escape, a click, a menu action) returns to a real bullet,
 * whose `onFocus` clears the selection.
 */

interface SelectionModeArgs {
  refs: Map<string, HTMLSpanElement | null>;
  /** The editor's post-render focus target (FocusPass consumes it). A delete
   *  sets it to the surviving neighbor. */
  pendingFocus: RefObject<string | null>;
}

export interface SelectionOps {
  copy: () => void;
  remove: () => void;
  move: () => void;
  mirror: () => void;
  indent: () => void;
  outdent: () => void;
  reorder: (direction: "up" | "down") => void;
  moveToEdge: (edge: "top" | "bottom") => void;
  caretAbove: () => void;
  caretBelow: () => void;
  exitToCaret: () => void;
}

function makeSelectionOps({
  refs,
  pendingFocus,
}: SelectionModeArgs): SelectionOps {
  const rowOf = (id: string) => refs.get(id)?.closest(".outline-row") ?? null;

  const focusNode = (id: string) => {
    const el = refs.get(id);
    if (el) {
      el.focus();
      placeCaretAtEnd(el);
    } else {
      // Selection survives window eviction. Let the row claim focus after its
      // text is seeded on remount, using the same address as the refs registry.
      pendingFocus.current = id;
      if (!scrollRowIntoView(id)) pendingFocus.current = null;
    }
  };

  // Copy the selected roots' subtrees as a markdown bullet list (reuses the
  // serializer verbatim). Read-only, so the selection persists.
  const copy = () => void copyAsMarkdown(getTreeIndex(), getSelectionRootIds());

  // Delete every selected root (and its subtree) in ONE atomic batch
  // (removeManyNodes inside runStructural), then focus the surviving
  // row above the block (else the row below, else the view root). Protected
  // nodes (the daily container) are skipped + shaken, mirroring the single-node
  // delete guard; if every selected node is protected, nothing is removed and
  // the selection stays.
  const remove = () => {
    const ids = getSelectionRootIds();
    if (ids.length === 0) return;
    const index = getTreeIndex();
    if (subtreeContainsLocked(index, ids)) {
      for (const id of ids) rejectRow(rowOf(id));
      toast.error("Unlock the protected subtree before deleting it.", {
        id: "node-locked-delete",
      });
      return;
    }
    const protectedIds = ids.filter((id) => isProtected(id));
    const deletable = ids.filter((id) => !isProtected(id));
    if (protectedIds.length > 0) {
      for (const id of protectedIds) rejectRow(rowOf(id));
      toast.error(
        protectedIds.length === ids.length
          ? "These nodes are protected and can’t be deleted."
          : "Some selected nodes are protected and were kept.",
      );
    }
    if (deletable.length === 0) return; // nothing removed; keep the selection
    // Deleting a SOURCE orphans its live mirrors (Stage 3 promotes; v1 blocks).
    // Check the whole deletable set at once, so selecting a source AND its
    // mirror together still deletes cleanly (both leave, nothing is orphaned). If
    // anything would be stranded, keep the selection and explain. Flag-gated:
    // off-flag a mirrorOf node is just a normal node, so this never fires.
    if (isMirrorsEnabled() && orphanedMirrorsBy(index, deletable).length > 0) {
      for (const id of deletable) rejectRow(rowOf(id));
      toast.error(
        "A selected node is mirrored elsewhere — delete its mirrors first.",
        { id: "mirror-source-delete" },
      );
      return;
    }
    // Big-subtree gate: a threshold-plus selection asks first, then runs as
    // the dialog's sliced progress flow (capture + plan + one sliced batch
    // happen there). The dialog owns the ids now, so leave selection mode —
    // the Move/Mirror precedent.
    const count = countSubtreeNodes(index, deletable);
    if (count >= DELETE_CONFIRM_THRESHOLD) {
      openDeleteConfirm({
        rootIds: [...deletable],
        count,
        captureKey: deletable[0]!,
      });
      clearSelection();
      return;
    }
    const isHidden = getViewIsHidden();
    const rootId = getViewRootId();
    const filter = getViewFilter();
    // Focus relative to the rows actually being DELETED, not the full selection:
    // a surviving protected node at the top/bottom edge must not be jumped over.
    // `above` = the row above the first deleted node (often that surviving
    // protected one); `below` = the row after the last deleted node's subtree.
    const prefix = parentKeyOf(getSelectionState()!.anchorId);
    const firstDel = rowKeyFor(prefix, deletable[0]!);
    const lastDel = rowKeyFor(prefix, deletable[deletable.length - 1]!);
    const mirrorsOn = isMirrorsEnabled();
    const above = findVisibleNeighbor(
      index,
      rootId,
      firstDel,
      "up",
      isHidden,
      filter,
      mirrorsOn,
    );
    const rows = buildVisibleRows(index, rootId, isHidden, filter, mirrorsOn);
    const bottom = lastVisibleDescendant(rows, lastDel);
    const bottomIndex = rows.findIndex((row) => row.key === bottom);
    const below = bottomIndex === -1 ? null : rows[bottomIndex + 1]?.key;
    runStructural(() => {
      capture(getTreeIndex(), deletable[0]!, null, { label: "delete" });
      removeManyNodes(deletable);
    });
    // A selection begun without a caret (a swipe) keeps the keyboard closed.
    if (selectionStartedFromCaret())
      pendingFocus.current = above ?? below ?? rootId;
    clearSelection();
  };

  // Open the destination picker for the whole run (the dialog moves them as one
  // atomic batch). The dialog now owns the ids, so leave selection mode.
  // Dismissing the picker (tap outside, Escape) brings the same run back, so
  // you can pick another action or keep adding rows. A pick ends selection.
  const restoreOnDismiss = () => {
    const s = getSelectionState();
    return (picked: boolean) => {
      if (!picked && s) selectSingle(s.anchorId, s.focusId);
    };
  };

  const move = () => {
    const ids = getSelectionRootIds();
    if (ids.length === 0) return;
    openMoveDialog(
      [...ids],
      "move",
      restoreOnDismiss(),
      selectionStartedFromCaret(),
    );
    clearSelection();
  };

  // Mirror the whole run: the same picker in mirror mode creates a live mirror
  // of each selected root under the destination, as one batch. The
  // dialog owns the ids now, so leave selection mode (mirrors the Move action).
  const mirror = () => {
    const ids = getSelectionRootIds();
    if (ids.length === 0) return;
    openMoveDialog(
      [...ids],
      "mirror",
      restoreOnDismiss(),
      selectionStartedFromCaret(),
    );
    clearSelection();
  };

  // Tab: indent the whole run under the first root's previous sibling, as ONE
  // atomic batch. The selection PERSISTS (the moved run stays
  // selected) -- refreshSelection re-derives its new parent so the next Tab /
  // Shift+arrow reads accurate state. A no-op (run is already a first child)
  // discards the redundant undo point.
  const indent = () => {
    const ids = getSelectionRootIds();
    if (ids.length === 0) return;
    runStructural(() => {
      const drop = capture(getTreeIndex(), ids[0]!, null, { label: "indent" });
      if (indentManyNodes(ids, isMirrorsEnabled())) refreshSelection();
      else drop();
    });
  };

  // Shift+Tab: outdent the whole run one level (mirror of indent). A run sitting
  // directly under the zoom root must not escape it (would look like it vanished),
  // mirroring single-node onOutdent's guard; that's a no-op.
  const outdent = () => {
    const ids = getSelectionRootIds();
    if (ids.length === 0) return;
    const state = getSelectionState();
    if (!state || state.parentId === null || state.parentId === getViewRootId())
      return;
    runStructural(() => {
      const drop = capture(getTreeIndex(), ids[0]!, null, { label: "outdent" });
      if (outdentManyNodes(ids)) refreshSelection();
      else drop();
    });
  };

  const reorder = (direction: "up" | "down") => {
    const state = getSelectionState();
    if (!state) return;
    const index = getTreeIndex();
    const visible = new Set(
      buildVisibleRows(
        index,
        getViewRootId(),
        getViewIsHidden(),
        getViewFilter(),
        isMirrorsEnabled(),
      ).map((row) => row.key),
    );
    const prefix = parentKeyOf(state.anchorId);
    runStructural(() => {
      const drop = capture(index, state.anchorId, null, { label: "move" });
      if (
        reorderManyNodes(state.rootIds, direction, {
          isVisible: (node) => visible.has(rowKeyFor(prefix, node.id)),
          rootId: getViewRootId(),
          resolveMirror: isMirrorsEnabled(),
        })
      )
        refreshSelection();
      else drop();
    });
  };

  const moveToEdge = (edge: "top" | "bottom") => {
    const state = getSelectionState();
    if (!state) return;
    runStructural(() => {
      const drop = capture(getTreeIndex(), state.anchorId, null, {
        label: "move",
      });
      if (moveNodesToEdge(state.rootIds, edge)) refreshSelection();
      else drop();
    });
  };

  // Plain Up: drop the caret onto the visible row just ABOVE the top of the
  // selection (visual motion, even though selection is sibling-scoped).
  const caretAbove = () => {
    const state = getSelectionState();
    if (!state) return;
    const index = getTreeIndex();
    const top = rowKeyFor(parentKeyOf(state.anchorId), state.rootIds[0]!);
    const target =
      findVisibleNeighbor(
        index,
        getViewRootId(),
        top,
        "up",
        getViewIsHidden(),
        getViewFilter(),
        isMirrorsEnabled(),
      ) ?? top;
    clearSelection();
    focusNode(target);
  };

  // Plain Down: drop the caret onto the visible row just BELOW the bottom of the
  // selection -- the row after the last root's deepest-last visible descendant.
  const caretBelow = () => {
    const state = getSelectionState();
    if (!state) return;
    const index = getTreeIndex();
    const isHidden = getViewIsHidden();
    const filter = getViewFilter();
    const lastRoot = rowKeyFor(
      parentKeyOf(state.anchorId),
      state.rootIds[state.rootIds.length - 1]!,
    );
    const rows = buildVisibleRows(
      index,
      getViewRootId(),
      isHidden,
      filter,
      isMirrorsEnabled(),
    );
    const bottom = lastVisibleDescendant(rows, lastRoot);
    const bottomIndex = rows.findIndex((row) => row.key === bottom);
    const target =
      (bottomIndex === -1 ? null : rows[bottomIndex + 1]?.key) ?? bottom;
    clearSelection();
    focusNode(target);
  };

  // Escape: clear the selection and return the caret to the moving (focus) end.
  const exitToCaret = () => {
    const state = getSelectionState();
    if (!state) return;
    const id = state.focusId;
    clearSelection();
    focusNode(id);
  };

  return {
    copy,
    remove,
    move,
    mirror,
    indent,
    outdent,
    reorder,
    moveToEdge,
    caretAbove,
    caretBelow,
    exitToCaret,
  };
}

/**
 * Install the while-selected keyboard (only while a selection is active) and
 * expose the ops + the active flag. The window listeners read live selection
 * state. Only `active` changes the listeners; ops and consumeClick are stable.
 */
export function useSelectionMode(
  { refs, pendingFocus }: SelectionModeArgs,
  consumeClick: () => boolean,
) {
  // refs is a stable useState Map and pendingFocus a stable ref -- so ops keeps
  // its identity and the listener effect below only re-subscribes when `active`
  // flips, never per render. (getCtx is only for the menu's plugin commands.)
  const ops = useMemo(
    () => makeSelectionOps({ refs, pendingFocus }),
    [refs, pendingFocus],
  );
  const active = useIsSelectionActive();

  // Clear any stale selection carried across an editor (re)mount -- the
  // singleton outlives the per-zoom remount, but a new view starts caret-first.
  useEffect(() => {
    clearSelection();
  }, []);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      const inMenu = !!target?.closest("[data-selection-menu]");
      // IME navigation/confirmation must not run either a bulk command or a
      // menu action. keyCode 229 covers Safari's composition-end keydown.
      if (e.isComposing || e.keyCode === 229) {
        if (inMenu) e.stopPropagation();
        return;
      }
      // Another control owns its keys, even while the selected slab remains.
      if (!inMenu && target !== document.body) return;
      const mod = e.metaKey || e.ctrlKey;
      const selectionKey =
        e.key === "Escape" ||
        (mod && ["a", "c"].includes(e.key.toLowerCase())) ||
        (mod && e.shiftKey && ["ArrowDown", "ArrowUp"].includes(e.key)) ||
        (!mod &&
          (e.key === "Backspace" ||
            e.key === "Delete" ||
            e.key === "Tab" ||
            (e.shiftKey && ["ArrowDown", "ArrowUp"].includes(e.key))));
      if (inMenu && !selectionKey) return;
      // These keys belong to selection, not the menu's roving focus/typeahead.
      if (selectionKey) e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        ops.exitToCaret();
        return;
      }
      if (mod && e.key.toLowerCase() === "a") {
        // Cmd+A rung 3: escalate to the whole view. Bounded -- once it already
        // covers the view, a further press does nothing.
        e.preventDefault();
        if (!isWholeViewSelected()) selectAllInView();
        return;
      }
      if (mod && e.key.toLowerCase() === "c") {
        e.preventDefault();
        ops.copy();
        return;
      }
      if (mod && e.shiftKey && ["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        ops.reorder(e.key === "ArrowUp" ? "up" : "down");
        return;
      }
      // Let other Cmd/Ctrl chords (undo, reload, ...) through untouched.
      if (mod) return;
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        ops.remove();
        return;
      }
      if (e.shiftKey && e.key === "ArrowDown") {
        e.preventDefault();
        extendSelection("down");
        return;
      }
      if (e.shiftKey && e.key === "ArrowUp") {
        e.preventDefault();
        extendSelection("up");
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        ops.caretBelow();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        ops.caretAbove();
        return;
      }
      // Tab indents the whole run, Shift+Tab outdents it -- one atomic
      // batch each; the selection persists so you can keep nudging. preventDefault
      // either way so focus can't tab out of the selection.
      if (e.key === "Tab") {
        e.preventDefault();
        if (e.shiftKey) ops.outdent();
        else ops.indent();
        return;
      }
      // A printable key is a NO-OP; the selection persists. Never replace-on-type
      // the way a text editor does, or a stray keypress would delete subtrees.
      if (e.key.length === 1 && !e.altKey) {
        e.preventDefault();
      }
    };
    // A mousedown anywhere leaves selection mode -- EXCEPT on the actions menu
    // (whose buttons run a command). A bullet click also focuses it, which
    // clears via onFocus; this covers clicks on empty space too.
    const onDown = (e: MouseEvent) => {
      // SAFETY: a window mousedown target is a DOM element
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-selection-menu]")) return;
      // Keep the selected slab alive while its bullet arms pointer drag. A
      // successful external drop clears it; pointer cancel and failed drops do
      // not. A plain dot click zooms and the new editor mount clears it.
      if (
        target?.closest<HTMLElement>(".bullet")?.closest("li[data-selected]")
      ) {
        // Pointerdown already armed the drag. Keep menu focus so a cancelled
        // gesture cannot strand selection shortcuts on the bullet button.
        e.preventDefault();
        return;
      }
      clearSelection();
    };
    // Touch tap-to-add: a tap on a row extends the run from the anchor to it,
    // as Shift-click does, instead of focusing it. Cancelling touchend stops
    // the compatibility mousedown, focus, and click (no zoom, no caret). A
    // scroll or a multi-finger touch is left alone. The selection bar exits.
    let tap: { x: number; y: number } | null = null;
    // A slide can change the selection itself. Only keep ownership while the
    // live selection matches the last one this touch observed or produced.
    let touchSelection: SelectionData | null = null;
    // Selection circles: a touch that starts on a row's circle owns the
    // gesture. A tap toggles that row. A slide from an empty circle selects the
    // run from it to the row under the finger. A slide from a filled circle
    // takes its mode from the first row it reaches: an unselected row grows
    // the selection that way, a selected one unselects the stretch the finger
    // covers. The outline doesn't scroll.
    let circle: {
      key: string;
      over: string;
      y: number;
      /** The selection at press time, when the press was on a filled circle. */
      start: SelectionData | null;
      mode: "select" | "unselect" | null;
      emptied: boolean;
    } | null = null;
    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      tap = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
      const key = tap && t ? circleKeyAt(e.target, t.clientX) : null;
      const state = getSelectionState();
      touchSelection = state;
      const filled =
        !!state && e.target instanceof Element
          ? !!e.target.closest("li[data-selected]")
          : false;
      circle =
        key && t
          ? {
              key,
              over: key,
              y: t.clientY,
              start: filled ? state : null,
              mode: filled ? null : "select",
              emptied: false,
            }
          : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (circle && t) {
        if (e.cancelable) e.preventDefault();
        tap = null;
        if (touchSelection !== getSelectionState()) return;
        const key = rowKeyAt(document.elementFromPoint(t.clientX, t.clientY));
        if (key && key !== circle.over) {
          circle.over = key;
          const { start } = circle;
          const upward = t.clientY < circle.y;
          circle.mode ??=
            start && rootIndexOf(start.rootIds, key) !== -1
              ? "unselect"
              : "select";
          if (start && circle.mode === "unselect")
            circle.emptied = !unselectStretch(start, circle.key, key, upward);
          else {
            circle.emptied = false;
            // Growing from a filled circle keeps the run's far end.
            const base = start
              ? rowKeyFor(
                  parentKeyOf(start.anchorId),
                  upward ? start.rootIds.at(-1)! : start.rootIds[0]!,
                )
              : circle.key;
            selectSpan(base, key);
          }
          touchSelection = getSelectionState();
        }
        return;
      }
      if (tap && t && Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > 10)
        tap = null;
    };
    const onTouchEnd = (e: TouchEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const selection = getSelectionState();
      if (circle) {
        const { key, emptied } = circle;
        circle = null;
        if (e.cancelable) e.preventDefault();
        const tapped = tap;
        tap = null;
        if (touchSelection !== selection) return;
        // A slide that unselected every row ends selection on release, so the
        // listeners outlive the gesture.
        if (emptied) clearSelection();
        if (!tapped) return;
        if (target?.closest("li[data-selected]")) unselectRow(key);
        else selectSpan(selection?.anchorId ?? key, key);
        return;
      }
      if (!tap || !e.cancelable || target?.closest("[data-selection-menu]"))
        return;
      tap = null;
      const key = target
        ?.closest("li.outline-node")
        ?.querySelector<HTMLElement>(".node-text")?.dataset.historyKey;
      if (!key || !selection) return;
      e.preventDefault();
      // Even a stationary pickup has claimed this bullet's tap.
      if (target?.closest(".bullet") && consumeClick()) return;
      if (touchSelection === selection) selectSpan(selection.anchorId, key);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("touchstart", onTouchStart, {
      capture: true,
      passive: true,
    });
    window.addEventListener("touchmove", onTouchMove, {
      capture: true,
      passive: false,
    });
    window.addEventListener("touchend", onTouchEnd, {
      capture: true,
      passive: false,
    });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("touchstart", onTouchStart, true);
      window.removeEventListener("touchmove", onTouchMove, true);
      window.removeEventListener("touchend", onTouchEnd, true);
    };
  }, [active, ops, consumeClick]);

  return { active, ops };
}

/** The index in `roots` of the selected root holding row `key`, or -1. */
function rootIndexOf(roots: readonly string[], key: string): number {
  const index = getTreeIndex();
  let id: string | null = instanceIdForKey(key);
  while (id && !roots.includes(id)) id = index.byId.get(id)?.parentId ?? null;
  return id ? roots.indexOf(id) : -1;
}

/** A slide from a filled circle: unselect the stretch of `from`'s
 *  run between the pressed row and the row under the finger, against the
 *  selection at press time. A finger past the run's end clears to that end.
 *  The selection stays one sibling run, so when the stretch is in the middle,
 *  the part on the anchor's side stays (the focus's side, when the anchor
 *  itself goes). Returns false when nothing would stay selected; the caller
 *  then clears on release and leaves the selection as it is meanwhile.
 */
function unselectStretch(
  from: SelectionData,
  pressedKey: string,
  overKey: string,
  upward: boolean,
): boolean {
  const roots = from.rootIds;
  const i = rootIndexOf(roots, pressedKey);
  if (i === -1) return true;
  let j = rootIndexOf(roots, overKey);
  if (j === -1) j = upward ? 0 : roots.length - 1;
  const lo = Math.min(i, j);
  const hi = Math.max(i, j);
  const before = roots.slice(0, lo);
  const after = roots.slice(hi + 1);
  if (!before.length && !after.length) return false;
  const anchorAt = roots.indexOf(instanceIdForKey(from.anchorId));
  const focusAt = roots.indexOf(instanceIdForKey(from.focusId));
  // Keep the anchor's side; when the anchor goes, the focus's side.
  const side = anchorAt < lo || anchorAt > hi ? anchorAt : focusAt;
  const keep = (side > hi && after.length) || !before.length ? after : before;
  // Root ids are instance ids; selectSpan takes row keys (mirror-aware).
  const key = (id: string) => rowKeyFor(parentKeyOf(from.anchorId), id);
  if (keep.includes(roots[anchorAt]!))
    selectSpan(
      from.anchorId,
      key(keep[0] === roots[anchorAt] ? keep.at(-1)! : keep[0]!),
    );
  else selectSpan(key(keep[0]!), key(keep.at(-1)!));
  return true;
}

/** A swipe or circle tap on a selected row: take the row out of
 *  the selection. The selection stays one sibling run, so the run is cut
 *  at the row, keeping the part on the anchor's side; the last row clears it.
 *  A swipe on a row inside a selected subtree unselects its selected root.
 */
export function unselectRow(key: string) {
  const state = getSelectionState();
  if (state && !unselectStretch(state, key, key, false)) clearSelection();
}

/** The row key of the outline row holding `el`, if any. */
function rowKeyAt(el: Element | null): string | null {
  return (
    el
      ?.closest("li.outline-node")
      ?.querySelector<HTMLElement>(":scope > .outline-row .node-text")?.dataset
      .historyKey ?? null
  );
}

/** Selection circles: the row whose circle (its right 44px) is under `x`. */
function circleKeyAt(target: EventTarget | null, x: number): string | null {
  // The circles only render on coarse pointers (styles.css).
  if (!(target instanceof Element)) return null;
  if (!window.matchMedia("(pointer: coarse)").matches) return null;
  if (target.closest("[data-selection-menu]")) return null;
  const row = target
    .closest("li.outline-node")
    ?.querySelector<HTMLElement>(":scope > .outline-row");
  if (!row || x < row.getBoundingClientRect().right - 44) return null;
  return rowKeyAt(row);
}

// --- the actions menu -------------------------------------------------------

// `keep`: the action leaves the selection open (copies, and Move up/down,
// which you repeat to walk the block).
type SelItem = MenuListItem & { run: () => void; keep?: boolean };

declare module "@/host/native" {
  interface NativeViews {
    selection: {
      /** The selected roots; their subtrees are implied. */
      ids: string[];
      items: readonly Pick<MenuListItem, "id" | "label" | "icon">[];
      /** Runs `items[i]` and ends the selection unless that item keeps it. */
      choose: (i: number) => void;
      clear: () => void;
    };
  }
}

/**
 * The selection actions menu: auto-appears anchored to the **active (focus) edge**
 * of the selection -- the newest node a `Shift+arrow` just added -- and re-anchors
 * to it on every extension, so it tracks the node you're selecting instead of
 * sitting over the run's text. Base UI positions it using floating-ui:
 * its preferred side is the OUTER edge of the run
 * (below when the run grows down, above when it grows up, below for a lone single
 * node), with collision handling at viewport edges and updates on scroll/resize.
 * The focus row itself is kept on screen with a stock `scrollIntoView` (selection
 * extension never focuses a row, so nothing else scrolls it).
 *
 * Keeps the slash menu's look, with Base UI owning menu focus, navigation,
 * typeahead and activation. Bulk shortcuts remain with useSelectionMode.
 */
export function SelectionActionsMenu({
  ops,
  getCtx,
}: {
  ops: SelectionOps;
  getCtx: () => PluginContext;
}) {
  const { selectionCommandSpecs } = usePluginChrome();
  const coarse = useCoarsePointer();
  const active = useIsSelectionActive();
  const rootIds = useSelectionRootIds();
  const firstItemRef = useRef<HTMLElement | null>(null);
  const focusText = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<{
    element: HTMLElement;
    side: "bottom" | "top";
  } | null>(null);

  // Point floating-ui at the focus row's LIVE element on every extension. Query
  // the DOM (not the refs registry): the bullet span's ref is an inline arrow
  // (fresh identity each commit), so the Map can lag a commit; the `data-history-key`
  // row is in the DOM by the layout phase. Read the live focus end here, not in
  // render where the compiler can memoize the imperative getter across changes.
  useLayoutEffect(() => {
    const focusId = getSelectionState()?.focusId;
    const previousFocus = focusText.current;
    if (
      !focusText.current?.isConnected ||
      focusText.current.dataset.historyKey !== focusId
    ) {
      focusText.current =
        active && focusId
          ? document.querySelector<HTMLElement>(
              `[data-history-key="${CSS.escape(focusId)}"]`,
            )
          : null;
    }
    const row = focusText.current?.closest<HTMLElement>(".outline-row");
    // A native swipe already targets a visible row. Reveal only the text, and
    // only when the selection moves on to another row.
    if (!hasNativeHost()) row?.scrollIntoView({ block: "nearest" });
    else if (previousFocus && previousFocus !== focusText.current)
      focusText.current?.scrollIntoView({ block: "nearest" });
    setAnchor(
      row && focusId
        ? {
            element: row,
            side:
              instanceIdForKey(focusId) === rootIds[rootIds.length - 1]
                ? "bottom"
                : "top",
          }
        : null,
    );
  }, [active, rootIds]);

  const items =
    active && rootIds.length
      ? buildItems(rootIds, ops, getCtx, selectionCommandSpecs)
      : null;
  if (!active || !items) return null;

  const onSelect = (i: number) => {
    const item = items[i];
    if (!item) return;
    item.run();
    // Copies are read-only and keep the selection; everything else exits selection
    // mode (the core ops already clear; a plugin runMany doesn't, so clear here).
    if (!item.keep) clearSelection();
  };

  if (coarse)
    return hasNativeHost() ? (
      <NativeView
        name="selection"
        model={{ ids: rootIds, items, choose: onSelect, clear: clearSelection }}
      />
    ) : (
      <SelectionTouchDock items={items} onSelect={onSelect} />
    );

  return (
    // Selection owns dismissal, including the selected-dot drag exception.
    <Menu.Root
      open={!!anchor}
      modal={false}
      onOpenChangeComplete={(open) => {
        if (open) firstItemRef.current?.focus({ preventScroll: true });
      }}
    >
      <Menu.Portal>
        <Menu.Positioner
          anchor={anchor?.element}
          side={anchor?.side}
          align="start"
          sideOffset={6}
          collisionPadding={8}
          positionMethod="fixed"
          className="z-50"
        >
          <Menu.Popup
            data-selection-menu
            aria-label="Selection actions"
            aria-description="Shift+Up or Shift+Down extends the selection. Tab or Shift+Tab indents or outdents. Escape returns to editing."
            finalFocus={false}
            className="w-64 overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md outline-none"
          >
            <Menu.Group className="max-h-72 scroll-fade overflow-y-auto p-1">
              {items.map((item, i) => {
                const Icon = item.icon;
                return (
                  <Menu.Item
                    key={item.id}
                    ref={i === 0 ? firstItemRef : undefined}
                    label={item.label}
                    closeOnClick={false}
                    onClick={() => onSelect(i)}
                    className="flex w-full scroll-my-10 items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                  >
                    <Icon className="size-4 shrink-0 opacity-70" />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{item.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {item.description}
                      </span>
                    </span>
                  </Menu.Item>
                );
              })}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/**
 * The touch twin of the actions menu: the same action list, docked at the
 * bottom edge like the `/` menu on phones (`.typing-suggestions`), so a
 * selection reads as one more list of commands. The count and Done live in
 * the subheader ({@link SelectionStatus}); a floating menu over the rows would
 * cover the rows a tap adds. `data-selection-menu` keeps its taps out of
 * tap-to-add and click-to-clear.
 */
function SelectionTouchDock({
  items,
  onSelect,
}: {
  items: SelItem[];
  onSelect: (i: number) => void;
}) {
  const { height, offsetTop } = useKeyboardViewport();
  return createPortal(
    <div
      data-selection-menu
      className="typing-suggestions-viewport"
      style={{ top: offsetTop, height }}
    >
      <div
        className="typing-suggestions"
        style={{
          maxHeight: typingSuggestionsHeight(height),
          marginBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div className="typing-suggestions-scroll scroll-fade">
          <SlashMenuList
            items={items}
            activeIndex={-1}
            inDock
            onHover={() => {}}
            onSelect={onSelect}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * The touch selection's status row, rendered in the subheader band while a
 * selection is active on a coarse pointer: the count, a hint, and Done, which
 * leaves selection without raising the keyboard. Renders nothing otherwise,
 * so the band collapses.
 */
export function SelectionStatus() {
  const coarse = useCoarsePointer();
  const active = useIsSelectionActive();
  const rootIds = useSelectionRootIds();
  if (!coarse || !active || rootIds.length === 0) return null;
  return <SelectionStatusRow rootIds={rootIds} />;
}

/** Mounted only while selecting, so its tree subscription never re-renders
 *  the subheader on ordinary edits. */
function SelectionStatusRow({ rootIds }: { rootIds: string[] }) {
  // Every bullet the actions touch: the roots and all their descendants, as
  // the delete confirmation counts them, including ones a collapse hides.
  const count = countSubtreeNodes(useTreeIndex(), rootIds);
  return (
    <div
      // The band keeps the rows still while this bar opens and closes, so a
      // row doesn't jump out from under the finger that selected it.
      data-subheader-anchor-rows
      data-selection-menu
      role="toolbar"
      aria-label="Selection"
      className="mx-auto flex max-w-180 items-center gap-2 px-6 py-1 max-sm:px-4"
    >
      <span className="text-sm font-medium" role="status">
        {count} selected
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        Tap bullets to add
      </span>
      <ActionButton
        className="h-11 shrink-0 rounded-full px-3 text-sm font-semibold active:bg-accent"
        onClick={() => clearSelection()}
      >
        Done
      </ActionButton>
    </div>
  );
}

function buildItems(
  rootIds: string[],
  ops: SelectionOps,
  getCtx: () => PluginContext,
  selectionCommandSpecs: CommandSpec[],
): SelItem[] {
  const index = getTreeIndex();
  // A mirror row shows its source's done state.
  const allDone = rootIds.every(
    (id) =>
      index.byId.get(isMirrorsEnabled() ? trueSourceOf(index, id) : id)
        ?.completed,
  );
  const core: SelItem[] = [
    {
      id: "sel-copy",
      label: "Copy as Markdown",
      description: "Copy the selected nodes",
      icon: CopyIcon,
      run: ops.copy,
      keep: true,
    },
    {
      id: "sel-copy-link",
      label: rootIds.length > 1 ? "Copy links" : "Copy link to node",
      description: "Copy a URL to each selected node",
      icon: LinkIcon,
      // A mirror keeps its own identity, as the palette's copy link does.
      run: () => void copyNodeLinks(rootIds),
      keep: true,
    },
    {
      id: "sel-move",
      label: "Move",
      description: "Move the selection under another node",
      icon: ForwardIcon,
      run: ops.move,
    },
  ];
  // Mirror sits next to Move, but only when the feature flag is on --
  // a mirror-free build never offers it (matches the core `/mirror` slash gate).
  if (isMirrorsEnabled()) {
    core.push({
      id: "sel-mirror",
      label: "Mirror",
      description: "Show live copies under another node",
      icon: CopyPlusIcon,
      run: ops.mirror,
    });
  }
  // Move up/down keep the selection, so repeated taps walk the block.
  core.push(
    {
      id: "sel-complete",
      label: allDone ? "Mark incomplete" : "Complete",
      description: allDone
        ? "Clear the selected bullets' done state"
        : "Mark the selected bullets done",
      icon: allDone ? CircleIcon : CircleCheckIcon,
      run: () => getCtx().mutations.onToggleCompleted(rootIds, !allDone),
    },
    {
      id: "sel-move-up",
      label: "Move up",
      description: "Reorder above the previous sibling",
      icon: ArrowUpIcon,
      run: () => ops.reorder("up"),
      keep: true,
    },
    {
      id: "sel-move-down",
      label: "Move down",
      description: "Reorder below the next sibling",
      icon: ArrowDownIcon,
      run: () => ops.reorder("down"),
      keep: true,
    },
  );
  // The whole run moves as one block, in order, and stays selected.
  core.push(
    ...MOVE_TO_EDGE_COMMANDS.map((spec) => {
      const edge = spec.id === "move-to-top" ? "top" : "bottom";
      return {
        id: `sel-${spec.id}`,
        label: spec.label,
        description: spec.description,
        icon: spec.icon,
        run: () => ops.moveToEdge(edge),
        keep: true,
      };
    }),
  );
  // Commands that opted in via `runMany` -- the plugins' (To-do, Send to Today)
  // plus core's `/paragraph` -- kept only when they apply to at least
  // one selected node (To-do hides when all are already tasks).
  const pluginItems: SelItem[] = [
    ...selectionCommandSpecs,
    paragraphCommand,
    numberedCommand,
    lockCommand,
    unlockCommand,
  ]
    .filter((c) =>
      rootIds.some((id) => {
        const n = index.byId.get(id);
        return !!n && c.available(n, getCtx());
      }),
    )
    .map((c) => ({
      id: `sel-${c.id}`,
      label: c.label,
      description: c.description,
      icon: c.icon,
      run: () => c.runMany!(rootIds, getCtx()),
    }));
  const del: SelItem = {
    id: "sel-delete",
    label: "Delete",
    description: "Delete the selected nodes",
    icon: TrashIcon,
    run: ops.remove,
  };
  return [...core, ...pluginItems, del];
}
