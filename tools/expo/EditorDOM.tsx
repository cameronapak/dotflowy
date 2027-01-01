"use dom";
import { useDOMImperativeHandle, type DOMProps } from "expo/dom";
import { useEffect, useEffectEvent, useRef, type Ref } from "react";
import * as z from "zod/mini";

import type {
  Chrome,
  HostEvent,
  Numbered,
  Present,
  PresentMenu,
} from "./bridge";

import { boot, frame, type Bridge } from "./boot";
import { numbered } from "./bridge";
import {
  connect,
  mount,
  openSettings,
  openQuickAdd,
  openNode,
  openSharedQuickAdd,
} from "./generated/editor";

export type EditorHandle = {
  frame: typeof frame;
  // The same numbered list as the `events` prop, inside a script WebKit
  // counts as a touch.
  events: typeof frame;
};
type Props = Bridge & {
  present: Present;
  presentMenu: PresentMenu;
  ref: Ref<EditorHandle>;
  dom: DOMProps;
  events: Numbered[];
  underlap: boolean;
  fontScale: number;
  openingLink: boolean;
  copy: Parameters<typeof mount>[2];
  theme: Parameters<typeof mount>[3];
  searchReady: () => Promise<void>;
  chrome: (state: Chrome) => Promise<void>;
  failed: () => Promise<void>;
  ready: (session: string) => Promise<void>;
};
const session = crypto.randomUUID();
// Survives re-renders; resets with the WebKit process.
let handledSeq: number | null = null;

// The events neither channel has delivered yet, oldest first.
function take(events: Numbered[]) {
  const previous = handledSeq;
  // Not mounted yet: whatever is listed was meant for an earlier page.
  if (previous === null) return [];
  const fresh = events.filter((item) => item.seq > previous);
  const [first] = fresh;
  if (first && first.seq !== previous + 1)
    console.warn(
      `Editor missed events: expected seq ${previous + 1}, got ${first.seq}.`,
    );
  handledSeq = fresh.at(-1)?.seq ?? previous;
  return fresh;
}

function handle(bridge: ReturnType<typeof connect> | null, event: HostEvent) {
  if (event.kind === "sheet") return bridge?.sheet(event);
  if (event.kind === "menu") return bridge?.menu(event);
  // A replacement WebKit process must not run a tap meant for the old page.
  if (event.session !== session) return;
  if (event.kind === "press")
    return bridge?.press(event.id, event.row, event.selection);
  if (event.target === "settings") return openSettings();
  if (event.target === "quickAdd") {
    if (event.share) return void openSharedQuickAdd(event.share);
    return openQuickAdd();
  }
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
  openUrl,
  present,
  presentMenu,
  archive,
  pdf,
  pick,
  share,
  sharedFiles,
  write,
  stream,
  chrome,
  confirmDelete,
  signOut,
  failed,
  ready,
  events,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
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
      // Synchronous, so a focus call still belongs to the touch.
      events: (list) => {
        const sent = numbered.safeParse(list);
        if (!sent.success) return;
        for (const item of take(sent.data)) handle(bridge.current, item.event);
      },
    }),
    [],
  );
  useEffect(() => {
    if (handledSeq === null) {
      // Events already in the prop were meant for an earlier page.
      handledSeq = events.reduce((max, item) => Math.max(max, item.seq), 0);
      return;
    }
    const fresh = take(events);
    if (!fresh.length) return;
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
        openUrl,
        signOut,
        write,
        stream,
        plugins,
        cancelUpload,
        pick,
        share,
        sharedFiles,
        archive,
        pdf,
      });
      if (!host.current) return;
      bridge.current = connect(present, update, preview, presentMenu);
      await mount(host.current, account, copy, theme, openingLink);
      await ready(session);
    } catch (error) {
      console.warn(error);
      await failed();
    }
  });
  useEffect(() => {
    void start();
    return () => bridge.current?.disconnect();
  }, []);
  return (
    <div
      data-underlap={underlap || undefined}
      style={{ height: "100dvh", width: "100vw" }}
      ref={host}
    />
  );
}
