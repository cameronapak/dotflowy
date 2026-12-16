// One month of days with previous/next month buttons. Shared by the week
// strip's month picker (ADR 0055) and the link picker's "Pick a date…" popover
// (ADR 0038). Purpose-built -- no react-day-picker.

import { ActionButton } from "@/components/ui/action-button";
import { ChevronLeftIcon, ChevronRightIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

import {
  addDays,
  formatDateFull,
  localDateKey,
  monthKeyToCalendarGrid,
  monthKeyToYearKey,
  monthLabel,
  shiftMonthKey,
  type MonthGridCell,
  type WeekStart,
} from "../data/date-links";

const WEEKDAY_INITIALS = {
  monday: ["M", "T", "W", "T", "F", "S", "S"],
  sunday: ["S", "M", "T", "W", "T", "F", "S"],
} as const;

/** The month key (`YYYY-MM`) a day key belongs to. */
export function monthKeyOf(dayKey: string): string {
  return dayKey.slice(0, 7);
}

/** Pad to six weeks so every month is the same height: paging months never
 *  resizes the calendar, and callers can place it without measuring. */
function sixWeeks(cells: MonthGridCell[]): MonthGridCell[] {
  const out = [...cells];
  while (out.length > 0 && out.length < 42) {
    out.push({ key: addDays(out[out.length - 1]!.key, 1), inMonth: false });
  }
  return out;
}

/** The day keys `MonthGrid` shows for `viewMonth`, for callers that mark days. */
export function monthGridKeys(viewMonth: string, weekStart: WeekStart) {
  return sixWeeks(monthKeyToCalendarGrid(viewMonth, weekStart) ?? []).map(
    (c) => c.key,
  );
}

export function MonthGrid({
  viewMonth,
  onViewMonthChange,
  selectedDayKey,
  weekStart,
  withContent,
  onPick,
}: {
  viewMonth: string;
  onViewMonthChange: (monthKey: string) => void;
  selectedDayKey: string;
  weekStart: WeekStart;
  /** Days that get a dot, such as days with a daily note. */
  withContent?: ReadonlySet<string>;
  onPick: (dayKey: string) => void;
}) {
  const cells = sixWeeks(monthKeyToCalendarGrid(viewMonth, weekStart) ?? []);
  const today = localDateKey();
  const viewLabel = `${monthLabel(viewMonth)} ${monthKeyToYearKey(viewMonth) ?? ""}`;
  const shift = (delta: number) => {
    const next = shiftMonthKey(viewMonth, delta);
    if (next) onViewMonthChange(next);
  };

  return (
    <>
      <div className="mb-2 flex items-center gap-1">
        <ActionButton
          aria-label="Previous month"
          className="flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,scale] duration-100 ease-out select-none [-webkit-tap-highlight-color:transparent] hover:bg-muted hover:text-foreground active:scale-[0.97] active:bg-muted max-md:size-11"
          onClick={() => shift(-1)}
        >
          <ChevronLeftIcon className="size-4" />
        </ActionButton>
        <div className="min-w-0 flex-1 truncate text-center text-xs font-medium">
          {viewLabel}
        </div>
        <ActionButton
          aria-label="Next month"
          data-testid="month-picker-next"
          className="flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,scale] duration-100 ease-out select-none [-webkit-tap-highlight-color:transparent] hover:bg-muted hover:text-foreground active:scale-[0.97] active:bg-muted max-md:size-11"
          onClick={() => shift(1)}
        >
          <ChevronRightIcon className="size-4" />
        </ActionButton>
      </div>
      <div className="mb-1 grid grid-cols-7 gap-0.5">
        {WEEKDAY_INITIALS[weekStart].map((w, i) => (
          <div
            key={`${w}-${i}`}
            className="text-center text-(length:--text-calendar) text-muted-foreground"
          >
            {w}
          </div>
        ))}
      </div>
      <ul className="grid grid-cols-7 gap-0.5">
        {cells.map(({ key, inMonth }, index) => {
          const selected = key === selectedDayKey;
          const isToday = key === today;
          const hasContent = withContent?.has(key) ?? false;
          const dayOfMonth = Number(key.slice(8, 10));
          return (
            <li key={index}>
              <ActionButton
                aria-label={formatDateFull(key)}
                aria-pressed={selected}
                data-day-key={key}
                data-in-month={inMonth ? "" : undefined}
                data-selected={selected ? "" : undefined}
                data-today={isToday ? "" : undefined}
                disabled={!inMonth}
                onClick={() => {
                  if (inMonth) onPick(key);
                }}
                className={cn(
                  "relative flex h-7 w-full touch-manipulation items-center justify-center rounded-md px-0.5 text-xs transition-[color,background-color,scale] duration-100 ease-out select-none [-webkit-tap-highlight-color:transparent] not-disabled:active:scale-[0.97] max-md:h-auto max-md:min-h-11 max-md:text-sm",
                  !inMonth && "invisible",
                  selected
                    ? "bg-primary text-primary-foreground"
                    : isToday
                      ? "font-medium text-foreground hover:bg-muted active:bg-muted"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground active:bg-muted active:text-foreground",
                )}
              >
                <span className="leading-none tabular-nums">{dayOfMonth}</span>
                <span
                  aria-hidden="true"
                  data-has-content={hasContent ? "" : undefined}
                  className={cn(
                    "absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-current transition-opacity max-md:bottom-1.5",
                    hasContent ? "opacity-70" : "opacity-0",
                  )}
                />
              </ActionButton>
            </li>
          );
        })}
      </ul>
    </>
  );
}
