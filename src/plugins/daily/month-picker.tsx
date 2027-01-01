// Compact account-week month calendar popover for the week strip.
// Purpose-built — no react-day-picker. Day pick → write-free goToDate.

import { useMemo, useState } from "react";

import {
  ResponsivePopover as Popover,
  ResponsivePopoverContent as PopoverContent,
  ResponsivePopoverTrigger as PopoverTrigger,
} from "@/plugins/kit";

import type { WeekStart } from "../../data/date-links";
import type { PluginContext } from "../types";

import { MonthGrid, monthGridKeys } from "../../components/month-grid";
import { scrollStreamTo } from "../../data/view-stream";
import { useDaysWithContent } from "./days-with-content";
import { goToDate } from "./get-or-create";

/** Goes to the day chosen in the month calendar. In the Day stream, scrolls
 *  to it instead. */
export function goToPickedDay(
  key: string,
  selectedDayKey: string,
  ctx: PluginContext,
) {
  if (key !== selectedDayKey && !scrollStreamTo(key))
    goToDate(key, ctx, { morph: false });
}

export function MonthPickerButton({
  monthKey,
  label,
  selectedDayKey,
  weekStart,
  getCtx,
  onPicked,
}: {
  monthKey: string;
  label: string;
  selectedDayKey: string;
  weekStart: WeekStart;
  getCtx: () => PluginContext;
  /** Called after a day is chosen (caller resets week-strip offset). */
  onPicked: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(monthKey);

  const cellKeys = useMemo(
    () => monthGridKeys(viewMonth, weekStart),
    [viewMonth, weekStart],
  );
  const withContent = useDaysWithContent(cellKeys);

  return (
    <Popover
      title="Calendar"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setViewMonth(monthKey);
      }}
    >
      <PopoverTrigger
        type="button"
        data-testid="week-calendar-month"
        aria-label={`Open calendar for ${label}`}
        className="truncate rounded-md px-1 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
      >
        {label}
      </PopoverTrigger>
      <PopoverContent
        align="center"
        side="bottom"
        sideOffset={6}
        className="w-[min(18rem,calc(100vw-2rem))] p-2"
        data-testid="week-calendar-month-picker"
      >
        <MonthGrid
          viewMonth={viewMonth}
          onViewMonthChange={setViewMonth}
          selectedDayKey={selectedDayKey}
          weekStart={weekStart}
          withContent={withContent}
          onPick={(key) => {
            goToPickedDay(key, selectedDayKey, getCtx());
            setOpen(false);
            onPicked();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
