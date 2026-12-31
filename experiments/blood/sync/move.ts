import { Schema } from "effect";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import type { Node } from "../../../src/data/wire-schema";

import { chainDisagreements } from "../../../src/data/sibling-chain";
import {
  buildTreeIndex,
  childrenOf,
  createMovePlan,
  createNode,
  isNodeLocked,
} from "../../../src/data/tree";
import { validateLockedWrite } from "../../../worker/lock-policy";
import {
  planOfflineAction,
  recognizeDisconnectedMove,
} from "../../../worker/offline-action";
import {
  planAddNode,
  planDeleteNode,
  planMirrorNode,
  planUpdateNode,
} from "../../../worker/outline-ops";

const module = await WebAssembly.compile(
  await Bun.file(`${import.meta.dir}/../web/editor.wasm`).arrayBuffer(),
);

const MoveSwap = Schema.Struct({
  kind: Schema.tag("move"),
  id: Schema.NonEmptyString,
  to: Schema.NullOr(Schema.NonEmptyString),
  before: Schema.NonEmptyString,
});

const MoveAppend = Schema.Struct({
  kind: Schema.tag("move"),
  id: Schema.NonEmptyString,
  to: Schema.NonEmptyString,
  before: Schema.Null,
});

export const MoveBefore = Schema.Union([MoveSwap, MoveAppend]);

export const Complete = Schema.Struct({
  kind: Schema.tag("complete"),
  id: Schema.NonEmptyString,
  completed: Schema.Boolean,
});

export const Insert = Schema.Struct({
  kind: Schema.tag("insert"),
  id: Schema.String.check(Schema.isUUID(4), Schema.isLowercased()),
  parentId: Schema.NonEmptyString,
  text: Schema.NonEmptyString.check(Schema.isMaxLength(16_384)),
  createdAt: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
});

export const Split = Schema.Struct({
  kind: Schema.tag("split"),
  id: Insert.fields.id,
  sourceId: Schema.NonEmptyString,
  leftText: Schema.String.check(Schema.isMaxLength(16_384)),
  text: Schema.String.check(Schema.isMaxLength(16_384)),
  createdAt: Insert.fields.createdAt,
  // Linked Return at the end of an expanded plain parent inserts a first
  // child instead of a sibling. Absent means the sibling shape.
  firstChild: Schema.optionalKey(Schema.Literal(true)),
});

export const Mirror = Schema.Struct({
  kind: Schema.tag("mirror"),
  id: Insert.fields.id,
  sourceId: Schema.NonEmptyString,
  parentId: Schema.NullOr(Insert.fields.parentId),
  createdAt: Insert.fields.createdAt,
});

export const RemoveMirror = Schema.Struct({
  kind: Schema.tag("removeMirror"),
  id: Schema.NonEmptyString,
  sourceId: Mirror.fields.sourceId,
});

