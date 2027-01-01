"use dom";
import { useDOMImperativeHandle, type DOMProps } from "expo/dom";
import { useEffect, useEffectEvent, useRef, type Ref } from "react";
import * as z from "zod/mini";

import type { Chrome, HostEvent, Numbered, Present } from "./bridge";
import type { Command } from "./editor";

import { boot, frame, type Bridge } from "./boot";
import {
  apply,
  connect,
  mount,
  openSettings,
  openQuickAdd,
  openNode,
} from "./generated/editor";

export type EditorHandle = {
  frame: typeof frame;
};
type Props = Bridge & {
  present: Present;
  ref: Ref<EditorHandle>;
  dom: DOMProps;
  events: Numbered[];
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
// Survives re-renders; resets with the WebKit process.
let handledSeq: number | null = null;

function handle(bridge: ReturnType<typeof connect> | null, event: HostEvent) {
  if (event.kind === "sheet") return bridge?.sheet(event);
  // A replacement WebKit process must not run a tap meant for the old page.
  if (event.session !== session) return;
  if (event.kind === "press")
    return bridge?.press(event.id, event.row, event.selection);
  if (event.target !== "node")
    return event.target === "settings" ? openSettings() : openQuickAdd();
  const url = z.url().safeParse(event.url);
  if (!url.success || !openNode(url.data))
    window.alert("Bullet unavailable in this outline.");
}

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
  events,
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
  useDOMImperativeHandle<EditorHandle>(ref, () => ({ frame }), []);
  useEffect(() => {
    if (handledSeq === null) {
      // Events already in the prop were meant for an earlier page.
      handledSeq = events.reduce((max, item) => Math.max(max, item.seq), 0);
      return;
    }
    const previous = handledSeq;
    const fresh = events.filter((item) => item.seq > previous);
    const [first] = fresh;
    if (!first) return;
    if (first.seq !== previous + 1)
      console.warn(
        `Editor missed events: expected seq ${previous + 1}, got ${first.seq}.`,
      );
    const last = fresh.at(-1);
    if (last) handledSeq = last.seq;
    // Handling an edit calls flushSync, which React refuses inside an effect.
    queueMicrotask(() => {
      for (const item of fresh) handle(bridge.current, item.event);
    });
  }, [events]);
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
