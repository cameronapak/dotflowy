import type { CSSProperties } from "react";

// Allo experiment: knobs for Allo in Settings → Experiments. Every change
// applies to the whole app at once; the sample outline shows it at reading
// size next to the knobs.
import { ActionButton } from "@/components/ui/action-button";

import type { AlloSettings } from "../data/allo-font";

import { cn } from "../lib/utils";
import {
  ALLO_GLYPHS,
  ALLO_PRESETS,
  alloFeatures,
  sameAlloSettings,
  setAlloSettings,
  type Typeface,
} from "./typeface";
import { Switch } from "./ui/switch";

function Knob({
  label,
  low,
  high,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  low: string;
  high: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
}) {
  const style: CSSProperties & { "--fill": string } = {
    "--fill": `${((value - min) / (max - min)) * 100}%`,
  };
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span className="w-20 shrink-0 font-medium sm:w-24">{label}</span>
      <span className="flex w-56 min-w-0 items-center gap-2.5 text-xs text-muted-foreground max-sm:w-auto max-sm:flex-1">
        <span className="w-11">{low}</span>
        <input
          type="range"
          min={min}
          max={max}
          aria-label={label}
          value={value}
          onChange={(e) => onChange(Number(e.currentTarget.value))}
          style={style}
          className="custom-theme-range min-w-0 flex-1"
        />
        <span className="w-11 text-end">{high}</span>
      </span>
    </label>
  );
}

export function TypefacePicker({ value }: { value: Typeface }) {
  const set = (patch: Partial<AlloSettings>) =>
    setAlloSettings({
      weight: value.weight,
      round: value.round,
      glyphs: value.glyphs,
      ...patch,
    });
  const preset = ALLO_PRESETS.find((p) => sameAlloSettings(p.value, value));
  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label="Allo presets"
        className="flex flex-wrap gap-1.5"
      >
        {ALLO_PRESETS.map((p) => (
          <ActionButton
            key={p.label}

            role="radio"
            aria-checked={preset === p}
            onClick={() => set(p.value)}
            className={cn(
              "h-7 rounded-full px-3 text-(length:--text-compact) ring-1 ring-foreground/10 transition outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              preset === p
                ? "bg-foreground text-background"
                : "bg-muted text-foreground hover:bg-accent",
            )}
            style={{
              fontWeight: p.value.weight,
              fontVariationSettings: `"ROND" ${p.value.round}`,
              fontFeatureSettings: alloFeatures(p.value.glyphs),
            }}
          >
            {p.label}
          </ActionButton>
        ))}
      </div>
      <ul
        aria-label="Sample outline"
        className="typeface-sample flex flex-col gap-1 rounded-lg bg-background p-3 ring-1 ring-foreground/5"
      >
        <li>Plan the weekend trip -&gt; Lake Bemidji</li>
        <li className="nested">Pack 4 sleeping bags, 6 lanterns, 1 big tent</li>
        <li className="nested text-muted-foreground line-through">
          Book the cabin (Fri 9:30)
        </li>
        <li>
          <strong>Ideas</strong> for Sunday: pancakes, a long walk,{" "}
          <em>naps</em>
        </li>
      </ul>
      <Knob
        label="Weight"
        low="Light"
        high="Medium"
        min={300}
        max={550}
        value={value.weight}
        onChange={(weight) => set({ weight })}
      />
      <Knob
        label="Roundness"
        low="Sharp"
        high="Round"
        min={0}
        max={100}
        value={value.round}
        onChange={(round) => set({ round })}
      />
      <div className="flex flex-col gap-2 pt-1">
        <div>
          <div className="text-sm font-medium">Letter styles</div>
          <p className="text-sm text-muted-foreground">
            Allo draws a few letters two ways. Each switch trades the usual
            shape, on the left, for the one on the right.
          </p>
        </div>
        <ul aria-label="Letter styles" className="flex flex-col gap-1">
          {ALLO_GLYPHS.map((g) => {
            const on = value.glyphs.includes(g.tag);
            const id = `allo-${g.tag}-description`;
            const variation =
              g.sampleRound === undefined
                ? undefined
                : `"ROND" ${g.sampleRound}`;
            return (
              <li
                key={g.tag}
                className="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2"
              >
                <span
                  aria-hidden
                  className="flex w-24 shrink-0 items-center gap-1.5 text-lg text-foreground"
                >
                  {/* "normal" drops the styles already on <html>, so the left
                    side always shows Allo's default letters. */}
                  <span
                    className="opacity-60"
                    style={{
                      fontFeatureSettings: "normal",
                      fontVariationSettings: variation,
                    }}
                  >
                    {g.sample}
                  </span>
                  <span className="text-xs text-muted-foreground">→</span>
                  <span
                    style={{
                      fontFeatureSettings: `"${g.tag}" 1`,
                      fontVariationSettings: variation,
                    }}
                  >
                    {g.sample}
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{g.label}</span>
                  <span id={id} className="block text-xs text-muted-foreground">
                    {g.description}
                  </span>
                </span>
                <Switch
                  aria-label={g.label}
                  aria-describedby={id}
                  checked={on}
                  onCheckedChange={(next) =>
                    set({
                      glyphs: next
                        ? [...value.glyphs, g.tag]
                        : value.glyphs.filter((t) => t !== g.tag),
                    })
                  }
                />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
