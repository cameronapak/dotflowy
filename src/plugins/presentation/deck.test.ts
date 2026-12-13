import { expect, test } from "bun:test";

import { buildTreeIndex, createNode } from "../../data/tree";
import { buildDeck } from "./deck";

test("a locked outline reveals titles alone and returns to the overview between branches", () => {
  const tree = buildTreeIndex([
    createNode({ id: "root", text: "Plan", locked: true }),
    createNode({ id: "a", parentId: "root", text: "First", collapsed: true }),
    createNode({
      id: "b",
      parentId: "root",
      prevSiblingId: "a",
      text: "Second",
    }),
    createNode({ id: "c", parentId: "a", text: "Detail" }),
    createNode({ id: "d", parentId: "b", text: "Other" }),
  ]);
  const steps = buildDeck(tree, "root", () => false, null);
  expect(steps.map(({ title, count }) => [title.label, count])).toEqual([
    ["Plan", 0],
    ["Plan", 1],
    ["Plan", 2],
    ["First", 0],
    ["First", 1],
    ["Plan", 2],
    ["Second", 0],
    ["Second", 1],
  ]);
  expect(tree.byId.get("root")?.locked).toBe(true);
  expect(tree.byId.get("a")?.collapsed).toBe(true);
});

test("a mirror shows its source with hidden tasks omitted and linked spoilers redacted", () => {
  const tree = buildTreeIndex([
    createNode({ id: "root", text: "**Plan**" }),
    createNode({ id: "copy", mirrorOf: "root" }),
    createNode({
      id: "a",
      parentId: "root",
      text: "[[n_demo_person]] ||secret||",
    }),
    createNode({
      id: "b",
      parentId: "root",
      text: "Done",
      completed: true,
      isTask: true,
    }),
    createNode({ id: "n_demo_person", text: "Name ||secret||" }),
  ]);
  const steps = buildDeck(tree, "copy", (n) => n.completed, null);
  expect(steps).toHaveLength(2);
  expect(steps[0]!.title.label).toBe("Plan");
  expect(steps[0]!.title.children.map((c) => c.label)).toEqual([
    "Name [spoiler] [spoiler]",
  ]);
});
