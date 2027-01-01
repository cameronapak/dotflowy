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

import type { HighlightColor } from "../data/highlight";

import { splitAttachments } from "../data/attachment-references";
import { lastHighlightColor } from "../data/highlight-color";
import {
  planHighlightPick,
  planHighlightToggle,
  type HighlightEditPlan,
} from "../data/highlight-edit";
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

function writeHighlightPlan(
  el: HTMLElement,
  nodeId: string,
  text: string,
  attachments: string,
  plan: HighlightEditPlan,
  onTextChange: (id: string, text: string) => void,
): boolean {
  if (plan.next === text) return false;
  const next = plan.next + attachments;
  onTextChange(nodeId, next);
  decorate(el, next, plan.range.end, false);
  if (plan.range.start === plan.range.end) setCaretOffset(el, plan.range.start);
  else setSelectionOffsets(el, plan.range.start, plan.range.end);
  return true;
}

/** REWRITE the selection's highlight run in `color` (wrapping an unhighlighted
 *  selection, or recoloring the enclosing run). Used by the mobile highlight
 *  button's colour menu. Returns false when nothing is focused or the colour
 *  leaves the text unchanged (a selection that cannot become a highlight), so
 *  the caller does not remember a colour that made no highlight. */
export function applyHighlightSelection(
  nodeId: string,
  color: HighlightColor,
  onTextChange: (id: string, text: string) => void,
): boolean {
  const el = activeEditable();
  if (!el) return false;

  const { text, attachments } = splitAttachments(readSource(el));
  const range = getSelectionRange(el) ?? {
    start: text.length,
    end: text.length,
  };
  return writeHighlightPlan(
    el,
    nodeId,
    text,
    attachments,
    planHighlightPick(text, range.start, range.end, color),
    onTextChange,
  );
}

/** TOGGLE a highlight over the selection: an already-highlighted run is
 *  stripped back to its interior WITH its color emoji removed; anything else
 *  is wrapped in the last colour picked on this device (blue by default).
 *  Backs the toolbar's highlight button and the highlight plugin's
 *  `/highlight` + Mod+Shift+H. Returns true whenever a bullet is focused, even
 *  when the plan leaves the text unchanged, because keyboard handlers read the
 *  return value as "handled". Returns false only when nothing is focused. */
export function toggleHighlightSelection(
  nodeId: string,
  onTextChange: (id: string, text: string) => void,
): boolean {
  const el = activeEditable();
  if (!el) return false;

  const { text, attachments } = splitAttachments(readSource(el));
  const range = getSelectionRange(el) ?? {
    start: text.length,
    end: text.length,
  };
  writeHighlightPlan(
    el,
    nodeId,
    text,
    attachments,
    planHighlightToggle(text, range.start, range.end, lastHighlightColor()),
    onTextChange,
  );
  return true;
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
