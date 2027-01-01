import { createContext, useContext, useState } from "react";

import type { useTextSize } from "@/components/text-size-provider";
import type { useTheme } from "@/components/theme-provider";
import type {
  AppearanceToggle,
  EditorFeature,
  useEditorFeatures,
} from "@/data/editor-features";
import type { FocusSettings } from "@/data/focus-settings";
import type { useMembership } from "@/data/membership";

import {
  COLOR_THEMES,
  colorThemeLabel,
  endColorThemePreview,
  isCustomTheme,
  setColorTheme,
  type ColorThemeId,
} from "@/components/color-theme";
import { setDailyToggle } from "@/data/editor-features";
import { isDemoBoot } from "@/demo/backend";

import type { Item, Surface } from "./surface";

declare global {
  interface Window {
    labSignOut(): Promise<void>;
  }
}

type Preferences = ReturnType<typeof useEditorFeatures>;
type Back = () => void;
export const BackContext = createContext<Back | null>(null);

export function useSection(
  title: string,
  rows: Item[],
  tools?: Item[],
): Surface {
  const close = useContext(BackContext);
  if (!close) throw new Error("Settings section outside Settings");
  return { title, rows, tools, close, back: true };
}

const sections = ["Appearance", "Editor", "Plugins", "Data"] as const;
type Section = (typeof sections)[number];

export function useSettings(hash: string, close: Back) {
  const [section, select] = useState<Section | undefined>(() => {
    if (["daily", "embeds", "focus"].includes(hash)) return "Plugins";
    if (hash === "attachment-storage") return "Data";
    return sections.find((name) => name.toLowerCase() === hash);
  });
  const root: Surface = {
    title: "Settings",
    close,
    rows: [
      ...sections.map((label) => ({
        label,
        disclosure: true,
        run: () => select(label),
      })),
      isDemoBoot()
        ? {
            header: "On this iPhone",
            label:
              "Disposable demo. Changes stay on this device. Use Export OPML to keep a copy.",
            note: true,
          }
        : {
            header: "Account",
            label: "Sign out",
            destructive: true,
            run: () => window.labSignOut(),
          },
    ],
  };
  return { section, root, back: () => select(undefined) };
}

function choice<T extends string>(
  label: string,
  value: T,
  change: (v: T) => void,
  options: [T, string][],
  disabled = false,
): Item {
  return {
    label,
    disabled,
    selected: options.findIndex(([v]) => v === value),
    choices: options.map(([v, label]) => ({ label, run: () => change(v) })),
  };
}

type Appearance = ReturnType<typeof useTheme> &
  ReturnType<typeof useTextSize> & {
    membership: ReturnType<typeof useMembership>;
    preferences: Preferences;
    saving: Partial<Record<AppearanceToggle, boolean>>;
    toggle: (name: AppearanceToggle, label: string, enabled: boolean) => void;
    colorTheme: ColorThemeId;
    customTheme: ColorThemeId;
    preview: ColorThemeId | null;
    locked: (id: ColorThemeId) => boolean;
  };

