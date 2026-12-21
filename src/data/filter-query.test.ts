import { describe, expect, test } from "bun:test";

import { queryOperators } from "../plugins/filter-operators";
import { CORE_FILTER_OPERATORS } from "./core-filter-operators";
import {
  buildFilterOperatorMap,
  buildFilterSuggestions,
  buildQueryFilter,
  caretToken,
  hasQuerySyntax,
  collectOperatorKeyInfos,
  type FilterOperator,
  parseFilterQuery,
  updateQueryFilter,
  tokenizeQuery,
  walkQueryNodes,
} from "./filter-query";
import { buildTreeIndex, createNode, type Node } from "./tree";
import { rowKeyFor } from "./visible-order";

const index = (nodes: Node[]) => buildTreeIndex(nodes);
const never = () => false;

test("ordered roots expand a shared mirror source once and keep the first path", () => {
  const roots = ["earlier", "later"];
  const tree = index([
    createNode({ id: "project" }),
    createNode({ id: "task", parentId: "project" }),
    ...roots.flatMap((id) => [
      createNode({ id }),
      createNode({ id: `mirror-${id}`, parentId: id, mirrorOf: "project" }),
    ]),
  ]);
  let visits = 0;
  const rows = walkQueryNodes(tree, roots, {
    deduplicate: true,
    isHidden(node) {
      if (node.id === "task") visits++;
      return false;
    },
  });
  const paths = Array.from(rows, ({ node, path }) => [
    ...path.map((n) => n.id),
    node.id,
  ]);
  expect(visits).toBe(1);
  expect(paths).toContainEqual(["earlier", "mirror-earlier", "task"]);
  expect(paths).toContainEqual(["later", "mirror-later"]);
});

test.each<[string, boolean]>([
  ["release checklist", false],
  ["co-op or C#", false],
  ["red OR blue", true],
  ['"release checklist"', true],
  ["release -draft", true],
  ["#launch", true],
  ["#", true],
  ["is:todo", true],
  ["highlight:", true],
  ["unknown:value", true],
  ["/\\d{4}/", true],
  ["and/or", false],
])("Find uses DQL syntax for %s: %s", (query, exact) => {
  expect(hasQuerySyntax(query)).toBe(exact);
});

// Exercise the registered pure operators, not handwritten predicate twins.
const ops = queryOperators;

test.each<[string, boolean, boolean]>([
  ["milk", true, true],
  ["#work", true, true],
  ["milk OR bread -#home", true, true],
  ["unknown:x", true, false],
  ["-bread", true, true],
  ["more", false, true],
  ["-more", false, false],
  ['"more milk"', false, true],
  ["#home OR more", false, true],
])(
  "field deltas preserve membership for %s: %s",
  (query, unchanged, matches) => {
    const before = createNode({ id: "a", text: "Milk #work" });
    const after = { ...before, text: "More milk #work" };
    const previous = buildQueryFilter(
      index([before]),
      null,
      query,
      never,
      ops,
    )!;
    const next = updateQueryFilter(
      index([after]),
      null,
      query,
      [{ before, after }],
      never,
      ops,
      previous,
      null,
    );
    expect(next === previous).toBe(unchanged);
    expect(next?.matchIds).toEqual(new Set(matches ? ["a"] : []));
    expect(next?.visibleIds).toEqual(new Set(matches ? ["a"] : []));
  },
);

test("field deltas fall back for branches, changing visibility and nonlocal dependencies", () => {
  const before = createNode({ id: "a", text: "Milk #work" });
  const after = { ...before, text: "More milk #work" };
  const tree = index([after]);
  const previous = buildQueryFilter(index([before]), null, "milk", never, ops)!;
  expect(
    updateQueryFilter(
      tree,
      null,
      "milk",
      [{ before, after }],
      (n) => n.text.startsWith("More"),
      ops,
      previous,
      null,
    ),
  ).toBeNull();
  const branched = index([after, createNode({ id: "child", parentId: "a" })]);
  expect(
    updateQueryFilter(
      branched,
      null,
      "more",
      [{ before, after }],
      never,
      ops,
      previous,
      null,
    ),
  ).toBeNull();

  // An operator can depend on another node, even when the edited node's own
  // result stays false. Never infer node-locality from one pair of results.
  const globalOps = buildFilterOperatorMap([
    {
      key: "has",
      values: ["milk"],
      description: "Index-dependent predicate",
      predicate: (node, current) =>
        node.id === "b" && current.byId.get("a")?.text === "Milk #work",
    },
  ]);
  expect(
    updateQueryFilter(
      tree,
      null,
      "has:milk",
      [{ before, after }],
      never,
      globalOps,
      previous,
      null,
    ),
  ).toBeNull();
  expect(
    updateQueryFilter(
      tree,
      null,
      "is:todo",
      [{ before, after }],
      never,
      ops,
      previous,
      null,
    ),
  ).toBeNull();
  const mirrored = index([after, createNode({ id: "m", mirrorOf: "a" })]);
  expect(
    updateQueryFilter(
      mirrored,
      null,
      "milk",
      [{ before, after }],
      never,
      ops,
      previous,
      null,
    ),
  ).toBeNull();
  expect(
    updateQueryFilter(
      tree,
      null,
      "",
      [{ before, after }],
      never,
      ops,
      previous,
      null,
    ),
  ).toBeNull();
});

