import { useState } from "react";
import { toast } from "sonner";

import type { Cadence } from "../data/changelog";

import { saveCadence, useChangelog } from "../data/changelog-cursor";
import { NativeSelect, NativeSelectOption } from "./ui/native-select";

const choices = [
  { value: "daily", label: "Daily summary", hint: "New features, once a day" },
  {
    value: "every",
    label: "Every update",
    hint: "New features and fixes as they ship",
  },
  {
    value: "off",
    label: "Important only",
    hint: "Only changes that need your attention",
  },
] satisfies { value: Cadence; label: string; hint: string }[];

export function UpdateNotifications({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { ready, cadence } = useChangelog();
  const [saving, setSaving] = useState(false);

  async function select(value: string) {
    if (saving) return;
    setSaving(true);
    try {
      await saveCadence(value);
    } catch {
      toast.error("Couldn’t save your notification choice. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (compact) {
    return (
      <div className="flex items-center gap-2 text-sm">
        <label
          htmlFor="notify-updates"
          className="sr-only text-muted-foreground min-[360px]:not-sr-only"
        >
          Notify me:
        </label>
        <NativeSelect
          id="notify-updates"
          disabled={!ready}
          aria-disabled={saving}
          value={cadence}
          onChange={(event) => void select(event.target.value)}
        >
          {choices.map(({ value, label }) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
    );
  }

  return (
    <fieldset
      className="min-w-0 bg-card px-4 py-3 text-sm"
      disabled={!ready}
      aria-disabled={saving}
    >
      <legend className="float-start mb-2 w-full font-medium">
        Update notifications
      </legend>
      <p className="clear-start mb-1 text-muted-foreground">
        When should a dot appear on your account menu?
      </p>
      {choices.map(({ value, label, hint }) => (
        <label
          key={value}
          className="flex cursor-pointer items-start gap-3 py-2"
        >
          <input
            type="radio"
            name="update-notifications"
            value={value}
            checked={cadence === value}
            onChange={() => void select(value)}
            className="mt-0.5 size-4 shrink-0 accent-primary"
            aria-label={label}
            aria-describedby={`updates-${value}`}
          />
          <span className="flex flex-col">
            <span className="font-medium">{label}</span>
            <span id={`updates-${value}`} className="text-muted-foreground">
              {hint}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
