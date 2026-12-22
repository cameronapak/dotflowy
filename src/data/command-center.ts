import { formatForDisplay } from "@tanstack/react-hotkeys";
import { toast } from "sonner";

import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleCheckIcon,
  CircleIcon,
  CollapseIcon,
  CopyIcon,
  ExpandIcon,
  GitForkIcon,
  IndentIcon,
  LinkIcon,
  MaximizeIcon,
  MoveIcon,
  OutdentIcon,
  TrashIcon,
} from "@/lib/icons";

import type { CommandSpec } from "../plugins/types";
import type { NodeActionBridge } from "./command-bridge";
import type { CommandCenterAction } from "./command-center-types";
import type { Node, TreeIndex } from "./tree";

import { commandSpecs, keymapSpecs } from "../plugins/registry";
import {
  lockCommand,
  MOVE_TO_EDGE_COMMANDS,
  paragraphCommand,
  unlockCommand,
  versionHistoryCommand,
} from "./core-commands";
import { isMirrorsEnabled } from "./flags";
import { outlineToMarkdown } from "./markdown";
import { childrenOf } from "./tree";
import { getViewRootId } from "./view-state";
import { instanceIdForKey } from "./visible-order";

const rowKeys = new Map([
  ["move-up", "Mod+Shift+ArrowUp"],
  ["move-down", "Mod+Shift+ArrowDown"],
  ["collapse", "Mod+ArrowUp"],
  ["expand", "Mod+ArrowDown"],
  ["zoom", "Mod+."],
]);

export function commandKeys(id: string) {
  // Link's Mod+K applies only to a text selection, never a slash caret.
  if (id === "link") return undefined;
  const binding =
    rowKeys.get(id) ?? keymapSpecs.find((k) => k.id === id)?.hotkey;
  return binding
    ? formatForDisplay(binding, { separatorToken: " " }).split(" ")
    : undefined;
}

export type { CommandCenterAction } from "./command-center-types";

/**
 * Command center: the ONE unified row descriptor the Cmd+K palette
 * renders, aggregated from the existing action models by thin adapters (bridge,
 * NOT a spine -- `CommandSpec` / `NodeCommands` / the More menu are untouched).
 *
 * The shape is `MenuListItem`-compatible (`id/label/description/icon`) so it
 * renders through the same look as the slash + selection menus, plus:
 * - `scope` -- "node" actions run against a target (ambient or a picked result);
 *   "global" actions are zero-arg. Drives grouping + the "Acting on:" header.
 * - `keywords` -- extra fuzzy-match terms for the Actions group.
 * - `hotkey` -- DISPLAY hint as individual key caps (rendered right-aligned in a
 *   `KbdGroup`); the actual binding lives in the paired keymap, not here.
 * - `run` -- already BOUND (node actions capture their target id at build time),
 *   so the switcher just calls it.
 */
/**
 * The ambient node target captured when Cmd+K opens (#83). The
 * focused bullet wins; else the zoom root when zoomed; else none (home view).
 * `focusedNodeId` must be read in the capture-phase keydown BEFORE the dialog
 * steals focus. Multi-select ambient (`runMany`) is deferred in v1 -- the
 * selection actions menu already covers an active selection on-screen.
 */
export function resolveAmbientTargetId(
  focusedNodeId: string | null,
): string | null {
  if (focusedNodeId) return focusedNodeId;
  return getViewRootId();
}

/** Copy the URL of each node, one per line (the palette's "Copy link to node"
 *  and the selection actions' "Copy link"). */
export async function copyNodeLinks(ids: readonly string[]): Promise<void> {
  try {
    await navigator.clipboard.writeText(
      ids
        .map(
          (id) =>
            new URL(`/${encodeURIComponent(id)}`, window.location.origin).href,
        )
        .join("\n"),
    );
    toast.success(ids.length > 1 ? "Links copied" : "Link copied");
  } catch {
    toast.error("Couldn’t copy to clipboard");
  }
}

/** Copy the subtrees of `ids` as a Markdown bullet list (serializer):
 *  the palette, the row's ⋯ menu, and the selection actions. */