test("leaf deltas preserve shared context, collapse, focus and immutable snapshots", () => {
  const root = createNode({ id: "root", text: "Project", collapsed: true });
  const a = createNode({ id: "a", parentId: "root", text: "Milk" });
  const b = createNode({
    id: "b",
    parentId: "root",
    prevSiblingId: "a",
    text: "Milk",
  });
  const tree = index([root, a, b]);
  const original = buildQueryFilter(tree, null, "milk", never, ops)!;
  const changedA = { ...a, text: "Bread" };
  tree.byId.set(a.id, changedA); // The store shares Maps with old wrappers.
  const first = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: a, after: changedA }],
    never,
    ops,
    original,
    null,
  )!;
  expect(first.matchIds).toEqual(new Set(["b"]));
  expect(first.visibleIds).toEqual(new Set(["root", "b"]));
  expect(original.matchIds).toEqual(new Set(["a", "b"]));
  expect(original.visibleIds).toEqual(new Set(["root", "a", "b"]));
  const changedB = { ...b, text: "Butter" };
  tree.byId.set(b.id, changedB);
  const last = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: b, after: changedB }],
    never,
    ops,
    first,
    null,
  )!;
  expect(last.visibleIds.size).toBe(0);
  expect(last.emptyMessage).toBeDefined();
  const together = updateQueryFilter(
    tree,
    null,
    "milk",
    [
      { before: a, after: changedA },
      { before: b, after: changedB },
    ],
    never,
    ops,
    original,
    null,
  )!;
  expect(together.visibleIds.size).toBe(0);
  expect(together.matchIds.size).toBe(0);
  const retained = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: b, after: changedB }],
    never,
    ops,
    first,
    "b",
  )!;
  expect(retained.visibleIds).toBe(first.visibleIds);
  expect(retained.matchIds).toBe(first.matchIds);
  expect(retained.retainedKey).toBe("b");
  tree.byId.set(b.id, b);
  const restored = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: changedB, after: b }],
    never,
    ops,
    retained,
    "b",
  )!;
  expect(restored.retainedKey).toBeUndefined();
  expect(restored.visibleIds).toBe(retained.visibleIds);
  const added = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: changedB, after: b }],
    never,
    ops,
    last,
    null,
  )!;
  expect(added.visibleIds).toEqual(new Set(["root", "b"]));
  expect(added.matchIds).toEqual(new Set(["b"]));
  expect(added.emptyMessage).toBeUndefined();
});

test("leaf membership respects revealed descendants, hidden ancestors and zoom scope", () => {
  for (const collapsed of [false, true]) {
    const root = createNode({ id: "root", text: "Milk", collapsed });
    const leaf = createNode({ id: "leaf", parentId: "root", text: "Milk" });
    const outside = createNode({ id: "outside", text: "Milk" });
    const hidden = createNode({ id: "hidden", completed: true });
    const hiddenLeaf = createNode({
      id: "hidden-leaf",
      parentId: "hidden",
      text: "Milk",
    });
    const tree = index([root, leaf, outside, hidden, hiddenLeaf]);
    const hide = (node: Node) => node.completed;
    const previous = buildQueryFilter(tree, null, "milk", hide, ops)!;
    const zoomed = buildQueryFilter(tree, "root", "milk", hide, ops)!;
    const changes = [leaf, outside, hiddenLeaf].map((before) => ({
      before,
      after: { ...before, text: "Bread" },
    }));
    for (const { after } of changes) tree.byId.set(after.id, after);
    const next = updateQueryFilter(
      tree,
      null,
      "milk",
      changes,
      hide,
      ops,
      previous,
      null,
    )!;
    expect(next.matchIds).toEqual(
      new Set(collapsed ? ["root"] : ["root", "leaf"]),
    );
    const scoped = updateQueryFilter(
      tree,
      "root",
      "milk",
      changes,
      hide,
      ops,
      zoomed,
      null,
    )!;
    expect(scoped.visibleIds.size).toBe(0); // A zoom root does not reveal children by matching.
    expect(scoped.emptyMessage).toBeDefined();
  }
});

