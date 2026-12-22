import { expect, test } from "bun:test";

import { createNode } from "../src/data/tree";
import {
  actionTargets,
  planOfflineAction,
  recognizeDisconnectedInsert,
  recognizeDisconnectedMove,
  recognizeDisconnectedReorder,
  type OfflineAction,
} from "./offline-action";

const trip = createNode({ id: "trip" });
const ticket = createNode({ id: "ticket", parentId: "trip" });
const camera = createNode({
  id: "camera",
  text: "Camera + batteries",
  prevSiblingId: "trip",
  bookmarkedAt: 11,
});
const film = createNode({ id: "film", parentId: "camera" });
const move: OfflineAction = {
  kind: "move",
  nodeId: "camera",
  fromParentId: null,
  parentId: "trip",
};

test("create appends a plain bullet after a peer insertion without reusing an id or redirecting the parent", () => {
  const create: OfflineAction = {
    kind: "create",
    nodeId: "camera",
    parentId: "trip",
    text: "Camera",
  };
  const nodes = [ticket, trip];
  const bullet = createNode({
    id: "camera",
    text: "Camera",
    createdAt: 42,
    updatedAt: 42,
  });
  expect(planOfflineAction(nodes, create, 42)).toEqual([
    {
      op: "insert",
      value: { ...bullet, parentId: "trip", prevSiblingId: "ticket" },
    },
  ]);
  expect(planOfflineAction(nodes, { ...create, parentId: null }, 42)).toEqual([
    { op: "insert", value: { ...bullet, prevSiblingId: "trip" } },
  ]);
  // A plain append reaches the Worker's lock check (423), not stale (409).
  const locked = [{ ...trip, locked: true }, ticket];
  expect(planOfflineAction(locked, create, 42)).not.toBeNull();
  const slot = { prevSiblingId: null, followerId: "ticket" };
  expect(planOfflineAction(locked, { ...create, slot }, 42)).toBeNull();
  expect(planOfflineAction([...nodes, camera], create, 42)).toBeNull();
  expect(planOfflineAction([], create, 42)).toBeNull();
  expect(
    planOfflineAction([{ ...trip, mirrorOf: "source" }], create, 42),
  ).toBeNull();
  expect(planOfflineAction(nodes, create, 42, new Set(["trip"]))).toBeNull();
});

test("split keeps live metadata and the peer's follower rename, but requires the original source and slot", () => {
  const source = { ...camera, parentId: "trip", prevSiblingId: null };
  const next = { ...ticket, prevSiblingId: "camera" };
  const right = createNode({
    id: "right",
    parentId: "trip",
    prevSiblingId: "camera",
    text: " + batteries",
  });
  const insert = { op: "insert", value: right } as const;
  const relink = {
    op: "update",
    value: { ...next, prevSiblingId: "right" },
  } as const;
  const left = { op: "update", value: { ...source, text: "Camera" } } as const;
  const split: OfflineAction = {
    kind: "split",
    nodeId: "right",
    sourceId: "camera",
    parentId: "trip",
    followerId: "ticket",
    leftText: "Camera",
    text: " + batteries",
  };
  expect(
    recognizeDisconnectedInsert([insert, relink, left], [{}, next, source]),
  ).toEqual(split);
  expect(actionTargets(split)).toEqual(["right", "trip", "camera", "ticket"]);
  const live = { ...source, bookmarkedAt: 35, collapsed: true };
  const renamed = { ...next, text: "Peer edit", isTask: true };
  const added = {
    op: "insert",
    value: { ...right, createdAt: 42, updatedAt: 42 },
  } as const;
  const edited = {
    op: "update",
    value: { ...live, text: "Camera", updatedAt: 42 },
  } as const;
  const nodes = [trip, live, renamed, film];
  expect(planOfflineAction(nodes, split, 42)).toEqual([
    added,
    {
      op: "update",
      value: { ...renamed, prevSiblingId: "right", updatedAt: 42 },
    },
    edited,
  ]);
  const tail = { ...split, followerId: null };
  expect(
    recognizeDisconnectedInsert([insert, left], [undefined, source]),
  ).toEqual(tail);
  expect(planOfflineAction([trip, live], tail, 42)).toEqual([added, edited]);
  expect(planOfflineAction(nodes, tail, 42)).toBeNull();
  expect(planOfflineAction([trip, live], split, 42)).toBeNull();
  expect(
    planOfflineAction(
      [...nodes, { ...right, parentId: "ticket", prevSiblingId: null }],
      split,
      42,
    ),
  ).toBeNull();
  for (const patch of [
    { text: "Changed" },
    { isTask: true },
    { kind: "numbered" as const },
  ]) {
    expect(
      planOfflineAction([trip, { ...live, ...patch }, renamed], split, 42),
    ).toBeNull();
  }
  expect(planOfflineAction([trip, camera], tail, 42)).toBeNull();
  for (const id of ["trip", "camera", "ticket"]) {
    expect(planOfflineAction(nodes, split, 42, new Set([id]))).toBeNull();
    for (const patch of [{ locked: true }, { mirrorOf: "film" }]) {
      const changed = nodes.map((n) => (n.id === id ? { ...n, ...patch } : n));
      expect(planOfflineAction(changed, split, 42)).toBeNull();
    }
  }
});

