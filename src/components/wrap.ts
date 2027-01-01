// Selection-wrap helpers for marker-fenced inline tokens.
// The emphasis, spoiler, and highlight slash commands + keymaps
// (`/bold`, Cmd+B, ...) and the selection formatting toolbars all TOGGLE a
// marker pair over the current SELECTION (or, with no selection, insert an
// empty pair). Everything operates in SOURCE space (readSource +
// getSelectionRange + setCaretOffset/setSelectionOffsets) so a folded link
// elsewhere on the line keeps its url; mirrors paste.ts's mechanics.
//
// Every call site fires while a bullet (or the zoomed title) is focused, so the
// contentEditable is `document.activeElement`. Resolving it from the editor's
// refs registry would require a new seam; reading the active element keeps the
// plugin contract unchanged. The PURE toggle math lives in data/inline-wrap.ts
// (unit-tested); this module is the thin DOM shell around it.

import {
  buildHighlightRun,
  HIGHLIGHT_DEFAULT_COLOR,
  HIGHLIGHT_EMOJI,
  highlightColorFor,
  highlightSelectionRun,
  parseHighlight,
  type HighlightColor,
} from "../data/highlight";
import { lastHighlightColor } from "../data/highlight-color";
import {
  detectMarkerWrap,
  type MarkerPair,
  planMarkerToggle,
} from "../data/inline-wrap";
import {
  decorate,
  getSelectionRange,
  readSource,
  setCaretOffset,
  setSelectionOffsets,
} from "./inline-code";

export { detectMarkerWrap };
export type { MarkerPair };

/** The focused contentEditable, or null when no bullet/title is focused. */
export function activeEditable(): HTMLElement | null {
  // SAFETY: document.activeElement is an Element or null, elements here are HTMLElements
  const el = document.activeElement as HTMLElement | null;
  return el && el.isContentEditable ? el : null;
}

/** The source string + selection offsets of the focused contentEditable, for
 *  the toolbar's active-state read (which markers already wrap the selection).
 *  Null when nothing is focused/selected. */
export function readActiveSelectionSource(): {
  source: string;
  start: number;
  end: number;
} | null {
  const el = activeEditable();
  if (!el) return null;
  const source = readSource(el);
  const range = getSelectionRange(el);
  if (!range) return null;
  return { source, start: range.start, end: range.end };
}

/** TOGGLE the marker over the current selection: unwrap if already wrapped,
 *  else wrap (an empty selection inserts an empty pair with the caret inside).
 *  Used by the emphasis and spoiler keymap/slash and the selection toolbars.
 *
 *  A wrap re-selects the interior, so a re-press of the same hotkey, command,
 *  or toolbar button toggles straight back off, and a toolbar button stays lit.
 *
 *  Returns false when nothing is focused. */
export function toggleWrapSelection(
  nodeId: string,
  marker: MarkerPair,
  onTextChange: (id: string, text: string) => void,
): boolean {
  const el = activeEditable();
  if (!el) return false;

  const source = readSource(el);
  const range = getSelectionRange(el) ?? {
    start: source.length,
    end: source.length,
  };
  const plan = planMarkerToggle(source, range.start, range.end, marker);

  onTextChange(nodeId, plan.next);
  // revealOffset = the affected run's end, so it reveals (real, selectable text)
  // instead of folding into an atom under the caret/selection.
  decorate(el, plan.next, plan.range.end, false);
  if (plan.range.start !== plan.range.end)
    setSelectionOffsets(el, plan.range.start, plan.range.end);
  else setCaretOffset(el, plan.range.end);
  return true;
}

/** The highlight fence, as a MarkerPair, so a malformed `==x=1==` selection
 *  still reads as wrapped and toggles off instead of growing. */
const HIGHLIGHT_MARKER: MarkerPair = { pre: "==", post: "==" };

function highlightEmojiLength(color: HighlightColor): number {
  // The default color is stored bare (no emoji), so its prefix adds nothing.
  if (color === HIGHLIGHT_DEFAULT_COLOR) return 0;
  return (
    HIGHLIGHT_EMOJI.find((entry) => entry.color === color)?.emoji.length ?? 0
  );
}

/** REWRITE the selection's highlight run in `color` (wrapping an unhighlighted
 *  selection, or recoloring the enclosing run). Used by the mobile highlight
 *  button's colour menu. Returns false when nothing is focused. */