test("a focus-only parent neither reveals unmatched leaves nor loses its context", () => {
  const parent = createNode({ id: "parent", text: "Project" });
  const leaf = createNode({ id: "leaf", parentId: "parent", text: "Milk" });
  const tree = index([parent, leaf]);
  const previous = buildQueryFilter(
    tree,
    null,
    "milk",
    never,
    ops,
    true,
    "parent",
  )!;
  const after = { ...leaf, text: "Bread" };
  tree.byId.set(leaf.id, after);
  const removed = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: leaf, after }],
    never,
    ops,
    previous,
    "parent",
  )!;
  expect(removed.visibleIds).toEqual(new Set(["parent"]));
  expect(removed.matchIds).toEqual(new Set(["parent"]));
  expect(removed.retainedKey).toBe("parent");
  tree.byId.set(leaf.id, leaf);
  const added = updateQueryFilter(
    tree,
    null,
    "milk",
    [{ before: after, after: leaf }],
    never,
    ops,
    removed,
    "parent",
  )!;
  expect(added.visibleIds).toEqual(new Set(["parent", "leaf"]));
  expect(added.matchIds).toEqual(new Set(["parent", "leaf"]));
  expect(added.retainedKey).toBe("parent");
});

test.each<[string, string | undefined, string[]]>([
  ["undefined is no tokens", undefined, []],
  ["whitespace only is no tokens", "   ", []],
  [
    "splits on whitespace runs",
    "#a  is:todo   word",
    ["#a", "is:todo", "word"],
  ],
  ["a quoted phrase is one token", 'a "b c" d', ["a", '"b c"', "d"]],
  ["a negated quoted phrase is one token", '-"b c"', ['-"b c"']],
  ["an unterminated quote runs to the end", 'a "b c', ["a", '"b c']],
])("tokenizeQuery: %s", (_name, input, expected) => {
  expect(tokenizeQuery(input)).toEqual(expected);
});

describe("mirror-aware DQL view filtering", () => {
  const tree = index([
    createNode({
      id: "source",
      text: "Task #dotflowy",
      isTask: true,
      origin: "Agent",
    }),
    createNode({
      id: "child",
      parentId: "source",
      text: "Nested match #child",
    }),
    createNode({ id: "today", prevSiblingId: "source", text: "Today" }),
    createNode({
      id: "mirror",
      parentId: "today",
      mirrorOf: "source",
      text: "stale",
      completed: true,
    }),
  ]);

  test("mirror conditions read source content but retain instance identity", () => {
    const filter = buildQueryFilter(
      tree,
      null,
      "is:todo -is:complete #dotflowy is:agent is:mirror",
      never,
      queryOperators,
    );
    expect(filter?.visibleIds).toEqual(
      new Set(["today", "mirror", rowKeyFor("mirror", "child")]),
    );
    expect(filter?.matchIds).toEqual(
      new Set(["mirror", rowKeyFor("mirror", "child")]),
    );
    expect(filter?.visibleIds.has("source")).toBe(false);
  });

  test("zoom-scoped matches reached through a mirror reveal view ancestors, not stored ancestors", () => {
    const filter = buildQueryFilter(
      tree,
      "today",
      "#child",
      never,
      queryOperators,
    );
    expect(filter?.visibleIds).toEqual(
      new Set(["mirror", rowKeyFor("mirror", "child")]),
    );
    expect(filter?.matchIds).toEqual(new Set([rowKeyFor("mirror", "child")]));
  });

  test("hidden and rollback-flag behavior follow the displayed content", () => {
    const hidden = buildQueryFilter(
      tree,
      "today",
      "#child",
      (node) => node.isTask,
      queryOperators,
    );
    expect(hidden?.visibleIds.size).toBe(0);
    const off = buildQueryFilter(
      tree,
      "today",
      "#dotflowy",
      never,
      queryOperators,
      false,
    );
    expect(off?.visibleIds.size).toBe(0);
  });

  test("focus retains only its render path, without revealing unrelated descendants", () => {
    const focusedKey = rowKeyFor("mirror", "child");
    const expanded = index([
      ...tree.byId.values(),
      createNode({ id: "grandchild", parentId: "child", text: "Unrelated" }),
    ]);
    const filter = buildQueryFilter(
      expanded,
      null,
      "absent",
      never,
      ops,
      true,
      focusedKey,
    );
    expect(filter?.visibleIds).toEqual(
      new Set(["today", "mirror", focusedKey]),
    );
    expect(filter?.matchIds).toEqual(new Set([focusedKey]));
    expect(filter?.retainedKey).toBe(focusedKey);
    expect(filter?.emptyMessage).toBeUndefined();

    const matching = buildQueryFilter(
      expanded,
      null,
      "#child",
      never,
      ops,
      true,
      focusedKey,
    );
    expect(matching?.retainedKey).toBeUndefined();
    expect(matching?.visibleIds.has(rowKeyFor(focusedKey, "grandchild"))).toBe(
      true,
    );
    const blurred = buildQueryFilter(expanded, null, "absent", never, ops);
    expect(blurred?.visibleIds.size).toBe(0);
    expect(blurred?.retainedKey).toBeUndefined();
    expect(blurred?.emptyMessage).toBeDefined();
    // Focus never overrides a separate visibility prune or a zoom scope.
    expect(
      buildQueryFilter(
        expanded,
        null,
        "absent",
        (n) => n.isTask,
        ops,
        true,
        focusedKey,
      )?.visibleIds.size,
    ).toBe(0);
    expect(
      buildQueryFilter(
        expanded,
        "source",
        "absent",
        never,
        ops,
        true,
        focusedKey,
      )?.visibleIds.size,
    ).toBe(0);
  });
});

