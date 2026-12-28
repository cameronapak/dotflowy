import {
  useLayoutEffect,
  useId,
  Children,
  isValidElement,
  type ReactNode,
} from "react";
import * as z from "zod/mini";

import { isMirrorsEnabled } from "@/data/flags";
import { getTreeIndex } from "@/data/tree-store";
import { instanceIdForKey } from "@/data/visible-order";

import type { Chrome } from "./EditorDOM";
import type { Item, Surface } from "./surface";

type Row = Omit<Item, "run" | "input" | "choices"> & {
  value?: string;
  placeholder?: string;
  autofocus?: boolean;
  choices?: string[];
  offset?: number;
};
export type Present = (
  title: string,
  rows: Row[],
  canClose: boolean,
  token: string,
  tools: Row[],
  back: boolean,
  waitingForEditor: boolean,
) => Promise<boolean>;
type Action = {
  id: string;
  label: string;
  disabled?: boolean;
  pressed?: boolean;
  run: () => void;
};
type Band = {
  kind: Chrome["bands"][number]["kind"];
  title: string;
  actions: Action[];
};
type Contribution = {
  resumeEditing?: () => void;
  header?: Partial<
    Record<
      | "back"
      | "browse"
      | "today"
      | "trail"
      | "search"
      | "more"
      | "spotlight"
      | "scribble",
      { label: string; run: (editingRow: string | null) => void }
    >
  >;
  settings?: boolean;
  collapsed?: boolean;
  blocked?: boolean;
  bands?: Band[];
  week?: (Chrome["week"][number] & { run: () => void })[];
  selection?: string;
  count?: string;
  buttons?: Action[];
  keyboard?: { current: () => string | null; dismiss: () => void };
  menu?: { id: string; item: Item };
  preview?: { url: string; failed: () => void };
};
// One registry per bundled document. Updates replace callbacks even when the
// visible values haven't changed. Only committed React renders can publish.
const chrome = new Map<string, Contribution>();
const sheets = new Map<string, { surface: Surface; priority: number }>();
let schedule = () => {};
export function notifyFocus() {
  schedule();
}
function useEntry<T>(entries: Map<string, T>, value: T | null) {
  const key = useId();
  useLayoutEffect(
    () => () => {
      entries.delete(key);
      schedule();
    },
    [entries, key],
  );
  useLayoutEffect(() => {
    if (value) entries.set(key, value);
    else entries.delete(key);
    schedule();
  });
}
export function useChrome(value: Contribution | null) {
  useEntry(chrome, value);
}
export function useSurface(surface: Surface | null, priority: number) {
  useEntry(sheets, surface ? { surface, priority } : null);
}
export function text(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? text(child.props.children)
        : (z.string().safeParse(child).data ?? ""),
    )
    .join("")
    .trim();
}
function button({ id, label, disabled = false, pressed = false }: Action) {
  return { id, label, disabled, pressed };
}
export function connect(
  present: Present,
  update: (state: Chrome) => Promise<void>,
  pdf: (token: string, url: string) => Promise<void>,
) {
  let pending = 0,
    last = "",
    key = "",
    token = "",
    signature = "",
    owner = "";
  const edits = new Set<string>();
  let activate: (index: number, value?: string) => void = () => {};
  let press: (
    id: string,
    row: string | null,
    target: string | null,
  ) => void = () => {};
  function flush() {
    pending = 0;
    const parts = [...chrome.values()];
    const header: NonNullable<Contribution["header"]> = {};
    for (const part of parts) Object.assign(header, part.header);
    const bands = parts.flatMap((p) => p.bands ?? []);
    const week = parts.flatMap((p) => p.week ?? []);
    const keyboard = parts.find((p) => p.keyboard)?.keyboard;
    const selection = parts.find((p) => p.selection)?.selection ?? null;
    const row = keyboard?.current() ?? null;
    const instance = row
      ? getTreeIndex().byId.get(instanceIdForKey(row))
      : null;
    const content =
      instance?.mirrorOf && isMirrorsEnabled()
        ? getTreeIndex().byId.get(instance.mirrorOf)
        : instance;
    const top = [...sheets]
      .sort((a, b) => a[1].priority - b[1].priority)
      .at(-1);
    const surface = top?.[1].surface;
    const blocked = !!surface || parts.some((p) => p.blocked);
    const buttons = parts.flatMap((p) => p.buttons ?? []);
    const state: Chrome = {
      settings: parts.some((p) => p.settings),
      selection,
      count: parts.find((p) => p.count)?.count ?? "",
      blocked,
      row,
      completed: !!content?.completed,
      collapsed: parts.some((p) => p.collapsed),
      buttons: buttons.map(button),
      back: header.back?.label ?? null,
      trail: header.trail?.label ?? null,
      today: !!header.today,
      spotlight: !!header.spotlight,
      scribble: !!header.scribble,
      bands: bands.map(({ kind, title, actions }) => ({
        kind,
        title,
        actions: actions.map(button),
      })),
      week: week.map(({ run: _run, ...day }) => day),
    };
    const next = JSON.stringify(state);
    if (next !== last) {
      last = next;
      void update(state);
    }
    press = (id, expected, target) => {
      if (surface) return;
      const entry = Object.entries(header).find(([key]) => key === id);
      if (entry) return entry[1]?.run(expected);
      const external = id.startsWith("band:")
        ? bands.flatMap((b) => b.actions)
        : id.startsWith("week:")
          ? week
          : null;
      if (external) {
        const item = external.find((a) => a.id === id.slice(5));
        if (item && !item.disabled) item.run();
        return;
      }
      if (
        selection !== target ||
        (!selection && (!expected || keyboard?.current() !== expected))
      )
        return;
      if (id === "dismiss") return keyboard?.dismiss();
      if (!blocked) buttons.find((b) => b.id === id && !b.disabled)?.run();
    };
    if (!surface && !owner) return;
    const entries = [...(surface?.rows ?? [])];
    // Today is registered only when Daily is available. Browsing a day should
    // not seed a new entry or open the keyboard.
    const today = header.today;
    if (surface?.title === "Browse" && today)
      entries.splice(1, 0, {
        label: "Today",
        run: () => {
          surface.close?.();
          today.run(null);
        },
      });
    const tools = [...(surface?.tools ?? [])];
    if (surface?.menuId)
      for (const part of parts)
        if (part.menu?.id === surface.menuId) entries.push(part.menu.item);
    if (entries.length && !entries[0]?.day)
      for (const notice of bands) {
        if (notice.kind !== "notice" || !notice.title) continue;
        entries.push({ label: notice.title, disabled: true });
        tools.push(...notice.actions);
      }
    const wire = ({ input, run: _run, choices, ...item }: Item): Row => {
      if (choices) {
        const offset = entries.length;
        entries.push(...choices);
        return { ...item, choices: choices.map((c) => c.label), offset };
      }
      return input
        ? {
            ...item,
            value: input.value,
            placeholder: input.placeholder,
            autofocus: input.autofocus,
          }
        : item;
    };
    const rows = entries.map(wire),
      toolbar = tools.map(wire);
    const title = surface?.title ?? "",
      back = surface?.back ?? false,
      canClose = !!surface?.close && surface.canClose !== false;
    const preview = parts.find((p) => p.preview)?.preview;
    activate = (index, value) => {
      if (index === -1) {
        if (canClose) surface?.close?.();
        return;
      }
      if (index === -1000) {
        surface?.focus?.();
        return;
      }
      const item = index < 0 ? tools[-2 - index] : entries[index];
      if (!item || item.disabled) return;
      if (value !== undefined) item.input?.change(value);
      else if (item.input) item.input.submit?.();
      else item.run?.();
    };
    const current = top?.[0] ?? "";
    const waitingForEditor = !!surface?.attached;
    const serialized = JSON.stringify([
      current,
      title,
      rows,
      toolbar,
      back,
      waitingForEditor,
      canClose,
      preview?.url,
    ]);
    if (key === serialized) return;
    key = serialized;
    owner = current;
    const fields = JSON.stringify([
      current,
      title,
      rows
        .map((r, i) =>
          r.value === undefined ? null : [i, r.slider ? "slider" : r.label],
        )
        .filter(Boolean),
    ]);
    if (signature !== fields) edits.clear();
    signature = fields;
    const sent = (token = crypto.randomUUID());
    // The composer borrows WebKit. Its keyboard-sized viewport must not
    // shrink the background outline's scroll range and clamp its position.
    if (waitingForEditor)
      document.documentElement.style.setProperty(
        "--lab-outline-height",
        `${window.innerHeight}px`,
      );
    if (rows.some((r) => r.value !== undefined)) {
      edits.add(sent);
      if (edits.size > 8) edits.delete(edits.values().next().value ?? "");
    }
    void present(
      title,
      rows,
      canClose,
      sent,
      toolbar,
      back,
      waitingForEditor,
    ).then((ok) => {
      if (token === sent && !ok)
        document.documentElement.style.removeProperty("--lab-outline-height");
      if (ok && token === sent) surface?.attached?.();
      if (ok && token === sent && preview)
        void pdf(sent, preview.url).catch(() => {
          if (token === sent) preview.failed();
        });
    });
  }
  schedule = () => {
    if (!pending) pending = requestAnimationFrame(flush);
  };
  schedule();
  return {
    press(id: string, row: string | null, target: string | null) {
      if (pending) {
        cancelAnimationFrame(pending);
        flush();
      }
      press(id, row, target);
    },
    action(id: string, index: number, value?: string) {
      if (pending) {
        cancelAnimationFrame(pending);
        flush();
      }
      if (index === -1001 && token === id && !owner) {
        document.documentElement.style.removeProperty("--lab-outline-height");
        for (const part of chrome.values()) part.resumeEditing?.();
        return;
      }
      if (
        sheets.has(owner) &&
        (token === id || (value !== undefined && edits.has(id)))
      )
        activate(index, value);
    },
    disconnect() {
      cancelAnimationFrame(pending);
      document.documentElement.style.removeProperty("--lab-outline-height");
      schedule = () => {};
    },
  };
}