export async function copyAsMarkdown(
  index: TreeIndex,
  ids: readonly string[],
): Promise<void> {
  const md = outlineToMarkdown(index, [...ids]);
  if (!md) return;
  try {
    await navigator.clipboard.writeText(md);
    toast.success("Copied as Markdown");
  } catch {
    toast.error("Couldn’t copy to clipboard");
  }
}

/**
 * The node-verb adapter: the core `NodeCommands` verbs that make sense as
 * whole-node palette actions, bound to `node.id`. Input/caret/pointer plumbing
 * (`onTextChange`, `onEnter`, `onMoveFocus`, `onBullet*`) is NOT a command.
 *
 * `onSetTask` is intentionally omitted -- the todos plugin's `CommandSpec` owns
 * "To-do"/"Bullet" (it has `available` gating), and surfacing the raw verb too
 * would double the row (plugin CommandSpec wins over the core
 * verb). Actions that keep the node alive bake a `focusNode` into their `run`
 * so the caret returns to the bullet after the overlay closes;
 * Delete / Zoom / the Move+Mirror dialogs deliberately don't.
 */
function buildNodeVerbActions(
  node: Node,
  index: TreeIndex,
  bridge: NodeActionBridge,
): CommandCenterAction[] {
  const { commands, focusNode } = bridge;
  const id = node.id;
  const hasChildren = childrenOf(index, id).length > 0;
  const actions: CommandCenterAction[] = [
    {
      id: "node:copy-link",
      label: "Copy link to node",
      description: "Copy a URL to this node",
      icon: LinkIcon,
      scope: "node",
      keywords: ["copy", "link", "url", "agent"],
      executionPhase: "user-activation",
      run: () => copyNodeLinks([id]),
    },
    {
      id: "node:copy-markdown",
      label: "Copy as Markdown",
      description: "Copy this bullet and its children",
      icon: CopyIcon,
      scope: "node",
      keywords: ["copy", "markdown", "export", "text"],
      executionPhase: "user-activation",
      run: () => copyAsMarkdown(index, [id]),
    },
    {
      id: "node:indent",
      label: "Indent",
      description: "Nest under the previous sibling",
      icon: IndentIcon,
      scope: "node",
      keywords: ["indent", "nest", "demote"],
      hotkey: ["Tab"],
      run: () => {
        commands.onIndent(id);
        focusNode(id);
      },
    },
    {
      id: "node:outdent",
      label: "Outdent",
      description: "Lift out to the parent's level",
      icon: OutdentIcon,
      scope: "node",
      keywords: ["outdent", "unnest", "promote"],
      hotkey: ["⇧", "Tab"],
      run: () => {
        commands.onOutdent(id);
        focusNode(id);
      },
    },
    {
      id: "node:move-up",
      label: "Move up",
      description: "Reorder above the previous sibling",
      icon: ArrowUpIcon,
      scope: "node",
      keywords: ["move", "up", "reorder"],
      hotkey: commandKeys("move-up"),
      run: () => {
        commands.onMoveUp(id);
        focusNode(id);
      },
    },
    {
      id: "node:move-down",
      label: "Move down",
      description: "Reorder below the next sibling",
      icon: ArrowDownIcon,
      scope: "node",
      keywords: ["move", "down", "reorder"],
      hotkey: commandKeys("move-down"),
      run: () => {
        commands.onMoveDown(id);
        focusNode(id);
      },
    },
    ...MOVE_TO_EDGE_COMMANDS.map((spec): CommandCenterAction => ({
      id: `node:${spec.id}`,
      label: spec.label,
      description: spec.description,
      icon: spec.icon,
      scope: "node",
      keywords: spec.keywords,
      run: () => {
        spec.run(id, bridge.getCtx());
        focusNode(id);
      },
    })),
    {
      id: "node:complete",
      hotkey: commandKeys("toggle-completed-enter"),
      label: node.completed ? "Mark incomplete" : "Complete",
      description: node.completed
        ? "Clear this bullet's done state"
        : "Mark this bullet done",
      icon: node.completed ? CircleIcon : CircleCheckIcon,
      scope: "node",
      keywords: ["complete", "done", "check", "todo"],
      run: () => {
        commands.onToggleCompleted(id, !node.completed);
        focusNode(id);
      },
    },
  ];

  if (hasChildren) {
    actions.push({
      id: "node:collapse",
      hotkey: commandKeys(node.collapsed ? "expand" : "collapse"),
      label: node.collapsed ? "Expand" : "Collapse",
      description: node.collapsed
        ? "Show this bullet's children"
        : "Hide this bullet's children",
      icon: node.collapsed ? ExpandIcon : CollapseIcon,
      scope: "node",
      keywords: ["collapse", "expand", "fold", "unfold"],
      run: () => {
        commands.onToggleCollapsed(id, !node.collapsed);
        focusNode(id);
      },
    });
  }

  actions.push({
    id: "node:move-to",
    label: "Move to…",
    description: "Move this bullet under another node",
    icon: MoveIcon,
    scope: "node",
    keywords: ["move", "reparent", "relocate"],
    run: () => commands.onRequestMove(id),
  });

  if (isMirrorsEnabled()) {
    actions.push({
      id: "node:mirror-to",
      label: "Mirror to…",
      description: "Create a live mirror under another node",
      icon: GitForkIcon,
      scope: "node",
      keywords: ["mirror", "reference", "clone"],
      run: () => commands.onRequestMirror(id),
    });
  }

  actions.push({
    id: "node:zoom",
    hotkey: commandKeys("zoom"),
    label: "Zoom in",
    description: "Make this bullet the temporary root",
    icon: MaximizeIcon,
    scope: "node",
    keywords: ["zoom", "focus", "root"],
    run: () => commands.onZoom(id),
  });

  actions.push({
    id: "node:delete",
    label: "Delete",
    description: "Delete this bullet and its subtree",
    icon: TrashIcon,
    scope: "node",
    keywords: ["delete", "remove", "trash"],
    run: () => commands.onDeleteNode(id),
  });

  return actions;
}

