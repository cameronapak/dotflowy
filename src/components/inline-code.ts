// Shared inline decoration for contentEditable bullet/title text. The tokens
// themselves (`code` runs, #tags, rich links) are PLUGIN-CONTRIBUTED:
// each registers a regex fragment + a declarative `render` in src/plugins/, and
// the registry composes them into one combined regex + dispatch (registry.ts).
// Attachments live outside the editable range. The remaining inline tokens
// share one decorate pass, serialization and source-offset caret math.
//
// Both the outline bullets (OutlineRow) and the zoomed page title
// (OutlineEditor's ZoomedTitle) render their stored markdown as live HTML:
// the contentEditable always holds formatted output (mono chips, tag chips,
// folded links), and each keystroke re-tokenizes the line, replacing only the
// changed DOM range. The caret is saved as an absolute SOURCE-character offset
// before the update and restored after.
//
// A #tag keeps its FULL source visible (the leading `#`), so its source string
// and rendered text have identical length. FOLDING tokens (links, inline code,
// emphasis) are the exception: each folds to a shorter atomic widget unless the
// caret is within/adjacent, when it reveals its markers as real, walk-through
// text -- a link's `[label](✎)` (bracket reveal, only the bare url
// stays an atom), or code/emphasis's dimmed `` ` ``/`*` markers flanking the
// styled run. An atom carries its full source in `data-src` (+
// `data-src-len`) and `contenteditable="false"`; the caret helpers below count
// it off `data-src` generically, so every consumer keeps speaking source
// offsets -- with no per-token special-casing.

import { useEffect, type RefObject } from "react";

import type { El, WidgetEl } from "../plugins/types";

import { splitAttachments } from "../data/attachment-references";
import { useEditorFeatures } from "../data/editor-features";
import {
  hasFoldingToken,
  renderToken,
  inlineTokenMatches,
} from "../plugins/registry";
import { WIDGET_TAG } from "./plugin-widget";

/** Repaint optional tokens without replacing local text or moving the caret.
 * Shared by rows, zoomed titles, and quick-add. IME completion uses the current
 * registry in each editor's existing composition-end handler. */
export function useEditorFeatureDecoration(
  ref: RefObject<HTMLElement | null>,
  composing: RefObject<boolean>,
) {
  const { bible, daily, ready } = useEditorFeatures();
  useEffect(() => {
    const el = ref.current;
    if (!el || composing.current) return;
    const focused = document.activeElement === el;
    decorate(el, readSource(el), focused ? getCaretOffset(el) : null, focused);
  }, [bible, daily, ready, ref, composing]);
}

/** True for a widget descriptor (Seam A's React mode) vs an `El`. */
function isWidgetEl(el: El | WidgetEl): el is WidgetEl {
  // SAFETY: typeof "object" rules out the El string form, leaving WidgetEl
  return typeof el === "object" && (el as WidgetEl).kind === "widget";
}

/** True for the plain-text `El` form vs any descriptor. */
function isStringEl(el: El | WidgetEl): el is string {
  return typeof el === "string";
}

// Last HTML we wrote to each element, so decorate() can skip a rebuild (and the
// caret jitter it causes) when nothing visible changed. Keyed by the element so
// it's compared against OUR generated string, never the browser's re-serialized
// innerHTML (which normalizes boolean attrs like `data-link` and would never
// match). A caret move that doesn't change the active link produces identical
// HTML, so the selectionchange reflow becomes a cheap no-op.
const renderCache = new WeakMap<
  HTMLElement,
  { html: string; attachments: string }
>();

