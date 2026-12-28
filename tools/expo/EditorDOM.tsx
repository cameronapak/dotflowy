"use dom";
import { useDOMImperativeHandle, type DOMProps } from "expo/dom";
import { useEffect, useEffectEvent, useRef, type Ref } from "react";
import * as z from "zod/mini";

import type { Command } from "./editor";
import type { Present } from "./panels";

import { boot, frame, type Bridge } from "./boot";
import {
  apply,
  connect,
  mount,
  openSettings,
  openQuickAdd,
  openNode,
} from "./generated/editor";

type Button = {
  id: string;
  label: string;
  disabled: boolean;
  pressed: boolean;
};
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
export type EditorHandle = {
  frame: typeof frame;
  press: typeof frame;
  panelAction: typeof frame;
};
type Props = Bridge & {
  present: Present;
  ref: Ref<EditorHandle>;
  dom: DOMProps;
  underlap: boolean;
  fontScale: number;
  openingLink: boolean;
  copy: Parameters<typeof mount>[2];
  theme: Parameters<typeof mount>[3];
  searchReady: () => Promise<void>;
  command: Command | null;
  chrome: (state: Chrome) => Promise<void>;
  finish: (error: string | null) => Promise<void>;
  ready: (session: string) => Promise<void>;
};
const session = crypto.randomUUID();
export default function Editor({
  ref,
  account,
  underlap,
  fontScale,
  openingLink,
  copy,
  theme,
  searchReady,
  plugins,
  cancelUpload,
  present,
  archive,
  pdf,
  pick,
  share,
  write,
  stream,
  command,
  chrome,
  confirmDelete,
  signOut,
  finish,
  ready,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const bridge = useRef<ReturnType<typeof connect> | null>(null);
  const update = useEffectEvent(chrome);
  useEffect(() => {
    const element = host.current;
    const feedback = () => void searchReady();
    element?.addEventListener("search-ready", feedback);
    return () => element?.removeEventListener("search-ready", feedback);
  }, [searchReady]);
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--lab-scale",
      String(fontScale),
    );
  }, [fontScale]);
  useDOMImperativeHandle<EditorHandle>(
    ref,
    () => ({
      frame,
      panelAction: (token, index, value) =>
        bridge.current?.action(
          z.uuid().parse(token),
          z.int().parse(index),
          z.nullish(z.string()).parse(value) ?? undefined,
        ),
      press(token, actionId, row, target) {
        if (token !== session) return;
        const id = z.string().parse(actionId);
        if (id === "settings") return openSettings();
        if (id === "quick") return openQuickAdd();
        if (id === "node") {
          const url = z.url().safeParse(row);
          if (!url.success || !openNode(url.data))
            window.alert("Bullet unavailable in this outline.");
          return;
        }
        bridge.current?.press(
          id,
          z.nullable(z.string()).parse(row),
          z.nullable(z.string()).parse(target),
        );
      },
    }),
    [],
  );
  const start = useEffectEvent(async () => {
    try {
      const preview = await boot({
        account,
        confirmDelete,
        signOut,
        write,
        stream,
        plugins,
        cancelUpload,
        pick,
        share,
        archive,
        pdf,
      });
      if (!host.current) return;
      bridge.current = connect(present, update, preview);
      await mount(host.current, account, copy, theme, openingLink);
      await ready(session);
    } catch (error) {
      await finish(error instanceof Error ? error.message : String(error));
    }
  });
  useEffect(() => {
    void start();
    return () => bridge.current?.disconnect();
  }, []);
  useEffect(() => {
    if (!command) {
      busy.current = false;
      return;
    }
    if (busy.current) return;
    busy.current = true;
    // A replacement WebKit process cannot know whether a pending write landed.
    if (command.session !== session) {
      void finish("Editor restarted. Check Home before trying again.");
      return;
    }
    apply(command).then(
      () => finish(null),
      (error) => finish(error instanceof Error ? error.message : String(error)),
    );
  }, [command, finish]);
  return (
    <div
      data-underlap={underlap || undefined}
      style={{ height: "100dvh", width: "100vw" }}
      ref={host}
    />
  );
}