describe("parseFilterQuery", () => {
  test("empty input yields no groups (no filter)", () => {
    expect(parseFilterQuery(undefined).groups).toEqual([]);
    expect(parseFilterQuery("   ").groups).toEqual([]);
  });

  test("spaces are AND: one group per term", () => {
    const q = parseFilterQuery("#a word");
    expect(q.groups).toHaveLength(2);
    expect(q.groups[0]!.terms[0]).toMatchObject({ type: "tag", tag: "#a" });
    expect(q.groups[1]!.terms[0]).toMatchObject({
      type: "text",
      value: "word",
    });
  });

  test("uppercase OR binds adjacent terms into one group, and chains", () => {
    const q = parseFilterQuery("#a OR #b #c");
    expect(q.groups.map((g) => g.terms.length)).toEqual([2, 1]);
    const chain = parseFilterQuery("a OR b OR c");
    expect(chain.groups.map((g) => g.terms.length)).toEqual([3]);
  });

  test("a dangling OR degrades to literal text", () => {
    expect(parseFilterQuery("OR").groups[0]!.terms[0]).toMatchObject({
      type: "text",
      value: "OR",
    });
    // trailing OR with nothing after it
    const q = parseFilterQuery("a OR");
    expect(q.groups).toHaveLength(2);
    expect(q.groups[1]!.terms[0]).toMatchObject({ type: "text", value: "OR" });
  });

  test("leading - negates any term shape", () => {
    const q = parseFilterQuery('-word -#a -is:todo -"a b"');
    expect(q.groups.map((g) => g.terms[0]!.negated)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  test("a quoted phrase is literal text, escaping OR and operators", () => {
    const q = parseFilterQuery('"is:todo OR x"');
    expect(q.groups).toHaveLength(1);
    expect(q.groups[0]!.terms[0]).toMatchObject({
      type: "text",
      value: "is:todo OR x",
    });
  });

  test("key:value parses to an operator term with lowercased value", () => {
    const q = parseFilterQuery("is:TODO");
    expect(q.groups[0]!.terms[0]).toMatchObject({
      type: "operator",
      key: "is",
      value: "todo",
      raw: "is:TODO",
    });
  });

  test("bare key: has a null value", () => {
    expect(parseFilterQuery("highlight:").groups[0]!.terms[0]).toMatchObject({
      type: "operator",
      key: "highlight",
      value: null,
    });
  });

  test("a bare # is not a tag (falls to text)", () => {
    expect(parseFilterQuery("#").groups[0]!.terms[0]).toMatchObject({
      type: "text",
      value: "#",
    });
  });
});

test("PR numbers and colors search visible text while tags match whole names", () => {
  const tree = index([
    createNode({ id: "pr", text: "Review #123 #3D" }),
    createNode({
      id: "label",
      text: "[PR #123 #ff5733](https://example.com) #3Design",
    }),
    createNode({ id: "other", text: "Review #124 #3d" }),
  ]);
  const matches = (q: string) =>
    buildQueryFilter(tree, null, q, never, ops)!.matchIds;
  expect(matches("#123")).toEqual(new Set(["pr", "label"]));
  expect(matches("#FF5733")).toEqual(new Set(["label"]));
  expect(matches("#3D -#123")).toEqual(new Set(["other"]));
  expect(matches("#3D")).toEqual(new Set(["pr", "other"]));
});

// Exact-text options. Each row's texts include a near miss that a wrong
// implementation (plain substring, ignored case, literal slashes) would match.
test.each<[string, string[]]>([
  ["word:cat", ["Cat food", "the cat.", "typo: /(a+)+/ or /(cat/"]],
  ['word:"cat food"', ["Cat food"]],
  [
    "-word:cat",
    [
      "concatenate",
      "Category",
      "API docs",
      "rapid api",
      "2026-12-10 standup",
      "我在北京工作",
    ],
  ],
  // Chinese has no spaces, so its characters never extend a word.
  ["word:北京", ["我在北京工作"]],
  ["case:API", ["API docs"]],
  ["/\\d{4}-\\d{2}/", ["2026-12-10 standup"]],
  ["/^cat/", ["Cat food", "Category"]],
  [
    "/(?:ca)+t/",
    [
      "Cat food",
      "concatenate",
      "Category",
      "the cat.",
      "typo: /(a+)+/ or /(cat/",
    ],
  ],
  // Unsafe or invalid patterns stay literal text, like an unknown operator.
  ["/(a+)+/", ["typo: /(a+)+/ or /(cat/"]],
  ["/((c)+)*/", []],
  ["/(cat/", ["typo: /(a+)+/ or /(cat/"]],
])("exact-text option %s", (query, expected) => {
  const texts = [
    "Cat food",
    "concatenate",
    "Category",
    "the cat.",
    "API docs",
    "rapid api",
    "2026-12-10 standup",
    "typo: /(a+)+/ or /(cat/",
    "我在北京工作",
  ];
  const tree = index(texts.map((text, i) => createNode({ id: `${i}`, text })));
  const filter = buildQueryFilter(tree, null, query, never, ops);
  expect([...filter!.matchIds].map((id) => texts[Number(id)])).toEqual(
    expected,
  );
});

// Link domains. Near misses: a lookalike host, a domain only in a
// visible label, and a host that merely contains the label as a substring.
test.each<[string, string[]]>([
  // Plain words match a folded link's host as well as its visible label.
  [
    "github",
    [
      "[Deploy notes](https://github.com/a/b)",
      "https://gist.github.com/x",
      "notgithub.com mention",
      "[x](https://mygithub.dev)",
      "[io](https://cameron.github.io)",
    ],
  ],
  [
    "site:github.com",
    ["[Deploy notes](https://github.com/a/b)", "https://gist.github.com/x"],
  ],
  [
    "site:https://www.github.com/a",
    ["[Deploy notes](https://github.com/a/b)", "https://gist.github.com/x"],
  ],
  [
    "site:github",
    [
      "[Deploy notes](https://github.com/a/b)",
      "https://gist.github.com/x",
      "[io](https://cameron.github.io)",
    ],
  ],
  [
    "-site:github.com",
    [
      "notgithub.com mention",
      "[x](https://mygithub.dev)",
      "[io](https://cameron.github.io)",
    ],
  ],
  // Options read the visible text only, so folded links do not match.
  ["case:github", ["https://gist.github.com/x", "notgithub.com mention"]],
])("link domain %s", (query, expected) => {
  const texts = [
    "[Deploy notes](https://github.com/a/b)",
    "https://gist.github.com/x",
    "notgithub.com mention",
    "[x](https://mygithub.dev)",
    "[io](https://cameron.github.io)",
  ];
  const tree = index(texts.map((text, i) => createNode({ id: `${i}`, text })));
  const filter = buildQueryFilter(tree, null, query, never, ops);
  expect([...(filter?.matchIds ?? [])].map((id) => texts[Number(id)])).toEqual(
    expected,
  );
});

describe("buildFilterOperatorMap", () => {
  // A shared key with different values is allowed: the module-level `ops`
  // above already folds three owners' `is` values without throwing.
  test("a duplicate (key, value) pair throws at load", () => {
    expect(() =>
      buildFilterOperatorMap([
        { key: "is", values: ["todo"], description: "", predicate: () => true },
        { key: "is", values: ["todo"], description: "", predicate: () => true },
      ]),
    ).toThrow();
  });

  test("a duplicate bare claim throws", () => {
    const bare: FilterOperator = {
      key: "highlight",
      bare: true,
      description: "",
      predicate: () => true,
    };
    expect(() => buildFilterOperatorMap([bare, bare])).toThrow();
  });
});

// The operators the autocomplete tests read: core kind values + inline twins of
// the plugin operators (so `is` folds three owners' values, `highlight` paints).
const AUTOCOMPLETE_OPS: FilterOperator[] = [
  ...CORE_FILTER_OPERATORS,
  { key: "is", values: ["complete"], description: "", predicate: () => true },
  { key: "is", values: ["agent"], description: "", predicate: () => true },
  {
    key: "has",
    values: ["link"],
    description: "Has a link",
    predicate: () => true,
  },
  {
    key: "highlight",
    values: ["red", "blue"],
    bare: true,
    swatch: true,
    description: "Highlighted",
    predicate: () => true,
  },
];

describe("collectOperatorKeyInfos", () => {
  const infos = collectOperatorKeyInfos(AUTOCOMPLETE_OPS);
  const is = infos.find((i) => i.key === "is")!;

  test("folds shared-key values and bare/swatch flags into one entry", () => {
    expect(infos.map((i) => i.key)).toEqual(["is", "has", "highlight"]);
    expect(is.values).toEqual([
      "todo",
      "bullet",
      "paragraph",
      "embed",
      "numbered",
      "mirror",
      "complete",
      "agent",
    ]);
    const hl = infos.find((i) => i.key === "highlight")!;
    expect(hl.bare).toBe(true);
    expect(hl.swatch).toBe(true);
    expect(is.bare).toBe(false);
    expect(is.swatch).toBe(false);
  });

  test("description is the FIRST-registered operator's", () => {
    const [info] = collectOperatorKeyInfos([
      { key: "k", values: ["a"], description: "first", predicate: () => true },
      { key: "k", values: ["b"], description: "second", predicate: () => true },
    ]);
    expect(info!.description).toBe("first");
  });
});

test.each<
  [string, string, number, { token: string; start: number; end: number }]
>([
  [
    "the chunk containing the caret",
    "is:todo #work",
    3,
    { token: "is:todo", start: 0, end: 7 },
  ],
  [
    "the second chunk",
    "is:todo #work",
    11,
    { token: "#work", start: 8, end: 13 },
  ],
  ["an empty token between spaces", "a  b", 2, { token: "", start: 2, end: 2 }],
  [
    "an out-of-range caret clamps",
    "abc",
    99,
    { token: "abc", start: 0, end: 3 },
  ],
])("caretToken: %s", (_name, text, caret, expected) => {
  expect(caretToken(text, caret)).toEqual(expected);
});

describe("buildFilterSuggestions", () => {
  const infos = collectOperatorKeyInfos(AUTOCOMPLETE_OPS);
  const tags = ["#home", "#work", "#workflow"];
  const build = (token: string) => buildFilterSuggestions(token, infos, tags);

  test("empty token = the cheat sheet (keys + a #tag row)", () => {
    const s = build("");
    expect(s.map((r) => r.label)).toEqual([
      "is:",
      "has:",
      "highlight:",
      "#tag",
    ]);
    // A cheat-sheet key inserts `key:` with NO trailing space (chains to values).
    expect(s[0]!.insert).toBe("is:");
    expect(s.at(-1)!.insert).toBe("#");
  });

  test("a partial key filters the cheat sheet by prefix (no #tag row)", () => {
    expect(build("hi").map((r) => r.label)).toEqual(["highlight:"]);
  });

  test("`key:` lists that key's values (complete term + trailing space)", () => {
    const s = build("is:");
    expect(s.map((r) => r.label)).toEqual([
      "is:todo",
      "is:bullet",
      "is:paragraph",
      "is:embed",
      "is:numbered",
      "is:mirror",
      "is:complete",
      "is:agent",
    ]);
    expect(s[0]!.insert).toBe("is:todo ");
  });

  test("`key:partial` filters values by prefix", () => {
    expect(build("is:co").map((r) => r.label)).toEqual(["is:complete"]);
  });

  test("a bare-owning key offers its bare form + swatches", () => {
    const s = build("highlight:");
    expect(s[0]!.label).toBe("highlight:"); // the bare (any) form
    expect(s[0]!.insert).toBe("highlight: ");
    const red = s.find((r) => r.label === "highlight:red")!;
    expect(red.swatch).toBe("red");
  });

  test("`#partial` = tag corpus by case-insensitive substring", () => {
    const s = build("#work");
    expect(s.map((r) => r.label)).toEqual(["#work", "#workflow"]);
    expect(s[0]!.display).toBe("tag");
    expect(s[0]!.tag).toBe("work");
    expect(s[0]!.insert).toBe("#work ");
  });

  test("a leading `-` is transparent but rides the insert", () => {
    expect(build("-is:").map((r) => r.insert)).toContain("-is:todo ");
    expect(build("-#wor")[0]!.insert).toBe("-#work ");
  });

  test("an unknown key and a quoted phrase yield nothing", () => {
    expect(build("nope:x")).toEqual([]);
    expect(build('"phrase')).toEqual([]);
  });
});

describe("buildQueryFilter", () => {
  // r -> c -> g(#x, "match")
  const r = createNode({ id: "r", text: "root" });
  const c = createNode({ id: "c", parentId: "r", text: "middle" });
  const g = createNode({ id: "g", parentId: "c", text: "#x match" });
  const base = index([r, c, g]);

  test("no query = no filter (null)", () => {
    expect(buildQueryFilter(base, "r", "", never, ops)).toBeNull();
    expect(buildQueryFilter(base, "r", undefined, never, ops)).toBeNull();
  });

  test("free text is a case-insensitive substring over flattened text", () => {
    const f = buildQueryFilter(base, "r", "MATCH", never, ops)!;
    expect(f.matchIds).toEqual(new Set(["g"]));
  });

  test("free text matches a folded link's label, not its url", () => {
    const l = createNode({
      id: "l",
      parentId: "r",
      text: "see [Docs](http://x)",
    });
    const tree = index([r, l]);
    expect(buildQueryFilter(tree, "r", "docs", never, ops)!.matchIds).toEqual(
      new Set(["l"]),
    );
    // the url is not part of the reading text
    expect(buildQueryFilter(tree, "r", "http", never, ops)!.matchIds.size).toBe(
      0,
    );
  });

  test("node-kind operators follow the tie-break", () => {
    const tree = index([
      r,
      createNode({ id: "t", parentId: "r", text: "t", isTask: true }),
      createNode({ id: "b", parentId: "r", text: "b" }),
      createNode({ id: "p", parentId: "r", text: "p", kind: "paragraph" }),
      createNode({ id: "n", parentId: "r", text: "n", kind: "numbered" }),
      // Illegal pair (stale client): kind wins, so this is a paragraph.
      createNode({
        id: "x",
        parentId: "r",
        text: "x",
        isTask: true,
        kind: "paragraph",
      }),
    ]);
    const ids = (q: string) =>
      buildQueryFilter(tree, "r", q, never, ops)!.matchIds;
    expect(ids("is:todo")).toEqual(new Set(["t"]));
    expect(ids("is:bullet")).toEqual(new Set(["b"]));
    expect(ids("is:paragraph")).toEqual(new Set(["p", "x"]));
    expect(ids("is:numbered")).toEqual(new Set(["n"]));
  });

  test("is:mirror, is:complete, is:agent, has:link, highlight predicates", () => {
    const mir = createNode({
      id: "m",
      parentId: "r",
      text: "m",
      mirrorOf: "s",
    });
    const done = createNode({
      id: "d",
      parentId: "r",
      text: "from:claude from:cla",
      completed: true,
    });
    const agent = createNode({
      id: "a",
      parentId: "r",
      text: "a",
      origin: "Claude",
    });
    // Externally sent captures carry an origin but are not AI-created.
    const sent = createNode({
      id: "s1",
      parentId: "r",
      text: "s1",
      origin: "Sandbar Stream",
    });
    const shortcut = createNode({
      id: "s2",
      parentId: "r",
      text: "s2",
      origin: "Apple Shortcut",
    });
    // A person's CLI write is not AI; an agent driving the CLI names itself.
    const cli = createNode({
      id: "c1",
      parentId: "r",
      text: "c1",
      origin: "Dotflowy CLI",
    });
    const cliAgent = createNode({
      id: "c2",
      parentId: "r",
      text: "c2",
      origin: " Claude CODE ",
    });
    const legacy = createNode({
      id: "old",
      parentId: "r",
      origin: "MCP Inspector",
    });
    const link = createNode({ id: "k", parentId: "r", text: "[x](http://y)" });
    const hl = createNode({ id: "h", parentId: "r", text: "==note==" });
    const red = createNode({ id: "rd", parentId: "r", text: "==🔴hot==" });
    const tree = index([
      r,
      mir,
      done,
      agent,
      sent,
      shortcut,
      createNode({ id: "voice", parentId: "r", origin: "Voicenotes" }),
      cli,
      cliAgent,
      legacy,
      link,
      hl,
      red,
    ]);
    const ids = (q: string) =>
      buildQueryFilter(tree, "r", q, never, ops)!.matchIds;
    expect(ids("is:mirror")).toEqual(new Set(["m"]));
    expect(ids("is:complete")).toEqual(new Set(["d"]));
    expect(ids("is:agent")).toEqual(new Set(["a", "c2", "old", "voice"]));
    expect(ids("from:voicenotes")).toEqual(new Set(["voice"]));
    expect(ids('from:"mcp inspector"')).toEqual(new Set(["old"]));
    expect(ids("FROM:Claude")).toEqual(new Set(["a"]));
    expect(ids("from:claude-code")).toEqual(new Set(["c2"]));
    expect(ids("from:cla")).toEqual(new Set());
    expect(ids("from:sandbar OR from:shortcut")).toEqual(new Set(["s1", "s2"]));
    expect(ids("from:dotflowy-cli")).toEqual(new Set(["c1"]));
    expect(ids("from:sandbar OR from:shortcut -from:shortcut")).toEqual(
      new Set(["s1"]),
    );
    expect(ids("has:link")).toEqual(new Set(["k"]));
    expect(ids("highlight:")).toEqual(new Set(["h", "rd"])); // any highlight
    expect(ids("highlight:red")).toEqual(new Set(["rd"]));
    expect(ids("highlight:blue")).toEqual(new Set(["h"])); // bare run = blue
  });

  test("registering a creator keeps quoted searches distinct from literal slugs", () => {
    const tree = index([
      r,
      createNode({ id: "bot", parentId: "r", origin: "Grok Bot" }),
      createNode({ id: "literal", parentId: "r", origin: "Grok-Bot" }),
      createNode({ id: "chat", parentId: "r", origin: "Grok" }),
    ]);
    const ids = (q: string) =>
      buildQueryFilter(tree, "r", q, never, ops)!.matchIds;
    expect(ids('from:"GROK BOT"')).toEqual(new Set(["bot"]));
    expect(ids('from:"grok-bot"')).toEqual(new Set(["literal"]));
    expect(ids("from:grok-bot")).toEqual(new Set(["bot"]));
  });

  test("has:children includes collapsed parents and mirrors, but not leaves", () => {
    const tree = index([
      r,
      createNode({ id: "parent", parentId: "r", collapsed: true }),
      createNode({ id: "child", parentId: "parent", completed: true }),
      createNode({
        id: "mirror",
        parentId: "r",
        mirrorOf: "parent",
        collapsed: true,
      }),
      createNode({ id: "leaf", parentId: "r", text: "has:children" }),
    ]);
    const ids = (q: string) =>
      buildQueryFilter(tree, "r", q, never, ops)!.matchIds;
    expect(ids("has:children")).toEqual(new Set(["parent", "mirror"]));
    expect(ids("-has:children")).toEqual(
      new Set(["child", "mirror\u0001child", "leaf"]),
    );
  });

  test("negation, AND, and OR combine as expected", () => {
    const a = createNode({
      id: "a",
      parentId: "r",
      text: "alpha",
      isTask: true,
    });
    const b = createNode({ id: "b", parentId: "r", text: "bravo" });
    const cc = createNode({ id: "cc", parentId: "r", text: "alpha bravo" });
    const tree = index([r, a, b, cc]);
    const ids = (q: string) =>
      buildQueryFilter(tree, "r", q, never, ops)!.matchIds;
    // AND: contains "alpha" AND is a todo
    expect(ids("alpha is:todo")).toEqual(new Set(["a"]));
    // NOT: contains "alpha" but not a todo
    expect(ids("alpha -is:todo")).toEqual(new Set(["cc"]));
    // OR: alpha OR bravo -> all three
    expect(ids("alpha OR bravo")).toEqual(new Set(["a", "b", "cc"]));
  });

  test("an unknown operator degrades to a free-text match on its raw source", () => {
    const n = createNode({
      id: "n",
      parentId: "r",
      text: "talk about is:foo now",
    });
    const tree = index([r, n]);
    // is:foo isn't registered, so it matches the literal substring "is:foo"
    expect(buildQueryFilter(tree, "r", "is:foo", never, ops)!.matchIds).toEqual(
      new Set(["n"]),
    );
  });

  describe("a match reveals its subtree", () => {
    // r -> c -> g(match) -> d -> e
    const g2 = createNode({ id: "g", parentId: "c", text: "#x" });
    const d = createNode({ id: "d", parentId: "g", text: "child" });
    const e = createNode({ id: "e", parentId: "d", text: "grandchild" });

    test("descendants render undimmed; ancestors stay dimmed context", () => {
      const tree = index([r, c, g2, d, e]);
      const f = buildQueryFilter(tree, "r", "#x", never, ops)!;
      // visible: match + ancestors (c) + revealed descendants (d, e)
      expect(f.visibleIds).toEqual(new Set(["c", "g", "d", "e"]));
      // undimmed: match + its descendants; c (ancestor) is NOT in matchIds
      expect(f.matchIds).toEqual(new Set(["g", "d", "e"]));
      expect(f.matchIds.has("c")).toBe(false);
      expect(f.emptyMessage).toBeUndefined();
    });

    test("a collapsed match hides its descendants (collapse respected)", () => {
      const gCollapsed = createNode({
        id: "g",
        parentId: "c",
        text: "#x",
        collapsed: true,
      });
      const tree = index([r, c, gCollapsed, d, e]);
      const f = buildQueryFilter(tree, "r", "#x", never, ops)!;
      expect(f.visibleIds).toEqual(new Set(["c", "g"]));
      expect(f.matchIds).toEqual(new Set(["g"]));
    });

    test("a match deep inside a collapsed subtree is still revealed", () => {
      // g collapsed, but e independently matches -> revealed with its ancestors
      const gCollapsed = createNode({
        id: "g",
        parentId: "c",
        text: "plain",
        collapsed: true,
      });
      const d2 = createNode({ id: "d", parentId: "g", text: "plain" });
      const eMatch = createNode({ id: "e", parentId: "d", text: "#x deep" });
      const tree = index([r, c, gCollapsed, d2, eMatch]);
      const f = buildQueryFilter(tree, "r", "#x", never, ops)!;
      expect(f.matchIds).toEqual(new Set(["e"]));
      expect(f.visibleIds).toEqual(new Set(["c", "g", "d", "e"]));
    });
  });
});
