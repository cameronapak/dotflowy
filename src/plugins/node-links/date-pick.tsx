// "Pick a date…" in the `[[` / `@` picker: a month calendar at the
// caret. Picking a day types `[[YYYY-MM-DD]] ` through a native insertText, so
// the editor's own onInput path saves it, as the `/` entries do. The popover
// prevents mousedown so the editor keeps focus and its caret the whole time.

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { hasNativeHost, NativeView } from "@/host/native";

import type { WeekStart } from "../../data/date-links";
import type { PluginContext } from "../types";

import { caretPosition } from "../../components/caret-menu-utils";
import { getSelectionRange } from "../../components/inline-code";
import { MonthGrid, monthKeyOf } from "../../components/month-grid";
import { useDismissable } from "../../components/use-dismissable";
import { useKeyboardViewport } from "../../hooks/use-keyboard-viewport";

declare module "@/host/native" {
  interface NativeViews {
    datePick: {
      initialKey: string;
      weekStart: WeekStart;
      /** Insert the date at the caret, close, and return the new caret offset. */
      pick: (dayKey: string) => number | void;
      close: () => void;
    };
  }
}

const WIDTH = 288;
/** The caret line's height, so a flipped calendar clears the line it sits on. */
const LINE = 28;

export function openDatePick(
  ctx: PluginContext,
  initialKey: string,
  weekStart: WeekStart,
): void {
  // SAFETY: document.activeElement is an Element or null; editors are HTMLElements
  const el = document.activeElement as HTMLElement | null;
  if (!el?.isContentEditable) return;
  const pos = caretPosition(el);
  const start = getSelectionRange(el)?.start ?? 0;
  const close = () => ctx.openOverlay(null);
  const pick = (key: string) => {
    const token = `[[${key}]] `;
    close();
    el.focus();
    if (!document.execCommand("insertText", false, token)) return;
    ctx.onCommandApplied?.();
    return start + token.length;
  };
  if (hasNativeHost()) {
    ctx.openOverlay(
      <NativeView
        name="datePick"
        model={{ initialKey, weekStart, pick, close }}
      />,
    );
    return;
  }
  ctx.openOverlay(
    <DatePickPopover
      x={pos.x}
      y={pos.y}
      initialKey={initialKey}
      weekStart={weekStart}
      onClose={close}
      onPick={pick}
    />,
  );
}

function DatePickPopover({
  x,
  y,
  initialKey,
  weekStart,
  onClose,
  onPick,
}: {
  x: number;
  y: number;
  initialKey: string;
  weekStart: WeekStart;
  onClose: () => void;
  onPick: (key: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [viewMonth, setViewMonth] = useState(monthKeyOf(initialKey));
  // Measured once before paint: the grid always shows six weeks, so its
  // height is fixed, and touch rows are taller than mouse rows.
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    setHeight(ref.current?.offsetHeight ?? 0);
  }, []);
  // The visible area, which shrinks when a phone keyboard opens.
  const viewport = useKeyboardViewport();
  useDismissable(ref, onClose);

  // Below the caret, flipped above it when it would run under the keyboard or
  // off screen, and clamped into the visible area when neither side fits.
  const left = Math.max(8, Math.min(x, window.innerWidth - WIDTH - 8));
  const minTop = viewport.offsetTop + 8;
  const maxBottom = viewport.offsetTop + viewport.height - 8;
  const below = y + 4;
  const above = y - LINE - height - 4;
  const top =
    below + height <= maxBottom
      ? below
      : above >= minTop
        ? above
        : Math.max(minTop, maxBottom - height);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Pick a date"
      data-testid="date-pick"
      className="desktop-menu fixed z-50"
      // Hidden for the one pre-paint pass that measures its height.
      style={{
        left,
        top,
        width: WIDTH,
        visibility: height ? undefined : "hidden",
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <MonthGrid
        viewMonth={viewMonth}
        onViewMonthChange={setViewMonth}
        selectedDayKey={initialKey}
        weekStart={weekStart}
        onPick={onPick}
      />
    </div>,
    document.body,
  );
}