/**
 * The `CommandSpec` adapter: whole-node commands that opt IN to the palette by
 * NOT being `caretScoped` (emphasis wrap is excluded, it needs the
 * live caret the overlay steals). Gated by each spec's own `available(node)`.
 * `run` is bound to the target id + the live PluginContext.
 *
 * Plugin specs, then core's `/paragraph`. Move/Mirror/Zoom are core
 * specs too, but they already appear above as node VERBS, so only the paragraph
 * spec crosses over -- no row is doubled.
 */
function buildCommandSpecActions(
  node: Node,
  bridge: NodeActionBridge,
  rowKey?: string,
): CommandCenterAction[] {
  const { getCtx } = bridge;
  const out: CommandCenterAction[] = [];
  const specs: readonly CommandSpec[] = [
    ...(versionHistoryCommand ? [versionHistoryCommand] : []),
    ...commandSpecs,
    paragraphCommand,
    lockCommand,
    unlockCommand,
  ];
  for (const spec of specs) {
    if (spec.caretScoped) continue;
    if (!spec.available(node, getCtx())) continue;
    out.push({
      id: `cmd:${spec.id}`,
      label: spec.label,
      description: spec.description,
      icon: spec.icon,
      scope: "node",
      keywords: spec.keywords,
      run: () => spec.run(node.id, getCtx(), rowKey),
    });
  }
  return out;
}

/**
 * Every node-scoped action for one target node -- core verbs then plugin
 * commands. Returns `[]` when there's no live editor bridge (e.g. the login
 * screen) or the node is gone, so the switcher can treat "no ambient block" and
 * "no bridge" the same.
 */
export function buildNodeActions(
  rowKey: string,
  index: TreeIndex,
  bridge: NodeActionBridge | null,
): CommandCenterAction[] {
  if (!bridge) return [];
  const node = index.byId.get(instanceIdForKey(rowKey));
  if (!node) return [];
  return [
    ...buildNodeVerbActions(node, index, bridge),
    ...buildCommandSpecActions(node, bridge, rowKey),
  ];
}