export function useAppearance({
  membership,
  preferences,
  saving,
  toggle,
  colorTheme,
  customTheme,
  preview,
  locked,
  theme,
  setTheme,
  textSize,
  setTextSize,
}: Appearance) {
  const [open, setOpen] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const disabled = membership.state !== "ready";
  const picker: Surface = {
    title: "Theme",
    back: true,
    close: () => setOpen(false),
    rows: [
      ...COLOR_THEMES,
      { id: customTheme, label: `Custom, ${colorThemeLabel(customTheme)}` },
    ].map(({ id, label }) => ({
      label,
      radio: true,
      checked: id === colorTheme,
      disabled,
      detail: locked(id)
        ? "Preview only · Save with Pro or Founding"
        : undefined,
      run: () => {
        setColorTheme(id);
        setCustomizing(isCustomTheme(id));
        setOpen(false);
      },
    })),
  };
  const choose: Item = {
    label: "Theme",
    detail: colorThemeLabel(colorTheme),
    disclosure: true,
    disabled,
    run: () => setOpen(true),
  };
  // Keep the live outline preview and custom color controls in the WebView.
  const web = preview || (customizing && isCustomTheme(colorTheme));
  const rows: Item[] = web
    ? []
    : [
        choose,
        choice("Mode", theme, setTheme, [
          ["light", "Light"],
          ["dark", "Dark"],
          ["system", "Match system"],
        ]),
        {
          label: "Show AI app icons",
          detail:
            "See which AI app created a bullet. Turn this off to show a sparkle instead.",
          checked: preferences.aiAppIcons,
          disabled: !preferences.ready || saving.aiAppIcons,
          run: () =>
            toggle("aiAppIcons", "AI app icons", !preferences.aiAppIcons),
        },
        {
          label: "Show indent guides",
          detail:
            "Follow the faint lines to see which bullets belong together.",
          checked: preferences.indentGuides,
          disabled: !preferences.ready || saving.indentGuides,
          run: () =>
            toggle("indentGuides", "indent guides", !preferences.indentGuides),
        },
        choice("Text size", textSize, setTextSize, [
          ["small", "Small"],
          ["default", "Default"],
          ["large", "Large"],
        ]),
      ];
  if (!web && membership.state === "error")
    rows.push({
      label: "Try again",
      detail: "Couldn’t load your plan.",
      run: membership.reload,
    });
  const appearance = useSection("Appearance", rows);
  const finish = () => {
    if (preview) endColorThemePreview();
    setCustomizing(false);
  };
  return {
    appearance: web
      ? {
          title: preview ? "Preview" : "Custom theme",
          rows,
          back: true,
          close: () => {
            finish();
            setOpen(true);
          },
          tools: [
            {
              label: preview ? "End preview" : "Done",
              primary: true,
              run: finish,
            },
          ],
        }
      : appearance,
    picker: open ? picker : null,
  };
}

export function editorRows(
  tips: boolean,
  disabled: boolean,
  save: (enabled?: boolean) => void,
): Item[] {
  return [
    {
      label: "Show contextual tips",
      detail: "See occasional hints as you write. Tips disappear as you learn.",
      checked: tips,
      disabled,
      run: () => save(!tips),
    },
    {
      label: "Reset tips",
      detail: "Forget which tips you’ve seen without changing your preference.",
      disabled,
      run: () => save(),
    },
  ];
}

type Plugin = {
  id: EditorFeature;
  anchor: string;
  name: string;
  description: string;
  off: string;
  Options?: () => React.ReactNode;
};
export function pluginRows(
  plugins: Plugin[],
  preferences: Preferences,
  saving: EditorFeature | null,
  toggle: (id: EditorFeature, name: string, next: boolean) => void,
  setOpen: (value: string[]) => void,
  retry: Back,
): Item[] {
  if (!preferences.ready)
    return preferences.error
      ? [
          {
            label: "Retry",
            detail: "Couldn’t load your plugin settings.",
            run: retry,
          },
        ]
      : [{ label: "Loading your plugin settings…", disabled: true }];
  const rows: Item[] = [];
  for (const { id, name, description, off, anchor, Options } of plugins) {
    const checked = preferences[id];
    rows.push({
      label: name,
      detail: checked ? description : `${description} Off. ${off}`,
      checked,
      disabled: saving !== null,
      run: () => toggle(id, name, !checked),
    });
    if (Options)
      rows.push({
        label: `${name} options`,
        disclosure: true,
        run: () => setOpen([anchor]),
      });
  }
  return rows;
}

