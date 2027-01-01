import { expect, test } from "bun:test";

import type { HighlightParts } from "./highlight";

import {
  buildHighlightRun,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_PATTERN,
  highlightColorLabel,
  highlightSelectionRun,
  parseHighlight,
  parseStoredHighlightColor,
  stripHighlights,
} from "./highlight";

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