// Open an independent book on each read. Never keep an occurrence key across
// imports: only the original string IDs belong in a stored action.
export function blood(
  nodes: readonly Node[],
  move?:
    | { id: string; to: string | null }
    | typeof MoveBefore.Type
    | { kind: "outdent"; id: string }
    | typeof Complete.Type
    | typeof Mirror.Type
    | typeof RemoveMirror.Type
    | typeof Insert.Type
    | typeof Split.Type,
) {
  // SAFETY: the compiled editor exports the move and account ABI called below.
  const w = new WebAssembly.Instance(module).exports as {
    memory: WebAssembly.Memory;
    __wasm_call_ctors(): void;
    blood_alloc(bytes: number, align: number): number;
    blood_free(p: number, bytes: number): void;
    blood_ios_from_json(p: number, bytes: number): bigint;
    blood_ios_to_json(h: bigint, p: number, cap: number): number;
    blood_ios_drop_book(h: bigint): number;
    blood_ios_index(h: bigint, p: number, words: number): number;
    blood_ios_row(
      h: bigint,
      i: number,
      visible: number,
      p: number,
      cap: number,
      q: number,
      words: number,
    ): number;
    blood_ios_mirror_source(h: bigint, key: number): number;
    blood_ios_delete(
      h: bigint,
      key: number,
      root: number,
      commit: number,
      pos: number,
      words: number,
    ): number;
    blood_ios_trash_count(h: bigint): number;
    blood_ios_mirror(
      h: bigint,
      source: number,
      parent: number,
      uuid: number,
      bytes: number,
      stamp: bigint,
    ): number;
    blood_ios_edit(
      h: bigint,
      key: number,
      action: number,
      text: number,
      units: number,
      pos: number,
      words: number,
    ): number;
    blood_ios_can_insert(h: bigint, key: number, place: number): number;
    blood_ios_account_capture(
      h: bigint,
      parent: number,
      text: number,
      units: number,
      uuid: number,
      bytes: number,
      stamp: bigint,
    ): number;
    blood_ios_physical_id(
      h: bigint,
      key: number,
      p: number,
      cap: number,
    ): number;
    blood_ios_nest(
      h: bigint,
      key: number,
      root: number,
      action: number,
      commit: number,
      pos: number,
      words: number,
    ): number;
    blood_ios_linked_nest(
      h: bigint,
      key: number,
      root: number,
      action: number,
      pos: number,
      words: number,
    ): number;
    blood_ios_move(
      h: bigint,
      first: number,
      last: number,
      target: number,
      place: number,
    ): number;
    blood_ios_return(
      h: bigint,
      key: number,
      action: number,
      uuid: number,
      bytes: number,
      stamp: bigint,
      pos: number,
      words: number,
    ): number;
  };
  w.__wasm_call_ctors();
  const input = Buffer.from(JSON.stringify(nodes));
  const cap = 64 * 1024; // Only small synthetic books in this probe.
  const p = w.blood_alloc(cap + 20, 16);
  assert(p);
  const bytes = () => Buffer.from(w.memory.buffer, p, cap);
  bytes().set(input);
  const h = w.blood_ios_from_json(p, input.length);
  assert(h);

  function inspect(rows: readonly Node[]) {
    const tree = buildTreeIndex([...rows]);
    const keys = new Map<string, number>();
    function walk(parent: string | null, depth: number) {
      for (const row of childrenOf(tree, parent)) {
        const key = w.blood_ios_row(h, keys.size, 0, p, cap / 2, p + cap, 5);
        assert(key && !keys.has(row.id));
        const info = new DataView(w.memory.buffer, p + cap, 20);
        const text = bytes().toString(
          "utf16le",
          0,
          info.getUint32(0, true) * 2,
        );
        assert.equal(info.getUint32(4, true), depth);
        assert.equal(text, tree.byId.get(row.mirrorOf ?? row.id)?.text, row.id);
        const len = w.blood_ios_physical_id(h, key, p, cap);
        assert(len > 0 && len <= cap);
        assert.equal(bytes().toString("utf8", 0, len), row.id);
        keys.set(row.id, key);
        walk(row.id, depth + 1);
      }
    }
    walk(null, 0);
    assert.equal(keys.size, rows.length);
    assert.equal(new Set(keys.values()).size, rows.length);
    assert.equal(w.blood_ios_index(h, 0, 0), rows.length);
    for (const row of rows) {
      if (row.mirrorOf !== null)
        assert.equal(
          w.blood_ios_mirror_source(h, keys.get(row.id)!),
          keys.get(row.mirrorOf),
        );
    }
    return keys;
  }

  try {
    const keys = inspect(nodes);
    if (!move) return;
    if ("kind" in move && move.kind === "split") {
      const source = keys.get(move.sourceId);
      assert(source, "Missing physical split source");
      assert(!keys.has(move.id));
      const uuid = Buffer.from(move.id);
      assert.equal(uuid.length, 36);
      bytes().set(uuid, 32768);
      new Uint32Array(w.memory.buffer, p + cap, 4).set([
        move.leftText.length,
        move.leftText.length,
        0,
        0,
      ]);
      const result = w.blood_ios_return(
        h,
        source,
        13,
        p + 32768,
        uuid.length,
        BigInt(move.createdAt),
        p + cap,
        4,
      );
      const n = w.blood_ios_to_json(h, p, cap);
      assert(n > 0 && n <= cap);
      const after: Node[] = JSON.parse(bytes().toString("utf8", 0, n));
      const afterKeys = inspect(after);
      const fresh = afterKeys.get(move.id);
      if (!result || fresh === undefined) {
        assert.deepEqual(after, nodes);
        assert.deepEqual(afterKeys, keys);
        return null;
      }
      for (const row of nodes)
        assert.equal(afterKeys.get(row.id), keys.get(row.id), row.id);
      assert(result === source || result === fresh);
      assert.equal(w.blood_ios_physical_id(h, fresh, p, cap), uuid.length);
      assert.equal(bytes().toString("utf8", 0, uuid.length), move.id);
      assert.equal(afterKeys.size, nodes.length + 1);
      return after;
    }
    const source = "parentId" in move ? undefined : keys.get(move.id);
    let result;
    if ("parentId" in move) {
      const parent = move.parentId === null ? 0 : keys.get(move.parentId);
      assert(parent !== undefined);
      const uuid = Buffer.from(move.id);
      assert.equal(uuid.length, 36);
      bytes().set(uuid, 32768);
      const identity = [
        p + 32768,
        uuid.length,
        BigInt(move.createdAt),
      ] as const;
      if (move.kind === "mirror") {
        const canonical = keys.get(move.sourceId);
        assert(canonical);
        result = w.blood_ios_mirror(h, canonical, parent, ...identity);
      } else {
        // Quick add includes the entire UTF-16 draft in the insert patch.
        assert(parent && move.text.length <= 16_384);
        assert.equal(w.blood_ios_can_insert(h, parent, 3), parent);
        bytes().set(Buffer.from(move.text, "utf16le"));
        result = w.blood_ios_account_capture(
          h,
          parent,
          p,
          move.text.length,
          ...identity,
        );
      }
      if (result) {
        assert(!keys.has(move.id) && ![...keys.values()].includes(result));
        assert.equal(w.blood_ios_physical_id(h, result, p, cap), uuid.length);
        assert.equal(bytes().toString("utf8", 0, uuid.length), move.id);
        keys.set(move.id, result);
      }
    } else if (!source) {
      throw new Error("Missing physical source");
    } else if ("before" in move) {
      if (move.before === null) {
        const target = keys.get(move.to);
        assert(target);
        // A journaled indent must still point at the previous sibling when
        // replayed. Never reinterpret a changed gap as a picker move.
        const pos = p + cap;
        new Uint32Array(w.memory.buffer, pos, 4).fill(0);
        const planned = w.blood_ios_linked_nest(h, source, 0, 4, pos, 4);
        const words = new Uint32Array(w.memory.buffer, pos, 4);
        result =
          planned === source && words[2] === target && words[3] === 0
            ? w.blood_ios_nest(h, source, 0, 4, 1, pos, 4)
            : 0;
      } else {
        const target = keys.get(move.before);
        assert(target);
        result = w.blood_ios_move(h, source, source, target, 1);
      }
    } else if ("to" in move) {
      const target = move.to === null ? 0 : keys.get(move.to);
      assert(target !== undefined);
      result = w.blood_ios_move(h, source, source, target, 3);
    } else if (move.kind === "removeMirror") {
      const canonical = keys.get(move.sourceId);
      assert(canonical && source !== canonical);
      assert.equal(w.blood_ios_mirror_source(h, source), canonical);
      new Uint32Array(w.memory.buffer, p + cap, 4).fill(0);
      // Trash returns a surviving focus key, never the removed occurrence.
      const focus = w.blood_ios_delete(h, source, 0, 0, p + cap, 4);
      result = focus && w.blood_ios_delete(h, source, 0, 1, p + cap, 4);
      assert.equal(result, focus);
      assert.equal(w.blood_ios_trash_count(h), result ? 1 : 0);
      if (result) {
        keys.delete(move.id);
        assert([...keys.values()].includes(result));
      }
    } else {
      new Uint32Array(w.memory.buffer, p + cap, 4).fill(0);
      result =
        move.kind === "complete"
          ? w.blood_ios_edit(h, source, 3, p, 0, p + cap, 4)
          : w.blood_ios_nest(h, source, 0, 5, 1, p + cap, 4);
    }
    const n = w.blood_ios_to_json(h, p, cap);
    assert(n > 0 && n <= cap);
    const after: Node[] = JSON.parse(bytes().toString("utf8", 0, n));
    assert.deepEqual(
      inspect(after),
      keys,
      "occurrence keys changed during edit",
    );
    if (!result) {
      assert.deepEqual(after, nodes);
      return null;
    }
    if (!("parentId" in move) && !("sourceId" in move))
      assert.equal(result, source);
    return after;
  } finally {
    w.blood_ios_drop_book(h);
    w.blood_free(p, cap + 20);
  }
}