test("a create with a follower cannot drift to the tail or replace an intervening peer insertion", () => {
  const next = { ...camera, parentId: "trip", prevSiblingId: "ticket" };
  const bullet = createNode({
    id: "new",
    parentId: "trip",
    prevSiblingId: "ticket",
  });
  const insert = { op: "insert", value: bullet } as const;
  const relink = {
    op: "update",
    value: { ...next, prevSiblingId: "new" },
  } as const;
  const create: OfflineAction = {
    kind: "create",
    nodeId: "new",
    parentId: "trip",
    text: "",
    slot: { prevSiblingId: "ticket", followerId: "camera" },
  };
  expect(recognizeDisconnectedInsert([insert, relink], [{}, next])).toEqual(
    create,
  );
  expect(actionTargets(create)).toEqual(["new", "trip", "ticket", "camera"]);
  const renamed = { ...next, text: "Peer edit" };
  const added = { ...bullet, createdAt: 42, updatedAt: 42 };
  const linked = { ...renamed, prevSiblingId: "new", updatedAt: 42 };
  expect(planOfflineAction([trip, ticket, renamed], create, 42)).toEqual([
    { op: "insert", value: added },
    { op: "update", value: linked },
  ]);
  const head = { ...renamed, prevSiblingId: null };
  const first = {
    ...create,
    slot: { prevSiblingId: null, followerId: "camera" },
  };
  expect(
    recognizeDisconnectedInsert(
      [
        { op: "insert", value: { ...bullet, prevSiblingId: null } },
        { op: "update", value: linked },
      ],
      [{}, head],
    ),
  ).toEqual(first);
  expect(planOfflineAction([trip, head], first, 42)).toEqual([
    { op: "insert", value: { ...added, prevSiblingId: null } },
    { op: "update", value: linked },
  ]);
  expect(planOfflineAction([trip, ticket, renamed], first, 42)).toBeNull();
  expect(planOfflineAction([trip, ticket], create, 42)).toBeNull();
  const peer = { ...bullet, id: "peer" };
  expect(
    planOfflineAction(
      [trip, ticket, peer, { ...next, prevSiblingId: "peer" }],
      create,
      42,
    ),
  ).toBeNull();
  expect(
    planOfflineAction([trip, ticket, next], create, 42, new Set(["ticket"])),
  ).toBeNull();
});

test("capture refuses extra edits, nonordinary inserts and splits that discard source text", () => {
  const next = createNode({ id: "next", prevSiblingId: "camera" });
  const right = createNode({
    id: "right",
    prevSiblingId: "camera",
    text: " + batteries",
  });
  const insert = { op: "insert", value: right } as const;
  const relink = {
    op: "update",
    value: { ...next, prevSiblingId: "right" },
  } as const;
  const left = { op: "update", value: { ...camera, text: "Camera" } } as const;
  const originals = [{}, next, camera];
  expect(
    recognizeDisconnectedInsert([insert, relink, left], [{}, next, undefined]),
  ).toBeNull();
  expect(
    recognizeDisconnectedInsert([insert, left, relink], [{}, camera, next]),
  ).toBeNull();
  const edit = { ...relink, value: { ...relink.value, text: "Local edit" } };
  expect(
    recognizeDisconnectedInsert([insert, edit, left], originals),
  ).toBeNull();
  expect(recognizeDisconnectedInsert([insert, edit], [{}, next])).toBeNull();
  for (const patch of [
    { text: "batteries" },
    { isTask: true },
    { kind: "paragraph" as const },
    { origin: "agent" },
  ]) {
    const changed = { ...insert, value: { ...right, ...patch } };
    expect(
      recognizeDisconnectedInsert([changed, relink, left], originals),
    ).toBeNull();
  }
  const extra = { ...left, value: { ...left.value, bookmarkedAt: null } };
  expect(
    recognizeDisconnectedInsert([insert, relink, extra], originals),
  ).toBeNull();
});

