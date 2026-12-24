import { nodesCollection } from "./collection";
import { walkQueryNodes } from "./filter-query";
import { getLiveNodes } from "./live-nodes";
import {
  type Node,
  type NodeKind,
  type TreeIndex,
  buildTreeIndex,
  childrenOf,
  createId,
  createNode,
  isNodeLocked,
  now,
  trueSourceOf,
  wouldMirrorCycle,
} from "./tree";

/**
 * All mutations operate on the nodesCollection directly (LocalStorage
 * collections are mutated imperatively; persistence is automatic).
 *
 * Every function takes the current TreeIndex so it can find siblings /
 * ordering without re-deriving it. The caller (OutlineEditor) holds the
 * live-derived index.
 */

function update(nodeId: string, patch: Partial<Node>) {
  return nodesCollection.update(nodeId, (draft) => {
    Object.assign(draft, patch, { updatedAt: now() });
  });
}

/**
 * Insert a fresh empty node as the next sibling of `afterId`, or as the new
 * HEAD child of `parentId` when afterId is null (pushing the current head down,
 * like `insertChildAtStart`). "Insert before X" is spelled as "insert after X's
 * predecessor", so the null case is what makes that work at the head of a list.
 *
 * `isTask` lets the caller carry the node type forward so pressing Enter at
 * the end of a task creates another task (not a plain bullet). `kind` carries
 * paragraph-ness forward the same way, so Enter in a paragraph makes
 * another paragraph and a mid-text split leaves two of them.
 *
 * `text` seeds the new node's text -- used by the Enter-mid-bullet split, where
 * everything right of the caret moves into this new sibling.
 *
 * `id` lets a caller supply the node id up front (the daily plugin mints it
 * before an atomic claim, then splices the winner in at a sorted slot); defaults
 * to a fresh id.
 *
 * Returns the new node's id so the editor can focus it.
 */
export function insertSibling(
  index: TreeIndex,
  parentId: string | null,
  afterId: string | null,
  isTask = false,
  text = "",
  kind: NodeKind = null,
  id = createId(),
): string {
  // Enter after an Embed always creates an ordinary sibling. An Embed stores
  // one indivisible URL, so it is never inherited onto a split sibling.
  if (kind === "embed") kind = null;
  const prevSiblingId = afterId;

  // The node currently following `afterId` becomes the new node's follower.
  // A null `afterId` is a HEAD insert, so the current head is the follower.
  const siblings = childrenOf(index, parentId);
  let nextSiblingId: string | null = null;
  if (afterId) {
    const i = siblings.findIndex((n) => n.id === afterId);
    if (i !== -1 && i + 1 < siblings.length) {
      nextSiblingId = siblings[i + 1]!.id;
    }
  } else if (siblings.length > 0) {
    nextSiblingId = siblings[0]!.id;
  }

  nodesCollection.insert(
    createNode({ id, parentId, prevSiblingId, text, isTask, kind }),
  );

  // Repoint the follower at the new node.
  if (nextSiblingId) {
    update(nextSiblingId, { prevSiblingId: id });
  }

  return id;
}

/**
 * Insert a fresh empty node as the FIRST child of `parentId`, pushing the
 * current head (if any) down. Used when pressing Enter on a zoomed node's
 * title: the new bullet should appear directly under the title.
 *
 * `id` lets a caller supply the node id up front (the daily plugin mints it
 * before an atomic claim, so the winner inserts the node under the id the claim
 * settled on). Defaults to a fresh id.
 *
 * Returns the new node's id so the editor can focus it.
 */
export function insertChildAtStart(
  index: TreeIndex,
  parentId: string | null,
  isTask = false,
  text = "",
  id = createId(),
  kind: NodeKind = null,
): string {
  if (kind === "embed") kind = null;
  const head = childrenOf(index, parentId)[0] ?? null;

  nodesCollection.insert(
    createNode({ id, parentId, prevSiblingId: null, text, isTask, kind }),
  );

  // The old head now follows the new node.
  if (head) update(head.id, { prevSiblingId: id });

  return id;
}

/**
 * Enter mid-split: leave `leftText` on `nodeId`, insert a sibling carrying
 * `rightText`, using insertSibling + setText inside the caller's
 * `runStructural` batch.
 */
export function splitNode(
  index: TreeIndex,
  args: {
    nodeId: string;
    parentId: string | null;
    afterId: string;
    leftText: string;
    rightText: string;
    isTask?: boolean;
    kind?: NodeKind;
    newId?: string;
  },
): string {
  const newId = args.newId ?? createId();
  const isTask = args.isTask ?? false;
  const kind = args.kind ?? null;

  insertSibling(
    index,
    args.parentId,
    args.afterId,
    isTask,
    args.rightText,
    kind,
    newId,
  );
  setText(args.nodeId, args.leftText);
  return newId;
}

