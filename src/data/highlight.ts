// Pure highlight layer. A highlight lives literally in `node.text`
// as `==interior==` -- the de facto markdown highlight markup (Bear, Obsidian,
// Typora) -- so copying a highlighted line pastes as a highlight elsewhere.
//
// COLOR is encoded IN the source, Lettera-style: an optional leading circle
// emoji names the color (`==🔴urgent==` is a red highlight). The emoji is
// hidden while the run is folded and shown as real walk-through text on
// reveal. This is deliberately NOT a side-collection like tag colors: a tag's
// color is keyed by NAME (one choice, every instance), but a highlight has no
// name -- each run owns its color, and carrying it in the text keeps the
// markdown self-describing when pasted into another app (the visible dot IS
// the color).
//
// The palette is the six tag colors that have a circle emoji; a bare run
// defaults to blue. Color NAMES intentionally match `TAG_COLORS` so the plugin
// paints with the same `--tag-*` CSS variables -- but this module stays
// dependency-free (no tag-colors import: that file drags in the collection
// stack, and this one must stay pure for `bun test`).
//
// This module is DOM-free and side-effect-free; the decoration half lives in
// src/plugins/highlight.

import { CODE_RUN_PATTERN } from "./code";
import { FILE_PATTERN, IMAGE_PATTERN } from "./images";
import { LINK_PARTS, LINK_PATTERN, PLAIN_URL_PATTERN } from "./links";
import { SPOILER_PATTERN } from "./spoiler";

export type HighlightColor =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple";

/** Emoji -> color, in palette order. Every emoji is a SINGLE code point, so
 *  the combined `gu` token regex can hold them in one character class. */
export const HIGHLIGHT_EMOJI: ReadonlyArray<{
  emoji: string;
  color: HighlightColor;
}> = [
  { emoji: "🔴", color: "red" },
  { emoji: "🟠", color: "orange" },
  { emoji: "🟡", color: "yellow" },
  { emoji: "🟢", color: "green" },
  { emoji: "🔵", color: "blue" },
  { emoji: "🟣", color: "purple" },
];

/** A bare `==run==` is blue (Cam's call), so the common case
 *  needs no emoji and stays the cleanest possible markdown. */
export const HIGHLIGHT_DEFAULT_COLOR: HighlightColor = "blue";

/** The user-facing colour order: Blue first (the default), then the rest of
 *  the palette in `HIGHLIGHT_EMOJI` order. */
export const HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  HIGHLIGHT_DEFAULT_COLOR,
  ...HIGHLIGHT_EMOJI.filter(
    (entry) => entry.color !== HIGHLIGHT_DEFAULT_COLOR,
  ).map((entry) => entry.color),
];

/** A palette colour's menu label ("blue" -> "Blue"). */
export function highlightColorLabel(color: HighlightColor): string {
  return color.charAt(0).toUpperCase() + color.slice(1);
}

/** Normalize a persisted last-colour value; unknown or missing storage reads
 *  as the default blue. */
export function parseStoredHighlightColor(
  value: string | null,
): HighlightColor {
  return (
    HIGHLIGHT_EMOJI.find((entry) => entry.color === value)?.color ??
    HIGHLIGHT_DEFAULT_COLOR
  );
}

/** Complete highlight runs in `source`. The editor consumes files, link
 *  destinations, plain URLs, images and inline-code runs as opaque tokens
 *  before it looks for highlights (registry precedence: file -1, link 0,
 *  plain-url 0, image 0, code 10, highlight 35, spoiler 40), so the scan
 *  matches those first and only accepts a match from the named highlight
 *  group. A link's label IS scanned for highlights (the editor renders the
 *  label with inline formatting) and its destination is not; a spoiler's
 *  interior IS scanned too, while its fences stay literal. `==` inside a link
 *  URL, plain URL, file/image token or code run is literal and starts no
 *  highlight run. */
export function highlightRuns(
  source: string,
): { start: number; end: number }[] {
  const runs: { start: number; end: number }[] = [];
  const scan = new RegExp(
    `${FILE_PATTERN}|(?<link>${LINK_PATTERN})|${PLAIN_URL_PATTERN}|${IMAGE_PATTERN}|${CODE_RUN_PATTERN}|(?<highlight>${HIGHLIGHT_PATTERN})|(?<spoiler>${SPOILER_PATTERN})`,
    "gu",
  );
  for (const match of source.matchAll(scan)) {
    const start = match.index ?? 0;
    const link = match.groups?.link;
    if (link !== undefined) {
      const label = LINK_PARTS.exec(link)?.[1] ?? "";
      for (const run of highlightRuns(label)) {
        runs.push({ start: start + 1 + run.start, end: start + 1 + run.end });
      }
      continue;
    }
    const spoiler = match.groups?.spoiler;
    if (spoiler !== undefined) {
      const interior = spoiler.slice(2, -2);
      for (const run of highlightRuns(interior)) {
        runs.push({ start: start + 2 + run.start, end: start + 2 + run.end });
      }
      continue;
    }
    const run = match.groups?.highlight;
    if (run === undefined) continue;
    runs.push({ start, end: start + run.length });
  }
  return runs;
}

