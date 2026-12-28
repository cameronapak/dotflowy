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
    case "src/components/selection-mode.tsx":
      // A swipe already targets a visible row. Only reveal the text when
      // extending to another row, not its entire stack of attachments.
      replace(
        "const focusId = getSelectionState()?.focusId;",
        "$&\n    const previousFocus = focusText.current;",
      );
      replace(
        'row?.scrollIntoView({ block: "nearest" });',
        `if (!coarse) row?.scrollIntoView({ block: "nearest" });
        else if (previousFocus && previousFocus !== focusText.current)
          focusText.current?.scrollIntoView({ block: "nearest" });`,
      );
      replace(
        "if (coarse) return <SelectionTouchDock items={items} onSelect={onSelect} />;",
        `if(coarse)return <NativeSelection ids={rootIds} items={items} choose={onSelect}/>;`,
      );
      code += `\nfunction NativeSelection({ids,items,choose}){
        const count=countSubtreeNodes(useTreeIndex(),ids);
        useLabChrome({selection:JSON.stringify(ids),count:count+' selected',buttons:[...items.map(({id,label},i)=>({id,label:label.replace(/\\bnode(s?)\\b/g,'bullet$1'),run:()=>choose(i)})),{id:'done',label:'Done',run:clearSelection}]});
        return <span hidden data-lab-selection/>;
      }`;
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
    case "src/components/typing-suggestions.tsx":
      replace(
        "const present = useIsPresent();",
        "$&\n  useLabChrome({blocked:present});",
      );
      break;
    case "src/components/node-actions-menu.tsx":
      replace(
        "if (!request) return null;",
        `useLabSurface(request && open ? {title:'Bullet actions',close:()=>setOpen(false),
        rows:buildNodeActions(request.key,getTreeIndex(),getNodeActionBridge()).map(action=>({label:action.label,destructive:action.id===DELETE_ID,run:()=>{choose(action);setOpen(false)}}))}:null,55);\n  $&`,
      );
      break;
    case "src/components/header-more-menu.tsx":
      replace("checked={spotlight}", "labCloseOnChange checked={spotlight}");
      replace(
        "checked={action.checked}",
        "labCloseOnChange checked={action.checked}",
      );
      // ViewMenuItems owns the ordering. Checked plugin toggles (Scribble)
      // belong with View; mark Start only when a launch action is available.
      replace(
        "<DropdownMenuItem onAfterClose={openFilterInput}>",
        '<DropdownMenuItem labHeader="Page" onAfterClose={openFilterInput}>',
      );
      replace(
        "<DropdownMenuItem onClick={() => setViewCollapsed(getViewRootId(), true)}>",
        '<DropdownMenuItem labHeader="View" onClick={() => setViewCollapsed(getViewRootId(), true)}>',
      );
      replace(
        "const { globalActions } = usePluginChrome();",
        `$&\n  let firstLaunch = true;`,
      );
      replace(
        "return action.checked === undefined ? (",
        `const launch = action.checked === undefined;
        const header = launch && firstLaunch ? 'Start' : undefined;
        if (launch) firstLaunch = false;
        $&`,
      );
      replace(
        "<DropdownMenuItem\n            key={action.id}",
        "$& labHeader={header}",
      );
      break;
    case "src/components/ui/responsive-menu.tsx":
      replace("function ResponsiveMenuItem({", "$& labHeader,");
      replace(
        "function ResponsiveMenuCheckboxItem({",
        "$& disabled,labCloseOnChange,",
      );
      replace(
        "const pending = useRef",
        `const menuId=labId();
      useLabSurface(mobile&&open?{title,menuId,close:()=>setOpen(false)}:null,55);
      $&`,
      );
      replace("close: (action) => {", "menuId, close: (action) => {");
      replace(
        "const mobile = useContext(MobileMenu);\n  return mobile ? (\n    <button",
        `const mobile = useContext(MobileMenu);
      useLabChrome(mobile ? {menu:{id:mobile.menuId,item:{header:labHeader,label:labText(children),disabled:props.disabled,destructive:variant==='destructive',run:()=>{mobile.close(onAfterClose);onClick?.()}}}}:null);
      return mobile ? (\n    <button`,
      );
      replace(
        "return useContext(MobileMenu) ? (\n    <button",
        `const mobile=useContext(MobileMenu);
      useLabChrome(mobile?{menu:{id:mobile.menuId,item:{label:labText(children),checked,disabled,run:()=>{
        const change=()=>onCheckedChange?.(!checked);
        if(labCloseOnChange) {
          mobile.returnToEditor.current = true;
          mobile.close(change);
        } else change();
      }}}}:null);
      return mobile ? (\n    <button`,
      );
      replace(
        "const group = useContext(MobileRadioGroup);",
        `$&\n  useLabChrome(mobile&&group?{menu:{id:mobile.menuId,item:{label:ariaLabel||labText(children),checked:group.value===value,run:()=>{mobile.close();group.onValueChange(value)}}}}:null);`,
      );
      break;
    case "src/components/ui/menu-sheet-content.tsx":
      replace(
        "const popup = useRef",
        `useLabSurface(open?{title,close:()=>setOpen?.(false)}:null,19);\n  $&`,
      );
      replace("<DrawerContent", '<DrawerContent data-native-panel=""');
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
        /const xhr = new XMLHttpRequest\(\);[\s\S]*?xhr.send\(check \? null : item.payload\);/,
        `const controller = new AbortController();
        item.request = controller;
        const headers = new Headers();
        if (!check) {
          headers.set("x-dotflowy-upload-id", item.uploadId);
          if (!isImage(item.file)) headers.set("x-dotflowy-filename", encodeURIComponent(cleanFileName(item.file.name)));
        }
        fetch(check ? \`/api/images?attemptId=\${item.uploadId}\` : "/api/images", {
          method: check ? "GET" : "POST", headers, body: check ? undefined : item.payload,
          signal: AbortSignal.any([signal,controller.signal,AbortSignal.timeout(60000)])
        }).then(async response => ({status:response.status, body:await response.json().catch(()=>null)})).then(resolve,reject);`,
      );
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
    case "src/components/opml-import-dialog.tsx":
      replace(/const inputRef = useRef<HTMLInputElement>\(null\);/, "");
      replace(
        /setOpmlImportOpener\(\(\) => inputRef[^;]+;/,
        `setOpmlImportOpener(()=>window.labPick(false,false).then(([file])=>onFile(file)).catch(()=>window.alert('Could not open OPML. Choose a file up to 25 MB.')));`,
      );
      replace(
        /const onFile = async [\s\S]*?if \(!file\) return;/,
        `const onFile=async(file?:File)=>{ if(!file)return;`,
      );
      replace(/<input\s+ref=\{inputRef\}[\s\S]*?\/>/, "");
      break;
    default:
      return code;
  }
  return (
    `import {useId as labId} from 'react';import {useSurface as useLabSurface,useChrome as useLabChrome,text as labText,notifyFocus} from 'virtual:lab';\n` +
    code
  );
}
