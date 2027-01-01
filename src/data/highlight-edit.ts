// Pure highlight edit planning: what source text and selection a highlight
// toggle or colour pick produces. The DOM shell in components/wrap.ts reads
// the focused editable and applies one of these plans.

import {
  buildHighlightRun,
  HIGHLIGHT_DEFAULT_COLOR,
  highlightColorFor,
  highlightRuns,
  highlightSelectionRun,
  parseHighlight,
  type HighlightColor,
} from "./highlight";

export interface HighlightRange {
  start: number;
  end: number;
}

export interface HighlightEditPlan {
  next: string;
  range: HighlightRange;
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
  const built = buildHighlightRun(nextColor, sel);
  const next = source.slice(0, start) + built + source.slice(end);
  if (sel.length > 0) {
    const runEnd = start + built.length;
    if (
      !highlightRuns(next).some(
        (run) => run.start === start && run.end === runEnd,
      )
    )
      return { next: source, range: { start, end } };
  }
  const innerStart = start + built.length - 2 - sel.length;
  return {
    next,
    range: { start: innerStart, end: innerStart + sel.length },
  };
}

/** Plan a colour pick over the selection: recolor the enclosing run,
 *  otherwise wrap the selected text in `color`. */
export function planHighlightPick(
  source: string,
  start: number,
  end: number,
  color: HighlightColor,
): HighlightEditPlan {
  const range = highlightSelectionRun(source, start, end);
  if (range) {
    const inner = parseHighlight(source.slice(range.start, range.end)).interior;
    const nextColor = highlightColorFor(inner, color);
    const built = buildHighlightRun(nextColor, inner);
    const next = source.slice(0, range.start) + built + source.slice(range.end);
    const innerStart = range.start + (built.length - 2 - inner.length);
    return {
      next,
      range: { start: innerStart, end: innerStart + inner.length },
    };
  }
  return planHighlightWrap(source, start, end, color);
}

/** Plan a highlight toggle over the selection: strip the enclosing run,
 *  otherwise wrap the selection in the remembered colour. */
export function planHighlightToggle(
  source: string,
  start: number,
  end: number,
  remembered: HighlightColor,
): HighlightEditPlan {
  const range = highlightSelectionRun(source, start, end);
  if (range) {
    const inner = parseHighlight(source.slice(range.start, range.end)).interior;
    return {
      next: source.slice(0, range.start) + inner + source.slice(range.end),
      range: { start: range.start, end: range.start + inner.length },
    };
  }
  return planHighlightWrap(source, start, end, remembered);
}
