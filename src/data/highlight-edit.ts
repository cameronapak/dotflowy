// Pure highlight edit planning: what source text and selection a highlight
// toggle or colour pick produces. The DOM shell in components/wrap.ts reads
// the focused editable and applies one of these plans.

import { CODE_RUN_PATTERN } from "./code";
import {
  buildHighlightRun,
  HIGHLIGHT_DEFAULT_COLOR,
  HIGHLIGHT_EMOJI,
  highlightColorFor,
  highlightRuns,
  highlightSelectionRun,
  parseHighlight,
  type HighlightColor,
} from "./highlight";
import { detectMarkerWrap, type MarkerPair } from "./inline-wrap";

export interface HighlightRange {
  start: number;
  end: number;
}

export interface HighlightEditPlan {
  next: string;
  range: HighlightRange;
}

/** The highlight fence, as a MarkerPair, so a malformed `==x=1==` selection
 *  still reads as wrapped and toggles off instead of growing. */
const HIGHLIGHT_MARKER: MarkerPair = { pre: "==", post: "==" };

function emojiLength(color: HighlightColor): number {
  // The default color is stored bare (no emoji), so its prefix adds nothing.
  if (color === HIGHLIGHT_DEFAULT_COLOR) return 0;
  return (
    HIGHLIGHT_EMOJI.find((entry) => entry.color === color)?.emoji.length ?? 0
  );
}

function overlaps(
  range: HighlightRange,
  other: { start: number; end: number },
): boolean {
  return other.start < range.end && other.end > range.start;
}

function codeRanges(source: string): HighlightRange[] {
  return [...source.matchAll(new RegExp(CODE_RUN_PATTERN, "gu"))].map(
    (match) => {
      const start = match.index ?? 0;
      return { start, end: start + match[0].length };
    },
  );
}

function fencedHighlightRange(
  source: string,
  start: number,
  end: number,
): HighlightRange | null {
  const mode = detectMarkerWrap(source, start, end, HIGHLIGHT_MARKER);
  if (!mode) return null;
  const range = {
    start: mode === "inside" ? start : start - 2,
    end: mode === "inside" ? end : end + 2,
  };
  // Two separate highlights with text between them are not one wrap (nor is
  // a `==` pair inside inline code, which the editor draws literally).
  if (
    highlightRuns(source).some((run) => overlaps(range, run)) ||
    codeRanges(source).some((run) => overlaps(range, run))
  )
    return null;
  return range;
}

/** The complete highlight run containing the selection, or the malformed
 *  `==` fence range that flanks it. Null when the selection is plain text. */
export function highlightSelectionRange(
  source: string,
  start: number,
  end: number,
): HighlightRange | null {
  return (
    highlightSelectionRun(source, start, end) ??
    fencedHighlightRange(source, start, end)
  );
}

function planHighlightWrap(
  source: string,
  start: number,
  end: number,
  color: HighlightColor,
): HighlightEditPlan {
  const sel = source.slice(start, end);
  const nextColor =
    sel.length === 0 ? HIGHLIGHT_DEFAULT_COLOR : highlightColorFor(sel, color);
  const next =
    source.slice(0, start) +
    buildHighlightRun(nextColor, sel) +
    source.slice(end);
  const innerStart = start + 2 + emojiLength(nextColor);
  return {
    next,
    range: { start: innerStart, end: innerStart + sel.length },
  };
}

/** Plan a colour pick over the selection: recolor the enclosing run (or
 *  malformed fence pair), otherwise wrap the selected text in `color`. */
export function planHighlightPick(
  source: string,
  start: number,
  end: number,
  color: HighlightColor,
): HighlightEditPlan {
  const range = highlightSelectionRange(source, start, end);
  if (range) {
    const inner = parseHighlight(source.slice(range.start, range.end)).interior;
    const nextColor = highlightColorFor(inner, color);
    const next =
      source.slice(0, range.start) +
      buildHighlightRun(nextColor, inner) +
      source.slice(range.end);
    const innerStart = range.start + 2 + emojiLength(nextColor);
    return {
      next,
      range: { start: innerStart, end: innerStart + inner.length },
    };
  }
  return planHighlightWrap(source, start, end, color);
}

/** Plan a highlight toggle over the selection: strip the enclosing run (or
 *  malformed fence pair), otherwise wrap the selection in the remembered
 *  colour. */
export function planHighlightToggle(
  source: string,
  start: number,
  end: number,
  remembered: HighlightColor,
): HighlightEditPlan {
  const range = highlightSelectionRange(source, start, end);
  if (range) {
    const inner = parseHighlight(source.slice(range.start, range.end)).interior;
    return {
      next: source.slice(0, range.start) + inner + source.slice(range.end),
      range: { start: range.start, end: range.start + inner.length },
    };
  }
  return planHighlightWrap(source, start, end, remembered);
}
