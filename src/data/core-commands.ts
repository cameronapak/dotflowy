import { createElement, lazy, Suspense } from "react";

import {
  AlignLeftIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  CollapseIcon,
  CopyPlusIcon,
  ExpandIcon,
  ForwardIcon,
  LockIcon,
  MaximizeIcon,
  MoveToBottomIcon,
  MoveToTopIcon,
  NumberedIcon,
  SelectIcon,
  TrashIcon,
  UnlockIcon,
} from "@/lib/icons";

import type { CommandSpec } from "../plugins/types";

import { waitForPendingWrites } from "./api";
import { isMirrorsEnabled } from "./flags";
import { setLocked } from "./mutations";
import { selectFromCaret } from "./selection-state";
import { runStructural } from "./structural";
import {
  childrenOf,
  isNodeInheritedLocked,
  isNodeLocked,
  trueSourceOf,
} from "./tree";
import {
  hasVersionHistory,
  versionHistoryAccount,
} from "./version-history-access";

/**
 * `/paragraph` is CORE, not a plugin: the paragraph glyph is core's
 * own glyph on core's own field, the same way fade-inheritance reads `completed`. A
 * `paragraphs/` plugin that couldn't own its signifier would be a folder with one
 * command in it.
 *
 * Whole-node (no `caretScoped`), so the Cmd+K command center picks it up through
 * `buildCommandSpecActions`; `runMany` puts it in the node-selection actions menu.
 * Both surfaces read this one spec, so the three palettes can't drift.
 *
 * There is no `/paragraph`-off: `/bullet` (the todos plugin's) is the single
 * "back to a plain bullet, whatever you were" command, and `setIsTask` clears
 * `kind` on the way through.
 */
export const paragraphCommand: CommandSpec = {
  id: "paragraph",
  label: "Paragraph",
  description: "Turn into a paragraph",
  icon: AlignLeftIcon,
  keywords: ["paragraph", "prose", "text", "note", "into"],
  available: (node) => node.kind !== "paragraph",
  run: (id, ctx) => ctx.mutations.onSetKind(id, "paragraph"),
  runMany: (ids, ctx) => ctx.mutations.onSetKind(ids, "paragraph"),
};

export const numberedCommand: CommandSpec = {
  id: "numbered",
  label: "Numbered list",
  description: "Turn into a numbered list item",
  icon: NumberedIcon,
  keywords: ["numbered", "ordered", "list", "number"],
  available: (node) => node.kind !== "numbered",
  run: (id, ctx) => ctx.mutations.onSetKind(id, "numbered"),
  runMany: (ids, ctx) => ctx.mutations.onSetKind(ids, "numbered"),
};

export const lockCommand: CommandSpec = {
  id: "lock",
  label: "Lock",
  description: "Prevent changes inside this subtree",
  icon: LockIcon,
  keywords: ["lock", "protect", "readonly", "freeze"],
  available: (_node, ctx) => !!ctx && !isNodeLocked(ctx.tree, _node.id),
  run: (id, ctx) => {
    void waitForPendingWrites().then(() => {
      ctx.mutations.onSetLocked(id, true);
      ctx.onCommandApplied?.();
    });
  },
  runMany: (ids, ctx) => {
    const sources = [
      ...new Set(
        ids
          .filter((id) => !isNodeLocked(ctx.tree, id))
          .map((id) => trueSourceOf(ctx.tree, id)),
      ),
    ];
    if (sources.length === 0) return;
    void waitForPendingWrites().then(() => {
      runStructural(() => {
        for (const id of sources) setLocked(id, true);
      });
    });
  },
};

export const unlockCommand: CommandSpec = {
  id: "unlock",
  label: "Unlock",
  description: "Allow changes inside this subtree",
  icon: UnlockIcon,
  keywords: ["unlock", "edit", "unprotect"],
  available: (node, ctx) => {
    if (!ctx) return node.locked;
    return (
      !!ctx.tree.byId.get(trueSourceOf(ctx.tree, node.id))?.locked &&
      !isNodeInheritedLocked(ctx.tree, node.id)
    );
  },
  run: (id, ctx) => {
    void waitForPendingWrites().then(() => {
      ctx.mutations.onSetLocked(id, false);
      ctx.onCommandApplied?.();
    });
  },
  runMany: (ids, ctx) => {
    const sources = [
      ...new Set(
        ids
          .map((id) => trueSourceOf(ctx.tree, id))
          .filter(
            (id) =>
              ctx.tree.byId.get(id)?.locked &&
              !isNodeInheritedLocked(ctx.tree, id),
          ),
      ),
    ];
    if (sources.length === 0) return;
    void waitForPendingWrites().then(() => {
      runStructural(() => {
        for (const id of sources) setLocked(id, false);
      });
    });
  },
};

// Keep the request client out of ordinary builds.
// Keep it out of CORE_COMMANDS too: typing a slash query would edit the
// very bullet whose history the user wants to inspect.
export const versionHistoryCommand: CommandSpec | undefined =
  import.meta.env.DEV || import.meta.env.DOTFLOWY_OFFLINE_SHELL
    ? {
        id: "version-history",
        label: "Version history",
        description: "Compare and restore earlier text",
        icon: ClockIcon,
        keywords: ["versions", "history", "restore"],
        available: (node) =>
          !!versionHistoryAccount() && hasVersionHistory(node),
        run: (id, ctx, rowKey) => {
          const account = versionHistoryAccount();
          if (!account || !hasVersionHistory(ctx.tree.byId.get(id))) return;
          const Dialog = lazy(() => import("../components/version-history"));
          ctx.openOverlay(
            createElement(
              Suspense,
              null,
              createElement(Dialog, { id, account, ctx, rowKey }),
            ),
          );
        },
      }
    : undefined;

