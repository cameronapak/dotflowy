import { expect, test } from "bun:test";

import type { HighlightParts } from "./highlight";

import {
  buildHighlightRun,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_PATTERN,
  highlightColorFor,
  highlightColorLabel,
  highlightRuns,
  highlightSelectionRun,
  parseHighlight,
  parseStoredHighlightColor,
  stripHighlights,
} from "./highlight";
import { detectMarkerWrap } from "./inline-wrap";

test.each([
  ["a ==hi== b", ["==hi=="]],
  ["==🔴urgent==", ["==🔴urgent=="]], // emoji bound to the color slot
  ["==a== ==b==", ["==a==", "==b=="]],
  ["==unclosed", []],
  ["==a=b==", []], // interior may not contain `=` (flat, like emphasis)
  // Liberal edge spaces: the same over-match class `**` accepts.
  ["a == b == c", ["== b =="]],
])("HIGHLIGHT_PATTERN in %p matches %p", (text, expected) => {
  const runs = [...text.matchAll(new RegExp(HIGHLIGHT_PATTERN, "gu"))].map(
    (m) => m[0],
  );
  expect(runs).toEqual(expected);
});

test.each<[string, HighlightParts]>([
  ["==hi==", { color: "blue", emoji: null, interior: "hi" }], // bare = default
  ["==🔴urgent==", { color: "red", emoji: "🔴", interior: "urgent" }],
  ["==🟣deep==", { color: "purple", emoji: "🟣", interior: "deep" }],
  // An emoji-ONLY interior is a default-color highlight of the emoji: the
  // regex's `[emoji]?` yields when `[^=]+` would otherwise be empty.
  ["==🔵==", { color: "blue", emoji: null, interior: "🔵" }],
  // A non-palette emoji is just interior text.
  ["==🎉party==", { color: "blue", emoji: null, interior: "🎉party" }],
])("parseHighlight(%p)", (run, expected) => {
  expect(parseHighlight(run)).toEqual(expected);
});

test("buildHighlightRun emits the literal palette, with a bare blue default", () => {
  const colors = [
    "red",
    "orange",
    "yellow",
    "green",
    "blue",
    "purple",
  ] as const;
  // A parser round-trip can agree with an incorrect builder palette.
  expect(colors.map((color) => buildHighlightRun(color, "hi"))).toEqual([
    "==🔴hi==",
    "==🟠hi==",
    "==🟡hi==",
    "==🟢hi==",
    "==hi==",
    "==🟣hi==",
  ]);
});

test("buildHighlightRun keeps a leading circle emoji in the blue interior", () => {
  expect(buildHighlightRun("blue", "🔴 urgent")).toBe("==🔵🔴 urgent==");
  expect(buildHighlightRun("blue", "🔴")).toBe("==🔴==");
});

test("== inside link URLs, plain URLs and inline code starts no highlight run", () => {
  expect(highlightRuns("[l](https://e.com/?q=A==) ==real==")).toEqual([
    { start: 26, end: 34 },
  ]);
  expect(highlightRuns("https://e.com/==a== ==real==")).toEqual([
    { start: 20, end: 28 },
  ]);
  expect(highlightRuns("`x ==a==` ==real==")).toEqual([{ start: 10, end: 18 }]);
  expect(highlightRuns("[l](https://e.com/?q=A==)")).toEqual([]);
  expect(highlightRuns("https://e.com/==a==")).toEqual([]);
  expect(highlightRuns("`x ==a==`")).toEqual([]);
});

test("highlights in a link label are scanned but its destination is not", () => {
  expect(highlightRuns("[==a==](https://e.com/?q=A==) ==b==")).toEqual([
    { start: 1, end: 6 },
    { start: 30, end: 35 },
  ]);
});

test("== inside a spoiler does not pair with a later ==", () => {
  expect(highlightRuns("||a == b|| and c == d")).toEqual([]);
  expect(highlightRuns("||a ==b== c|| ==d==")).toEqual([
    { start: 4, end: 9 },
    { start: 14, end: 19 },
  ]);
});

test("stripHighlights drops fences and the color emoji, keeps everything else", () => {
  expect(stripHighlights("a ==hi== and ==🔴urgent== b")).toBe(
    "a hi and urgent b",
  );
  expect(stripHighlights("plain = text == still plain")).toBe(
    "plain = text == still plain",
  );
  expect(stripHighlights("a == b")).toBe("a == b");
  expect(stripHighlights("plain")).toBe("plain");
});

test("the highlight menu labels blue as Blue, in palette order", () => {
  expect(HIGHLIGHT_COLORS.map(highlightColorLabel)).toEqual([
    "Blue",
    "Red",
    "Orange",
    "Yellow",
    "Green",
    "Purple",
  ]);
});

test("a remembered highlight colour defaults to blue and ignores unknown values", () => {
  expect(parseStoredHighlightColor(null)).toBe("blue");
  expect(parseStoredHighlightColor("orange")).toBe("orange");
  expect(parseStoredHighlightColor("teal")).toBe("blue");
});

test("a selection inside a coloured run finds the whole run", () => {
  // "==🟠hi==": the interior starts after the emoji, not right after "==".
  expect(highlightSelectionRun("==🟠hi==", 4, 6)).toEqual({
    start: 0,
    end: 8,
  });
  expect(highlightSelectionRun("==🟠hi==", 0, 8)).toEqual({
    start: 0,
    end: 8,
  });
  expect(highlightSelectionRun("a ==🟠hi== b", 6, 8)).toEqual({
    start: 2,
    end: 10,
  });
});

test.each([
  // A word inside a longer run belongs to the run.
  ["==hello world==", 8, 13, { start: 0, end: 15 }],
  // Formatting inside a highlight is still part of the highlight.
  ["==**bold**==", 4, 8, { start: 0, end: 12 }],
  // A colour emoji plus interior selected from the start of the run.
  ["==🔴 urgent==", 2, 11, { start: 0, end: 13 }],
  // A selection across the pen (colour emoji) reaches into the interior.
  ["==🟠hi==", 2, 6, { start: 0, end: 8 }],
  // A malformed run containing `=` does not match the highlight pattern.
  ["==x=1==", 2, 5, null],
  // Inline code is literal, so `==` inside it is not a highlight.
  ["`x == y && z == w`", 6, 7, null],
  ["`x ==y==`", 5, 6, null],
  // A collapsed selection is never a highlight target.
  ["==🟠hi==", 4, 4, null],
])(
  "highlightSelectionRun(%p, %d, %d) -> %p",
  (source, start, end, expected) => {
    expect(highlightSelectionRun(source, start, end)).toEqual(expected);
  },
);

test("the == fences still identify a malformed highlight for fallback removal", () => {
  const source = "==x=1==";
  expect(highlightSelectionRun(source, 2, 5)).toBeNull();
  expect(detectMarkerWrap(source, 2, 5, { pre: "==", post: "==" })).toBe(
    "outside",
  );
  const inner = parseHighlight(source).interior;
  expect(inner).toBe("x=1");
});

test("a highlight whose interior has = or a newline stays bare", () => {
  expect(highlightColorFor("world", "orange")).toBe("orange");
  expect(highlightColorFor("x=1", "orange")).toBe("blue");
  expect(highlightColorFor("a\nb", "orange")).toBe("blue");
  expect(highlightColorFor("", "orange")).toBe("orange");
});