/**
 * Backspace join -- the inverse of {@link splitNode}, and deliberately its
 * neighbour so the pair reads as one operation and its undo. Like `splitNode`
 * it takes the halves explicitly rather than computing them: the planner
 * (`planJoinPrevious`, data/join-previous.ts) already decided which row
 * receives the text and where the seam falls.
 *
 * `targetContentId` is where the text actually LIVES (`mirrorOf ?? id`) -- appending to a mirror's row edits the shared source, which is how
 * editing a mirror already works. `sourceInstanceId` is the disappearing row's
 * INSTANCE (position is local), so joining away a row never touches a source
 * elsewhere. The planner refuses a mirror as the source outright.
 *
 * Both writes belong to ONE `runStructural` batch at the call site,
 * so a concurrent tab never observes the text landed but the node still there.
 */
export function joinIntoPrevious(
  index: TreeIndex,
  args: {
    targetContentId: string;
    sourceInstanceId: string;
    joinedText: string;
  },
): void {
  setText(args.targetContentId, args.joinedText);
  // `index` is the pre-join snapshot; setText changes no structure, so the
  // sibling-chain relink inside removeNode still reads accurate state.
  removeNode(index, args.sourceInstanceId);
}

/**
 * Append a node at the end of `parentId`'s children. Used by quick-add born
 * capture and the legacy first-run seed.
 *
 * Pass `prevSiblingId` explicitly; the caller owns the sibling wiring.
 *
 * `id` lets a caller supply the node id up front; defaults to a fresh id.
 * Optional `isTask` / `kind` let quick-add fold `/todo`/`/paragraph` into the
 * same born mutator when known at create time.
 */
export function appendChild(
  parentId: string | null,
  prevSiblingId: string | null = null,
  text = "",
  id = createId(),
  opts?: { isTask?: boolean; kind?: NodeKind },
): string {
  nodesCollection.insert(
    createNode({
      id,
      parentId,
      prevSiblingId,
      text,
      // Resolved, NOT forwarded as `opts?.isTask`. `createNode` applies its
      // defaults via `...partial`, so an explicit `undefined` OVERWRITES them
      // and the insert fails schema validation on `isTask`/`kind` — which is
      // what silently broke every no-opts caller (the Daily container append,
      // so the Today button threw and did nothing).
      isTask: opts?.isTask ?? false,
      kind: opts?.kind ?? null,
    }),
  );
  return id;
}

/**
 * Create a MIRROR of `sourceId` as the last child of `targetId` (or the last
 * top-level node when targetId is null/Home) -- a node carrying `mirrorOf` ->
 * the TRUE source. Two invariants:
 *
 *  - **Flatten:** if `sourceId` is itself a mirror, the new node points at its
 *    source (`trueSourceOf`), never at another mirror, so every instance shares
 *    ONE canonical content node and there's no chain to resolve.
 *  - **No cycle:** refuses (returns null) when the true source is the
 *    destination or one of its ancestors -- expanding such a mirror would window
 *    content that contains the mirror itself.
 *
 * The stored `text` snapshots the source so a mirror still reads sensibly with
 * the feature flag OFF; with mirrors ON the field split reads the live source,
 * so the snapshot is never shown. Returns the new node's id, or null when
 * blocked / the source is gone. Wrap in `runStructural`.
 */
export function mirrorNode(
  index: TreeIndex,
  sourceId: string,
  targetId: string | null,
): string | null {
  if (!index.byId.has(sourceId)) {
    // Name each guard so a missing source is distinguishable from a cycle.
    if (import.meta.env.DEV) {
      console.warn("[mirrorNode] refused: source is absent from the index", {
        sourceId,
        targetId,
        indexSize: index.byId.size,
      });
    }
    return null;
  }
  const trueSourceId = trueSourceOf(index, sourceId);
  if (wouldMirrorCycle(index, trueSourceId, targetId)) {
    if (import.meta.env.DEV) {
      console.warn(
        "[mirrorNode] refused: the destination is the true source or sits " +
          "inside its subtree, so the mirror would window itself",
        { sourceId, trueSourceId, targetId },
      );
    }
    return null;
  }

  const id = createId();

  const siblings = childrenOf(index, targetId);
  const after = siblings.length ? siblings[siblings.length - 1]!.id : null;
  nodesCollection.insert(
    createNode({
      id,
      parentId: targetId,
      prevSiblingId: after,
      text: index.byId.get(trueSourceId)?.text ?? "",
      mirrorOf: trueSourceId,
    }),
  );
  return id;
}

/**
 * A pasted link may become a mirror only while it still owns no other content.
 * Refuse incoming mirrors too: changing their source into a mirror would make
 * mirror chains. The caller additionally enforces plugin protection and flags.
 */
export function mirrorReplacementReason(
  index: TreeIndex,
  nodeId: string,
  sourceId: string,
  expectedText: string,
): string | null {
  const node = index.byId.get(nodeId);
  const source = index.byId.get(trueSourceOf(index, sourceId));
  if (!node || !source) return "The node is no longer available.";
  if (wouldMirrorCycle(index, source.id, nodeId))
    return "A mirror here would create a cycle.";
  // An existing mirror can reach this location without a physical ancestor.
  for (const { node: descendant } of walkQueryNodes(index, source.id, {
    deduplicate: true,
  })) {
    if (descendant.id === nodeId) return "A mirror here would create a cycle.";
  }
  if (node.mirrorOf || index.mirrorsBySource.get(nodeId)?.length)
    return "This node already has mirrors.";
  if (node.text !== expectedText || index.childrenByParent.get(nodeId)?.length)
    return "This node has changed since you pasted the link.";
  if (isNodeLocked(index, nodeId))
    return "Unlock this subtree before replacing the node.";
  return null;
}

