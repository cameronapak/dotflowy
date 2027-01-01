import type { NativeViewComponents, NativeViews } from "@/host/native";

import { monthKeyOf } from "@/components/month-grid";

import { returnToEditing } from "../panels";
import { MonthCalendar } from "./daily";

function DatePick({
  initialKey,
  weekStart,
  pick,
  close,
}: NativeViews["datePick"]) {
  return (
    <MonthCalendar
      monthKey={monthKeyOf(initialKey)}
      selectedDayKey={initialKey}
      weekStart={weekStart}
      pick={(key) => returnToEditing(pick(key))}
      close={close}
    />
  );
}

export const datePickViews = {
  datePick: DatePick,
} satisfies Partial<NativeViewComponents>;
