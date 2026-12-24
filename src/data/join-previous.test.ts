import { describe, expect, test } from "bun:test";

import { buildFilterOperatorMap, buildQueryFilter } from "./filter-query";
import { planJoinPrevious } from "./join-previous";
import { buildTreeIndex, createNode } from "./tree";
import { rowKeyFor } from "./visible-order";

const show = () => false; // nothing hidden
const hideCompleted = (n: { completed: boolean }) => n.completed;

describe("planJoinPrevious — the happy path", () => {
  // A "alpha"
  //   a1 "one"
  //   a2 "two"
  // B "bravo"
  const tree = [
    createNode({ id: "A", prevSiblingId: null, text: "alpha" }),
    createNode({ id: "a1", parentId: "A", prevSiblingId: null, text: "one" }),
    createNode({ id: "a2", parentId: "A", prevSiblingId: "a1", text: "two" }),
    createNode({ id: "B", prevSiblingId: "A", text: "bravo" }),
  ];
  const index = buildTreeIndex(tree);

  test("a plain previous sibling is the target, seam at its length", () => {
    const plan = planJoinPrevious(index, "a2", null, show, null, false);
    expect(plan).toEqual({
      kind: "join",
      targetKey: "a1",
      targetId: "a1",
      targetContentId: "a1",
      seamOffset: 3, // "one".length
      joinedText: "onetwo",
    });
  });

  test("a join keeps the caret in the text and preserves attachment order and formatting", () => {
    const file =
      '[Team`notes.pdf](files/00000000-1234-1234-1234-000000000001.pdf "42")';
    const image = "![Trail](images/00000000-1234-1234-1234-000000000002.png)";
    const i = buildTreeIndex([
      createNode({ id: "a", prevSiblingId: null, text: `**Bold ${file}**` }),
      createNode({
        id: "b",
        prevSiblingId: "a",
        text: `https://example.org${image}[[${file}`,
      }),
    ]);
    expect(planJoinPrevious(i, "b", null, show, null, false)).toMatchObject({
      kind: "join",
      seamOffset: 9,
      joinedText: `**Bold** https://example.org[[${file}${image}${file}`,
    });
  });

  test("the first child merges into its PARENT (a different depth)", () => {
    const plan = planJoinPrevious(index, "a1", null, show, null, false);
    expect(plan).toMatchObject({
      kind: "join",
      targetKey: "A",
      seamOffset: 5, // "alpha".length
      joinedText: "alphaone",
    });
  });

  test("a top-level row merges into the previous sibling's DEEPEST last descendant", () => {
    // B's previous visible row is a2, not A -- the accepted sharp edge of the
    // "previous visible row" rule (matches the post-delete focus walk).
    const plan = planJoinPrevious(index, "B", null, show, null, false);
    expect(plan).toMatchObject({
      kind: "join",
      targetKey: "a2",
      seamOffset: 3,
      joinedText: "twobravo",
    });
  });

  test("a COLLAPSED previous sibling is itself the target (collapse never disqualifies)", () => {
    // A is collapsed, so a1/a2 aren't visible rows in EITHER walk -- both land
    // on A. Merging into a collapsed bullet is normal and expected.
    const collapsed = buildTreeIndex([
      createNode({
        id: "A",
        prevSiblingId: null,
        text: "alpha",
        collapsed: true,
      }),
      createNode({ id: "a1", parentId: "A", prevSiblingId: null, text: "one" }),
      createNode({ id: "B", prevSiblingId: "A", text: "bravo" }),
    ]);
    expect(
      planJoinPrevious(collapsed, "B", null, show, null, false),
    ).toMatchObject({ kind: "join", targetKey: "A", seamOffset: 5 });
  });

  test("seamOffset is SOURCE-space length, folded tokens counted in full", () => {
    // The target renders as "docs" (a folded link) but its source is the whole
    // markdown -- the caret must land past all 24 characters.
    const src = "see [docs](https://x.com)";
    const withLink = buildTreeIndex([
      createNode({ id: "L", prevSiblingId: null, text: src }),
      createNode({ id: "M", prevSiblingId: "L", text: "tail" }),
    ]);
    const plan = planJoinPrevious(withLink, "M", null, show, null, false);
    expect(plan).toMatchObject({ kind: "join", seamOffset: src.length });
  });

  test("under a zoom root the first child's target is the ROOT's own title key", () => {
    const plan = planJoinPrevious(index, "a2", "A", show, null, false);
    expect(plan).toMatchObject({ kind: "join", targetKey: "a1" });
    expect(planJoinPrevious(index, "a1", "A", show, null, false)).toMatchObject(
      {
        kind: "join",
        targetKey: "A",
        seamOffset: 5,
      },
    );
  });
});