// The stored offline action is task-only. For both kinds, require the exact
// Blood field delta and send a single sequence-guarded update, never a toggle.
export function complete(
  nodes: readonly Node[],
  command: typeof Complete.Type,
) {
  const { id, completed } = command;
  const tree = buildTreeIndex([...nodes]);
  const source = tree.byId.get(id);
  if (
    tree.byId.size !== nodes.length ||
    source?.mirrorOf !== null ||
    source.kind !== null ||
    isNodeLocked(tree, id) ||
    source.completed === completed
  )
    throw new Error("Expected a changed, unlocked task or bullet source");
  const plan = planUpdateNode(tree, {
    nodeId: id,
    changes: { completed },
    timestamp: source.updatedAt,
  });
  const value = { ...source, completed };
  const after = blood(nodes, command);
  if (
    !after ||
    !isDeepStrictEqual(
      after,
      nodes.map((n) => (n.id === id ? value : n)),
    ) ||
    !("ops" in plan) ||
    !isDeepStrictEqual(plan.ops, [{ op: "update", value }]) ||
    validateLockedWrite(nodes, plan.ops)
  )
    throw new Error("Unsupported completion");
  return { nodes: after, ops: plan.ops };
}

// Never infer a create from an unrecognized extra row. Derive the only
// permitted new row from the physical chain and compare Blood's entire export.
export function quickAdd(nodes: readonly Node[], command: typeof Insert.Type) {
  const { id, parentId, text, createdAt } = command;
  const tree = buildTreeIndex([...nodes]);
  const children = childrenOf(tree, parentId);
  if (
    tree.byId.size !== nodes.length ||
    tree.byId.has(id) ||
    tree.byId.get(parentId)?.mirrorOf !== null ||
    isNodeLocked(tree, parentId) ||
    chainDisagreements(children).length ||
    !text.trim() ||
    /[\ud800-\udfff]/u.test(text)
  )
    throw new Error("Invalid Quick add");
  const value = createNode({
    id,
    parentId,
    prevSiblingId: children.at(-1)?.id ?? null,
    text,
    createdAt,
    updatedAt: createdAt,
  });
  const ops = [{ op: "insert" as const, value }];
  const after = blood(nodes, command);
  if (
    !after ||
    !isDeepStrictEqual(after, [...nodes, value]) ||
    validateLockedWrite(nodes, ops)
  )
    throw new Error("Unsupported Quick add");
  return { nodes: after, ops };
}