export const MOVE_TO_EDGE_COMMANDS: CommandSpec[] = [
  {
    id: "move-to-top",
    label: "Move to top",
    description: "Move to the first position in this sibling group",
    icon: MoveToTopIcon,
    keywords: ["move", "top", "first", "reorder"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onMoveToEdge(id, "top"),
  },
  {
    id: "move-to-bottom",
    label: "Move to bottom",
    description: "Move to the last position in this sibling group",
    icon: MoveToBottomIcon,
    keywords: ["move", "bottom", "last", "reorder"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onMoveToEdge(id, "bottom"),
  },
];

/**
 * The core's own slash commands. Move, Mirror, and Delete are structural (they
 * relink or prune the tree), not feature concepts, so they stay core; feature
 * commands (`/todo`, `/bullet`) are the todos plugin's, registered via Seam C.
 * Paragraph leads: it's a contextual type-change command, so it belongs beside
 * To-do/Bullet rather than trailing with the destination pickers. Delete trails
 * last -- it's the one destructive verb, so it should never be the top match.
 */
export const CORE_COMMANDS: CommandSpec[] = [
  paragraphCommand,
  numberedCommand,
  lockCommand,
  unlockCommand,
  {
    id: "move",
    label: "Move",
    description: "Move under another node",
    icon: ForwardIcon,
    keywords: ["move", "reparent", "under", "into", "relocate", "home"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onRequestMove(id, ctx.onCommandApplied),
  },
  // Mirror is structural like Move (it relinks the tree), so it stays core too.
  // Hidden until the mirrors feature flag is on -- a mirror-free
  // build never offers it. Opens the SAME destination picker, in mirror mode.
  {
    id: "mirror",
    label: "Mirror to",
    description: "Show a live copy under another node",
    icon: CopyPlusIcon,
    keywords: ["mirror", "synced", "instance", "alias", "reference", "clone"],
    available: () => isMirrorsEnabled(),
    run: (id, ctx) => ctx.mutations.onRequestMirror(id, ctx.onCommandApplied),
  },
  // The row verbs the phone's ⋯ menu used to hold (#192): `/` is the phone's
  // one per-bullet menu, so these sit here too. They trail Move and Mirror so
  // `/move` still lands on the picker first. Move up/down re-resolve the
  // focused instance, as their Mod+Shift+arrow keys do. Collapse
  // and Expand are two specs, like Lock/Unlock, because a spec's label is fixed.
  {
    id: "move-up",
    label: "Move up",
    description: "Reorder above the previous sibling",
    icon: ArrowUpIcon,
    keywords: ["move", "up", "reorder"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onMoveUp(id),
  },
  {
    id: "move-down",
    label: "Move down",
    description: "Reorder below the next sibling",
    icon: ArrowDownIcon,
    keywords: ["move", "down", "reorder"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onMoveDown(id),
  },
  ...MOVE_TO_EDGE_COMMANDS,
  {
    id: "collapse",
    label: "Collapse",
    description: "Fold this list",
    icon: CollapseIcon,
    keywords: ["collapse", "fold", "hide", "children"],
    available: (node, ctx) =>
      !node.collapsed && !!ctx && childrenOf(ctx.tree, node.id).length > 0,
    run: (id, ctx) => ctx.mutations.onToggleCollapsed(id, true),
  },
  {
    id: "expand",
    label: "Expand",
    description: "Show this bullet's children",
    icon: ExpandIcon,
    keywords: ["expand", "unfold", "show", "children"],
    available: (node, ctx) =>
      !!node.collapsed && !!ctx && childrenOf(ctx.tree, node.id).length > 0,
    run: (id, ctx) => ctx.mutations.onToggleCollapsed(id, false),
  },
  {
    id: "zoom",
    label: "Zoom in",
    description: "Open as a page",
    icon: MaximizeIcon,
    keywords: ["zoom", "focus", "root", "open"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onZoom(id),
  },
  // Select enters node multi-selection on this bullet. On phones it
  // is one of two touch entries, with the mobile bar's button; the bullet's
  // row key comes from the caret, so a mirror selects its instance, never the
  // source. No `runMany`: it starts a selection rather than acting on one.
  {
    id: "select",
    label: "Select",
    description: "Select this bullet, then add more",
    icon: SelectIcon,
    keywords: ["select", "multiple", "bulk", "many", "choose"],
    available: () => true,
    run: (id) => selectFromCaret(id),
  },
  // Delete is the fourth surface for removing a node -- the bullet keymap
  // (Backspace), the Cmd+K `node:delete` verb, and the selection menu already
  // cover it; this puts it in the `/` palette too. It delegates to the ONE
  // delete funnel (`onDeleteNode`), so it inherits protection guards, the
  // mirror-source guard, the big-subtree confirm dialog, the atomic
  // `runStructural` batch, and neighbor-focus for free. A
  // protected node (the daily container) shakes + toasts rather than deleting,
  // exactly as Backspace does, so `available` stays true -- hiding the command
  // would swap a legible block for a silent absence. No `runMany`: the selection
  // actions menu wires its own Delete (`ops.remove`), the Move/Mirror precedent.
  {
    id: "delete",
    label: "Delete",
    description: "Delete this node and its subtree",
    icon: TrashIcon,
    keywords: ["delete", "remove", "trash", "destroy"],
    available: () => true,
    run: (id, ctx) => ctx.mutations.onDeleteNode(id, ctx.onCommandApplied),
  },
];
