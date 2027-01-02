import {
  useHotkey,
  useHotkeys,
  type UseHotkeyDefinition,
} from "@tanstack/react-hotkeys";
import {
  Link,
  useElementScrollRestoration,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import {
  defaultRangeExtractor,
  observeElementOffset,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { Cause, Effect, Fiber, Predicate } from "effect";
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ComponentProps,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import { hasNativeHost, NativeView } from "@/host/native";
import {
  ChevronRightIcon,
  HomeIcon,
  LockIcon,
  MoreIcon,
  PlusIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import type { OutlineSearch } from "../data/tags";
import type {
  CommandSpec,
  PluginContext,
  RouteSearch,
  SlotSpec,
  ViewContext,
} from "../plugins/types";
import type { NodeCommands } from "./node-commands";

import { waitForPendingWritesE } from "../data/api";
import { splitAttachments } from "../data/attachment-references";
import { getAppliedSeq, resyncNodes, waitForSeqE } from "../data/collection";
import { setNodeActionBridge } from "../data/command-bridge";
import { labDayHeading } from "../data/date-links";
import {
  getEditorFeatures,
  learn,
  subscribeEditorFeatures,
} from "../data/editor-features";
import { embedUrl } from "../data/embed-url";
import { isMirrorsEnabled } from "../data/flags";
import { focusKeyFor } from "../data/focus-key";
import { rememberHighlightColor } from "../data/highlight-color";
import { capture } from "../data/history";
import { planJoinPrevious } from "../data/join-previous";
import { getLiveNodes } from "../data/live-nodes";
import {
  indent,
  insertChildAtStart,
  insertSibling,
  joinIntoPrevious,
  mirrorReplacementReason,
  moveDown,
  moveNode,
  moveNodesToEdge,
  moveUp,
  outdent,
  removeNode,
  replaceWithMirror,
  setIsTask,
  setKind,
  setLocked,
  setText,
  splitNode,
  toggleCollapsed,
  toggleCompleted,
} from "../data/mutations";
import { flattenNodeText } from "../data/node-links";
import { embedded } from "../data/outline-api";
import { getOutlineScroller } from "../data/outline-scroll";
import { isQuoteText, QUOTE_MARKER } from "../data/quote";
import { appRuntime } from "../data/runtime";
import { notifySaveFailed } from "../data/save-failure";
import { bootstrapOutline } from "../data/seed";
import {
  getSelectionDragSet,
  useSyncSelectionFillRows,
} from "../data/selection-fill";
import {
  clearSelection,
  getSelectionState,
  selectFromCaret,
  selectSingle,
  selectSpan,
} from "../data/selection-state";
import {
  centerAfterMutation,
  centerAfterNavigation,
  holdSpotlightScroll,
} from "../data/spotlight";
import { runStructural, runStructuralTracked } from "../data/structural";
import {
  buildTrail,
  buildTreeIndex,
  childrenOf,
  countSubtreeNodes,
  trueSourceOf,
  type Node,
} from "../data/tree";
import {
  getTreeIndex,
  useHasNodes,
  useIsLocked,
  useMirrorCount,
  useNode,
  useNodeOrdinal,
  useSyncReady,
  useTrail,
  useTreeIndex,
  useVisibleRows,
} from "../data/tree-store";
import {
  getViewFilter,
  getViewIsHidden,
  getViewRootId,
  setViewSectionRoot,
  useSyncViewFilter,
  useSyncViewState,
} from "../data/view-state";
import {
  setStreamNeighbor,
  setStreamScroller,
  setStreamView,
  streamNeighbor,
  useStreamView,
  type ViewStream,
} from "../data/view-stream";
import { scrollRowIntoView, setVirtualNav } from "../data/virtual-nav";
import {
  buildVisibleRows,
  findVisibleNeighbor,
  instanceIdForKey,
  type VisibleRow,
} from "../data/visible-order";
import { hasMatchMedia, hasResizeObserver, hasWindow } from "../env";
import { useIsMobile } from "../hooks/use-mobile";
import { useWritingChrome } from "../hooks/use-writing-chrome";
import { useScaffoldKey } from "../plugins/daily/daily-index";
import { DailyNavigationProgress } from "../plugins/daily/navigation-progress";
import {
  attachmentSheet,
  dragImages,
  dropImages,
} from "../plugins/images/upload";
import {
  blocksCaret,
  buildViewFilter,
  commandSpecs,
  composeHidden,
  dispatchClick,
  dispatchContextMenu,
  dispatchPointerCancel,
  dispatchPointerDown,
  dispatchPointerUp,
  externalDropTargets,
  getProtection,
  hasFoldingToken,
  keymapSpecs,
  pluginPreloads,
  usePluginChrome,
  useIsProtected,
  useViewFilter,
} from "../plugins/registry";
import { Backlinks } from "./backlinks";
import { TitleGlyph } from "./bullet-glyph";
import { caretPosition } from "./caret-menu-utils";
import {
  caretFromPoint,
  placeCaretAtEnd,
  placeCaretAtStart,
} from "./caret-place";
import {
  DELETE_CONFIRM_THRESHOLD,
  openDeleteConfirm,
} from "./delete-confirm-opener";
import {
  useCaretReveal,
  useInputDecoration,
  useStoredTextDecoration,
} from "./editor-decoration";
import { EditorTips } from "./editor-tips";
import {
  consumeFlashAfterNav,
  flashRow,
  type PendingFlash,
} from "./flash-node";
import { Header } from "./Header";
import { captureTextHistory, runHistoryRestore } from "./history-restore";
import { exposeHotkeyManagerForDev } from "./hotkey-devtools";
import {
  decorate,
  getSelectedAtom,
  readSource,
  setCaretOffset,
} from "./inline-code";
import { InstallInvitation } from "./install-invitation";
import { signalJoinRefusal } from "./join-refusal";
import { openInlineTargetAtCaret } from "./link-keymap";
import { useMenus } from "./menu-engine";
import { MirrorBadge } from "./mirror-chrome";
import { MobileBreadcrumb } from "./mobile-breadcrumb";
import { MobileActionsBar, type MobileBarActions } from "./MobileActionsBar";
import { openMoveDialog } from "./move-dialog-opener";
import { NodeActionsMenu } from "./node-actions-menu";
import { NodeBody } from "./node-body";
import { NodeDecorations } from "./NodeDecorations";
import { OutlineLoading } from "./OutlineLoading";
import { INDENT_PX, OutlineRow } from "./OutlineRow";
import {
  copySourceSelection,
  cutSourceSelection,
  installLiteralPasteArm,
  pasteIntoBullet,
} from "./paste";
import {
  applyPendingCaret,
  clearPendingCaretOffset,
  setPendingCaretOffset,
} from "./pending-caret";
import { healProtectedText } from "./protected-text";
import {
  guardLocked,
  guardLockedDelete,
  guardMirrorSourceDelete,
  guardProtected,
  ProtectionIndicator,
} from "./protection";
import { QueryFilterEmptyState } from "./query-filter";
import { useQuoteMarkerBackspace } from "./quote-marker";
import { useNativeFormatInput } from "./selection-format";
import {
  SelectionActionsMenu,
  unselectRow,
  useSelectionMode,
} from "./selection-mode";
import {
  SelectionFormatToolbar,
  type SelectionFormatActions,
} from "./SelectionFormatToolbar";
import { useShowCompleted } from "./show-completed-provider";
import { useNativeCommands, useSlashMenu } from "./slash-menu";
import { useSpotlightEnabled } from "./spotlight-mode";
import {
  StreamEntryLine,
  StreamFold,
  StreamPlaceholderTitle,
  StreamShell,
} from "./stream-sections";
import { Subheader } from "./Subheader";
import { Button } from "./ui/button";
import {
  ResponsiveMenu as DropdownMenu,
  ResponsiveMenuContent as DropdownMenuContent,
  ResponsiveMenuItem as DropdownMenuItem,
  ResponsiveMenuTrigger as DropdownMenuTrigger,
} from "./ui/responsive-menu";
import { Separator } from "./ui/separator";
import { Sheet, SheetContent } from "./ui/sheet";
import { atLineStart } from "./use-bullet-keymap";
import { useCompletionTransition } from "./use-completion-transition";
import { useDragReorder } from "./use-drag-reorder";
import { useDragSelect } from "./use-drag-select";
import { useRowSwipe } from "./use-row-swipe";
import {
  interleaveStream,
  type ListItem,
  useStreamBuild,
  useViewStream,
} from "./use-view-stream";
import {
  applyHighlightSelection,
  toggleHighlightSelection,
  toggleWrapSelection,
  type MarkerPair,
} from "./wrap";

// Carry the zoom "pivot" (the node morphing between title and list-item) in
// history state, so the incoming view knows which element to name -- and so it
// can restore focus after the navigation.
type OutlineLanding = {
  id: string | null;
  top: number;
  child: string;
  y?: number;
};

declare module "@tanstack/history" {
  interface HistoryState {
    pivotId?: string;
    outlineParents?: OutlineLanding[];
    outlineLanding?: OutlineLanding;
  }
}

declare module "@/host/native" {
  interface NativeViews {
    commands: {
      /** The bullet being edited when Commands opened; null while closed. */
      node: Node | null;
      choose: (item: CommandSpec) => void;
      close: () => void;
      resume: () => void;
    };
    outlineDetails: {
      open: boolean;
      close: () => void;
    };
  }
}

interface OutlineEditorProps {
  /**
   * The node to treat as the temporary root ("zoomed in"). When null we
   * render the whole outline from the top. Driven by the URL so zoom state
   * survives reloads and participates in browser back/forward.
   */
  rootId: string | null;
}

// Delegated mousedown for the content container (Seam B). Chips/links live in
// the contentEditable, so a plain mousedown would drop an editing caret; we
// block that when the pointer is over a plugin surface and let onContentClick
// route it. Reads only the event + a module import (no local state), so it sits
// at module scope -- one binding, not a per-render allocation.
function onContentMouseDown(e: ReactMouseEvent) {
  // SAFETY: delegated handler bound to the content element, so target is an element
  if (blocksCaret(e.target as HTMLElement)) e.preventDefault();
}

// Estimated row height (px) before measureElement corrects it. A one-line bullet
// is ~32px (node-text min-height 24 + row padding); 36 errs slightly tall so the
// initial window over-renders rather than leaving a gap.
const ROW_ESTIMATE = 36;

// Rows measured ahead per step, and how long the list must be still first.
// The wait outlasts the short hold iOS keeps on corrections after a touch.
// Each step's own correction restarts that wait, so a step is large enough
// for a few screens of rows to be done before a reader can scroll to them.
const WARM_BATCH = 60;
const WARM_IDLE_MS = 200;

// View stream: sections loaded per step at either edge, and how much
// of the next section's title peeks above the bottom of a section's page.
const STREAM_CHUNK = 14;
const STREAM_PEEK = 96;
const STREAM_ESTIMATE = { title: 72, placeholder: 120, fold: 44, end: 60 };

/** Reveal one node within the horizontal outline canvas without moving the
 * window vertically. The row, not only its text, is the readable unit. */
function revealOutlineRow(target: HTMLElement, onlyIfHidden = false) {
  const row = target.closest<HTMLElement>(".outline-row");
  const viewport = target.closest<HTMLElement>(".outline-canvas-viewport");
  if (!row || !viewport) return;
  const rowRect = row.getBoundingClientRect();
  const viewportRect = viewport.getBoundingClientRect();
  const viewportLeft = viewportRect.left + viewport.clientLeft;
  const viewportRight = viewportLeft + viewport.clientWidth;
  if (
    onlyIfHidden &&
    rowRect.right > viewportLeft &&
    rowRect.left < viewportRight
  )
    return;
  if (rowRect.left < viewportLeft) {
    viewport.scrollBy({ left: rowRect.left - viewportLeft });
  } else if (rowRect.right > viewportRight) {
    viewport.scrollBy({ left: rowRect.right - viewportRight });
  }
}

/**
 * Top-level outline editor. Owns:
 *  - reading the live tree
 *  - seeding on first run
 *  - focus management across bullets
 *  - translating keyboard commands into mutations
 *  - the zoom view (breadcrumb + editable title) when rootId is set
 */
export function OutlineEditor({ rootId }: OutlineEditorProps) {
  // React Compiler is OFF for this component. The windowed list reads
  // `virtualizer.getVirtualItems()` -- data derived from the virtualizer's
  // MUTABLE internal state behind a referentially STABLE instance. The compiler
  // memoizes that read on the stable instance and never recomputes it on scroll,
  // so the rendered window freezes at its initial range. Opting out lets the
  // shell re-render on scroll (as any virtual list must). This is not a hot-path
  // regression: the shell already kept its referential stability by hand
  // (`commands`/`pluginCtx` via useMemo/useCallback, narrow store slices), so
  // rows stay memoized and a keystroke still re-renders only its own bullet.
  "use no memo";
  const navigate = useNavigate();
  const { showCompleted } = useShowCompleted();
  // Spotlight breathing room: top padding mirrors the bottom
  // `mb-[50vh]` so a short outline floats near the vertical center instead of
  // hugging the header. Steady state only -- the spotlight engine animates
  // the grow/collapse on toggle (one tween driving padding AND scroll, so
  // they never fight). Centering on focus lives in the engine too.
  const spotlight = useSpotlightEnabled();

  // The shell reads the tree through NARROW slices, never the whole index, so a
  // keystroke in a bullet doesn't re-render the editor itself: the
  // flat visible rows (useVisibleRows), the zoomed node (useNode), the
  // breadcrumb trail (useTrail), the loaded flag (useHasNodes), and the filter
  // (useViewFilter, live only while filtering). Each re-renders only when its
  // own slice changes identity. Event-time reads (commands, drag, zoom) still go
  // through getTreeIndex() at call time, so those closures stay stable too.

  // First-run import-or-seed bootstrap; safe to run on mount. See seed.ts.
  useBootstrapOutline();

  // DEV-only: expose the hotkey manager so the zoom perf guard can read the live
  // registration count. No-op (and stripped) in production. See hotkey-devtools.ts.
  useEffect(() => {
    exposeHotkeyManagerForDev();
  }, []);

  // SAFETY: URL search params are string-valued, only optional string fields are read
  const routeSearch = useSearch({ strict: false }) as RouteSearch;
  const focusLast = routeSearch.focus === "last";

  // Seam G: the composed per-node visibility predicate. The core no
  // longer hardcodes `completed` -- it hides whatever the plugin view transforms
  // hide (hide-completed today). Memoized so it stays referentially stable
  // across keystrokes, which keeps useVisibleChildIds' cache warm and every
  // memoized OutlineRow from re-rendering on a sibling's keystroke.
  // Depends on the whole view context for forward-correctness, though today's
  // only hide rule reads showCompleted.
  // The view reads `q` and `focus` only. The day stream's `?day=` follows the
  // scroll position and must not rebuild the visibility prune.
  const viewSearch = useMemo<RouteSearch>(
    () => ({ q: routeSearch.q, focus: routeSearch.focus }),
    [routeSearch.q, routeSearch.focus],
  );
  const viewCtx = useMemo<ViewContext>(
    () => ({ showCompleted, search: viewSearch, rootId }),
    [showCompleted, viewSearch, rootId],
  );
  const routeState = useLocation().state;
  const routePivot = routeState.pivotId ?? null;
  // Native restores the saved outline offset instead of landing on the route
  // pivot; the router only keys the scroller by id under a native host.
  const restoredScroll = useElementScrollRestoration({
    id: "outline",
  })?.scrollY;
  const savedOffset = hasNativeHost()
    ? (restoredScroll ?? routeState.outlineLanding?.top)
    : undefined;
  const savedOffsetRef = useRef(savedOffset);
  savedOffsetRef.current = savedOffset;
  const pivotId = savedOffset == null ? routePivot : null;
  // The landing row must exist before the virtualizer chooses its first window.
  // Only the returned instance gets this exception, never its other mirrors.
  const [returnKey, setReturnKey] = useState(() =>
    !showCompleted && pivotId !== rootId ? pivotId : null,
  );
  const isHidden = useMemo(() => {
    const hide = composeHidden(viewCtx);
    if (!returnKey) return hide;
    return (node: Node, key = node.id) => key !== returnKey && hide(node);
  }, [viewCtx, returnKey]);
  // Mirror the live view state (zoom root + visibility prune) into view-state's
  // module singleton, so the stable command/drag/zoom closures read it at EVENT
  // time without depending on this render -- the same seam getTreeIndex() gives
  // the tree. The write runs in an effect, so nothing writes a ref
  // during render. Render reads below use `rootId`/`isHidden` directly.
  useSyncViewState(rootId, isHidden);

  // Mod+Shift+V arms the literal paste. A window listener, not three
  // element ones: bullets AND the zoomed title paste, and the chord has to be
  // seen on its keydown -- the `paste` event that follows carries no modifiers.
  useEffect(() => installLiteralPasteArm(), []);

  // Focus plumbing: the id->contentEditable registry, the post-render focus/
  // flash pass, and undo/redo (which restore focus where the action left it).
  // The refs are returned so the command closures + drag can write them. See
  // useOutlineFocus.
  const {
    refs,
    registerRef,
    pendingFocus,
    pendingFocusAtStart,
    pendingFlash,
    findFocusedId,
  } = useOutlineFocus();

  // List offsets are measured inside the editor's vertical scroll surface.
  const listRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasViewportRef = useRef<HTMLDivElement | null>(null);
  const pointerFocus = useRef(false);
  // Header and subheaders stay in normal flow above the scrolling editor.
  const headerRef = useRef<HTMLDivElement | null>(null);
  useWritingChrome(headerRef);

  // Zoom navigation: the shared-element morph between a node's title and list-
  // item roles, Cmd+, zoom-out, the current pivot id, and the post-navigation
  // focus landing. See useZoomNavigation.
  const { navigateZoom, rowNavigation } = useZoomNavigation({
    pivotId,
    rootId,
    isHidden,
    refs,
    navigate,
    pendingFocus,
    pendingFlash,
  });

  // Delegated tag-chip interaction. Chips live inside contentEditable text, so a
  // plain mousedown would place an editing caret; we block that and route the
  // click to the filter instead. On touch a transient caret may flash before
  // the navigation, which re-prunes the view -- accepted for v1.
  // Delegated interaction (Seam B). Chips/links live inside the contentEditable,
  // so the core runs ONE set of handlers on the content container and dispatches
  // to whichever plugin owns the surface under the pointer (registry.ts). The
  // core has zero feature knowledge -- a folded link opens, a tag chip filters,
  // a right-click picks a color, all decided by the plugins.
  // (onContentMouseDown is pure and lives at module scope above.)
  const onContentClick = (e: ReactMouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      // SAFETY: delegated handler bound to the content element, so target is an element
      const textEl = (e.target as HTMLElement).closest<HTMLElement>(
        ".node-text",
      );
      if (textEl && openInlineTargetAtCaret(textEl)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    // SAFETY: delegated handler bound to the content element, so target is an element
    dispatchClick(e.target as HTMLElement, pluginCtx(), e);
  };
  const onContentKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    // A hovered chip is an activation target only when it lives inside the
    // node currently being edited -- otherwise an ordinary Space keystroke,
    // with the mouse merely resting over some other row's chip, would open
    // that chip's editor and swallow the space.
    const hovered = e.currentTarget.querySelector<HTMLElement>(
      "[data-bible-ref]:hover",
    );
    const active = document.activeElement;
    const hoveredChip =
      hovered && active instanceof HTMLElement && active.contains(hovered)
        ? hovered
        : null;
    // SAFETY: delegated handler bound to the content element, so target is an element
    const target =
      getSelectedAtom(e.currentTarget) ??
      hoveredChip ??
      (e.target as HTMLElement);
    const rect = target.getBoundingClientRect();
    dispatchClick(target, pluginCtx(), {
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      source: "keyboard",
      key: e.key,
    });
  };
  // A plugin-owned overlay (the tag color picker), mounted once below. The core
  // is a thin host -- the overlay portals + dismisses itself (Seam B).
  const [overlayNode, setOverlayNode] = useState<ReactNode>(null);
  // Tier-3 side panel content. Null = closed. Set via ctx.openPanel;
  // mounted in a `Sheet` below (the overflow-to-panel host + future Lane-B home).
  const [panelNode, setPanelNode] = useState<ReactNode>(null);
  const onContentContextMenu = (e: ReactMouseEvent) => {
    // SAFETY: delegated handler bound to the content element, so target is an element
    dispatchContextMenu(e.target as HTMLElement, pluginCtx(), e);
  };
  const dispatchContentPointer = (
    dispatch: typeof dispatchPointerDown,
    e: ReactPointerEvent,
  ) => {
    // SAFETY: delegated handler bound to the content element, so target is an element
    dispatch(e.target as HTMLElement, pluginCtx(), {
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
      clientX: e.clientX,
      clientY: e.clientY,
      pointerType: e.pointerType,
      source: "pointer",
    });
  };

  // Pointer/touch drag to reorder + reparent, hung off each bullet dot. Reads
  // live values through getters (the same ref pattern the commands use), and
  // commits through the one fused `moveNode` mutation.
  // Mouse entry into node selection: gutter drag, text-drag promotion, and
  // Shift-click (issue #476).
  const onDragSelectPointerDown = useDragSelect();
  const drag = useDragReorder({
    getIndex: getTreeIndex,
    getRootId: getViewRootId,
    getIsHidden: getViewIsHidden,
    // The active `?q=` filter, so the drag's row model is exactly the filtered
    // rows the render shows (issue #244).
    getFilter: getViewFilter,
    getRowEl: (key) =>
      // SAFETY: closest returns the matched .outline-row element or null, rows are HTML elements
      (refs.get(key)?.closest(".outline-row") as HTMLElement | null) ?? null,
    getListEl: () => listRef.current,
    getHorizontalScrollEl: () => canvasViewportRef.current,
    getExternalDropTargets: () => externalDropTargets,
    // Resolved only on pointer-up, after the drag hook's own cleanup. Like the
    // delegated Seam-B handlers above, this reads the live event-time context.
    getPluginContext: () => pluginCtx(),
    onMove: (
      grabbedKey,
      newParentInstanceId,
      afterSiblingId,
      pointerType,
      land,
    ) =>
      runStructural(() => {
        const index = getTreeIndex();
        const instanceId = instanceIdForKey(grabbedKey);
        // Field split: dropping under a mirror reparents to its
        // SOURCE, so the moved node windows into every instance. The position
        // (the node itself + its predecessor) stays the instance. Off the flag
        // newParentInstanceId is already a real node, so this is a no-op.
        const newParentId =
          isMirrorsEnabled() && newParentInstanceId
            ? (index.byId.get(newParentInstanceId)?.mirrorOf ??
              newParentInstanceId)
            : newParentInstanceId;
        const drop = capture(index, instanceId, null, { label: "move" });
        const moved = moveNode(index, instanceId, newParentId, afterSiblingId);
        if (moved) {
          // Land focus + flash in the instance that was dragged (re-derived from
          // the post-move render walk), not the source's far copy. Bare id off
          // the flag.
          const key = focusKeyFor(instanceId, grabbedKey);
          // A touch reorder is not an edit request. Use this gesture's input,
          // not the device's primary pointer (hybrids can use either).
          if (pointerType !== "touch") pendingFocus.current = key;
          // Tint the row it landed on so the eye can find what just moved.
          pendingFlash.current = { key, land };
          // Vanish disclosure (issue #244): a drop that lands the node outside
          // the active filter's visible set (e.g. a match-descendant dragged
          // under a non-matching context ancestor, or into a collapsed match)
          // leaves it unrendered -- pendingFlash then harmlessly no-ops. RECOMPUTE
          // the filter against the post-move tree (getViewFilter()'s visibleIds
          // is the pre-move set, so it can't answer this), then toast so the move
          // isn't silent. Fresh index off the live store, the focusKeyFor /
          // paste-resolveSeam technique (getTreeIndex()'s notify can lag).
          if (getViewFilter()) {
            const fresh = buildTreeIndex(getLiveNodes());
            const recomputed = buildViewFilter(fresh, viewCtx, isHidden);
            // Test the post-move render address, not another copy of this node.
            if (recomputed && !recomputed.visibleIds.has(key)) {
              toast("Moved — hidden by the current filter.");
            }
          }
        } else drop();
      }),
  });
  // Stable references (useCallback([]) inside the hook), safe to close over in
  // the memoized commands below.
  const { startDrag, consumeClick, refreshDragRows } = drag;

  // The per-bullet command set. Recreating it each render would change a prop
  // on every memoized OutlineRow and re-render the whole tree on every
  // keystroke. It stays stable because every
  // live value it needs is read through a ref or is itself stable. See
  // useNodeCommands.
  // The row an active filter keeps while you work in it: the focused
  // row, or the row a structural edit is about to focus.
  const [focusedFilterKey, setFocusedFilterKey] = useState<string | null>(null);
  const commands = useNodeCommands({
    refs,
    pendingFocus,
    pendingFocusAtStart,
    pendingFlash,
    findFocusedId,
    retainFilterKey: setFocusedFilterKey,
    navigateZoom,
    startDrag,
    consumeClick,
  });

  // Live plugin async fibers (ctx.run), interrupted on editor unmount.
  const runningFibers = useRef(new Set<Fiber.Fiber<void, never>>());

  // PluginContext factory: the promoted command set + tree reads +
  // a small nav surface, handed to plugin interaction handlers (Seam B). Reads
  // the live tree via getTreeIndex() at call time; stable identity.
  const pluginCtx = useCallback(
    (): PluginContext => ({
      tree: getTreeIndex(),
      mutations: commands,
      nav: {
        zoom: (id) => navigateZoom(id, id),
        // Plain navigation: no `view-transition` opts and no `pivotId` state, so
        // the incoming title carries no stale morph name and the mount focus
        // effect (which keys off pivotId) leaves the caret alone. The content
        // just swaps. The week strip pill is the transition.
        open: (id) => navigate({ to: "/$nodeId", params: { nodeId: id } }),
      },
      openOverlay: (node) => setOverlayNode(node),
      openPanel: (node) => setPanelNode(node),
      run: (effect) => {
        const guarded = effect.pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() =>
              console.error("[plugin] async task failed:", Cause.pretty(cause)),
            ),
          ),
          Effect.asVoid,
        );
        const set = runningFibers.current;
        const fiber = appRuntime.runFork(guarded);
        set.add(fiber);
        // If runFork finished synchronously, addObserver fires immediately.
        fiber.addObserver(() => set.delete(fiber));
      },
    }),
    [commands, navigateZoom, navigate],
  );

  // Interrupt any still-running plugin fibers when the editor unmounts.
  useEffect(() => {
    const fibers = runningFibers.current;
    return () => {
      for (const f of fibers) appRuntime.runFork(Fiber.interrupt(f));
    };
  }, []);

  // Publish the node-action surface for the Cmd+K command center. The
  // switcher is mounted in `__root`, OUTSIDE this editor, so it reads these live
  // through the module bridge. All four are stable identity, so this is a
  // one-shot publish, torn down on unmount (e.g. the login screen).
  useEffect(() => {
    const focusNode = (id: string) => {
      pendingFocus.current = id;
      requestAnimationFrame(() => {
        const el = refs.get(id);
        if (el) {
          el.focus({ preventScroll: true });
          el.scrollIntoView({ block: "nearest" });
          pendingFocus.current = null;
        } else if (!scrollRowIntoView(id)) pendingFocus.current = null;
      });
    };
    setNodeActionBridge({
      commands,
      getCtx: pluginCtx,
      findFocusedId,
      focusNode,
    });
    return () => setNodeActionBridge(null);
  }, [commands, pluginCtx, findFocusedId, refs, pendingFocus]);

  const commandMenu = useNativeCommands(pluginCtx);
  // Zero-arg command surface for the mobile actions bar. A thin facade
  // over the same `commands`/`undo`/`redo` the keyboard uses; each method resolves
  // the focused bullet internally, so the bar inherits runStructural atomicity,
  // protection guards, and undo coalescing for free. Stable identity.
  const mobileBarActions = useMobileBarActions({
    getCtx: pluginCtx,
    refs,
    findFocusedId,
    pendingFocus,
    commands,
    openCommands: commandMenu.open,
  });

  // Desktop (fine-pointer) selection formatting toolbar. Same facade
  // shape as the mobile bar, routed into the emphasis/highlight/link paths.
  const selectionFormatActions = useSelectionFormatActions({
    findFocusedId,
    commands,
    getCtx: pluginCtx,
  });
  const ownsFormatEditable = useCallback(
    (el: HTMLElement) => {
      const key = findFocusedId();
      return key !== null && refs.get(key) === el;
    },
    [findFocusedId, refs],
  );
  useNativeFormatInput(ownsFormatEditable, selectionFormatActions.toggleMarker);

  // Node multi-selection: the while-selected keyboard handler + the
  // actions menu's ops. Installs window key/mouse listeners only while a
  // selection is active, and clears any stale selection on this view's mount.
  const selection = useSelectionMode({ refs, pendingFocus }, consumeClick);

  // Touch swipe on a row selects it, or unselects it when selected.
  // Addressed by the SWIPED row's key, never the focused row.
  const onRowSwipePointerDown = useRowSwipe({
    isSelected: (key) => !!getSelectionDragSet(key),
    onSwipe: (key, action) => {
      if (action === "unselect") {
        unselectRow(key);
        return;
      }
      // Drop any caret so the keyboard closes under the selection actions.
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      // With a selection open, a swipe adds the row, as tap-to-add does.
      const anchor = getSelectionState()?.anchorId;
      if (anchor) selectSpan(anchor, key);
      else selectSingle(key);
    },
  });

  // Filter subscriptions stay inactive without a query, so ordinary keystrokes
  // do not rebuild the editor shell. Filtering never mutates a node.
  const filter = useViewFilter(viewCtx, isHidden, focusedFilterKey);
  // Mirrored for event-time reads: a structural paste asks, after it lands,
  // whether the bullets it created are actually on screen.
  useSyncViewFilter(filter);
  const noMatches = filter !== null && filter.matchIds.size === 0;

  const zoomedNode = useNode(rootId ?? "") ?? null;
  const hasNodes = useHasNodes();

  // Loading vs empty. `hasNodes` (byId.size > 0) can't tell "still syncing" from
  // "genuinely empty new account" -- both are zero rows -- which is what made the
  // outline flash from empty to full on first paint. `useSyncReady` flips once,
  // when the first frame lands, so we hold a skeleton until then instead of
  // painting an empty list that a moment later fills in.
  const syncReady = useSyncReady();
  const loading = !syncReady;
  // One-shot reveal latch, scoped to THIS editor instance. We only fade the real
  // content in when it directly replaces a skeleton (i.e. this mount actually
  // showed a loading state). The editor remounts per zoom route, and `syncReady`
  // is already true by then, so a later zoom never showed a skeleton and never
  // fades -- the zoom morph owns that transition. A monotonic ref latch, safe to
  // set in render (this component opts out of React Compiler; see "use no memo").
  const showedSkeletonRef = useRef(false);
  if (loading) showedSkeletonRef.current = true;
  const revealOnLoad = !loading && showedSkeletonRef.current;

  // Spotlight centering for a childless zoom: zooming into a node
  // with no children leaves a lone title at the top of an empty page, so slide
  // it to the vertical center instead. A zoom WITH children keeps the title at
  // the top -- the children are the content. Runs once per zoom/spotlight
  // flip; later tree edits never re-center the view under the user.
  useEffect(() => {
    if (!spotlight || loading || zoomedNode === null) return;
    if (childrenOf(getTreeIndex(), zoomedNode.id).length > 0) return;
    const el = refs.get(zoomedNode.id);
    if (el) centerAfterNavigation(el);
  }, [spotlight, loading, zoomedNode, refs]);

  // --- Windowed rendering ----------------------------------------
  // The flat visible list, the window virtualizer over it, and the event-time
  // bridge that lets the stable focus/drag closures scroll an off-screen row in.
  // A zoomed root a plugin continues into neighboring roots reads as one
  // stream: the day stream around a daily note. A filter shows the
  // single root, because a filter transforms one root.
  const stream = useViewStream(rootId, filter === null);
  // Whether a plugin claims this root as a stream at all, filter or not. A
  // claimed root that is not a node (a placeholder anchor, issue #608) is
  // the plugin's to resolve, never "doesn't exist".
  const claimedRoot = useViewStream(rootId, true) !== null;
  // `?day=` on load: start the stream there. Planned once, when the stream is
  // first ready -- on a cold load the daily index arrives after the first
  // render, so the plan waits for it. Later writes follow the scroll position
  // and must not move it.
  const [initial] = useState(() =>
    stream ? planStreamOpening(stream, routeSearch.day ?? null) : null,
  );
  const [range, setRange] = useState(
    initial?.range ?? planStreamOpening(null, null).range,
  );
  // Sections the user unfolded or worked in. They stay visible even while
  // empty, so a fold never swallows the section holding the caret.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const streamSnapshot = useStreamBuild(
    stream,
    range.before,
    range.after,
    isHidden,
    expanded,
  );
  // The plain zoom list. Under a stream its rows come from the stream build,
  // so this walks nothing (an id no node has).
  const zoomRows = useVisibleRows(stream ? "" : rootId, isHidden, filter);
  const rows = stream ? streamSnapshot.rows : zoomRows;
  // The section under the sticky header drives the breadcrumb (and the week
  // strip, through the same store). A nodeless section borrows its nearest
  // existing ancestor's trail.
  const streamView = useStreamView();
  const inViewSection =
    stream && streamView?.anchor === stream.anchor ? streamView.inView : null;
  const section = inViewSection ?? stream?.anchor;
  const actionNodeId = stream && section ? stream.resolve(section) : rootId;
  const trailRoot =
    actionNodeId ??
    (stream && section ? stream.trailFor(section) : null) ??
    rootId;
  const trail = useTrail(trailRoot);
  // Select the one boolean, so other account preferences never re-render the
  // whole editor (the snapshot also changes on focus refetches).
  const indentGuides = useSyncExternalStore(
    subscribeEditorFeatures,
    () => getEditorFeatures().indentGuides,
    () => true,
  );
  const deepestVisibleDepth = useMemo(
    () => rows.reduce((deepest, row) => Math.max(deepest, row.depth), 0),
    [rows],
  );
  const measurements = useRef<readonly { start: number; size: number }[]>([]);
  const onHiddenFocus = useCallback(
    (previous: VisibleRow[], next: VisibleRow[], exiting: Set<string>) => {
      const active = document.activeElement;
      const focused = previous.findIndex((row) => {
        const el = refs.get(row.key);
        return exiting.has(row.key) && !!el?.closest("li")?.contains(active);
      });
      if (focused < 0) return;
      const nextKeys = new Set(next.map((row) => row.key));
      const target =
        previous.slice(focused + 1).find((row) => nextKeys.has(row.key)) ??
        previous
          .slice(0, focused)
          .reverse()
          .find((row) => nextKeys.has(row.key));
      const key = target?.key ?? rootId;
      if (key) {
        const el = refs.get(key);
        if (el) {
          el.focus({ preventScroll: true });
          placeCaretAtStart(el);
        } else {
          pendingFocus.current = key;
          pendingFocusAtStart.current = true;
          scrollRowIntoView(key);
        }
      } else {
        // A genuinely empty Home still has its add control. A filtered empty
        // view instead returns focus to the filter, which can reveal more nodes.
        const add =
          listRef.current?.parentElement?.querySelector<HTMLButtonElement>(
            "[data-outline-add]",
          );
        const input =
          document.querySelector<HTMLButtonElement>("[data-filter-pill]");
        (add ?? input)?.focus({ preventScroll: true });
      }
    },
    [refs, rootId, pendingFocus, pendingFocusAtStart],
  );
  const streamSectionsRef = useRef(streamSnapshot.sections);
  useLayoutEffect(() => {
    streamSectionsRef.current = streamSnapshot.sections;
  });
  const eligibleRows = useCallback(() => {
    const index = getTreeIndex();
    const neverHidden = () => false;
    if (stream) {
      return streamSectionsRef.current.flatMap((section) =>
        section.kind === "node"
          ? buildVisibleRows(
              index,
              section.nodeId,
              neverHidden,
              null,
              isMirrorsEnabled(),
            )
          : [],
      );
    }
    return buildVisibleRows(
      index,
      rootId,
      neverHidden,
      buildViewFilter(index, viewCtx, neverHidden),
      isMirrorsEnabled(),
    );
  }, [rootId, viewCtx, stream]);
  const presentation = useCompletionTransition({
    rows,
    eligibleRows,
    query: routeSearch.q,
    elements: refs,
    listRef,
    measurements,
    onHiddenFocus,
  });
  const renderedRows = presentation.rows;
  // The windowed list: the presented rows, plus section chrome in a stream.
  const items = useMemo<ListItem[]>(
    () =>
      stream
        ? interleaveStream(
            streamSnapshot.sections,
            streamSnapshot.rowSection,
            renderedRows,
          )
        : renderedRows.map((row) => ({ kind: "row", key: row.key, row })),
    [stream, streamSnapshot, renderedRows],
  );
  const previousVisibleDepth = useRef(deepestVisibleDepth);
  // Expansion preserves the view. After collapse's native clamp, reveal the
  // focused parent only if it is completely outside the remaining viewport.
  useLayoutEffect(() => {
    const shrank = deepestVisibleDepth < previousVisibleDepth.current;
    previousVisibleDepth.current = deepestVisibleDepth;
    if (!shrank) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement) revealOutlineRow(active, true);
  }, [deepestVisibleDepth]);
  // Mirror `rows` into the selection-fill module (2e-2) so each row's own
  // `useSelectionFill` read covers its visible descendants, not just a selected
  // root -- the flat list has no DOM nesting for a root's tint to paint behind
  // its children. See selection-fill.ts.
  useSyncSelectionFillRows(rows);

  // Landing the caret when spotlight turns ON: a node already
  // holding focus keeps it (the engine centers it); otherwise the zoom root's
  // title, else the first VISIBLE row, gets the caret at line start. The
  // rows[0] here is the true first row -- a DOM query would find the first
  // MOUNTED row, which mid-scroll is some middle bullet. A mounted target
  // focuses directly; an off-window first row rides the same pendingFocus
  // mount-claim path a structural edit uses. The prev-ref latch keeps this to
  // the flip event: mounting with the mode already on (page load, zoom) never
  // yanks the caret.
  const prevSpotlight = useRef(spotlight);
  useEffect(() => {
    // iOS leaves the caret where it is when Spotlight turns on.
    if (hasNativeHost()) return;
    // Hold the flip while the skeleton is up: consuming the latch during
    // loading would strand the caret landing (the effect re-fires once data
    // arrives, finds `was === true`, and returns -- no lit line, ever).
    if (loading) return;
    const was = prevSpotlight.current;
    prevSpotlight.current = spotlight;
    if (!spotlight || was) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.classList.contains("node-text"))
      return;
    const key = zoomedNode ? zoomedNode.id : (rows[0]?.key ?? null);
    if (!key) return;
    pendingFocus.current = key;
    pendingFocusAtStart.current = true;
    const el = refs.get(key);
    if (el) {
      el.focus();
      applyPendingCaret(el, key, true);
      pendingFocus.current = null;
      pendingFocusAtStart.current = false;
    } else if (!scrollRowIntoView(key)) {
      pendingFocus.current = null;
      pendingFocusAtStart.current = false;
      clearPendingCaretOffset();
    }
  }, [
    spotlight,
    loading,
    zoomedNode,
    rows,
    refs,
    pendingFocus,
    pendingFocusAtStart,
  ]);
  // scrollMargin = the list's offset inside the scroll surface (title + padding).
  // Measure per zoom view and when loading ends: the initial
  // layout effect can run while the skeleton is mounted and listRef is unset.
  const [scrollMargin, setScrollMargin] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(() =>
    hasWindow() ? window.innerHeight : 0,
  );
  // One section's page: a screen below the header, minus a peek of the next
  // section's title.
  const streamPage = viewportHeight - STREAM_PEEK;
  // The first index of each section's items, for page-end sizing.
  const sectionStarts = useMemo(() => {
    const m = new Map<string, number>();
    items.forEach((item, i) => {
      if (item.kind === "title" || item.kind === "placeholder")
        m.set(item.section, i);
    });
    return m;
  }, [items]);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => {
      const el = listRef.current;
      if (el)
        setScrollMargin(
          el.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop,
        );
      setViewportHeight(scroller.clientHeight);
    };
    measure();
    window.addEventListener("resize", measure);
    // Re-measure when the header resizes (the tag-filter subheader is a
    // query-param change, not a remount, so the deps below never fire for it).
    const header = headerRef.current;
    const ro = hasResizeObserver() ? new ResizeObserver(measure) : null;
    ro?.observe(scroller);
    // Spotlight animates content padding without resizing the scroll viewport.
    // Its changing list offset must reach the virtualizer before rows unmount.
    ro?.observe(scroller.firstElementChild!, { box: "border-box" });
    if (header) ro?.observe(header);
    const titleBody = document.querySelector("[data-title-body]");
    if (titleBody) ro?.observe(titleBody);
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [rootId, zoomedNode?.id, stream, loading]);
  // row key -> flat index, for virtual-nav's off-screen scroll. Keyed by the
  // render ADDRESS (row.key), not the bare id: a source descendant appears under
  // every instance, so scrollRowIntoView/virtualRowRect must resolve the exact
  // row. key === id for every mirror-free row, so the lookup is
  // unchanged for the 99% outline. Rebuilt only when the flat list changes
  // identity (structure), not on keystrokes.
  const rowIndex = useMemo(() => {
    const m = new Map<string, number>();
    items.forEach((item, i) => {
      if (item.kind !== "row" || !presentation.exiting.has(item.key))
        m.set(item.key, i);
    });
    return m;
  }, [items, presentation.exiting]);
  // The item a stream load holds in place on screen (see maybeExtend).
  const heldRef = useRef<{
    key: string;
    top: number;
    scrollY: number;
  } | null>(null);
  // Navigation owns the title, not the caret it optionally lands. Keep that
  // ownership through lazy measurements until a new user gesture takes over.
  const titleAnchorRef = useRef<{
    section: string;
    focusKey?: string;
    releaseSpotlight: () => void;
  } | null>(null);
  // A stream load is dispatched and not yet committed (see maybeExtend).
  const extendingRef = useRef(false);
  const releaseTitle = useCallback(() => {
    const anchor = titleAnchorRef.current;
    anchor?.releaseSpotlight();
    titleAnchorRef.current = null;
    headerRef.current?.removeAttribute("data-title-anchored");
    // A dispatched load can commit after this release. Keep its correction: a
    // reading hold stays, and a held title stays where it is as a reading row.
    if (!extendingRef.current) heldRef.current = null;
    else if (anchor) {
      const i = sectionStartsRef.current.get(anchor.section);
      const el =
        i === undefined
          ? null
          : listRef.current?.querySelector<HTMLElement>(
              `:scope > li[data-index="${i}"]`,
            );
      heldRef.current =
        el && i !== undefined
          ? {
              key: itemsRef.current[i]!.key,
              top: el.getBoundingClientRect().top,
              scrollY: scrollRef.current!.scrollTop,
            }
          : null;
    }
    return anchor !== null;
  }, []);
  useLayoutEffect(() => {
    if (!stream) releaseTitle();
  }, [stream, releaseTitle]);
  useLayoutEffect(
    () => () => {
      releaseTitle();
      openedStreamRef.current = false;
      landedLastRef.current = null;
    },
    [releaseTitle],
  );
  const resetScrollGestureRef = useRef<(() => void) | null>(null);
  // A new getItemKey invalidates the virtualizer's geometry for EVERY loaded
  // item, even when the keys are unchanged. Scroll-only renders must reuse it.
  // Rotate both callbacks when page geometry changes: estimateSize alone is
  // not a measurement-cache dependency in TanStack Virtual.
  const sizing = useMemo(
    () => ({
      getItemKey: (i: number) => items[i]?.key ?? i,
      estimateSize: (i: number) => {
        const item = items[i];
        if (!item || item.kind === "row") return ROW_ESTIMATE;
        if (item.kind !== "end") return STREAM_ESTIMATE[item.kind];
        // Estimate an unmeasured section at its full page height, so loading
        // earlier sections does not move the day in view.
        const first = sectionStarts.get(item.section);
        if (first === undefined) return 0;
        let above = 0;
        for (let j = first; j < i; j++) {
          const prior = items[j]!;
          above +=
            prior.kind === "row" ? ROW_ESTIMATE : STREAM_ESTIMATE[prior.kind];
        }
        return Math.max(
          i < items.length - 1 ? STREAM_ESTIMATE.end : 0,
          streamPage - above,
        );
      },
    }),
    [items, sectionStarts, streamPage],
  );
  const observeScrollRef = useRef<
    ((offset: number, isScrolling: boolean) => void) | null
  >(null);
  // Keys of rows above the window with no settled height, mounted to be
  // measured.
  const warmRef = useRef<ReadonlyArray<string | number>>([]);
  const [, setWarmTick] = useState(0);
  // This component already opts out of React Compiler for the virtualizer.
  // eslint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLLIElement>({
    getScrollElement: () => scrollRef.current,
    observeElementOffset: (instance, onChange) => {
      observeScrollRef.current = onChange;
      const cleanup = observeElementOffset(instance, onChange);
      return () => {
        observeScrollRef.current = null;
        cleanup?.();
      };
    },
    // Keep the row holding the caret mounted even outside the window. Loading
    // sections above it renders once at the old scroll offset before the
    // offset is corrected; unmounting the focused row there would drop the
    // caret.
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      // Only a stream needs this; outside one a focused row scrolled out of
      // the window unmounts as before (a filter relies on it).
      if (!stream) {
        const warm = warmRef.current
          .map((key) => rowIndex.get(String(key)))
          .filter((i): i is number => i !== undefined && !indexes.includes(i));
        return warm.length
          ? [...new Set([...warm, ...indexes])].sort((x, y) => x - y)
          : indexes;
      }
      // The same for the item a stream load is holding in place.
      const anchor = titleAnchorRef.current;
      const keep = [
        hasWindow() ? findFocusedId() : null,
        // Empty-day drafts have no registered node yet. Their shell can
        // change index during a prepend, so keep it by its stable key.
        hasWindow()
          ? document.activeElement?.getAttribute("data-entry-key")
          : null,
        heldRef.current?.key,
        anchor?.focusKey,
      ]
        .map((key) => (key ? rowIndex.get(key) : undefined))
        .concat(anchor ? sectionStarts.get(anchor.section) : undefined)
        .filter((i): i is number => i !== undefined && !indexes.includes(i));
      return keep.length
        ? [...new Set([...indexes, ...keep])].sort((a, b) => a - b)
        : indexes;
    },
    count: items.length,
    ...sizing,
    // Mount the zoom-out landing window before the browser captures the new
    // view. Scrolling an unmounted pivot in a passive effect is too late for
    // the shared-element morph. Hidden descendants land on a visible ancestor.
    initialOffset: () => {
      if (!stream && savedOffset != null) return savedOffset;
      if (!pivotId || pivotId === rootId) return 0;
      const index = getTreeIndex();
      let target: string | null = pivotId;
      let guard = index.byId.size + 1;
      while (target !== null && guard-- > 0) {
        const i = rowIndex.get(target);
        if (i !== undefined) {
          let offset = scrollMargin;
          for (let j = 0; j < i; j++) offset += sizing.estimateSize(j);
          return Math.max(0, offset - viewportHeight / 4);
        }
        if (target === rootId) break;
        target = index.byId.get(target)?.parentId ?? null;
      }
      return 0;
    },
    // Landing can replace a measured window during history restoration. Batch
    // observer-driven row changes in a frame to avoid resize feedback loops.
    useAnimationFrameWithResizeObserver: true,
    overscan: 8,
    scrollMargin,
    // Seed the viewport size so the FIRST paint already has a non-empty window.
    // Without it the virtualizer starts at a 0-height rect and renders no
    // rows until it observes the window a frame later -- a gap that, under heavy
    // load, can outlast a "row is visible" assertion (and shows a blank flash).
    initialRect: hasWindow()
      ? { width: window.innerWidth, height: window.innerHeight }
      : undefined,
  });
  const virtualItems = virtualizer.getVirtualItems();
  // A row's ref is measured before its text is decorated, so a wrapped row
  // first reports one line. Measure mounted rows again after their commit and
  // before it paints. Left to the resize observer, the correction lands a
  // frame later, which iOS shows as a jump while a scroll holds it back.
  const freshRows = useRef<HTMLLIElement[]>([]);
  // Rows measured with their text in place. A row that unmounts between its
  // ref and this second measure keeps its one-line height in the size cache.
  const settledRows = useRef(new Set<string | number | bigint>());
  // While a number, the scroll corrections for re-measured rows add up here
  // for one write. The virtualizer writes and renders the list once per row.
  const warmShift = useRef<number | null>(null);
  const measureRow = useCallback(
    (el: HTMLLIElement | null) => {
      virtualizer.measureElement(el);
      if (el) freshRows.current.push(el);
    },
    [virtualizer],
  );
  useLayoutEffect(() => {
    if (!freshRows.current.length) return;
    queueMicrotask(() => {
      const sizes = freshRows.current
        .splice(0)
        .filter((el) => el.isConnected)
        .map((el) => [Number(el.dataset.index), el.offsetHeight] as const);
      if (!sizes.length) return;
      flushSync(() => {
        for (const [index, height] of sizes) {
          virtualizer.resizeItem(index, height);
          settledRows.current.add(virtualizer.options.getItemKey(index));
        }
        const shift = warmShift.current;
        warmShift.current = null;
        const scroller = scrollRef.current;
        if (!shift || !scroller || !listRef.current) return;
        // The list takes its new height in this commit. Give it that height
        // now, or a write near the end is clamped to the old one.
        listRef.current.style.height = `${virtualizer.getTotalSize()}px`;
        scroller.scrollTop += shift;
        observeScrollRef.current?.(scroller.scrollTop, false);
      });
    });
  });
  // iOS holds a scroll correction back while a finger or its momentum moves
  // the list. A row first measured as it arrives then moves the text on screen,
  // and the held corrections move the page again once it settles. So measure
  // the rows above the window while the list is still: their correction lands
  // in the same paint. Landing at the top leaves nothing above to measure.
  useEffect(() => {
    if (stream || !hasWindow()) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    let timer = 0;
    let touching = false;
    const step = () => {
      timer = 0;
      if (touching || virtualizer.isScrolling) return arm();
      const batch: Array<string | number> = [];
      const first = virtualizer.range?.startIndex ?? 0;
      for (let i = first - 1; i >= 0 && batch.length < WARM_BATCH; i--) {
        const key = sizing.getItemKey(i);
        if (!settledRows.current.has(key)) batch.push(key);
      }
      if (!batch.length && !warmRef.current.length) return;
      warmRef.current = batch;
      // Mount and measure in this task. A scroll that starts before a later
      // render would have these corrections held back like any other.
      flushSync(() => setWarmTick((tick) => tick + 1));
      // The list is still, so these rows can share one correction. Their
      // second measure runs in a microtask queued by that commit.
      warmShift.current = 0;
      queueMicrotask(() => {
        warmShift.current = null;
      });
      if (batch.length) arm();
    };
    function arm() {
      window.clearTimeout(timer);
      timer = window.setTimeout(step, WARM_IDLE_MS);
    }
    const onTouch = (e: TouchEvent) => {
      touching = e.touches.length > 0;
      arm();
    };
    arm();
    const passive = { passive: true } as const;
    scroller.addEventListener("scroll", arm, passive);
    scroller.addEventListener("touchstart", onTouch, passive);
    scroller.addEventListener("touchend", onTouch, passive);
    scroller.addEventListener("touchcancel", onTouch, passive);
    return () => {
      window.clearTimeout(timer);
      scroller.removeEventListener("scroll", arm);
      scroller.removeEventListener("touchstart", onTouch);
      scroller.removeEventListener("touchend", onTouch);
      scroller.removeEventListener("touchcancel", onTouch);
    };
  }, [stream, virtualizer, sizing]);
  // Native restores a saved outline offset after wrapped rows have real sizes.
  const initialLanding = useRef(
    restoredScroll == null ? routeState.outlineLanding : undefined,
  );
  const landing = !stream && virtualItems.length > 0;
  useLayoutEffect(() => {
    if (!landing || !hasNativeHost()) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const restoreOffset = savedOffsetRef.current;
    queueMicrotask(() => {
      if (!listRef.current || !scroller.isConnected) return;
      const sizes = Array.from(
        virtualizer.elementsCache.values(),
        (row) => [Number(row.dataset.index), row.offsetHeight] as const,
      );
      flushSync(() => {
        for (const [index, height] of sizes)
          virtualizer.resizeItem(index, height);
      });
      if (restoreOffset != null) {
        // Leaving an edit drops keyboard padding. Use a floor rather than extra
        // margin so late attachment sizes consume the gap.
        const missing =
          restoreOffset + scroller.clientHeight - scroller.scrollHeight;
        const region = scroller.firstElementChild;
        if (
          region instanceof HTMLElement &&
          missing > 0 &&
          missing <= window.innerHeight / 2
        )
          region.style.minHeight =
            "max(50vh, " + (region.offsetHeight + missing) + "px)";
        scroller.scrollTop = restoreOffset;
        // Rows outside this window still have estimated heights. Anchor the
        // child where it was tapped, even if those estimates changed.
        const anchor = initialLanding.current;
        if (anchor?.y != null) {
          const row = refs.get(anchor.child);
          if (row)
            scroller.scrollTop += row.getBoundingClientRect().top - anchor.y;
        }
      }
    });
  }, [landing, virtualizer, refs]);
  // `--indent-step` spaces the indent guides one level apart (styles.css).
  const listStyle: CSSProperties & { "--indent-step": string } = {
    position: "relative",
    height: virtualizer.getTotalSize(),
    "--indent-step": `${INDENT_PX}px`,
  };
  useLayoutEffect(() => {
    // A provider can finish loading while the user types farther down the
    // outline. Anchor that editor, not only rows above the viewport.
    const anchors: NonNullable<
      typeof virtualizer.shouldAdjustScrollPositionOnItemSizeChange
    > = (item, _delta, instance) => {
      if (titleAnchorRef.current || heldRef.current) return false;
      const focused =
        document.activeElement?.closest<HTMLElement>("li[data-index]");
      const editing = document.activeElement?.matches(".node-text");
      const offset = instance.scrollOffset ?? 0;
      if (editing && focused) {
        const index = Number(focused.dataset.index);
        if (!streamRef.current) return item.index < index;
        // Streams keep an offscreen editor mounted. Once the reader has
        // scrolled away, that editor no longer owns the viewport.
        const row = instance.measurementsCache[index];
        if (
          row &&
          row.end > offset &&
          row.start < offset + (instance.scrollRect?.height ?? 0)
        )
          return item.index < row.index;
      }
      return item.start < offset;
    };
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (
      item,
      delta,
      instance,
    ) => {
      if (!anchors(item, delta, instance)) return false;
      if (warmShift.current === null) return true;
      warmShift.current += delta;
      return false;
    };
    return () => {
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined;
    };
  }, [virtualizer]);
  useLayoutEffect(() => {
    if (!stream) return;
    // A content measurement changes its page's filler in this commit. Seat
    // that inverse size change before paint, not in a later ResizeObserver
    // delivery that would briefly shift every following day. Leave React's
    // commit before the virtualizer synchronously notifies its subscribers.
    queueMicrotask(() => {
      const ends = listRef.current?.querySelectorAll<HTMLLIElement>(
        ':scope > li[data-stream-item="end"]',
      );
      for (const el of ends ?? []) {
        const index = Number(el.dataset.index);
        if (
          virtualizer.measurementsCache[index]?.size !==
          Number.parseFloat(el.style.minHeight)
        )
          virtualizer.resizeItem(index, el.offsetHeight);
      }
    });
  });
  useLayoutEffect(() => {
    measurements.current = virtualizer.measurementsCache;
    presentation.animateMounted();
  });
  // A virtualized row can disconnect without bubbling blur. Reconcile after
  // refs finish detaching/reattaching, not during an inline ref's transient null.
  useLayoutEffect(() => {
    // A row still waiting for its queued focus keeps its retention.
    if (
      focusedFilterKey !== null &&
      findFocusedId() !== focusedFilterKey &&
      pendingFocus.current !== focusedFilterKey
    ) {
      setFocusedFilterKey(null);
    }
  }, [focusedFilterKey, findFocusedId, pendingFocus, filter, virtualItems]);

  // After zoom focus settles, release the exception on blur or unchecking.
  // The normal completion transition then owns the fade and closing the gap.
  useEffect(() => {
    if (!returnKey) return;
    const index = getTreeIndex();
    const contentId = isMirrorsEnabled()
      ? trueSourceOf(index, returnKey)
      : returnKey;
    if (
      showCompleted ||
      !index.byId.get(contentId)?.completed ||
      (findFocusedId() !== returnKey && pendingFocus.current !== returnKey)
    )
      setReturnKey(null);
  }, [
    returnKey,
    showCompleted,
    focusedFilterKey,
    rows,
    findFocusedId,
    pendingFocus,
  ]);

  const presentationReady = useMemo(
    () => rows.every((row) => rowIndex.has(row.key)),
    [rows, rowIndex],
  );
  const rowIndexRef = useRef(rowIndex);
  useLayoutEffect(() => {
    rowIndexRef.current = rowIndex;
  }, [rowIndex]);
  // Read the new virtual positions and filter together, after useSyncViewFilter.
  useEffect(() => {
    refreshDragRows(rowIndex, stream ? null : zoomRows);
  }, [rowIndex, refreshDragRows, stream, zoomRows]);
  // useLayoutEffect (not useEffect): the post-navigation focus/flash effects in
  // useZoomNavigation and FocusPass are passive and read this bridge via
  // scrollRowIntoView. The editor remounts per zoom view, so on a cross-zoom
  // "/move Go" (or zoom-out) the prior editor's cleanup already nulled `nav`;
  // wiring it in the layout phase guarantees it's set before those passive
  // effects run, so an off-screen target is actually scrolled in rather than
  // silently dropped. The row index is also published in the layout phase,
  // before a focus pass can resolve a newly inserted or reparented address.
  useLayoutEffect(() => {
    setVirtualNav({
      scrollToIndex: (i, opts) => virtualizer.scrollToIndex(i, opts),
      indexOf: (id) => rowIndexRef.current.get(id) ?? -1,
      measurementAt: (i) => virtualizer.measurementsCache[i],
    });
    return () => setVirtualNav(null);
  }, [virtualizer]);

  // Refine zoom-out after the landing focus and row text have mounted. The
  // initial ref measurements precede decoration, so wrapped rows can still have
  // empty-span heights. Measure this window before positioning the return node,
  // rather than letting a later ResizeObserver move it down during the morph.
  useEffect(() => {
    if (!pivotId || pivotId === rootId) return;
    const scroller = scrollRef.current;
    const target = document.activeElement;
    if (!(target instanceof HTMLElement) || !scroller?.contains(target)) return;
    const scrollTop = scroller.scrollTop;
    queueMicrotask(() => {
      // History restoration can run between this effect and the refinement.
      // Its saved position wins over the new-navigation landing.
      if (!target.isConnected || scroller.scrollTop !== scrollTop) return;
      const sizes = Array.from(
        listRef.current?.querySelectorAll<HTMLLIElement>(
          ":scope > li[data-index]",
        ) ?? [],
        (row) => [Number(row.dataset.index), row.offsetHeight] as const,
      );
      flushSync(() => {
        for (const [index, height] of sizes)
          virtualizer.resizeItem(index, height);
      });
      scroller.scrollBy({
        top:
          target.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          scroller.clientHeight / 4,
        behavior: "instant",
      });
    });
    // One landing per route mount, never re-center while the user edits.
    // eslint-disable-next-line react-doctor/exhaustive-deps
  }, []);

  // --- View stream behavior ---------------------------------------
  // Event-time reads go through refs, like the commands: the scroll listener
  // and bridges stay mounted across renders.
  const itemsRef = useRef(items);
  const sectionStartsRef = useRef(sectionStarts);
  const streamRef = useRef(stream);
  const snapshotRef = useRef(streamSnapshot);
  const rangeRef = useRef(range);
  const previousWindow = useRef({ virtualItems, viewportHeight });
  useLayoutEffect(() => {
    // A synced branch change or a resize can move rows without a single
    // ResizeObserver delivery. Recover their position from the last paint.
    const previous = previousWindow.current;
    const resized = previous.viewportHeight !== viewportHeight;
    const scroller = scrollRef.current;
    const held = heldRef.current;
    if (held && !rowIndex.has(held.key)) {
      // A prepend can coincide with a placeholder becoming a title, or
      // reverting on rollback. The section still owns the same position.
      const old = itemsRef.current.find((item) => item.key === held.key);
      const replacement =
        old?.kind === "placeholder" || old?.kind === "title"
          ? sectionStarts.get(old.section)
          : undefined;
      if (replacement !== undefined) held.key = items[replacement]!.key;
      else heldRef.current = null;
    }
    if (
      stream &&
      scroller &&
      !titleAnchorRef.current &&
      !heldRef.current &&
      // A reorder moves the dropped row, not the reading position.
      (resized || items.length !== itemsRef.current.length)
    ) {
      const scrollY = scroller.scrollTop;
      const focus = findFocusedId();
      const visible = previous.virtualItems.filter(({ index, start, end }) => {
        const old = itemsRef.current[index];
        return (
          old &&
          old.kind !== "end" &&
          old.kind !== "fold" &&
          rowIndex.has(old.key) &&
          end > scrollY &&
          start < scrollY + previous.viewportHeight
        );
      });
      const reading =
        visible.find((row) => row.key === focus) ??
        visible.find((row) => row.start >= scrollY) ??
        visible[0];
      if (
        reading &&
        (resized || rowIndex.get(String(reading.key)) !== reading.index)
      ) {
        heldRef.current = {
          key: String(reading.key),
          top: scroller.getBoundingClientRect().top + reading.start - scrollY,
          scrollY,
        };
      }
    }
    previousWindow.current = { virtualItems, viewportHeight };
    itemsRef.current = items;
    sectionStartsRef.current = sectionStarts;
    streamRef.current = stream;
    snapshotRef.current = streamSnapshot;
    rangeRef.current = range;
  });

  /** The section at the top of the scrolling editor. */
  const sectionInView = useCallback((): string | null => {
    const cache = virtualizer.measurementsCache;
    const line = scrollRef.current!.scrollTop + 48 + (hasNativeHost() ? 66 : 0);
    let found: string | null = null;
    for (const [section, i] of sectionStartsRef.current) {
      const m = cache[i];
      if (!m) break;
      if (m.start > line) {
        found ??= section;
        break;
      }
      found = section;
    }
    return found;
  }, [virtualizer]);

  // Load more sections near either edge. Prepending holds the item at the top
  // of the viewport in place: the layout effect below scrolls by exactly the
  // height the new sections added above it.
  const deferPrependRef = useRef(false);
  // The section the stream opens on, and the `?day=` still being restored.
  // While a restore is pending the URL keeps its `?day=` (see the URL effect).
  const routeSearchDayRef = useRef(initial?.day ?? null);
  const restoringDayRef = useRef(initial?.day ?? null);
  const plannedRef = useRef(initial !== null);
  const latestSearchDayRef = useRef(routeSearch.day ?? null);
  latestSearchDayRef.current = routeSearch.day ?? null;
  const maybeExtend = useCallback(() => {
    if (!streamRef.current || extendingRef.current) return;
    // Do not extend the background stream while a modal sheet is in use.
    // Resume on the next scroll after it closes.
    if (document.querySelector(".menu-sheet[data-open]")) return;
    const snapshot = snapshotRef.current;
    const list = itemsRef.current;
    const cache = virtualizer.measurementsCache;
    const first = cache[0];
    const last = cache[cache.length - 1];
    if (!first || !last || cache.length !== list.length) return;
    const scroller = scrollRef.current!;
    const y = scroller.scrollTop;
    const vh = scroller.clientHeight;
    if (!snapshot.atStart && y - first.start < vh * 1.5) {
      // iOS cancels momentum on a programmatic scroll write. Defer insertion
      // AND its compensation until idle, not just the compensating scroll.
      if (deferPrependRef.current) return;
      const top = y;
      let held = 0;
      for (let i = 0; i < cache.length; i++) {
        if (cache[i]!.start <= top) held = i;
        else break;
      }
      // Page-end padding and folded runs can change during a prepend. Hold
      // the next content row instead, through all of its late measurements.
      while (
        held < list.length - 1 &&
        (list[held]!.kind === "end" || list[held]!.kind === "fold")
      )
        held++;
      if (!titleAnchorRef.current && !heldRef.current) {
        const el = listRef.current?.querySelector<HTMLElement>(
          `:scope > li[data-index="${held}"]`,
        );
        heldRef.current = {
          key: list[held]!.key,
          top: el
            ? el.getBoundingClientRect().top
            : scroller.getBoundingClientRect().top + cache[held]!.start - y,
          scrollY: y,
        };
      }
      extendingRef.current = true;
      setRange((r) => ({ ...r, before: r.before + STREAM_CHUNK }));
    } else if (
      !snapshot.atEnd &&
      last.start + last.size - (y + vh) < vh * 1.5
    ) {
      extendingRef.current = true;
      setRange((r) => ({ ...r, after: r.after + STREAM_CHUNK }));
    }
  }, [virtualizer]);
  useLayoutEffect(() => {
    extendingRef.current = false;
    // Keep loading while still near an edge (a short stretch, or the first
    // load above the anchor right after mount).
    const frame = requestAnimationFrame(maybeExtend);
    return () => cancelAnimationFrame(frame);
    // Runs once per committed range change: `items` is that range's list.
    // eslint-disable-next-line react-doctor/exhaustive-deps
  }, [range, stream]);

  const jumpToSection = useCallback(
    (key: string, focusKey?: string) => {
      const active = streamRef.current;
      const offset = active?.offsetOf(key);
      if (offset === null || offset === undefined) return false;
      releaseTitle();
      resetScrollGestureRef.current?.();
      titleAnchorRef.current = {
        section: key,
        focusKey,
        releaseSpotlight: holdSpotlightScroll(),
      };
      headerRef.current?.setAttribute("data-title-anchored", "");
      restoringDayRef.current = null;
      heldRef.current = null;
      const { before, after } = rangeRef.current;
      if (offset < -before || offset > after)
        setRange({
          before: Math.max(before, -offset + STREAM_CHUNK),
          after: Math.max(after, offset + STREAM_CHUNK),
        });
      // Also commit an already expanded target: its title and optional offscreen
      // focus row must enter the virtual range before the layout effect runs.
      setExpanded((prev) => new Set(prev).add(key));
      return true;
    },
    [releaseTitle],
  );

  // Cold load: the stream became ready after mount. Plan the opening now.
  useLayoutEffect(() => {
    if (!stream || plannedRef.current) return;
    plannedRef.current = true;
    const plan = planStreamOpening(stream, latestSearchDayRef.current);
    routeSearchDayRef.current = plan.day;
    restoringDayRef.current = plan.day;
    setRange(plan.range);
  }, [stream]);
  const openedStreamRef = useRef(false);
  useLayoutEffect(() => {
    if (!stream || openedStreamRef.current) return;
    openedStreamRef.current = true;
    // Zoom/pivot and /move -> Go own a row landing, including when the stream
    // mapping arrives later. The navigation hook records that intent first.
    if (rowNavigation.current) return;
    jumpToSection(routeSearchDayRef.current ?? stream.anchor);
    restoringDayRef.current = routeSearchDayRef.current;
  }, [stream, jumpToSection, rowNavigation]);

  // One correction owns measurements: a navigation title, or the reading row
  // held by a prepend or resize. Either releases before the next user gesture.
  useLayoutEffect(() => {
    const anchor = titleAnchorRef.current;
    const held = heldRef.current;
    if ((!anchor && !held) || !stream) return;
    const i = anchor
      ? sectionStarts.get(anchor.section)
      : rowIndex.get(held!.key);
    if (i === undefined) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `:scope > li[data-index="${i}"]`,
    );
    const start = virtualizer.measurementsCache[i]?.start;
    const scroller = scrollRef.current!;
    const viewportTop = scroller.getBoundingClientRect().top;
    const target = anchor
      ? viewportTop + (hasNativeHost() ? 66 : 0)
      : held!.top;
    const delta = el
      ? el.getBoundingClientRect().top - target
      : start === undefined
        ? 0
        : viewportTop + start - scroller.scrollTop - target;
    if (Math.abs(delta) >= 1)
      scroller.scrollBy({ top: delta, behavior: "instant" });
    if (held) held.scrollY = scroller.scrollTop;
    if (anchor?.focusKey) {
      const focus =
        items[i]?.kind === "placeholder" && items[i].key === anchor.focusKey
          ? el?.querySelector<HTMLElement>("[data-stream-entry]")
          : refs.get(anchor.focusKey);
      if (focus) {
        focus.focus({ preventScroll: true });
        placeCaretAtEnd(focus);
        anchor.focusKey = undefined;
      }
    }
  });

  // Publish the section in view and load at the edges. Settling only resumes
  // deferred prepends; it must not move the user's reading/drop position.
  useEffect(() => {
    if (!stream) {
      setStreamView(null);
      return;
    }
    const scroller = scrollRef.current!;
    const publish = () => {
      const inView = sectionInView();
      if (inView) setStreamView({ anchor: stream.anchor, inView });
    };
    let touching = false;
    let swiping = false;
    let pointing = false;
    let settle = 0;
    resetScrollGestureRef.current = () => {
      touching = false;
      swiping = false;
      pointing = false;
      deferPrependRef.current = false;
      window.clearTimeout(settle);
    };
    const markGesture = (event: WheelEvent | TouchEvent) => {
      swiping = event.type === "touchmove";
      // A passive wheel listener can already see the new position. Release
      // the landing before notifying the virtualizer or its synchronous
      // render will pull the reader back to the title.
      if (releaseTitle()) observeScrollRef.current?.(scroller.scrollTop, true);
      // The user scrolling ends a `?day=` restore: the URL follows them now.
      restoringDayRef.current = null;
      // A continuous wheel gesture can outlast the whole loaded window.
      // Load ahead without waiting for idle, except during touch or drag.
      if ("deltaY" in event && event.deltaY < 0 && !touching && !pointing) {
        deferPrependRef.current = false;
        maybeExtend();
      }
    };
    const onSettled = () => {
      if (touching || pointing) return;
      swiping = false;
      deferPrependRef.current = false;
      maybeExtend();
    };
    const settleGesture = () => {
      window.clearTimeout(settle);
      // A mobile keyboard can still send text to a virtualized editor after
      // a swipe. End editing without picking a new destination for the user.
      const editor = document.activeElement;
      if (
        swiping &&
        getEditorFeatures().dayStream &&
        editor instanceof HTMLElement &&
        editor.isContentEditable &&
        scroller.contains(editor)
      ) {
        const rect = editor.getBoundingClientRect();
        const bounds = scroller.getBoundingClientRect();
        const viewport = window.visualViewport;
        const bottom = viewport
          ? viewport.offsetTop + viewport.height
          : innerHeight;
        if (
          rect.bottom <= Math.max(bounds.top, viewport?.offsetTop ?? 0) ||
          rect.top >= Math.min(bounds.bottom, bottom)
        ) {
          editor.blur();
          // WebKit can still insert text at a retained selection after blur.
          const selection = window.getSelection();
          if (selection && editor.contains(selection.anchorNode))
            selection.removeAllRanges();
        }
      }
      // At the loaded edge there's no more momentum to interrupt. Give the
      // next swipe room even if it arrives before the idle timer would fire.
      if (swiping && scroller.scrollTop === 0) onSettled();
      else settle = window.setTimeout(onSettled, 180);
    };
    const onScroll = () => {
      // A scrollbar drag or keyboard scroll can continue without another
      // pointer/key event. Release a reading hold, but keep a dispatched
      // prepend's compensation relative to the newly revealed position.
      const held = heldRef.current;
      if (held) {
        const moved = scroller.scrollTop - held.scrollY;
        if (Math.abs(moved) >= 1) {
          if (extendingRef.current) {
            held.top -= moved;
            held.scrollY = scroller.scrollTop;
          } else heldRef.current = null;
        }
      }
      deferPrependRef.current = true;
      publish();
      maybeExtend();
      settleGesture();
    };
    const onTouchStart = () => {
      touching = true;
      swiping = false;
      heldRef.current = null;
      deferPrependRef.current = true;
      window.clearTimeout(settle);
    };
    const onTouchEnd = () => {
      touching = false;
      settleGesture();
    };
    const onEdit = (e: Event) => {
      if (!(e.target instanceof HTMLElement && e.target.isContentEditable))
        return;
      if (!releaseTitle()) return;
      // Today can focus a last child far below its title. WebKit does not
      // always reveal it on input-only edits, so hand off to the caret once.
      const { y } = caretPosition(e.target);
      const viewport = window.visualViewport;
      const top =
        Math.max(
          scroller.getBoundingClientRect().top,
          viewport?.offsetTop ?? 0,
        ) +
        (parseFloat(getComputedStyle(e.target).lineHeight) || 24) +
        8;
      const bar = document.querySelector("[data-mobile-bar]");
      const barRect = bar?.getBoundingClientRect();
      const viewportBottom =
        (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
      // A viewport shrink can beat the toolbar's React commit. Reserve its
      // bottom inset in the live viewport, not in its still-tall fixed frame.
      const frameBottom = bar?.parentElement?.getBoundingClientRect().bottom;
      const frameOverflow =
        (viewport?.scale ?? 1) > 1
          ? 0 // The toolbar deliberately does not follow pinch zoom.
          : Math.max(0, (frameBottom ?? viewportBottom) - viewportBottom);
      const bottom =
        Math.min(
          viewportBottom,
          barRect?.height ? barRect.top - frameOverflow : Infinity,
        ) - 8;
      const delta = y < top || y > bottom ? y - (top + bottom) / 2 : 0;
      if (!delta) return;
      const from = scroller.scrollTop;
      scroller.scrollBy({ top: delta, behavior: "instant" });
      // Keep a hold on the revealed caret, not where the title left it.
      const held = heldRef.current;
      if (held) {
        held.top -= scroller.scrollTop - from;
        held.scrollY = scroller.scrollTop;
      }
      // A late prepend measurement can beat the native scroll event. Publish
      // the reveal through the offset observer so compensation AND the mounted
      // window use the new position, after the reading hold has moved with it.
      // Notification can synchronously commit a pending prepend and move the
      // reading hold again. Reconcile that position before another input can
      // release the hold and let measurements compensate from a stale offset.
      let observed: number;
      do {
        observed = scroller.scrollTop;
        observeScrollRef.current?.(observed, true);
      } while (scroller.scrollTop !== observed);
    };
    const onKey = (e: KeyboardEvent) => {
      onEdit(e);
      releaseTitle();
    };
    publish();
    scroller.addEventListener("scroll", onScroll, {
      passive: true,
    });
    window.addEventListener("wheel", markGesture, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", markGesture, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("keydown", onKey, true);
    // Do not move a sticky control out from under the finger before its click.
    const onPointer = (e: PointerEvent) => {
      pointing = true;
      deferPrependRef.current = true;
      window.clearTimeout(settle);
      if (
        !(e.target instanceof Element && headerRef.current?.contains(e.target))
      )
        releaseTitle();
    };
    const onPointerEnd = () => {
      pointing = false;
      settleGesture();
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    window.addEventListener("click", releaseTitle, true);
    for (const event of ["beforeinput", "compositionstart", "input"])
      window.addEventListener(event, onEdit, true);
    return () => {
      resetScrollGestureRef.current = null;
      deferPrependRef.current = false;
      window.clearTimeout(settle);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", markGesture);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", markGesture);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
      window.removeEventListener("click", releaseTitle, true);
      for (const event of ["beforeinput", "compositionstart", "input"])
        window.removeEventListener(event, onEdit, true);
      setStreamView(null);
    };
  }, [stream, sectionInView, maybeExtend, releaseTitle]);
  // The list changing under a still viewport (a section created, a fold
  // opened) can change the section in view too.
  useEffect(() => {
    if (!stream) return;
    const inView = sectionInView();
    if (inView) setStreamView({ anchor: stream.anchor, inView });
  }, [stream, items, sectionInView]);

  // The URL follows the section in view with a replace, so a reload or a
  // shared link returns to it. Only the search param changes: the route's
  // zoom root, and every effect keyed on it, stays put.
  useEffect(() => {
    if (!stream || !inViewSection) return;
    // A `?day=` restore ends once its day is in view. Until then the URL keeps
    // it, so the anchor showing first does not erase the link's destination.
    const restoring = restoringDayRef.current;
    if (restoring !== null) {
      if (inViewSection !== restoring) return;
      restoringDayRef.current = null;
    }
    const day = inViewSection === stream.anchor ? undefined : inViewSection;
    if (routeSearch.day === day) return;
    const timer = window.setTimeout(() => {
      void navigate({
        to: ".",
        search: (prev: OutlineSearch) => ({ ...prev, day }),
        replace: true,
        resetScroll: false,
        state: (prev) => prev,
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [stream, inViewSection, routeSearch.day, navigate]);

  // Bridges for event-time callers: the strip and Today scroll the stream;
  // the caret walk follows the list across sections.
  useLayoutEffect(() => {
    if (!stream) return;
    setStreamScroller(jumpToSection);
    setStreamNeighbor((key, direction) => {
      const list = itemsRef.current;
      const from = rowIndexRef.current.get(key);
      if (from === undefined) return null;
      const step = direction === "up" ? -1 : 1;
      for (let i = from + step; i >= 0 && i < list.length; i += step) {
        const item = list[i]!;
        if (
          (item.kind === "row" || item.kind === "title") &&
          rowIndexRef.current.has(item.key)
        )
          return item.key;
      }
      return null;
    });
    return () => {
      setStreamScroller(null);
      setStreamNeighbor(null);
    };
  }, [stream, jumpToSection]);

  // All write-intent route entries (Today, /today, command search) use the
  // same title-first jump as the header inside an existing stream.
  // Nodes can arrive before the stream's mapping on a cold load. Let stream
  // adoption replace that ordinary landing, including its offscreen focus.
  // Wait for presentation to index the rows before consuming the one-shot
  // landing: the sync snapshot can arrive after the editor has mounted empty.
  const landedLastRef = useRef<"outline" | "stream" | null>(null);
  useEffect(() => {
    if (
      landedLastRef.current === "stream" ||
      (!stream && landedLastRef.current === "outline") ||
      pivotId ||
      !focusLast ||
      !rootId ||
      loading ||
      !presentationReady
    )
      return;
    const children = childrenOf(getTreeIndex(), rootId).filter(
      (n) => !isHidden(n),
    );
    const lastChild = children[children.length - 1];
    if (!lastChild) return;
    landedLastRef.current = stream ? "stream" : "outline";
    if (stream) {
      pendingFocus.current = null;
      jumpToSection(routeSearchDayRef.current ?? stream.anchor, lastChild.id);
      return;
    }
    const el = refs.get(lastChild.id);
    if (!el) {
      if (scrollRowIntoView(lastChild.id)) pendingFocus.current = lastChild.id;
      return;
    }
    el.focus({ preventScroll: true });
    placeCaretAtEnd(el);
    el.scrollIntoView({ block: "nearest" });
  }, [
    stream,
    loading,
    presentationReady,
    rootId,
    focusLast,
    pivotId,
    isHidden,
    refs,
    pendingFocus,
    jumpToSection,
  ]);

  // Without a stream (a filter, or the option off) commands target the zoom
  // root again: a section override left behind would aim them at another day.
  useEffect(() => {
    if (!stream) setViewSectionRoot(null);
  }, [stream]);
  // A root with no node of its own (a plugin's placeholder anchor) targets its
  // anchor section's node once it exists, however it was created, so commands
  // and "is this on screen" checks see the page's real root.
  useEffect(() => {
    if (!stream || zoomedNode !== null || getViewRootId() !== rootId) return;
    const anchorId = stream.resolve(stream.anchor);
    if (anchorId && getTreeIndex().byId.has(anchorId))
      setViewSectionRoot(anchorId);
  }, [stream, zoomedNode, rootId, streamSnapshot.sections]);

  /** Point commands at the section an element belongs to, and keep that
   *  section visible while it is being worked in. */
  const activateSectionAt = (target: EventTarget | null) => {
    if (!stream || !(target instanceof Element)) return;
    const li = target.closest<HTMLElement>("li[data-index]");
    const item = li ? itemsRef.current[Number(li.dataset.index)] : undefined;
    if (!item || item.kind === "fold") return;
    const section =
      item.kind === "row"
        ? snapshotRef.current.rowSection.get(item.key)
        : item.section;
    if (!section) return;
    setViewSectionRoot(stream.resolve(section));
    if (stream.emptyMode !== "show" && !expanded.has(section))
      setExpanded((prev) => new Set(prev).add(section));
  };

  // First keystroke in an empty section starts it: a
  // section with a node gains its first child; one without is created with
  // its seeded entry line. The typed text moves into the new row, and the
  // caret follows it.
  const writingRef = useRef(new Set<string>());
  const [drafts] = useState(() => new Map<string, string>());
  // Typing holds still waiting on a day's creation; unmount cancels them.
  const holdsRef = useRef(new Set<() => void>());
  useEffect(() => {
    const holds = holdsRef.current;
    return () => {
      for (const cancel of holds) cancel();
      holds.clear();
    };
  }, []);
  const writeIntoSection = useCallback(
    (section: string, el: HTMLElement) => {
      if (!stream || writingRef.current.has(section)) return;
      writingRef.current.add(section);
      // Creation is async, and the entry line unmounts as soon as the day exists,
      // which drops focus to the body. Hold characters typed while focus is
      // nowhere, so a fast typist loses nothing. The hold belongs to this one
      // editing interaction: a click, or focus landing anywhere else, ends it
      // and leaves the caret where the user put it.
      let holding = true;
      const hold = (e: KeyboardEvent) => {
        const active = document.activeElement;
        if (active === el) return;
        if (active && active !== document.body) return endHold();
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        drafts.set(section, (drafts.get(section) ?? "") + e.key);
      };
      const onFocusIn = (e: FocusEvent) => {
        if (e.target !== el) endHold();
      };
      const endHold = () => {
        if (!holding) return;
        holding = false;
        document.removeEventListener("keydown", hold, true);
        document.removeEventListener("pointerdown", endHold, true);
        document.removeEventListener("wheel", endHold, true);
        document.removeEventListener("focusin", onFocusIn, true);
        holdsRef.current.delete(endHold);
      };
      document.addEventListener("keydown", hold, true);
      document.addEventListener("pointerdown", endHold, true);
      document.addEventListener("wheel", endHold, {
        capture: true,
        passive: true,
      });
      document.addEventListener("focusin", onFocusIn, true);
      holdsRef.current.add(endHold);
      const release = () => {
        // Read before ending: an ended hold means the user moved on.
        const kept = holding;
        endHold();
        writingRef.current.delete(section);
        return kept;
      };
      const finish = (entryId: string) => {
        const keepCaret = release();
        const text = drafts.get(section) ?? "";
        drafts.delete(section);
        setExpanded((prev) =>
          prev.has(section) ? prev : new Set(prev).add(section),
        );
        const mounted = refs.get(entryId);
        // A seeded entry row is already mounted and empty: fill its DOM before
        // the store write, so the sync effect keeps the caret at the end.
        if (mounted && mounted !== document.activeElement)
          mounted.textContent = text;
        if (keepCaret) {
          setViewSectionRoot(stream.resolve(section));
          commands.setPendingFocus(entryId, text.length);
          if (mounted) {
            mounted.focus();
            applyPendingCaret(mounted, entryId, false);
            pendingFocus.current = null;
          }
        }
        if (text) commands.onTextChange(entryId, text);
      };
      const existing = stream.resolve(section);
      if (existing && getTreeIndex().byId.has(existing)) {
        const entryId = runStructural(() => {
          capture(getTreeIndex(), existing, null, { label: "create" });
          return insertChildAtStart(getTreeIndex(), existing);
        });
        finish(entryId);
        return;
      }
      const placeholder =
        itemsRef.current[sectionStartsRef.current.get(section)!];
      void stream.create(section).then((created) => {
        if (created) finish(created.entryId);
        else if (release() && !el.isConnected)
          jumpToSection(section, placeholder?.key);
      });
    },
    [stream, commands, refs, pendingFocus, drafts, jumpToSection],
  );

  const renderStreamItem = (
    item: Exclude<ListItem, { kind: "row" }>,
    index: number,
    start: number,
  ) => {
    if (!stream) return null;
    const shell = {
      index,
      start,
      scrollMargin: virtualizer.options.scrollMargin,
      measureRef: virtualizer.measureElement,
    };
    if (item.kind === "fold") {
      return (
        <StreamShell
          key={item.key}
          kind="fold"
          section={item.sections[0]!}
          {...shell}
        >
          <StreamFold
            label={stream.foldLabel(item.sections)}
            onExpand={() =>
              setExpanded((prev) => {
                const next = new Set(prev);
                for (const key of item.sections) next.add(key);
                return next;
              })
            }
          />
        </StreamShell>
      );
    }
    if (item.kind === "placeholder") {
      return (
        <StreamShell
          key={item.key}
          kind="placeholder"
          section={item.section}
          {...shell}
        >
          <StreamPlaceholderTitle stream={stream} section={item.section} />
          <StreamEntryLine
            entryKey={item.key}
            section={item.section}
            title={stream.placeholderTitle(item.section)}
            drafts={drafts}
            onWrite={writeIntoSection}
          />
        </StreamShell>
      );
    }
    if (item.kind === "end") {
      // Short days already have room for the divider in their page filler.
      const hasNext = index < items.length - 1;
      const first = sectionStarts.get(item.section);
      const cache = virtualizer.measurementsCache;
      const from = first === undefined ? undefined : cache[first];
      const to = cache[index];
      const pad = Math.max(
        hasNext ? STREAM_ESTIMATE.end : 0,
        from && to ? Math.round(streamPage - (to.start - from.start)) : 0,
      );
      return (
        <StreamShell
          key={item.key}
          kind="end"
          section={item.section}
          height={pad}
          {...shell}
        >
          {item.emptyNodeId ? (
            <StreamEntryLine
              entryKey={item.key}
              section={item.section}
              title={stream.placeholderTitle(item.section)}
              drafts={drafts}
              onWrite={writeIntoSection}
            />
          ) : null}
          {hasNext ? <Separator className="absolute bottom-4" /> : null}
        </StreamShell>
      );
    }
    return (
      <StreamShell
        key={item.key}
        kind="title"
        section={item.section}
        {...shell}
      >
        <StreamSectionTitle
          nodeId={item.nodeId}
          isPivot={pivotId === item.nodeId}
          registerRef={registerRef}
          getCtx={pluginCtx}
          commands={commands}
          pendingFocus={pendingFocus}
        />
      </StreamShell>
    );
  };

  // Native-only surfaces: the Commands sheet and the hosted Details side panel.
  const nativeSurfaces = (
    <>
      <NativeView
        name="outlineDetails"
        model={{
          open: !!panelNode,
          close: () => setPanelNode(null),
        }}
      />
      <NativeView name="commands" model={commandMenu.model} />
    </>
  );

  // A stream can stand on a root that is not a node yet: a plugin's
  // placeholder section (a day opened before it has a note, issue #608).
  if (rootId !== null && zoomedNode === null && hasNodes && !claimedRoot) {
    return (
      <>
        {nativeSurfaces}
        <div className="mx-auto max-w-180 p-6 max-sm:px-4">
          <div className="outline-empty">
            That bullet doesn’t exist. <Link to="/">Back to top</Link>.
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {nativeSurfaces}
      <FocusPass
        ready={presentationReady}
        refs={refs}
        pendingFocus={pendingFocus}
        pendingFocusAtStart={pendingFocusAtStart}
        pendingFlash={pendingFlash}
      />
      <SelectionActionsMenu ops={selection.ops} getCtx={pluginCtx} />
      <NodeActionsMenu />
      {!loading && !filter && (
        <EditorTips fromParentNavigation={!!pivotId && pivotId !== rootId} />
      )}
      <div className="outline-chrome" ref={headerRef}>
        <Header getCtx={pluginCtx} actionNodeId={actionNodeId}>
          {trailRoot && (
            <BreadcrumbTrail
              trail={trail}
              rootId={trailRoot}
              onNavigate={navigateZoom}
            />
          )}
        </Header>
        <Subheader getCtx={pluginCtx} />
        <DailyNavigationProgress />
      </div>
      {!embedded && presentationReady && !spotlight && <InstallInvitation />}
      {/* Native anchoring can already have moved a focused row by the time
          the stream measures it, applying the same correction twice. */}
      <div
        className="outline-scroll"
        data-scroll-restoration-id={hasNativeHost() ? "outline" : undefined}
        ref={scrollRef}
        onPointerDown={onDragSelectPointerDown}
        style={stream ? { overflowAnchor: "none" } : undefined}
      >
        {/* Tag chips live inside the bullets' contentEditable, so the click that
          filters is captured here (mousedown blocks the editing caret). */}
        <div
          role="region"
          aria-label="Outline"
          data-lab-stream={hasNativeHost() && stream ? "" : undefined}
          className={
            spotlight && !hasNativeHost()
              ? "mx-auto mb-[50vh] max-w-180 p-6 pt-[50vh] max-sm:p-4 max-sm:pt-[50vh]"
              : "mx-auto mb-[50vh] max-w-180 p-6 max-sm:p-4"
          }
          onMouseDown={onContentMouseDown}
          onPointerDown={(e) => {
            dispatchContentPointer(dispatchPointerDown, e);
            onRowSwipePointerDown(e);
          }}
          onPointerUp={(e) => dispatchContentPointer(dispatchPointerUp, e)}
          onPointerCancel={(e) =>
            dispatchContentPointer(dispatchPointerCancel, e)
          }
          onClick={onContentClick}
          onKeyDown={onContentKeyDown}
          onContextMenu={onContentContextMenu}
          onPointerDownCapture={(event) => {
            pointerFocus.current = true;
            activateSectionAt(event.target);
          }}
          onPointerCancelCapture={() => {
            pointerFocus.current = false;
          }}
          onClickCapture={() => {
            // Dead-space taps focus text during click, after pointerup. Clear
            // after dispatch so those taps preserve the view too.
            queueMicrotask(() => {
              pointerFocus.current = false;
            });
          }}
          onKeyDownCapture={() => {
            pointerFocus.current = false;
          }}
          onFocus={(event) => {
            activateSectionAt(event.target);
            setFocusedFilterKey(findFocusedId());
            if (
              !pointerFocus.current &&
              event.target instanceof HTMLElement &&
              event.target.classList.contains("node-text")
            )
              revealOutlineRow(event.target);
          }}
          onBlur={(event) => {
            // Portaled row menus sit outside this region in the DOM. Keep the
            // focused-row subscription while focus is in one, or this state
            // change would detach the menu before its click lands.
            const next = event.relatedTarget;
            if (
              next instanceof HTMLElement &&
              next.closest('[data-slot="dropdown-menu-content"]')
            )
              return;
            // Base UI can move focus after blur dispatch, leaving relatedTarget
            // null. Wait through the pointer event's default focus transfer before
            // deciding the row is truly unfocused.
            window.setTimeout(() => {
              if (
                document.activeElement instanceof HTMLElement &&
                document.activeElement.closest(
                  '[data-slot="dropdown-menu-content"]',
                )
              )
                return;
              // Focus may have moved to another row, such as one Enter created.
              setFocusedFilterKey(findFocusedId());
            }, 0);
          }}
        >
          {/* Mobile-only keyboard-anchored action strip. Mounts only on a coarse
            pointer and only while a bullet is focused (both gated inside the
            component), so on desktop this renders nothing. */}
          <MobileActionsBar
            actions={mobileBarActions}
            formatActions={selectionFormatActions}
            findFocusedId={findFocusedId}
          />

          {/* Desktop-only formatting toolbar over a text selection.
            Gates itself on a fine pointer + a single-span selection, so it
            renders nothing on touch or when nothing is selected. */}
          <SelectionFormatToolbar actions={selectionFormatActions} />

          {overlayNode}

          {/* Tier-3 side panel host. A plugin (or the node-decoration
            overflow affordance) opens rich, contained UI here via ctx.openPanel;
            the Sheet owns the backdrop + dismiss so it can't crowd the outline. */}
          <Sheet
            open={panelNode != null}
            onOpenChange={(open) => {
              if (!open) setPanelNode(null);
            }}
          >
            <SheetContent
              data-native-panel={hasNativeHost() ? "" : undefined}
              side="right"
            >
              {panelNode}
            </SheetContent>
          </Sheet>

          {loading ? (
            <OutlineLoading />
          ) : (
            <div className={revealOnLoad ? "outline-reveal" : undefined}>
              {zoomedNode && !stream && (
                <>
                  <ZoomedTitle
                    node={zoomedNode}
                    isPivot={pivotId === zoomedNode.id}
                    registerRef={registerRef}
                    getCtx={pluginCtx}
                    setPendingFocus={commands.setPendingFocus}
                    onTextChange={(text) =>
                      commands.onTextChange(zoomedNode.id, text)
                    }
                    onAddChild={() =>
                      runStructural(() => {
                        capture(getTreeIndex(), zoomedNode.id, null, {
                          label: "create",
                        });
                        const newId = insertChildAtStart(
                          getTreeIndex(),
                          isMirrorsEnabled()
                            ? trueSourceOf(getTreeIndex(), zoomedNode.id)
                            : zoomedNode.id,
                        );
                        pendingFocus.current = focusKeyFor(
                          newId,
                          zoomedNode.id,
                        );
                      })
                    }
                    onArrowDown={() =>
                      commands.onMoveFocus(zoomedNode.id, "down")
                    }
                  />
                  {/* "{n} backlinks" under the title -- core chrome in
                    the mirror-badge family; renders nothing at zero. */}
                  <Backlinks nodeId={zoomedNode.id} />
                </>
              )}

              {noMatches && renderedRows.length === 0 ? (
                <QueryFilterEmptyState viewCtx={viewCtx} />
              ) : (
                <div
                  ref={canvasViewportRef}
                  className="outline-canvas-viewport scroll-fade-x"
                >
                  <div
                    className="outline-canvas"
                    style={{
                      width: `max(100%, calc(${deepestVisibleDepth * INDENT_PX}px + var(--outline-node-min-width)))`,
                    }}
                  >
                    <ul
                      className="outline-list"
                      data-indent-guides={indentGuides || undefined}
                      ref={(el) => {
                        listRef.current = el;
                      }}
                      style={listStyle}
                    >
                      {virtualItems.map((vi) => {
                        const item = items[vi.index];
                        if (!item) return null;
                        if (item.kind !== "row")
                          return renderStreamItem(item, vi.index, vi.start);
                        const row = item.row;
                        return (
                          <OutlineRow
                            key={vi.key}
                            soleEntry={
                              !stream &&
                              !filter &&
                              items.length === 1 &&
                              row.depth === 0
                            }
                            nodeId={row.id}
                            rowKey={row.key}
                            contentId={row.contentId}
                            isMirror={row.isMirror}
                            capped={row.capped}
                            broken={row.broken}
                            depth={row.depth}
                            ancestorCompleted={row.ancestorCompleted}
                            exiting={presentation.exiting.has(row.key)}
                            exitInert={
                              presentation.exiting.get(row.key)?.fading ?? false
                            }
                            commands={commands}
                            pluginCtx={pluginCtx}
                            registerRef={registerRef}
                            pivotId={pivotId}
                            isHidden={isHidden}
                            filter={filter}
                            pendingFocus={pendingFocus}
                            pendingFocusAtStart={pendingFocusAtStart}
                            pendingFlash={pendingFlash}
                            index={vi.index}
                            start={vi.start}
                            scrollMargin={virtualizer.options.scrollMargin}
                            measureRef={measureRow}
                          />
                        );
                      })}
                    </ul>
                    {/* Click in the whitespace below the list adds a new top-level
                bullet. Hidden while filtering -- there's no "add here" then.
                `size="icon"` (32px) is what puts the glyph on the same vertical
                axis as the bullets above and the breadcrumb Home button. */}
                    {!filter && !stream && (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label="Add node"
                        data-outline-add=""
                        data-empty-page={items.length === 0 || undefined}
                        onClick={() =>
                          runStructural(() => {
                            capture(getTreeIndex(), null, null, {
                              label: "create",
                            });
                            const parentId =
                              isMirrorsEnabled() && rootId
                                ? trueSourceOf(getTreeIndex(), rootId)
                                : rootId;
                            const siblings = childrenOf(
                              getTreeIndex(),
                              parentId,
                            );
                            const afterId = siblings.length
                              ? siblings[siblings.length - 1]!.id
                              : null;
                            const newId = insertSibling(
                              getTreeIndex(),
                              parentId,
                              afterId,
                            );
                            pendingFocus.current = focusKeyFor(
                              newId,
                              rootId ?? newId,
                            );
                          })
                        }
                      >
                        <PlusIcon />
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * First-run bootstrap: seed the welcome bullets when the outline is empty. It
 * awaits the collection's initial load and no-ops unless the server is empty
 * (seed.ts), so this is safe to call unconditionally on mount.
 *
 * bootstrapOutline returns a BootstrapError as a value (not a throw) when
 * the initial D1 load failed -- it detects that deliberately, because the query
 * adapter resolves an empty array (and logs its own error) rather than rejecting
 * on a 500/offline. We log here too for a single, app-level "bootstrap skipped
 * because the load failed" signal, so the seed never runs over a just-
 * unreachable outline. The trailing .catch is a backstop for anything truly
 * unexpected (e.g. a localStorage quota throw) so the mount effect can never
 * produce an unhandled rejection.
 */
function useBootstrapOutline() {
  useEffect(() => {
    // Kick every plugin's eager data fetch (the daily index) before the outline
    // snapshot lands, so async decorations resolve by first paint instead of
    // popping in after it. Client-only and post-auth here by construction.
    for (const preload of pluginPreloads) preload();
    if (embedded) return;
    bootstrapOutline()
      .then((err) => {
        if (err instanceof Error)
          console.error("Outline bootstrap skipped:", err);
      })
      .catch((err) => console.error("Outline bootstrap threw:", err));
  }, []);
}

interface OutlineFocus {
  /** row key -> contentEditable span. Keyed by the render ADDRESS (row.key), not
   *  the bare id, so a source descendant windowed under two mirrors keeps two
   *  distinct spans; key === id for every mirror-free row, so titles
   *  and list items still register uniformly (the zoomed title registers under
   *  rootId, which is its own key). */
  refs: Map<string, HTMLSpanElement | null>;
  registerRef: (key: string, el: HTMLSpanElement | null) => void;
  /** The row key to focus after the next render (most-recently inserted/moved). */
  pendingFocus: RefObject<string | null>;
  /** When an Enter-split moved text into the new bullet, land the caret at its
   *  START, not its end (every other pending-focus wants the end). */
  pendingFocusAtStart: RefObject<boolean>;
  /** Like pendingFocus, but pulses the row's background to mark a just-moved
   *  node (set after a drag/keyboard move). */
  pendingFlash: RefObject<PendingFlash | null>;
  /** The focused row's key, reverse-looked-up from the registry (stable). */
  findFocusedId: () => string | null;
}

/**
 * Focus plumbing for the editor: the id->span registry, the after-render focus/
 * flash pass, and undo/redo (which restore focus to the node the undone action
 * left it on). Split out of OutlineEditor so the body stays readable; the refs
 * are returned so the command closures and drag can write them.
 */
function useOutlineFocus(): OutlineFocus {
  // The refs registry: a stable, mutable id->span Map. useState's lazy
  // initializer builds it exactly once and the identity never changes -- we
  // only ever mutate the Map in place (set/delete), never replace it via the
  // setter -- so it behaves exactly like a ref but WITHOUT reading/writing a
  // ref during render. That ref-in-render is what a lazy-init useRef
  // (`if (!refs) refs = new Map()`) does, and it bails this hook
  // out of React Compiler optimization (react-hooks-js/refs).
  const [refs] = useState(() => new Map<string, HTMLSpanElement | null>());
  // `refs` is a stable useState Map (never replaced), so listing it keeps this
  // callback's identity stable -- registerRef is a prop on every memoized
  // OutlineRow, so it MUST stay referentially stable.
  const registerRef = useCallback(
    (id: string, el: HTMLSpanElement | null) => {
      if (el) refs.set(id, el);
      else refs.delete(id);
    },
    [refs],
  );

  const pendingFocus = useRef<string | null>(null);
  const pendingFocusAtStart = useRef(false);
  const pendingFlash = useRef<PendingFlash | null>(null);

  // The post-mutation focus/flash pass lives in <FocusPass> (rendered by the
  // editor), not here. It must run after EVERY tree change -- including a nested
  // reparent that leaves the shell's own slices unchanged, and a text undo (no
  // structural change, but pendingFocus is set) -- and the shell no longer
  // re-renders on every change now that it reads narrow slices. So
  // the pass subscribes to the whole tree itself, in a null component that's
  // cheap to re-render per change.

  // The currently-focused bullet's row KEY, by reverse-looking-up the registry
  // (covers list items and the zoomed title). The registry is keyed by row.key,
  // so this returns the focused row's address -- equal to the node id for every
  // mirror-free row, and the path address for a row inside a mirror.
  // Null when focus is outside the outline.
  const findFocusedId = useCallback((): string | null => {
    const active = document.activeElement;
    for (const [key, el] of refs) {
      if (el === active) return key;
    }
    return null;
  }, [refs]);

  // Cmd/Ctrl+Z / Cmd/Ctrl+Shift+Z: undo/redo, owning history over the browser's
  // native contentEditable undo (preventDefault). The focused id is handed in so
  // redo can return focus where the action left it; the restored id becomes the
  // next pending focus.
  // undo/redo replay a snapshot diff as a mix of insert/update/delete -- the
  // same multi-node relink a structural mutation does, so they ride the same
  // atomic batch (one frame, held until echo). runHistoryRestore picks the
  // apply path by diff size: small diffs stay synchronous (this must not regress
  // the keystroke-adjacent path); huge ones (undoing a 17k-node import/delete)
  // stream through runStructuralSliced behind a modal progress dialog.
  useHotkey(
    "Mod+Z",
    () =>
      runHistoryRestore("undo", findFocusedId(), (id) => {
        pendingFocus.current = id;
      }),
    { preventDefault: true },
  );
  useHotkey(
    "Mod+Shift+Z",
    () =>
      runHistoryRestore("redo", findFocusedId(), (id) => {
        pendingFocus.current = id;
      }),
    { preventDefault: true },
  );

  return {
    refs,
    registerRef,
    pendingFocus,
    pendingFocusAtStart,
    pendingFlash,
    findFocusedId,
  };
}

/**
 * Runs the post-mutation focus + flash pass. Subscribes to the WHOLE tree
 * (useTreeIndex) so its effect runs after every tree change -- that is what
 * consumes pendingFocus once the just-mutated row has committed to the DOM
 * (refs register during commit, before this passive effect). It renders null,
 * so re-rendering it on every change is nearly free: no DOM, no children, and a
 * no-op effect whenever nothing is pending (the common keystroke case).
 *
 * Why a dedicated component: the editor shell reads narrow slices and no longer
 * re-renders on every change, so a focus pass hung on the shell's
 * render would miss a nested reparent (top level unchanged) or a text undo
 * (no structural change, but pendingFocus is set). Owning its own whole-tree
 * subscription keeps the pass correct without re-rendering the expensive shell.
 */
function FocusPass({
  ready,
  refs,
  pendingFocus: pendingFocusRef,
  pendingFocusAtStart: pendingFocusAtStartRef,
  pendingFlash: pendingFlashRef,
}: {
  ready: boolean;
  refs: Map<string, HTMLSpanElement | null>;
  pendingFocus: RefObject<string | null>;
  pendingFocusAtStart: RefObject<boolean>;
  pendingFlash: RefObject<PendingFlash | null>;
}) {
  const index = useTreeIndex();
  useEffect(() => {
    // flushSync can drain a previous commit's passive effects AFTER the next
    // edit has queued focus. That commit's ready flag and virtual row index
    // cannot decide whether the new target exists. Leave it for the new commit.
    if (index !== getTreeIndex()) return;
    // Completion presentation reconciles in a layout effect. A structural
    // insert can reach this pass before its row is in the presentation list;
    // leave its pending focus/flash for the next commit and mount claim.
    if (!ready) return;
    const fid = pendingFocusRef.current;
    if (fid) {
      const el = refs.get(fid);
      if (el) {
        el.focus();
        applyPendingCaret(el, fid, pendingFocusAtStartRef.current);
        pendingFocusRef.current = null;
        pendingFocusAtStartRef.current = false;
      } else if (!scrollRowIntoView(fid)) {
        // Not windowed (or the id isn't a visible row): nothing to mount later,
        // so clear to avoid a stuck pending. When windowed and off-screen, leave
        // it set -- OutlineRow claims it in its mount effect once scrolled in.
        pendingFocusRef.current = null;
        pendingFocusAtStartRef.current = false;
        clearPendingCaretOffset();
      }
    }
    const flash = pendingFlashRef.current;
    if (flash) {
      const el = refs.get(flash.key);
      if (el) {
        flashRow(el.closest(".outline-row"), flash.land);
        pendingFlashRef.current = null;
      } else if (!scrollRowIntoView(flash.key)) {
        pendingFlashRef.current = null;
      }
    }
  });
  return null;
}

interface ZoomNavigationArgs {
  pivotId: string | null;
  rootId: string | null;
  isHidden: (node: Node) => boolean;
  refs: Map<string, HTMLSpanElement | null>;
  navigate: ReturnType<typeof useNavigate>;
  // Focus plumbing, for landing focus on a post-nav row that's off-screen in the
  // windowed list (the row claims pendingFocus/pendingFlash on its mount).
  pendingFocus: RefObject<string | null>;
  pendingFlash: RefObject<PendingFlash | null>;
}

// A zoom root shows its children even when its own saved row is collapsed.
// Check only the path below it, without flattening the destination outline.
function canMorphReturn(
  title: HTMLElement | null | undefined,
  pivot: string,
  rootId: string | null,
) {
  const viewport = getOutlineScroller()?.getBoundingClientRect();
  const rect = title?.getBoundingClientRect();
  if (
    !viewport ||
    !rect ||
    rect.bottom <= viewport.top ||
    rect.top >= viewport.bottom
  )
    return false;
  const isHidden = getViewIsHidden();
  for (const node of buildTrail(getTreeIndex(), pivot).reverse()) {
    if (node.id === rootId) return true;
    if (node.id !== pivot && (isHidden(node) || node.collapsed)) return false;
  }
  return rootId === null;
}

/**
 * Zoom navigation: the shared-element morph between a node's title and list-item
 * roles, Cmd+, zoom-out, and the focus landing after a navigation. Returns the
 * stable `navigateZoom` and the row navigation flag. The mount-only effects rely on
 * the editor remounting per zoom view (its `key={nodeId}`; see
 * docs/architecture.md "`rootId` is route-owned").
 */
function useZoomNavigation({
  pivotId,
  rootId,
  isHidden,
  refs,
  navigate,
  pendingFocus: pendingFocusRef,
  pendingFlash: pendingFlashRef,
}: ZoomNavigationArgs) {
  const rowNavigation = useRef(pivotId !== null);
  const flashAfterNav = useRef<string | null>(null);
  useLayoutEffect(() => {
    flashAfterNav.current ??= consumeFlashAfterNav();
    if (flashAfterNav.current) rowNavigation.current = true;
  }, []);
  // pivotId is read only at event time (navigateZoom's morph-retarget), so
  // mirror it into a ref written AFTER commit -- not during render -- so nothing
  // here trips the React Compiler's ref-during-render bailout. One reader, so a
  // ref is the right size; rootId/isHidden get view-state's store because drag +
  // commands + zoom all read them.
  const pivotIdRef = useRef<string | null>(pivotId);
  useEffect(() => {
    pivotIdRef.current = pivotId;
  }, [pivotId]);

  /**
   * Navigate to a new zoom root with a shared-element morph. `pivot` is the
   * node that changes role: the target when zooming in (list item -> title),
   * the current root when zooming out (title -> list item). We name the pivot in
   * the OUTGOING view here; the incoming view names it declaratively.
   */
  const navigateZoom = useCallback(
    (toRootId: string | null, pivot: string) => {
      if (toRootId === null) learn("home");
      else if (pivot === toRootId) learn("zoom");
      // Keep the pivot for placement and focus even when either end is hidden.
      const el = refs.get(pivot);
      const native = hasNativeHost();
      if (
        native ||
        prefersReducedMotion() ||
        (pivot !== toRootId && !canMorphReturn(el, pivot, toRootId))
      ) {
        const opts = {
          // Back pushes a new route, so it has no history restoration entry.
          // Carry only the pages we actually descended through, never jumps.
          state: (state: import("@tanstack/history").HistoryState) => {
            if (!native) return { pivotId: pivot };
            const parents = state.outlineParents ?? [];
            if (pivot === toRootId)
              return {
                pivotId: pivot,
                outlineParents: [
                  ...parents,
                  {
                    id: rootId,
                    top: getOutlineScroller()?.scrollTop ?? 0,
                    child: pivot,
                    y: el?.getBoundingClientRect().top,
                  },
                ],
              };
            const i = parents.findIndex((p) => p.id === toRootId);
            return {
              pivotId: pivot,
              outlineLanding: parents[i],
              outlineParents: parents.slice(0, Math.max(0, i)),
            };
          },
          resetScroll: pivot === toRootId,
          // Native moves the entire snapshot, including on a distant return.
          viewTransition: native && {
            types: [pivot === toRootId ? "outline-in" : "outline-back"],
          },
        };
        if (toRootId === null) navigate({ to: "/", ...opts });
        else
          navigate({ to: "/$nodeId", params: { nodeId: toRootId }, ...opts });
        return;
      }
      // Retarget the morph name from this view's current pivot onto the new one.
      const prev = pivotIdRef.current;
      if (prev && prev !== pivot) {
        const prevEl = refs.get(prev);
        prevEl?.style.removeProperty("view-transition-name");
        prevEl?.classList.remove("vt-morph");
      }
      if (el) {
        el.style.setProperty("view-transition-name", "zoom-target");
        el.classList.add("vt-morph");
      }
      const opts = {
        state: { pivotId: pivot },
        // Zoom-out owns its landing; zoom-in starts a fresh scroll history.
        resetScroll: pivot === toRootId,
        viewTransition: { types: ["zoom"] },
      };
      if (toRootId === null) navigate({ to: "/", ...opts });
      else navigate({ to: "/$nodeId", params: { nodeId: toRootId }, ...opts });
    },
    // navigate is stable (useNavigate with no args returns a referentially
    // stable callback), so navigateZoom -- and therefore commands -- keeps its
    // identity across renders. refs is a stable ref object.
    [refs, navigate, rootId],
  );

  // Cmd/Ctrl+,: zoom out one level -- navigate to the current root's parent,
  // with the current root as the morph pivot (title -> list item). No-op at the
  // top. Mirror of Cmd+. (zoom in). Keyed off rootId, not the focused node.
  useHotkey(
    "Mod+,",
    () => {
      const currentRoot = getViewRootId();
      if (currentRoot === null) return;
      const node = getTreeIndex().byId.get(currentRoot);
      navigateZoom(node?.parentId ?? null, currentRoot);
    },
    { preventDefault: true },
  );

  // After a zoom, drop focus where the user is most likely to continue:
  //  - Zooming IN (pivotId === rootId): the first visible child of the opened
  //    node, or its title when childless.
  //  - Zooming OUT: the node you came from, or its closest visible ancestor.
  // Refine the virtualizer's estimated landing against the rendered text.
  // Mount-only by design (the editor remounts per zoom view); the initial offset
  // has already mounted the return row before the transition snapshot.
  useEffect(() => {
    if (!pivotId) return;
    const index = getTreeIndex();
    let targetId: string | null = pivotId;
    if (pivotId === rootId) {
      const firstChild = childrenOf(index, rootId).find((n) => !isHidden(n));
      if (firstChild) targetId = firstChild.id;
    }
    // A missing DOM ref can mean either off-screen or hidden. The virtualizer
    // knows which rows are visible: try scrolling before walking to a parent,
    // so an off-screen pivot keeps focus instead of handing it to an ancestor.
    let guard = index.byId.size + 1;
    while (targetId !== null && guard-- > 0) {
      const el = refs.get(targetId);
      if (el) {
        el.focus({ preventScroll: true });
        placeCaretAtEnd(el);
        el.scrollIntoView({ block: "nearest" });
        return;
      }
      if (scrollRowIntoView(targetId)) {
        pendingFocusRef.current = targetId;
        return;
      }
      // Only zoom-out walks ancestors, and never past the destination title.
      if (pivotId === rootId || targetId === rootId) return;
      targetId = index.byId.get(targetId)?.parentId ?? null;
    }
    // Mount-only by design: the editor remounts per zoom view (route key), so
    // the captured values are current at mount. Re-running on any of them would
    // re-steal focus mid-edit -- not a staleness bug.
    // eslint-disable-next-line react-doctor/exhaustive-deps
  }, []);

  // /move's "Go" jumps to the destination's zoom view and asks us to focus and
  // flash the moved node so it's easy to spot. Mount-only/passive, like above.
  useEffect(() => {
    const flashId = flashAfterNav.current;
    if (!flashId) return;
    const el = refs.get(flashId);
    if (!el) {
      // Windowed + off-screen: scroll in, claim focus + flash on mount.
      if (scrollRowIntoView(flashId)) {
        pendingFocusRef.current = flashId;
        pendingFlashRef.current = { key: flashId };
      }
      return;
    }
    el.focus({ preventScroll: true });
    placeCaretAtEnd(el);
    el.scrollIntoView({ block: "nearest" });
    flashRow(el.closest(".outline-row, .zoomed-title"));
    // Mount-only by design (see above): consumeFlashAfterNav is a one-shot read
    // and refs are stable, so there is nothing reactive to re-run on.
    // eslint-disable-next-line react-doctor/exhaustive-deps
  }, []);

  return { navigateZoom, rowNavigation };
}

/**
 * Facade for the mobile actions bar: the existing per-bullet commands
 * (+ undo/redo) re-exposed as zero-arg methods, each resolving the focused bullet
 * through `findFocusedId()`. The bar's buttons preventDefault on pointerdown so
 * the contentEditable stays focused, which guarantees `findFocusedId()` is
 * non-null at call time. It adds no new mutation path: indent/outdent/complete
 * route through `commands` (inheriting runStructural + protection guards), and
 * undo/redo mirror the useOutlineFocus hotkeys verbatim. Stable identity so the
 * bar's props never change on a keystroke.
 */
function useMobileBarActions({
  getCtx,
  refs,
  findFocusedId,
  pendingFocus,
  commands,
  openCommands,
}: {
  getCtx: () => PluginContext;
  refs: Map<string, HTMLSpanElement | null>;
  findFocusedId: () => string | null;
  pendingFocus: RefObject<string | null>;
  commands: NodeCommands;
  openCommands: (el: HTMLElement) => void;
}): MobileBarActions {
  return useMemo<MobileBarActions>(() => {
    const focusedEl = (): HTMLSpanElement | null => {
      const key = findFocusedId();
      return key ? (refs.get(key) ?? null) : null;
    };
    return {
      // onIndent/onOutdent re-resolve findFocusedId() internally; passing the key
      // is belt-and-suspenders (and a no-op guard when focus is somehow gone).
      indent: () => {
        const key = findFocusedId();
        if (key) commands.onIndent(key);
      },
      outdent: () => {
        const key = findFocusedId();
        if (key) commands.onOutdent(key);
      },
      // Verbatim twins of the Mod+Z / Mod+Shift+Z hotkeys in useOutlineFocus.
      undo: () =>
        runHistoryRestore("undo", findFocusedId(), (id) => {
          pendingFocus.current = id;
        }),
      redo: () =>
        runHistoryRestore("redo", findFocusedId(), (id) => {
          pendingFocus.current = id;
        }),
      // Flip completion relative to the CONTENT node's current state (mirror-aware,
      // like onDeleteNode); onToggleCompleted enforces the protected-node guard.
      toggleComplete: () => {
        const key = findFocusedId();
        if (!key) return;
        const idx = getTreeIndex();
        const instanceId = instanceIdForKey(key);
        const contentId = isMirrorsEnabled()
          ? (idx.byId.get(instanceId)?.mirrorOf ?? instanceId)
          : instanceId;
        const node = idx.byId.get(contentId);
        if (!node) return;
        commands.onToggleCompleted(contentId, !node.completed);
      },
      // Simulate the "/" keystroke so the row's own detectSlash opens the palette.
      // execCommand fires a native input event, which the row's onInput handler
      // (text sync + slash detection) reads via readSource — don't hand-splice DOM.
      insertSlash: () => {
        const el = focusedEl();
        if (!el) return;
        if (hasNativeHost()) openCommands(el);
        else document.execCommand("insertText", false, "/");
      },
      attach: commandSpecs.some((c) => c.id === "file")
        ? () => {
            const key = findFocusedId();
            if (key) attachmentSheet(instanceIdForKey(key), getCtx(), key);
          }
        : undefined,
      select: () => {
        const key = findFocusedId();
        if (key) selectFromCaret(key);
      },
    };
  }, [refs, findFocusedId, pendingFocus, commands, getCtx, openCommands]);
}

/**
 * Zero-arg command surface for the desktop selection formatting toolbar, the fine-pointer twin of useMobileBarActions. Resolves the focused
 * (mirror-aware) content node internally and routes into the SAME
 * emphasis/highlight/link paths the keyboard uses — no new mutation path. The
 * link action reuses the links plugin's `/link` CommandSpec, so it's absent when
 * that plugin isn't loaded. Stable identity.
 */
function useSelectionFormatActions({
  findFocusedId,
  commands,
  getCtx,
}: {
  findFocusedId: () => string | null;
  commands: NodeCommands;
  getCtx: () => PluginContext;
}): SelectionFormatActions {
  return useMemo<SelectionFormatActions>(() => {
    // The focused span's CONTENT node id (mirror row -> its source), the id the
    // source text lives under — same resolution as the mobile bar's toggleComplete.
    const contentId = (): string | null => {
      const key = findFocusedId();
      if (!key) return null;
      const instanceId = instanceIdForKey(key);
      return isMirrorsEnabled()
        ? (getTreeIndex().byId.get(instanceId)?.mirrorOf ?? instanceId)
        : instanceId;
    };
    const linkSpec = commandSpecs.find((c) => c.id === "link") ?? null;
    return {
      toggleMarker: (marker: MarkerPair) => {
        const id = contentId();
        // The interior stays selected, so the button stays lit and a re-press
        // toggles off (the toolbar's whole point).
        if (id) toggleWrapSelection(id, marker, commands.onTextChange);
      },
      toggleHighlight: () => {
        const id = contentId();
        if (id) toggleHighlightSelection(id, commands.onTextChange);
      },
      applyHighlight: (color) => {
        const id = contentId();
        if (id && applyHighlightSelection(id, color, commands.onTextChange))
          rememberHighlightColor(color);
      },
      createLink: linkSpec
        ? () => {
            const id = contentId();
            if (id) linkSpec.run(id, getCtx());
          }
        : null,
    };
  }, [findFocusedId, commands, getCtx]);
}

interface NodeCommandsArgs {
  refs: Map<string, HTMLSpanElement | null>;
  pendingFocus: RefObject<string | null>;
  pendingFocusAtStart: RefObject<boolean>;
  pendingFlash: RefObject<PendingFlash | null>;
  /** Reverse-lookup of the focused row's key (stable). Caret nav walks from this
   *  so it addresses the right instance inside a mirror. */
  findFocusedId: () => string | null;
  /** Keep this row through an active filter before its queued focus lands,
   *  such as a row Enter creates or Tab moves to a new render key. */
  retainFilterKey: (key: string) => void;
  navigateZoom: (toRootId: string | null, pivot: string) => void;
  startDrag: ReturnType<typeof useDragReorder>["startDrag"];
  consumeClick: ReturnType<typeof useDragReorder>["consumeClick"];
}

/**
 * The per-bullet command set, handed to every OutlineRow. Stable identity
 * (a prop on every memoized node) because every live value it needs is read
 * through a ref or is itself stable.
 */
function useNodeCommands({
  refs,
  pendingFocus: pendingFocusRef,
  pendingFocusAtStart: pendingFocusAtStartRef,
  pendingFlash: pendingFlashRef,
  findFocusedId,
  retainFilterKey,
  navigateZoom,
  startDrag,
  consumeClick,
}: NodeCommandsArgs): NodeCommands {
  return useMemo<NodeCommands>(
    () => {
      // The `.outline-row` element for a node, for the protection-rejection shake.
      const rowOf = (id: string) =>
        refs.get(id)?.closest(".outline-row") ?? null;
      return {
        onTextChange: (id, text, onRollback) => {
          const idx = getTreeIndex();
          if (isMirrorsEnabled()) id = trueSourceOf(idx, id);
          if (guardLocked(idx, id, rowOf(findFocusedId() ?? id))) return;
          if (idx.byId.get(id)?.text === text) return;
          captureTextHistory(id);
          setText(id, text, onRollback);
        },

        onEnter: (id, selection) =>
          flushSync(() => {
            // Native typing can follow before React's next scheduled commit.
            // Commit the split and its destination focus as one input handoff.
            const initialIndex = getTreeIndex();
            if (guardLocked(initialIndex, id, rowOf(findFocusedId() ?? id)))
              return;
            // The new node's id + the row the user was editing, returned from the
            // batch so the focus key can be re-derived from the post-edit render walk
            // AFTER it commits (focusKeyFor reads the settled collection).
            const plan = runStructural(
              (): {
                instanceId: string;
                activeKey: string;
                atStart: boolean;
                caret?: number;
              } | null => {
                // Address the row by its render KEY, not the bare id the keymap passes:
                // inside a mirror the keymap hands over the CONTENT id, so only the
                // focused span's key resolves the right instance. The
                // field split: position (sibling/parent) is LOCAL to the
                // instance; text + children are the SOURCE's content.
                const mirrorsOn = isMirrorsEnabled();
                const activeKey = findFocusedId() ?? id;
                const instanceId = instanceIdForKey(activeKey);
                const idx = getTreeIndex();
                const instance = idx.byId.get(instanceId);
                if (!instance) return null;
                const contentId = mirrorsOn
                  ? (instance.mirrorOf ?? instanceId)
                  : instanceId;
                const content = idx.byId.get(contentId);
                if (!content) return null;
                const isMirrorRow = contentId !== instanceId;
                // A quote carries its `> ` marker to the row Enter creates, so
                // one Backspace turns that row back into a bullet.
                const carry =
                  content.kind !== "embed" && isQuoteText(content.text)
                    ? QUOTE_MARKER
                    : "";
                const { text, attachments } = splitAttachments(content.text);
                const rawOffset = Math.max(
                  0,
                  Math.min(selection.start, text.length),
                );
                // A split never cuts the marker: a caret inside `> ` splits
                // after it.
                const offset =
                  rawOffset > 0 && rawOffset < carry.length
                    ? carry.length
                    : rawOffset;
                const end = Math.max(
                  offset,
                  Math.min(selection.end, text.length),
                );
                const before = text.slice(0, offset);
                const after = text.slice(end);
                if (
                  end > offset &&
                  before.trim() === "" &&
                  !isMirrorRow &&
                  content.kind !== "embed" &&
                  guardProtected(contentId, "blank", rowOf(activeKey))
                )
                  return null;
                // Enter on an empty quote never reaches here: the row keymap
                // unquotes it in place.
                capture(idx, activeKey, null, { label: "create" });
                // Caret at the very START of a bullet that HAS text: this is not a
                // split, it's "make room above". The edited node keeps its id, its
                // text, and its children -- only an empty sibling appears before it.
                // (Splitting here would blank this node and hand its text to a NEW
                // one below, orphaning its children under the blank line and moving
                // identity out from under every bookmark / [[link]] / mirror / daily
                // mapping pointing at it.) Checked BEFORE the mirror redirect: this
                // arm writes nothing to the source and positions the new node beside
                // the INSTANCE, which is the local-position side.
                // For a quote, "the start" is anywhere up to the end of its
                // marker, and the new row above is an empty quote.
                if (
                  offset <= carry.length &&
                  end === offset &&
                  text.length > carry.length
                ) {
                  // Insert BEFORE = insert after our own predecessor. At the head
                  // that's null, which insertSibling handles by repointing the old
                  // head -- so one call covers head and middle alike.
                  insertSibling(
                    idx,
                    instance.parentId,
                    instance.prevSiblingId,
                    content.isTask,
                    carry,
                    content.kind,
                  );
                  // Focus stays on the row the user was editing, caret still at its
                  // start -- the blank line is above, ready to arrow up into. (A
                  // deliberate divergence from Workflowy, which parks the caret in
                  // the new line: every other arm only moves the caret when it moved
                  // the text.) Still routed through pendingFocus because the row
                  // shifts position in the flat windowed list.
                  return {
                    instanceId,
                    activeKey,
                    atStart: true,
                    caret: carry ? offset : undefined,
                  };
                }
                // On a mirror's OWN row, Enter never moves text off the source -- the
                // text is the source's content, so a split would either desync every
                // instance or strand the tail on a local node. Treat it as the empty-
                // tail case: add a node, leave the source text whole.
                const caretAtEnd =
                  isMirrorRow || content.kind === "embed" || after.length === 0;
                // Pressing Enter at the end of an open (expanded, has-children) bullet
                // adds a child at the top of its list rather than a sibling -- you're
                // diving into the thing you just finished naming. "Open" reads the
                // CONTENT's children but the INSTANCE's collapse (collapse is local).
                const isOpen =
                  !instance.collapsed && childrenOf(idx, contentId).length > 0;
                // The empty-tail arms insert without splitting. Still remove a
                // selected suffix in this same history/structural transaction.
                // Mirrors and embeds keep their existing no-text-split behavior.
                if (
                  end > offset &&
                  caretAtEnd &&
                  !isMirrorRow &&
                  content.kind !== "embed"
                ) {
                  setText(contentId, before + attachments);
                }
                let newId: string;
                let atStart = false;
                let caret: number | undefined;
                if (caretAtEnd && isOpen && content.kind !== "numbered") {
                  // Dive in: a child of the CONTENT (source), so the new node windows
                  // into every instance, not just the one being edited.
                  newId = insertChildAtStart(
                    idx,
                    contentId,
                    content.isTask,
                    carry,
                    undefined,
                    content.kind,
                  );
                } else if (!caretAtEnd) {
                  // Mid-split: insertSibling+setText inside this runStructural batch.
                  // Mirror rows force caretAtEnd above, so this arm is never a mirror.
                  newId = splitNode(idx, {
                    nodeId: contentId,
                    parentId: instance.parentId,
                    afterId: instanceId,
                    leftText: before + attachments,
                    rightText: carry + after,
                    isTask: content.isTask,
                    kind: content.kind,
                  });
                  atStart = true;
                  // The caret lands after the carried marker, not before it.
                  if (carry) caret = carry.length;
                } else {
                  // New sibling beside the INSTANCE (position is local to where the row
                  // sits). Off-flag / mirror-free, instance === content === id, so this
                  // is byte-identical to the old new-sibling path.
                  newId = insertSibling(
                    idx,
                    instance.parentId,
                    instanceId,
                    content.isTask,
                    carry,
                    content.kind,
                  );
                }
                return { instanceId: newId, activeKey, atStart, caret };
              },
            );
            if (plan) {
              const key = focusKeyFor(plan.instanceId, plan.activeKey);
              pendingFocusRef.current = key;
              pendingFocusAtStartRef.current = plan.atStart;
              retainFilterKey(key);
              if (plan.caret !== undefined)
                setPendingCaretOffset(key, plan.caret);
            }
          }),

        onIndent: (id) => {
          const plan = runStructural(
            (): { instanceId: string; activeKey: string } | null => {
              // Indent reorders the INSTANCE (position is local). Inside a
              // mirror the windowed children are real source nodes, so this restructures
              // the source and shows in every instance; on a mirror's own row it moves
              // that mirror, not the source. Address by the focused row's key (the
              // keymap passes the content id inside a mirror).
              const activeKey = findFocusedId() ?? id;
              const instanceId = instanceIdForKey(activeKey);
              // Moving the node reparents it, which drops focus. Re-focus after render.
              const drop = capture(getTreeIndex(), activeKey, null, {
                label: "indent",
              });
              if (indent(getTreeIndex(), instanceId, isMirrorsEnabled()))
                return { instanceId, activeKey };
              drop(); // no move happened; discard the redundant undo point
              return null;
            },
          );
          if (plan) {
            learn("nest");
            const key = focusKeyFor(plan.instanceId, plan.activeKey);
            pendingFocusRef.current = key;
            pendingFlashRef.current = { key };
            retainFilterKey(key);
          }
        },

        onOutdent: (id) => {
          const plan = runStructural(
            (): { instanceId: string; activeKey: string } | null => {
              const activeKey = findFocusedId() ?? id;
              const instanceId = instanceIdForKey(activeKey);
              // Don't let a direct child of the zoom root outdent past it; that
              // would move it out of the visible subtree and look like it vanished.
              const node = getTreeIndex().byId.get(instanceId);
              if (node && node.parentId === getViewRootId()) return null;
              // Same remount-drops-focus issue as indent; re-focus on a real move.
              const drop = capture(getTreeIndex(), activeKey, null, {
                label: "outdent",
              });
              if (outdent(getTreeIndex(), instanceId))
                return { instanceId, activeKey };
              drop();
              return null;
            },
          );
          if (plan) {
            const key = focusKeyFor(plan.instanceId, plan.activeKey);
            pendingFocusRef.current = key;
            pendingFlashRef.current = { key };
            retainFilterKey(key);
          }
        },

        onMoveUp: (id) => {
          const plan = runStructural(
            (): { instanceId: string; activeKey: string } | null => {
              // Move reorders the INSTANCE (position is local); address by
              // the focused key so a mirror moves itself, not its source.
              const activeKey = findFocusedId() ?? id;
              const instanceId = instanceIdForKey(activeKey);
              // Reorder/outdent remounts the contentEditable; re-focus on a real move.
              const drop = capture(getTreeIndex(), activeKey, null, {
                label: "move",
              });
              const moved = moveUp(getTreeIndex(), instanceId, {
                isVisible: (n) => !getViewIsHidden()(n),
                rootId: getViewRootId(),
                resolveMirror: isMirrorsEnabled(),
              });
              if (moved) return { instanceId, activeKey };
              drop();
              return null;
            },
          );
          if (plan) {
            const key = focusKeyFor(plan.instanceId, plan.activeKey);
            pendingFocusRef.current = key;
            pendingFlashRef.current = { key };
            retainFilterKey(key);
            // Spotlight: a move-up reuses the DOM span, so focus
            // never leaves and the focusin centering never fires. Center the
            // moved row explicitly, two frames out.
            centerAfterMutation(() => refs.get(key) ?? null);
          }
        },

        onMoveDown: (id) => {
          const plan = runStructural(
            (): { instanceId: string; activeKey: string } | null => {
              const activeKey = findFocusedId() ?? id;
              const instanceId = instanceIdForKey(activeKey);
              const drop = capture(getTreeIndex(), activeKey, null, {
                label: "move",
              });
              const moved = moveDown(getTreeIndex(), instanceId, {
                isVisible: (n) => !getViewIsHidden()(n),
                rootId: getViewRootId(),
                resolveMirror: isMirrorsEnabled(),
              });
              if (moved) return { instanceId, activeKey };
              drop();
              return null;
            },
          );
          if (plan) {
            const key = focusKeyFor(plan.instanceId, plan.activeKey);
            pendingFocusRef.current = key;
            pendingFlashRef.current = { key };
            retainFilterKey(key);
            // Mirror of onMoveUp: focusin usually covers a move-down (the row
            // remounts), but explicit centering keeps the two symmetric.
            centerAfterMutation(() => refs.get(key) ?? null);
          }
        },

        onMoveToEdge: (id, edge) => {
          const plan = runStructural(() => {
            const instanceId = instanceIdForKey(id);
            const drop = capture(getTreeIndex(), id, null, { label: "move" });
            if (moveNodesToEdge([instanceId], edge))
              return { instanceId, activeKey: id };
            drop();
            return null;
          });
          if (plan) {
            const key = focusKeyFor(plan.instanceId, plan.activeKey);
            pendingFocusRef.current = key;
            pendingFlashRef.current = { key };
            centerAfterMutation(() => refs.get(key) ?? null);
          }
        },

        onDeleteNode: (id, onApplied) => {
          // Delete the INSTANCE (position is local): backspacing a
          // mirror's own row removes that mirror, never its source (which would
          // strand the other instances -- promote-on-source-delete is Stage 3).
          // Prefer the explicit target when it names a live node (Cmd+K / slash
          // bind the id). Only fall back to focus when the caller passed a
          // content id while a mirror INSTANCE holds focus (keymap).
          const idx = getTreeIndex();
          const focused = findFocusedId();
          const targetInstance = instanceIdForKey(id);
          const focusedInstance = focused ? instanceIdForKey(focused) : null;
          const activeKey =
            focused && focusedInstance === targetInstance
              ? focused
              : idx.byId.has(id)
                ? id
                : (focused ?? id);
          const instanceId = instanceIdForKey(activeKey);
          const mirrorsOn = isMirrorsEnabled();
          const contentId = mirrorsOn
            ? (idx.byId.get(instanceId)?.mirrorOf ?? instanceId)
            : instanceId;
          // A protected node can't be deleted. This is the single funnel every
          // delete path flows through, so the core enforces it here: shake the
          // row + toast why (guardProtected), and bail before removing anything.
          // Protection follows CONTENT (the source); the shake lands on the row
          // the user acted on (the active key). The node isn't removed, so its
          // row still exists.
          if (guardProtected(contentId, "delete", rowOf(activeKey))) return;
          if (guardLockedDelete(idx, [instanceId], rowOf(activeKey))) return;
          // Deleting a SOURCE would orphan its live mirrors (Stage 3 promotes;
          // v1 blocks). A mirror's own row is never a source, so this no-ops
          // there -- backspacing a mirror still works. Flag-gated: off-flag a
          // mirrorOf node is just a normal node, so the guard never runs.
          if (
            mirrorsOn &&
            guardMirrorSourceDelete(idx, [instanceId], rowOf(activeKey))
          )
            return;
          // Big-subtree gate: deleting a threshold-plus subtree asks first, then
          // runs as the dialog's sliced progress flow (capture + plan + one
          // sliced batch happen there) -- the import-freeze lesson, inverted.
          const count = countSubtreeNodes(idx, [instanceId]);
          if (count >= DELETE_CONFIRM_THRESHOLD) {
            openDeleteConfirm({
              rootIds: [instanceId],
              onApplied,
              count,
              captureKey: activeKey,
            });
            return;
          }
          runStructural(() => {
            const drop = capture(idx, activeKey, null, { label: "delete" });
            // Focus the row directly ABOVE the deleted one (Workflowy backspace
            // behavior), computed before the mutation so the neighbor still
            // exists. Fall back to removeNode's structural pick (next sibling /
            // parent) only when nothing is above -- the first visible row.
            const above = findVisibleNeighbor(
              idx,
              getViewRootId(),
              activeKey,
              "up",
              getViewIsHidden(),
              getViewFilter(),
              mirrorsOn,
            );
            const focusId = removeNode(idx, instanceId);
            const target = above ?? focusId;
            if (target) pendingFocusRef.current = target;
            else drop(); // node didn't exist; nothing was deleted
          });
        },

        onJoinPrevious: (id) => {
          // Backspace at the start of a bullet that has text: merge it into the
          // row visibly above -- the inverse of onEnter's mid-split. Same
          // id-resolution preamble as onDeleteNode (this is a delete of one node
          // plus a text edit of another), and the SAME guard funnel: a merge
          // must clear both ends.
          const idx = getTreeIndex();
          const focused = findFocusedId();
          const targetInstance = instanceIdForKey(id);
          const focusedInstance = focused ? instanceIdForKey(focused) : null;
          const activeKey =
            focused && focusedInstance === targetInstance
              ? focused
              : idx.byId.has(id)
                ? id
                : (focused ?? id);
          const instanceId = instanceIdForKey(activeKey);
          const mirrorsOn = isMirrorsEnabled();
          const contentId = mirrorsOn
            ? (idx.byId.get(instanceId)?.mirrorOf ?? instanceId)
            : instanceId;

          // Every eligibility rule -- has-children, mirror-row, the two-walk
          // hidden-between check, no-target -- is decided by the pure planner so
          // `bun test` can exercise the combinatorics (join-previous.ts).
          const plan = planJoinPrevious(
            idx,
            activeKey,
            getViewRootId(),
            getViewIsHidden(),
            getViewFilter(),
            mirrorsOn,
          );
          // A refusal is never silent: the row shakes, and where the reason
          // can't be seen on screen (a mirror row, something hidden between the
          // two rows) it also toasts. "Nothing happened" is the bug the ticket
          // reported -- a refused merge has to read as refused.
          if (plan.kind === "refuse") {
            signalJoinRefusal(plan.reason, rowOf(activeKey));
            return;
          }
          // Merging into a BLANK row above: the blank is what goes, and this
          // node is left completely untouched (id, text, children, caret). Same
          // result on screen as appending onto the blank, but identity stays on
          // the node carrying the text -- which is what makes Enter-at-start
          // (#326) followed by Backspace a true round trip. The guards flip with
          // the roles: the TARGET is the one being deleted, and nothing is
          // rewritten, so there is no blank-rule subject at all.
          if (plan.kind === "remove-empty-target") {
            if (guardLockedDelete(idx, [plan.targetId], rowOf(plan.targetKey)))
              return;
            if (
              guardProtected(
                plan.targetContentId,
                "delete",
                rowOf(plan.targetKey),
              )
            )
              return;
            if (
              mirrorsOn &&
              guardMirrorSourceDelete(
                idx,
                [plan.targetId],
                rowOf(plan.targetKey),
              )
            )
              return;
            runStructural(() => {
              capture(idx, activeKey, null, { label: "delete" });
              removeNode(idx, plan.targetId);
              // The row keeps its identity but SHIFTS in the flat windowed list,
              // so focus is re-claimed rather than assumed -- with the
              // caret put back where the user left it, at the start.
              setPendingCaretOffset(activeKey, 0);
              pendingFocusRef.current = activeKey;
            });
            return;
          }
          // The source disappears, so it's a delete...
          if (guardLockedDelete(idx, [instanceId], rowOf(activeKey))) return;
          if (guardLocked(idx, plan.targetContentId, rowOf(plan.targetKey)))
            return;
          if (guardProtected(contentId, "delete", rowOf(activeKey))) return;
          // ...and the target's text is rewritten, so it's a blank-rule subject.
          // Load-bearing, not defensive: without it a merge appends to a
          // protected node's canonical text and the blur heal silently reverts
          // it, losing the merged text outright.
          if (
            guardProtected(plan.targetContentId, "blank", rowOf(plan.targetKey))
          )
            return;
          if (
            mirrorsOn &&
            guardMirrorSourceDelete(idx, [instanceId], rowOf(activeKey))
          )
            return;

          runStructural(() => {
            capture(idx, activeKey, null, { label: "join" });
            joinIntoPrevious(idx, {
              targetContentId: plan.targetContentId,
              sourceInstanceId: instanceId,
              joinedText: plan.joinedText,
            });
            // The seam is neither the start nor the end of the target, so it
            // rides the one-shot offset carrier markdown paste already built
            // -- consumed by whichever claim site focuses the row.
            setPendingCaretOffset(plan.targetKey, plan.seamOffset);
            pendingFocusRef.current = plan.targetKey;
          });
          // The joined text can stop matching an active filter.
          retainFilterKey(plan.targetKey);
        },

        onToggleCompleted: (ids, completed) => {
          // A protected node can't be marked done (completing it would strike
          // through its whole subtree). This funnel catches every completion path
          // (Mod+Enter / Mod+D on a bullet OR the zoomed title, the todos
          // checkbox, the selection's Complete). Un-marking (completed=false) is
          // always allowed. Many ids land as one undo step.
          const idx = getTreeIndex();
          const single = Predicate.isString(ids);
          // A mirror row's done state is its source's (single callers already
          // pass the content id; a selection passes instance ids).
          const sources = new Set(
            (single ? [ids] : ids).map((id) =>
              isMirrorsEnabled() ? trueSourceOf(idx, id) : id,
            ),
          );
          const targets = [...sources].filter((id) => {
            if (guardLocked(idx, id, rowOf(id))) return false;
            if (completed && guardProtected(id, "complete", rowOf(id)))
              return false;
            return idx.byId.get(id)?.completed !== completed;
          });
          if (!targets.length) return;
          const apply = () => {
            capture(idx, targets[0]!, null, { label: "completion" });
            for (const id of targets) toggleCompleted(id, completed);
          };
          if (single) apply();
          else runStructural(apply);
        },

        onSetTask: (ids, isTask) => {
          const idx = getTreeIndex();
          const single = Predicate.isString(ids);
          const sources = new Set(
            (single ? [ids] : ids).map((id) =>
              isMirrorsEnabled() ? trueSourceOf(idx, id) : id,
            ),
          );
          const targets = [...sources].filter((id) => {
            const node = idx.byId.get(id);
            if (!node || guardLocked(idx, id, rowOf(id))) return false;
            if (isTask && guardProtected(id, "task", rowOf(id))) return false;
            return node.isTask !== isTask || node.kind !== null;
          });
          if (!targets.length) return;
          const apply = () => {
            capture(idx, targets[0]!, null, { label: "kind" });
            for (const id of targets) setIsTask(id, isTask);
          };
          if (single) apply();
          else runStructural(apply);
        },

        onSetKind: (ids, kind, text) => {
          const idx = getTreeIndex();
          const single = Predicate.isString(ids);
          const sources = new Set(
            (single ? [ids] : ids).map((id) =>
              isMirrorsEnabled() ? trueSourceOf(idx, id) : id,
            ),
          );
          const targets = [...sources].flatMap((id) => {
            const node = idx.byId.get(id);
            if (!node || guardLocked(idx, id, rowOf(id))) return [];
            let nextText = text;
            if (kind === "numbered" && guardProtected(id, "task", rowOf(id)))
              return [];
            if (kind === "embed") {
              if (guardProtected(id, "task", rowOf(id))) return [];
              const url = embedUrl(text ?? node.text);
              if (!url) return [];
              nextText = url;
            }
            if (
              node.kind === kind &&
              !node.isTask &&
              (nextText === undefined || node.text === nextText)
            )
              return [];
            return [{ id, text: nextText }];
          });
          if (!targets.length) return;
          const apply = () => {
            capture(idx, targets[0]!.id, null, { label: "kind" });
            for (const target of targets) setKind(target.id, kind, target.text);
          };
          if (single) apply();
          else runStructural(apply);
        },

        onSetLocked: (id, locked) => {
          const idx = getTreeIndex();
          const sourceId = trueSourceOf(idx, id);
          const node = idx.byId.get(sourceId);
          if (!node || node.locked === locked) return;
          capture(idx, sourceId, null, {
            label: "lock",
          });
          setLocked(sourceId, locked);
        },

        // Open the move picker; the dialog runs the mutation + navigation itself.
        onRequestMove: (id, onApplied) =>
          openMoveDialog(id, "move", (_picked, changed) => {
            if (changed) onApplied?.();
          }),

        // Same picker in mirror mode; a pick creates a live mirror under the
        // chosen destination instead of reparenting.
        onRequestMirror: (id, onApplied) =>
          openMoveDialog(id, "mirror", (_picked, changed) => {
            if (changed) onApplied?.();
          }),

        onReplaceWithMirror: (id, sourceId, expectedText, activeKey) => {
          if (!isMirrorsEnabled()) return;
          appRuntime.runFork(
            Effect.gen(function* () {
              // Drain the paste first; compare-and-set then refuses unseen
              // remote children or edits arriving while conversion is in flight.
              yield* waitForSeqE(yield* waitForPendingWritesE);
              const idx = getTreeIndex();
              if (guardLocked(idx, id, rowOf(id))) return;
              const reason = getProtection(id)
                ? "This node is protected and can't be replaced by a mirror."
                : mirrorReplacementReason(idx, id, sourceId, expectedText);
              if (reason) {
                toast.error(reason);
                return;
              }
              const drop = capture(idx, activeKey, null, { label: "mirror" });
              const { result, persisted } = runStructuralTracked(
                () => replaceWithMirror(idx, id, sourceId, expectedText),
                getAppliedSeq(),
              );
              if (result) {
                pendingFocusRef.current = activeKey;
                pendingFocusAtStartRef.current = false;
              } else drop();
              persisted.catch((error) => {
                drop();
                notifySaveFailed(error);
                resyncNodes();
              });
            }),
          );
        },

        onToggleCollapsed: (id, collapsed) => {
          toggleCollapsed(id, collapsed);
          if (collapsed) learn("fold");
          // The windowed list toggles instantly without a reveal
          // animation, so flash the toggled row to signal something happened --
          // the same "acted-upon" pulse a move gives. See flash-node.ts.
          flashRow(rowOf(id));
        },

        onMoveFocus: (id, direction, x) => {
          // Walk from the FOCUSED row's key, not the bare id the keymap passes:
          // inside a mirror a node id is ambiguous (it renders under every
          // instance), so only the focused span's key addresses the right row. For
          // a mirror-free row findFocusedId() === id, so this is unchanged. Fall
          // back to the passed id when focus is somehow outside the registry.
          const from = findFocusedId() ?? id;
          // A view stream walks its rendered list, across sections.
          const crossed = streamNeighbor(from, direction);
          const target =
            crossed !== undefined
              ? crossed
              : findVisibleNeighbor(
                  getTreeIndex(),
                  getViewRootId(),
                  from,
                  direction,
                  getViewIsHidden(),
                  getViewFilter(),
                  isMirrorsEnabled(),
                );
          if (!target) return;
          const el = refs.get(target);
          if (el) {
            el.focus();
            if (x != null) placeCaretAtColumn(el, direction, x);
            else if (direction === "down") placeCaretAtStart(el);
            else placeCaretAtEnd(el);
          } else if (scrollRowIntoView(target)) {
            // Crossed the window edge: the neighbor row isn't mounted. Scroll it
            // in and let its mount effect claim focus (column intent is lost on
            // this rare edge case -- land at the leading edge of the entry side).
            pendingFocusRef.current = target;
            pendingFocusAtStartRef.current = direction === "down";
          }
        },

        // Zooming in: the clicked node is the pivot (list item -> title).
        onZoom: (id) => navigateZoom(id, id),

        onBulletPointerDown: (id, e) => startDrag(id, e),

        // The dot's click fires right after pointerup. Suppress the zoom when that
        // press was actually a drag; otherwise zoom as before.
        onBulletClick: (id) => {
          if (consumeClick()) return;
          navigateZoom(id, id);
        },

        setPendingFocus: (key, offset) => {
          pendingFocusRef.current = key;
          pendingFocusAtStartRef.current = false;
          setPendingCaretOffset(key, offset);
        },
      };
    },
    // commands MUST keep stable identity (a prop on every memoized OutlineRow).
    // The live tree is read via getTreeIndex() and the live view
    // state via getViewRootId()/getViewIsHidden() (view-state.ts) at call time,
    // and the remaining live values through refs (refs/pendingFocus/...), so the
    // only real deps are the four stable callbacks; the module getters and the
    // flagged ref captures can't be listed and would defeat the pattern.
    // eslint-disable-next-line react-doctor/exhaustive-deps
    [retainFilterKey, navigateZoom, startDrag, consumeClick],
  );
}

/** Where a stream opens: AT the earlier of the anchor and `day`, so the page
 *  opens at the top like a single zoom view. Earlier sections load in above it
 *  with the scroll position held; a later `day` scrolls down to it once it
 *  renders. A `day` that is not a section of the stream is dropped. */
function planStreamOpening(
  stream: ViewStream | null,
  requested: string | null,
) {
  const offset = requested && stream ? stream.offsetOf(requested) : null;
  return {
    day: offset === null ? null : requested,
    range: {
      before: offset !== null && offset < 0 ? -offset : 0,
      after: Math.max(STREAM_CHUNK, (offset ?? 0) + STREAM_CHUNK),
    },
  };
}

/**
 * A view stream section's title: the zoomed title, rendered as a
 * list item, so every section reads like its own zoom view. ArrowUp on its
 * first line continues into the previous section.
 */
const StreamSectionTitle = memo(function StreamSectionTitle({
  nodeId,
  isPivot,
  registerRef,
  getCtx,
  commands,
  pendingFocus,
}: {
  nodeId: string;
  isPivot: boolean;
  registerRef: (id: string, el: HTMLSpanElement | null) => void;
  getCtx: () => PluginContext;
  commands: NodeCommands;
  pendingFocus: RefObject<string | null>;
}) {
  const node = useNode(nodeId);
  if (!node) return null;
  return (
    <>
      <ZoomedTitle
        node={node}
        isPivot={isPivot}
        registerRef={registerRef}
        getCtx={getCtx}
        setPendingFocus={commands.setPendingFocus}
        onTextChange={(text) => commands.onTextChange(node.id, text)}
        onAddChild={() =>
          runStructural(() => {
            capture(getTreeIndex(), node.id, null, { label: "create" });
            const newId = insertChildAtStart(
              getTreeIndex(),
              isMirrorsEnabled()
                ? trueSourceOf(getTreeIndex(), node.id)
                : node.id,
            );
            pendingFocus.current = focusKeyFor(newId, node.id);
          })
        }
        onArrowDown={() => commands.onMoveFocus(node.id, "down")}
        onArrowUp={() => commands.onMoveFocus(node.id, "up")}
      />
      <Backlinks nodeId={node.id} />
    </>
  );
});

/**
 * Native shortens an unchanged generated day title through this attribute.
 * The daily-index subscription lives here so browsers never join it for a
 * zoomed title.
 */
function TitleDayHeading({
  target,
  nodeId,
  text,
}: {
  target: RefObject<HTMLSpanElement | null>;
  nodeId: string;
  text: string;
}) {
  const key = useScaffoldKey(nodeId);
  const heading = labDayHeading(key, text);
  useLayoutEffect(() => {
    const el = target.current;
    if (!el) return;
    if (heading) el.setAttribute("data-day-heading", heading);
    else el.removeAttribute("data-day-heading");
  }, [target, heading]);
  return null;
}

/**
 * The zoomed node rendered as an editable page title. Mirrors OutlineRow's
 * contentEditable text-sync so the caret is never clobbered during typing.
 */
function ZoomedTitle({
  node: instance,
  isPivot,
  registerRef,
  getCtx,
  onTextChange,
  onAddChild,
  onArrowDown,
  onArrowUp,
  setPendingFocus,
}: {
  node: Node;
  isPivot: boolean;
  registerRef: (id: string, el: HTMLSpanElement | null) => void;
  /** The PluginContext factory, so the plugin keymap (Seam D) works on the
   *  title too -- Mod+Enter / Mod+D toggle completion of the zoomed node. */
  getCtx: () => PluginContext;
  onTextChange: (text: string) => void;
  onAddChild: () => void;
  onArrowDown: () => void;
  /** ArrowUp on the title's first line. Only a view stream has something
   *  above a title (the previous section). */
  onArrowUp?: () => void;
  /** Hand the caret to the seam bullet a structural paste created. */
  setPendingFocus: (key: string, offset: number) => void;
}) {
  const mirrorsOn = isMirrorsEnabled();
  const node =
    useNode(mirrorsOn ? (instance.mirrorOf ?? instance.id) : instance.id) ??
    instance;
  const ref = useRef<HTMLSpanElement | null>(null);
  const {
    syncedRef,
    composingRef,
    readInput,
    paintInput,
    startComposition,
    endComposition,
  } = useInputDecoration(ref, node.id);
  const caretReveal = useCaretReveal(composingRef, syncedRef);
  const { slotsByPosition } = usePluginChrome();
  // The protection rules (no delete/blank/to-do/complete) apply to the zoomed
  // node just as on a list bullet, so it wears the same indicator when zoomed.
  // Reactive: a plugin's protection can load async (mirrors OutlineRow).
  //
  const protectedNode = useIsProtected(node.id);
  const protection = protectedNode ? getProtection(node.id) : null;
  const locked = useIsLocked(node.id);

  // Mirror "appears in N places" badge on the zoomed title too, so a mirrored node shows the chrome whether it's a list bullet or the
  // page title. Session-fixed flag -> no reactive work when mirrors are off.
  const mirrorCount = useMirrorCount(node.id, mirrorsOn);
  const ordinal = useNodeOrdinal(instance.id);

  // Plugin slots for the zoomed title (Seam F) plus the two core decorations
  // (protected lock, mirror badge), in ONE list -- the same composition as
  // OutlineRow's `row:before-text`, so the two render paths can't drift (see
  // docs/plugins.md "A node renders in three places"). Mirrors OutlineRow's order: slots,
  // then the lock, then the badge.
  const beforeTextSlots: SlotSpec[] = [
    ...(slotsByPosition.get("title:before-text") ?? []),
    {
      // A zoomed paragraph or quote keeps its signifier -- muted and
      // non-interactive, since the title has nothing to zoom into.
      id: "core:kind-mark",
      position: "title:before-text",
      render: () => (
        <TitleGlyph
          kind={node.kind}
          quote={isQuoteText(node.text)}
          ordinal={ordinal}
        />
      ),
    },
    {
      id: "core:protection-indicator",
      position: "title:before-text",
      render: () =>
        protectedNode || locked ? (
          <ProtectionIndicator
            size={16}
            label={
              locked
                ? "Locked subtree"
                : (protection?.indicator?.label ?? "Protected node")
            }
            icon={locked ? LockIcon : protection?.indicator?.icon}
          />
        ) : null,
    },
    {
      id: "core:mirror-badge",
      position: "title:before-text",
      render: () =>
        mirrorsOn && mirrorCount > 0 ? (
          <MirrorBadge sourceId={node.id} count={mirrorCount} />
        ) : null,
    },
  ];

  useStoredTextDecoration({
    ref,
    node,
    syncedRef,
    composingRef,
  });

  // The `/` palette (Seam C) on the zoomed title too, mirroring OutlineRow --
  // so `/delete`, `/paragraph`, Move, Mirror, and every plugin `/` command work
  // whether the node is a list bullet or the page title (the two-render-paths
  // rule; see docs/plugins.md "A node renders in three places"). The title keymap below
  // is gated on `!slash.isOpen` so the menu's Enter/Arrow/Escape win while it's
  // open, exactly as OutlineRow gates useBulletKeymap.
  const slash = useSlashMenu({
    // Commands move/delete the location; their text and kind read the source.
    node: {
      ...instance,
      text: node.text,
      isTask: node.isTask,
      completed: node.completed,
      kind: node.kind,
    },
    ctx: getCtx,
    getEl: () => ref.current,
    onTextChange,
  });

  // The caret menus (Seam H) on the title too, mirroring OutlineRow -- so the
  // `#` tag picker and the `[[` node-link picker open on the zoomed page title,
  // not just on list bullets. Same three-signal wiring as `slash`; the keymap
  // below is gated on `!menus.isOpen` as well so an open picker's Enter/Arrow
  // reach it.
  const menus = useMenus({
    node,
    getEl: () => ref.current,
    ctx: getCtx,
    onTextChange,
  });

  // Backspace at or inside a quote's `> ` unquotes the title.
  useQuoteMarkerBackspace(ref, onTextChange);

  // Title shortcuts, scoped to the title's own contentEditable. Enter adds a
  // first child under the title; ArrowDown drops focus into the first child.
  // The plugin keymap (Seam D) is registered here too, so todos' Mod+Enter /
  // Mod+D toggle completion of the zoomed node just like on a list-item bullet.
  useHotkeys(
    [
      { hotkey: "Enter", callback: () => onAddChild() },
      { hotkey: "ArrowDown", callback: () => onArrowDown() },
      ...(onArrowUp
        ? [
            {
              hotkey: "ArrowUp" as const,
              callback: (e: KeyboardEvent) => {
                const el = ref.current;
                if (!el || !atLineStart(el)) return;
                e.preventDefault();
                onArrowUp();
              },
              options: { preventDefault: false },
            },
          ]
        : []),
      ...keymapSpecs.map((k) => ({
        // SAFETY: KeymapSpec.hotkey is documented as a react-hotkeys combo string
        hotkey: k.hotkey as UseHotkeyDefinition["hotkey"],
        callback: () => {
          const el = ref.current;
          if (
            k.hotkey === "Mod+Enter" &&
            el &&
            openInlineTargetAtCaret(el, getCtx(), { linkParens: "edit" })
          ) {
            return;
          }
          k.run(node.id, getCtx());
        },
      })),
    ],
    // Suspend the title keymap while the `/` palette OR a caret menu (#, [[) is
    // open, so their Enter/Arrow/Escape reach the menu (handleKeyDown) instead
    // of adding a child.
    { target: ref, enabled: !slash.isOpen && !menus.isOpen },
  );

  return (
    <>
      <h2 className="zoomed-title">
        {/* Block cell so a wrapped title flows UNDER the slot icons, mirroring
          the list row's .row-body (floated icons shorten only the first line
          box). A span, not a div -- an h2 only permits phrasing content. */}
        <span
          className="row-body"
          onDragOver={dragImages}
          onDrop={(e) => dropImages(e, node.id, getCtx, locked)}
        >
          {beforeTextSlots.map((slot) => (
            <Fragment key={slot.id}>{slot.render(node, getCtx)}</Fragment>
          ))}
          <span
            ref={(el) => {
              ref.current = el;
              registerRef(instance.id, el);
            }}
            className={cn("node-text zoomed-title-text", isPivot && "vt-morph")}
            data-kind={node.kind ?? undefined}
            style={isPivot ? { viewTransitionName: "zoom-target" } : undefined}
            contentEditable={!locked}
            tabIndex={locked ? 0 : undefined}
            suppressContentEditableWarning
            spellCheck={false}
            role="textbox"
            aria-label="Title"
            aria-readonly={locked}
            aria-multiline="true"
            data-completed={node.completed}
            data-history-key={instance.id}
            data-history-node-id={node.id}
            onInput={(e) => {
              const el = e.currentTarget;
              const text = readInput(el);
              onTextChange(text);
              slash.handleInput();
              menus.handleInput();
              paintInput(el, text);
            }}
            onCompositionStart={startComposition}
            onCompositionEnd={(e) => {
              endComposition(e.currentTarget, onTextChange);
            }}
            onPaste={(e) => {
              const el = e.currentTarget;
              const next = pasteIntoBullet(
                e,
                el,
                node.id,
                getCtx,
                onTextChange,
                {
                  // THE exception: the title's siblings live outside the
                  // view, so inserting one would make it vanish. Remaining pasted
                  // roots become the title's prepended children instead.
                  placement: "child-prepend",
                  activeKey: instance.id,
                  rowEl: el.closest(".zoomed-title"),
                  focus: {
                    setPendingFocus,
                    placeCaretHere: (text, offset) => {
                      decorate(el, text, offset, true);
                      setCaretOffset(el, offset);
                      syncedRef.current = text;
                    },
                  },
                },
              );
              if (next !== null) syncedRef.current = next;
            }}
            // Copy/cut hand back the markdown SOURCE (a folded link's rendered
            // text drops the url half). See copySourceSelection.
            onCopy={(e) => copySourceSelection(e, e.currentTarget)}
            onCut={(e) => {
              const el = e.currentTarget;
              const next = cutSourceSelection(e, el, onTextChange);
              if (next !== null) syncedRef.current = next;
            }}
            onFocus={(e) => {
              if (e.target !== e.currentTarget) return;
              // Caret and node selection are mutually exclusive: focusing
              // the title leaves selection mode.
              clearSelection();
              const el = e.currentTarget;
              caretReveal.focus(el, node.text);
            }}
            onBlur={(e) => {
              if (e.target !== e.currentTarget) return;
              slash.close();
              menus.close();
              const el = e.currentTarget;
              caretReveal.blur();
              if (
                e.relatedTarget instanceof HTMLElement &&
                el.contains(e.relatedTarget)
              )
                return;
              const text = readSource(el);
              // A protected node left empty heals: restore its name + shake/toast.
              const restored = healProtectedText(node.id, text, el);
              if (restored !== null) syncedRef.current = restored;
              else if (hasFoldingToken(text)) {
                decorate(el, text, null, false);
                syncedRef.current = text;
              }
            }}
            onKeyDown={(e) => {
              if (locked && e.key === "/" && !slash.isOpen) {
                e.preventDefault();
                slash.openWithoutInput();
                return;
              }
              // While a menu is open its Enter/Arrow/Escape/Tab are handled here;
              // the title keymap above is suspended, so these are the sole
              // consumers. Both no-op when closed. A caret menu (#, [[) wins over
              // the `/` palette (they never co-open, but mirror OutlineRow's order).
              if (menus.handleKeyDown(e)) return;
              slash.handleKeyDown(e);
            }}
          />
        </span>
        {hasNativeHost() && (
          <TitleDayHeading target={ref} nodeId={node.id} text={node.text} />
        )}
        {/* Trailing decoration zone for the zoomed title (Seam F
          `title:after-text`) -- mirrors OutlineRow's `row:after-text`
          so the two render paths can't drift. Dormant until a trailing slot
          registers. */}
        <NodeDecorations
          node={node}
          position="title:after-text"
          getCtx={getCtx}
        />
        {slash.menu}
        {menus.menu}
      </h2>
      <div data-title-body>
        <NodeBody node={node} position="title:body" getCtx={getCtx} />
      </div>
    </>
  );
}

/** The trail includes the current page, whose title also appears below it. */
function BreadcrumbTrail({
  trail,
  rootId,
  onNavigate,
}: {
  trail: Node[];
  rootId: string;
  onNavigate: (toRootId: string | null, pivot: string) => void;
}) {
  const isMobile = useIsMobile();
  const renderGlassBreadcrumb = useContext(MobileBreadcrumb);
  const earlier = trail.slice(0, -2);

  // Narrow screens: Back to the direct parent plus an ancestor menu.
  // The focused node itself is the page title right below, so it is dropped.
  if (isMobile) {
    if (!renderGlassBreadcrumb) return null;
    const ancestors = trail.slice(0, -1);
    return renderGlassBreadcrumb({
      ancestors: ancestors.map((node) => ({
        id: node.id,
        label: crumbLabel(node),
      })),
      onNavigate: (id) => onNavigate(id, rootId),
      renderMenu: (trigger) => (
        <CollapsedCrumbs
          hidden={earlier}
          rootId={rootId}
          onNavigate={onNavigate}
          trigger={trigger}
        />
      ),
    });
  }

  // With room, keep the top-level context and fold only two or more
  // intervening ancestors. The compact trail puts all of them in the menu.
  const collapse = earlier.length > 2;
  const renderCrumb = (ancestor: Node) => (
    <Crumb
      key={ancestor.id}
      ancestor={ancestor}
      rootId={rootId}
      onNavigate={onNavigate}
    />
  );
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      {/* Zooming out: the current root is the pivot (title -> list item). */}
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label="Home"
        onClick={() => onNavigate(null, rootId)}
      >
        <HomeIcon />
      </Button>
      {earlier.length > 0 && (
        <>
          <span className="crumb-wide">
            {(collapse ? earlier.slice(0, 1) : earlier).map(renderCrumb)}
            {collapse && (
              <CollapsedCrumbs
                hidden={earlier.slice(1)}
                rootId={rootId}
                onNavigate={onNavigate}
              />
            )}
          </span>
          <span className="crumb-compact">
            <CollapsedCrumbs
              hidden={earlier}
              rootId={rootId}
              onNavigate={onNavigate}
            />
          </span>
        </>
      )}
      {trail.slice(-2).map(renderCrumb)}
    </nav>
  );
}

function Crumb({
  ancestor,
  rootId,
  onNavigate,
}: {
  ancestor: Node;
  rootId: string;
  onNavigate: (toRootId: string | null, pivot: string) => void;
}) {
  const label = crumbLabel(ancestor);
  return (
    <span className="crumb">
      <ChevronRightIcon className="sep" size={13} />
      <ActionButton
        className="crumb-link"
        title={label}
        onClick={() => onNavigate(ancestor.id, rootId)}
      >
        {label}
      </ActionButton>
    </span>
  );
}

/**
 * A crumb's display text: the node's PLAIN READING TEXT, never its source (#279).
 *
 * `flattenNodeText` is the same funnel the switcher titles and mirror-place
 * labels read through, and `inline-text.ts` names breadcrumb crumbs in its own
 * list of consumers — this surface was simply never wired to it, so a node
 * titled `**Sprint goals**` wore its asterisks in the trail.
 *
 * Flattening rather than RENDERING the markup is the deliberate call. A crumb is
 * wayfinding chrome that ellipsis-truncates; bold and code chips inside it
 * compete with the trail's own hierarchy. More decisively, a title can hold the
 * whole inline grammar — `[[node-links]]`, date tokens, `==highlights==` with a
 * leading colour emoji, `||spoilers||` — so a renderer covering only the four
 * forms #279 lists would leave the rest raw: the same bug, in a new coat. This
 * one call covers all of it, and a link folds to its label rather than its URL.
 *
 * `getTreeIndex()` (not `useTreeIndex()`) on purpose: node-link resolution needs
 * the index, but SUBSCRIBING the trail to it would re-render every crumb on
 * every keystroke anywhere in the outline. The trail's nodes already arrive from
 * `useTrail`, so the read is fresh whenever a crumb's own text changes. Same
 * pattern as `NodeDecorations`.
 */
function crumbLabel(ancestor: Node): string {
  return flattenNodeText(getTreeIndex(), ancestor.text).trim() || "Untitled";
}

/**
 * The collapsed middle of a deep trail. The "…" opens the hidden ancestors in a
 * dropdown menu. Uses the shared Base UI menu (like the header's More menu) so
 * its panel is *portaled* to the body -- essential here, since the breadcrumb is
 * a horizontal scroll container and a CSS-positioned panel would be clipped by
 * its overflow. Portaling also gives touch (tap-to-open), keyboard navigation,
 * and menu ARIA for free.
 */
function CollapsedCrumbs({
  hidden,
  rootId,
  onNavigate,
  trigger,
}: {
  hidden: Node[];
  rootId: string;
  onNavigate: (toRootId: string | null, pivot: string) => void;
  /** Narrow screens: the phone toolbar's trigger. Without a Home crumb beside
   *  it, the menu lists Home first. */
  trigger?: ReactElement<ComponentProps<"button">>;
}) {
  const menu = (
    <DropdownMenu title="Breadcrumbs">
      <DropdownMenuTrigger
        render={
          trigger ?? (
            <ActionButton
              className="crumb-ellipsis"
              aria-label="Show hidden breadcrumbs"
            >
              <MoreIcon size={14} />
            </ActionButton>
          )
        }
      />
      {/* Explicit width overrides the shared content's `w-(--anchor-width)`,
            which would otherwise pin the panel to the tiny "…" trigger's width.
            Near-full-viewport on mobile, capped at 22rem on desktop; each label
            ellipsis-truncates within it. */}
      <DropdownMenuContent
        align="start"
        sideOffset={14}
        appearance="desktop"
        className="w-[min(22rem,calc(100vw-1.5rem))]"
      >
        {trigger && (
          <DropdownMenuItem onAfterClose={() => onNavigate(null, rootId)}>
            <HomeIcon />
            Home
          </DropdownMenuItem>
        )}
        {hidden.map((ancestor) => (
          <DropdownMenuItem
            key={ancestor.id}
            onAfterClose={() => onNavigate(ancestor.id, rootId)}
          >
            <span className="min-w-0 flex-1 truncate">
              {crumbLabel(ancestor)}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  if (trigger) return menu;
  return (
    <span className="crumb crumb-collapsed">
      <ChevronRightIcon className="sep" size={13} />
      {menu}
    </span>
  );
}

function prefersReducedMotion(): boolean {
  return (
    hasWindow() &&
    hasMatchMedia() &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// Cross-node caret nav preserves the column: drop the caret at the same
// viewport x the user left at, on the line nearest the side they're entering
// from (top line coming down, bottom line coming up). The browser already laid
// the text out, so we ask it which character sits under that point via
// caretPositionFromPoint -- no text-measurement library needed.
function placeCaretAtColumn(
  el: HTMLElement,
  direction: "up" | "down",
  x: number,
) {
  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  // Aim at the vertical middle of the first (down) or last (up) visual line.
  const y =
    direction === "down" ? rect.top + lineH / 2 : rect.bottom - lineH / 2;
  // Keep the probe inside the element so it can't hit a neighbor.
  const clampedX = Math.max(rect.left + 1, Math.min(x, rect.right - 1));

  const hit = caretFromPoint(clampedX, y);
  if (hit && el.contains(hit.node)) {
    const range = document.createRange();
    range.setStart(hit.node, hit.offset);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return;
  }
  // Probe missed the text (empty bullet, x past the line end): fall back to the
  // edge we entered from.
  if (direction === "down") placeCaretAtStart(el);
  else placeCaretAtEnd(el);
}
