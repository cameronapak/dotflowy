/**
 * Pure-logic tests for the shared OPML export core (src/data/opml-export.ts):
 * the Workflowy dialect (`_complete` present-iff-true, two-layer
 * escaping, `&#10;`), the invented extensions (`_task`, `_kind`, the mirror
 * dialect), the inline inverse projections, and the acceptance round-trip -- a
 * mirror-bearing export re-imports with the mirror RE-LINKED.
 */

import { expect, test } from "bun:test";
import { Effect } from "effect";

import type { ChangeOp, Node } from "./wire-schema";

import { exportOpml } from "./opml-export";
import {
  OpmlEmpty,
  OpmlImportTooLarge,
  parseOpml,
  planOpmlImport,
  type OpmlImportResult,
} from "./opml-import";
import { buildTreeIndex, createNode } from "./tree";

const exportNodes = (nodes: Node[], rootId: string | null = null): string =>
  exportOpml(buildTreeIndex(nodes), rootId, { title: "t" });
const reimport = (opml: string): OpmlImportResult =>
  Effect.runSync(parseOpml(opml));

test("OPML carries literal link brackets without reporting data loss", () => {
  const text =
    "[[APP-11] Fix](https://one.test) [Close \\] here](https://two.test)";
  const out = exportNodes([createNode({ id: "a", text })]);
  expect(out).toContain("&gt;Close ] here&lt;/a&gt;");
  const { forest, report } = reimport(out);
  expect(forest[0]!.text).toBe(text);
  expect(report.degradedTotal).toBe(0);
});

test("numbered kinds and mirrors round-trip without contradictory task flags", () => {
  const out = exportNodes([
    createNode({
      id: "source",
      text: "step",
      kind: "numbered",
      isTask: true,
      completed: true,
    }),
    createNode({ id: "mirror", prevSiblingId: "source", mirrorOf: "source" }),
  ]);
  expect(out.match(/_kind="numbered"/g)).toHaveLength(2);
  expect(out).not.toContain('_task="true"');
  const { forest, report } = reimport(out);
  expect(forest[0]).toMatchObject({
    text: "step",
    kind: "numbered",
    isTask: false,
    completed: true,
  });
  expect(forest[1]).toMatchObject({
    kind: "numbered",
    isTask: false,
    mirrorOfOpmlId: "source",
  });
  expect(report.mirrorsLinked).toBe(1);
});

test("document shape: shell, present-iff-true flags, no view state, zoom scope", () => {
  const nodes = [
    createNode({
      id: "a",
      text: "alpha",
      collapsed: true,
      bookmarkedAt: 1234567,
      origin: "test-agent",
    }),
    createNode({
      id: "b",
      parentId: "a",
      text: "bravo",
      isTask: true,
      completed: true,
    }),
    createNode({
      id: "p",
      parentId: "a",
      prevSiblingId: "b",
      text: "prose",
      kind: "paragraph",
    }),
    createNode({
      id: "embed",
      prevSiblingId: "a",
      text: "https://example.com/post/1",
      kind: "embed",
    }),
  ];
  const out = exportOpml(buildTreeIndex(nodes), null, { title: "R&D <plan>" });

  expect(out).toContain('<?xml version="1.0"?>');
  expect(out).toContain('<opml version="2.0">');
  expect(out).toContain("<title>R&amp;D &lt;plan&gt;</title>");
  expect(out).toContain(
    '<outline _complete="true" _task="true" text="bravo" />',
  );
  // Paragraph and Embed kinds carry their explicit export identities.
  expect(out).toContain('<outline _kind="paragraph" text="prose" />');
  expect(out).toContain('_kind="embed" text="https://example.com/post/1"');
  // The parent has no flag set, so no attribute noise -- and its view state
  // and provenance stay out of the file.
  expect(out).toContain('<outline text="alpha">');
  for (const dropped of [
    "collapsed",
    "bookmarked",
    "origin",
    "test-agent",
    "createdAt",
    "1234567",
  ]) {
    expect(out).not.toContain(dropped);
  }

  // A zoom root scopes the export, root included.
  const zoomed = exportNodes(nodes, "b");
  expect(zoomed).toContain("bravo");
  expect(zoomed).not.toContain("alpha");
});

