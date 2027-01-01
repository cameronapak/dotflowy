// What iOS draws. Web source never imports these: it publishes models through
// `src/host/native.ts`, and the views in `./views` turn a model into rows.
import type { NativeRect } from "@/host/native";

export type NativeButtonMenuItem = {
  id: string;
  label: string;
  disabled?: boolean;
  checked?: boolean;
  run: () => void;
};

export type NativeButton = {
  id: string;
  label: string;
  /** An SF Symbol name. See `symbols.ts`. */
  symbol?: string;
  disabled?: boolean;
  pressed?: boolean;
  /** Resolved palette color for the icon, e.g. `#f9dcc9`. */
  tint?: string;
  /** Long-press choices; each choice's id is pressed back as an action. */
  menu?: NativeButtonMenuItem[];
  run: () => void;
};

/** A passing message that floats over the page or the open sheet. */
export type NativeNotice = {
  id: string;
  title: string;
  symbol: string;
  action?: string;
  run?: () => void;
  dismiss: () => void;
};

export type NativeChrome = {
  selection?: string;
  count?: string;
  buttons?: NativeButton[];
};

export type Item = {
  header?: string;
  footer?: string;
  note?: boolean;
  radio?: boolean;
  primary?: boolean;
  accessory?: boolean;
  group?: string;
  compact?: boolean;
  prose?: boolean;
  day?: string;
  marked?: boolean;
  choices?: { label: string; run: () => void }[];
  selected?: number;
  thumbnail?: string;
  scope?: boolean;
  copyable?: boolean;
  slider?: boolean;
  stepperMax?: number;
  label: string;
  symbol?: string;
  detail?: string;
  disabled?: boolean;
  checked?: boolean;
  destructive?: boolean;
  disclosure?: boolean;
  run?: () => void;
  input?: {
    value: string;
    placeholder: string;
    change: (text: string) => void;
    submit?: () => void;
    autofocus?: boolean;
    /** Changes when an action other than typing replaces the value. */
    revision?: number;
  };
};

export type Surface = {
  menuId?: string;
  back?: boolean;
  canClose?: boolean;
  attached?: () => void;
  focus?: () => void;
  title: string;
  rows?: Item[];
  tools?: Item[];
  close?: () => void;
};

/** One row of a menu iOS draws at a rectangle over the web view. */
export type NativeMenuItem = {
  label: string;
  /** SF Symbol name. */
  symbol?: string;
  /** A system color name drawn as a round swatch (red, blue, …). */
  swatch?: string;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  /** Starts a new section before this item. */
  section?: boolean;
  run?: () => void;
};

export type NativeMenu = {
  rect: NativeRect;
  title?: string;
  items: NativeMenuItem[];
  /** Lay the items out as a horizontal palette of color swatches. */
  palette?: boolean;
  close?: () => void;
};