/** Replace the pasted link in place, preserving its id and position. */
export function replaceWithMirror(
  index: TreeIndex,
  nodeId: string,
  sourceId: string,
  expectedText: string,
): boolean {
  if (mirrorReplacementReason(index, nodeId, sourceId, expectedText))
    return false;
  const source = index.byId.get(trueSourceOf(index, sourceId))!;
  update(nodeId, {
    mirrorOf: source.id,
    text: source.text,
    isTask: false,
    completed: false,
    kind: null,
  });
  return true;
}

/** Keep each instance's identity and view state. Copy only physical children:
 * a nested mirror stays a pointer, even when its source is also being copied. */
export function unlinkMirrors(
  index: TreeIndex,
  ids: readonly string[],
  sourceId: string,
) {
  const source = index.byId.get(sourceId);
  // Validate the entire selection before writing. A false return does not
  // roll back earlier changes inside a structural transaction.
  if (
    !source ||
    source.mirrorOf ||
    isNodeLocked(index, sourceId) ||
    ids.some(
      (id) =>
        index.byId.get(id)?.mirrorOf !== sourceId ||
        childrenOf(index, id).length,
    )
  )
    return false;

  const { text, isTask, completed, kind } = source;
  for (const id of ids)
    update(id, { mirrorOf: null, text, isTask, completed, kind });
  const pending = ids.map((copy) => ({ original: sourceId, copy }));
  const copies: Node[] = [];
  while (pending.length) {
    const { original, copy } = pending.pop()!;
    let prevSiblingId: string | null = null;
    for (const child of childrenOf(index, original)) {
      const childId = createId();
      copies.push(
        createNode({
          id: childId,
          parentId: copy,
          prevSiblingId,
          text: child.text,
          isTask: child.isTask,
          completed: child.completed,
          kind: child.kind,
          collapsed: child.collapsed,
          mirrorOf: child.mirrorOf,
        }),
      );
      if (!child.mirrorOf) pending.push({ original: child.id, copy: childId });
      prevSiblingId = childId;
    }
  }
  if (copies.length) nodesCollection.insert(copies);
  return true;
}

/**
 * Mirror several sources under `targetId`, appended in order (node multi-
 * selection's Mirror action + daily "Mirror to Today"). Rebuilds the
 * index between inserts so each append reads the freshly grown sibling list;
 * sources that would cycle (or are gone) are skipped. Returns the count actually
 * mirrored. Wrap in `runStructural`.
 */
export function mirrorManyNodes(
  targetId: string | null,
  ids: string[],
): number {
  let made = 0;
  for (const id of ids) {
    // Rebuild from live nodes after each structural mutation.
    const index = buildTreeIndex(getLiveNodes());
    if (mirrorNode(index, id, targetId)) made++;
  }
  return made;
}

/**
 * Indent: move `nodeId` to become the last child of its previous sibling.
 * No-op if it's already the first child of its parent.
 *
 * Returns true if a move happened.
 *
 * Effect on siblings:
 *  - node's old next sibling's prevSiblingId becomes node's old prevSiblingId
 *  - node's prevSiblingId becomes the previous sibling's id (now its parent)
 *
 * `resolveMirror`: when the previous sibling is a MIRROR, parent into
 * its SOURCE instead of the instance id, so the node windows into every instance
 * -- matching the drag path. The caller passes `isMirrorsEnabled()`; it's a param
 * (not a `flags.ts` read) so this module stays pure, and OFF it runs today's exact
 * code (byte-identical: no mirror boundary crossed).
 */
