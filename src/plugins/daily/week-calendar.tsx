// Week calendar strip: a subheader band shown ONLY when zoomed on a
// daily day note, for one-click day-to-day navigation.
//
// Adapted from iconiqui's week-calendar
// (https://iconiqui.com/display-and-content/week-calendar), MIT licensed. This is
// a purpose-built rewrite, not a vendored copy: only the seven-pill week row, the
// tween-animated selection pill, and chevron paging are kept -- the grabber
// handle, the week->month morph/grid, drag/swipe gestures, and the blur dissolve
// are deliberately cut. The strip has a compact month
// picker on the month label (popover), not an in-strip month morph. The chrome
// stays STATIONARY across day switches: the pill (the sole mover) tweens with
// the house curve, the week row has no entrance animation, and paging swaps
// instantly. Styled with dotflowy theme tokens
// (bg-muted / text-muted-foreground / primary / border), never the upstream
// palette. Account Calendar-week truth stays in date-links.ts -- this file adds
// no parallel week math.

import { useParams } from "@tanstack/react-router";
import { useReducedMotion } from "motion/react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { hasNativeHost, NativeView } from "@/host/native";
import { ChevronLeftIcon, ChevronRightIcon, RefreshIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { ActionButton } from "@/plugins/kit";

import type { PluginContext } from "../types";

import {
  dayKeyToWeekKey,
  formatDateFull,
  localDateKey,
  monthKeyToYearKey,
  monthLabel,
  scaffoldKeyKind,
  shiftWeekKey,
  weekKeyToDays,
  weekKeyToMonthKey,
  weekLabel,
  type WeekStart,
} from "../../data/date-links";
import { learn, useEditorFeatures } from "../../data/editor-features";
import { scrollStreamTo, useStreamView } from "../../data/view-stream";
import { useScaffoldKey } from "./daily-index";
import { useDateRouteAlias } from "./date-route-alias";
import { isDayRoute } from "./day-stream";
import { useDaysWithContent } from "./days-with-content";
import { dateTarget } from "./get-or-create";
import { MonthPickerButton, NativeMonthPicker } from "./month-picker";

const WEEKDAY_INITIALS = {
  monday: ["M", "T", "W", "T", "F", "S", "S"],
  sunday: ["S", "M", "T", "W", "T", "F", "S"],
} as const;

// The editor is keyed by route, so switching days remounts this component. Keep
// only the click's horizontal delta across that boundary; shared-layout Motion
// also projected the window's scroll restoration into y/scale, making the pill
// dive out of the sticky calendar when the source day was scrolled.
type SelectionHandoff = {
  dayKey: string;
  x: number;
};

let pendingSelectionHandoff: SelectionHandoff | null = null;

declare module "@/host/native" {
  interface NativeViews {
    weekCalendar: {
      days: readonly string[];
      dayKey: string;
      today: string;
      weekStart: WeekStart;
      withContent: ReadonlySet<string>;
      paged: boolean;
      monthKey: string | null;
      label: string;
      previousWeek: () => void;
      nextWeek: () => void;
      currentWeek: () => void;
      openMonth: () => void;
      pickDay: (dayKey: string) => void;
    };
  }
}

export function useVisibleDay() {
  const params = useParams({ strict: false });
  const rootId = params.nodeId ?? null;
  // Reactive: the zoom root's scaffold key (null unless it maps to a scaffold
  // node). The strip only shows for a DAY -- week/month/year/container pages and
  // non-daily pages get nothing ("which day is selected?" has no answer there).
  // A date route (a day with no note yet, issue #608) is its own day.
  const scaffoldKey = useScaffoldKey(rootId ?? "");
  const routeDay = isDayRoute(rootId)
    ? rootId
    : scaffoldKey && scaffoldKeyKind(scaffoldKey) === "day"
      ? scaffoldKey
      : null;
  // In the Day stream the selected day follows the scroll: the day
  // in view, not the route's anchor day.
  const streamView = useStreamView();
  const inStream = routeDay !== null && streamView?.anchor === routeDay;
  return { dayKey: inStream ? streamView.inView : routeDay, inStream };
}

export function WeekCalendar({ getCtx }: { getCtx: () => PluginContext }) {
  const { dayStream, weekStart, weekStrip } = useEditorFeatures();
  useDateRouteAlias();
  const { dayKey, inStream } = useVisibleDay();

  const reduceMotion = useReducedMotion();
  // Ephemeral paging offset from the zoomed day's week:
  // reset whenever the zoomed day changes so the strip re-centers on route change.
  // Layout effect: the strip stays mounted across day switches, so the reset must
  // land before paint or a paged offset flashes the wrong week on day switch.
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    setOffset(0);
  }, [dayKey]);

  const baseWeek = dayKey ? dayKeyToWeekKey(dayKey, weekStart) : null;
  const visibleWeek = useMemo(() => {
    if (!baseWeek) return null;
    if (offset === 0) return baseWeek;
    return shiftWeekKey(baseWeek, offset) ?? baseWeek;
  }, [baseWeek, offset]);

  const days = useMemo(
    () => (visibleWeek ? (weekKeyToDays(visibleWeek) ?? []) : []),
    [visibleWeek],
  );
  const withContent = useDaysWithContent(days);
  const [selectionHandoff, setSelectionHandoff] =
    useState<SelectionHandoff | null>(null);
  useLayoutEffect(() => {
    const pending = pendingSelectionHandoff;
    if (reduceMotion) {
      if (pending?.dayKey === dayKey && pendingSelectionHandoff === pending)
        pendingSelectionHandoff = null;
      setSelectionHandoff(null);
      return;
    }
    if (dayKey === null || pending?.dayKey !== dayKey) return;
    if (pendingSelectionHandoff === pending) pendingSelectionHandoff = null;
    setSelectionHandoff(pending);
  }, [dayKey, reduceMotion]);
  const selectionInitialX = selectionHandoff?.x ?? 0;
  const selectionRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const selection = selectionRef.current;
    if (!selection || selectionInitialX === 0) return;
    const clearCancelledHandoff = () => setSelectionHandoff(null);
    selection.addEventListener("animationcancel", clearCancelledHandoff);
    return () =>
      selection.removeEventListener("animationcancel", clearCancelledHandoff);
  }, [selectionInitialX]);
  const selectionStyle:
    | (CSSProperties & { "--week-calendar-selection-x": string })
    | undefined =
    selectionInitialX === 0
      ? undefined
      : { "--week-calendar-selection-x": `${selectionInitialX}px` };

  // iOS opens the month calendar as a native sheet; browsers keep the popover
  // inside the web strip below.
  const [openMonth, setOpenMonth] = useState(false);

  // Guard AFTER every hook (rules of hooks): render nothing on a non-day page,
  // or with the Week strip option off, so the subheader band
  // collapses.
  if (!weekStrip || !dayKey || !visibleWeek || days.length !== 7) return null;

  const today = localDateKey();
  const paged = offset !== 0;
  // A week can straddle months. Open the picker on the date we're showing.
  const followDay = dayStream && inStream && !paged;
  const monthKey = followDay
    ? dayKey.slice(0, 7)
    : weekKeyToMonthKey(visibleWeek);
  const label = followDay
    ? formatDateFull(dayKey)
    : monthKey
      ? `${monthLabel(monthKey)} ${monthKeyToYearKey(monthKey)}`
      : "";
  const weekRange = weekLabel(visibleWeek);

  if (hasNativeHost())
    return (
      <>
        <NativeView
          name="weekCalendar"
          model={{
            days,
            dayKey,
            today,
            weekStart,
            withContent,
            paged,
            monthKey,
            label,
            previousWeek: () => setOffset((o) => o - 1),
            nextWeek: () => setOffset((o) => o + 1),
            currentWeek: () => setOffset(0),
            openMonth: () => setOpenMonth(true),
            pickDay: (key) => {
              if (key === dayKey) return;
              if (key < today && withContent.has(key)) learn("return");
              if (inStream && scrollStreamTo(key)) setOffset(0);
              else getCtx().nav.open(dateTarget(key));
            },
          }}
        />
        {openMonth && monthKey && dayKey ? (
          <NativeMonthPicker
            monthKey={monthKey}
            selectedDayKey={dayKey}
            weekStart={weekStart}
            getCtx={getCtx}
            onPicked={() => setOffset(0)}
            close={() => setOpenMonth(false)}
          />
        ) : null}
      </>
    );

  const iconBtn =
    "flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:size-11";

  return (
    <nav
      aria-label="Week calendar"
      data-subheader-snap-open=""
      data-week-calendar=""
      data-week-key={visibleWeek}
      className="flex w-full flex-col gap-1"
    >
      {/* Orientation row: paging chevrons flank a quiet month+year label and the
          week range; a snap-back affordance appears while paged. */}
      <div className="flex items-center gap-1">
        <ActionButton
          aria-label="Previous week"
          className={iconBtn}
          onClick={() => {
            setSelectionHandoff(null);
            setOffset((o) => o - 1);
          }}
        >
          <ChevronLeftIcon className="size-4" />
        </ActionButton>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
          {monthKey ? (
            <MonthPickerButton
              monthKey={monthKey}
              label={label}
              selectedDayKey={dayKey}
              weekStart={weekStart}
              getCtx={getCtx}
              onPicked={() => setOffset(0)}
            />
          ) : (
            <span
              data-testid="week-calendar-month"
              className="truncate text-xs font-medium text-foreground"
            >
              {label}
            </span>
          )}
          <span
            data-testid="week-calendar-week-range"
            className={cn(
              "shrink-0 text-xs text-muted-foreground max-[420px]:hidden",
              !paged && "max-md:hidden",
            )}
          >
            {weekRange}
          </span>
          {paged ? (
            <ActionButton
              aria-label="Back to the current week"
              data-testid="week-calendar-snapback"
              className="flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:min-h-11"
              onClick={() => {
                setSelectionHandoff(null);
                setOffset(0);
              }}
            >
              <RefreshIcon className="size-3" />
              This week
            </ActionButton>
          ) : null}
        </div>
        <ActionButton
          aria-label="Next week"
          className={iconBtn}
          onClick={() => {
            setSelectionHandoff(null);
            setOffset((o) => o + 1);
          }}
        >
          <ChevronRightIcon className="size-4" />
        </ActionButton>
      </div>

      {/* The seven day pills. No entrance animation:
          paging swaps the row instantly -- the month label and week range
          carry the week change -- and a same-week day switch is silent chrome.
          The ONLY thing that moves is the selection pill, which tweens
          from the old day to the new one. */}
      <ul className="grid grid-cols-7 gap-1">
        {days.map((key, i) => {
          const selected = key === dayKey;
          const isToday = key === today;
          const hasContent = withContent.has(key);
          const dayOfMonth = Number(key.slice(8, 10));
          return (
            <li key={key}>
              <ActionButton
                aria-label={formatDateFull(key)}
                aria-pressed={selected}
                data-day-key={key}
                data-selected={selected ? "" : undefined}
                data-today={isToday ? "" : undefined}
                onClick={(event) => {
                  // Clicking the already-selected day is a no-op.
                  if (key === dayKey) return;
                  if (key < today && hasContent) learn("return");
                  // In the Day stream a pill scrolls to its day; nothing is
                  // created until you write there.
                  if (inStream && scrollStreamTo(key)) {
                    setOffset(0);
                    return;
                  }
                  // Write-free (issue #608): the day's note, or its date
                  // while it has none. A PLAIN navigation, not a zoom morph --
                  // the selection pill IS the transition.
                  const calendar = event.currentTarget.closest("nav");
                  const paintedSelection = calendar?.querySelector<HTMLElement>(
                    "[data-week-calendar-selection]",
                  );
                  pendingSelectionHandoff =
                    !reduceMotion && paintedSelection
                      ? {
                          dayKey: key,
                          x:
                            paintedSelection.getBoundingClientRect().left -
                            event.currentTarget.getBoundingClientRect().left,
                        }
                      : null;
                  getCtx().nav.open(dateTarget(key));
                }}
                className={cn(
                  "group relative flex min-h-11 w-full scale-100 flex-col items-center gap-0.5 rounded-2xl border-2 border-transparent px-1 py-1.5 text-xs transition-[color,background-color,border-color,scale] after:pointer-events-none after:absolute after:-inset-1 after:rounded-2xl after:border-3 after:border-transparent after:content-[''] data-[external-drop-active]:scale-[1.03] data-[external-drop-active]:border-primary data-[external-drop-active]:bg-muted data-[external-drop-active]:text-foreground data-[external-drop-active]:after:border-primary/20",
                  selected
                    ? "text-primary-foreground"
                    : isToday
                      ? "font-medium text-foreground hover:bg-muted"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {/* The selection highlight: it slides by the captured x delta
                    from the old day to the new one, and snaps under
                    reduced motion. A tween on the house curve (the same
                    cubic-bezier the zoom morph uses in styles.css), not a spring
                    -- dotflowy doesn't use springs, and the underdamped spring
                    overshot. This pill is the sole moving element in the strip. */}
                {selected ? (
                  <span
                    ref={selectionRef}
                    aria-hidden="true"
                    data-week-calendar-selection=""
                    style={selectionStyle}
                    className={cn(
                      "absolute inset-0 rounded-2xl bg-primary group-data-[external-drop-active]:hidden",
                      !reduceMotion &&
                        selectionInitialX !== 0 &&
                        "week-calendar-selection-slide",
                    )}
                    onAnimationEnd={() => setSelectionHandoff(null)}
                  />
                ) : null}
                <span className="relative text-(length:--text-calendar) leading-none opacity-70 group-data-[external-drop-active]:text-foreground">
                  {WEEKDAY_INITIALS[weekStart][i]}
                </span>
                <span className="relative leading-none tabular-nums group-data-[external-drop-active]:text-foreground">
                  {dayOfMonth}
                </span>
                {/* Content dot: this day has a mapped node with children. Sits
                    below the number; `bg-current` so it reads on any pill state. */}
                <span
                  aria-hidden="true"
                  data-has-content={hasContent ? "" : undefined}
                  className={cn(
                    "relative size-1 rounded-full bg-current transition-opacity",
                    hasContent ? "opacity-70" : "opacity-0",
                  )}
                />
              </ActionButton>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
