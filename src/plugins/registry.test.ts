import { expect, test } from "bun:test";

import { highlightRuns } from "../data/highlight";
import { inlineTokenMatches } from "./registry";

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

const CONTAINER_PREFIXES = ["[", "||", "*", "_"] as const;

test("highlightRuns agrees with the editor's top-level tokens", () => {
  const rand = mulberry32(0x5eed1234);
  for (let caseIndex = 0; caseIndex < 3000; caseIndex++) {
    const pieceCount = 1 + pickInt(rand, 6);
    let source = "";
    for (let i = 0; i < pieceCount; i++)
      source += PIECES[pickInt(rand, PIECES.length)];
    try {
      const matches = [...inlineTokenMatches(source)].map((match) => {
        const start = match.index ?? 0;
        return { start, end: start + match[0].length, text: match[0] };
      });
      const runs = highlightRuns(source);
      for (const match of matches) {
        if (!match.text.startsWith("==")) continue;
        expect(runs).toContainEqual({ start: match.start, end: match.end });
      }
      for (const run of runs) {
        const equalsHighlight = matches.some(
          (match) =>
            match.text.startsWith("==") &&
            match.start === run.start &&
            match.end === run.end,
        );
        const insideContainer = matches.some(
          (match) =>
            CONTAINER_PREFIXES.some((prefix) =>
              match.text.startsWith(prefix),
            ) &&
            match.start < run.start &&
            run.end < match.end,
        );
        expect(equalsHighlight || insideContainer).toBe(true);
      }
    } catch (error) {
      throw new Error(
        `source=${JSON.stringify(source)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
});
