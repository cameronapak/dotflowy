import { expect, test } from "bun:test";

import {
  highlightSelectionRange,
  planHighlightPick,
  planHighlightToggle,
} from "./highlight-edit";

// These cases assert the source text and restored selection a highlight
// toggle or colour pick produces, not the helpers those planners call.

test("x=1 inside a malformed ==x=1== toggles the fences off", () => {
  expect(planHighlightToggle("==x=1==", 2, 5, "blue")).toEqual({
    next: "x=1",
    range: { start: 0, end: 3 },
  });
  expect(planHighlightToggle("==x=1==", 0, 7, "blue")).toEqual({
    next: "x=1",
    range: { start: 0, end: 3 },
  });
});

test("x=1 inside a malformed ==x=1== is rebuilt without wrapping again", () => {
  expect(planHighlightPick("==x=1==", 2, 5, "orange")).toEqual({
    next: "==x=1==",
    range: { start: 2, end: 5 },
  });
  expect(planHighlightPick("==x=1==", 0, 7, "orange")).toEqual({
    next: "==x=1==",
    range: { start: 2, end: 5 },
  });
});

test("highlighting a word inside inline code never deletes the code's ==", () => {
  const source = "`x == y && z == w`";
  expect(highlightSelectionRange(source, 6, 7)).toBeNull();
  expect(planHighlightToggle(source, 6, 7, "blue")).toEqual({
    next: "`x == ==y== && z == w`",
    range: { start: 8, end: 9 },
  });
  expect(planHighlightPick(source, 6, 7, "orange")).toEqual({
    next: "`x == ==🟠y== && z == w`",
    range: { start: 10, end: 11 },
  });
});

test("highlighting y inside ==fenced== inline code never deletes the fences", () => {
  const source = "`x ==y==`";
  expect(highlightSelectionRange(source, 5, 6)).toBeNull();
  expect(planHighlightToggle(source, 5, 6, "blue")).toEqual({
    next: "`x ====y====`",
    range: { start: 7, end: 8 },
  });
  expect(planHighlightPick(source, 5, 6, "orange")).toEqual({
    next: "`x ====🟠y====`",
    range: { start: 9, end: 10 },
  });
});

test("selecting text between two highlights wraps only that selection", () => {
  const source = "==a== mid ==b==";
  expect(highlightSelectionRange(source, 5, 10)).toBeNull();
  expect(planHighlightToggle(source, 5, 10, "blue")).toEqual({
    next: "==a==== mid ====b==",
    range: { start: 7, end: 12 },
  });
  expect(planHighlightPick(source, 5, 10, "orange")).toEqual({
    next: "==a====🟠 mid ====b==",
    range: { start: 9, end: 14 },
  });
});

test("a word inside a highlight toggles the whole run off", () => {
  expect(planHighlightToggle("==hello world==", 8, 13, "blue")).toEqual({
    next: "hello world",
    range: { start: 0, end: 11 },
  });
});

test("a word inside a highlight recolors the whole run", () => {
  expect(planHighlightPick("==hello world==", 8, 13, "orange")).toEqual({
    next: "==🟠hello world==",
    range: { start: 4, end: 15 },
  });
});

test("picking the remembered colour still highlights plain text", () => {
  expect(highlightSelectionRange("plain text", 0, 5)).toBeNull();
  expect(planHighlightPick("plain text", 0, 5, "blue")).toEqual({
    next: "==plain== text",
    range: { start: 2, end: 7 },
  });
});