describe("planJoinPrevious — refusals", () => {
  const tree = [
    createNode({ id: "A", prevSiblingId: null, text: "alpha" }),
    createNode({ id: "a1", parentId: "A", prevSiblingId: null, text: "one" }),
    createNode({ id: "B", prevSiblingId: "A", text: "bravo" }),
  ];
  const index = buildTreeIndex(tree);

  test("has-children: a bullet with children is refused, never reparented", () => {
    const withChildren = buildTreeIndex([
      ...tree,
      createNode({ id: "b1", parentId: "B", text: "child" }),
    ]);
    expect(
      planJoinPrevious(withChildren, "B", null, show, null, false),
    ).toEqual({
      kind: "refuse",
      reason: "has-children",
    });
  });

  test("no-target: the very first row, unzoomed", () => {
    const first = buildTreeIndex([
      createNode({ id: "A", prevSiblingId: null, text: "alpha" }),
      createNode({ id: "B", prevSiblingId: "A", text: "bravo" }),
    ]);
    expect(planJoinPrevious(first, "A", null, show, null, false)).toEqual({
      kind: "refuse",
      reason: "no-target",
    });
  });

  test("no-target: an unknown row key", () => {
    expect(planJoinPrevious(index, "ghost", null, show, null, false)).toEqual({
      kind: "refuse",
      reason: "no-target",
    });
  });

  test("hidden-between: hide-completed is hiding the true neighbor", () => {
    // A "alpha" / C "done" (completed) / B "bravo". With hide-completed on, B's
    // visible predecessor is A, but structurally it's C -- merging into A would
    // silently jump the text over a node the user can't see.
    const withDone = buildTreeIndex([
      createNode({ id: "A", prevSiblingId: null, text: "alpha" }),
      createNode({
        id: "C",
        prevSiblingId: "A",
        text: "done",
        completed: true,
      }),
      createNode({ id: "B", prevSiblingId: "C", text: "bravo" }),
    ]);
    expect(
      planJoinPrevious(withDone, "B", null, hideCompleted, null, false),
    ).toEqual({ kind: "refuse", reason: "hidden-between" });
    // ...and with hide-completed OFF the same press merges into C.
    expect(
      planJoinPrevious(withDone, "B", null, show, null, false),
    ).toMatchObject({ kind: "join", targetKey: "C" });
  });

  test("hidden-between: a `?q=` filter pruned the true neighbor out of the view", () => {
    // A #go / N (no tag) / B #go. Under `#go`, B's visible predecessor is A;
    // structurally it's N.
    const t = [
      createNode({ id: "A", prevSiblingId: null, text: "alpha #go" }),
      createNode({ id: "N", prevSiblingId: "A", text: "nope" }),
      createNode({ id: "B", prevSiblingId: "N", text: "bravo #go" }),
    ];
    const i = buildTreeIndex(t);
    const filter = buildQueryFilter(
      i,
      null,
      "#go",
      show,
      buildFilterOperatorMap([]),
    )!;
    expect(planJoinPrevious(i, "B", null, show, filter, false)).toEqual({
      kind: "refuse",
      reason: "hidden-between",
    });
  });

  test("negative control: two ADJACENT matches under an active filter still join", () => {
    const t = [
      createNode({ id: "A", prevSiblingId: null, text: "alpha #go" }),
      createNode({ id: "B", prevSiblingId: "A", text: "bravo #go" }),
      createNode({ id: "N", prevSiblingId: "B", text: "nope" }),
    ];
    const i = buildTreeIndex(t);
    const filter = buildQueryFilter(
      i,
      null,
      "#go",
      show,
      buildFilterOperatorMap([]),
    )!;
    expect(planJoinPrevious(i, "B", null, show, filter, false)).toMatchObject({
      kind: "join",
      targetKey: "A",
      seamOffset: "alpha #go".length,
      joinedText: "alpha #gobravo #go",
    });
  });

  test("mirror-row: the row being merged AWAY is a mirror instance", () => {
    // M mirrors S: its text is S's, which survives the join -- merging would
    // duplicate the text rather than move it.
    const t = [
      createNode({ id: "S", prevSiblingId: null, text: "source" }),
      createNode({ id: "A", prevSiblingId: "S", text: "alpha" }),
      createNode({ id: "M", prevSiblingId: "A", mirrorOf: "S" }),
    ];
    const i = buildTreeIndex(t);
    expect(planJoinPrevious(i, "M", null, show, null, true)).toEqual({
      kind: "refuse",
      reason: "mirror-row",
    });
    // Off the mirrors flag a `mirrorOf` node is just a normal (empty) node.
    expect(planJoinPrevious(i, "M", null, show, null, false)).toMatchObject({
      kind: "join",
      targetKey: "A",
      joinedText: "alpha",
    });
  });

  test("a mirror as the TARGET is allowed (appending edits the shared source)", () => {
    const t = [
      createNode({
        id: "S",
        parentId: "H",
        prevSiblingId: null,
        text: "source",
      }),
      createNode({
        id: "H",
        prevSiblingId: null,
        text: "home",
        collapsed: true,
      }),
      createNode({ id: "M", prevSiblingId: "H", mirrorOf: "S" }),
      createNode({ id: "B", prevSiblingId: "M", text: "bravo" }),
    ];
    const i = buildTreeIndex(t);
    expect(planJoinPrevious(i, "B", null, show, null, true)).toMatchObject({
      kind: "join",
      targetKey: "M",
      targetId: "M",
      targetContentId: "S",
      seamOffset: "source".length,
      joinedText: "sourcebravo",
    });
  });

  test("an EMPTY row above is removed instead — this node keeps its identity", () => {
    // The Enter-at-start shape (#326): a blank sibling sits above the node the
    // user is editing. Appending onto the blank would move the text (and every
    // bookmark / [[link]] / daily mapping) onto the blank's id; removing the
    // blank is the same thing on screen with identity left alone.
    const t = [
      createNode({ id: "blank", prevSiblingId: null, text: "" }),
      createNode({ id: "S", prevSiblingId: "blank", text: "hello" }),
    ];
    const i = buildTreeIndex(t);
    expect(planJoinPrevious(i, "S", null, show, null, false)).toEqual({
      kind: "remove-empty-target",
      targetKey: "blank",
      targetId: "blank",
      targetContentId: "blank",
    });
  });

  test("a WHITESPACE-only row above is a normal join, not a removal", () => {
    // Only genuinely empty counts. A row holding a space is content the user
    // typed, so it merges the ordinary way and the seam lands after it.
    const t = [
      createNode({ id: "sp", prevSiblingId: null, text: " " }),
      createNode({ id: "S", prevSiblingId: "sp", text: "hello" }),
    ];
    const i = buildTreeIndex(t);
    expect(planJoinPrevious(i, "S", null, show, null, false)).toMatchObject({
      kind: "join",
      targetId: "sp",
      seamOffset: 1,
      joinedText: " hello",
    });
  });

  test("a mirror of THIS node directly above it can't produce a self-join", () => {
    // M mirrors S and renders immediately above it, so the target's CONTENT
    // resolves back to S -- the source. Applied literally that plan would be
    // setText(S, …) then removeNode(S): the node and its text both gone. The
    // shell's guardMirrorSourceDelete refuses first today, but the planner must
    // never hand out a write-then-delete of the same node in the first place.
    const t = [
      createNode({ id: "M", prevSiblingId: null, mirrorOf: "S" }),
      createNode({ id: "S", prevSiblingId: "M", text: "source" }),
    ];
    const i = buildTreeIndex(t);
    expect(planJoinPrevious(i, "S", null, show, null, true)).toEqual({
      kind: "refuse",
      reason: "mirror-row",
    });
  });
});