// A sibling split is the exact insert-after-source, optional follower relink
// and left-text update that Dotflowy's offline split action produces. Linked
// Return at the end of an expanded parent instead inserts a first child:
// the source stays unchanged and the old head is relinked. Both shapes use the
// Worker's exact plan and compare Blood's entire export.
export function split(nodes: readonly Node[], command: typeof Split.Type) {
  const { id, sourceId, leftText, text, createdAt } = command;
  const firstChild = command.firstChild === true;
  const tree = buildTreeIndex([...nodes]);
  const source = tree.byId.get(sourceId);
  if (!source) throw new Error("Invalid split source");
  const parentId = source.parentId;
  const parent = parentId === null ? null : tree.byId.get(parentId);
  if (
    tree.byId.size !== nodes.length ||
    tree.byId.has(id) ||
    source.mirrorOf !== null ||
    (!firstChild && source.isTask) ||
    source.completed ||
    (source.kind !== null && !(firstChild && source.kind === "paragraph")) ||
    isNodeLocked(tree, sourceId) ||
    source.text !== leftText + text ||
    /[\ud800-\udfff]/u.test(leftText) ||
    /[\ud800-\udfff]/u.test(text) ||
    (parentId !== null &&
      (!parent || parent.mirrorOf !== null || isNodeLocked(tree, parentId))) ||
    chainDisagreements(childrenOf(tree, parentId)).length
  )
    throw new Error("Invalid split source");
  let follower: Node | undefined;
  let ops;
  if (firstChild) {
    if (text !== "" || source.collapsed)
      throw new Error("Invalid first-child split");
    const children = childrenOf(tree, sourceId);
    const head = children.find((row) => row.prevSiblingId === null);
    if (
      chainDisagreements(children).length ||
      !head ||
      head.id === sourceId ||
      head.mirrorOf !== null ||
      isNodeLocked(tree, head.id)
    )
      throw new Error("Invalid first-child split");
    follower = head;
    const plan = planAddNode(tree, {
      id,
      parentId: sourceId,
      text: "",
      position: "first",
      isTask: source.isTask,
      kind: source.kind,
      timestamp: createdAt,
    });
    if (!("ops" in plan)) throw new Error("Invalid first-child split");
    ops = plan.ops;
  } else {
    const followers = childrenOf(tree, parentId).filter(
      (row) => row.prevSiblingId === sourceId,
    );
    if (followers.length > 1 || followers[0]?.id === id)
      throw new Error("Invalid split follower");
    follower = followers[0];
    if (
      follower &&
      (follower.mirrorOf !== null || isNodeLocked(tree, follower.id))
    )
      throw new Error("Invalid split follower");
    ops = planOfflineAction(
      nodes,
      {
        kind: "split",
        nodeId: id,
        sourceId,
        parentId,
        followerId: follower?.id ?? null,
        leftText,
        text,
      },
      createdAt,
    );
  }
  if (!ops) throw new Error("Unsupported split");
  const expected = new Map(nodes.map((row) => [row.id, row]));
  for (const op of ops) {
    if (op.op === "delete") expected.delete(op.key);
    else expected.set(op.value.id, op.value);
  }
  if (expected.size !== nodes.length + 1) throw new Error("Unsupported split");
  const normalize = (rows: Iterable<Node>) =>
    new Map([...rows].map((row) => [row.id, { ...row, updatedAt: 0 }]));
  const after = blood(nodes, command);
  if (
    !after ||
    after.length !== expected.size ||
    !isDeepStrictEqual(normalize(after), normalize(expected.values()))
  )
    throw new Error("Unsupported split");
  const updated = new Map(after.map((row) => [row.id, row]));
  const added = updated.get(id);
  const left = updated.get(sourceId);
  const nextFollower = follower ? updated.get(follower.id) : undefined;
  if (!added || !left || (follower && !nextFollower))
    throw new Error("Unsupported split");
  const exactOps = [
    { op: "insert" as const, value: added },
    ...(nextFollower ? [{ op: "update" as const, value: nextFollower }] : []),
    ...(firstChild ? [] : [{ op: "update" as const, value: left }]),
  ];
  if (validateLockedWrite(nodes, exactOps))
    throw new Error("Unsupported split");
  return { nodes: after, ops: exactOps };
}