test("move keeps the peer rename, child and new destination tail, repairing only the old follower", () => {
  const next = createNode({
    id: "next",
    prevSiblingId: "camera",
    text: "Peer edit",
  });
  const original = { ...next, text: "Film rolls" };
  const originals = [camera, original];
  const append = {
    op: "update",
    value: { ...camera, parentId: "trip", prevSiblingId: null, updatedAt: 40 },
  } as const;
  const detach = {
    op: "update",
    value: { ...original, prevSiblingId: "trip", updatedAt: 41 },
  } as const;
  expect(recognizeDisconnectedMove([append, detach], originals)).toEqual(move);
  expect(recognizeDisconnectedMove([append], [camera])).toEqual(move);
  const moved = {
    ...camera,
    parentId: "trip",
    prevSiblingId: "ticket",
    updatedAt: 42,
  };
  const follower = { ...next, prevSiblingId: "trip", updatedAt: 42 };
  expect(
    planOfflineAction([trip, camera, next, ticket, film], move, 42),
  ).toEqual([
    { op: "update", value: moved },
    { op: "update", value: follower },
  ]);
  const live = [trip, moved, follower, ticket, film];
  expect(planOfflineAction(live, { ...move, parentId: "next" }, 43)).toBeNull();
  expect(
    planOfflineAction(
      live,
      { ...move, fromParentId: "trip", parentId: null },
      43,
    ),
  ).toEqual([
    {
      op: "update",
      value: { ...camera, prevSiblingId: "next", updatedAt: 43 },
    },
  ]);
});

test("a tail move captures only the moved node and the exact old follower relink", () => {
  const next = createNode({ id: "next", prevSiblingId: "camera" });
  const originals = [camera, next];
  const append = {
    op: "update",
    value: { ...camera, parentId: "trip", prevSiblingId: "ticket" },
  } as const;
  const detach = {
    op: "update",
    value: { ...next, prevSiblingId: "trip" },
  } as const;
  const ops = [append, detach];
  expect(recognizeDisconnectedMove(ops, originals)).toEqual(move);
  expect(recognizeDisconnectedMove(ops, [camera, undefined])).toBeNull();
  expect(
    recognizeDisconnectedMove([detach, append], [next, camera]),
  ).toBeNull();
  expect(
    recognizeDisconnectedMove(ops, [camera, { ...next, prevSiblingId: null }]),
  ).toBeNull();
  const edit = { ...append, value: { ...append.value, text: "Local edit" } };
  expect(recognizeDisconnectedMove([edit, detach], originals)).toBeNull();
  for (const patch of [{ prevSiblingId: null }, { collapsed: true }]) {
    const extra = { ...detach, value: { ...detach.value, ...patch } };
    expect(recognizeDisconnectedMove([append, extra], originals)).toBeNull();
  }
  // A new follower means the user chose a particular slot, not the tail.
  const head = { ...append, value: { ...append.value, prevSiblingId: null } };
  const attach = { ...detach, value: { ...ticket, prevSiblingId: "camera" } };
  expect(
    recognizeDisconnectedMove([head, attach], [camera, ticket]),
  ).toBeNull();
  expect(
    recognizeDisconnectedMove([head, detach, attach], [...originals, ticket]),
  ).toBeNull();
});

test("move rejects missing or incompatible placements, cycles and nonordinary subtrees", () => {
  const nodes = [trip, camera, film];
  for (const parentId of [null, "gone", "camera", "film"]) {
    expect(planOfflineAction(nodes, { ...move, parentId }, 42)).toBeNull();
  }
  expect(planOfflineAction([trip], move, 42)).toBeNull();
  expect(
    planOfflineAction(
      [trip, camera, { ...ticket, prevSiblingId: "gone" }],
      move,
      42,
    ),
  ).toBeNull();
  for (const id of ["trip", "camera", "film"]) {
    const mirrored = nodes.map((n) =>
      n.id === id ? { ...n, mirrorOf: "trip" } : n,
    );
    expect(planOfflineAction(mirrored, move, 42)).toBeNull();
    expect(planOfflineAction(nodes, move, 42, new Set([id]))).toBeNull();
  }
});