// Build the display HTML for a line of text. Walks link/code/tag tokens in
// order, escaping the plain text between them (user input going into innerHTML)
// and wrapping each token.
//
// `revealOffset` is the caret's SOURCE offset, or null when the bullet is
// blurred. A link REVEALS (raw, decorated `[label](url)`) iff the caret sits
// within or adjacent to it (offset in `[start, end]`, boundaries inclusive so
// you can arrow/click in from either edge); otherwise it FOLDS to a clean <a>.
// A selection also keeps tokens containing either interior endpoint revealed,
// so restoring the range cannot snap that endpoint to an atom's edge.
function inlineMarkupElements(
  text: string,
  revealOffset: number | null,
  selection: { start: number; end: number } | null,
  sourceStart = 0,
  formattingOnly = false,
): (El | WidgetEl)[] {
  const children: (El | WidgetEl)[] = [];
  let last = 0;
  for (const m of inlineTokenMatches(text, formattingOnly)) {
    const localStart = m.index ?? 0;
    const start = sourceStart + localStart;
    const tok = m[0];
    const end = start + tok.length;
    children.push(text.slice(last, localStart));
    // The plugin that owns this token returns a declarative descriptor; the
    // core escapes + serializes it, so a plugin never hands us raw HTML.
    // Keep an interior selection endpoint addressable as real text. Endpoints
    // at atom boundaries need no reveal; a range can still select a whole atom.
    const endpoint =
      selection && selection.start !== selection.end
        ? [selection.start, selection.end].find(
            (offset) => offset > start && offset < end,
          )
        : undefined;
    children.push(
      renderToken(m, {
        revealOffset: endpoint ?? revealOffset,
        start,
        end,
        renderInline: (
          interior,
          interiorStart,
          onlyFormatting = formattingOnly,
        ) =>
          inlineMarkupElements(
            interior,
            revealOffset,
            selection,
            interiorStart,
            onlyFormatting,
          ),
      }),
    );
    last = localStart + tok.length;
  }
  children.push(text.slice(last));
  return children;
}

// Serialize a plugin's element descriptor (El) into the contentEditable HTML
// string. The core owns escaping: text children are HTML-escaped, attribute
// values are attr-escaped, `true` is a bare boolean attribute, and
// `false`/`undefined` drop the attribute. Insertion order is preserved so the
// generated HTML stays stable (the render cache compares strings).
function serializeEl(el: El | WidgetEl): string {
  if (isStringEl(el)) return escapeHtml(el);
  if (isWidgetEl(el)) return serializeWidget(el);
  let out = `<${el.tag}`;
  if (el.attrs) {
    for (const [name, value] of Object.entries(el.attrs)) {
      if (value === false || value == null) continue;
      if (value === true) out += ` ${name}`;
      else out += ` ${name}="${escapeAttr(String(value))}"`;
    }
  }
  out += ">";
  if (el.children) for (const child of el.children) out += serializeEl(child);
  out += `</${el.tag}>`;
  return out;
}

// Serialize a widget descriptor to the `<dotflowy-widget>` atom. The
// core owns the atom contract -- `data-src` (+ `data-src-len`) and
// `contenteditable="false"` make `readSource`/the caret math treat it as one
// opaque unit (isAtom keys on `data-src`), exactly like a folded link. The
// component mounts later, when plugin-widget upgrades the element by its
// `data-widget` id; `props` ride along as JSON in `data-props`. The atom's text
// child is the raw source -- a graceful pre-mount fallback that React replaces.
// The string is deterministic (stable attr order, JSON of an insertion-ordered
// props object) so the render cache still skips an unchanged rebuild.
function serializeWidget(w: WidgetEl): string {
  let out = `<${WIDGET_TAG} data-widget="${escapeAttr(w.widget ?? "")}"`;
  out += ` data-src="${escapeAttr(w.source)}"`;
  out += ` data-src-len="${w.source.length}"`;
  out += ` contenteditable="false"`;
  if (w.props && Object.keys(w.props).length > 0) {
    out += ` data-props="${escapeAttr(JSON.stringify(w.props))}"`;
  }
  if (w.attrs) {
    for (const [name, value] of Object.entries(w.attrs)) {
      if (value === false || value == null) continue;
      if (value === true) out += ` ${name}`;
      else out += ` ${name}="${escapeAttr(String(value))}"`;
    }
  }
  out += `>${escapeHtml(w.source)}</${WIDGET_TAG}>`;
  return out;
}

