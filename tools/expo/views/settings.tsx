import { useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import { PLUGINS } from "@/components/settings-sections";
import { LENGTHS } from "@/plugins/focus/settings";
import { ImageStorage } from "@/plugins/images/settings";

import { useSurface } from "../panels";
import {
  BackContext,
  dailyRows,
  dataRows,
  editorRows,
  embedRows,
  focusRows,
  pluginRows,
  useAppearance,
  useSection,
} from "../settings";

function AppearanceSettings(p: NativeViews["appearanceSettings"]) {
  const { appearance, picker } = useAppearance(p);
  useSurface(appearance, 15);
  useSurface(picker, 18);
  if (appearance.rows?.length) return null;
  return (
    <div id="appearance" className="flex flex-col gap-3">
      {p.themePreview}
    </div>
  );
}

function EditorSettings(p: NativeViews["editorSettings"]) {
  useSurface(useSection("Editor", editorRows(p.tips, p.disabled, p.save)), 15);
  return null;
}

function PluginsSettings(p: NativeViews["pluginsSettings"]) {
  const rows = pluginRows(
    PLUGINS,
    p.preferences,
    p.saving,
    p.toggle,
    p.setOpen,
    p.retry,
  );
  useSurface(useSection("Plugins", rows), 15);
  const Options = PLUGINS.find(
    (plugin) => plugin.anchor === p.open[0],
  )?.Options;
  return Options ? (
    <BackContext.Provider value={() => p.setOpen([])}>
      <Options />
    </BackContext.Provider>
  ) : null;
}

function DataSettings(p: NativeViews["dataSettings"]) {
  const [storage, setStorage] = useState(p.showStorage ? 1 : 0);
  useSurface(
    useSection(
      "Data",
      dataRows(
        p.demo,
        p.account,
        p.importOpml,
        (url) => window.labDownload(url),
        () => setStorage((n) => n + 1),
        p.exportOpml,
        p.copyMarkdown,
      ),
    ),
    15,
  );
  return storage && !p.demo ? <ImageStorage key={storage} showStorage /> : null;
}

function DailyNotesOptions(p: NativeViews["dailyNotesOptions"]) {
  useSurface(
    useSection(
      "Daily notes options",
      dailyRows(p.preferences, p.disabled, p.save, p.changeWeek),
    ),
    18,
  );
  return null;
}

function EmbedsOptions(p: NativeViews["embedsOptions"]) {
  useSurface(
    useSection(
      "Embeds options",
      embedRows(p.preferences, p.revokeFailed, p.saveConsent),
    ),
    18,
  );
  return null;
}

function FocusSettings(p: NativeViews["focusSettings"]) {
  useSurface(
    useSection(
      "Focus sessions options",
      focusRows(LENGTHS, p.focus, p.disabled, p.saving, p.commit, p.sounds),
    ),
    18,
  );
  return null;
}

export const settingsViews = {
  appearanceSettings: AppearanceSettings,
  editorSettings: EditorSettings,
  pluginsSettings: PluginsSettings,
  dataSettings: DataSettings,
  dailyNotesOptions: DailyNotesOptions,
  embedsOptions: EmbedsOptions,
  focusSettings: FocusSettings,
} satisfies Partial<NativeViewComponents>;
