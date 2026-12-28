// Replace only the lab's view layer. Save handlers, optimistic state, plugin
// definitions, validation and the rich appearance preview stay in their owners.
export function transform(code, path) {
  function replace(anchor, replacement) {
    const next = code.replace(anchor, replacement);
    if (next === code)
      throw new Error(`Missing Settings binding in ${path}: ${anchor}`);
    code = next;
  }
  function callback(pattern) {
    const found = code.match(pattern);
    if (!found)
      throw new Error(`Missing Settings action in ${path}: ${pattern}`);
    return found[1];
  }
  function body(name, view) {
    replace(
      new RegExp(
        `(function ${name}\\(\\) \\{[\\s\\S]*?\\n)  return \\([\\s\\S]*?\\n\\}`,
      ),
      `$1${view}\n}`,
    );
  }

  switch (path) {
    case "src/routes/settings.tsx?lab": {
      // Only the color canvas and live sample need the WebView. Native rows
      // own the other preferences and the navigation bar ends the preview.
      const preview = callback(
        /(\{isCustomTheme\(colorTheme\) && \([\s\S]*?)\n          <\/div>\n          <SettingRow\n            title="Mode"/,
      );
      body(
        "AppearanceSection",
        `  const {appearance,picker} = nativeSettings.useAppearance({membership,preferences,saving,toggle,colorTheme,customTheme,preview,locked,theme,setTheme,textSize,setTextSize});
        useSurface(appearance,15);
        useSurface(picker,18);
        if (appearance.rows.length) return null;
        return <div id="appearance" className="flex flex-col gap-3">${preview}</div>;`,
      );
      replace("onClick={endColorThemePreview}", 'data-native-action="" $&');
      body(
        "EditorSettings",
        `  useSurface(nativeSettings.useSection("Editor",nativeSettings.editorRows(tips,!ready || error || saving,save)),15);
        return null;`,
      );
      body(
        "DataSection",
        `  const [storage,setStorage] = useState(showStorage ? 1 : 0);
        const rows = nativeSettings.dataRows(isDemoBoot(),account,() => openOpmlImport(),url => window.labDownload(url),() => setStorage(n => n+1),exportWholeOutlineOpml,copyWholeOutlineMarkdown);
        useSurface(nativeSettings.useSection("Data",rows),15);
        return storage && !isDemoBoot() ? <ImageStorage key={storage} showStorage /> : null;`,
      );
      const retry = callback(
        /onClick=\{(\(\) => \{\s*void Effect.runPromise\(\s*Effect.tryPromise\(\(\) => retryEditorFeatures\(\)[\s\S]*?\n                \})\}/,
      );
      body(
        "PluginsSection",
        `  const rows = nativeSettings.pluginRows(PLUGINS,preferences,saving,toggle,setOpen,${retry});
        useSurface(nativeSettings.useSection("Plugins",rows),15);
        const Options = PLUGINS.find(plugin => plugin.anchor === open[0])?.Options;
        return Options ? <nativeSettings.BackContext.Provider value={() => setOpen([])}><Options /></nativeSettings.BackContext.Provider> : null;`,
      );
      const week = callback(
        /onChange=\{(\(weekStart\) => \{[\s\S]*?\n          \})\}/,
      );
      body(
        "DailyNotesOptions",
        `  const rows = nativeSettings.dailyRows(preferences,disabled,save,${week});
        useSurface(nativeSettings.useSection("Daily notes options",rows),18);
        return null;`,
      );
      body(
        "ExternalEmbedsOption",
        `  const rows = nativeSettings.embedRows(preferences,revokeFailed,saveConsent);
        useSurface(nativeSettings.useSection("Embeds options",rows),18);
        return null;`,
      );
      break;
    }
    case "src/plugins/focus/settings.tsx": {
      const validate = callback(
        /(const decoded = Schema.decodeUnknownOption[\s\S]*?save\(decoded.value, label.toLowerCase\(\)\);)/,
      ).replace("input.value = String(prefs.focus[key]);", "");
      const sounds = callback(
        /onCheckedChange=\{(\(sounds\) => \{[\s\S]*?\n            \})\}/,
      );
      body(
        "FocusSettings",
        `  const rows = nativeSettings.focusRows(LENGTHS,prefs.focus,disabled,saving,(key,label,max,value) => {${validate}},${sounds});
        useSurface(nativeSettings.useSection("Focus sessions options",rows),18);
        return null;`,
      );
      break;
    }
    default:
      return code;
  }
  return `import {useSurface} from "virtual:lab";
          import * as nativeSettings from "/tools/expo/settings.ts";\n${code}`;
}
