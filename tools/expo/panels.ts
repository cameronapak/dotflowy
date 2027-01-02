import {
  useLayoutEffect,
  useId,
  Children,
  isValidElement,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import * as z from "zod/mini";

import {
  getSelectionRange,
  setSelectionOffsets,
} from "@/components/inline-code";
import { getNodeActionBridge } from "@/data/command-bridge";
import { buildNodeActions } from "@/data/command-center";
import { isMirrorsEnabled } from "@/data/flags";
import { toggleBookmark } from "@/data/mutations";
import { holdSpotlightScroll } from "@/data/spotlight";
import { getTreeIndex } from "@/data/tree-store";
import { instanceIdForKey } from "@/data/visible-order";

import type {
  Chrome,
  MenuSpec,
  Present,
  PresentMenu,
  Row,
  SheetEvent,
} from "./bridge";
import type {
  Item,
  NativeButton,
  NativeChrome,
  NativeMenu,
  NativeMenuItem,
  NativeNotice,
  Surface,
} from "./surface";

type Band = {
  kind: Chrome["bands"][number]["kind"];
  title: string;
  actions: NativeButton[];
};
type Caret = {
  el: HTMLElement;
  key: string | undefined;
  range: NonNullable<ReturnType<typeof getSelectionRange>>;
};
type Contribution = NativeChrome & {
  path?: NativeButton[];
  nodeId?: string;
  onToday?: boolean;
  resumeEditing?: () => void;
  header?: Partial<
    Record<
      | "back"
      | "results"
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
  page?: string;
  blocked?: boolean;
  bands?: Band[];
  notice?: NativeNotice;
  week?: (Chrome["week"][number] & { run: () => void })[];
  keyboard?: { current: () => string | null; dismiss: () => void };
  menu?: { id: string; item: Item };
  preview?: { url: string; failed: () => void };
};
// One registry per bundled document. Updates replace callbacks even when the
// visible values haven't changed. Only committed React renders can publish.
const chrome = new Map<string, Contribution>();
const sheets = new Map<string, { surface: Surface; priority: number }>();
const menus = new Map<string, { menu: NativeMenu; priority: number }>();
let schedule = () => {};
export function notifyFocus() {
  schedule();
}
let resume: (caret: number | void, focus?: () => void) => void = () => {};
/** Called by a sheet's action that edits the bullet it was opened from: once
 *  the sheet is gone, the keyboard returns as it would after a cancel, with
 *  the caret at `caret` when the action moved it. `focus` runs after the sheet
 *  has handed the document back, for actions that move focus elsewhere. */
export function returnToEditing(caret?: number | void, focus?: () => void) {
  resume(caret, focus);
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
export function useMenu(menu: NativeMenu | null, priority: number) {
  useEntry(menus, menu ? { menu, priority } : null);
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
function button({
  id,
  label,
  symbol,
  disabled = false,
  pressed = false,
  tint,
  menu,
}: NativeButton) {
  return {
    id,
    label,
    symbol,
    disabled,
    pressed,
    tint,
    menu: menu?.map(({ id, label, disabled = false, checked }) => ({
      id,
      label,
      disabled,
      checked,
    })),
  };
}
export function connect(
  present: Present,
  update: (state: Chrome) => Promise<void>,
  pdf: (token: string, url: string) => Promise<void>,
  presentMenu: PresentMenu = async () => false,
) {
  let pending = 0,
    last = "",
    key = "",
    token = "",
    signature = "",
    owner = "";
  let menuKey = "";
  let menuToken = "";
  let menuItems: NativeMenuItem[] = [];
  let menuClose: (() => void) | undefined;
  let lastCaret: Caret | null = null;
  let focusLostAt: number | null = null;
  let snapshot: Caret | null = null;
  let leftBy: "close" | "action" | null = null;
  let resuming: { caret?: number; focus?: () => void } | null = null;
  // Every drawing of the open form, with its tool labels. A keystroke redraws
  // the sheet under a new token before iOS has heard of it.
  const edits = new Map<string, string[]>();
  let activate: (event: SheetEvent, earlier?: string[]) => void = () => {};
  let press: (
    id: string,
    row: string | null,
    target: string | null,
  ) => void = () => {};
  // Quick Add's own field is a .node-text inside the sheet. Only text in the
  // outline can be returned to after a sheet closes.
  const outlineText = (el: EventTarget | null): el is HTMLElement =>
    el instanceof HTMLElement &&
    el.matches(".node-text") &&
    !el.closest("[role=dialog],[data-native-panel]");
  function focusedCaret(): Caret | null {
    const el = document.activeElement;
    if (!outlineText(el)) return null;
    const range = getSelectionRange(el);
    return range ? { el, key: el.dataset.historyKey, range } : null;
  }
  function rememberCaret() {
    const caret = focusedCaret();
    if (caret) lastCaret = caret;
  }
  function noteFocusOut(event: FocusEvent) {
    if (outlineText(event.target)) focusLostAt = performance.now();
  }
  function syncMenu() {
    const top = [...menus].sort((a, b) => a[1].priority - b[1].priority).at(-1);
    const menu = top?.[1].menu;
    if (!menu) {
      if (menuKey && menuKey !== "none") {
        menuKey = "none";
        menuToken = "";
        menuItems = [];
        menuClose = undefined;
        void presentMenu(null);
      }
      return;
    }
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const rect = {
      x: Math.min(1, Math.max(0, menu.rect.x / width)),
      y: Math.min(1, Math.max(0, menu.rect.y / height)),
      width: Math.min(1, Math.max(0, menu.rect.width / width)),
      height: Math.min(1, Math.max(0, menu.rect.height / height)),
    };
    const items = menu.items.map(
      ({ label, symbol, swatch, checked, destructive, disabled, section }) => ({
        label,
        symbol,
        swatch,
        checked,
        destructive,
        disabled,
        section,
      }),
    );
    const nextKey = JSON.stringify([
      top![0],
      rect,
      menu.title ?? "",
      !!menu.palette,
      items,
    ]);
    if (nextKey === menuKey) return;
    menuKey = nextKey;
    menuToken = crypto.randomUUID();
    menuItems = menu.items;
    menuClose = menu.close;
    const spec: MenuSpec = {
      token: menuToken,
      rect,
      title: menu.title,
      palette: menu.palette,
      items,
    };
    void presentMenu(spec)
      .catch(() => false)
      .then((ok) => {
        if (ok || menuToken !== spec.token) return;
        menuKey = "";
        menuToken = "";
        menuItems = [];
        const close = menuClose;
        menuClose = undefined;
        close?.();
      });
  }
  function flush() {
    pending = 0;
    const parts = [...chrome.values()];
    const header: NonNullable<Contribution["header"]> = {};
    for (const part of parts) Object.assign(header, part.header);
    const bands = parts.flatMap((p) => p.bands ?? []);
    const notice = parts.find((p) => p.notice)?.notice;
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
    const path = parts.flatMap((p) => p.path ?? []);
    // The editing section of a daily stream can differ from the zoomed page.
    const root = parts.find((p) => p.nodeId)?.nodeId;
    const node = root && getTreeIndex().byId.get(root);
    const bullet: NativeButton[] = [];
    if (node) {
      const actions = buildNodeActions(
        node.id,
        getTreeIndex(),
        getNodeActionBridge(),
      );
      for (const [id, symbol] of [
        ["node:copy-link", "link"],
        ["node:copy-markdown", "doc.on.doc"],
        ["node:complete", node.completed ? "circle" : "checkmark.circle"],
        ["node:move-to", "folder"],
        ["cmd:version-history", "clock.arrow.circlepath"],
        ["node:delete", "trash"],
      ] as const) {
        const action = actions.find((a) => a.id === id);
        if (!action) continue;
        bullet.push({
          id: `bullet:${node.id}:${id}`,
          symbol,
          disabled: action.disabled,
          label:
            id === "node:copy-link"
              ? "Copy link"
              : id === "node:complete" && node.completed
                ? "Reopen"
                : action.label,
          run: action.run,
        });
        if (id === "node:complete")
          bullet.push({
            id: `bullet:${node.id}:bookmark`,
            label: node.bookmarkedAt == null ? "Bookmark" : "Remove bookmark",
            symbol: node.bookmarkedAt == null ? "bookmark" : "bookmark.slash",
            run: () => toggleBookmark(node.id, node.bookmarkedAt == null),
          });
      }
    }
    const state: Chrome = {
      path: path.map(button),
      bullet: bullet.map(button),
      onToday: parts.some((p) => p.onToday),
      settings: parts.some((p) => p.settings),
      selection,
      count: parts.find((p) => p.count)?.count ?? "",
      blocked,
      row,
      completed: !!content?.completed,
      buttons: buttons.map(button),
      back: header.back?.label ?? null,
      results: !!header.results,
      trail: header.trail?.label ?? null,
      page: parts.find((p) => p.page)?.page ?? null,
      today: !!header.today,
      spotlight: !!header.spotlight,
      scribble: !!header.scribble,
      bands: bands.map(({ kind, title, actions }) => ({
        kind,
        title,
        actions: actions.map(button),
      })),
      notice: notice
        ? {
            id: notice.id,
            title: notice.title,
            symbol: notice.symbol,
            action: notice.action,
          }
        : null,
      week: week.map(({ run: _run, ...day }) => day),
    };
    const next = JSON.stringify(state);
    if (next !== last) {
      last = next;
      void update(state);
    }
    press = (id, expected, target) => {
      // A notice floats over sheets too.
      if (notice && id === `notice:run:${notice.id}`) return notice.run?.();
      if (notice && id === `notice:dismiss:${notice.id}`)
        return notice.dismiss();
      if (surface) return;
      const entry = Object.entries(header).find(([key]) => key === id);
      if (entry) return entry[1]?.run(expected);
      const pageAction = [...path, ...bullet].find((item) => item.id === id);
      if (pageAction && !pageAction.disabled && !blocked)
        return pageAction.run();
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
      if (!blocked) {
        const action =
          buttons.find((b) => b.id === id) ??
          buttons.flatMap((b) => b.menu ?? []).find((item) => item.id === id);
        if (action && !action.disabled) action.run();
      }
    };
    syncMenu();
    if (!surface && !owner) return;
    const entries = [...(surface?.rows ?? [])];
    // Today is registered only when Daily is available. Browsing a day should
    // not seed a new entry or open the keyboard.
    const today = header.today;
    const home = entries.findIndex((item) => item.symbol === "house");
    if (surface?.title === "Find" && home >= 0 && today)
      entries.splice(home + 1, 0, {
        label: "Today",
        symbol: "sun.max",
        run: () => {
          surface.close?.();
          today.run(null);
        },
      });
    const tools = [...(surface?.tools ?? [])];
    if (surface?.menuId)
      for (const part of parts)
        if (part.menu?.id === surface.menuId) entries.push(part.menu.item);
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
            revision: input.revision,
          }
        : item;
    };
    const rows = entries.map(wire),
      toolbar = tools.map(wire);
    const title = surface?.title ?? "",
      back = surface?.back ?? false,
      canClose = !!surface?.close && surface.canClose !== false;
    const preview = parts.find((p) => p.preview)?.preview;
    activate = (event, earlier) => {
      if (event.act === "close") {
        if (canClose) surface?.close?.();
        return;
      }
      if (event.act === "focus") {
        surface?.focus?.();
        return;
      }
      if (!("index" in event)) return;
      const item =
        event.act === "tool" ? tools[event.index] : entries[event.index];
      if (!item || item.disabled) return;
      // A tap aimed at an earlier drawing of this form runs only what cannot
      // have moved: Close, a field, or a tool that still has the same label.
      // Result rows move.
      if (
        earlier &&
        event.act !== "edit" &&
        !(event.act === "tool"
          ? earlier[event.index] === item.label
          : item.input)
      )
        return;
      // Save can follow the last keystroke at once. Render the text now, so
      // the action that comes next reads it.
      if (event.act === "edit") flushSync(() => item.input?.change(event.text));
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
    if (!owner && current) {
      // A page-opened dialog takes focus from the bullet a moment before its
      // sheet registers, so a just-blurred bullet still holds the caret.
      snapshot =
        focusedCaret() ??
        (lastCaret &&
        focusLostAt !== null &&
        performance.now() - focusLostAt < 300
          ? lastCaret
          : null);
      leftBy = null;
      resuming = null;
    }
    // Another sheet took over. Where editing continues is now its decision.
    if (current && current !== owner) resuming = null;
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
      edits.set(
        sent,
        tools.map((tool) => tool.label),
      );
    }
    void present({
      title,
      rows,
      tools: toolbar,
      token: sent,
      canClose,
      back,
      waitingForEditor,
    }).then((ok) => {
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
  resume = (caret, focus) => {
    resuming = { caret: caret ?? undefined, focus };
  };
  document.addEventListener("selectionchange", rememberCaret);
  document.addEventListener("focusout", noteFocusOut);
  schedule();
  return {
    press(id: string, row: string | null, target: string | null) {
      if (pending) {
        cancelAnimationFrame(pending);
        flush();
      }
      press(id, row, target);
    },
    menu(event: { token: string; choice: number | null }) {
      if (!menuToken || event.token !== menuToken) return;
      const items = menuItems;
      const close = menuClose;
      menuToken = "";
      if (event.choice != null) {
        const item = items[event.choice];
        if (item && !item.disabled) item.run?.();
        else close?.();
      } else close?.();
    },
    sheet(event: SheetEvent) {
      if (pending) {
        cancelAnimationFrame(pending);
        flush();
      }
      if (event.act === "dismissed" && token === event.token && !owner) {
        document.documentElement.style.removeProperty("--lab-outline-height");
        for (const part of chrome.values()) part.resumeEditing?.();
        if (resuming?.focus) {
          const focus = resuming.focus;
          snapshot = null;
          leftBy = null;
          resuming = null;
          focus();
          return;
        }
        const caret = snapshot;
        const focused = document.activeElement;
        // The bullet often still has DOM focus, because a native sheet takes
        // the keyboard without blurring the page. Focusing it again is what
        // brings the keyboard back. Another bullet in focus means something
        // else already chose where editing continues.
        if (
          (leftBy === "close" || resuming) &&
          event.keyboard &&
          caret &&
          (focused === caret.el || !outlineText(focused)) &&
          caret.el.isConnected &&
          caret.el.dataset.historyKey === caret.key
        ) {
          const release = holdSpotlightScroll();
          caret.el.focus({ preventScroll: true });
          const moved = resuming?.caret;
          if (moved !== undefined) setSelectionOffsets(caret.el, moved, moved);
          else
            setSelectionOffsets(
              caret.el,
              caret.range.start,
              caret.range.end,
              caret.range.backward,
            );
          release();
        }
        snapshot = null;
        leftBy = null;
        resuming = null;
        return;
      }
      const earlier =
        token === event.token ? undefined : edits.get(event.token);
      if (sheets.has(owner) && (token === event.token || earlier)) {
        if (event.act === "close") leftBy = "close";
        else if (event.act === "row" || event.act === "tool") leftBy = "action";
        activate(event, earlier);
      }
    },
    disconnect() {
      cancelAnimationFrame(pending);
      document.documentElement.style.removeProperty("--lab-outline-height");
      document.removeEventListener("selectionchange", rememberCaret);
      document.removeEventListener("focusout", noteFocusOut);
      schedule = () => {};
      resume = () => {};
      menuToken = "";
      menuKey = "";
    },
  };
}