export function indent(
  index: TreeIndex,
  nodeId: string,
  resolveMirror = false,
): boolean {
  const node = index.byId.get(nodeId);
  if (!node || !node.prevSiblingId) return false;

  const newParent = index.byId.get(node.prevSiblingId);
  if (!newParent) return false;

  // Resolve BEFORE the child read and parentId write below, or a mirror prev
  // sibling parents the node under the INSTANCE id, whose row renders the
  // source's children and never the node -> it vanishes. Off-flag this is the id
  // itself. Collapse-expand still targets the VISIBLE instance (`newParent.id`)
  // -- collapse is a local field.
  const newParentContentId = resolveMirror
    ? trueSourceOf(index, newParent.id)
    : newParent.id;
  // A locked root may move intact, but nothing may enter or leave protected
  // contents. The authoritative DO repeats this semantic check.
  if (
    (node.parentId && isNodeLocked(index, node.parentId)) ||
    isNodeLocked(index, newParentContentId)
  )
    return false;

  // Cycle guard: mirror resolution can point
  // `newParentContentId` at `nodeId` itself (a mirror of `nodeId` sitting as its
  // prev sibling) or at a descendant of `nodeId`, which would self-parent the
  // node and corrupt the tree. `indent` splices raw (not via `moveNode`), so it
  // must guard the way `moveNode` does. A no-op off-flag (the prev sibling can
  // never be `nodeId` or its descendant), so flag-OFF stays byte-identical.
  if (resolveMirror) {
    let cursor: Node | undefined = index.byId.get(newParentContentId);
    let guard = index.byId.size + 1;
    while (cursor && guard-- > 0) {
      if (cursor.id === nodeId) return false;
      cursor = cursor.parentId ? index.byId.get(cursor.parentId) : undefined;
    }
  }

  const oldParent = node.parentId;
  const oldSiblings = childrenOf(index, oldParent);
  const i = oldSiblings.findIndex((n) => n.id === nodeId);
  const oldNext =
    i !== -1 && i + 1 < oldSiblings.length ? oldSiblings[i + 1]! : null;

  // The node becomes the LAST child of newParent, so read newParent's current
  // last child BEFORE moving it. The shared tree index is maintained IN PLACE
  // (tree-store applyChanges), and an update can notify synchronously, so a read
  // AFTER the move can already include the node itself -- it would then point its
  // own prevSiblingId at itself (a self-referencing chain). node is a sibling of
  // newParent here, never already its child, so the pre-move read excludes it.
  const newSiblings = childrenOf(index, newParentContentId);
  const lastExisting =
    newSiblings.length > 0 ? newSiblings[newSiblings.length - 1]! : null;

  // Node becomes last child of newParent. If that parent was collapsed, the
  // node would be indented out of sight, so expand it to keep the node visible.
  update(nodeId, {
    parentId: newParentContentId,
    prevSiblingId: lastExisting ? lastExisting.id : null,
  });
  if (newParent.collapsed) update(newParent.id, { collapsed: false });

  // Old next sibling links back to node's old prev.
  if (oldNext) {
    update(oldNext.id, { prevSiblingId: node.prevSiblingId });
  }

  return true;
}

/**
 * Outdent: move `nodeId` up one level. It becomes the sibling immediately
 * after its former parent.
 *
 * No-op if the node is already top-level (parentId === null).
 *
 * Effect:
 *  - node's parent becomes its grandparent
 *  - node's prevSiblingId becomes its old parent's id
 *  - node's old next sibling (under old parent) repoints to node's old prevSiblingId
 *  - the node that used to follow the old parent now repoints to node
 */
export function outdent(index: TreeIndex, nodeId: string): boolean {
  const node = index.byId.get(nodeId);
  if (!node || node.parentId === null) return false;
  if (isNodeLocked(index, node.parentId)) return false;

  const oldParent = index.byId.get(node.parentId);
  if (!oldParent) return false;

  const newParentId = oldParent.parentId;

  // Siblings under old parent.
  const oldSiblings = childrenOf(index, oldParent.id);
  const i = oldSiblings.findIndex((n) => n.id === nodeId);
  const oldNext =
    i !== -1 && i + 1 < oldSiblings.length ? oldSiblings[i + 1]! : null;

  // Siblings under new parent (i.e. old parent's level), used to find the
  // node that currently follows oldParent so we can splice node in between.
  const newSiblings = childrenOf(index, newParentId);
  const parentIdx = newSiblings.findIndex((n) => n.id === oldParent.id);
  const afterParent =
    parentIdx !== -1 && parentIdx + 1 < newSiblings.length
      ? newSiblings[parentIdx + 1]!
      : null;

  // Move node up.
  update(nodeId, {
    parentId: newParentId,
    prevSiblingId: oldParent.id,
  });

  // Old next sibling (under old parent) relinks to node's old prev.
  if (oldNext) {
    update(oldNext.id, { prevSiblingId: node.prevSiblingId });
  }

  // The node that followed oldParent now follows node.
  if (afterParent) {
    update(afterParent.id, { prevSiblingId: nodeId });
  }

  return true;
}

interface MoveOpts {
  /**
   * Show-completed predicate. A move targets the nearest *visible* sibling,
   * skipping hidden completed ones (they ride along, staying hidden), so a
   * press is never a dead no-visible-change move. Defaults to "all visible".
   */
  isVisible?: (n: Node) => boolean;
  /**
   * Boundary parent (the zoom root). A node directly under it must not escape
   * the visible subtree, so an edge move there is a no-op.
   */
  rootId?: string | null;
  /**
   * Resolve a mirror uncle/aunt to its SOURCE at an edge reparent, so
   * the moved node windows into every instance instead of vanishing under the
   * instance id. The caller passes `isMirrorsEnabled()`; OFF (default) it's
   * today's exact behavior. Kept a param, not a `flags.ts` read, to keep this
   * module pure (matches the drag call site).
   */
  resolveMirror?: boolean;
}

/**
 * Edge helper for move-up: reparent into the parent's previous sibling as its
 * last child (Workflowy-style "nudge up" into the uncle subtree).
 */
function reparentIntoParentPrevSibling(
  index: TreeIndex,
  node: Node,
  rootId: string | null,
  resolveMirror: boolean,
): boolean {
  if (node.parentId === null || node.parentId === rootId) return false;
  const parent = index.byId.get(node.parentId);
  if (!parent?.prevSiblingId) return false;

  const uncleId = parent.prevSiblingId;
  // a mirror uncle windows its SOURCE's children, so land there (both
  // the last-child read and the move target). Off-flag it's the id itself;
  // collapse-expand stays on the visible instance.
  const uncleContentId = resolveMirror ? trueSourceOf(index, uncleId) : uncleId;
  const uncleChildren = childrenOf(index, uncleContentId);
  const afterSiblingId =
    uncleChildren.length > 0
      ? uncleChildren[uncleChildren.length - 1]!.id
      : null;

  const uncle = index.byId.get(uncleId);
  const expandIds = uncle?.collapsed ? [uncle.id] : [];

  return moveNode(index, node.id, uncleContentId, afterSiblingId, expandIds);
}

