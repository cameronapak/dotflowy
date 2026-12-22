import { Schema } from "effect";

import { chainDisagreements } from "../src/data/sibling-chain";
import { childrenOf, createNode } from "../src/data/tree";
import {
  NodeSchema,
  type OfflineActionSchema,
  type ChangeOp,
  type Node,
} from "../src/data/wire-schema";
import {
  buildTreeIndex,
  planAddNode,
  planReparent,
  planUpdateNode,
  rebaseSplit,
} from "./outline-ops";

export type OfflineAction = typeof OfflineActionSchema.Type;
type Move = Extract<OfflineAction, { kind: "move" }>;
type Reorder = Extract<OfflineAction, { kind: "reorder" }>;
type Insert = Extract<OfflineAction, { kind: "create" | "split" }>;

// Both the device and the Worker must check the same identities, including
// the old location of a move and the reserved ID of a new bullet.
export function actionTargets(action: OfflineAction) {
  const ids = [action.nodeId];
  if (action.kind !== "complete" && action.parentId !== null)
    ids.push(action.parentId);
  if (action.kind === "move" && action.fromParentId !== null)
    ids.push(action.fromParentId);
  if (action.kind === "reorder") {
    if (action.fromPrevSiblingId !== null) ids.push(action.fromPrevSiblingId);
    if (action.prevSiblingId !== null) ids.push(action.prevSiblingId);
  }
  if (action.kind === "create" && action.slot) {
    if (action.slot.prevSiblingId !== null) ids.push(action.slot.prevSiblingId);
    ids.push(action.slot.followerId);
  }
  if (action.kind === "split") {
    ids.push(action.sourceId);
    if (action.followerId !== null) ids.push(action.followerId);
  }
  return ids;
}

// Match moveNode's ordered update: moved row, old follower, new follower.
// In an adjacent swap either row could explain the final order; only the
// first mutation identifies the bullet the user actually moved.
function reorderRows(
  node: Node,
  siblings: readonly Node[],
  prevSiblingId: string | null,
) {
  const rows = [{ ...node, prevSiblingId }];
  const oldNext = siblings.find((n) => n.prevSiblingId === node.id);
  const newNext = siblings.find((n) => n.prevSiblingId === prevSiblingId);
  if (oldNext) rows.push({ ...oldNext, prevSiblingId: node.prevSiblingId });
  if (newNext) rows.push({ ...newNext, prevSiblingId: node.id });
  return rows;
}

const isNode = Schema.is(NodeSchema);
const sameNode = Schema.toEquivalence(NodeSchema);

function ordinarySource(node: Node) {
  return !node.isTask && !node.completed && node.kind === null;
}

// insertSibling inserts then relinks the old follower. splitNode finishes
// with a text update to the predecessor, even when there was no follower.
export function recognizeDisconnectedInsert(
  ops: readonly ChangeOp[],
  originals: readonly (Partial<Node> | undefined)[],
): Insert | null {
  const [insert, second] = ops;
  const original = originals[1];
  if (
    insert?.op !== "insert" ||
    second?.op !== "update" ||
    ops.length > 3 ||
    originals.length !== ops.length ||
    Object.keys(originals[0] ?? {}).length ||
    !isNode(original) ||
    original.locked ||
    original.mirrorOf !== null
  )
    return null;
  const { id, parentId, prevSiblingId, text, createdAt, updatedAt } =
    insert.value;
  if (
    id === prevSiblingId ||
    id === original.id ||
    original.parentId !== parentId ||
    !sameNode(
      createNode({ id, parentId, prevSiblingId, text, createdAt, updatedAt }),
      insert.value,
    )
  )
    return null;

  const follower = original.id === prevSiblingId ? null : original;
  if (follower) {
    // rebaseSplit tolerates a peer rename during delivery. At capture the
    // follower must be a pure relink or we'd silently discard a local edit.
    if (
      follower.prevSiblingId !== prevSiblingId ||
      !sameNode(
        { ...follower, prevSiblingId: id, updatedAt: second.value.updatedAt },
        second.value,
      )
    )
      return null;
    if (ops.length === 2)
      return {
        kind: "create",
        nodeId: id,
        parentId,
        text,
        slot: { prevSiblingId, followerId: follower.id },
      };
  }

  const source = originals.at(-1);
  const left = ops.at(-1);
  if (
    !isNode(source) ||
    source.locked ||
    !ordinarySource(source) ||
    left?.op !== "update" ||
    !rebaseSplit(follower ? [follower, source] : [source], ops)
  )
    return null;
  return {
    kind: "split",
    nodeId: id,
    sourceId: source.id,
    parentId,
    followerId: follower?.id ?? null,
    leftText: left.value.text,
    text,
  };
}

