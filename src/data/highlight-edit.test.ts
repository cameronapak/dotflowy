import { expect, test } from "bun:test";

import { highlightSelectionRun, parseHighlight } from "./highlight";
import { planHighlightPick, planHighlightToggle } from "./highlight-edit";

// These cases assert the source text and restored selection a highlight
// toggle or colour pick produces, not the helpers those planners call.

test("==x=1== is not a highlight, so toggling leaves it unchanged", () => {
  expect(planHighlightToggle("==x=1==", 2, 5, "blue")).toEqual({
    next: "==x=1==",
    range: { start: 2, end: 5 },
  });
  expect(planHighlightToggle("==x=1==", 0, 7, "blue")).toEqual({
    next: "==x=1==",
    range: { start: 0, end: 7 },
  });
});

test("==x=1== stays unchanged when picking a colour over it", () => {
  expect(planHighlightPick("==x=1==", 2, 5, "orange")).toEqual({
    next: "==x=1==",
    range: { start: 2, end: 5 },
  });
  expect(planHighlightPick("==x=1==", 0, 7, "orange")).toEqual({
    next: "==x=1==",
    range: { start: 0, end: 7 },
  });
});

test("highlighting a word inside inline code never deletes the code's ==", () => {
  const source = "`x == y && z == w`";
  expect(highlightSelectionRun(source, 6, 7)).toBeNull();
  expect(planHighlightToggle(source, 6, 7, "blue")).toEqual({
    next: source,
    range: { start: 6, end: 7 },
  });
  expect(planHighlightPick(source, 6, 7, "orange")).toEqual({
    next: source,
    range: { start: 6, end: 7 },
  });
});

test("highlighting y inside ==fenced== inline code never deletes the fences", () => {
  const source = "`x ==y==`";
  expect(highlightSelectionRun(source, 5, 6)).toBeNull();
  expect(planHighlightToggle(source, 5, 6, "blue")).toEqual({
    next: source,
    range: { start: 5, end: 6 },
  });
  expect(planHighlightPick(source, 5, 6, "orange")).toEqual({
    next: source,
    range: { start: 5, end: 6 },
  });
});

test("highlighting y in x == y leaves the text unchanged", () => {
  expect(planHighlightToggle("x == y", 5, 6, "orange")).toEqual({
    next: "x == y",
    range: { start: 5, end: 6 },
  });
  expect(planHighlightPick("x == y", 5, 6, "orange")).toEqual({
    next: "x == y",
    range: { start: 5, end: 6 },
  });
});

test("highlighting a word inside inline code leaves the code unchanged", () => {
  expect(planHighlightToggle("`foo`", 1, 4, "orange")).toEqual({
    next: "`foo`",
    range: { start: 1, end: 4 },
  });
  expect(planHighlightPick("`foo`", 1, 4, "orange")).toEqual({
    next: "`foo`",
    range: { start: 1, end: 4 },
  });
});

test("highlighting around inline code keeps the code literal", () => {
  expect(planHighlightPick("`foo`", 0, 5, "orange")).toEqual({
    next: "==🟠`foo`==",
    range: { start: 4, end: 9 },
  });
  expect(planHighlightToggle("==🟠`foo`==", 4, 9, "orange")).toEqual({
    next: "`foo`",
    range: { start: 0, end: 5 },
  });
});

test("a highlight inside a link label wraps and toggles back", () => {
  const source = "[reel](https://e.com/?q=A==)";
  expect(planHighlightToggle(source, 1, 5, "orange")).toEqual({
    next: "[==🟠reel==](https://e.com/?q=A==)",
    range: { start: 5, end: 9 },
  });
  expect(
    planHighlightToggle("[==🟠reel==](https://e.com/?q=A==)", 5, 9, "orange"),
  ).toEqual({
    next: source,
    range: { start: 1, end: 5 },
  });
});

test("an existing highlight in a link label toggles off", () => {
  expect(
    planHighlightToggle("[==reel==](https://e.com/?q=A==) x", 3, 7, "orange"),
  ).toEqual({
    next: "[reel](https://e.com/?q=A==) x",
    range: { start: 1, end: 5 },
  });
});

test("== inside a spoiler does not pair with a later ==", () => {
  const source = "||a == b|| and c == d";
  const and = source.indexOf("and");
  const toggled = planHighlightToggle(source, and, and + 3, "orange");
  expect(toggled).toEqual({
    next: "||a == b|| ==🟠and== c == d",
    range: { start: 15, end: 18 },
  });
  expect(
    planHighlightToggle(
      toggled.next,
      toggled.range.start,
      toggled.range.end,
      "orange",
    ),
  ).toEqual({ next: source, range: { start: 11, end: 14 } });
  expect(planHighlightPick(source, and, and + 3, "orange")).toEqual({
    next: "||a == b|| ==🟠and== c == d",
    range: { start: 15, end: 18 },
  });
});

const IG = "[reel](https://instagram.com/reel/x/?igsh=MzRl==)";

test("a highlight after a link URL ending in == survives toggle", () => {
  const source = `${IG} watch this`;
  const watch = source.indexOf("watch");
  const picked = planHighlightPick(source, watch, watch + 5, "orange");
  expect(picked).toEqual({
    next: `${IG} ==🟠watch== this`,
    range: { start: 54, end: 59 },
  });
  expect(
    planHighlightToggle(
      picked.next,
      picked.range.start,
      picked.range.end,
      "orange",
    ),
  ).toEqual({
    next: source,
    range: { start: 50, end: 55 },
  });
});

