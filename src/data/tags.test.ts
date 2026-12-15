import { expect, test } from "bun:test";

import {
  collectAllTags,
  collectTagCorpus,
  parseTags,
  validateOutlineSearch,
} from "./tags";
import { buildTreeIndex, createNode, type Node } from "./tree";

// The `?q=` query grammar (parse + build) moved to filter-query.ts (ADR 0047);
// its tests live in filter-query.test.ts. This file keeps the pure tag layer.

const index = (nodes: Node[]) => buildTreeIndex(nodes);

test("collectAllTags deduplicates and sorts case-insensitively, excluding a node's contribution", () => {
  const tree = index([
    createNode({ id: "1", text: "#alpha #beta" }),
    createNode({ id: "2", text: "#Alpha" }), // case variant of #alpha
    createNode({ id: "3", text: "plain text, no tags" }),
  ]);

  expect(collectAllTags(tree)).toEqual(["#alpha", "#beta"]);
  // dropping node 1 leaves only node 2's #Alpha (its own casing wins now)
  expect(collectAllTags(tree, "1")).toEqual(["#Alpha"]);
});

test.each([
  ["**#discipleship**", ["#discipleship"]],
  ["==#discipleship==", ["#discipleship"]],
  ["==🔴#discipleship==", ["#discipleship"]],
  ["__#discipleship__", ["#discipleship"]],
  ["_#discipleship_", ["#discipleship"]],
  ["~~#discipleship~~", ["#discipleship"]],
  ["~#discipleship~", ["#discipleship"]],
  ["||**#discipleship**||", ["#discipleship"]],
  ["word==#discipleship==", ["#discipleship"]],
  ["word**#discipleship**", []],
  ["**#foo_bar** #foo_bar", ["#foo_bar"]],
  [
    "PR #123, **#456** #１２３ #3D #2026-plan #q2",
    ["#3D", "#2026-plan", "#q2"],
  ],
  ["#1. #2: #3! #4? #5… #6", []],
  ["#- #___ #123- #12_34 #2026-01-01 #_ok #-東京", ["#_ok", "#-東京"]],
  ["#FF5733, **#0aBcDe80** #abcde1 #1abcdef0; #12345f", []],
  ["#f0a #f0a8 #abcdef #deadbeef", ["#f0a", "#f0a8", "#abcdef", "#deadbeef"]],
  [
    "#ff5733a #ff5733-2 #ff573380東京 #g12345",
    ["#ff5733a", "#ff5733-2", "#ff573380東京", "#g12345"],
  ],
  [
    "# Heading ##topic \\#literal C#sharp org/repo#issue https://x.test/#part",
    [],
  ],
  ["#café,\n#東京。\t#важно!", ["#café", "#東京", "#важно"]],
  ["`#literal` [#label](https://example.com/#fragment)", []],
] as const)("format-aware tags in %s", (source, expected) => {
  expect(parseTags(source)).toEqual([...expected]);
});

test("tagCorpus collects distinct case-folded tags, counting tagged nodes", () => {
  const tree = index([
    createNode({ id: "1", text: "#alpha #beta" }),
    createNode({ id: "2", text: "#Alpha" }), // case variant of #alpha
    createNode({ id: "3", text: "plain text, no tags" }),
    createNode({ id: "4", text: "#gamma #gamma" }), // repeated tag, one node
  ]);
  expect(collectTagCorpus(tree.tagCorpus)).toEqual([
    "#alpha",
    "#beta",
    "#gamma",
  ]);
  // Counts tagged nodes, not just presence.
  expect(tree.tagCorpus.get("#alpha")?.count).toBe(2);
  expect(tree.tagCorpus.get("#beta")?.count).toBe(1);
  expect(tree.tagCorpus.get("#gamma")?.count).toBe(1);
  expect(collectTagCorpus(index([]).tagCorpus)).toEqual([]);
});

test("validateOutlineSearch keeps a trimmed string q, otherwise returns {}", () => {
  expect(validateOutlineSearch({ q: "#a" })).toEqual({ q: "#a" });
  expect(validateOutlineSearch({ q: "  #a  " })).toEqual({ q: "#a" });
  expect(validateOutlineSearch({ q: "   " })).toEqual({});
  expect(validateOutlineSearch({ q: 123 })).toEqual({});
  expect(validateOutlineSearch({})).toEqual({});
});