// A cross-list append never updates a destination follower. The only other
// row moveNode can touch is the old follower inheriting the old predecessor.
export function recognizeDisconnectedMove(
  ops: readonly ChangeOp[],
  originals: readonly (Partial<Node> | undefined)[],
): Move | null {
  const [first, second] = ops;
  const [node, follower] = originals;
  if (
    first?.op !== "update" ||
    ops.length > 2 ||
    originals.length !== ops.length ||
    !isNode(node) ||
    node.locked ||
    node.mirrorOf !== null
  )
    return null;
  const { parentId, prevSiblingId, updatedAt } = first.value;
  if (
    parentId === node.parentId ||
    parentId === node.id ||
    node.prevSiblingId === node.id ||
    prevSiblingId === node.id ||
    (prevSiblingId !== null &&
      (prevSiblingId === parentId || prevSiblingId === node.prevSiblingId)) ||
    !sameNode({ ...node, parentId, prevSiblingId, updatedAt }, first.value)
  )
    return null;
  if (
    ops.length === 2 &&
    (second?.op !== "update" ||
      !isNode(follower) ||
      follower.locked ||
      follower.mirrorOf !== null ||
      follower.id === node.id ||
      follower.id === node.prevSiblingId ||
      follower.id === prevSiblingId ||
      follower.parentId !== node.parentId ||
      follower.prevSiblingId !== node.id ||
      !sameNode(
        {
          ...follower,
          prevSiblingId: node.prevSiblingId,
          updatedAt: second.value.updatedAt,
        },
        second.value,
      ))
  )
    return null;
  return {
    kind: "move",
    nodeId: node.id,
    fromParentId: node.parentId,
    parentId,
  };
}

export function recognizeDisconnectedReorder(
  ops: readonly ChangeOp[],
  originals: readonly (Partial<Node> | undefined)[],
): Reorder | null {
  const first = ops[0];
  if (
    first?.op !== "update" ||
    ops.length < 2 ||
    ops.length > 3 ||
    originals.length !== ops.length ||
    !originals.every(isNode)
  )
    return null;
  const node = originals[0];
  const { prevSiblingId } = first.value;
  if (
    !node ||
    node.prevSiblingId === prevSiblingId ||
    node.id === prevSiblingId ||
    // Moving to the head must repoint the previous head, even from the tail.
    (prevSiblingId === null &&
      !originals.some((n) => n.prevSiblingId === null)) ||
    new Set(originals.map((n) => n.id)).size !== originals.length ||
    originals.some(
      (n) =>
        n.parentId !== node.parentId ||
        n.locked ||
        n.mirrorOf !== null ||
        n.prevSiblingId === n.id ||
        (n.prevSiblingId === node.id && n.id === node.prevSiblingId),
    )
  )
    return null;
  const rows = reorderRows(node, originals, prevSiblingId);
  if (
    rows.length !== ops.length ||
    !rows.every((row, i) => {
      const op = ops[i];
      return (
        op?.op === "update" &&
        sameNode({ ...row, updatedAt: op.value.updatedAt }, op.value)
      );
    })
  )
    return null;
  return {
    kind: "reorder",
    nodeId: node.id,
    parentId: node.parentId,
    fromPrevSiblingId: node.prevSiblingId,
    prevSiblingId,
  };
}

/** Replan against the live snapshot after checking receipts. Daily scaffold
 * identity lives in daily-index, not in a node's text or other fields. */