/** The highlight run containing a non-empty selection, with or without a
 *  leading colour emoji. A selection that starts and ends inside one run
 *  (even part of an interior word or across the pen) belongs to that run. */
export function highlightSelectionRun(
  source: string,
  start: number,
  end: number,
): { start: number; end: number } | null {
  if (end <= start) return null;
  for (const run of highlightRuns(source)) {
    if (start >= run.start && end <= run.end) return run;
  }
  return null;
}

/** A highlight run whose interior can carry a colour emoji. Bare `==` stays
 *  the default so a selected `=` or newline never leaves an emoji as literal
 *  text outside the markdown pattern. */
export function highlightColorFor(
  interior: string,
  color: HighlightColor,
): HighlightColor {
  return interior.includes("=") || interior.includes("\n")
    ? HIGHLIGHT_DEFAULT_COLOR
    : color;
}

const EMOJI_CLASS = HIGHLIGHT_EMOJI.map((e) => e.emoji).join("");

/** Highlight: `==x==`, optionally `==<emoji>x==` -- interior has no literal
 *  `=`, mirroring the emphasis patterns' liberal shape (`a == b == c` matches
 *  `== b ==`, same class of over-match `**` already accepts). The emoji class
 *  is optional and greedy, so a colored run binds its emoji to the color slot;
 *  an emoji-ONLY run (`==🔵==`) backtracks into a default-color highlight OF
 *  the emoji. */
export const HIGHLIGHT_PATTERN = `==[${EMOJI_CLASS}]?[^=\\n]+==`;

function highlightRegex(): RegExp {
  return new RegExp(HIGHLIGHT_PATTERN, "gu");
}

export interface HighlightParts {
  color: HighlightColor;
  /** The color emoji, or null for a bare (default-color) run. */
  emoji: string | null;
  /** The visible text between the fences, emoji excluded. */
  interior: string;
}

/** Split a matched run into color + interior. Mirrors the regex's backtracking:
 *  a leading emoji counts as the color slot only when something follows it
 *  (`==🔵==` is a default-color highlight of "🔵", exactly what the pattern
 *  matched). */
export function parseHighlight(run: string): HighlightParts {
  const inner = run.slice(2, -2);
  for (const { emoji, color } of HIGHLIGHT_EMOJI) {
    if (inner.startsWith(emoji) && inner.length > emoji.length) {
      return { color, emoji, interior: inner.slice(emoji.length) };
    }
  }
  return { color: HIGHLIGHT_DEFAULT_COLOR, emoji: null, interior: inner };
}

/** The source run for `interior` in `color`. The default color emits the BARE
 *  form (no emoji) -- the cleanest markdown wins wherever it can. When a bare
 *  run would instead parse as a coloured run (the interior itself starts with
 *  a circle emoji plus more text), the default emits an explicit blue emoji so
 *  the leading emoji stays visible interior text. An emoji-only interior still
 *  stays bare: `parseHighlight` reads it as a blue highlight of that emoji. */
export function buildHighlightRun(
  color: HighlightColor,
  interior: string,
): string {
  const emoji = HIGHLIGHT_EMOJI.find((e) => e.color === color)?.emoji ?? "";
  if (color === HIGHLIGHT_DEFAULT_COLOR) {
    const bare = `==${interior}==`;
    return parseHighlight(bare).emoji === null
      ? bare
      : `==${emoji}${interior}==`;
  }
  return `==${emoji}${interior}==`;
}

/** The interior text of every highlight run, fences + color emoji stripped --
 *  the search/display projection (the `stripEmphasis` sibling). Bails before
 *  building the regex when `text` has no `==` (see `stripLinks`'s parallel
 *  guard -- `flattenInline` chains this on every scanned node text). */
export function stripHighlights(text: string): string {
  if (!text.includes("==")) return text;
  return text.replace(highlightRegex(), (run) => parseHighlight(run).interior);
}