// The Worker can flatten aliases and Blood can reference a locked source.
// The journal accepts neither: both IDs must already name writable sources.
export function mirror(nodes: readonly Node[], command: typeof Mirror.Type) {
  const { id, sourceId, parentId, createdAt } = command;
  const tree = buildTreeIndex([...nodes]);
  const writable = (key: string) =>
    tree.byId.get(key)?.mirrorOf === null && !isNodeLocked(tree, key);
  if (
    tree.byId.size !== nodes.length ||
    tree.byId.has(id) ||
    !writable(sourceId) ||
    (parentId !== null && !writable(parentId)) ||
    chainDisagreements(childrenOf(tree, parentId)).length
  )
    throw new Error("Invalid mirror");
  const plan = planMirrorNode(tree, {
    id,
    sourceId,
    targetParentId: parentId,
    timestamp: createdAt,
  });
  if (
    !("ops" in plan) ||
    plan.ops.length !== 1 ||
    plan.ops[0]?.op !== "insert" ||
    validateLockedWrite(nodes, plan.ops)
  )
    throw new Error("Invalid mirror plan");
  // Blood also checks cycles through other mirrors. Compare the complete
  // wire export, including the fallback at this step, not the live title.
  const after = blood(nodes, command);
  if (!after || !isDeepStrictEqual(after, [...nodes, plan.ops[0].value]))
    throw new Error("Unsupported mirror");
  return { nodes: after, ops: plan.ops };
}

