// The Allo font experiment (ADR 0104). The account holds both the switch and
// the knobs, so every device shows the same Allo. localStorage caches the last
// known value so first paint uses it before the account loads, and <html>
// carries it as a class plus CSS variables that styles.css reads.
import { Option, Schema } from "effect";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";

import {
  AlloSettingsSchema,
  DEFAULT_ALLO_SETTINGS,
  type AlloGlyph,
  type AlloSettings,
} from "../data/allo-font";
import {
  peekEditorFeatures,
  setAlloSettingsPreference,
  useEditorFeatures,
} from "../data/editor-features";
import { isBrowser } from "../env";
import { TYPEFACE_KEY } from "../lib/storage-keys";

/** Allo's stylistic sets, named as Allo's own documentation names them. */
export const ALLO_GLYPHS: readonly {
  tag: AlloGlyph;
  label: string;
  description: string;
  sample: string;
  sampleRound?: number;
}[] = [
  {
    tag: "ss01",
    label: "Single-story a",
    description: "Swaps the two-story a for the round, handwritten one.",
    sample: "a",
  },
  {
    tag: "ss02",
    label: "Disambiguation",
    description:
      "Gives I a serif, l a tail, 1 a foot, and 0 a slash, so they never look alike.",
    sample: "Il10",
  },
  {
    tag: "ss03",
    label: "Open figures",
    description: "Draws open versions of 4, 6, and 9.",
    sample: "469",
  },
  {
    tag: "ss05",
    label: "Round dots",
    description:
      "Keeps dots and comma heads round at low Roundness, where they would otherwise turn square.",
    sample: "ij!?",
    // The dots only differ at low roundness, so the sample shows it there.
    sampleRound: 0,
  },
];

const TypefaceSchema = Schema.Struct({
  family: Schema.Literals(["geist", "allo"]),
  ...AlloSettingsSchema.fields,
});

export type Typeface = typeof TypefaceSchema.Type;

export const ALLO_PRESETS: {
  label: string;
  value: AlloSettings;
}[] = [
  { label: "Friendly", value: { weight: 400, round: 50, glyphs: [] } },
  { label: "Crisp", value: { weight: 400, round: 0, glyphs: ["ss02"] } },
  {
    label: "Bubbly",
    value: { weight: 460, round: 100, glyphs: ["ss01", "ss05"] },
  },
  { label: "Airy", value: { weight: 340, round: 70, glyphs: ["ss01"] } },
  { label: "Sturdy", value: { weight: 520, round: 30, glyphs: ["ss03"] } },
];

// Geist until the account turns the experiment on.
const DEFAULT: Typeface = { family: "geist", ...DEFAULT_ALLO_SETTINGS };

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(TypefaceSchema),
);

let cachedRaw: string | null | undefined;
let cached = DEFAULT;
// Holds the typeface when storage refuses writes (private mode, full quota),
// so the app still shows it for this visit.
let memory: Typeface | undefined;

function read(): Typeface {
  if (memory) return memory;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(TYPEFACE_KEY);
  } catch {
    // Private mode: fall back to the default.
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached =
      raw === null ? DEFAULT : Option.getOrElse(decode(raw), () => DEFAULT);
  }
  return cached;
}

const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The `font-feature-settings` value that turns on these letter styles. */
export function alloFeatures(glyphs: readonly AlloGlyph[]) {
  return glyphs.length ? glyphs.map((g) => `"${g}" 1`).join(", ") : "normal";
}

export function sameAlloSettings(a: AlloSettings, b: AlloSettings) {
  return (
    a.weight === b.weight &&
    a.round === b.round &&
    a.glyphs.length === b.glyphs.length &&
    a.glyphs.every((g) => b.glyphs.includes(g))
  );
}

function apply(t: Typeface) {
  const root = document.documentElement;
  root.classList.toggle("font-allo", t.family === "allo");
  root.style.setProperty("--allo-weight", String(t.weight));
  root.style.setProperty("--allo-round", String(t.round));
  root.style.setProperty("--allo-features", alloFeatures(t.glyphs));
}

function setTypeface(next: Typeface) {
  try {
    localStorage.setItem(TYPEFACE_KEY, JSON.stringify(next));
    memory = undefined;
  } catch {
    memory = next;
  }
  apply(read());
  for (const l of listeners) l();
}

export function useTypeface() {
  return useSyncExternalStore(subscribe, read, () => DEFAULT);
}

const knobsOf = (t: Typeface): AlloSettings => ({
  weight: t.weight,
  round: t.round,
  glyphs: t.glyphs,
});

// A knob change waits for the drag to pause before it saves, and the account's
// value is not adopted while a change is waiting or saving, so a slider never
// jumps back mid-drag.
const SAVE_DELAY_MS = 400;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
// The knobs before the waiting change, restored if its save fails before the
// account ever loaded (nothing to roll back to then).
let beforeChange: AlloSettings = DEFAULT_ALLO_SETTINGS;
let pendingSaves = 0;
// Saves run one at a time, in order: concurrent writes can reach the account
// out of order and leave older knobs saved.
let saveTail: Promise<void> = Promise.resolve();

/** Paints the account's Allo switch and knobs once they load and whenever they
 *  change (another device, a rolled-back save). */
function adoptAccountTypeface() {
  const { ready, alloFont, alloSettings } = peekEditorFeatures();
  if (!ready || saveTimer !== undefined || pendingSaves > 0) return;
  const current = read();
  const family = alloFont ? "allo" : "geist";
  if (current.family !== family || !sameAlloSettings(alloSettings, current))
    setTypeface({ family, ...alloSettings });
}

/** Saves the waiting knob change now. */
function saveKnobs() {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const previous = beforeChange;
  const knobs = knobsOf(read());
  pendingSaves += 1;
  const save = saveTail.then(() => setAlloSettingsPreference(knobs));
  saveTail = save.catch(() => {});
  save
    .catch(() => {
      if (!peekEditorFeatures().ready) setTypeface({ ...read(), ...previous });
      toast.error(
        "Couldn't save your Allo settings. Your previous settings were restored.",
      );
    })
    .finally(() => {
      pendingSaves -= 1;
      adoptAccountTypeface();
    });
}

/** Paints new knobs at once and saves them to the account after a pause. */
export function setAlloSettings(settings: AlloSettings) {
  if (saveTimer === undefined) beforeChange = knobsOf(read());
  setTypeface({ ...read(), ...settings });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveKnobs, SAVE_DELAY_MS);
}

// Runs on import, before the app renders. The build prerenders the shell
// without a document, so skip it there.
if (isBrowser()) {
  apply(read());
  // Closing the tab mid-pause still saves the last change.
  window.addEventListener("pagehide", saveKnobs);
}

/** Mounted inside the AuthGate, next to ColorThemeSync: the account rows need a
 *  session. */
export function TypefaceSync() {
  const { ready, alloFont, alloSettings } = useEditorFeatures();
  useEffect(adoptAccountTypeface, [ready, alloFont, alloSettings]);
  return null;
}