/**
 * Edge helper for move-down: reparent into the parent's next sibling as its
 * first child (Workflowy-style "nudge down" into the aunt subtree).
 */
function reparentIntoParentNextSibling(
  index: TreeIndex,
  node: Node,
  rootId: string | null,
  resolveMirror: boolean,
): boolean {
  if (node.parentId === null || node.parentId === rootId) return false;
  const parent = index.byId.get(node.parentId);
  if (!parent) return false;

  const parentSiblings = childrenOf(index, parent.parentId);
  const pi = parentSiblings.findIndex((n) => n.id === parent.id);
  const aunt =
    pi !== -1 && pi + 1 < parentSiblings.length
      ? parentSiblings[pi + 1]!
      : null;
  if (!aunt) return false;

  // a mirror aunt windows its SOURCE's children; parent into the
  // source (off-flag it's the id itself). Collapse stays on the instance.
  const auntContentId = resolveMirror ? trueSourceOf(index, aunt.id) : aunt.id;
  const expandIds = aunt.collapsed ? [aunt.id] : [];
  return moveNode(index, node.id, auntContentId, null, expandIds);
}

/**
 * Move `nodeId` up among its siblings. If a visible sibling sits above it,
 * swap with that sibling (same depth, subtree carried). Otherwise (it is the
 * first visible child) reparent into the parent's previous sibling as its last
 * child.
 *
 * Returns true if a move happened.
 */
export function moveUp(
  index: TreeIndex,
  nodeId: string,
  opts: MoveOpts = {},
): boolean {
  const isVisible = opts.isVisible ?? (() => true);
  const node = index.byId.get(nodeId);
  if (!node) return false;
  if (node.parentId && isNodeLocked(index, node.parentId)) return false;

  const siblings = childrenOf(index, node.parentId);
  const i = siblings.findIndex((n) => n.id === nodeId);
  if (i === -1) return false;

  // Nearest visible sibling above, skipping hidden completed ones.
  let vp: Node | null = null;
  for (let j = i - 1; j >= 0; j--) {
    if (isVisible(siblings[j]!)) {
      vp = siblings[j]!;
      break;
    }
  }

  if (!vp)
    return reparentIntoParentPrevSibling(
      index,
      node,
      opts.rootId ?? null,
      opts.resolveMirror ?? false,
    );

  // Swap via moveNode: land immediately before vp (same parent).
  return moveNode(index, nodeId, node.parentId, vp.prevSiblingId ?? null);
}

/**
 * Move `nodeId` down among its siblings. If a visible sibling sits below it,
 * swap with that sibling. Otherwise (it is the last visible child) reparent
 * into the parent's next sibling as its first child.
 *
 * Returns true if a move happened.
 */
export function moveDown(
  index: TreeIndex,
  nodeId: string,
  opts: MoveOpts = {},
): boolean {
  const isVisible = opts.isVisible ?? (() => true);
  const node = index.byId.get(nodeId);
  if (!node) return false;

  const siblings = childrenOf(index, node.parentId);
  const i = siblings.findIndex((n) => n.id === nodeId);
  if (i === -1) return false;

  // Nearest visible sibling below, skipping hidden completed ones.
  let k = -1;
  for (let j = i + 1; j < siblings.length; j++) {
    if (isVisible(siblings[j]!)) {
      k = j;
      break;
    }
  }

  if (k === -1) {
    return reparentIntoParentNextSibling(
      index,
      node,
      opts.rootId ?? null,
      opts.resolveMirror ?? false,
    );
  }

  // Swap via moveNode: land immediately after the nearest visible sibling below.
  const vn = siblings[k]!;
  return moveNode(index, nodeId, node.parentId, vn.id);
}

/** Move a selected sibling run one step, carrying subtrees and preserving order.
 * The leading edge uses the single-node boundary behavior; the remaining roots
 * follow into its destination. Wrap in runStructural for one write and undo. */
