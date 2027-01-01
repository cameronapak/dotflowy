// What iOS draws. Web source never imports these: it publishes models through
// `src/host/native.ts`, and the views in `./views` turn a model into rows.
export type NativeButton = {
  id: string;
  label: string;
  disabled?: boolean;
  pressed?: boolean;
  run: () => void;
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