// Quote/angle-bracket-safe attribute value for the link href + data-src (they
// can carry arbitrary chars; encodeUrlForMarkdown only handles `( ) space`).
function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// True for an ATOMIC folding-token widget -- any element carrying its full
// source in `data-src` (a folded link, code, or emphasis run). Keyed on
// `data-src` alone, not on "link", so the caret math is generic over folding
// tokens. Non-folding tokens (#tags), a revealed run's markers,
// and revealed links carry no data-src, so they read back 1:1 as plain text.
function isAtom(node: Node): node is HTMLElement {
  // SAFETY: nodeType === 1 means the node is an Element, rendered here as HTMLElement
  return node.nodeType === 1 && (node as HTMLElement).hasAttribute("data-src");
}

function foldedSrcLen(el: HTMLElement): number {
  const n = Number(el.getAttribute("data-src-len"));
  return Number.isFinite(n) && n > 0
    ? n
    : (el.getAttribute("data-src") ?? "").length;
}

const SELECTED_ATOM_ATTR = "data-atom-selected";
let atomSelectionListenerInstalled = false;
// The single atom currently carrying SELECTED_ATOM_ATTR. Tracking it lets the
// selectionchange handler clear the marker in O(1) instead of sweeping the whole
// document on every caret move.
let markedAtom: HTMLElement | null = null;

// Reconstruct the markdown SOURCE from the live DOM. el.textContent is no longer
// the source once a folding token hides part of its source (a folded link shows
// only its label; folded code/emphasis hide their markers), so
// onInput/onCompositionEnd/paste read through this instead: walk the tree
// emitting `data-src` for atoms (folded links/code/emphasis, a revealed link's
// url chip) and textContent for everything else (a revealed run's markers +
// interior, and #tags, are all 1:1 with their source).
export function readSource(el: HTMLElement): string {
  return readEditableSource(el) + (renderCache.get(el)?.attachments ?? "");
}

export function readEditableSource(el: HTMLElement): string {
  let out = "";
  const visit = (node: Node) => {
    if (node.nodeType === 3 /* text */) {
      out += node.textContent ?? "";
      return;
    }
    if (isAtom(node)) {
      out += node.getAttribute("data-src") ?? "";
      return;
    }
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  return out;
}

// React owns a widget's children, not the serializer's raw-source fallback.
// Compare its host contract only, including widgets nested inside a highlight.
function sameDecoration(current: Node, next: Node): boolean {
  if (current.isEqualNode(next)) return true;
  if (!current.cloneNode(false).isEqualNode(next.cloneNode(false)))
    return false;
  if (current.nodeName === WIDGET_TAG.toUpperCase()) return true;
  if (current.childNodes.length !== next.childNodes.length) return false;
  for (let i = 0; i < current.childNodes.length; i++) {
    if (!sameDecoration(current.childNodes[i]!, next.childNodes[i]!))
      return false;
  }
  return true;
}

type SourceSelection = { start: number; end: number; backward: boolean };

// Re-render `el` as formatted HTML, optionally keeping the selection put. A DOM
// update can invalidate a (node, offset) selection, so we capture both endpoints
// and direction in SOURCE offsets first and re-derive them against the new
// tree after. The render cache skips unchanged HTML. When it changes, keep the
// equal prefix/suffix connected: rebuilding unchanged tokens would reload their
// images on every keystroke. Native edits often already match the desired DOM,
// in which case this leaves every child in place.
//
// `revealOffset` decides which token shows raw; see inlineMarkupElements.
export function decorate(
  el: HTMLElement,
  source: string,
  revealOffset: number | null,
  preserveCaret: boolean | SourceSelection,
): void {
  const { text, attachments } = splitAttachments(source);
  const selection =
    preserveCaret === true ? getSelectionRange(el) : preserveCaret || null;
  const html = inlineMarkupElements(text, revealOffset, selection)
    .map(serializeEl)
    .join("");
  const previous = renderCache.get(el);
  // Completing a reference by typing can leave the same generated HTML while
  // its raw Markdown still needs removing from the browser's editable DOM.
  if (
    previous?.html === html &&
    previous.attachments === attachments &&
    (!attachments || readEditableSource(el) === text)
  )
    return;
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = template.content;
  let start = el.firstChild;
  while (start && next.firstChild && sameDecoration(start, next.firstChild)) {
    start = start.nextSibling;
    next.firstChild.remove();
  }
  let end: ChildNode | null = null;
  let last = el.lastChild;
  while (
    start &&
    last &&
    last !== start.previousSibling &&
    next.lastChild &&
    sameDecoration(last, next.lastChild)
  ) {
    end = last;
    last = last.previousSibling;
    next.lastChild.remove();
  }
  while (start && start !== end) {
    const following = start.nextSibling;
    start.remove();
    start = following;
  }
  el.insertBefore(next, end);
  renderCache.set(el, { html, attachments });
  if (selection)
    setSelectionOffsets(el, selection.start, selection.end, selection.backward);
}

// Absolute count of SOURCE characters before the collapsed caret within `el`. A
// folded link contributes its full `data-src-len` (not its shorter label), so
// the returned offset indexes into node.text -- which is what Enter-split,
// Backspace, arrow nav, and the slash/tag menus all expect.
export function getCaretOffset(el: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.endContainer)) return 0;
  return sourceOffsetUpTo(el, range.endContainer, range.endOffset);
}

