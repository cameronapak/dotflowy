// The contract between the iOS shell (index.tsx) and the web editor
// (EditorDOM.tsx, panels.ts). Both sides import it, so a change that one side
// does not follow fails the type check instead of failing on a phone.
import * as z from "zod/mini";

import type { Item } from "./surface";

type Button = {
  id: string;
  label: string;
  symbol?: string;
  disabled: boolean;
  pressed: boolean;
  /** Resolved palette color for the icon. */
  tint?: string;
  /** Long-press choices. */
  menu?: { id: string; label: string; disabled?: boolean; checked?: boolean }[];
};
/** Editor to iOS: everything the native toolbar, header and bands draw. */
export type Chrome = {
  bands: {
    kind: "focus" | "filter";
    title: string;
    actions: Button[];
  }[];
  notice: {
    id: string;
    title: string;
    symbol: string;
    action?: string;
  } | null;
  selection: string | null;
  count: string;
  /** Actions, then the days of the week before, this week and the week after. */
  week: {
    id: string;
    label: string;
    text: string;
    today?: boolean;
    selected: boolean;
    marked: boolean;
    disabled: boolean;
  }[];
  spotlight: boolean;
  scribble: boolean;
  today: boolean;
  settings: boolean;
  back: string | null;
  /** This page was opened from a Find result that can be reopened. */
  results: boolean;
  trail: string | null;
  path: Button[];
  bullet: Button[];
  onToday: boolean;
  /** The page's name, once its heading has scrolled out of view. */
  page: string | null;
  blocked: boolean;
  row: string | null;
  completed: boolean;
  buttons: Button[];
};

export type Row = Omit<Item, "run" | "input" | "choices"> & {
  value?: string;
  placeholder?: string;
  autofocus?: boolean;
  revision?: number;
  choices?: string[];
  offset?: number;
};
/** Editor to iOS: one sheet as rows. An empty title closes the open sheet. */
export type Sheet = {
  title: string;
  rows: Row[];
  tools: Row[];
  /** Names this drawing of the sheet. iOS returns it with every sheet event. */
  token: string;
  canClose: boolean;
  back: boolean;
  waitingForEditor: boolean;
};
export type Present = (sheet: Sheet) => Promise<boolean>;
/** Editor to iOS: a menu at a rectangle, as fractions of the web view's size. */
export type MenuSpec = {
  token: string;
  rect: { x: number; y: number; width: number; height: number };
  title?: string;
  palette?: boolean;
  items: {
    label: string;
    symbol?: string;
    swatch?: string;
    checked?: boolean;
    destructive?: boolean;
    disabled?: boolean;
    section?: boolean;
  }[];
};
export type PresentMenu = (menu: MenuSpec | null) => Promise<boolean>;

const onPage = { session: z.string() };
const onSheet = { kind: z.literal("sheet"), token: z.string() };
/** iOS to editor: a tap or edit in native UI. */
export const hostEvent = z.union([
  // A toolbar, header, band or week control. `row` and `selection` are what
  // iOS believed was being edited or selected when the finger came down.
  z.object({
    kind: z.literal("press"),
    ...onPage,
    id: z.string(),
    row: z.nullable(z.string()),
    selection: z.nullable(z.string()),
  }),
  z.object({
    kind: z.literal("open"),
    ...onPage,
    target: z.literal("settings"),
  }),
  z.object({
    kind: z.literal("open"),
    ...onPage,
    target: z.literal("quickAdd"),
    // Raw fields from the share sheet; the web editor turns them into the
    // draft with the same rule as the PWA share target.
    share: z.optional(
      z.object({
        id: z.string(),
        text: z.optional(z.string()),
        url: z.optional(z.string()),
      }),
    ),
  }),
  z.object({
    kind: z.literal("open"),
    ...onPage,
    target: z.literal("node"),
    url: z.string(),
  }),
  z.object({ ...onSheet, act: z.enum(["close", "focus"]) }),
  // Arrives once UIKit has finished removing the last sheet. `keyboard` says
  // whether the keyboard was up when the first one opened; the page cannot
  // tell, because a bullet keeps DOM focus after iOS hides the keyboard.
  z.object({
    ...onSheet,
    act: z.literal("dismissed"),
    keyboard: z.boolean(),
  }),
  z.object({
    ...onSheet,
    act: z.literal("edit"),
    index: z.number(),
    text: z.string(),
  }),
  z.object({ ...onSheet, act: z.enum(["row", "tool"]), index: z.number() }),
  /** A menu choice, or null when the person dismissed it. */
  z.object({
    kind: z.literal("menu"),
    token: z.string(),
    choice: z.nullable(z.number()),
  }),
]);
export type HostEvent = z.infer<typeof hostEvent>;
export type SheetEvent = Extract<HostEvent, { kind: "sheet" }>;

/** Host events with their position in the native dispatch order. */
export const numbered = z.array(
  z.object({ seq: z.number(), event: hostEvent }),
);
export type Numbered = z.infer<typeof numbered>[number];