export function reorderManyNodes(
  rootIds: readonly string[],
  direction: "up" | "down",
  opts: MoveOpts = {},
): boolean {
  const ids = direction === "up" ? [...rootIds] : [...rootIds].reverse();
  const edgeId = ids[0];
  if (!edgeId) return false;
  const start = buildTreeIndex(getLiveNodes());
  const edge = start.byId.get(edgeId);
  if (!edge) return false;
  // A mirror uncle/aunt can resolve inside another selected root. Check the
  // whole run before moving its edge, or the cycle guard would split the run.
  if (opts.resolveMirror && edge.parentId && rootIds.length > 1) {
    const visible = childrenOf(start, edge.parentId).filter(
      opts.isVisible ?? (() => true),
    );
    const boundary = direction === "up" ? visible[0] : visible.at(-1);
    const parent = start.byId.get(edge.parentId)!;
    const peers = childrenOf(start, parent.parentId);
    const position = peers.findIndex((node) => node.id === parent.id);
    const target = peers[position + (direction === "up" ? -1 : 1)];
    if (boundary?.id === edgeId && target?.mirrorOf) {
      const selected = new Set(rootIds);
      let cursor: string | null = trueSourceOf(start, target.id);
      while (cursor) {
        if (selected.has(cursor)) return false;
        cursor = start.byId.get(cursor)?.parentId ?? null;
      }
    }
  }
  const move = direction === "up" ? moveUp : moveDown;
  if (!move(start, edgeId, opts)) return false;

  let neighborId = edgeId;
  for (const id of ids.slice(1)) {
    // Each move relinks siblings, so never reuse the pre-move index.
    const index = buildTreeIndex(getLiveNodes());
    const neighbor = index.byId.get(neighborId)!;
    moveNode(
      index,
      id,
      neighbor.parentId,
      direction === "up" ? neighborId : neighbor.prevSiblingId,
    );
    neighborId = id;
  }
  return true;
}

/**
 * Move a contiguous sibling run (one node, or a node selection's roots in
 * order) to the first or last position under its CURRENT parent, keeping the
 * run's order. Edges are the stored sibling list, including filtered or hidden
 * siblings, and the run never leaves its parent. Returns whether anything moved,
 * so a move already at its edge adds no undo step. Rebuilds the index between
 * moves; wrap in `runStructural` so the run lands as one batch.
 */
export function moveNodesToEdge(
  rootIds: readonly string[],
  edge: "top" | "bottom",
): boolean {
  const start = buildTreeIndex(getLiveNodes());
  const first = rootIds[0] ? start.byId.get(rootIds[0]) : undefined;
  if (!first) return false;
  const parentId = first.parentId;
  const selected = new Set(rootIds);
  let after =
    edge === "top"
      ? null
      : (childrenOf(start, parentId)
          .filter((n) => !selected.has(n.id))
          .at(-1)?.id ?? null);
  let moved = false;
  for (const id of rootIds) {
    if (moveNode(buildTreeIndex(getLiveNodes()), id, parentId, after))
      moved = true;
    after = id;
  }
  return moved;
}

/**
 * Move `nodeId` to be a child of `newParentId`, positioned immediately after
 * `afterSiblingId` (or as the first child when `afterSiblingId` is null). This
 * is the fused move that drag-and-drop performs: it changes parent AND sibling
 * order in one shot, unlike the keyboard moves which only ever do one.
 *
 * Returns true if a real move happened. No-ops (and returns false) when the
 * target is the node's current position, or when the move would create a cycle
 * (dropping a node into its own subtree).
 *
 * Like every mutation here it reads sibling order from the pre-mutation `index`
 * and relinks the `prevSiblingId` chain: detach the node (its old next sibling
 * inherits its old prev), then splice it in (the node that followed the new
 * slot now follows the node).
 */
export function moveNode(
  index: TreeIndex,
  nodeId: string,
  newParentId: string | null,
  afterSiblingId: string | null,
  expandIds: readonly string[] = [],
): boolean {
  const node = index.byId.get(nodeId);
  if (!node) return false;
  if (
    (node.parentId && isNodeLocked(index, node.parentId)) ||
    (newParentId && isNodeLocked(index, newParentId))
  )
    return false;
  // Can't land after yourself, and can't become your own parent.
  if (afterSiblingId === nodeId || newParentId === nodeId) return false;

  // Cycle guard: walk up from the target parent; bail if we reach the node.
  // Dropping a branch inside itself would orphan it.
  if (newParentId !== null) {
    let cursor: Node | undefined = index.byId.get(newParentId);
    let guard = index.byId.size + 1;
    while (cursor && guard-- > 0) {
      if (cursor.id === nodeId) return false;
      cursor = cursor.parentId ? index.byId.get(cursor.parentId) : undefined;
    }
  }

  // Already exactly here? Nothing to do (same parent, same predecessor).
  if (
    newParentId === node.parentId &&
    (afterSiblingId ?? null) === (node.prevSiblingId ?? null) &&
    expandIds.length === 0
  ) {
    return false;
  }

  for (const expandId of expandIds) {
    update(expandId, { collapsed: false });
  }

  // Same-spot with only expands (edge move that lands where we already are but
  // still needed to open the uncle) — already handled above when expandIds
  // empty; with expands and same spot, skip chain surgery.
  if (
    newParentId === node.parentId &&
    (afterSiblingId ?? null) === (node.prevSiblingId ?? null)
  ) {
    return expandIds.length > 0;
  }

  // The node currently following us under the OLD parent inherits our old prev.
  const oldSiblings = childrenOf(index, node.parentId);
  const oi = oldSiblings.findIndex((n) => n.id === nodeId);
  const oldNext =
    oi !== -1 && oi + 1 < oldSiblings.length ? oldSiblings[oi + 1]! : null;

  // The node that will follow us under the NEW parent: the one after
  // `afterSiblingId`, or the current head when we're becoming the first child.
  const newSiblings = childrenOf(index, newParentId);
  let newNext: Node | null = null;
  if (afterSiblingId === null) {
    newNext = newSiblings[0] ?? null;
  } else {
    const ni = newSiblings.findIndex((n) => n.id === afterSiblingId);
    newNext =
      ni !== -1 && ni + 1 < newSiblings.length ? newSiblings[ni + 1]! : null;
  }

  // Detach, then re-splice. Reads above are all from the pre-mutation index, so
  // publish the complete chain together instead of copying the whole tree's
  // Maps and sorting siblings once per pointer. The surrounding structural
  // transaction still owns persistence, echo holding, and rollback.
  const ids = new Set([nodeId]);
  if (oldNext) ids.add(oldNext.id);
  if (newNext && newNext.id !== nodeId) ids.add(newNext.id);
  nodesCollection.update([...ids], (drafts) => {
    for (const draft of drafts) {
      if (draft.id === oldNext?.id) draft.prevSiblingId = node.prevSiblingId;
      if (draft.id === nodeId) {
        draft.parentId = newParentId;
        draft.prevSiblingId = afterSiblingId;
      } else if (draft.id === newNext?.id) {
        draft.prevSiblingId = nodeId;
      }
      draft.updatedAt = now();
    }
  });
  return true;
}

