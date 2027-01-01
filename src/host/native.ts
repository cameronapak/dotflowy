// The browser has no native host. The iOS lab installs one before the editor
// mounts, then web components publish chrome and surfaces through these hooks.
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

export type NativeHost = {
  useChrome: (value: NativeChrome | null) => void;
  useSurface: (surface: Surface | null, priority: number) => void;
};

let host: NativeHost | null = null;

export function installNativeHost(next: NativeHost) {
  host = next;
}

export function hasNativeHost() {
  return host !== null;
}

export function useNativeChrome(value: NativeChrome | null) {
  if (host) host.useChrome(value);
}

export function useNativeSurface(surface: Surface | null, priority: number) {
  if (host) host.useSurface(surface, priority);
}
