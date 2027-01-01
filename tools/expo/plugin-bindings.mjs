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
