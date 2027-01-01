import { useEffect, useLayoutEffect, useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import { filterCommands } from "@/components/slash-menu";
import { getNodeActionBridge } from "@/data/command-bridge";
import { resolvedHighlightTint } from "@/data/highlight-color";
import { usePluginChrome } from "@/plugins/registry";

import type { Item } from "../surface";

import { notifyFocus, useChrome, useSurface } from "../panels";
import { symbolFor } from "../symbols";

function ActionsBarButton({
  id,
  label,
  disabled,
  pressed,
  run,
  tint,
  menu,
}: NativeViews["actionsBarButton"]) {
  const [nativeTint, setNativeTint] = useState<string>();
  useLayoutEffect(() => {
    if (!tint) {
      setNativeTint(undefined);
      return;
    }
    const update = () => setNativeTint(resolvedHighlightTint(tint));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, [tint]);
  useChrome({
    buttons: [{ id, label, disabled, pressed, run, tint: nativeTint, menu }],
  });
  return null;
}

function ActionsBarKeyboard({
  current,
  dismiss,
}: NativeViews["actionsBarKeyboard"]) {
  useChrome({ keyboard: { current, dismiss } });
  useEffect(() => {
    // The native toolbar reads the focused row through `current()` at each
    // flush, so focus changes must wake the panel while the bar stays mounted.
    const viewport = window.top === window ? window.visualViewport : null;
    const notify = () => notifyFocus();
    document.addEventListener("focusin", notify);
    document.addEventListener("focusout", notify);
    document.addEventListener("visibilitychange", notify);
    window.addEventListener("focus", notify);
    window.addEventListener("blur", notify);
    window.addEventListener("pageshow", notify);
    window.addEventListener("resize", notify);
    viewport?.addEventListener("resize", notify);
    viewport?.addEventListener("scroll", notify);
    return () => {
      document.removeEventListener("focusin", notify);
      document.removeEventListener("focusout", notify);
      document.removeEventListener("visibilitychange", notify);
      window.removeEventListener("focus", notify);
      window.removeEventListener("blur", notify);
      window.removeEventListener("pageshow", notify);
      window.removeEventListener("resize", notify);
      viewport?.removeEventListener("resize", notify);
      viewport?.removeEventListener("scroll", notify);
    };
  }, []);
  return null;
}

function OutlineDetails({ open, close }: NativeViews["outlineDetails"]) {
  useSurface(open ? { title: "Details", close } : null, 25);
  return null;
}

type CommandSection = "Insert" | "Turn into" | "Format" | "Actions";

const COMMAND_SECTIONS: CommandSection[] = [
  "Insert",
  "Turn into",
  "Format",
  "Actions",
];
const INSERT = new Set(["link", "file", "image"]);
const TURN_INTO = new Set(["todo", "bullet", "paragraph", "numbered"]);

function commandSection(id: string, caretScoped?: boolean): CommandSection {
  if (id.startsWith("insert-") || INSERT.has(id)) return "Insert";
  if (TURN_INTO.has(id)) return "Turn into";
  if (caretScoped) return "Format";
  return "Actions";
}

function Commands({ node, choose, close, resume }: NativeViews["commands"]) {
  const { commandSpecs } = usePluginChrome();
  const bridge = getNodeActionBridge();
  const commands =
    node && bridge
      ? filterCommands(node, "", commandSpecs, bridge.getCtx())
      : [];
  const sections: Item[] = [];
  for (const section of COMMAND_SECTIONS) {
    let first = true;
    for (const item of commands) {
      if (commandSection(item.id, item.caretScoped) !== section) continue;
      sections.push({
        header: first ? section : undefined,
        label: item.label,
        symbol: symbolFor(item.icon),
        detail:
          item.id === "spoiler"
            ? "Hidden from readers and redacted from AI"
            : section === "Actions"
              ? item.description
              : undefined,
        destructive: item.id === "delete",
        run: () => choose(item),
      });
      first = false;
    }
  }
  useChrome({ resumeEditing: resume });
  useSurface(node ? { title: "Commands", close, rows: sections } : null, 55);
  return null;
}

export const editorViews = {
  actionsBarButton: ActionsBarButton,
  actionsBarKeyboard: ActionsBarKeyboard,
  outlineDetails: OutlineDetails,
  commands: Commands,
} satisfies Partial<NativeViewComponents>;