export function applyHighlightSelection(
  nodeId: string,
  color: HighlightColor,
  onTextChange: (id: string, text: string) => void,
): boolean {
  const el = activeEditable();
  if (!el) return false;

  const source = readSource(el);
  const range = getSelectionRange(el) ?? {
    start: source.length,
    end: source.length,
  };
  const { start, end } = range;
  const run = highlightSelectionRun(source, start, end);

  // A selection inside an existing run recolors the whole run, including any
  // color emoji it already carries.
  if (run) {
    const inner = parseHighlight(source.slice(run.start, run.end)).interior;
    const next =
      source.slice(0, run.start) +
      buildHighlightRun(color, inner) +
      source.slice(run.end);
    const innerStart = run.start + 2 + highlightEmojiLength(color);
    onTextChange(nodeId, next);
    decorate(el, next, innerStart + inner.length, false);
    setSelectionOffsets(el, innerStart, innerStart + inner.length);
    return true;
  }

  const sel = source.slice(start, end);
  // An empty pair has no interior to carry an emoji; `=` and newlines stay
  // bare too, so no emoji is left as literal text outside the markdown pattern.
  const nextColor =
    sel.length === 0 ? HIGHLIGHT_DEFAULT_COLOR : highlightColorFor(sel, color);
  const next =
    source.slice(0, start) +
    buildHighlightRun(nextColor, sel) +
    source.slice(end);
  const innerStart = start + 2 + highlightEmojiLength(nextColor);
  onTextChange(nodeId, next);
  decorate(el, next, innerStart + sel.length, false);
  if (sel.length === 0) setCaretOffset(el, innerStart);
  else setSelectionOffsets(el, innerStart, innerStart + sel.length);
  return true;
}

/** TOGGLE a highlight over the selection: an already-highlighted run is
 *  stripped back to its interior WITH its color emoji removed; anything else
 *  is wrapped in the last colour picked on this device (blue by default).
 *  Backs the toolbar's highlight button and the highlight plugin's
 *  `/highlight` + Mod+Shift+H. Returns false when nothing is focused. */
export function toggleHighlightSelection(
  nodeId: string,
  onTextChange: (id: string, text: string) => void,
): boolean {
  const el = activeEditable();
  if (!el) return false;

  const source = readSource(el);
  const range = getSelectionRange(el) ?? {
    start: source.length,
    end: source.length,
  };
  const run = highlightSelectionRun(source, range.start, range.end);

  // Already highlighted -> strip the run and its color emoji.
  if (run) {
    const inner = parseHighlight(source.slice(run.start, run.end)).interior;
    const next = source.slice(0, run.start) + inner + source.slice(run.end);
    onTextChange(nodeId, next);
    decorate(el, next, run.start + inner.length, false);
    setSelectionOffsets(el, run.start, run.start + inner.length);
    return true;
  }

  // A malformed `==x=1==` never matches HIGHLIGHT_PATTERN, but its fences
  // still flank the selection: strip them so the lit button toggles off.
  const mode = detectMarkerWrap(
    source,
    range.start,
    range.end,
    HIGHLIGHT_MARKER,
  );
  if (mode) {
    const runStart = mode === "inside" ? range.start : range.start - 2;
    const runEnd = mode === "inside" ? range.end : range.end + 2;
    const inner = parseHighlight(source.slice(runStart, runEnd)).interior;
    const next = source.slice(0, runStart) + inner + source.slice(runEnd);
    onTextChange(nodeId, next);
    decorate(el, next, runStart + inner.length, false);
    setSelectionOffsets(el, runStart, runStart + inner.length);
    return true;
  }

  return applyHighlightSelection(nodeId, lastHighlightColor(), onTextChange);
}

/** A saved selection inside the focused contentEditable, in SOURCE offsets. */
export interface SelectionSnapshot {
  el: HTMLElement;
  start: number;
  end: number;
  backward: boolean;
}

/** Save the focused span's selection, for a touch toolbar press.
 *  Null when nothing is focused or the selection is collapsed. */
export function snapshotSelection(): SelectionSnapshot | null {
  const el = activeEditable();
  if (!el) return null;
  const range = getSelectionRange(el);
  if (!range || range.start === range.end) return null;
  return { el, ...range };
}

/** Put a saved selection back if the press collapsed it in between. Touch
 *  WebKit may drop a range on a tap elsewhere even with `pointerdown`
 *  prevented; the action must still see what the finger landed on. A no-op
 *  when the selection survived or focus moved to another span. */
export function restoreSelection(snap: SelectionSnapshot | null): void {
  if (!snap || activeEditable() !== snap.el) return;
  const range = getSelectionRange(snap.el);
  if (
    range &&
    range.start === snap.start &&
    range.end === snap.end &&
    range.backward === snap.backward
  )
    return;
  // The press may have moved the caret out of a revealed run, folding it into
  // an atom. Reveal it again before mapping interior offsets into the live DOM.
  decorate(snap.el, readSource(snap.el), snap.end, false);
  setSelectionOffsets(snap.el, snap.start, snap.end, snap.backward);
}