test("recognize only moveNode's ordered splice, never a split, unrelated change or missing original", () => {
  const next = createNode({ id: "next", prevSiblingId: "camera" });
  const originals = [camera, next, trip];
  const first = {
    op: "update",
    value: { ...camera, prevSiblingId: null },
  } as const;
  const detach = {
    op: "update",
    value: { ...next, prevSiblingId: "trip" },
  } as const;
  const attach = {
    op: "update",
    value: { ...trip, prevSiblingId: "camera" },
  } as const;
  const ops = [first, detach, attach];
  const action = {
    kind: "reorder",
    nodeId: "camera",
    parentId: null,
    fromPrevSiblingId: "trip",
    prevSiblingId: null,
  } as const;
  expect(recognizeDisconnectedReorder(ops, originals)).toEqual(action);
  expect(recognizeDisconnectedReorder([first, attach], [camera, trip])).toEqual(
    action,
  );
  expect(
    recognizeDisconnectedReorder([first, detach], [camera, next]),
  ).toBeNull();
  expect(
    recognizeDisconnectedReorder(ops, [camera, undefined, trip]),
  ).toBeNull();
  expect(
    recognizeDisconnectedReorder([first, attach, detach], originals),
  ).toBeNull();
  expect(
    recognizeDisconnectedReorder(
      [first, detach, { ...attach, op: "insert" }],
      originals,
    ),
  ).toBeNull();
  expect(
    recognizeDisconnectedReorder(
      [
        first,
        detach,
        { ...attach, value: { ...attach.value, text: "different" } },
      ],
      originals,
    ),
  ).toBeNull();
  expect(
    recognizeDisconnectedReorder([first, detach, detach], [camera, next, next]),
  ).toBeNull();
});

test("reorder rewrites the live followers only and refuses stale, foreign or protected anchors", () => {
  const next = createNode({
    id: "next",
    prevSiblingId: "camera",
    text: "New peer row",
  });
  const end = createNode({ id: "end", prevSiblingId: "next" });
  const nodes = [trip, ticket, camera, film, next, end];
  const action = {
    kind: "reorder",
    nodeId: "camera",
    parentId: null,
    fromPrevSiblingId: "trip",
    prevSiblingId: "end",
  } as const;
  expect(planOfflineAction(nodes, action, 42)).toEqual([
    { op: "update", value: { ...camera, prevSiblingId: "end", updatedAt: 42 } },
    { op: "update", value: { ...next, prevSiblingId: "trip", updatedAt: 42 } },
  ]);
  expect(
    planOfflineAction(nodes, { ...action, prevSiblingId: null }, 42),
  ).toEqual([
    { op: "update", value: { ...camera, prevSiblingId: null, updatedAt: 42 } },
    { op: "update", value: { ...next, prevSiblingId: "trip", updatedAt: 42 } },
    {
      op: "update",
      value: { ...trip, prevSiblingId: "camera", updatedAt: 42 },
    },
  ]);
  for (const prevSiblingId of ["camera", "trip", "ticket", "gone"]) {
    expect(
      planOfflineAction(nodes, { ...action, prevSiblingId }, 42),
    ).toBeNull();
  }
  expect(
    planOfflineAction(nodes, { ...action, fromPrevSiblingId: null }, 42),
  ).toBeNull();
  for (const id of ["camera", "trip", "next", "end", "film"]) {
    expect(planOfflineAction(nodes, action, 42, new Set([id]))).toBeNull();
  }
});

test("completion sets only the requested task state and refuses stale or ineffective changes", () => {
  const task = { ...camera, isTask: true };
  const complete: OfflineAction = {
    kind: "complete",
    nodeId: "camera",
    expectedCompleted: false,
    completed: true,
  };
  const done = { ...task, completed: true, updatedAt: 42 };
  expect(planOfflineAction([trip, task, film], complete, 42)).toEqual([
    { op: "update", value: done },
  ]);
  expect(
    planOfflineAction(
      [trip, done],
      { ...complete, expectedCompleted: true, completed: false },
      43,
    ),
  ).toEqual([{ op: "update", value: { ...task, updatedAt: 43 } }]);
  for (const node of [
    camera,
    done,
    { ...task, mirrorOf: "trip" },
    { ...task, kind: "paragraph" as const },
  ]) {
    expect(planOfflineAction([trip, node], complete, 42)).toBeNull();
  }
  expect(
    planOfflineAction([trip, task], { ...complete, completed: false }, 42),
  ).toBeNull();
  expect(
    planOfflineAction([trip, task], complete, 42, new Set(["camera"])),
  ).toBeNull();
});
