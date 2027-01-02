import type { PointerEvent as ReactPointerEvent } from "react";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { getSelectionState, subscribeSelection } from "../data/selection-state";

/**
 * Touch swipe on an outline row to select it, or unselect it when it is
 * already selected. A swipe never moves the node.
 *
 * Ownership rules, so the swipe never fights the row's other touch gestures:
 * - `.outline-row` sets `touch-action: pan-y pinch-zoom` on coarse pointers, so
 *   the browser keeps vertical scrolling and leaves horizontal moves to us.
 * - The swipe must lock its direction within the 350 ms that the bullet's
 *   long-press reorder and native text selection wait for. A press held past
 *   that belongs to them.
 * - A mostly vertical move is a scroll; the swipe lets go.
 * - Touches starting in the screen-edge band are left to iOS back/forward.
 * - Chevrons, chips, and other controls keep their own gestures. A link does
 *   not: it can cover a row's whole text, and its tap survives, because only a
 *   swipe that locked swallows the click.
 */

type SwipeAction = "select" | "unselect";

// Movement (px) before the gesture picks an axis.
const SLOP = 10;
// Finger travel (px) that arms the toggle.
const COMMIT = 56;
// How far the row itself slides right before it slows down.
const TRAVEL = 32;
// A left swipe barely moves the row, so its bullet, near the left edge, never
// slides off screen.
const TRAVEL_LEFT = 14;
// A press held this long before moving belongs to long-press reorder or native
// text selection (use-drag-reorder's TOUCH_HOLD_MS).
const HOLD_MS = 350;
// iOS Safari's edge swipe navigates back/forward. Leave that band alone.
const EDGE = 24;
// Controls inside a row whose taps and drags stay theirs.
const IGNORE =
  ".collapse-toggle, input, textarea, select, iframe, button:not(.bullet)";

interface SwipeDeps {
  /** Whether the row is part of the active node selection. */
  isSelected: (key: string) => boolean;
  /** Commit the toggle. */
  onSwipe: (key: string, action: SwipeAction) => void;
}

interface SwipeState {
  key: string;
  row: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  pressedAt: number;
  locked: boolean;
  armed: SwipeAction | null;
}

/** Rubber-band past a limit, so the row follows the finger but slows down. */
function resist(distance: number, limit: number, factor: number) {
  const abs = Math.abs(distance);
  if (abs <= limit) return distance;
  return Math.sign(distance) * (limit + (abs - limit) * factor);
}

// Each row's pending glide-end, so a quick re-swipe cancels the old one instead
// of having it strip the new glide's offset mid-flight.
const glides = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function useRowSwipe(deps: SwipeDeps) {
  const depsRef = useRef(deps);
  useLayoutEffect(() => {
    depsRef.current = deps;
  }, [deps]);
  const state = useRef<SwipeState | null>(null);
  const listeners = useRef<(() => void) | null>(null);

  // Glide the row back to rest, then drop the offset so an idle row carries no
  // translate (styles.css).
  const reset = useCallback((row: HTMLElement) => {
    const li = row.parentElement;
    if (!row.hasAttribute("data-swiping")) {
      li?.removeAttribute("data-swipe-tint");
      return;
    }
    row.removeAttribute("data-swiping");
    row.setAttribute("data-swipe-return", "");
    // Start the transition from the current offset, then animate to zero.
    void row.offsetWidth;
    row.style.setProperty("--swipe-x", "0px");
    clearTimeout(glides.get(row));
    glides.set(
      row,
      setTimeout(() => {
        glides.delete(row);
        row.removeAttribute("data-swipe-return");
        row.removeAttribute("data-swipe-right");
        row.style.removeProperty("--swipe-x");
        // The slot tint stays through the glide, so a committed select hands
        // over to the selection fill (same color) without a gap.
        li?.removeAttribute("data-swipe-tint");
      }, 240),
    );
  }, []);

  const end = useCallback(() => {
    listeners.current?.();
    listeners.current = null;
    const s = state.current;
    state.current = null;
    if (s) reset(s.row);
  }, [reset]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      if (!(e.target instanceof Element)) return;
      if (e.target.closest(IGNORE)) return;
      const row = e.target.closest<HTMLElement>(".outline-row");
      const key = row
        ?.querySelector<HTMLElement>(".node-text")
        ?.getAttribute("data-history-key");
      if (!row || !key) return;
      if (e.clientX < EDGE || e.clientX > window.innerWidth - EDGE) return;
      // A live text selection in this row: the finger is adjusting it.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && row.contains(sel.anchorNode)) return;
      end();

      state.current = {
        key,
        row,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        pressedAt: performance.now(),
        locked: false,
        armed: null,
      };

      const onMove = (ev: PointerEvent) => {
        const s = state.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        const dx = ev.clientX - s.startX;
        const dy = ev.clientY - s.startY;
        if (!s.locked) {
          if (Math.hypot(dx, dy) < SLOP) return;
          // Too late (long-press territory) or a scroll: not ours.
          if (
            performance.now() - s.pressedAt > HOLD_MS ||
            Math.abs(dx) < Math.abs(dy) * 1.2
          ) {
            end();
            return;
          }
          s.locked = true;
          // A re-swipe during the glide back follows the finger at once.
          clearTimeout(glides.get(s.row));
          glides.delete(s.row);
          s.row.removeAttribute("data-swipe-return");
          s.row.setAttribute("data-swiping", "");
        }
        s.armed =
          Math.abs(dx) >= COMMIT
            ? depsRef.current.isSelected(s.key)
              ? "unselect"
              : "select"
            : null;
        const x =
          dx < 0 ? resist(dx, TRAVEL_LEFT, 0.08) : resist(dx, TRAVEL, 0.15);
        s.row.style.setProperty("--swipe-x", `${x}px`);
        // Only a rightward slide can stick out past the canvas (styles.css).
        s.row.toggleAttribute("data-swipe-right", x > 0);
        // Tint the row's resting slot (the li, which doesn't move) in the
        // selection's own color, so letting go changes nothing.
        const li = s.row.parentElement;
        if (s.armed) li?.setAttribute("data-swipe-tint", s.armed);
        else li?.removeAttribute("data-swipe-tint");
      };

      const onUp = (ev: PointerEvent) => {
        const s = state.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        const { key: k, locked, armed } = s;
        end();
        if (!locked) return;
        // A swipe is not a tap: swallow the click that may follow, so the row
        // doesn't focus its text and open the keyboard.
        const swallow = (c: Event) => {
          c.stopPropagation();
          c.preventDefault();
        };
        // A new press owns its own click, so a quick tap on the selection
        // actions right after a swipe still lands.
        const stop = () => {
          document.removeEventListener("click", swallow, true);
          document.removeEventListener("pointerdown", stop, true);
        };
        document.addEventListener("click", swallow, {
          capture: true,
          once: true,
        });
        document.addEventListener("pointerdown", stop, { capture: true });
        setTimeout(stop, 400);
        if (armed) depsRef.current.onSwipe(k, armed);
      };

      const onCancel = (ev: PointerEvent) => {
        if (state.current && ev.pointerId === state.current.pointerId) end();
      };

      // Escape or another selection command supersedes this gesture. A final
      // move before lift must not arm a new action against the new selection.
      const selection = getSelectionState();
      const unsubscribe = subscribeSelection(() => {
        if (getSelectionState() !== selection) end();
      });
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onCancel);
      listeners.current = () => {
        unsubscribe();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
      };
    },
    [end],
  );

  useEffect(() => end, [end]);

  return onPointerDown;
}