test("a highlight after a link URL ending in == does not consume the URL's ==", () => {
  const source = `${IG} see ==this==`;
  const see = source.indexOf("see");
  expect(planHighlightPick(source, see, see + 3, "orange")).toEqual({
    next: `${IG} ==🟠see== ==this==`,
    range: { start: 54, end: 57 },
  });
  const thisStart = source.indexOf("this");
  expect(
    planHighlightToggle(source, thisStart, thisStart + 4, "orange"),
  ).toEqual({
    next: `${IG} see this`,
    range: { start: 54, end: 58 },
  });
});

test("a highlight inside a plain URL starts no run", () => {
  expect(
    planHighlightPick("https://example.com/==a== b", 26, 27, "orange"),
  ).toEqual({
    next: "https://example.com/==a== ==🟠b==",
    range: { start: 30, end: 31 },
  });
});

test("a stray == earlier on the line does not let a following highlight wrap", () => {
  const source = "a == b, see c";
  expect(planHighlightToggle(source, 12, 13, "orange")).toEqual({
    next: source,
    range: { start: 12, end: 13 },
  });
  expect(planHighlightPick(source, 12, 13, "orange")).toEqual({
    next: source,
    range: { start: 12, end: 13 },
  });
});

test("blue on a leading red circle keeps the circle in the interior", () => {
  expect(planHighlightPick("🔴 urgent", 0, 9, "blue")).toEqual({
    next: "==🔵🔴 urgent==",
    range: { start: 4, end: 13 },
  });
  expect(planHighlightToggle("🔴 urgent", 0, 9, "blue")).toEqual({
    next: "==🔵🔴 urgent==",
    range: { start: 4, end: 13 },
  });
  expect(planHighlightToggle("==🔵🔴 urgent==", 4, 13, "blue")).toEqual({
    next: "🔴 urgent",
    range: { start: 0, end: 9 },
  });
});

test("x=1 cannot be highlighted, and an existing ==x=1== stays unchanged", () => {
  expect(planHighlightToggle("x=1", 0, 3, "orange")).toEqual({
    next: "x=1",
    range: { start: 0, end: 3 },
  });
  expect(planHighlightPick("x=1", 0, 3, "orange")).toEqual({
    next: "x=1",
    range: { start: 0, end: 3 },
  });
  expect(planHighlightToggle("==x=1==", 2, 5, "orange")).toEqual({
    next: "==x=1==",
    range: { start: 2, end: 5 },
  });
  expect(planHighlightPick("==x=1==", 2, 5, "orange")).toEqual({
    next: "==x=1==",
    range: { start: 2, end: 5 },
  });
});

test("selecting text between two highlights wraps only that selection", () => {
  const source = "==a== mid ==b==";
  expect(highlightSelectionRun(source, 5, 10)).toBeNull();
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
  expect(highlightSelectionRun("plain text", 0, 5)).toBeNull();
  expect(planHighlightPick("plain text", 0, 5, "blue")).toEqual({
    next: "==plain== text",
    range: { start: 2, end: 7 },
  });
});

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickInt(rand: () => number, count: number): number {
  return Math.floor(rand() * count);
}

function assertToggle(
  source: string,
  start: number,
  end: number,
  colour: "blue" | "orange",
): void {
  const context = `source=${JSON.stringify(source)} selection=${start}..${end} colour=${colour}`;
  try {
    const one = planHighlightToggle(source, start, end, colour);
    const run = highlightSelectionRun(source, start, end);
    if (!run) {
      expect(planHighlightPick(source, start, end, colour)).toEqual(one);
      if (one.next === source) {
        expect(one.range).toEqual({ start, end });
      } else {
        expect(
          planHighlightToggle(one.next, one.range.start, one.range.end, colour),
        ).toEqual({ next: source, range: { start, end } });
      }
    } else {
      const inner = parseHighlight(source.slice(run.start, run.end)).interior;
      expect(one.next).toEqual(
        source.slice(0, run.start) + inner + source.slice(run.end),
      );
    }
  } catch (error) {
    throw new Error(
      `${context}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const PIECES = [
  "a",
  "b c",
  " ",
  "==",
  "=",
  "`",
  "🔴",
  "🟠",
  "🔵",
  "x=1",
  "**",
  "||",
  "||a == b||",
  "**b**",
  "[l](https://e.com/?q=A==)",
  "[l ==a== m](https://e.com/?q=A==)",
  "https://e.com/==a==",
  "\n",
] as const;

test("generated highlight toggles round-trip or leave the text unchanged", () => {
  const rand = mulberry32(0x5eed1234);
  for (let caseIndex = 0; caseIndex < 3000; caseIndex++) {
    const pieceCount = 1 + pickInt(rand, 6);
    let source = "";
    for (let i = 0; i < pieceCount; i++)
      source += PIECES[pickInt(rand, PIECES.length)];
    const codePoints = Array.from(source);
    const offsets: number[] = [];
    let offset = 0;
    for (const codePoint of codePoints) {
      offsets.push(offset);
      offset += codePoint.length;
    }
    offsets.push(offset);
    const first = pickInt(rand, codePoints.length);
    const last = first + 1 + pickInt(rand, codePoints.length - first);
    const start = offsets[first]!;
    const end = offsets[last]!;
    for (const colour of ["blue", "orange"] as const)
      assertToggle(source, start, end, colour);
  }
});
