// The contract between the iOS shell (index.tsx) and the web editor
// (EditorDOM.tsx, panels.ts). Both sides import it, so a change that one side
// does not follow fails the type check instead of failing on a phone.
import * as z from "zod/mini";

import type { Item } from "./surface";

type Button = {
  id: string;
  label: string;
  disabled: boolean;
  pressed: boolean;
};
/** Editor to iOS: everything the native toolbar, header and bands draw. */
export type Chrome = {
  bands: {
    kind: "focus" | "filter" | "notice" | "capture";
    title: string;
    actions: Button[];
  }[];
  selection: string | null;
  count: string;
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
  trail: string | null;
  blocked: boolean;
  row: string | null;
  completed: boolean;
  collapsed: boolean;
  buttons: Button[];
};

export type Row = Omit<Item, "run" | "input" | "choices"> & {
  value?: string;
  placeholder?: string;
  autofocus?: boolean;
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

const session = z.string();
const token = z.string();
const index = z.int();
/** iOS to editor: a tap or edit in native UI. */
export const HostEvent = z.union([
  // A toolbar, header, band or week control. `row` and `selection` are what
  // iOS believed was being edited or selected when the finger came down.
  z.object({
    kind: z.literal("press"),
    session,
    id: z.string(),
    row: z.nullable(z.string()),
    selection: z.nullable(z.string()),
  }),
  z.object({
    kind: z.literal("open"),
    session,
    target: z.enum(["settings", "quickAdd"]),
  }),
  z.object({
    kind: z.literal("open"),
    session,
    target: z.literal("node"),
    url: z.string(),
  }),
  // `dismissed` arrives once UIKit has finished removing the sheet.
  z.object({
    kind: z.literal("sheet"),
    token,
    act: z.enum(["close", "focus", "dismissed"]),
  }),
  z.object({
    kind: z.literal("sheet"),
    token,
    act: z.literal("edit"),
    index,
    text: z.string(),
  }),
  z.object({
    kind: z.literal("sheet"),
    token,
    act: z.enum(["row", "tool"]),
    index,
  }),
]);
export type HostEvent = z.infer<typeof HostEvent>;
export type SheetEvent = Extract<HostEvent, { kind: "sheet" }>;
