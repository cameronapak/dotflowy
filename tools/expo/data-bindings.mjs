// Keep state, validation, and writes in the editor. Fail the lab build if an
// insertion point moves rather than quietly dropping a native action.
export function transform(code, path) {
  function replace(anchor, replacement) {
    const next = code.replace(anchor, replacement);
    if (next === code)
      throw new Error(`Missing data binding in ${path}: ${anchor}`);
    code = next;
  }
  function before(anchor, binding) {
    replace(anchor, `${binding}\n  $&`);
  }

  switch (path) {
    case "src/demo/outline.ts":
      replace(
        "This is the real app. Nothing you type is saved.",
        "This demo saves only on this iPhone. Use disposable notes.",
      );
      replace(
        "Tap ⌘ up top, type pancakes, and pick it.",
        "Tap Search, type pancakes, and pick it.",
      );
      replace("The home button brings you back.", "Tap Back to return.");
      replace(
        'key: "external-embeds", enabled: true',
        'key: "external-embeds", enabled: false',
      );
      return code;
    case "src/demo/backend.ts":
      // The lab has its own WebKit container. Keep this demo between launches
      // without changing the web demo's page-lifetime behavior.
      replace("if (!hasWindow()) return false;", "return deviceDemo;");
      before("export function isDemoBoot()", "let deviceDemo = false;");
      replace("  isolateStorage();", "  deviceDemo = true;");
      replace(
        "const seed = demoSeed();",
        `const key = 'dotflowy-device-demo-v1';
        const saved = localStorage.getItem(key);
        const seed = saved === null ? demoSeed() : JSON.parse(saved);`,
      );
      before(
        "let seq = 0;",
        `function persist() {
        try {
          localStorage.setItem(key, JSON.stringify({nodes: [...store.values()],
            kv: Object.fromEntries(Array.from(kv, ([name, rows]) =>
              [name, Array.from(rows, ([key,value]) => ({key,value}))]))}));
        } catch (error) {
          window.alert('This device could not save the demo. Export OPML before closing.');
          throw error;
        }
      }`,
      );
      before("seq += 1;", "persist();");
      replace(
        "return handle(request, url);",
        `const response = await handle(request, url);
        if (url.pathname === '/api/kv' && request.method !== 'GET' && response.ok) persist();
        return response;`,
      );
      replace(
        "url.origin !== window.location.origin",
        'url.protocol !== "file:"',
      );
      replace(
        'new URL(this.url).pathname !== "/api/sync"',
        '!this.url.split("?")[0].endsWith("/api/sync")',
      );
      return code;
    case "src/plugins/images/file-row.tsx":
      // Let the label grow instead of measuring and eliding it at two lines.
      replace(
        /function FileName\([\s\S]*?\n\}/,
        `function FileName({label}) {
          return <span dir="auto" className="block min-w-0 text-(length:--reading-font-size) leading-(--reading-line-box) wrap-anywhere whitespace-normal @sm:flex-1">{label}</span>;
        }`,
      );
      replace('className="group/file flex', 'data-lab-file="" $&');
      // FileRow owns the draft even when the same attachment occurs twice.
      // Don't focus a second keyboard behind the native name field.
      replace(
        /input\.current\?\.focus\(\{ preventScroll: true \}\);\s*input\.current\?\.select\(\);/,
        "",
      );
      replace("input.current?.focus();", "");
      replace(
        /<ResponsiveMenu title=\{filename\}>[\s\S]*?<\/ResponsiveMenu>/,
        `
        <Button ref={menu} variant="ghost" size="icon-lg" appearance="muted"
          className={iconSize} aria-label={"File actions for " + filename}
          aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
          <MoreIcon />
        </Button>`,
      );
      before(
        "const icon = (",
        `
        const [menuOpen, setMenuOpen] = useState(false);
        useSurface(menuOpen ? dataPanel.fileMenu(filename, download, locked,
          () => setMenuOpen(false), () => setEditing(true), remove) : null, 70);
        useSurface(editing && !locked ? dataPanel.rename(draft ?? base, extension, error,
          value => { setDraft(value); setError(undefined); }, save, finish) : null, 70);`,
      );
      break;
    case "src/plugins/images/file-viewer.tsx":
      before(
        "return (\n    <Dialog\n      open",
        `useSurface({title: label, rows: [], close: onClose,
        tools: download.failed ? [] : [dataPanel.downloadAction(download)]}, 70);`,
      );
      replace('aria-label="Close"', 'data-native-action="" aria-label="Close"');
      // The existing image transform tags the download button.
      break;
    case "src/plugins/images/settings.tsx":
      code =
        `import { PrivateImage } from "/tools/expo/PrivateImage";\n` + code;
      replace(/<img\b/g, "<PrivateImage");
      replace(
        /function purge\(name: string, filename\?: string\) \{\s*if \(\s*!window\.confirm\([\s\S]*?return;/,
        `async function purge(name: string, filename?: string) {
          if (!(await window.labDelete(filename ?? "this image"))) return;`,
      );
      before(
        "return (\n    <>\n      <Button",
        `
        const [previews, setPreviews] = useState<Record<string, string>>({});
        const [selected, select] = useState<string>();
        useEffect(() => { if (!open) setPreviews({}); }, [open]);
        useEffect(() => {
          if (selected && (!open || actions[selected] === "done" || !usage?.removed.some(file => file.name === selected))) select(undefined);
        }, [open, selected, actions, usage]);
        useSurface(open ? dataPanel.storage({usage, notice, load, actions, previews, selected, select,
          warn, full, free: usage?.limit === FREE_STORAGE_BYTES, amount, relativeTime,
          recover, purge, refresh, close: () => setOpen(false),
          download: (name, filename) => window.labDownload({href: window.labServices + "/api/images/" + name + "?download", download: filename})
            .catch(() => window.alert("Could not save attachment.")),
        }) : null, 60);`,
      );
      before(
        'loading="lazy"',
        `onLoad={event => {
        const preview = dataPanel.thumbnail(event.currentTarget);
        if (preview) setPreviews(prev => ({...prev, [name]: preview}));
      }}`,
      );
      break;
    case "src/components/history-restore.tsx":
      before(
        'return (\n    <Dialog open={stage.kind === "restoring"}',
        `
        useSurface(stage.kind === "restoring" ? dataPanel.progress(stage.label + "…",
          "Applying changes", stage.applied, stage.total, stage.total.toLocaleString() + " changes") : null, 60);`,
      );
      break;
    case "src/components/version-history.tsx":
      before(
        "return (\n    <RecoveryDialog",
        `
        useSurface(dataPanel.versions({restoring, problem, readOnly, locked, restore, close,
          current: review?.page.currentText, earlier: version?.text,
          choices: review?.versions.map((choice, i) => ({
            header: i === 0 ? "Versions" : undefined,
            label: [changeLabel(choice), relativeTime(choice.recordedAt)].join(" · "),
            detail: excerpt(choice.text), radio: true, checked: i === selected,
            run: () => setView({kind: "ready", review, selected: i}),
          })),
          older: review?.page.nextCursor ? () => setView({kind: "loading", previous: review}) : undefined,
          refresh: () => setView({kind: "loading"}),
        }), 60);`,
      );
      break;
    case "src/components/recovery-drafts.tsx":
      replace("navigator.clipboard.writeText", "window.labCopy");
      before(
        "return (\n    <RecoveryDialog busy={busy} close={close}>",
        `
        useSurface({title: "Offline changes", close: busy ? undefined : close,
          rows: [dataPanel.note("These changes couldn’t sync. They’re still on this device. Keep the current version to discard a change, or review it later."),
            ...rows.flatMap(({receiptId, action}) => [
              dataPanel.note(label(action.nodeId)), dataPanel.note(describeAction(action)),
              ...failedId === receiptId ? [dataPanel.note("Couldn’t dismiss this change. Try again.")] : [],
              {label: "Keep current version", destructive: true, disabled: busy, run: () => dismiss(receiptId)},
            ]),
            {label: "Review later", disabled: busy, run: close},
          ]}, 60);`,
      );
      before(
        "if (!drafts.length)",
        `useSurface(dataPanel.recovery({drafts, offline: !!offlineUser, ready, busy, error,
        resolve, copy, close: () => setDrafts([])}), 60);`,
      );
      break;
    case "src/components/delete-confirm-dialog.tsx":
      before(
        'const open = stage.kind !== "closed";',
        `useSurface(dataPanel.deletion(stage, () => setStage({kind: "closed"}), onConfirm), 60);`,
      );
      break;
    case "src/components/opml-import-dialog.tsx":
      // The history owner checks the scope after draining pending writes. A
      // newer edit (even another import) must never become this button's target.
      replace(
        'import { capture } from "../data/history";',
        `import { runHistoryRestore, useHistoryState } from "./history-restore";
        $&`,
      );
      replace('{ label: "import" }', '{ label: "import", scope: containerId }');
      before(
        'const open = stage.kind !== "closed";',
        `const history = useHistoryState();
        useSurface(dataPanel.opml(stage, disclosureLines, () => setStage({kind: "closed"}),
        onConfirm, nodeId => navigate({to: "/$nodeId", params: {nodeId}}),
        history.canUndo && history.undoLabel === "Undo import" ? async nodeId => {
          const restored = await runHistoryRestore("undo", null, () => {}, nodeId);
          if (!restored) window.alert("Couldn’t undo the import. Check your outline before trying again.");
        } : undefined), 60);`,
      );
      break;
    case "src/plugins/embeds/permission.tsx":
      before(
        "return (\n    <Dialog\n      open",
        `
        const saving = prefs.externalEmbedsSaving;
        useSurface({title: "Allow external embeds?", close: saving ? undefined : onClose,
          rows: [dataPanel.note("Embeds will load automatically across your account, on all your devices. Providers receive requests and may use cookies or tracking. You can turn this off in Settings."),
            ...error ? [dataPanel.note("Couldn’t save permission. Embeds remain off here. Try again.")] : [],
            {label: "Not now", disabled: saving, run: onClose},
            {label: saving ? "Saving permission…" : "Allow embeds", disabled: saving, run: () => {
              setError(false);
              void setExternalEmbeds(true).then(onClose, () => setError(true));
            }},
          ]}, 60);`,
      );
      break;
    case "src/components/backlinks.tsx":
      before(
        "return (\n    <Dialog open onOpenChange=",
        `
        useSurface({title: referrers.length + (referrers.length === 1 ? " backlink" : " backlinks"), close: onClose,
          rows: [dataPanel.note("Nodes whose text links here or mentions this date."), ...referrers.map(referrer => ({
            label: flattenNodeText(index, referrer.text).trim() || "Untitled",
            detail: crumbsFor(index, referrer.id).join(" › ") || "Home",
            disclosure: true, run: () => goTo(referrer),
          }))]}, 60);`,
      );
      break;
    case "src/components/mirror-places.tsx":
      before("  buildTrail,", "  parentKeyOf,");
      before(
        "return (\n    <Dialog open={open}",
        `
        const ids = mirrors.map(p => p.node.id);
        const key = editable && ids.length > 1 ? JSON.stringify(ids) : null;
        const [confirming, setConfirming] = useState<string | null>(null);
        useEffect(() => { setConfirming(null); }, [key]);
        const cancel = () => setConfirming(null);
        const sameParent = places.every(({node}) => parentKeyOf(node) === parentKeyOf(places[0].node));
        const destinations = places.map(({node, isSource}, i) => {
          const crumbs = crumbsFor(index, node.id);
          const parent = crumbs.pop() ?? "Home";
          const position = index.childrenByParent.get(parentKeyOf(node))?.indexOf(node.id) ?? -1;
          const role = isSource ? "Source" : "Mirror " + i;
          return {
            label: role + (node.id === instanceId ? " · You’re here" : ""),
            detail: [parent + (position < 0 ? "" : " · Bullet " + (position + 1)), sameParent ? "" : crumbs.join(" › ")].filter(Boolean).join("\\n"),
            choices: editable && !isSource ? [{label: "Unsync mirror " + i, run: () => unsync([node.id])}] : undefined,
          };
        });
        useSurface(open ? {title, close: onClose,
          rows: [...places.map((place, i) => ({...destinations[i],
            header: i === 0 ? "Appears in " + places.length + " places" : undefined,
            disclosure: true, run: () => goToPlace(place)})),
          ...key ? [{label: "Unsync all…", run: () => setConfirming(key)}] : [],
          ...editable ? [dataPanel.note("Unsynced copies keep their content, but edits no longer sync.")] : []],
        } : null, 60);
        useSurface(key && confirming === key ? {title: "Unsync " + ids.length + " mirrors?", close: cancel,
          rows: [dataPanel.note("Every copy stays in place, but edits will no longer sync between them. Mirrors inside these copies stay linked."),
            {label: "Cancel", run: cancel}, {label: "Unsync all", run: () => {cancel(); unsync(ids);}}]} : null, 70);`,
      );
      break;
    default:
      return code;
  }
  return `import { useSurface } from "virtual:lab";
import * as dataPanel from "/tools/expo/data-panels";
${code}`;
}
