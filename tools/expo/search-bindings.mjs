const owners = {
  "src/components/node-switcher.tsx": find,
  "src/components/move-dialog.tsx": move,
  "src/components/quick-add.tsx": capture,
};

export function transform(code, path) {
  if (path === "src/components/query-filter-chips.tsx")
    return (
      code +
      `
      export function labShortcuts(query: string) {
        return {
          current: currentTextMode(query), filterTermLabel,
          modes: textModes.map(item => ({ ...item, apply: () => setTextMode(query, item.mode) })),
          shortcuts: shortcuts.map(item => ({ ...item, matches: (token:string) => matchesShortcut(token, item) })),
        };
      }`
    );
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

function find(replace) {
  replace(
    "const nodes = useMemo(\n    () =>\n      open",
    `const [browseOpen, setBrowseOpen] = useState(false);
    const nodes = useMemo(
    () =>
      open || browseOpen`,
  );
  replace("[open, index],", "[open, browseOpen, index],");
  replace(
    "import { activeFilterLabels, QueryFilterChips }",
    "import { activeFilterLabels, QueryFilterChips, labShortcuts }",
  );
  replace(
    "function reset() {",
    `const [child, setChild] = useState<import('../../tools/expo/search-filters').FindChild>(null);
    const [recentIds, setRecentIds] = useState<string[]>([]);
    useEffect(() => {
      if (rootId) setRecentIds(ids => [rootId, ...ids.filter(id => id !== rootId)].slice(0, 6));
    }, [rootId]);
    const recent = useMemo(() => {
      if (!recentIds.length) return [];
      return nodes.filter(n => n.id !== rootId && n.bookmarkedAt == null && recentIds.includes(n.id))
        .sort((a, b) => recentIds.indexOf(a.id) - recentIds.indexOf(b.id)).slice(0, 5);
    }, [rootId, nodes, recentIds]);
    const [listQuery, setListQuery] = useState('');
    function reset() {
      setChild(null);`,
  );
  replace(
    "function openActions(nodeId: string) {",
    `function openActions(nodeId: string) {
    setListQuery(query);`,
  );
  replace(
    'function backToList() {\n    setQuery("");',
    `function backToList() {
    changeQuery(listQuery);`,
  );
  replace(
    "const findReturn = { query, selection: nodeId };",
    "const findReturn = { query, selection: nodeId, scope };",
  );
  replace(
    "return mobile ? (\n    <MenuSheetContent",
    `useLabHeader({header: {browse: {label: 'Browse', run: () => setBrowseOpen(true)}}});
    useSurface(browseOpen ? nativeSearch.browseSheet(index, bookmarks, recent, () => setBrowseOpen(false), id => {
      if (id === rootId) return;
      if (id === null) void navigate({to:'/', search:{}});
      else void navigate({to:'/$nodeId', params:{nodeId:id}, search:{}});
    }, openNodeSwitcher) : null, 40);
    const sheets = open ? nativeSearch.findSheets({
      query, changeQuery, insertQuery, selection, close: () => changeOpen(false),
      scope, scopeOptions, chooseScope, canShowInOutline, filterInPlace,
      filters, filtersOpen, setFiltersOpen, shortcuts: () => labShortcuts(query), child, setChild,
      actionNodeId, subLabel, backToList, shownSub, runAction, suggestionGroups, token,
      sourceName: suggestion => choosingSource
        ? usedSources.get(suggestion.label.slice(5)) ?? sourcesByValue.get(suggestion.label.slice(5))
        : undefined,
      showCommands, ambientTargetId, ambientLabel, shownAmbient, browsing, shownActions, shownGlobals, commandCount,
      index, go, openActions, shownHere, shownAway, shownClose, hereCount, awayCount,
      rootId, recent, bookmarks, results, limit: RESULT_LIMIT,
      saved: !mobile ? savedQueries : scope === 'all' ? shownSaved : [],
      savedMatches: !mobile && q && scope === 'all' ? shownSaved : [],
      runSavedFilter, renameSavedQuery, deleteSavedQuery,
    }) : null;
    useSurface(sheets?.main ?? null, 40);
    useSurface(sheets?.nested ?? null, 50);
    return mobile ? (
    <MenuSheetContent`,
  );
}

function move(replace) {
  replace(
    "return (\n    <CommandDialog",
    `useSurface(open ? nativeSearch.destination({
      query, setQuery, showHome, copy, index, results, bookmarks, commit, focusSearch,
      close: () => onOpenChange(false),
    }) : null, 50);
    return (
    <CommandDialog`,
  );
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
