import { useLayoutEffect, useState } from "react";

import { softwareKeyboardOpen } from "./use-keyboard-viewport";

// WebKit paints the extra column but can target the document instead of
// the button there. Forward only a stationary, single-finger tap (ADR 0076).
function forwardColumnTaps(signal: AbortSignal) {
  function hit(touch: Touch) {
    if (
      document.querySelector(
        'dialog[open], [role="dialog"], [role="menu"], [aria-modal="true"]',
      )
    )
      return;
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      ".mobile-glass-header-trailing button",
    );
    return [...buttons].find((button) => {
      const r = button.getBoundingClientRect();
      return (
        touch.clientX >= r.left &&
        touch.clientX < r.right &&
        touch.clientY >= r.top &&
        touch.clientY < r.bottom &&
        button.checkVisibility({ visibilityProperty: true }) &&
        !button.closest("[inert]")
      );
    });
  }

  let pressed: HTMLButtonElement | undefined;
  const options = { capture: true, signal };
  window.addEventListener(
    "touchstart",
    (event) => {
      pressed =
        event.touches.length === 1 &&
        (event.target === document.documentElement ||
          event.target === document.body)
          ? hit(event.touches[0]!)
          : undefined;
    },
    options,
  );
  const cancel = () => {
    pressed = undefined;
  };
  window.addEventListener("touchmove", cancel, options);
  window.addEventListener("touchcancel", cancel, options);
  window.addEventListener(
    "touchend",
    (event) => {
      const button = pressed;
      cancel();
      if (button && hit(event.changedTouches[0]!) === button) {
        event.preventDefault();
        button.click();
      }
    },
    { ...options, passive: false },
  );
}

export function useDuoRail() {
  const [rail, setRail] = useState(false);
  useLayoutEffect(() => {
    if (
      !("standalone" in navigator && navigator.standalone) ||
      !navigator.userAgent.includes("iPhone")
    )
      return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="viewport"]',
    );
    const original = meta?.content;
    let taps: AbortController | undefined;
    let timer: number;
    function update() {
      // The layout viewport excludes the system column on iOS 27.2.
      // Use outer dimensions so expanding the paint area cannot change modes.
      const size = `${window.outerWidth}x${window.outerHeight}`;
      const supported = ["466x678", "678x466", "951x669"].includes(size);
      if (!supported && size !== "669x951" && !root.dataset.duoRail) return;
      // Otherwise WebKit zooms out to fit the extra column on refold.
      if (
        meta &&
        original &&
        (supported || size === "669x951") &&
        meta.content === original
      ) {
        meta.content = `${original}, minimum-scale=1, shrink-to-fit=no`;
      }
      const body = getComputedStyle(document.body);
      const left = parseFloat(body.paddingLeft) >= 76;
      const inset = left || parseFloat(body.paddingRight) >= 76;
      const side =
        left ||
        (!inset && size === "678x466" && screen.orientation.angle === 90)
          ? "left"
          : "right";
      const outside = supported && !inset;
      if (supported) root.dataset.duoRail = side;
      else delete root.dataset.duoRail;
      root.toggleAttribute("data-duo-outside", outside);
      const editing =
        supported &&
        viewport &&
        viewport.height > 0 &&
        softwareKeyboardOpen(viewport);
      root.toggleAttribute("data-duo-editing", !!editing);
      if (!editing && (outside || taps))
        window.scrollTo(outside && side === "left" ? 84 : 0, 0);
      if (outside && !taps) {
        taps = new AbortController();
        forwardColumnTaps(taps.signal);
      } else if (!outside) {
        taps?.abort();
        taps = undefined;
      }
      setRail(supported);
    }
    function settle() {
      update();
      // Folding can finish after the last resize notification.
      clearTimeout(timer);
      timer = window.setTimeout(update, 400);
    }
    const events = ["resize", "orientationchange", "pageshow"];
    for (const event of events) window.addEventListener(event, settle);
    viewport?.addEventListener("resize", settle);
    settle();
    return () => {
      for (const event of events) window.removeEventListener(event, settle);
      viewport?.removeEventListener("resize", settle);
      clearTimeout(timer);
      taps?.abort();
      if (meta && original && meta.content !== original)
        meta.content = original;
      delete root.dataset.duoRail;
      delete root.dataset.duoOutside;
      delete root.dataset.duoEditing;
    };
  }, []);
  return rail;
}