export function dailyRows(
  preferences: Preferences,
  disabled: boolean,
  save: (run: () => Promise<void>, label: string) => void,
  changeWeek: (week: Preferences["weekStart"]) => void,
): Item[] {
  return [
    {
      ...choice(
        "Week starts on",
        preferences.weekStart,
        changeWeek,
        [
          ["sunday", "Sunday"],
          ["monday", "Monday"],
        ],
        !preferences.ready || preferences.weekStartSaving,
      ),
      detail:
        "Changing this regroups the days in your Daily calendar into new weeks.",
    },
    {
      label: "Start on Today",
      detail:
        "Open today’s note when you launch Dotflowy. If it doesn’t exist, create it.",
      checked: preferences.startOnToday,
      disabled,
      run: () =>
        save(
          () => setDailyToggle("startOnToday", !preferences.startOnToday),
          "Start on Today",
        ),
    },
    {
      label: "Show week strip",
      detail: "Show the days of the week above each daily note.",
      checked: preferences.weekStrip,
      disabled,
      run: () =>
        save(
          () => setDailyToggle("weekStrip", !preferences.weekStrip),
          "the week strip",
        ),
    },
  ];
}

export function embedRows(
  preferences: Preferences,
  revokeFailed: boolean,
  saveConsent: (on: boolean) => void,
): Item[] {
  const rows: Item[] = [
    {
      label: "Load external embeds automatically",
      detail:
        "When Embeds is on, load content from other sites on all your signed-in devices. Those sites may use cookies or track your activity.",
      checked: preferences.externalEmbeds,
      disabled: !preferences.ready || preferences.externalEmbedsSaving,
      run: () => saveConsent(!preferences.externalEmbeds),
    },
  ];
  if (revokeFailed)
    rows.push({
      label: "Try again",
      detail: "Embeds are off here. Other devices may still load them.",
      disabled: preferences.externalEmbedsSaving,
      run: () => saveConsent(false),
    });
  return rows;
}

type Length = Exclude<keyof FocusSettings, "sounds">;
export function focusRows(
  lengths: readonly (readonly [Length, string, number, string | null])[],
  focus: FocusSettings,
  disabled: boolean,
  saving: boolean,
  commit: (key: Length, label: string, max: number, value: number) => void,
  sounds: (on: boolean) => void,
): Item[] {
  const rows: Item[] = lengths.map(([key, label, max, unit]) => ({
    label,
    detail: unit ? `${focus[key]} ${unit}` : String(focus[key]),
    disabled: disabled || saving,
    stepperMax: max,
    input: {
      value: String(focus[key]),
      placeholder: "",
      change: (value) => commit(key, label, max, Number(value)),
    },
  }));
  rows.push({
    label: "Sounds",
    detail:
      "Play a sound when time’s up, a break ends, or you finish a session.",
    checked: focus.sounds,
    disabled: disabled || saving,
    run: () => sounds(!focus.sounds),
  });
  return rows;
}

export function dataRows(
  demo: boolean,
  account: string | undefined,
  importFile: Back,
  download: (url: URL) => Promise<void>,
  storage: Back,
  exportFile: Back,
  copy: Back,
): Item[] {
  const rows: Item[] = [
    {
      header: "Import",
      label: "Choose OPML file…",
      detail:
        "Import an OPML file under a new bullet at the bottom of your outline and leave your existing notes alone.",
      run: importFile,
    },
  ];
  if (!demo)
    rows.push(
      {
        header: "Attachments",
        label: "Manage storage",
        detail:
          "Check usage, restore removed files or delete them permanently.",
        disclosure: true,
        run: storage,
      },
      {
        header: "Export",
        label: "Download ZIP",
        detail:
          "Download your synced outline as Markdown with original files and images as saved in Dotflowy.",
        disabled: !account,
        run: () => {
          if (!account) return;
          const url = new URL(
            `/api/images/export.zip?expectedAccount=${encodeURIComponent(account)}`,
            window.location.href,
          );
          void download(url).catch(() =>
            window.alert("Could not save attachment."),
          );
        },
      },
    );
  rows.push(
    {
      header: demo ? "Export" : undefined,
      label: "Export OPML",
      detail: "Download your entire outline as an OPML file.",
      run: exportFile,
    },
    {
      label: "Copy as Markdown",
      detail:
        "Copy your entire outline as a Markdown list to paste into another app.",
      run: copy,
    },
  );
  return rows;
}
