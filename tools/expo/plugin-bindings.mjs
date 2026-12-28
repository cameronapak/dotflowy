// Expo-only bindings. Fail the build rather than silently losing an action
// when a plugin moves its state or changes the handler we share with it.
export function transform(code, path) {
  function replace(anchor, replacement) {
    const next = code.replace(anchor, replacement);
    if (next === code)
      throw new Error(`Missing plugin binding in ${path}: ${anchor}`);
    code = next;
  }

  // Share the real submit path (including validation, deferred link edits,
  // sound unlock and image collapse). Only the form event needs cancelling.
  function form(anchor, registration) {
    let body;
    replace(
      /^( +)onSubmit=\{\((\w+)\) => \{\s*\2\.preventDefault\(\);([\s\S]*?)\n\1\}\}/m,
      (_, indent, event, handler) => {
        body = handler;
        return `${indent}onSubmit={e => { e.preventDefault(); submitNative(); }}`;
      },
    );
    replace(
      anchor,
      (match) =>
        `const submitNative = () => {${body}\n};\n${registration}\n${match}`,
    );
  }

  switch (path) {
    case "src/plugins/focus/picker.tsx":
      form(
        "return (\n    <Dialog",
        `useSurface(plugin.picker({
        title: flattenInline(redactSpoilers(node?.text ?? "Untitled")),
        replacing: current && current.phase !== "reflect" ? flattenInline(redactSpoilers(oldNode?.text ?? "Untitled")) : undefined,
        choice: isCustom ? "custom" : choice, setChoice, custom, setCustom,
        sound, setSound, sounds: SOUNDS, settings: prefs.focus,
        disabled: !valid || !node || !prefs.ready, submit: submitNative, close: () => ctx.openOverlay(null),
      }), 60);`,
      );
      break;

    case "src/plugins/focus/ui.tsx": {
      code =
        `import {useAmbience, SOUNDS, playAmbience, pauseAmbience, toggleAmbience, setAmbienceVolume} from "./ambience";\n` +
        code;
      // Lift the inline session updates, especially the paused overtime rule,
      // rather than maintaining a second copy of the timer logic here.
      const updates = new Map();
      replace(
        /onClick=\{(\(\) =>\s+updateSession\(\(current\) =>[\s\S]*?\n +\))\s*\}/g,
        (_, handler) => {
          const action = handler.includes("session.id")
            ? "skipReflection"
            : handler.includes("nextRound")
              ? "startRound"
              : handler.includes("deadline")
                ? "extendSession"
                : handler.includes("togglePause")
                  ? "pauseSession"
                  : null;
          if (!action || updates.has(action))
            throw new Error(`Unexpected focus action: ${handler}`);
          updates.set(action, handler);
          return `onClick={${action}}`;
        },
      );
      function lift(name) {
        const handler = updates.get(name);
        if (!handler) throw new Error(`Missing focus action: ${name}`);
        return `const ${name} = ${handler};`;
      }
      replace(
        "return (\n    <form",
        `${lift("skipReflection")}
        useSurface(card ? null : plugin.reflection(text, setText, saving, save, skipReflection), 60);
        $&`,
      );
      replace(
        "  if (!session)\n",
        `
        ${lift("startRound")}
        ${lift("extendSession")}
        ${lift("pauseSession")}
        const ambience = useAmbience();
        const [soundOpen, setSoundOpen] = useState(false);
        useEffect(() => setSoundOpen(false), [session?.id, session?.phase]);
        useSurface(!card && session?.phase === "focus" && soundOpen
          ? plugin.soundPanel(SOUNDS, ambience, id => id === "off" ? pauseAmbience() : playAmbience(id),
            setAmbienceVolume, () => setSoundOpen(false)) : null, 70);
        const timeLeft = session ? remaining(session, now) : 0;
        useChrome(!card && session && session.phase !== "reflect" ? {bands: [plugin.focusBand(session, {
          timer: timer(timeLeft), up: session.phase === "focus" && timeLeft <= 0,
          task: !!node?.isTask && node.kind === null, title: display(node?.text), go: returnToFocus,
          done: () => endSession(true), end: () => endSession(false),
          pause: pauseSession, extend: extendSession, next: startRound,
          sound: SOUNDS.find(s => s.id === ambience.sound)!.label, playing: ambience.on,
          toggle: toggleAmbience, choose: () => setSoundOpen(true),
        })]} : null);
        $&`,
      );
      break;
    }

    case "src/plugins/presentation/index.tsx":
      replace(
        "return (\n    <ResponsivePopover",
        `useSurface(open ? {
        title: "Presentation settings", close: () => onOpenChange(false),
        rows: displayOptions.map(([key, label, detail]) => ({
          label, detail, checked: display[key], run: () => setDisplay(key, !display[key])
        }))
      } : null, 70);
      $&`,
      );
      replace(
        "return (\n    <Dialog",
        `useSurface({
        title: display.progress ? "Slide " + (at + 1) + " of " + steps.length : "Slides",
        rows: [], close, tools: [
          {label: "Settings", run: () => setSettingsOpen(true)},
          {label: "Previous", disabled: !at, run: previous},
          {label: last ? detour ? "Return" : "Finish" : into ? "Zoom in" : out ? "Zoom out" : "Next",
            run: last && !detour ? close : advance},
        ],
      }, 30);
      $&`,
      );
      // Keep the decorated slide heading, not a duplicate navigation title.
      replace("<DialogContent\n", '<DialogContent data-native-panel=""\n');
      replace(
        '<div className="presentation-toolbar',
        '<style>{"[data-native-panel]:has([data-presentation]){background:var(--background)!important}[data-presentation] [data-slot=dialog-title].zoomed-title{display:flex!important}"}</style>\n<div data-native-action="" className="presentation-toolbar',
      );
      replace('data-presentation=""', "$& style={{gridRow: 2}}");
      replace(
        '<div className="flex items-center gap-2 px-4 pb-',
        '<div data-native-action="" className="flex items-center gap-2 px-4 pb-',
      );
      break;

    case "src/plugins/images/index.tsx":
      code = `import {createPortal} from "react-dom";\n` + code;
      replace("inert={!expanded}", 'data-native-image-controls="" $&');
      // Keep the underlying outline still. The viewer, not the inline row,
      // expands and remains mounted while the native panels change.
      replace(
        /  useEffect\(\(\) => \{\n    const row = container.current;[\s\S]*?\}, \[expanded\]\);/,
        "",
      );
      replace("expanded || failed", "failed");
      replace('if (editor === "resize") collapse();', "");
      form(
        "return (\n    <div\n      ref={container}",
        `
        useSurface(expanded ? {
          title: "Image viewer", rows: [], close: collapse, tools: [
            {label: "Share", detail: alt || (/^[a-f0-9-]{36}[.]/i.test(name) ? "" : name), run: () => window.labDownload({href: src + "?download", download: name})
              .catch(() => toast.error("Could not share image."))},
            ...(edit ? [
              {group: "menu", label: thumbnail ? "Show inline" : "Show thumbnail", run: () => { save(alt, thumbnail ? "60%" : "thumbnail"); collapse(); }},
              {group: "menu", label: "Edit alt text", run: () => startEdit("alt")},
              {group: "menu", label: "Resize", run: () => startEdit("resize")},
              {group: "menu", label: "Remove", destructive: true, run: () => { if (container.current) onRemove(container.current); }},
            ] : []),
          ]
        } : null, 55);
        useSurface(editor && edit ? plugin.imageEditor(editor, description, setDescription, size, setSize,
          submitNative, () => setEditor(null)) : null, 70);`,
      );
      // A web dialog would cover the preview and steal keyboard focus from UIKit.
      replace(
        /\{editor && edit && \(\s*<Dialog\b[\s\S]*?<\/Dialog>\s*\)\}/,
        `{expanded && createPortal(
          <div className="fixed inset-0 bg-background touch-none" style={{zIndex: 100}}>
            <PrivateImage src={src} alt={alt || label} draggable={false} className="size-full object-contain"
              style={{transform: editor === "resize" ? "scale(" + Number(size) / 100 + ")" : undefined}} />
          </div>, document.body
        )}`,
      );
      code =
        `import { PrivateImage } from "/tools/expo/PrivateImage";\n` + code;
      replace(/<img\b/g, "<PrivateImage");
      break;

    case "src/plugins/links/link-edit-popover.tsx":
      // The native URL field owns keyboard focus during creation.
      replace(/\{\.\.\.focusProps\("(?:url|label)"\)\}/g, "");
      form(
        "const form = (",
        `useSurface(sheetOpen ? plugin.link({
        url, setUrl, label, setLabel, display, setDisplay, focus, showChoices, supportsEmbed, canEmbed, mirrorCount,
        disabled: !url.trim() || (display === "embed" && ((!prefs.embeds && initialDisplay !== "embed") || !supportsEmbed)),
        close, submit: submitNative,
      }) : null, 70);`,
      );
      break;

    case "src/plugins/links/node-paste-choice.tsx": {
      let mirror;
      replace(
        /onClick=\{(\(\) => \{\s*ctx\.mutations\.onReplaceWithMirror[\s\S]*?\})\}/,
        (_, handler) => {
          mirror = handler;
          return "onClick={replaceMirror}";
        },
      );
      replace(
        "return (\n    <DropdownMenu",
        `const replaceMirror = ${mirror};
          useSurface({title: "Paste as", close, rows: [
            {label: "Link to node", run: close},
            {label: "Mirror node", disabled: !!reason || !isMirrorsEnabled(), detail: reason ?? undefined, run: replaceMirror},
          ]}, 60);
          $&`,
      );
      break;
    }

    case "src/plugins/embeds/index.tsx":
      replace(
        "return (\n    <DropdownMenuContent",
        `useSurface(onDone
        ? plugin.paste(current, !!embedResource(url), mirrorCount, choose, onDone) : null, 60);
        $&`,
      );
      break;

    case "src/plugins/provenance/index.tsx":
      replace(
        "const { origin } = node;\n  if (!origin) return null;",
        'const origin = node.origin ?? "";',
      );
      replace(
        "const mark = markFor(origin, aiAppIcons);",
        `
        const close = () => setOpen(false);
        useSurface(open && origin ? {title: label, close, rows: [
          ...(source?.url ? [{
            label: native ? "Open in " + service : service === "Gmail" ? "Open email in Gmail"
              : service === "Web" ? "Open " + new URL(source.url).host : "Open original conversation",
            run: () => { close(); window.open(source.url, "_blank", "noopener,noreferrer"); },
          }] : []),
          {label: dual ? "By " + origin : findLabel, run: () => find(creatorQuery)},
          ...(dual ? [{label: "From " + service, run: () => find("source:" + service.toLowerCase())}] : []),
        ]} : null, 60);
        if (!origin) return null;
        $&`,
      );
      break;

    default:
      return code;
  }
  return (
    `import {useSurface, useChrome} from "virtual:lab";
    import * as plugin from "../../../tools/expo/plugin-panels";\n` + code
  );
}