test("escaping: a literal < double-escapes (byte-matching Workflowy) and round-trips", () => {
  const text = `a < b & "c" 'd' > e`;
  const out = exportNodes([createNode({ id: "a", text })]);
  expect(out).toContain(
    'text="a &amp;lt; b &amp;amp; &amp;quot;c&amp;quot; &#39;d&#39; &amp;gt; e"',
  );
  expect(reimport(out).forest[0]!.text).toBe(text);
});

test("escaping: a newline in text is &#10;", () => {
  expect(exportNodes([createNode({ id: "a", text: "one\ntwo" })])).toContain(
    'text="one&#10;two"',
  );
});

test.each<[string, string, string[], string[]?]>([
  [
    "emphasis, code, and links project to Workflowy HTML",
    "**b** *i* ~u~ ~~s~~ `c` [l](https://e.com)",
    [
      "&lt;b&gt;b&lt;/b&gt;",
      "&lt;i&gt;i&lt;/i&gt;",
      "&lt;u&gt;u&lt;/u&gt;",
      "&lt;s&gt;s&lt;/s&gt;",
      "&lt;code&gt;c&lt;/code&gt;",
      "&lt;a href=&quot;https://e.com&quot;&gt;l&lt;/a&gt;",
    ],
  ],
  [
    "a javascript: link exports as its label with no anchor",
    "[x](javascript:alert%281%29) [y](JaVaScRiPt:alert%281%29)",
    ['text="x y"'],
    ["&lt;a", "javascript", "JaVaScRiPt"],
  ],
  [
    "highlights project to bc-* classes (bare blue -> bc-sky)",
    "==plain== and ==🔴hot==",
    [
      "&lt;mark class=&quot;colored bc-sky&quot;&gt;plain&lt;/mark&gt;",
      "&lt;mark class=&quot;colored bc-red&quot;&gt;hot&lt;/mark&gt;",
    ],
    ["🔴"],
  ],
  [
    "the date token rebuilds <time start...> with a regenerated display",
    "due [[2026-07-08]]",
    [
      "&lt;time startYear=&quot;2026&quot; startMonth=&quot;7&quot; startDay=&quot;8&quot;&gt;Wed, Jul 8, 2026&lt;/time&gt;",
    ],
  ],
  [
    "the token time carries into startHour",
    "[[2024-02-03 13:00]]",
    ["startHour=&quot;13&quot;", "at 1:00pm"],
    ["startMinute"],
  ],
  [
    "Bible refs project to route.bible links",
    "read John 3:16 today",
    ["route.bible", "&gt;John 3:16&lt;/a&gt;"],
  ],
  [
    "#tags and literal markers pass through as plain text",
    "#tag and a lone * star",
    ['text="#tag and a lone * star"'],
  ],
])("inline projection: %s", (_name, text, fragments, forbidden = []) => {
  const out = exportNodes([createNode({ id: "a", text })]);
  for (const fragment of fragments) expect(out).toContain(fragment);
  for (const fragment of forbidden) expect(out).not.toContain(fragment);
});

test.each([
  [
    "_THIS **IS** ITALIC_",
    "*THIS **IS** ITALIC*",
    "&lt;i&gt;THIS &lt;b&gt;IS&lt;/b&gt; ITALIC&lt;/i&gt;",
  ],
  ["***both***", "***both***", "&lt;i&gt;&lt;b&gt;both&lt;/b&gt;&lt;/i&gt;"],
  ["__bold__", "**bold**", "&lt;b&gt;bold&lt;/b&gt;"],
  [
    "~~done **bold**~~",
    "~~done **bold**~~",
    "&lt;s&gt;done &lt;b&gt;bold&lt;/b&gt;&lt;/s&gt;",
  ],
  [
    "==**bright**==",
    "==**bright**==",
    "&lt;mark class=&quot;colored bc-sky&quot;&gt;&lt;b&gt;bright&lt;/b&gt;&lt;/mark&gt;",
  ],
  [
    "[**bold** _italic_](https://e.test)",
    "[**bold** *italic*](https://e.test)",
    "&lt;a href=&quot;https://e.test&quot;&gt;&lt;b&gt;bold&lt;/b&gt; &lt;i&gt;italic&lt;/i&gt;&lt;/a&gt;",
  ],
  [
    "`***literal*** __literal__`",
    "`***literal*** __literal__`",
    "&lt;code&gt;***literal*** __literal__&lt;/code&gt;",
  ],
])(
  "nested formatting exports and round-trips: %s",
  (source, canonical, html) => {
    const out = exportNodes([createNode({ id: "a", text: source })]);
    expect(out).toContain(html);
    const { forest, report } = reimport(out);
    expect(forest[0]!.text).toBe(canonical);
    expect(report.degradedTotal).toBe(0);
  },
);