/**
 * Move several nodes to be the last children of `targetId`, in the given order
 * (node multi-selection's Move + daily's Send to Today). Returns how
 * many actually moved.
 *
 * Each node is appended after the previously-moved one, so the run keeps its
 * relative order under the target. The index is REBUILT from the live collection
 * before each `moveNode` (the prior move already applied optimistically to
 * `nodesCollection`), so sibling-chain relinks read accurate state -- looping
 * `moveNode` over a stale snapshot would tear the chain when the moved nodes
 * were siblings of each other. Wrap the whole call in `runStructural` so the N
 * moves land as ONE atomic batch.
 */
export function moveManyNodes(targetId: string | null, ids: string[]): number {
  if (ids.length === 0) return 0;

  let moved = 0;
  // `after` walks forward: start at the target's current last child, then each
  // successful move becomes the predecessor of the next.
  const firstSiblings = childrenOf(buildTreeIndex(getLiveNodes()), targetId);
  let after: string | null = firstSiblings.length
    ? firstSiblings[firstSiblings.length - 1]!.id
    : null;
  for (const id of ids) {
    const index = buildTreeIndex(getLiveNodes());
    if (moveNode(index, id, targetId, after)) {
      moved++;
      after = id;
    }
  }
  return moved;
}

/**
 * Indent a contiguous sibling run (node multi-selection's Tab): move
 * every selected root to become the last children of the run's PREVIOUS sibling,
 * preserving order. No-op (returns 0) when the run is already the first child of
 * its parent (no previous sibling to indent under). The new parent is expanded if
 * collapsed so the indented run stays visible (mirrors single-node `indent`).
 * Reuses `moveManyNodes`, so it's the same rebuild-between-moves batch; wrap the
 * whole call in `runStructural` so it lands as ONE atomic frame.
 */
export function indentManyNodes(
  rootIds: string[],
  resolveMirror = false,
): number {
  if (rootIds.length === 0) return 0;

  const index = buildTreeIndex(getLiveNodes());
  // The run is contiguous, so the first root's prev sibling sits OUTSIDE it --
  // the node everything indents under. Absent => first child => can't indent.
  const targetId = index.byId.get(rootIds[0]!)?.prevSiblingId;
  if (!targetId) return 0;
  if (index.byId.get(targetId)?.collapsed)
    update(targetId, { collapsed: false });
  // a mirror target parents the run into its SOURCE (matches single
  // `indent`). Off-flag it's the id itself; the collapse-expand above still
  // targets the visible instance.
  const target = resolveMirror ? trueSourceOf(index, targetId) : targetId;
  // If the mirror target resolves INTO the selected run (its prev sibling is a
  // mirror of a selected root or one of their descendants), `moveManyNodes` would
  // skip the cyclic node via `moveNode`'s guard and silently split the run. Abort
  // the whole indent instead (a no-op). Only reachable under mirror resolution.
  if (resolveMirror && target !== targetId) {
    const selected = new Set(rootIds);
    let cursor: string | null = target;
    let guard = index.byId.size + 1;
    while (cursor && guard-- > 0) {
      if (selected.has(cursor)) return 0;
      cursor = index.byId.get(cursor)?.parentId ?? null;
    }
  }
  return moveManyNodes(target, rootIds);
}

/**
 * Outdent a contiguous sibling run (node multi-selection's Shift+Tab):
 * move every selected root up one level, landing them immediately after their
 * former shared parent, in order. No-op (returns 0) when the run is already
 * top-level. The zoom-root boundary is the CALLER's guard (it owns view state),
 * mirroring single-node `onOutdent`. Like `moveManyNodes` it rebuilds the index
 * between moves so the sibling chain stays intact -- looping over a stale snapshot
 * would land later roots before earlier ones (each lands "right after the parent",
 * displacing the prior). Wrap in `runStructural`.
 */
