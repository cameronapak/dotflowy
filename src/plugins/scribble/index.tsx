import { useSyncExternalStore } from "react";

import { NativeView } from "@/host/native";
import { PencilIcon } from "@/lib/icons";
import "@fontsource/redacted-script/400.css";

import { hasWindow } from "../../env";
import { SCRIBBLE_KEY } from "../../lib/storage-keys";
import { Button } from "../kit";
import { definePlugin } from "../types";

declare module "@/host/native" {
  interface NativeViews {
    scribbleIndicator: { off: () => void };
  }
}

const listeners = new Set<() => void>();
let unsaved: boolean | null = null;

function enabled(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return window.localStorage.getItem(SCRIBBLE_KEY) === "true";
  } catch {
    return false;
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  const onStorage = (event: StorageEvent) => {
    if (event.key === SCRIBBLE_KEY || event.key === null) {
      unsaved = null;
      notify();
    }
  };
  if (hasWindow()) window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(notify);
    if (hasWindow()) window.removeEventListener("storage", onStorage);
  };
}

function setEnabled(next: boolean) {
  unsaved = next;
  try {
    window.localStorage.setItem(SCRIBBLE_KEY, String(next));
    unsaved = null;
  } catch {
    // Keep the toggle usable in this tab when browser storage is unavailable.
  }
  for (const notify of listeners) notify();
}

function ScribbleIndicator() {
  const on = useSyncExternalStore(subscribe, enabled, () => false);
  if (!on) return null;
  return (
    <>
      <NativeView
        name="scribbleIndicator"
        model={{ off: () => setEnabled(false) }}
      />
      <Button
        variant="default"
        size="icon-sm"
        aria-pressed
        aria-label="Turn off Scribble mode"
        title="Scribble mode is on. Click to turn off."
        onClick={() => setEnabled(false)}
      >
        <PencilIcon />
      </Button>
    </>
  );
}

export default definePlugin({
  id: "scribble",
  globalActions: () => [
    {
      id: "toggle",
      label: `Turn ${enabled() ? "off" : "on"} Scribble mode`,
      description: "Scribble all node text, including the active node",
      icon: PencilIcon,
      keywords: ["scribble", "font", "writing", "focus"],
      menuLabel: "Scribble mode",
      checked: enabled(),
      run: () => setEnabled(!enabled()),
    },
  ],
  editorFont: () =>
    enabled() ? '"Redacted Script", "Dotflowy Scribble"' : null,
  chromeChanged: subscribe,
  headerSlots: [
    { id: "scribble-indicator", render: () => <ScribbleIndicator /> },
  ],
});