export function removeMirror(
  nodes: readonly Node[],
  command: typeof RemoveMirror.Type,
) {
  const { id, sourceId } = command;
  const tree = buildTreeIndex([...nodes]);
  const row = tree.byId.get(id);
  if (
    tree.byId.size !== nodes.length ||
    row?.mirrorOf !== sourceId ||
    tree.byId.get(sourceId)?.mirrorOf !== null ||
    row.locked ||
    isNodeLocked(tree, id) ||
    childrenOf(tree, id).length
  )
    throw new Error("Expected an unlocked physical mirror");
  const siblings = childrenOf(tree, row.parentId);
  if (chainDisagreements(siblings).length)
    throw new Error("Invalid mirror chain");
  const follower = siblings.find((n) => n.prevSiblingId === id);

  // A locked root may follow the removed mirror. Its predecessor is outside
  // the protected content. Require only that link to change (not updatedAt)
  // and let validateLockedWrite check every rendered lock signature below.
  const plan = planDeleteNode(tree, id, follower?.updatedAt ?? row.updatedAt);
  const relink = follower && { ...follower, prevSiblingId: row.prevSiblingId };
  const deletion = { op: "delete", key: id };
  if (
    !("ops" in plan) ||
    !isDeepStrictEqual(plan.deletedIds, [id]) ||
    !isDeepStrictEqual(
      plan.ops,
      relink ? [{ op: "update", value: relink }, deletion] : [deletion],
    ) ||
    validateLockedWrite(nodes, plan.ops)
  )
    throw new Error("Invalid mirror removal plan");
  const after = blood(nodes, command);
  const expected = nodes
    .filter((n) => n.id !== id)
    .map((n) => (relink && n.id === relink.id ? relink : n));
  if (!after || !isDeepStrictEqual(after, expected))
    throw new Error("Unsupported mirror removal");
  return { nodes: after, ops: plan.ops };
}