test.each([false, true])(
  "removing a blank above a parent preserves its subtree (collapsed=%s)",
  (collapsed) => {
    const index = buildTreeIndex([
      createNode({ id: "blank", text: "" }),
      createNode({
        id: "parent",
        prevSiblingId: "blank",
        text: "parent",
        collapsed,
      }),
      createNode({ id: "child", parentId: "parent", text: "child" }),
    ]);
    expect(planJoinPrevious(index, "parent", null, show, null, false)).toEqual({
      kind: "remove-empty-target",
      targetKey: "blank",
      targetId: "blank",
      targetContentId: "blank",
    });
  },
);

test.each([" ", "previous"])(
  "a parent cannot join into nonempty text %j",
  (text) => {
    const index = buildTreeIndex([
      createNode({ id: "previous", text }),
      createNode({ id: "parent", prevSiblingId: "previous", text: "parent" }),
      createNode({ id: "child", parentId: "parent", text: "child" }),
    ]);
    expect(planJoinPrevious(index, "parent", null, show, null, false)).toEqual({
      kind: "refuse",
      reason: "has-children",
    });
  },
);

test.each([false, true])(
  "a blank with children is not deleted (collapsed=%s)",
  (collapsed) => {
    const index = buildTreeIndex([
      createNode({ id: "blank", text: "", collapsed }),
      createNode({ id: "child", parentId: "blank", text: "child" }),
      createNode({ id: "parent", prevSiblingId: "blank", text: "parent" }),
      createNode({ id: "grandchild", parentId: "parent", text: "grandchild" }),
    ]);
    expect(planJoinPrevious(index, "parent", null, show, null, false)).toEqual({
      kind: "refuse",
      reason: "has-children",
    });
    // A leaf may still join into its empty parent, but must not delete the parent
    // (and recursively itself) through the blank-removal plan.
    if (!collapsed)
      expect(
        planJoinPrevious(index, "child", null, show, null, false),
      ).toMatchObject({ kind: "join", targetId: "blank", seamOffset: 0 });
  },
);

