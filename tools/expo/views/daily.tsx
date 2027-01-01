import type { NativeViewComponents, NativeViews } from "@/host/native";

import { monthGridKeys } from "@/components/month-grid";
import {
  formatDateFull,
  monthKeyToYearKey,
  monthLabel,
  shiftMonthKey,
} from "@/data/date-links";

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
  withContent,
  paged,
  monthKey,
  label,
  previousWeek,
  nextWeek,
  currentWeek,
  openMonth,
  pickDay,
}: NativeViews["weekCalendar"]) {
  const initials = WEEKDAY_INITIALS[weekStart];
  useChrome({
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
              run: openMonth,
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
      ...days.map((key, i) => ({
        id: key,
        label: formatDateFull(key),
        text: `${initials[i] ?? ""}${Number(key.slice(8, 10))}`,
        selected: key === dayKey,
        today: key === today,
        marked: withContent.has(key),
        disabled: false,
        run: () => pickDay(key),
      })),
    ],
  });
  return null;
}

function MonthCalendar({
  viewMonth,
  selectedDayKey,
  weekStart,
  withContent,
  onViewMonthChange,
  onPick,
  close,
}: NativeViews["monthCalendar"]) {
  const cells = monthGridKeys(viewMonth, weekStart);
  const shift = (delta: number) => {
    const next = shiftMonthKey(viewMonth, delta);
    if (next) onViewMonthChange(next);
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
        marked: withContent?.has(key) ?? false,
        disabled: key.slice(0, 7) !== viewMonth,
        run: () => {
          if (key.slice(0, 7) === viewMonth) onPick(key);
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
  monthCalendar: MonthCalendar,
} satisfies Partial<NativeViewComponents>;
