import { useMemo, useState } from "react";

import type { WeekStart } from "@/data/date-links";
import type { NativeViewComponents, NativeViews } from "@/host/native";

import { monthGridKeys, monthKeyOf } from "@/components/month-grid";
import {
  addDays,
  formatDateFull,
  monthKeyToYearKey,
  monthLabel,
  shiftMonthKey,
} from "@/data/date-links";
import { useDaysWithContent } from "@/plugins/daily/days-with-content";

import { useChrome, useSurface } from "../panels";

const WEEKDAY_INITIALS = {
  monday: ["M", "T", "W", "T", "F", "S", "S"],
  sunday: ["S", "M", "T", "W", "T", "F", "S"],
} as const;

function DailyToday({ pending, open }: NativeViews["dailyToday"]) {
  useChrome(
    pending
      ? {}
      : {
          header: {
            today: {
              label: "Go to Today",
              run: (row) => open(!!row),
            },
          },
        },
  );
  return null;
}

function WeekCalendar({
  days,
  dayKey,
  today,
  weekStart,
  paged,
  monthKey,
  label,
  previousWeek,
  nextWeek,
  currentWeek,
  pickDay,
  pickMonthDay,
}: NativeViews["weekCalendar"]) {
  const initials = WEEKDAY_INITIALS[weekStart];
  const [open, setOpen] = useState(false);
  // The weeks on either side are drawn before a swipe brings them in.
  const beside = useMemo(
    () => [-7, 0, 7].flatMap((shift) => days.map((key) => addDays(key, shift))),
    [days],
  );
  const withContent = useDaysWithContent(beside);
  useChrome({
    onToday: dayKey === today,
    week: [
      {
        id: "previous",
        label: "Previous week",
        text: "",
        selected: false,
        marked: false,
        disabled: false,
        run: previousWeek,
      },
      ...(monthKey
        ? [
            {
              id: "month",
              label: `Open calendar for ${label}`,
              text: label,
              selected: false,
              marked: false,
              disabled: false,
              run: () => setOpen(true),
            },
          ]
        : []),
      ...(paged
        ? [
            {
              id: "snapback",
              label: "Back to the current week",
              text: "This week",
              selected: false,
              marked: false,
              disabled: false,
              run: currentWeek,
            },
          ]
        : []),
      {
        id: "next",
        label: "Next week",
        text: "",
        selected: false,
        marked: false,
        disabled: false,
        run: nextWeek,
      },
      ...beside.map((key, i) => ({
        id: key,
        label: formatDateFull(key),
        text: `${initials[i % 7] ?? ""}${Number(key.slice(8, 10))}`,
        selected: key === dayKey,
        today: key === today,
        marked: withContent.has(key),
        disabled: false,
        run: () => pickDay(key),
      })),
    ],
  });
  // Mounted only while open, so each opening starts on the displayed month.
  return open && monthKey ? (
    <MonthCalendar
      monthKey={monthKey}
      selectedDayKey={dayKey}
      weekStart={weekStart}
      pick={(key) => {
        pickMonthDay(key);
        setOpen(false);
      }}
      close={() => setOpen(false)}
    />
  ) : null;
}

export function MonthCalendar({
  monthKey,
  selectedDayKey,
  weekStart,
  pick,
  close,
}: {
  monthKey: string;
  selectedDayKey: string;
  weekStart: WeekStart;
  pick: (dayKey: string) => void;
  close: () => void;
}) {
  const [viewMonth, setViewMonth] = useState(monthKey);
  const cells = useMemo(
    () => monthGridKeys(viewMonth, weekStart),
    [viewMonth, weekStart],
  );
  const withContent = useDaysWithContent(cells);
  const shift = (delta: number) => {
    const next = shiftMonthKey(viewMonth, delta);
    if (next) setViewMonth(next);
  };
  useSurface(
    {
      title: `${monthLabel(viewMonth)} ${monthKeyToYearKey(viewMonth) ?? ""}`,
      close,
      tools: [
        { label: "Previous month", run: () => shift(-1) },
        { label: "Next month", run: () => shift(1) },
      ],
      rows: cells.map((key) => ({
        day: key,
        label: formatDateFull(key),
        checked: key === selectedDayKey,
        marked: withContent.has(key),
        disabled: monthKeyOf(key) !== viewMonth,
        run: () => {
          if (monthKeyOf(key) === viewMonth) pick(key);
        },
      })),
    },
    40,
  );
  return null;
}

export const dailyViews = {
  dailyToday: DailyToday,
  weekCalendar: WeekCalendar,
} satisfies Partial<NativeViewComponents>;