test("inline projection: node links become app URLs labeled with flattened target text", () => {
  const targetId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const out = exportNodes([
    createNode({ id: "a", text: `see [[${targetId}]]` }),
    createNode({ id: targetId, text: "target **bold**" }),
  ]);
  expect(out).toContain(
    `&lt;a href=&quot;https://app.dotflowy.com/${targetId}&quot;&gt;target bold&lt;/a&gt;`,
  );
});

test("mirror dialect: id on the in-scope source, _mirror over a resolved duplicate", () => {
  const out = exportNodes([
    createNode({ id: "src", text: "source" }),
    createNode({ id: "kid", parentId: "src", text: "kid" }),
    createNode({
      id: "mir",
      text: "source",
      mirrorOf: "src",
      prevSiblingId: "src",
    }),
  ]);
  expect(out).toContain('id="src"');
  expect(out).toContain('_mirror="src"');
  // The mirror expands the full resolved duplicate -- the kid appears twice.
  expect(out.split('text="kid"').length - 1).toBe(2);
});

test("mirror dialect: a mirror of its own ancestor emits no children", () => {
  const out = exportNodes([
    createNode({ id: "a", text: "ancestor" }),
    createNode({ id: "m", parentId: "a", text: "ancestor", mirrorOf: "a" }),
  ]);
  // The mirror row is self-closing: its source is already on the path.
  expect(out).toContain('<outline _mirror="a" text="ancestor" />');
});

test("round-trip: export -> import -> plan re-links the mirror, text byte-exact", () => {
  const opml = exportNodes([
    createNode({ id: "src", text: "source **bold**" }),
    createNode({
      id: "kid",
      parentId: "src",
      text: "kid ==🟢go== [[2026-07-08]]",
    }),
    createNode({
      id: "mir",
      text: "source **bold**",
      mirrorOf: "src",
      prevSiblingId: "src",
    }),
    createNode({ id: "p", text: "plain `code` last", prevSiblingId: "mir" }),
  ]);
  const { forest, report } = reimport(opml);

  expect(report.mirrorsLinked).toBe(1);
  expect(report.mirrorsDetached).toBe(0);
  expect(forest[1]!.mirrorOfOpmlId).toBe("src");
  expect(forest[1]!.children).toEqual([]);
  expect(forest[0]!.text).toBe("source **bold**");
  expect(forest[0]!.children[0]!.text).toBe("kid ==🟢go== [[2026-07-08]]");
  expect(forest[2]!.text).toBe("plain `code` last");
  expect(report.degradedTotal).toBe(0);

  let n = 0;
  const plan = planOpmlImport(forest, {
    parentId: null,
    firstPrev: null,
    timestamp: 7,
    newId: () => `new${++n}`,
    maxNodes: 100,
  });
  if (plan instanceof OpmlEmpty || plan instanceof OpmlImportTooLarge) {
    throw new Error("expected a plan");
  }
  const inserted = plan.ops.flatMap((op: ChangeOp) =>
    op.op === "insert" ? [op.value] : [],
  );
  const source = inserted.find(
    (v) => v.text === "source **bold**" && v.mirrorOf === null,
  )!;
  const mirror = inserted.find((v) => v.mirrorOf !== null)!;
  expect(mirror.mirrorOf).toBe(source.id);
});
