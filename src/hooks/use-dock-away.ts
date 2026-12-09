import { useEffect, useState, type RefObject } from "react";

/** How far the reader scrolls one way before the dock moves. */
const TRAVEL_PX = 24;
/** Momentum and trackpad inertia keep a gesture going after the input ends. */
const SETTLE_MS = 150;

const outlineOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest<HTMLElement>(".outline-scroll")
    : null;

/**
 * Whether the dock should slide away (issue #610, ADR 0076): while the reader
 * scrolls the outline down, or while the caret sits where the dock would
 * cover it. Only scrolling that follows a finger or wheel counts, so the
 * virtualizer re-seating rows, caret reveals, and drag autoscroll never move
 * the dock. Either end of the outline, including a rubber band past it, and
 * scrolling up bring it back. So does navigating to another page.
 */
export function useDockAway(
  dockRef: RefObject<HTMLElement | null>,
  rootId: string | null,
): boolean {
  const [away, setAway] = useState(false);
  const [page, setPage] = useState(rootId);
  if (page !== rootId) {
    setPage(rootId);
    setAway(false);
  }

  useEffect(() => {
    let scroller: HTMLElement | null = null;
    let anchor = 0;
    // +1 when the input asks the content to scroll down, -1 for up.
    let intent = 0;
    let fingerY: number | null = null;
    let settle = 0;
    let frame = 0;

    const end = () => {
      scroller = null;
      intent = 0;
    };
    const keepAlive = () => {
      clearTimeout(settle);
      settle = window.setTimeout(end, SETTLE_MS);
    };

    const touchStart = (event: TouchEvent) => {
      const el = outlineOf(event.target);
      const touch = event.touches[0];
      if (!el || !touch || event.touches.length !== 1) return;
      clearTimeout(settle);
      scroller = el;
      anchor = el.scrollTop;
      intent = 0;
      fingerY = touch.clientY;
    };
    const touchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (fingerY === null || y === undefined) return;
      if (y !== fingerY) intent = y < fingerY ? 1 : -1;
      fingerY = y;
    };
    const touchEnd = (event: TouchEvent) => {
      if (event.touches.length) return;
      fingerY = null;
      if (scroller) keepAlive();
    };
    const wheel = (event: WheelEvent) => {
      const el = outlineOf(event.target);
      if (!el || event.deltaY === 0) return;
      const direction = Math.sign(event.deltaY);
      if (scroller !== el || direction !== intent) anchor = el.scrollTop;
      scroller = el;
      intent = direction;
      keepAlive();
    };
    const scroll = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement) || !el.matches(".outline-scroll"))
        return;
      if (
        el.scrollTop <= 0 ||
        el.scrollTop >= el.scrollHeight - el.clientHeight - 1
      ) {
        setAway(false);
        anchor = el.scrollTop;
        return;
      }
      if (el !== scroller) return;
      if (fingerY === null) keepAlive();
      const travel = el.scrollTop - anchor;
      // Scrolling against the input is the app correcting its own offset.
      if (Math.sign(travel) !== intent) {
        anchor = el.scrollTop;
        return;
      }
      if (Math.abs(travel) < TRAVEL_PX) return;
      anchor = el.scrollTop;
      setAway(travel > 0);
    };
    // Without a software keyboard to lift it, such as with a hardware keyboard,
    // the caret can park under the dock, as at the end of the last row.
    const caretCheck = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const bar = dockRef.current?.firstElementChild;
        const active = document.activeElement;
        const selection = getSelection();
        if (
          !bar ||
          dockRef.current!.hidden ||
          dockRef.current!.hasAttribute("data-away") ||
          !(active instanceof HTMLElement) ||
          !active.matches(".node-text") ||
          !outlineOf(active) ||
          !selection?.focusNode ||
          !active.contains(selection.focusNode)
        )
          return;
        const range = document.createRange();
        range.setStart(selection.focusNode, selection.focusOffset);
        let caret = range.getBoundingClientRect();
        // An empty line has no glyph box; use the line's own box.
        if (!caret.height) caret = active.getBoundingClientRect();
        if (caret.bottom > bar.getBoundingClientRect().top) setAway(true);
      });
    };

    const passive = { capture: true, passive: true };
    document.addEventListener("touchstart", touchStart, passive);
    document.addEventListener("touchmove", touchMove, passive);
    document.addEventListener("touchend", touchEnd, passive);
    document.addEventListener("touchcancel", touchEnd, passive);
    document.addEventListener("wheel", wheel, passive);
    document.addEventListener("scroll", scroll, passive);
    document.addEventListener("selectionchange", caretCheck);
    return () => {
      clearTimeout(settle);
      cancelAnimationFrame(frame);
      document.removeEventListener("touchstart", touchStart, true);
      document.removeEventListener("touchmove", touchMove, true);
      document.removeEventListener("touchend", touchEnd, true);
      document.removeEventListener("touchcancel", touchEnd, true);
      document.removeEventListener("wheel", wheel, true);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("selectionchange", caretCheck);
    };
  }, [dockRef]);

  return away;
}