// The collapsed-or-not selection as absolute SOURCE character offsets within
// `el`, `start <= end`, plus direction for selection restoration. Used by paste
// and Enter to know what range they're replacing.
// Returns null when there's no selection inside `el`.
export function getSelectionRange(el: HTMLElement): SourceSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer))
    return null;
  const start = sourceOffsetUpTo(el, range.startContainer, range.startOffset);
  const end = sourceOffsetUpTo(el, range.endContainer, range.endOffset);
  const backward =
    !range.collapsed &&
    sel.anchorNode === range.endContainer &&
    sel.anchorOffset === range.endOffset;
  return { start, end, backward };
}

// Source length of the content from the start of `el` up to the DOM point
// (container, offset). Walks in document order, counting text-node lengths and
// folded-link source lengths, and stops once the point is reached. Handles both
// a text-node caret (container is the text node) and an element caret (container
// is an element, offset is a child index).
export function sourceOffsetUpTo(
  el: HTMLElement,
  container: Node,
  offset: number,
): number {
  let total = 0;
  let found = false;
  const visit = (node: Node) => {
    if (found) return;
    if (node.nodeType === 3 /* text */) {
      if (node === container) {
        total += offset;
        found = true;
      } else {
        total += node.textContent?.length ?? 0;
      }
      return;
    }
    if (isAtom(node)) {
      // SAFETY: isAtom is the HTMLElement type guard
      total += foldedSrcLen(node as HTMLElement);
      // Caret can't normally land inside an atomic widget; if it somehow did,
      // snap to just after it.
      if (node === container || node.contains(container)) found = true;
      return;
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      if (node === container && i === offset) {
        found = true;
        return;
      }
      visit(children[i]!);
      if (found) return;
    }
    if (node === container && offset >= children.length) found = true;
  };
  visit(el);
  return total;
}

// Drop the caret at absolute SOURCE character `offset`, walking nodes until the
// offset falls inside one. A folded link consumes its full source length; an
// offset landing "inside" the atomic token snaps to just after it (or before,
// at offset 0). Past-the-end lands at the very end.
export function setCaretOffset(el: HTMLElement, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  let remaining = offset;
  let placed = false;
  const visit = (node: Node) => {
    if (placed) return;
    if (node.nodeType === 3 /* text */) {
      const len = node.textContent?.length ?? 0;
      if (remaining <= len) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        placed = true;
      } else {
        remaining -= len;
      }
      return;
    }
    if (isAtom(node)) {
      // SAFETY: isAtom is the HTMLElement type guard
      const len = foldedSrcLen(node as HTMLElement);
      if (remaining <= len) {
        // SAFETY: isAtom is the HTMLElement type guard
        placeAtWidget(
          node as HTMLElement,
          remaining === 0 ? "before" : "after",
        );
        placed = true;
      } else {
        remaining -= len;
      }
      return;
    }
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  if (!placed) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

/** Return the currently selected atomic token, if the DOM selection is exactly
 *  one `data-src` atom inside `el`. */
export function getSelectedAtom(el: HTMLElement): HTMLElement | null {
  const child = selectedAtomFromSelection();
  return child && el.contains(child) ? child : null;
}

function selectedAtomFromSelection(): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount !== 1) return null;
  const range = sel.getRangeAt(0);
  if (range.collapsed) return null;
  if (range.startContainer !== range.endContainer) return null;
  const parent = range.startContainer;
  const child = parent.childNodes.item(range.startOffset);
  if (range.endOffset !== range.startOffset + 1 || !child || !isAtom(child)) {
    return null;
  }
  return child;
}

