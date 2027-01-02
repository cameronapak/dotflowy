import { afterAll, expect, mock, test } from "bun:test";

import type { TreeIndex } from "../../data/tree";
import type { PluginContext } from "../types";

const actualSonner = await import("sonner");
const actualHistory = await import("../../data/history");
const actualMutations = await import("../../data/mutations");
const actualStructural = await import("../../data/structural");
const actualGetOrCreate = await import("./get-or-create");

const errors: string[] = [];
const successes: string[] = [];
const mirrorCalls: Array<[string, string | null]> = [];
const mirrorManyCalls: Array<[string | null, string[]]> = [];

const toast = Object.assign(
  (message: string) => {
    successes.push(message);
  },
  {
    success: (message: string) => {
      successes.push(message);
    },
    error: (message: string) => {
      errors.push(message);
    },
  },
);

mock.module("sonner", () => ({ ...actualSonner, toast }));
mock.module("../../data/history", () => ({
  ...actualHistory,
  capture: () => () => {},
}));
mock.module("./get-or-create", () => ({
  ...actualGetOrCreate,
  getOrCreateDay: async () => "today",
}));
mock.module("../../data/mutations", () => ({
  ...actualMutations,
  mirrorNode: (
    _index: TreeIndex,
    sourceId: string,
    targetId: string | null,
  ) => {
    mirrorCalls.push([sourceId, targetId]);
    return targetId === sourceId ? null : "mirror-id";
  },
  mirrorManyNodes: (targetId: string | null, ids: string[]) => {
    mirrorManyCalls.push([targetId, [...ids]]);
    return ids.filter((id) => id !== targetId).length;
  },
}));
const NullComponent = () => null;
const NullIcon = () => null;
const actionsStub = () => [];

mock.module("@/lib/icons", () => ({
  CalendarAddIcon: NullIcon,
  CalendarArrowDownIcon: NullIcon,
  CalendarIcon: NullIcon,
  LoaderIcon: NullIcon,
  SunIcon: NullIcon,
}));
mock.module("@/lib/utils", () => ({
  cn: (...values: Array<string | false | null | undefined>) =>
    values.filter(Boolean).join(" "),
}));
mock.module("@/plugins/kit", () => ({
  ActionButton: NullComponent,
  Badge: NullComponent,
  Button: NullComponent,
}));
mock.module("./actions", () => ({ dailyGlobalActions: actionsStub }));
mock.module("./date-chip", () => ({ DateLinkChip: NullComponent }));
mock.module("./day-stream", () => ({
  dayStreamFor: () => null,
  isDayRoute: () => false,
}));
mock.module("./pending", () => ({
  useDailyNavigationPending: () => false,
}));
mock.module("./scaffold", () => ({
  formatWeekRange: (weekKey: string) => weekKey,
  formatWeekRelative: (weekKey: string) => weekKey,
}));
mock.module("./week-calendar", () => ({
  useVisibleDay: () => ({ dayKey: null }),
  WeekCalendar: NullComponent,
}));

mock.module("../../data/structural", () => ({
  ...actualStructural,
  runStructural: <T>(body: () => T): T => body(),
}));

const plugin = (await import("./index")).default;
const mirrorToToday = plugin.commands?.find(
  (command) => command.id === "mirror-to-today",
);

afterAll(() => {
  mock.module("sonner", () => actualSonner);
  mock.module("../../data/history", () => actualHistory);
  mock.module("./get-or-create", () => actualGetOrCreate);
  mock.module("../../data/mutations", () => actualMutations);
  mock.module("../../data/structural", () => actualStructural);
});

// SAFETY: the guard paths under test return before reading any context member.
const ctx = {} as PluginContext;

test("Mirror to Today ignores today's own note in single and multi selections", async () => {
  expect(mirrorToToday).toBeDefined();

  await mirrorToToday!.run("today", ctx);
  await mirrorToToday!.runMany!(["today"], ctx);

  expect(mirrorCalls).toEqual([]);
  expect(mirrorManyCalls).toEqual([]);
  expect(errors).toEqual([]);
  expect(successes).toEqual([]);
});

test("Mirror to Today drops today from a mixed selection before mirroring", async () => {
  await mirrorToToday!.runMany!(["today", "other"], ctx);

  expect(mirrorManyCalls).toEqual([["today", ["other"]]]);
  expect(successes).toEqual(["Mirrored 1 to Today"]);
  expect(errors).toEqual([]);
});
