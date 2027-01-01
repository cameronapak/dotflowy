import { Option, Schema } from "effect";
import { useState } from "react";
import { toast } from "sonner";

import { hasNativeHost, NativeView } from "@/host/native";

import {
  setFocusSettings,
  useEditorFeatures,
} from "../../data/editor-features";
import {
  focusSettingsSchema,
  type FocusSettings as Settings,
} from "../../data/focus-settings";
import { Input, SettingsOptionRow, SettingsSwitchTarget, Switch } from "../kit";
import { unlockSounds } from "./store";

export const LENGTHS = [
  ["focusMinutes", "Focus time", 240, "min"],
  ["breakMinutes", "Short break", 240, "min"],
  ["longBreakMinutes", "Long break", 240, "min"],
  ["rounds", "Rounds before a long break", 12, null],
] as const;

type Length = Exclude<keyof Settings, "sounds">;

declare module "@/host/native" {
  interface NativeViews {
    focusSettings: {
      focus: Settings;
      disabled: boolean;
      saving: boolean;
      commit: (key: Length, label: string, max: number, value: number) => void;
      sounds: (on: boolean) => void;
    };
  }
}

/** Focus sessions options in Settings. Each value saves on its own
 *  when the field is left, like every other plugin option; an invalid entry
 *  restores the saved value instead of writing. */
export function FocusSettings() {
  const prefs = useEditorFeatures();
  const [saving, setSaving] = useState(false);
  const disabled = !prefs.ready || !prefs.focusSessions;
  const save = (next: Settings, label: string) => {
    setSaving(true);
    void setFocusSettings(next)
      .catch(() =>
        toast.error(`Couldn’t save ${label}. Your previous setting is back.`),
      )
      .finally(() => setSaving(false));
  };
  const commit = (key: Length, label: string, max: number, value: number) => {
    const decoded = Schema.decodeUnknownOption(focusSettingsSchema)({
      ...prefs.focus,
      [key]: value,
    });
    if (Option.isNone(decoded)) {
      toast.error(`Enter a whole number from 1 to ${max}.`);
      return false;
    }
    save(decoded.value, label.toLowerCase());
    return true;
  };
  const changeSounds = (sounds: boolean) => {
    save({ ...prefs.focus, sounds }, "sounds");
    if (sounds) unlockSounds();
  };
  if (hasNativeHost())
    return (
      <NativeView
        name="focusSettings"
        model={{
          focus: prefs.focus,
          disabled,
          saving,
          commit,
          sounds: changeSounds,
        }}
      />
    );
  return (
    <>
      {LENGTHS.map(([key, label, max, unit]) => (
        <SettingsOptionRow key={key} title={label} htmlFor={`focus-${key}`}>
          <Input
            // Remount on a saved or restored value so the field shows it.
            key={prefs.focus[key]}
            id={`focus-${key}`}
            type="number"
            inputMode="numeric"
            min={1}
            max={max}
            step={1}
            className="w-20 text-end tabular-nums"
            defaultValue={prefs.focus[key]}
            // Not disabled while saving: disabling the field Tab just moved to
            // would drop keyboard focus.
            disabled={disabled}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const input = event.currentTarget;
              const value = Number(input.value);
              if (input.value === "" || value === prefs.focus[key]) {
                input.value = String(prefs.focus[key]);
                return;
              }
              if (!commit(key, label, max, value))
                input.value = String(prefs.focus[key]);
            }}
          />
          <span
            aria-hidden="true"
            className="w-7 text-sm text-muted-foreground"
          >
            {unit}
          </span>
        </SettingsOptionRow>
      ))}
      <SettingsOptionRow
        title="Sounds"
        description="Play a sound when time’s up, a break ends, or you finish a session."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Sounds"
            checked={prefs.focus.sounds}
            disabled={disabled || saving}
            onCheckedChange={changeSounds}
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
    </>
  );
}
