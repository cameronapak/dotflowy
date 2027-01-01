// Bind committed React owners, not their rendered buttons. A missing anchor
// must stop the lab build before a control disappears on a phone.
export function transform(code, path) {
  function replace(anchor, value) {
    const next = code.replace(anchor, value);
    if (next === code)
      throw new Error(`Missing control binding in ${path}: ${anchor}`);
    code = next;
  }
  switch (path) {
    case "src/components/OutlineRow.tsx":
      replace(
        'import { clearSelection } from "../data/selection-state";',
        `import { clearSelection, getSelectionState, selectSpan, useIsSelectionActive } from "../data/selection-state";
        import { unselectRow } from "./selection-mode";`,
      );
      replace(
        "const selectionFill = useSelectionFill(rowKey);",
        "$&\n  const selecting = useIsSelectionActive();",
      );
      replace(
        'aria-label={label || "Empty bullet"}',
        'aria-label={(label || "Empty bullet") + (selectionFill ? ", selected" : "")}',
      );
      replace(
        'className="bullet touch-hitbox"',
        "$& aria-pressed={selecting ? !!selectionFill : undefined}",
      );
      replace(
        'ordinal === undefined ? "Zoom in"',
        'selecting ? (label || "Empty bullet") : $&',
      );
      // Assistive activation can dispatch click without the touchend that
      // normally selects a row. Use the same operations as the circle.
      replace(
        "onClick={() => commands.onBulletClick(content.id)}",
        `onClick={() => {
          const selection = getSelectionState();
          if (!selection) commands.onBulletClick(content.id);
          else if (selectionFill) unselectRow(rowKey);
          else selectSpan(selection.anchorId, rowKey);
        }}`,
      );
      break;
    case "src/components/MobileActionsBar.tsx":
      // A handled paste can update the bullet without a browser input event.
      for (const method of ["addEventListener", "removeEventListener"]) {
        replace(
          `document.${method}("input", schedule);`,
          `$&\n    document.${method}("paste", schedule, true);`,
        );
      }
      replace("function BarButton({", "function BarButton({ actionId,");
      replace(
        "const moved = useRef(false);",
        `$&\n  useLabChrome({buttons:[{id:actionId,label,disabled,pressed:active,run:onRun}]});`,
      );
      replace("label={btn.label}", "actionId={btn.key} label={btn.label}");
      code = code.replaceAll(
        /onRun=\{actions\.(\w+)\}/g,
        'actionId="$1" onRun={actions.$1}',
      );
      replace(
        "restoreSelection(pressSnapshot.current);",
        "restoreSelection(snapshotSelection());",
      );
      replace(
        "if (!coarse || !editing) return null;",
        `useLabChrome(editing ? {keyboard:{current:findFocusedId,dismiss:()=>document.activeElement?.blur()}} : null);\n  $&`,
      );
      replace(
        "data-mobile-bar\n",
        'data-mobile-bar data-native-bar="" aria-hidden="true"\n',
      );
      replace(
        "const active = document.activeElement;",
        `notifyFocus();\n      $&`,
      );
      break;
    case "src/components/quick-add.tsx":
      replace("<DrawerContent", '<DrawerContent data-native-panel=""');
      break;
    case "src/components/slash-menu.tsx":
      // Unlike typed '/', the toolbar has no query in the source to strip.
      // Keep its sheet independent of the row's blur-dismissed suggestions.
      code =
        `import {useCallback, useRef as useCommandRef} from 'react';
        import {getSelectionRange, setSelectionOffsets} from './inline-code';\n` +
        code;
      code += `
      export function useNativeCommands(getCtx) {
        const {commandSpecs} = usePluginChrome();
        const [target, setTarget] = useState(null);
        const pending = useCommandRef(null);
        useLabChrome({resumeEditing: () => {
          const run = pending.current;
          pending.current = null;
          run?.();
        }});
        const finish = (item?) => {
          setTarget(null);
          // Let UIKit finish dismissing before WebKit summons the keyboard.
          pending.current = () => {
            const {el, key, id, range} = target;
            if (!el.isConnected || el.dataset.historyKey !== key || el.dataset.historyNodeId !== id) return;
            const node = getLiveNode(id);
            if (!node) return;
            el.focus({preventScroll:true});
            setSelectionOffsets(el, range.start, range.end, range.backward);
            if (item && item.available(node, getCtx())) item.run(id, getCtx(), key);
          };
        };
        const sections = {Insert: [], 'Turn into': [], Format: [], Actions: []};
        if (target) for (const item of filterCommands(target.node, '', commandSpecs, getCtx())) {
          const id = item.id;
          const section = id.startsWith('insert-') || ['link','file','image'].includes(id) ? 'Insert'
            : ['todo','bullet','paragraph','numbered'].includes(id) ? 'Turn into'
            : item.caretScoped ? 'Format' : 'Actions';
          const rows = sections[section];
          rows.push({header: rows.length ? undefined : section, label:item.label,
            detail: id === 'spoiler' ? 'Hidden from readers and redacted from AI' : section === 'Actions' ? item.description : undefined,
            destructive:id==='delete', run:()=>finish(item)});
        }
        useLabSurface(target ? {
          title:'Commands', close:()=>finish(),
          rows:Object.values(sections).flat()
        } : null, 55);
        return useCallback(el => {
          const {historyNodeId:id, historyKey:key} = el.dataset;
          const node = getLiveNode(id);
          const range = getSelectionRange(el);
          if (node && range) setTarget({el, key, id, node, range});
        }, []);
      }`;
      break;
    case "src/components/OutlineEditor.tsx":
      replace(
        "import { useSlashMenu }",
        "import { useSlashMenu, useNativeCommands }",
      );
      replace(
        "return useMemo<MobileBarActions>(() => {",
        "const openCommands = useNativeCommands(getCtx);\n  $&",
      );
      replace(
        "[refs, findFocusedId, pendingFocus, commands, getCtx]",
        "[refs, findFocusedId, pendingFocus, commands, getCtx, openCommands]",
      );
      replace(
        /\/\/ Simulate the "\/" keystroke[\s\S]*?insertSlash: \(\) => \{[\s\S]*?\n      \},/,
        `insertSlash: () => {
        const el = focusedEl();
        if (el) openCommands(el);
      },`,
      );
      replace(
        "const [panelNode, setPanelNode] = useState<ReactNode>(null);",
        `$&\n  useLabSurface(panelNode?{title:'Details',close:()=>setPanelNode(null)}:null,25);`,
      );
      replace(
        '<SheetContent side="right">',
        '<SheetContent data-native-panel="" side="right">',
      );
      break;
    case "src/plugins/images/upload.tsx":
      replace("`${progress}%`", '"Uploading…"');
      replace(
        /<MenuSheetContent\s+title="Attach file"[\s\S]*?<\/MenuSheetContent>/,
        `<NativeAttachment pick={pick} close={()=>ctx.openOverlay(null)}/>`,
      );
      code += `\nfunction NativeAttachment({pick,close}){useLabSurface({title:'Attach file',close,rows:[{label:'Image',run:()=>pick(true)},{label:'Choose files',run:()=>pick(false)}]},80);return null}`;
      break;
    case "src/plugins/images/file-viewer.tsx":
      replace(
        /const link = document.createElement[\s\S]*?\n\}/,
        `const href=URL.createObjectURL(blob);
        window.labDownload({href,download:name}).catch(()=>window.alert('Could not save attachment.')).finally(()=>URL.revokeObjectURL(href));\n}`,
      );
      replace(
        /if \(!navigator.pdfViewerEnabled\)\s+return yield\* Effect.fail\("unsupported" as const\);/,
        "",
      );
      replace(
        'return state.phase !== "viewing" ?',
        `useLabChrome(state.phase==='viewing'?{preview:{url:state.url,failed:()=>setState({phase:'failed'})}}:null);\n  $&`,
      );
      replace(
        /<iframe\s+className="min-h-0 w-full flex-1 rounded-xl"[\s\S]*?\/>/,
        "null",
      );
      replace("<DialogContent", '<DialogContent data-native-panel=""');
      replace(
        "onClick={download.progress ?",
        'data-native-action="" onClick={download.progress ?',
      );
      break;
    default:
      return code;
  }
  return (
    `import {useId as labId} from 'react';import {useSurface as useLabSurface,useChrome as useLabChrome,text as labText,notifyFocus} from 'virtual:lab';\n` +
    code
  );
}
