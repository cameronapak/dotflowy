// The contract between the iOS shell (index.tsx) and the web editor
// (EditorDOM.tsx, panels.ts). Both sides import it, so a change that one side
// does not follow fails the type check instead of failing on a phone.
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

/** iOS to editor: a tap or edit in native UI. */
export type HostEvent =
  // A toolbar, header, band or week control. `row` and `selection` are what
  // iOS believed was being edited or selected when the finger came down.
  | {
      kind: "press";
      session: string;
      id: string;
      row: string | null;
      selection: string | null;
    }
  | { kind: "open"; session: string; target: "settings" | "quickAdd" }
  | { kind: "open"; session: string; target: "node"; url: string }
  | { kind: "sheet"; token: string; act: "close" | "focus" }
  // Arrives once UIKit has finished removing the last sheet. `keyboard` says
  // whether the keyboard was up when the first one opened; the page cannot
  // tell, because a bullet keeps DOM focus after iOS hides the keyboard.
  | { kind: "sheet"; token: string; act: "dismissed"; keyboard: boolean }
  | {
      kind: "sheet";
      token: string;
      act: "edit";
      index: number;
      text: string;
    }
  | { kind: "sheet"; token: string; act: "row" | "tool"; index: number };
export type SheetEvent = Extract<HostEvent, { kind: "sheet" }>;

/** A host event with its position in the native dispatch order. */
export type Numbered = { seq: number; event: HostEvent };
