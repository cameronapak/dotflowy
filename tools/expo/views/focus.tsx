import { useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import {
  pauseAmbience,
  playAmbience,
  setAmbienceVolume,
  SOUNDS,
  toggleAmbience,
  useAmbience,
} from "@/plugins/focus/ambience";
import { remaining } from "@/plugins/focus/session";
import { display, timer } from "@/plugins/focus/ui";
import { displayOptions } from "@/plugins/presentation";

import { useChrome, useSurface } from "../panels";
import * as panel from "../plugin-panels";

function FocusPicker(p: NativeViews["focusPicker"]) {
  useSurface(
    panel.picker({
      title: p.title,
      replacing: p.replacing,
      choice: p.choice,
      setChoice: p.setChoice,
      custom: p.custom,
      setCustom: p.setCustom,
      sound: p.sound,
      setSound: p.setSound,
      sounds: SOUNDS,
      settings: p.settings,
      disabled: p.disabled,
      submit: p.submit,
      close: p.close,
    }),
    60,
  );
  return null;
}

function FocusReflection(p: NativeViews["focusReflection"]) {
  useSurface(panel.reflection(p.text, p.change, p.saving, p.save, p.skip), 60);
  return null;
}

function FocusBand(p: NativeViews["focusBand"]) {
  const ambience = useAmbience();
  const key = `${p.session.id}:${p.session.phase}`;
  const [soundOpen, setSoundOpen] = useState(false);
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    setSoundOpen(false);
  }
  const ms = remaining(p.session, p.now);
  const up = p.session.phase === "focus" && ms <= 0;
  useChrome(
    p.session.phase !== "reflect"
      ? {
          bands: [
            panel.focusBand(p.session, {
              timer: timer(ms),
              up,
              task: !!p.node?.isTask && p.node.kind === null,
              title: display(p.node?.text),
              go: p.go,
              done: p.done,
              end: p.end,
              pause: p.pause,
              extend: p.extend,
              next: p.next,
              sound: SOUNDS.find((s) => s.id === ambience.sound)!.label,
              playing: ambience.on,
              toggle: toggleAmbience,
              choose: () => setSoundOpen(true),
            }),
          ],
        }
      : null,
  );
  useSurface(
    p.session.phase === "focus" && soundOpen
      ? panel.soundPanel(
          SOUNDS,
          ambience,
          (id) => (id === "off" ? pauseAmbience() : playAmbience(id)),
          setAmbienceVolume,
          () => setSoundOpen(false),
        )
      : null,
    70,
  );
  return null;
}

function PresentationSettings(p: NativeViews["presentationSettings"]) {
  useSurface(
    p.open
      ? {
          title: "Presentation settings",
          close: p.close,
          rows: displayOptions.map(([key, label, detail]) => ({
            label,
            detail,
            checked: p.display[key],
            run: () => p.setDisplay(key, !p.display[key]),
          })),
        }
      : null,
    70,
  );
  return null;
}

function Slides(p: NativeViews["slides"]) {
  useSurface(
    {
      title: p.progress ? `Slide ${p.at + 1} of ${p.total}` : "Slides",
      rows: [],
      close: p.close,
      tools: [
        { label: "Settings", run: p.openSettings },
        { label: "Previous", disabled: !p.at, run: p.previous },
        {
          label: p.last
            ? p.detour
              ? "Return"
              : "Finish"
            : p.into
              ? "Zoom in"
              : p.out
                ? "Zoom out"
                : "Next",
          run: p.last && !p.detour ? p.close : p.advance,
        },
      ],
    },
    30,
  );
  // The slides fill the native panel, and the slide's own heading stands in
  // for a navigation title.
  return (
    <style>
      {
        "[data-native-panel]:has([data-presentation]){background:var(--background)!important}[data-presentation] [data-slot=dialog-title].zoomed-title{display:flex!important}"
      }
    </style>
  );
}

export const focusViews = {
  focusPicker: FocusPicker,
  focusReflection: FocusReflection,
  focusBand: FocusBand,
  presentationSettings: PresentationSettings,
  slides: Slides,
} satisfies Partial<NativeViewComponents>;