// Reconstruct moveNode's moved-row-first event, not a JSON-order patch.
// Recognition alone doesn't prove the destination tail or a complete detach.
export function capture(
  before: readonly Node[],
  after: readonly Node[],
  id: string,
) {
  const old = new Map(before.map((n) => [n.id, n]));
  const next = new Map(after.map((n) => [n.id, n]));
  if (next.size !== after.length || next.size !== old.size || !next.has(id))
    return null;
  const changed = [next.get(id)!, ...after.filter((n) => n.id !== id)].filter(
    (n) => !isDeepStrictEqual(n, old.get(n.id)),
  );
  const action = recognizeDisconnectedMove(
    changed.map((value) => ({ op: "update", value })),
    changed.map((n) => old.get(n.id)),
  );
  if (!action || action.nodeId !== id) return null;
  const plan = planOfflineAction(before, action, 0);
  if (!plan) return null;
  for (const op of plan) {
    if (op.op !== "update") return null;
    const { value } = op;
    old.set(value.id, { ...value, updatedAt: old.get(value.id)!.updatedAt });
  }
  return isDeepStrictEqual(old, next) ? action : null;
}

// A positional move binds the follower, not just the parent or predecessor.
// Shift+Tab derives that follower instead and can relink a mirror in place.
export function splice(
  nodes: readonly Node[],
  command: typeof MoveBefore.Type | { kind: "outdent"; id: string },
) {
  const { id } = command;
  const tree = buildTreeIndex([...nodes]);
  const source = tree.byId.get(id);
  if (!source || tree.byId.size !== nodes.length)
    throw new Error("Missing or duplicate physical row");
  const parent =
    source.parentId === null ? null : tree.byId.get(source.parentId);
  const to = command.kind === "move" ? command.to : parent?.parentId;
  if (to === undefined) throw new Error("Missing outdent parent");
  const append = command.kind === "move" && command.before === null;
  if (append && (to === null || source.prevSiblingId !== to))
    throw new Error("Missing indent anchor");
  const writable = (key: string) =>
    tree.byId.get(key)?.mirrorOf === null && !isNodeLocked(tree, key);
  for (const key of [source.parentId, to]) {
    if (
      (key !== null && !writable(key)) ||
      chainDisagreements(childrenOf(tree, key)).length
    )
      throw new Error("Invalid splice list");
  }
  const stack = [source];
  const seen = new Set<string>();
  while (stack.length) {
    const row = stack.pop();
    assert(row);
    if (!writable(row.id) || seen.has(row.id) || row.id === to)
      throw new Error("Unsupported splice branch");
    seen.add(row.id);
    stack.push(...childrenOf(tree, row.id));
  }
  const plan = createMovePlan(tree);
  let follower: Node | undefined;
  if (command.kind === "move" && command.before === null) {
    assert(to !== null);
    const after = childrenOf(tree, to).at(-1)?.id ?? null;
    if (
      !plan.move(id, to, after) ||
      plan.changes.get(id)?.parentId !== to ||
      plan.changes.get(id)?.prevSiblingId !== after
    )
      throw new Error("Mismatched or unchanged append");
  } else {
    follower =
      command.kind === "move"
        ? tree.byId.get(command.before)
        : childrenOf(tree, to).find((n) => n.prevSiblingId === source.parentId);
    if (!follower)
      throw new Error(
        command.kind === "outdent"
          ? "Expected a middle outdent"
          : "Missing move follower",
      );
    if (
      follower.parentId !== to ||
      follower.id === id ||
      !plan.move(id, to, follower.prevSiblingId) ||
      plan.changes.get(follower.id)?.prevSiblingId !== id
    )
      throw new Error("Mismatched or unchanged follower");
  }
  if (command.kind === "move") {
    const keys = [
      source.prevSiblingId,
      follower?.prevSiblingId ?? null,
      ...plan.changes.keys(),
    ];
    for (const key of keys) {
      if (key !== null && !writable(key))
        throw new Error("Protected move anchor");
    }
  }
  const ops = [...plan.changes.values()].map((value) => ({
    op: "update" as const,
    value,
  }));
  const after = blood(nodes, command);
  if (
    !after ||
    !isDeepStrictEqual(
      after,
      nodes.map((n) => plan.changes.get(n.id) ?? n),
    ) ||
    validateLockedWrite(nodes, ops)
  )
    throw new Error("Unsupported physical splice");
  return { nodes: after, ops };
}