export function planOfflineAction(
  nodes: readonly Node[],
  action: OfflineAction,
  timestamp: number,
  protectedIds?: ReadonlySet<string>,
): ChangeOp[] | null {
  const index = buildTreeIndex([...nodes]);
  const { nodeId } = action;
  const node = index.byId.get(nodeId);
  if (protectedIds?.has(nodeId)) return null;

  if (action.kind === "complete") {
    if (
      !node?.isTask ||
      node.kind !== null ||
      node.mirrorOf !== null ||
      node.completed !== action.expectedCompleted ||
      node.completed === action.completed
    )
      return null;
    const plan = planUpdateNode(index, {
      nodeId,
      changes: { completed: action.completed },
      timestamp,
    });
    return "ops" in plan ? plan.ops : null;
  }

  // Never silently redirect a mirror parent or use the display order's
  // fallback for a broken sibling chain as an insertion anchor.
  const validList = (id: string | null) =>
    (id === null ||
      (index.byId.get(id)?.mirrorOf === null && !protectedIds?.has(id))) &&
    chainDisagreements(childrenOf(index, id)).length === 0;
  const { parentId } = action;
  if (!validList(parentId)) return null;
  const validAnchor = (id: string | null) => {
    if (id === null) return true;
    const anchor = index.byId.get(id);
    return (
      anchor?.parentId === parentId &&
      anchor.mirrorOf === null &&
      !index.lockedContentIds.has(id) &&
      !protectedIds?.has(id)
    );
  };

  if (action.kind === "create" || action.kind === "split") {
    if (node) return null;
    const slot =
      action.kind === "split"
        ? { prevSiblingId: action.sourceId, followerId: action.followerId }
        : action.slot;
    if (!slot) {
      // Plain appends leave lock refusal (423) to the Worker's batch check.
      const plan = planAddNode(index, {
        id: nodeId,
        parentId,
        text: action.text,
        position: "last",
        isTask: false,
        timestamp,
      });
      return "ops" in plan ? plan.ops : null;
    }

    const { prevSiblingId, followerId } = slot;
    if (!validAnchor(prevSiblingId) || !validAnchor(followerId)) return null;
    const follower = childrenOf(index, parentId).find(
      (n) => n.prevSiblingId === prevSiblingId,
    );
    if ((follower?.id ?? null) !== followerId) return null;
    const ops: ChangeOp[] = [
      {
        op: "insert",
        value: createNode({
          id: nodeId,
          parentId,
          prevSiblingId,
          text: action.text,
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      },
    ];
    if (follower)
      ops.push({
        op: "update",
        value: { ...follower, prevSiblingId: nodeId, updatedAt: timestamp },
      });
    if (action.kind === "split") {
      const source = index.byId.get(action.sourceId);
      if (
        !source ||
        !ordinarySource(source) ||
        source.text !== action.leftText + action.text
      )
        return null;
      ops.push({
        op: "update",
        value: { ...source, text: action.leftText, updatedAt: timestamp },
      });
    }
    return ops;
  }

  if (!node) return null;
  if (action.kind === "reorder") {
    const { fromPrevSiblingId, prevSiblingId } = action;
    if (
      node.parentId !== parentId ||
      node.prevSiblingId !== fromPrevSiblingId ||
      prevSiblingId === fromPrevSiblingId ||
      prevSiblingId === nodeId ||
      !validAnchor(fromPrevSiblingId) ||
      !validAnchor(prevSiblingId)
    )
      return null;
  } else if (
    node.parentId !== action.fromParentId ||
    node.parentId === parentId ||
    !validList(node.parentId)
  )
    return null;

  // planReparent checks physical ancestry, but a nested mirror could also
  // point back into the destination and introduce a display cycle.
  const stack = [node];
  const seen = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (
      current.mirrorOf !== null ||
      protectedIds?.has(current.id) ||
      seen.has(current.id)
    )
      return null;
    seen.add(current.id);
    for (const child of childrenOf(index, current.id)) stack.push(child);
  }
  if (action.kind === "reorder") {
    const rows = reorderRows(
      node,
      childrenOf(index, parentId),
      action.prevSiblingId,
    );
    if (
      rows.some(
        (row) =>
          protectedIds?.has(row.id) ||
          row.mirrorOf !== null ||
          index.lockedContentIds.has(row.id),
      )
    )
      return null;
    return rows.map((row) => ({
      op: "update",
      value: { ...row, updatedAt: timestamp },
    }));
  }
  const plan = planReparent(index, {
    nodeIds: [nodeId],
    newParentId: parentId,
    position: "last",
    timestamp,
  });
  return "ops" in plan && plan.ops.length ? plan.ops : null;
}
