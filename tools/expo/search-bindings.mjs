const owners = {
  "src/components/quick-add.tsx": capture,
};

export function transform(code, path) {
  if (!Object.hasOwn(owners, path)) return code;
  function replace(anchor, replacement) {
    if (code.split(anchor).length !== 2)
      throw new Error(`Search binding drift in ${path}: ${anchor}`);
    code = code.replace(anchor, () => replacement);
  }
  owners[path](replace);
  return `import { useSurface, useChrome as useLabHeader } from 'virtual:lab';
    import * as nativeSearch from '../../tools/expo/search';
    ${code}`;
}

function capture(replace) {
  replace(
    "toast.success(`Added to ${label}`, {",
    'toast.success(`Added to ${parentId === null ? "Home" : label}`, {id:"lab-capture", duration:6000,',
  );
  // A day's last bullet can be far below the viewport, even on its own page.
  replace(
    "if (parentId === getViewRootId()) return;",
    `if (parentId === getViewRootId()) {
          toast.success('Added to ' + (parentId === null ? 'Home' : label), {id:'lab-capture', duration:1600});
          return;
        }`,
  );
  // Mount only after UIKit has covered the outline. The sheet's viewIsAppearing
  // event owns focus, so the outline never presents a second keyboard.
  // Retire the previous link so rapid captures get a fresh dismissal timer.
  replace(
    "flushSync(() => setOpen(true));\n      editorRef.current?.focus();",
    'toast.dismiss("lab-capture"); setOpen(true);',
  );
  replace(
    "return sheet ? (\n    <Drawer open",
    "if (!attached) return null;\n  return sheet ? (\n    <Drawer open",
  );
  // The current draft has a native trigger. Session rows still open their own
  // pickers from the web body and share the same pick/restore callbacks.
  replace(
    "function DestinationButton({",
    "function DestinationButton({ nativePicker, restoreDraft,",
  );
  replace(
    "triggerClassName?: string;",
    "nativePicker?: [boolean, (next:boolean) => void]; restoreDraft?: () => void; triggerClassName?: string;",
  );
  replace(
    "const [open, setOpen] = useState(false);\n  const mobile",
    `const localPicker = useState(false);
    const [open,setOpen] = nativePicker ?? localPicker;
    const mobile`,
  );
  replace(
    "onPick={retargetCurrent}",
    "nativePicker={nativePicker} restoreDraft={() => editorRef.current?.restore(draftRef.current!.text)} onPick={retargetCurrent}",
  );
  // Keep the shared candidate builder, but never mount the popover or its
  // autofocus input behind the native search field.
  replace(
    /  const mobile = useIsMobile\(\);\n  return \(\n    <Popover title="Capture destination"[\s\S]*?<\/Popover>\n  \);/,
    `  return <>
      {!nativePicker && <button type="button" className={triggerClassName} title={title} {...dataProps}
        onClick={() => setOpen(true)}>{children}</button>}
      {open && <CaptureTargetPicker current={dataProps['data-quick-add-dest']}
        index={index} excludeId={excludeId} onCancel={() => { restoreDraft?.(); setOpen(false) }}
        onPick={target => {setOpen(false); onPick(target)}} />}
    </>`,
  );
  replace(
    "function CaptureTargetPicker({",
    "function CaptureTargetPicker({ current,",
  );
  replace("onCancel: () => void;", "current?: string; onCancel: () => void;");
  replace(
    /return \(\n    <Command shouldFilter=\{false\}[\s\S]*?<\/Command>\n  \);/,
    `useSurface(nativeSearch.destination({
      query, setQuery, showHome: showHome || 'home'.includes(q.toLowerCase()), current, results, label, onPick, close:onCancel,
    }), 50);
    return null;`,
  );
  const attach = `() =>
        coarse
          ? attachmentSheet(node.id, getCtx())
          : pickFiles(node.id, getCtx())`;
  replace(`onClick={${attach}\n      }`, "onClick={attachFile}");
  replace(
    "const attach = (",
    `const attachFile = ${attach};
    const nativePicker = useState(false);
    const [attached, setAttached] = useState(false);
    useSurface({
      title:'Quick add', rows:[], close: () => onOpenChange(false),
      attached: attached ? undefined : () => setAttached(true),
      focus: () => editorRef.current?.focus(),
      tools:[
        {label:'Capture into ' + (dest.label === 'Top level' ? 'Home' : dest.label), run: () => nativePicker[1](true)},
        {label:'Done', primary:true, disabled:busy || !hasText, run:commitAndClose},
        {label:'Attach file', group:'keyboard', run:attachFile},
        {label:'Save & add another', group:'keyboard', disabled:busy || !hasText, run:commitAndNext},
      ],
    }, 20);
    const attach = (`,
  );
  for (const prop of [
    'aria-label="Attach file"',
    "onClick={commitAndClose}",
    "onClick={commitAndNext}",
  ])
    replace(prop, `data-native-action="" ${prop}`);
}