/** Make Left/Right treat an adjacent atom as a selectable stop: first keypress
 *  selects the chip, second keypress moves the caret past it. */
export function selectAdjacentAtom(
  el: HTMLElement,
  direction: "left" | "right",
): boolean {
  const selected = getSelectedAtom(el);
  if (selected) {
    placeAtWidget(selected, direction === "left" ? "before" : "after");
    return true;
  }

  const sel = window.getSelection();
  if (!sel || sel.rangeCount !== 1) return false;
  const range = sel.getRangeAt(0);
  if (!range.collapsed || !el.contains(range.endContainer)) return false;

  const caret = getCaretOffset(el);
  const atom = atomAtSourceBoundary(el, caret, direction);
  if (!atom) return false;
  selectAtom(atom);
  return true;
}

function isSelectableChip(atom: HTMLElement): boolean {
  return atom.hasAttribute("data-bible-ref");
}

function atomAtSourceBoundary(
  el: HTMLElement,
  offset: number,
  direction: "left" | "right",
): HTMLElement | null {
  let total = 0;
  let found: HTMLElement | null = null;
  const visit = (node: Node) => {
    if (found) return;
    if (node.nodeType === 3 /* text */) {
      total += node.textContent?.length ?? 0;
      return;
    }
    if (isAtom(node)) {
      // SAFETY: isAtom is the HTMLElement type guard
      const atom = node as HTMLElement;
      const len = foldedSrcLen(atom);
      // Only INTERACTIVE chips are arrow-selectable stops. A plain folding atom
      // (bold/code/link/highlight) has no keyboard action and no selected-state
      // affordance, so range-selecting it would just arm a silent deletion on
      // the next keystroke. (Currently that's the Bible chip; generalize to a
      // plugin opt-in when a second consumer appears.)
      if (
        isSelectableChip(atom) &&
        ((direction === "left" && total + len === offset) ||
          (direction === "right" && total === offset))
      ) {
        found = atom;
        return;
      }
      total += len;
      return;
    }
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  return found;
}

function selectAtom(atom: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel) return;
  installAtomSelectionListener();
  const range = document.createRange();
  range.selectNode(atom);
  sel.removeAllRanges();
  sel.addRange(range);
  syncAtomSelectionMarkers(atom);
}

function installAtomSelectionListener(): void {
  if (atomSelectionListenerInstalled) return;
  atomSelectionListenerInstalled = true;
  document.addEventListener("selectionchange", () => {
    syncAtomSelectionMarkers(selectedAtomFromSelection());
  });
}

function syncAtomSelectionMarkers(selected: HTMLElement | null): void {
  if (markedAtom && markedAtom !== selected) {
    markedAtom.removeAttribute(SELECTED_ATOM_ATTR);
  }
  markedAtom = selected;
  selected?.setAttribute(SELECTED_ATOM_ATTR, "true");
}

