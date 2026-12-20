import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { isMirrorsEnabled } from "../data/flags";
import { getOutlineScroller } from "../data/outline-scroll";
import {
  clearSelection,
  getSelectionRootIds,
  getSelectionState,
  selectSpan,
} from "../data/selection-state";
import { countSubtreeNodes } from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import {
  getViewFilter,
  getViewIsHidden,
  getViewRootId,
} from "../data/view-state";
import { virtualRowRect } from "../data/virtual-nav";
import { buildVisibleRows } from "../data/visible-order";
import { blocksCaret } from "../plugins/registry";

/**
 * Mouse entry into node multi-selection (ADR 0018, issue #476). Three presses
 * feed the same `selectSpan(anchor, focus)` event, so every pointer selection
 * is the one sibling run the keyboard makes:
 *
 * - **Gutter drag.** A press on a row's empty space (indent, padding, right of
 *   the text, or either outer margin) arms a vertical range drag from that row.
 * - **Text-drag promotion.** A native text drag stays text until the pointer
 *   enters another row; then the text range drops and whole nodes select.
 * - **Shift-click.** Extends from the selection's anchor, or from the row that
 *   holds the caret.
 *
 * The row under the pointer comes from the virtualizer's geometry, by y only,
 * so rows outside the rendered window still resolve while the edge auto-scroll
 * runs. Touch never enters here: its long press belongs to reorder and native
 * text selection. Bullet presses stay drag-to-reorder.
 */

// Movement (px) before a gutter press becomes a drag; a shorter press is a click.
const THRESHOLD = 4;
// Auto-scroll band and top speed, matching drag-to-reorder's feel.
const EDGE = 72;
const SCROLL_MAX = 18;
// Exact targets that count as a row's empty space. Matching the element itself
// (not an ancestor) keeps badges, chips, and plugin controls out.
const GUTTER =
  'li.outline-node, .outline-row, .row-body, span.collapse-toggle, .outline-list, .outline-canvas, .outline-canvas-viewport, .outline-scroll > [role="region"], .outline-scroll';
// Controls that own their own press.
const IGNORE =
  "button, a, input, textarea, select, label, [data-selection-menu], [role='menu']";

type Mode = "gutter" | "text" | "shift";

interface DragSelectState {
  pointerId: number;
  mode: Mode;
  anchor: string;
  startX: number;
  startY: number;
  startScrollTop: number;
  lastX: number;
  lastY: number;
  marquee: {
    box: HTMLDivElement;
    count: HTMLSpanElement;
    roots: string[] | null;
  } | null;
  keys: string[];
  active: boolean;
  raf: number | null;
  move: (e: PointerEvent) => void;
  up: (e: PointerEvent) => void;
  cancel: (e: PointerEvent) => void;
}

function rowKeyOf(target: Element): string | null {
  return (
    target.closest("li.outline-node")?.querySelector<HTMLElement>(".node-text")
      ?.dataset.historyKey ?? null
  );
}

/** The visible row whose box holds `y`, clamped to the first and last rows. */
function keyAtY(keys: string[], y: number): string | null {
  const scroller = getOutlineScroller();
  if (!scroller) return null;
  const offset = scroller.scrollTop - scroller.getBoundingClientRect().top;
  let last: string | null = null;
  for (const key of keys) {
    const rect = virtualRowRect(key, offset);
    if (!rect) continue;
    if (y < rect.top) return last ?? key;
    last = key;
    if (y < rect.top + rect.height) return key;
  }
  return last;
}

/** Swallow the click that follows a pointer selection, so a dead-space
 *  tap-to-edit cannot focus a row and clear what was just selected. */
