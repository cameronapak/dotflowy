import type { Node, ChangeOp } from "../src/data/wire-schema";

import { embedUrl } from "../src/data/embed-url";
import { chainDisagreements, orderSiblings } from "../src/data/sibling-chain";
import { redactSpoilers } from "../src/data/spoiler";
import { validateLockedWrite } from "./lock-policy";

// A submitted editor diff is untrusted even when its tool is app-only.
// Validate the resulting graph before committing against the same sequence.
export function planEditorChanges(
  nodes: Node[],
  changes: readonly ChangeOp[],
  now: number,
  origin: string,
): ChangeOp[] | Error {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const touched = new Set<string>();
  const ops: ChangeOp[] = [];
  for (const op of changes) {
    const id = op.op === "delete" ? op.key : op.value.id;
    const old = byId.get(id);
    if (
      !id ||
      id === "__root__" ||
      touched.has(id) ||
      Boolean(old) !== (op.op !== "insert")
    )
      return Error("Invalid or repeated node ID.");
    touched.add(id);
    if (op.op === "delete") {
      byId.delete(id);
      ops.push(op);
      continue;
    }
    const n = op.value;
    if (
      !old &&
      !/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|n_[a-z0-9]+_[a-z0-9]+)$/i.test(
        id,
      )
    )
      return Error("Invalid new ID.");
    if (n.locked !== (old?.locked ?? false))
      return Error("Change locks in Dotflowy.");
    if (old && n.mirrorOf !== old.mirrorOf)
      return Error("Cannot change a mirror source.");
    if (n.kind && n.isTask) return Error("Conflicting node kinds.");
    let text = n.text;
    if (old && redactSpoilers(old.text) !== old.text) {
      if (text !== redactSpoilers(old.text))
        return Error("Edit hidden text in Dotflowy.");
      text = old.text;
    }
    if (n.kind === "embed" && !embedUrl(text))
      return Error("Invalid embed URL.");
    const value = {
      ...n,
      text,
      origin: old ? old.origin : origin,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    byId.set(id, value);
    ops.push({ op: op.op, value });
  }
  const groups = new Map<string | null, Node[]>();
  const checked = new Set<string>();
  for (const n of byId.values()) {
    if (n.mirrorOf !== null && byId.get(n.mirrorOf)?.mirrorOf !== null)
      return Error("Missing or nested mirror source.");
    const siblings = groups.get(n.parentId) ?? [];
    siblings.push(n);
    groups.set(n.parentId, siblings);
    const path = new Set<string>();
    let current = n;
    while (!checked.has(current.id)) {
      if (path.has(current.id)) return Error("A node cannot contain itself.");
      path.add(current.id);
      if (current.parentId === null) break;
      const parent = byId.get(current.parentId);
      if (!parent || parent.mirrorOf !== null)
        return Error("Missing or invalid parent.");
      current = parent;
    }
    for (const key of path) checked.add(key);
  }
  for (const group of groups.values())
    if (chainDisagreements(orderSiblings(group)).length)
      return Error("Invalid sibling order.");
  const violation = validateLockedWrite(nodes, ops);
  return violation ? Error(violation.reason) : ops;
}
