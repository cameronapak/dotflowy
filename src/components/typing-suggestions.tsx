import { motion, useIsPresent, useReducedMotion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { NativeView } from "@/host/native";

import { getOutlineScroller } from "../data/outline-scroll";
import {
  softwareKeyboardOpen,
  useKeyboardViewport,
} from "../hooks/use-keyboard-viewport";
import { caretPosition } from "./caret-menu-utils";

declare module "@/host/native" {
  interface NativeViews {
    typingSuggestions: { present: boolean };
  }
}

/** Three 44px rows and the list's 8px padding, leaving an editing line on
 * unusually short visual viewports. Also used to budget Quick-add's draft. */
export function typingSuggestionsHeight(height: number) {
  return Math.max(0, Math.min(140, height - 48));
}

// WebKit doesn't expose the accessory frame. Only extend to a measured
// keyboard edge for a matching portrait viewport (iOS 27.3).
function accessoryUnderlap(height: number) {
  const vv = window.visualViewport;
  if (
    !vv ||
    !navigator.userAgent.includes("iPhone") ||
    !softwareKeyboardOpen(vv)
  )
    return 0;
  const standalone = matchMedia("(display-mode: standalone)").matches;
  if (
    window.outerWidth === 466 &&
    window.outerHeight === 678 &&
    Math.round(height) === (standalone ? 306 : 272)
  )
    return 374 - height;
  if (
    window.outerWidth === 402 &&
    window.outerHeight === 874 &&
    Math.round(height) === (standalone ? 416 : 384)
  )
    return 484 - height;
  return 0;
}

/** A keyboard accessory, not a dialog. It never locks the page or moves focus. */
export function TypingSuggestions({
  children,
  getEditor,
  onDismiss,
}: {
  children: ReactNode;
  getEditor: () => HTMLElement | null;
  onDismiss: () => void;
}) {
  const { height, offsetTop, zoomed } = useKeyboardViewport();
  const bodyRef = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const reducedMotion = useReducedMotion();
  const editor = getEditor();
  const capture = editor?.closest<HTMLElement>(".quick-add-popup");
  const short = !capture && height < 140;
  const underlap = capture || zoomed ? 0 : accessoryUnderlap(height);

  useEffect(() => {
    const body = bodyRef.current;
    if (!present || !editor || !body) return;
    const scroller = capture ? null : getOutlineScroller();
    let frame = 0;
    const revealCaret = () => {
      if (document.activeElement !== editor) return;
      const y = caretPosition(editor).y;
      if (capture) {
        const rect = capture.getBoundingClientRect();
        const top =
          rect.top + parseFloat(getComputedStyle(editor).lineHeight) + 4;
        const bottom = rect.bottom - 4;
        if (y > bottom) capture.scrollTop += y - bottom;
        else if (y < top) capture.scrollTop += y - top;
        return;
      }
      if (!scroller || height < 76) return;
      // Use the resting height and safe-area margin, not an animated rect.
      const frameRect = body.parentElement!.getBoundingClientRect();
      if (frameRect.top < -1) return;
      const margin = parseFloat(getComputedStyle(body).marginBottom);
      const bottom = frameRect.bottom - body.offsetHeight - margin;
      // The keyboard can shrink the viewport before the calendar collapses.
      // Don't start a smooth scroll that would clip the line above the outline.
      // The resize observer retries with the new bounds after collapse.
      const top = Math.max(frameRect.top, scroller.getBoundingClientRect().top);
      const lineBottom = top + parseFloat(getComputedStyle(editor).lineHeight);
      if (bottom < lineBottom) return;
      const delta = y - Math.max(bottom - 8, lineBottom);
      if (delta > 1)
        scroller.scrollBy({
          top: delta,
          behavior: reducedMotion ? "instant" : "smooth",
        });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(revealCaret);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(body);
    if (scroller) resize.observe(scroller);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [
    present,
    editor,
    capture,
    height,
    offsetTop,
    underlap,
    children,
    reducedMotion,
  ]);

  useEffect(() => {
    if (!present) return;
    const dismissOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !bodyRef.current?.contains(event.target) &&
        !editor?.contains(event.target)
      )
        onDismiss();
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [present, editor, onDismiss]);

  const frameStyle = {
    // A slash can mount the portal after Safari has already panned.
    top: underlap ? window.visualViewport?.offsetTop : offsetTop,
    height: height + underlap,
    "--accessory-underlap": `${underlap}px`,
  };
  return (
    <>
      <NativeView name="typingSuggestions" model={{ present }} />
      {createPortal(
        <div
          className="typing-suggestions-viewport"
          data-underlap={underlap || undefined}
          style={frameStyle}
        >
          <motion.div
            ref={bodyRef}
            className="typing-suggestions"
            data-exiting={!present ? "" : undefined}
            inert={!present}
            initial={{ opacity: 0, y: capture ? 8 : "100%" }}
            animate={{ opacity: 1, y: 0 }}
            exit={{
              opacity: 0,
              y: 8,
              transition: { duration: reducedMotion ? 0 : 0.12 },
            }}
            transition={{
              duration: reducedMotion ? 0 : capture ? 0.12 : 0.32,
              ease: "easeInOut",
            }}
            style={{
              maxHeight: short
                ? Math.max(0, height < 76 ? height : height - 32)
                : typingSuggestionsHeight(height) + underlap,
              marginBottom:
                !underlap && !short && height + offsetTop >= window.innerHeight
                  ? "env(safe-area-inset-bottom)"
                  : 0,
            }}
            // Cancel focus, not the touch pointer sequence: WebKit suppresses
            // the eventual click when touch pointerdown is default-prevented.
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="typing-suggestions-scroll scroll-fade">
              {children}
            </div>
          </motion.div>
        </div>,
        capture ?? document.body,
      )}
    </>
  );
}