export function outdentManyNodes(rootIds: string[]): number {
  if (rootIds.length === 0) return 0;

  const start = buildTreeIndex(getLiveNodes());
  const oldParentId = start.byId.get(rootIds[0]!)?.parentId;
  if (!oldParentId) return 0; // already top-level -> can't outdent
  const newParentId = start.byId.get(oldParentId)?.parentId ?? null;
  let moved = 0;
  // `after` walks forward from the old parent: each root lands right after the
  // previously-moved one, so the run keeps its order at the new level.
  let after: string = oldParentId;
  for (const id of rootIds) {
    const index = buildTreeIndex(getLiveNodes());
    if (moveNode(index, id, newParentId, after)) {
      moved++;
      after = id;
    }
  }
  return moved;
}

/**
 * Delete a node. Children are deleted recursively (Workflowy behavior:
 * deleting a parent deletes its subtree). Returns the id to focus
 * afterwards: the next sibling if any, else the previous sibling, else
 * the parent.
 */
export function removeNode(index: TreeIndex, nodeId: string): string | null {
  const node = index.byId.get(nodeId);
  if (!node) return null;

  // Determine focus target before mutating.
  const siblings = childrenOf(index, node.parentId);
  const i = siblings.findIndex((n) => n.id === nodeId);
  let focusId: string | null = null;
  if (i !== -1 && i + 1 < siblings.length) {
    focusId = siblings[i + 1]!.id;
  } else if (i > 0) {
    focusId = siblings[i - 1]!.id;
  } else {
    focusId = node.parentId;
  }

  // Collect subtree ids (depth-first).
  const toDelete: string[] = [];
  const stack = [nodeId];
  while (stack.length) {
    const id = stack.pop()!;
    toDelete.push(id);
    const kids = childrenOf(index, id);
    for (const k of kids) stack.push(k.id);
  }

  // Relink the follower of the last-deleted-in-chain. For the deleted node
  // itself, its old next sibling needs to point at node.prevSiblingId.
  if (i !== -1 && i + 1 < siblings.length) {
    const nextSibling = siblings[i + 1]!;
    update(nextSibling.id, { prevSiblingId: node.prevSiblingId });
  }

  for (const id of toDelete) nodesCollection.delete(id);

  // focusId may have been deleted if it was in the subtree (it isn't, by
  // construction: focus is a sibling or ancestor), so it's safe.
  return focusId;
}

/**
 * Delete several nodes and their subtrees (node multi-selection's Delete).
 * The index is REBUILT from the live collection before each
 * `removeNode`, so the sibling-chain relink reads accurate state: deleting a run
 * of contiguous siblings off ONE stale snapshot would dangle the chain (each
 * delete repoints the follower to the just-deleted node's prev). Order-agnostic
 * with the rebuild. Wrap in `runStructural` so the whole set is one atomic batch.
 * Focus handling is the caller's (computed before deletion).
 */
export function removeManyNodes(ids: string[]): void {
  if (ids.length === 0) return;

  for (const id of ids) {
    removeNode(buildTreeIndex(getLiveNodes()), id);
  }
}

export function setText(nodeId: string, text: string, onRollback?: () => void) {
  const transaction = update(nodeId, { text });
  if (onRollback) void transaction.isPersisted.promise.catch(onRollback);
}

export function toggleCompleted(nodeId: string, completed: boolean) {
  update(nodeId, { completed });
}

/**
 * Make a bullet a task (gains a checkbox) or a plain bullet. `isTask` is
 * purely a display choice and is independent of `completed`: a plain bullet
 * keeps whatever done-status it had.
 *
 * Clearing `kind` is the ONE half of the kind exclusivity invariant this funnel
 * owns: bullet | task | paragraph | Embed are mutually exclusive, and the
 * two-field encoding cannot say so, so every make-it-a-task gesture (`/todo`,
 * the `[]` autoformat) and every back-to-a-plain-bullet gesture (`/bullet`,
 * Backspace on the checkbox) writes both fields in one PATCH. Redundant on a
 * node that was already `kind: null` — and that's the point: it can't be
 * forgotten at a call site.
 */
export function setIsTask(nodeId: string, isTask: boolean) {
  update(nodeId, { isTask, kind: null });
}

/**
 * Make a node a paragraph, an Embed, or, with `null`, a plain bullet.
 * These kinds are never tasks, so this clears `isTask`.
 *
 * A FIELD edit, like `setIsTask` — one PATCH, already atomic. Never
 * wrap it in `runStructural`.
 */
export function setKind(nodeId: string, kind: NodeKind, text?: string) {
  const patch = { kind, isTask: false };
  update(nodeId, text === undefined ? patch : { ...patch, text });
}

export function toggleCollapsed(nodeId: string, collapsed: boolean) {
  update(nodeId, { collapsed });
}

/**
 * Pin or unpin a node as a bookmark. Stores the moment it was pinned (the
 * bookmarks list sorts by it) or `null` to unpin.
 */
export function toggleBookmark(nodeId: string, bookmarked: boolean) {
  update(nodeId, { bookmarkedAt: bookmarked ? now() : null });
}

/** Store direct owner lock intent. Effective descendant/mirror state is derived
 * by the tree index; callers resolve mirrors to their true source first. */
export function setLocked(nodeId: string, locked: boolean) {
  update(nodeId, { locked });
}