function swallowNextClick() {
  const swallow = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

export function useDragSelect() {
  const state = useRef<DragSelectState | null>(null);

  const cleanup = useCallback(function cleanup() {
    const s = state.current;
    if (!s) return;
    if (s.raf != null) cancelAnimationFrame(s.raf);
    document.removeEventListener("pointermove", s.move);
    document.removeEventListener("pointerup", s.up);
    document.removeEventListener("pointercancel", s.cancel);
    window.removeEventListener("blur", cleanup);
    s.marquee?.box.remove();
    document.body.classList.remove("drag-selecting");
    state.current = null;
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const update = useCallback(() => {
    const s = state.current;
    if (!s?.active) return;
    // Chromium keeps extending a native drag range; keep the slab text-free.
    window.getSelection()?.removeAllRanges();
    const key = keyAtY(s.keys, s.lastY);
    if (key) selectSpan(s.anchor, key);
    if (s.marquee) {
      const scroller = getOutlineScroller();
      if (!scroller) return;
      const bounds = scroller.getBoundingClientRect();
      // Keep the origin on the pressed row as it scrolls behind the header.
      const originY = s.startY + s.startScrollTop - scroller.scrollTop;
      const top = Math.max(bounds.top, Math.min(originY, s.lastY));
      const bottom = Math.min(bounds.bottom, Math.max(originY, s.lastY));
      const { box, count } = s.marquee;
      const style = box.style;
      style.left = `${Math.min(s.startX, s.lastX)}px`;
      style.top = `${top}px`;
      style.width = `${Math.abs(s.lastX - s.startX)}px`;
      style.height = `${Math.max(0, bottom - top)}px`;

      // The actor keeps the same roots while the pointer stays in the run.
      const roots = getSelectionRootIds();
      if (roots !== s.marquee.roots) {
        s.marquee.roots = roots;
        count.textContent = `${countSubtreeNodes(getTreeIndex(), roots)} selected`;
      }
      const x = Math.max(0, Math.min(s.lastX, window.innerWidth));
      const y = Math.max(0, Math.min(s.lastY, window.innerHeight));
      count.style.left = `${x}px`;
      count.style.top = `${y}px`;
      const dx = window.innerWidth - x < 140 ? "calc(-100% - 14px)" : "18px";
      const dy = window.innerHeight - y < 48 ? "calc(-100% - 12px)" : "12px";
      count.style.transform = `translate(${dx}, ${dy})`;
    }
  }, []);

  const tick = useCallback(
    function loop() {
      const s = state.current;
      if (!s?.active) return;
      s.raf = requestAnimationFrame(loop);
      const scroller = getOutlineScroller();
      if (!scroller) return;
      const b = scroller.getBoundingClientRect();
      let dy = 0;
      if (s.lastY < b.top + EDGE)
        dy = -SCROLL_MAX * (1 - Math.max(0, s.lastY - b.top) / EDGE);
      else if (s.lastY > b.bottom - EDGE)
        dy = SCROLL_MAX * (1 - Math.max(0, b.bottom - s.lastY) / EDGE);
      if (dy !== 0) {
        scroller.scrollBy(0, dy);
        update();
      }
    },
    [update],
  );

  const activate = useCallback(() => {
    const s = state.current;
    if (!s) return;
    s.active = true;
    if (s.mode !== "shift") {
      const box = document.createElement("div");
      box.className = "selection-marquee";
      const count = document.createElement("span");
      count.className = "drag-pill";
      box.appendChild(count);
      document.body.appendChild(box);
      s.marquee = { box, count, roots: null };
    }
    document.body.classList.add("drag-selecting");
    // Caret and selection are mutually exclusive (ADR 0018).
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    s.raf = requestAnimationFrame(tick);
  }, [tick]);

  const begin = useCallback(
    (e: ReactPointerEvent, rowKey: string | null, mode: Mode) => {
      const keys = buildVisibleRows(
        getTreeIndex(),
        getViewRootId(),
        getViewIsHidden(),
        getViewFilter(),
        isMirrorsEnabled(),
      ).map((row) => row.key);
      const anchor = rowKey ?? keyAtY(keys, e.clientY);
      if (!anchor) return;
      const move = (ev: PointerEvent) => {
        const s = state.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        s.lastX = ev.clientX;
        s.lastY = ev.clientY;
        if (!s.active) {
          if (
            Math.hypot(ev.clientX - s.startX, ev.clientY - s.startY) < THRESHOLD
          )
            return;
          // A text drag stays native text selection inside its own row.
          if (s.mode === "text" && keyAtY(s.keys, ev.clientY) === s.anchor)
            return;
          activate();
          scroller.setPointerCapture(ev.pointerId);
        }
        update();
      };
      const up = (ev: PointerEvent) => {
        const s = state.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        if (s.active) update();
        if (s.active || s.mode === "shift") swallowNextClick();
        // A plain gutter click leaves selection mode, as any click does.
        else if (s.mode === "gutter") clearSelection();
        cleanup();
      };
      const cancel = (ev: PointerEvent) => {
        if (ev.pointerId === state.current?.pointerId) cleanup();
      };
      const scroller = e.currentTarget;
      state.current = {
        pointerId: e.pointerId,
        mode,
        anchor,
        startX: e.clientX,
        startY: e.clientY,
        startScrollTop: scroller.scrollTop,
        lastX: e.clientX,
        lastY: e.clientY,
        marquee: null,
        keys,
        active: false,
        raf: null,
        move,
        up,
        cancel,
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", cancel);
      window.addEventListener("blur", cleanup);
    },
    [activate, cleanup, update],
  );

  return useCallback(
    (e: ReactPointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0 || state.current) return;
      if (e.defaultPrevented || !(e.target instanceof HTMLElement)) return;
      const target = e.target;
      if (
        target === e.currentTarget &&
        e.clientX >= target.getBoundingClientRect().left + target.clientWidth
      )
        return;
      if (target.closest(IGNORE) || blocksCaret(target)) return;
      const rowKey = rowKeyOf(target);

      if (e.shiftKey) {
        const caretKey =
          document.activeElement instanceof HTMLElement
            ? document.activeElement.closest<HTMLElement>(".node-text")?.dataset
                .historyKey
            : undefined;
        const selection = getSelectionState();
        const anchor = selection?.anchorId ?? caretKey;
        // Shift-click inside the caret's own row extends text natively.
        if (!anchor || !rowKey || (!selection && anchor === rowKey)) return;
        // Cancelling pointerdown suppresses the compatibility mousedown, so
        // neither selection mode's click-to-clear nor native text extension runs.
        e.preventDefault();
        begin(e, anchor, "shift");
        activate();
        selectSpan(anchor, rowKey);
        return;
      }

      if (target.closest(".node-text")) {
        if (rowKey) begin(e, rowKey, "text");
        return;
      }

      if (target.matches(GUTTER)) begin(e, rowKey, "gutter");
    },
    [activate, begin],
  );
}
