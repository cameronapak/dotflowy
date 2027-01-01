// Applied to the web sources only in the Expo bundle. Fail at build time if
// a registration point disappears rather than silently losing a native button.
export function transform(code, path) {
  function replace(anchor, replacement) {
    const next = code.replace(anchor, replacement);
    if (next === code)
      throw new Error(`Missing navigation binding in ${path}: ${anchor}`);
    code = next;
  }

  switch (path) {
    // The native shell resizes the viewport when modes change. Keep the
    // document stationary on toggle; align only when the user focuses a row.
    case "src/components/spotlight-mode.tsx":
      replace("installSpotlight(animate);", "installSpotlight(false);");
      return code;
    case "src/data/spotlight.ts":
      replace(/  \/\/ Disable: collapse[\s\S]*?\n\}/, "}");
      return code;
    // The native toolbar still needs the mobile Search, breadcrumb and menu
    // registrations when the unfolded screen crosses the web breakpoint.
    case "src/components/Header.tsx":
      replace("const mobile = useIsMobile();", "const mobile = true;");
      return code;
    case "src/components/OutlineEditor.tsx":
      replace("const isMobile = useIsMobile();", "const isMobile = true;");
      code =
        `import {labDayHeading} from "../data/date-links";
        import {useElementScrollRestoration} from "@tanstack/react-router";
        import {useScaffoldKey} from "../plugins/daily/daily-index";\n` + code;
      replace(
        'aria-label="Title"',
        "$& data-day-heading={labDayHeading(useScaffoldKey(node.id), node.text)}",
      );
      replace(
        'aria-label="Outline"',
        '$& data-lab-stream={stream ? "" : undefined}',
      );
      // A deep return can exceed the list's estimated height. Mount the saved
      // window first and restore its offset once wrapped rows have real sizes.
      replace(
        'className="outline-scroll"',
        '$& data-scroll-restoration-id="outline"',
      );
      replace(
        "const pivotId = useLocation().state.pivotId ?? null;",
        `const routePivot = useLocation().state.pivotId ?? null;
        const savedOffset = useElementScrollRestoration({id: "outline"})?.scrollY;
        const pivotId = savedOffset == null ? routePivot : null;`,
      );
      replace(
        "initialOffset: () => {",
        "$&\n      if (!stream && savedOffset != null) return savedOffset;",
      );
      // Initial refs measure empty spans. After decoration, settle only the
      // first mounted window before WebKit paints overlapping wrapped rows.
      replace(
        "const virtualItems = virtualizer.getVirtualItems();",
        `$&
        const landing = !stream && virtualItems.length > 0;
        useLayoutEffect(() => {
          if (!landing) return;
          const scroller = scrollRef.current;
          if (!scroller) return;
          queueMicrotask(() => {
            if (!listRef.current || !scroller.isConnected) return;
            const sizes = Array.from(virtualizer.elementsCache.values(),
              row => [Number(row.dataset.index), row.offsetHeight]);
            flushSync(() => {
              for (const [index, height] of sizes) virtualizer.resizeItem(index, height);
            });
            if (savedOffset != null) {
              // Leaving an edit drops keyboard padding. Use a floor rather
              // than extra margin so late attachment sizes consume the gap.
              const missing = savedOffset + scroller.clientHeight - scroller.scrollHeight;
              const region = scroller.firstElementChild;
              if (region && missing > 0 && missing <= window.innerHeight / 2)
                region.style.minHeight = 'max(50vh, ' + (region.offsetHeight + missing) + 'px)';
              scroller.scrollTop = savedOffset;
            }
          });
        }, [landing, virtualizer]);`,
      );
      // A stream jump normally pins the day to the top of the scroll view.
      // In the lab that edge is behind the glass toolbar.
      replace(
        "anchor ? viewportTop : held!.top",
        "anchor ? viewportTop + 66 : held!.top",
      );
      replace(
        "scrollRef.current!.scrollTop + 48",
        "scrollRef.current!.scrollTop + 66 + 48",
      );
      replace(
        /spotlight\s+\? "mx-auto mb-\[50vh\].*?"\s+: "mx-auto mb-\[50vh\] max-w-180 p-6 max-sm:p-4"/,
        '"mx-auto mb-[50vh] max-w-180 p-6 max-sm:p-4"',
      );
      replace(
        /  \/\/ Landing the caret when spotlight turns ON:[\s\S]*?\n  \]\);/,
        "",
      );
      return code;

    case "src/components/Subheader.tsx":
      // The native Back button owns the result's history entry instead.
      replace("<BackToFind />", "");
      replace(
        'className={cn("bg-muted/30", open && "border-b border-border")}',
        'className="bg-muted/30"',
      );
      return code;

    case "src/components/MobileGlassHeader.tsx":
      replace(
        "const unseen = useUnseenReleaseCount();",
        `
        $&
        const router = useRouter();
        const canBack = useCanGoBack();
        const previous = useLocation({select: location => location.state.findReturn});
        useChrome({header: {
          search: {label: "Search", run: () => openNodeSwitcher()},
          ...(canBack && {back: {label: previous ? "Back to search" : "Back", run: () => {
            router.history.back();
            if (previous) openNodeSwitcher(previous);
          }}}),
        }});`,
      );
      // A cold start has no previous visit. Only then does Back go up the tree.
      replace(
        "const parent = ancestors.at(-1);",
        `
        $&
        const [open, setOpen] = useState(false);
        const close = () => setOpen(false);
        const canBack = useCanGoBack();
        const key = useScaffoldKey(parent?.id ?? "");
        const label = key?.startsWith("week:") && parent.label === weekLabel(key)
          ? parent.label.replace(/, \\d{4}/g, "") : parent?.label || "Home";
        useChrome({header: {
          ...(!canBack && {back: {label: "Back to " + (parent?.label ?? "Home"), run: () => onNavigate(parent?.id ?? null)}}),
          trail: {label, run: () => setOpen(true)},
        }});
        useSurface(open ? {
          title: "Breadcrumbs", close,
          rows: [{label: "Home", id: null}, ...ancestors].map(({label, id}) => ({
            label, run: () => { close(); onNavigate(id); }
          })),
        } : null, 40);`,
      );
      code =
        `import {useState} from "react";
        import {useScaffoldKey} from "../plugins/daily/daily-index";
        import {weekLabel} from "../data/date-links";
        import {useCanGoBack, useLocation, useRouter} from "@tanstack/react-router";\n` +
        code;
      break;

    case "src/components/ui/responsive-menu.tsx":
      // The build's HeaderMoreMenu replacement keeps this controlled sheet.
      replace("const mobile = useIsMobile();", "const mobile = true;");
      code =
        `import {getSelectionRange,setSelectionOffsets} from '../inline-code';
        import {holdSpotlightScroll} from '../../data/spotlight';\n` + code;
      replace(
        "const [open, setOpen] = useState(false);",
        `
        $&
        const resume = useRef(null);
        const returnToEditor = useRef(false);
        useChrome(mobile && title === "Outline options" ? {
          resumeEditing: () => {
            if (returnToEditor.current) resume.current?.();
            returnToEditor.current = false;
            resume.current = null;
          },
          header: {more: {label: "More", run: (editingRow) => {
            returnToEditor.current = false;
            const el = document.activeElement;
            const key = el?.dataset?.historyKey;
            const range = editingRow && key === editingRow && getSelectionRange(el);
            resume.current = range ? () => {
              if (!el.isConnected || el.dataset.historyKey !== key) return;
              const release = holdSpotlightScroll();
              el.focus({preventScroll:true});
              setSelectionOffsets(el, range.start, range.end, range.backward);
              release();
            } : null;
            setOpen(true);
          }}}
        } : {});`,
      );
      replace("afterClose: () => {", "returnToEditor, afterClose: () => {");
      break;

    case "src/components/spotlight-indicator.tsx":
      replace(
        "if (!enabled) return null;",
        `
        useChrome(enabled ? {header: {spotlight: {
          label: "Turn off spotlight mode", run: () => setSpotlightEnabled(false)
        }}} : {});
        $&`,
      );
      break;

    case "src/plugins/scribble/index.tsx":
      replace(
        "if (!on) return null;",
        `
        useChrome(on ? {header: {scribble: {
          label: "Turn off Scribble mode", run: () => setEnabled(false)
        }}} : {});
        $&`,
      );
      break;

    case "src/components/query-filter.tsx":
      replace(
        "const isSaved = useIsQuerySaved(rawQuery);",
        `
        $&
        useChrome(active ? {bands: [{kind: "filter", title: "", actions: [
          {id: "filter-edit", label: "Edit filter " + rawQuery + " in " + (rootId === null ? "Home" : "this node"), run: openFilterInput},
          {id: "filter-save", label: isSaved ? "Unsave filter" : "Save filter", pressed: isSaved, run: () => toggleSavedQuery(rawQuery)},
          {id: "filter-clear", label: "Clear filter", run: clear},
        ]}]} : {});`,
      );
      break;

    default:
      return code;
  }
  return `import {useSurface, useChrome} from "virtual:lab";\n` + code;
}