test("a parent cannot remove a blank across a hidden row or a filter gap", () => {
  const index = buildTreeIndex([
    createNode({ id: "blank", text: "" }),
    createNode({
      id: "hidden",
      prevSiblingId: "blank",
      text: "hidden",
      completed: true,
    }),
    createNode({ id: "parent", prevSiblingId: "hidden", text: "parent" }),
    createNode({ id: "child", parentId: "parent", text: "child" }),
  ]);
  expect(
    planJoinPrevious(index, "parent", null, hideCompleted, null, false),
  ).toEqual({ kind: "refuse", reason: "hidden-between" });
  const filter = buildQueryFilter(
    index,
    null,
    "-hidden",
    show,
    buildFilterOperatorMap([]),
  )!;
  expect(planJoinPrevious(index, "parent", null, show, filter, false)).toEqual({
    kind: "refuse",
    reason: "hidden-between",
  });
});

test("blank removal inside a mirror keeps the target's render path", () => {
  const index = buildTreeIndex([
    createNode({ id: "source", text: "source" }),
    createNode({ id: "blank", parentId: "source", text: "" }),
    createNode({
      id: "parent",
      parentId: "source",
      prevSiblingId: "blank",
      text: "parent",
    }),
    createNode({ id: "child", parentId: "parent", text: "child" }),
    createNode({ id: "mirror", prevSiblingId: "source", mirrorOf: "source" }),
  ]);
  const plan = planJoinPrevious(
    index,
    rowKeyFor("mirror", "parent"),
    null,
    show,
    null,
    true,
  );
  expect(plan).toEqual({
    kind: "remove-empty-target",
    targetKey: rowKeyFor("mirror", "blank"),
    targetId: "blank",
    targetContentId: "blank",
  });
});