// Resolve an absolute SOURCE offset to a live DOM point (the inverse of
// sourceOffsetUpTo). Text nodes contribute their length; an atom contributes its
// full source length and any point inside it snaps to the atom's edge in its
// parent (the caret never enters an atom). Falls back to the end of `el`.
function domPointAt(
  el: HTMLElement,
  offset: number,
): { node: Node; offset: number } {
  let remaining = offset;
  let point: { node: Node; offset: number } | null = null;
  const visit = (node: Node) => {
    if (point) return;
    if (node.nodeType === 3 /* text */) {
      const len = node.textContent?.length ?? 0;
      if (remaining <= len) point = { node, offset: remaining };
      else remaining -= len;
      return;
    }
    if (isAtom(node)) {
      const len = foldedSrcLen(node);
      if (remaining <= len) {
        const parent = node.parentNode;
        if (parent) {
          const idx = Array.prototype.indexOf.call(parent.childNodes, node);
          point = { node: parent, offset: remaining === 0 ? idx : idx + 1 };
        }
      } else remaining -= len;
      return;
    }
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  return point ?? { node: el, offset: el.childNodes.length };
}

// Select the SOURCE range `[start, end]` within `el` (start === end collapses to
// a caret). The selection toolbar re-selects the just-wrapped
// interior so a re-press toggles it back off and the button stays lit; unlike
// setCaretOffset it addresses two points, one per edge.
export function setSelectionOffsets(
  el: HTMLElement,
  start: number,
  end: number,
  backward = false,
): void {
  const sel = window.getSelection();
  if (!sel) return;
  const a = domPointAt(el, start);
  const b = domPointAt(el, end);
  if (backward) sel.setBaseAndExtent(b.node, b.offset, a.node, a.offset);
  else sel.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
}

// Collapse the selection just before/after an atomic folded-link widget, by
// addressing the position in its parent (the caret never goes inside it).
function placeAtWidget(widget: HTMLElement, side: "before" | "after"): void {
  const sel = window.getSelection();
  const parent = widget.parentNode;
  if (!sel || !parent) return;
  const idx = Array.prototype.indexOf.call(parent.childNodes, widget);
  const range = document.createRange();
  range.setStart(parent, side === "before" ? idx : idx + 1);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  widget.removeAttribute(SELECTED_ATOM_ATTR);
  if (markedAtom === widget) markedAtom = null;
}

// Per-link reveal reflow. While a bullet is focused, watch the caret: as it
// crosses into or out of a link, re-decorate so exactly the link under the
// caret is revealed (and others fold). Cheap by design -- it bails on a
// link-free line, and decorate()'s render cache makes a move within the same
// active link a no-op. `paused` suspends it during IME composition. Returns a
// cleanup to call on blur.
export function watchCaretReveal(
  el: HTMLElement,
  paused: () => boolean,
): () => void {
  const handler = () => {
    if (paused() || document.activeElement !== el) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    if (!el.contains(sel.getRangeAt(0).endContainer)) return;
    const text = readSource(el);
    if (!hasFoldingToken(text)) return; // fast path: nothing here can reveal
    decorate(el, text, getCaretOffset(el), true);
  };
  document.addEventListener("selectionchange", handler);
  return () => document.removeEventListener("selectionchange", handler);
}

// Reveal the link under the caret on the NEXT animation frame, not synchronously.
// On a mouse click, focus fires before the browser finalizes the click caret; a
// synchronous reveal would expand the folded link under the pointer first, so a
// click at the visual END of the line then lands geometrically in the MIDDLE of
// the now-longer markdown. Deferring lets the click settle against the folded
// layout (caret at the true end); we then re-read the source offset, reveal, and
// restore the caret. No-op if focus left before the frame. The selectionchange
// watcher already covers a click; this is the belt for a focus that emits no
// selectionchange (e.g. a programmatic el.focus()).
//
// The text is re-read from the DOM AT FRAME TIME (readSource), never captured
// at focus time: a synchronous edit landing between the focus and the frame
// (a cut, a paste) would otherwise be repainted over with the stale snapshot.
// `onRevealed` receives the text that was actually rendered.
export function revealLinkAtCaret(
  el: HTMLElement,
  onRevealed?: (text: string) => void,
): void {
  requestAnimationFrame(() => {
    if (document.activeElement !== el) return;
    const text = readSource(el);
    const caret = getCaretOffset(el);
    decorate(el, text, caret, true);
    onRevealed?.(text);
  });
}
