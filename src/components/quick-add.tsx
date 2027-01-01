// Quick-add: a distraction-free capture surface. Core chrome mounted
// once in `__root.tsx`, opened by the bare "q" hotkey (Todoist parity -- fired
// only when you're not typing) / a Cmd+K action / the phone header button. It captures a
// REAL node in one gesture and never shows you Today unless you choose to look:
//
//  - The node is BORN on the first keystroke in the current destination, edited
//    live-synced. An untouched or fully-cleared capture leaves NOTHING behind
//    (discard-if-empty).
//  - Enter = commit & CLOSE: files the single node and
//    dismisses the overlay. If you're NOT viewing the destination (the current
//    zoom root differs from where it landed), a sonner toast confirms it with a
//    "Go there" action that zooms to the destination. An empty Enter just closes.
//  - Cmd+Enter = commit & NEXT: files the node, clears the editor, keeps the
//    overlay open, and appends to the session list -- the rapid-fire burst path.
//    (This DROPS the mini-editor's old Mod+Enter bindings -- the inline-link-open
//    special case and todos' toggle-task; todo toggle stays on /todo and Mod+D.)
//    Each capture is its own sibling appended at the BOTTOM of the destination.
//  - The destination defaults to Today via the `captureDestination` seam (the
//    daily plugin fills it, seed-free -- core never imports daily). A `Today ▾`
//    chip retargets the CURRENT node; the destination resets to Today per node.
//  - A quiet running list of THIS session's captures gives proof-of-capture in
//    the Cmd+Enter multi-capture flow (Enter closes before it's useful); each
//    row relocates inline.
//  - Once a capture is BORN, the node's before-text slots (Seam F -- the todos
//    checkbox et al.) render inline in the mini-editor, mirroring ZoomedTitle, so
//    `/todo` shows a real checkbox. Decoration only -- no structural nav leaks.
//  - Every commit and live-move is ONE `runStructural` batch.
//
// The surface is a full mini single-node editor (`MiniNodeEditor`) so #tags,
// [[links, /paragraph, emphasis/highlight/spoiler, folding, and the caret menus
// all work live. It is the THIRD render path for a node (bullet -> zoomed title
// -> mini-editor): it reuses the SAME shared primitives ZoomedTitle uses
// (decorate/readSource/caret math, the reveal watcher, the slash + caret-menu
// engines) rather than reimplementing them, with a curated TEXT-AUTHORING-ONLY
// keymap -- the structural verbs (Move/Mirror/Delete/Send to Today) are filtered
// out of the palette, and no indent/outdent/zoom/cross-bullet nav is wired, so
// the capture can never act in the destination's context.

import { useHotkeys, type UseHotkeyDefinition } from "@tanstack/react-hotkeys";
import { useNavigate } from "@tanstack/react-router";
import { Cause, Effect } from "effect";
import Fuse from "fuse.js";
import {
  forwardRef,
  Fragment,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { hasNativeHost, NativeView } from "@/host/native";
import {
  AttachmentIcon,
  ChevronDownIcon,
  EnterIcon,
  HomeIcon,
  PlusIcon,
  SunIcon,
} from "@/lib/icons";

import type {
  CaptureDestination,
  CommandSpec,
  PluginContext,
  SlotSpec,
} from "../plugins/types";
import type { NodeCommands } from "./node-commands";

import {
  loadEditorFeatures,
  peekEditorFeatures,
  useEditorFeatures,
} from "../data/editor-features";
import {
  capture,
  finishHistoryScope,
  trackPendingCapture,
} from "../data/history";
import { getLiveNodes } from "../data/live-nodes";
import {
  appendChild,
  moveNode,
  removeNode,
  setIsTask,
  setKind,
  setText,
  toggleCompleted,
} from "../data/mutations";
import { isNodesLimitError } from "../data/nodes-client-effect";
import { appRuntime } from "../data/runtime";
import { keepDraft, notifySaveFailed } from "../data/save-failure";
import { runStructural, runStructuralTracked } from "../data/structural";
import {
  buildTreeIndex,
  childrenOf,
  createId,
  createNode,
  isNodeLocked,
  type Node,
  type TreeIndex,
} from "../data/tree";
import { getTreeIndex, useNode } from "../data/tree-store";
import { getViewRootId } from "../data/view-state";
import { useCoarsePointer } from "../hooks/use-coarse-pointer";
import { useKeyboardViewport } from "../hooks/use-keyboard-viewport";
import { useIsMobile } from "../hooks/use-mobile";
import {
  Attachments,
  ImageThumbnails,
  imagePreviewText,
} from "../plugins/images";
import {
  type ImageContext,
  attachmentSheet,
  pickFiles,
  discardUploads,
  hasBlockingUploads,
  hasHeldUploads,
  imageTarget,
  releaseUploads,
  stageFiles,
  useUploads,
  dragImages,
  dropImages,
} from "../plugins/images/upload";
import {
  afterPaste,
  getCaptureDestination,
  hasFoldingToken,
  keymapSpecs,
  usePluginChrome,
} from "../plugins/registry";
import { useCaretReveal, useInputDecoration } from "./editor-decoration";
import {
  captureTextHistory,
  runHistoryRestoreE,
  takeTextHistory,
  useHistoryState,
} from "./history-restore";
import { decorate, setSelectionOffsets, readSource } from "./inline-code";
import { useMenus } from "./menu-engine";
import {
  buildTargetCandidates,
  targetSearchOptions,
} from "./node-target-search";
import {
  copySourceSelection,
  cutSourceSelection,
  pasteIntoBullet,
} from "./paste";
import {
  setQuickAddOpener,
  type QuickAddAttachment,
  type QuickAddSeed,
} from "./quick-add-opener";
import { useQuoteMarkerBackspace } from "./quote-marker";
import { useNativeFormatInput } from "./selection-format";
import { useSlashMenu } from "./slash-menu";
import { typingSuggestionsHeight } from "./typing-suggestions";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./ui/command";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Kbd, KbdGroup } from "./ui/kbd";
import {
  ResponsivePopover as Popover,
  ResponsivePopoverContent as PopoverContent,
  ResponsivePopoverTrigger as PopoverTrigger,
} from "./ui/responsive-popover";
import { type MarkerPair, toggleWrapSelection } from "./wrap";

/** A concrete destination a target pick yields: the parent node id (null = top
 *  level) plus its label. The overlay wraps it into a lazy {@link
 *  CaptureDestination} (resolve -> the fixed id) for the current draft. */
interface PickTarget {
  parentId: string | null;
  label: string;
}

declare module "@/host/native" {
  interface NativeViews {
    quickAdd: {
      destination: string;
      busy: boolean;
      hasText: boolean;
      attached: boolean;
      attach: () => void;
      close: () => void;
      focus: () => void;
      done: () => void;
      addAnother: () => void;
      openDestination: () => void;
      onAttached: () => void;
    };
    quickAddDestination: {
      query: string;
      setQuery: (text: string) => void;
      showHome: boolean;
      current: string | undefined;
      results: Node[];
      label: (node: Node) => string;
      onPick: (target: { parentId: string | null; label: string }) => void;
      close: () => void;
    };
  }
}

// --- The curated slash palette ----------------------------------
//
// Text-authoring only: Select (quick-add has no outline to select in) and the structural verbs (core Move/Mirror/Delete and the
// row verbs Move up/down, Collapse/Expand, Zoom in, daily's
// Send/Mirror to Today) are filtered out so the capture surface can never
// relocate itself mid-compose. Everything else -- /paragraph, /todo, /bullet,
// the emphasis/highlight/spoiler wraps -- stays.
const STRUCTURAL_COMMAND_IDS = new Set([
  "move",
  "mirror",
  "move-up",
  "move-down",
  "move-to-top",
  "move-to-bottom",
  "collapse",
  "expand",
  "zoom",
  "present",
  "delete",
  "send-to-today",
  "mirror-to-today",
  "lock",
  "unlock",
  "select",
]);
function quickAddCommandFilter(spec: CommandSpec): boolean {
  return !STRUCTURAL_COMMAND_IDS.has(spec.id);
}

// A stable placeholder node for the interval BEFORE the first keystroke (the
// node is born on first input). Slash/menu `available` checks read it; command
// `run`s never fire against it (picks happen after born, a later render).
const PLACEHOLDER_NODE: Node = createNode({
  id: "__quick_add_draft__",
  text: "",
});

// --- The mini single-node editor -------------------------------------------

export interface MiniEditorHandle {
  focus(): void;
  clear(): void;
  readText(): string;
  syncAttachment(text: string): void;
  restore(
    text: string,
    caret?: { start: number; end: number; backward?: boolean } | null,
  ): void;
}

/** The contentEditable capture surface for ONE node. A curated, text-authoring
 *  fork of `OutlineEditor`'s `ZoomedTitle` (docs/plugins.md "A node renders in three
 *  places"): it calls the SAME shared decorate/caret/slash/menu primitives,
 *  but wires NO structural nav and a filtered `/` palette. `onText`
 *  is born-aware (creates the node on the first non-empty input, possibly async
 *  while the daily claim settles -- the DOM already holds the typed char, so the
 *  keystroke never blocks).
 *
 *  DRIFT OBLIGATION: this handler block deliberately MIRRORS
 *  `ZoomedTitle`'s contentEditable wiring (onInput/onPaste/onCopy/onCut/onFocus/
 *  onBlur/onKeyDown + the slash/menus engines + the caret-reveal watcher + the
 *  `*:before-text` node slots -- the THIRD render path for a node's decorations,
 *  docs/plugins.md "A node renders in three places"). The duplication is accepted rather
 *  than extracting a shared hook (that would touch the outline's hot path for one
 *  consumer). When you change caret/decorate/menu/slot behavior in ZoomedTitle,
 *  mirror it here (and vice versa). Two DELIBERATE divergences from the title:
 *  (1) the keymap is text-authoring-only -- Enter commits & closes, Cmd+Enter
 *  commits & continues, and the title's Mod+Enter (inline-link-open + todos
 *  toggle) is DROPPED here (todo toggle stays on /todo + Mod+D); (2) only the
 *  PLUGIN slots render, and only once BORN -- the core paragraph-mark/protected-
 *  lock/mirror-badge decorations are omitted (a fresh capture is never a
 *  paragraph title, protected, or a mirror source). */
const MiniNodeEditor = forwardRef<
  MiniEditorHandle,
  {
    node: Node;
    getCtx: () => PluginContext;
    onText: (text: string) => void;
    onAfterPaste: typeof afterPaste;
    /** Enter: commit the single node & close the overlay (toast if off-page). */
    onCommit: () => void;
    /** Cmd+Enter: commit & keep going -- clear the editor, overlay stays open. */
    onCommitNext: () => void;
    onEscape: () => void;
    onHistory: (kind: "undo" | "redo") => void;
    /** Initial shared draft text. Decorated when the portal brings the editor up. */
    seedText?: string;
  }
>(function MiniNodeEditor(
  {
    node,
    getCtx,
    onText,
    onAfterPaste,
    onCommit,
    onCommitNext,
    onEscape,
    onHistory,
    seedText,
  },
  handle,
) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const {
    syncedRef,
    composingRef,
    paintInput,
    startComposition,
    endComposition,
  } = useInputDecoration(ref);
  const caretReveal = useCaretReveal(composingRef, syncedRef);
  // Backspace at or inside a quote's `> ` unquotes the draft.
  useQuoteMarkerBackspace(ref, onText);
  const { slotsByPosition } = usePluginChrome();
  const ownsFormatEditable = useCallback(
    (el: HTMLElement) => ref.current === el,
    [],
  );
  const toggleNativeMarker = useCallback(
    (marker: MarkerPair) => {
      toggleWrapSelection(node.id, marker, (_id, text) => onText(text));
    },
    [node.id, onText],
  );
  useNativeFormatInput(ownsFormatEditable, toggleNativeMarker);

  useEffect(() => {
    const el = ref.current;
    if (!el || seedText === undefined || syncedRef.current === seedText) return;
    decorate(el, seedText, seedText.length, false);
    syncedRef.current = seedText;
    el.focus({ preventScroll: true });
    setSelectionOffsets(el, seedText.length, seedText.length);
  }, [seedText, syncedRef]);

  useImperativeHandle(
    handle,
    () => ({
      focus: () => ref.current?.focus(),
      clear: () => {
        const el = ref.current;
        if (el) decorate(el, "", null, false);
        syncedRef.current = "";
      },
      readText: () => (ref.current ? readSource(ref.current) : ""),
      syncAttachment: (text) => {
        const el = ref.current;
        if (!el) return;
        decorate(el, text, null, document.activeElement === el);
        syncedRef.current = text;
      },
      restore: (text, caret) => {
        const el = ref.current;
        if (!el) return;
        decorate(el, text, caret?.start ?? text.length, true);
        syncedRef.current = text;
        el.focus();
        setSelectionOffsets(
          el,
          caret?.start ?? text.length,
          caret?.end ?? text.length,
          caret?.backward,
        );
      },
    }),
    [syncedRef],
  );

  // The `/` palette (Seam C), curated to text-authoring commands. Same wiring as
  // ZoomedTitle; the keymap below is gated on `!slash.isOpen`.
  const slash = useSlashMenu({
    node,
    ctx: getCtx,
    getEl: () => ref.current,
    onTextChange: onText,
    commandFilter: quickAddCommandFilter,
  });

  // The caret menus (Seam H): the `#` tag picker, `[[` node-link + date pickers.
  const menus = useMenus({
    node,
    getEl: () => ref.current,
    ctx: getCtx,
    onTextChange: onText,
  });

  // Text-authoring keymap ONLY: the plugin keymaps (emphasis Mod+B/I/
  // U, highlight, spoiler, todos toggle) all format text or node state -- none is
  // structural nav (indent/move/zoom are core-reserved keys we never wire here).
  //
  // Enter = commit & CLOSE; Cmd+Enter = commit & keep going.
  // Cmd+Enter is claimed OUTRIGHT here, so the mini-editor DROPS the title path's
  // two Mod+Enter behaviors: the inline-link-open special case AND todos'
  // toggle-task keymap contribution (filtered out below). Todo toggle stays
  // reachable via `/todo` and Mod+D -- this suppression is scoped to quick-add;
  // OutlineRow/ZoomedTitle keep their Mod+Enter bindings.
  useHotkeys(
    [
      { hotkey: "Enter", callback: () => onCommit() },
      { hotkey: "Mod+Enter", callback: () => onCommitNext() },
      {
        hotkey: "Escape",
        callback: (event) => {
          // Don't ask twice via the dialog's document listener on cancel.
          event.stopPropagation();
          onEscape();
        },
      },
      ...keymapSpecs
        .filter((k) => k.hotkey !== "Mod+Enter")
        .map((k) => ({
          // SAFETY: KeymapSpec.hotkey is documented as a react-hotkeys combo string
          hotkey: k.hotkey as UseHotkeyDefinition["hotkey"],
          callback: () => k.run(node.id, getCtx()),
        })),
    ],
    // Suspend while a menu owns the keys, exactly like ZoomedTitle.
    { target: ref, enabled: !slash.isOpen && !menus.isOpen },
  );

  // The node's before-text slots (Seam F), mirroring ZoomedTitle's
  // `title:before-text` wiring -- but ONLY the plugin slots (todos checkbox et
  // al.) and ONLY once the draft is BORN. Before born the node is the
  // PLACEHOLDER_NODE (a fake id), whose `getCtx().mutations` would target the
  // placeholder; a slot's own onChange must never fire against it. Node-state is
  // queued as an intent until born (runNodeIntent), so `/todo` on an unborn draft
  // sets no checkbox yet -- it appears the instant the node is real.
  const born = node.id !== PLACEHOLDER_NODE.id;
  const beforeTextSlots: readonly SlotSpec[] = born
    ? (slotsByPosition.get("title:before-text") ?? [])
    : [];

  return (
    <div
      className="quick-add-editor"
      data-typing-menu-open={slash.isOpen || menus.isOpen ? "" : undefined}
    >
      {beforeTextSlots.map((slot) => (
        <Fragment key={slot.id}>{slot.render(node, getCtx)}</Fragment>
      ))}
      <span
        ref={ref}
        className="node-text"
        contentEditable
        suppressContentEditableWarning
        spellCheck
        role="textbox"
        aria-label="Quick add"
        aria-multiline="true"
        data-history-key={node.id}
        data-history-node-id={node.id}
        data-placeholder="Capture a thought…"
        onInput={(e) => {
          const el = e.currentTarget;
          const text = readSource(el);
          onText(text);
          slash.handleInput();
          menus.handleInput();
          paintInput(el, text);
        }}
        onCompositionStart={startComposition}
        onCompositionEnd={(e) => {
          endComposition(e.currentTarget, onText);
        }}
        onPaste={(e) => {
          const el = e.currentTarget;
          // `structural=null`: a multi-line paste joins with spaces rather than
          // creating a subtree -- the capture stays a single node (
          // markdown-tree paste is the outline's). Post-paste work waits for
          // this draft's real, persisted ID, even if capture closes meanwhile.
          const next = pasteIntoBullet(
            e,
            el,
            node.id,
            getCtx,
            onText,
            null,
            onAfterPaste,
          );
          if (next !== null) syncedRef.current = next;
        }}
        onCopy={(e) => copySourceSelection(e, e.currentTarget)}
        onCut={(e) => {
          const el = e.currentTarget;
          const next = cutSourceSelection(e, el, onText);
          if (next !== null) syncedRef.current = next;
        }}
        onFocus={(e) => {
          if (e.target !== e.currentTarget) return;
          const el = e.currentTarget;
          caretReveal.focus(el, readSource(el));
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
          if (hasFoldingToken(text)) {
            decorate(el, text, null, false);
            syncedRef.current = text;
          }
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
            e.preventDefault();
            e.stopPropagation();
            onHistory(e.shiftKey ? "redo" : "undo");
            return;
          }
          if (menus.handleKeyDown(e)) return;
          slash.handleKeyDown(e);
        }}
      />
      {slash.menu}
      {menus.menu}
    </div>
  );
});

// --- The compact retarget picker -------------------------------------------
//
// Reuses `/move`'s target-search config + candidate builder (node-target-search.ts,
// so the two pickers can't rank the same query differently) -- but INLINE, not a
// modal-over-modal. Picking calls `onPick` with the chosen
// destination; "Top level" is the Home option.

const TARGET_LIMIT = 30;

function CaptureTargetPicker({
  index,
  excludeId,
  onPick,
  onCancel,
  current,
}: {
  index: TreeIndex;
  /** The node being retargeted -- excluded from its own destination list. */
  excludeId: string | null;
  onPick: (target: PickTarget) => void;
  onCancel: () => void;
  /** The destination label shown as the current choice on iOS. */
  current?: string;
}) {
  const { aliasProviders } = usePluginChrome();
  const [query, setQuery] = useState("");
  const candidates = useMemo(
    () =>
      buildTargetCandidates(
        index,
        excludeId ? new Set([excludeId]) : new Set(),
      ),
    [index, excludeId],
  );
  const fuse = useMemo(
    () => new Fuse(candidates, targetSearchOptions(aliasProviders)),
    [candidates, aliasProviders],
  );
  const q = query.trim();
  const results = q
    ? fuse.search(q, { limit: TARGET_LIMIT }).map((r) => r.item)
    : candidates.slice(0, TARGET_LIMIT);
  const showHome = q === "" || "top level".includes(q.toLowerCase());

  const label = (n: Node) => n.text.trim() || "Untitled";

  if (hasNativeHost())
    return (
      <NativeView
        name="quickAddDestination"
        model={{
          query,
          setQuery,
          showHome,
          current,
          results,
          label,
          onPick,
          close: onCancel,
        }}
      />
    );

  return (
    <Command shouldFilter={false} appearance="picker">
      <CommandInput
        autoFocus
        data-sheet-autofocus
        value={query}
        onValueChange={setQuery}
        placeholder="Capture into…"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {/* Keep focus in the search field while an option is pressed: a blur
          would drop the phone keyboard and move the sheet before the click. */}
      <CommandList
        className="max-h-56"
        onMouseDown={(event) => event.preventDefault()}
      >
        {showHome && (
          <CommandGroup heading="Top level">
            <CommandItem
              value="__home__"
              onSelect={() => onPick({ parentId: null, label: "Top level" })}
            >
              <HomeIcon className="size-4 shrink-0 opacity-70" />
              <span>Top level</span>
            </CommandItem>
          </CommandGroup>
        )}
        {results.length > 0 && (
          <CommandGroup heading="Capture into">
            {results.map((n) => (
              <CommandItem
                key={n.id}
                value={n.id}
                onSelect={() => onPick({ parentId: n.id, label: label(n) })}
              >
                <span className="truncate">{label(n)}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

/** The destination selector: a trigger button whose press opens the {@link
 *  CaptureTargetPicker} in an origin-aware popover ANCHORED to the button (was an in-place swap that shoved the capture text around).
 *  Shared by the current-draft chip and each session row, so the two rank the
 *  same query identically and neither reflows the overlay when picking. Base UI's
 *  Popover scales from `--transform-origin` and knows it's a child popup of the
 *  Quick-add Dialog, so the dialog's focus trap lets the picker input take focus.
 */
function DestinationButton({
  index,
  excludeId,
  onPick,
  open: controlledOpen,
  onOpenChange,
  restoreDraft,
  triggerClassName,
  title,
  children,
  ...dataProps
}: {
  index: TreeIndex;
  /** The node being (re)targeted -- excluded from its own destination list. */
  excludeId: string | null;
  onPick: (target: PickTarget) => void;
  /** The current draft's picker is controlled by its sheet; iOS opens it from
   *  a native tool instead of a chip. Session rows leave this uncontrolled. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Puts the current draft back after a native picker is cancelled. */
  restoreDraft?: () => void;
  triggerClassName?: string;
  title?: string;
  children: ReactNode;
  /** e.g. `data-quick-add-dest` for the e2e chip locator. */
  "data-quick-add-dest"?: string;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const mobile = useIsMobile();
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  if (hasNativeHost())
    return (
      <>
        {onOpenChange === undefined && (
          <ActionButton
            className={triggerClassName}
            title={title}
            {...dataProps}
            onClick={() => setOpen(true)}
          >
            {children}
          </ActionButton>
        )}
        {open && (
          <CaptureTargetPicker
            current={dataProps["data-quick-add-dest"]}
            index={index}
            excludeId={excludeId}
            onPick={(target) => {
              setOpen(false);
              onPick(target);
            }}
            onCancel={() => {
              restoreDraft?.();
              setOpen(false);
            }}
          />
        )}
      </>
    );
  return (
    <Popover title="Capture destination" open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={triggerClassName} title={title} {...dataProps}>
        {children}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        appearance="flush"
        className="w-80 max-w-[calc(100vw-2rem)] gap-0"
      >
        <CaptureTargetPicker
          index={index}
          excludeId={excludeId}
          onPick={(target) => {
            // Release the child focus trap while iOS still accepts focus
            // from this tap. Waiting for the exit animation hides the keyboard.
            if (mobile) flushSync(() => setOpen(false));
            else setOpen(false);
            onPick(target);
          }}
          onCancel={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

// --- The session-capture list ----------------------------------------------

function SessionCaptureRow({
  id,
  label,
  index,
  onRelocate,
}: {
  id: string;
  label: string;
  index: TreeIndex;
  onRelocate: (target: PickTarget) => void;
}) {
  const node = useNode(id);
  // A discarded capture (undo, or a later empty-clear) drops out of the list.
  if (!node) return null;
  const text = imagePreviewText(node.text).trim() || "Untitled";
  return (
    <li className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
      <EnterIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
      <ImageThumbnails text={node.text} compact />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <DestinationButton
        index={index}
        excludeId={id}
        onPick={onRelocate}
        title={label}
        triggerClassName="max-w-40 shrink-0 truncate rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-transform hover:bg-muted-foreground/10 active:scale-[0.97]"
      >
        {label}
      </DestinationButton>
    </li>
  );
}

// --- The overlay shell + capture engine ------------------------------------

interface Capture {
  id: string;
  label: string;
}

function finishUploads(scope: string) {
  if (hasBlockingUploads(scope)) {
    toast("Finish uploading or remove the pending files first.");
    return false;
  }
  // Only rejected files remain. Clear them before switching drafts or
  // closing, so the discard prompt never treats them as pending work.
  discardUploads(scope);
  return true;
}

/** A single in-progress capture. Self-contained so committing can hand the old
 *  draft off (its born finishes against its OWN text) and start a fresh one
 *  synchronously. Every field a born reads lives HERE, not in shared
 *  mutable overlay state, so concurrent drafts and a slow resolve can't corrupt
 *  each other. */
interface DraftState {
  scope: string;
  editVersion: number;
  finished: boolean;
  lastId: string | null;
  birthHistory: ReturnType<typeof takeTextHistory> | null;
  /** The settled node id, or null until born resolves. */
  id: string | null;
  /** The latest typed text (read by an in-flight born at CREATE time, so it
   *  reflects everything typed while the destination claim was resolving). */
  text: string;
  /** The in-flight born, or null. De-dupes concurrent borns; cleared back to
   *  null when a born settles WITHOUT creating (empty text), so a later keystroke
   *  can retry instead of hitting a poisoned dead promise. */
  promise: Promise<string | null> | null;
  /** This draft's destination resolver (get-or-create the parent, seed-free).
   *  Reassigned on retarget so a not-yet-resolved born lands under the new pick. */
  resolveParent: () => Promise<string | null>;
  /** A retarget that landed after the born already resolved its parent (`null` =
   *  none): the born prefers this at CREATE time so it lands under the pick, not
   *  the stale resolved parent. */
  desiredParent: { value: string | null } | null;
  /** Node-state commands (/todo, /paragraph, Mod+D) issued before the node
   *  exists: queued here and applied against the REAL id once it borns, never
   *  against the placeholder id. */
  intents: Array<(id: string) => void>;
  /** A shared draft waits for Done: typing edits the draft, never the outline. */
  held: boolean;
  /** Initial shared text for the mounted editor; changes only with a new draft. */
  seedText: string | null;
}

function makeDraft(resolveParent: () => Promise<string | null>): DraftState {
  return {
    scope: createId(),
    editVersion: 0,
    finished: false,
    lastId: null,
    birthHistory: null,
    id: null,
    text: "",
    promise: null,
    resolveParent,
    desiredParent: null,
    intents: [],
    held: false,
    seedText: null,
  };
}

function QuickAddOverlay({
  onClose,
  editorRef,
  seed,
}: {
  onClose: () => void;
  editorRef: RefObject<MiniEditorHandle | null>;
  seed: { id: number; value: QuickAddSeed } | null;
}) {
  const { daily } = useEditorFeatures();
  const [overlay, setOverlay] = useState<ReactNode>(null);
  // The off-page toast's "Go there" zooms to the destination.
  // Quick-add is mounted in `__root.tsx`, inside the router, so the
  // TanStack navigate is available here just as it is to move-dialog/daily.
  const navigate = useNavigate();
  const coarse = useCoarsePointer();
  const mobile = useIsMobile();
  // Switching portals on rotation would replace the live contentEditable.
  const [sheet] = useState(mobile || coarse);
  const { busy } = useHistoryState();
  const { height, offsetTop } = useKeyboardViewport();
  const below = Math.max(
    0,
    document.documentElement.clientHeight - height - offsetTop,
  );

  // The destination for the CURRENT draft (resets to the default per node). The
  // default is the LAZY provider (label known now, node created only at born) --
  // captured fresh each open. Refs shadow the state so born/live-move read the
  // live value at event time.
  const [dest, setDest] = useState<CaptureDestination>(getCaptureDestination);
  const destRef = useRef(dest);
  const defaultRef = useRef<CaptureDestination>(dest);

  // The current draft. Born LAZILY on the first keystroke: the typed
  // char is already in the DOM (native contentEditable) and the destination
  // resolve (the daily atomic claim) is awaited OFF the keystroke path, so typing
  // never blocks. The draft owns ALL state a born reads (text/target/intents),
  // so committing starts a fresh draft immediately while the previous born
  // finishes against its OWN object.
  const [currentDraft, setCurrentDraft] = useState(() => {
    const draft = makeDraft(dest.resolve);
    if (seed) {
      draft.text = seed.value.text;
      draft.held = true;
      draft.seedText = seed.value.text;
    }
    return draft;
  });
  const draftRef = useRef(currentDraft);
  const handledSeed = useRef(seed?.id ?? null);
  useEffect(() => {
    const previous = defaultRef.current;
    const next = getCaptureDestination();
    defaultRef.current = next;
    const draft = draftRef.current!;
    // Change only an untouched default. A chosen target or already-started
    // capture keeps its location; the next capture uses the new default.
    if (
      !draft.id &&
      !draft.promise &&
      draft.resolveParent === previous.resolve
    ) {
      draft.resolveParent = next.resolve;
      destRef.current = next;
      setDest(next);
    }
  }, [daily]);
  // `draftId` mirrors the CURRENT draft's settled id, for rendering its node.
  const [draftId, setDraftId] = useState<string | null>(null);
  // Enable the next capture on input, even if Today is still resolving.
  const [hasText, setHasText] = useState(
    () => (seed?.value.text.trim() ?? "") !== "",
  );

  const [captures, setCaptures] = useState<Capture[]>([]);
  // Native opens the current draft's destination picker from its sheet tool.
  const [destinationOpen, setDestinationOpen] = useState(false);
  // A native sheet publishes itself before it covers the outline. Mount the
  // web editor only once the shell reports it attached; browsers have no sheet.
  const [attached, setAttached] = useState(() => !hasNativeHost());
  const stagedUploads = useUploads(currentDraft.scope, []);
  const [finalizing, setFinalizing] = useState(false);
  const pendingCommit = useRef<(() => void) | null>(null);

  const liveDraft = useNode(draftId ?? "");
  const node = draftId && liveDraft ? liveDraft : PLACEHOLDER_NODE;

  // `mountedRef` lets an in-flight born SAVE its capture even if the overlay
  // closed mid-claim (commit-immediately) without a post-unmount setState.
  const mountedRef = useRef(true);
  // Serializes the node-CREATE step across drafts (not the resolves), so rapid
  // Enters preserve chronological order regardless of which resolve settles
  // first (bug 6). Overlay-scoped, reset each open.
  const createChainRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (draftRef.current) discardUploads(draftRef.current.scope);
    };
  }, []);

  // Live-move a node under a new parent as ONE atomic batch. Skips the
  // undo point when nothing actually moved (re-picking the same parent), via the
  // move-dialog drop-on-no-op pattern -- SAFE here because the capture we just
  // pushed is guaranteed the stack top (relocate is atomic, nothing between).
  const relocate = useCallback(
    (id: string, parentId: string | null, scope?: string) => {
      const index = getTreeIndex();
      const kids = childrenOf(index, parentId);
      const after = kids.length ? kids[kids.length - 1]!.id : null;
      const drop = capture(index, id, null, { label: "move", scope });
      const moved = runStructural(() => {
        return moveNode(index, id, parentId, after);
      });
      if (!moved) drop();
    },
    [],
  );

  // Kick off a draft's born. Serialized through `createChainRef` so the CREATE
  // steps run in submission order (chronological log). Resolves the draft's
  // destination (get-or-create Today, seed-free), creates the node from the
  // draft's OWN latest text as ONE `runStructural` batch, applies any queued
  // node-state intents, and lands it under the currently-desired target (a
  // retarget mid-flight wins). Idempotent (returns the live promise). If the
  // text is empty at create time (cleared, or an abandoned open), NOTHING is
  // created AND the cached promise is released so a later keystroke can retry.
  const startBorn = useCallback((d: DraftState): Promise<string | null> => {
    if (d.promise) return d.promise;
    // After dismissal or Save & add another, the editor no longer holds this
    // text. Use the account's Review screen rather than retrying a write
    // whose acknowledgement may have been lost.
    function recoverFinishedDraft() {
      if (!d.finished || !d.text.trim()) return false;
      keepDraft(d.scope, d.text);
      notifySaveFailed(null);
      return true;
    }
    const prev = createChainRef.current;
    const p = (async (): Promise<string | null> => {
      await prev; // preserve create order across drafts (bug 6)
      if (d.id) return d.id;
      // The destination provider (Seam L) REJECTS when it named a target it
      // couldn't mint (F2) -- a failure, NOT the legit `null` = "top level". Abort
      // the born: create NOTHING, keep the draft text + the overlay so nothing is
      // lost, and surface it once -- unless the rejection is the free-tier cap
      // (`isNodesLimitError`), whose dedicated upgrade toast already fired
      // (persistStructuralBatch), so the generic notice would double-toast.
      // Returning null below releases the cached promise, so a later keystroke
      // retries. An untouched draft that never typed won't reach here (born
      // fires only on non-empty input).
      let resolved: string | null;
      try {
        resolved = await d.resolveParent();
      } catch (err) {
        if (!recoverFinishedDraft() && !isNodesLimitError(err)) {
          toast.error(`Couldn’t open ${destRef.current.label}`, {
            id: "quick-add-destination-failed",
            description: "Check your connection and try again.",
          });
        }
        return null;
      }
      if (d.text.trim() === "") return null; // empty -> no node
      // A retarget that landed after we called resolveParent wins at create time.
      const target = d.desiredParent ? d.desiredParent.value : resolved;
      const index = getTreeIndex();
      const kids = childrenOf(index, target);
      const after = kids.length ? kids[kids.length - 1]!.id : null;
      const newId = createId();
      // Apply any queued node-state intents (/todo, /paragraph, Mod+D) INSIDE the
      // same batch as the insert -- so the node is born with its state in ONE
      // atomic op. Applying them AFTER (a separate PATCH) races the insert POST
      // on the wire: the field edit can reach the DO before the node exists there
      // and be lost. Coalescing into one batch removes the race.
      const intents = d.intents;
      d.intents = [];
      const { persisted } = runStructuralTracked(() => {
        capture(index, null, d.birthHistory?.tag ?? null, {
          label: "capture",
          scope: d.scope,
          location: d.birthHistory?.location ?? {
            rootId: getViewRootId(),
            rowKey: null,
            caret: null,
            selection: null,
          },
        });
        appendChild(target, after, d.text, newId);
        for (const intent of intents) intent(newId);
      });
      d.id = newId;
      d.lastId = newId;
      if (d.finished) finishHistoryScope(d.scope);
      if (mountedRef.current && draftRef.current === d) setDraftId(newId);
      try {
        await persisted;
      } catch (error) {
        if (!recoverFinishedDraft()) notifySaveFailed(error);
        d.id = null;
        return null;
      }
      return newId;
    })();
    d.promise = p;
    trackPendingCapture(p);
    createChainRef.current = p.then(
      () => {},
      () => {},
    );
    // Release a cached promise that created nothing, so a later keystroke on the
    // same draft can retry instead of hitting a poisoned dead promise (bug 1).
    void p.then((id) => {
      if (id === null && d.promise === p) d.promise = null;
    });
    return p;
  }, []);

  // Born-aware text writer for the CURRENT draft: the first non-empty input kicks
  // off the lazy born; later inputs are direct field PATCHes (never structural --
  // the keystroke path must not await an echo). Always records the
  // latest text so an in-flight born creates with everything typed so far.
  const commitText = useCallback(
    (text: string, onRollback?: () => void) => {
      const d = draftRef.current!;
      d.editVersion++;
      d.text = text;
      setHasText(text.trim() !== "");
      if (d.id) {
        if (getTreeIndex().byId.get(d.id)?.text === text) return;
        captureTextHistory(d.id, d.scope);
        setText(d.id, text, onRollback);
        return;
      }
      if (text.trim() === "") return;
      d.birthHistory ??= takeTextHistory(PLACEHOLDER_NODE.id);
      if (!d.held) void startBorn(d);
    },
    [startBorn],
  );

  // A node-STATE command (/todo, /paragraph, /bullet, Mod+D/Mod+Enter) targets
  // the draft's REAL id -- never the placeholder. If the node exists, apply now;
  // otherwise QUEUE the intent so it applies when the draft borns (bug 4). This
  // is why the slash/keymap can't throw against "__quick_add_draft__".
  const runNodeIntent = useCallback(
    (apply: (id: string) => void) => {
      const d = draftRef.current!;
      if (d.id) {
        capture(getTreeIndex(), d.id, null, { label: "kind", scope: d.scope });
        apply(d.id);
        return;
      }
      d.intents.push(apply);
      if (!d.held) void startBorn(d);
    },
    [startBorn],
  );

  // Remove a draft's node iff it is empty -- discard-if-empty. Captures + removes
  // as its OWN undo step (never a blind `drop()`, which would pop the wrong entry
  // when a relocate captured after the born -- bug 5). An UNBORN draft needs no
  // cleanup: an in-flight born self-discards on empty text.
  const discardDraftIfEmpty = useCallback((d: DraftState) => {
    if (!d.id) return;
    const index = getTreeIndex();
    const n = index.byId.get(d.id);
    if (!n || n.text.trim() === "") {
      const id = d.id;
      runStructural(() => {
        capture(index, null, null, { label: "capture", scope: d.scope });
        removeNode(index, id);
      });
    }
    d.id = null;
  }, []);

  const finishDraft = useCallback((d: DraftState) => {
    d.finished = true;
    finishHistoryScope(d.scope, buildTreeIndex(getLiveNodes()));
  }, []);

  const replayDraft = useCallback(
    (kind: "undo" | "redo", toastGuard?: (index: TreeIndex) => boolean) =>
      Effect.gen(function* () {
        const d = draftRef.current!;
        const birth = d.promise;
        if (birth) yield* Effect.promise(() => birth);
        if (draftRef.current !== d || !mountedRef.current) return;
        const plan = yield* runHistoryRestoreE(
          kind,
          d.id,
          () => {},
          d.scope,
          toastGuard,
        );
        if (!plan) return;
        if (draftRef.current !== d || !mountedRef.current) return;
        const restored = d.lastId ? getTreeIndex().byId.get(d.lastId) : null;
        d.id = restored?.id ?? null;
        d.text = restored?.text ?? "";
        setHasText(d.text.trim() !== "");
        if (!d.id) d.promise = null;
        setDraftId(d.id);
        if (toastGuard) editorRef.current?.syncAttachment(d.text);
        else editorRef.current?.restore(d.text, plan.location?.caret);
      }),
    [editorRef],
  );

  // Start a FRESH draft for the next capture: destination back to the DEFAULT
  // (read the live provider, not destRef, which setDest hasn't flushed yet),
  // editor cleared and refocused. The just-committed draft lives on until
  // its own born settles (referenced by the caller), untouched by this.
  const resetDraft = useCallback(() => {
    const destination = getCaptureDestination();
    defaultRef.current = destination;
    destRef.current = destination;
    draftRef.current = makeDraft(destination.resolve);
    setHasText(false);
    setDraftId(null);
    setDest(destination);
    // iOS keeps predicting the previous word when only the DOM text is
    // cleared. Focus a fresh editing host within the same tap instead.
    if (sheet) flushSync(() => setCurrentDraft(draftRef.current));
    else {
      setCurrentDraft(draftRef.current);
      editorRef.current?.clear();
    }
    editorRef.current?.focus();
  }, [editorRef, sheet]);

  // Enter = commit & next. Snapshot the current draft, RESET immediately (so a
  // fast follow-up keystroke lands in a new draft), then file the snapshot into
  // the session list once its born settles -- the node is already live in its
  // destination (commit-immediately), so filing is just bookkeeping. An empty
  // Enter discards and starts fresh.
  const commitAndNext = useCallback(() => {
    const d = draftRef.current!;
    if (!finishUploads(d.scope)) return;
    d.held = false;
    const text = editorRef.current?.readText() || d.text;
    d.text = text;
    const label = destRef.current.label;
    resetDraft();
    if (text.trim() === "") {
      discardDraftIfEmpty(d);
      finishDraft(d);
      return;
    }
    // `startBorn` only creates a node when the draft's text is non-empty, so a
    // returned id is always a real capture. No tree re-read (it lags the
    // optimistic insert); the session row renders text reactively via useNode.
    const file = (id: string | null) => {
      if (!id || !mountedRef.current) return;
      setCaptures((c) =>
        sheet ? [{ id, label }, ...c] : [...c, { id, label }],
      );
    };
    if (d.id) {
      file(d.id);
      finishDraft(d);
    } else {
      d.finished = true;
      void startBorn(d).then(file);
    }
  }, [
    discardDraftIfEmpty,
    editorRef,
    finishDraft,
    resetDraft,
    sheet,
    startBorn,
  ]);

  const close = useCallback(() => {
    // A non-empty draft is already committed to its destination; only an empty
    // one is discarded. An in-flight born with real text completes and saves
    // (mountedRef gates the setState, not the create). The session list is
    // ephemeral -- it clears on close.
    const d = draftRef.current!;
    if (d.held) {
      // A shared draft was never written to the outline, so cancel discards it.
      discardUploads(d.scope);
      discardDraftIfEmpty(d);
      finishDraft(d);
      setCaptures([]);
      onClose();
      return;
    }
    if (
      hasBlockingUploads(d.scope) &&
      !window.confirm("Discard pending uploads? Your text will still be saved.")
    )
      return;
    if (!d.id && d.text.trim() !== "") void startBorn(d);
    discardDraftIfEmpty(d);
    finishDraft(d);
    setCaptures([]);
    onClose();
  }, [discardDraftIfEmpty, finishDraft, startBorn, onClose]);

  // Enter = commit & CLOSE. Files the SINGLE current draft,
  // then dismisses the overlay. When the destination isn't the view you're on
  // (its parent differs from the current zoom root), a toast confirms the landing
  // with a "Go there" that zooms to it -- the toast REPLACES the session list as
  // proof-of-capture for the one-and-done case. An empty Enter just closes.
  //
  // Reuses `close()` for teardown: `close()` itself borns a non-empty unborn
  // draft (idempotent with the `startBorn` below -- both return the SAME cached
  // promise) and discards an empty one, so the only extra work here is snapshotting
  // the label and firing the toast once the id settles. The `.then(notify)` is a
  // NEW async path off the born, so it's exercised via the deferred-resolve seam.
  const commitAndClose = useCallback(() => {
    const d = draftRef.current!;
    if (!finishUploads(d.scope)) return;
    d.held = false;
    const text = editorRef.current?.readText() || d.text;
    d.text = text;
    if (text.trim() !== "") {
      // Snapshot the label NOW so a retarget that settles mid-flight can't change
      // the toast copy from under us (the born still lands under the live target).
      const label = destRef.current.label;
      const notify = (id: string | null) => {
        if (!id) return;
        // The born node's parent IS the destination -- read it back rather than
        // re-resolving, so a mid-flight retarget is reflected. If you're already
        // viewing that parent (its zoom root), the capture is on screen: the
        // web shows no toast.
        const parentId = getTreeIndex().byId.get(id)?.parentId ?? null;
        // Native keeps the capture band through a quick run of captures, and
        // says Home where the web says Top level.
        const native = hasNativeHost();
        if (parentId === getViewRootId()) {
          if (native)
            toast.success(`Added to ${parentId === null ? "Home" : label}`, {
              id: "lab-capture",
              duration: 1600,
            });
          return;
        }
        const action = {
          label: "Go there",
          onClick: () => {
            if (parentId === null) navigate({ to: "/" });
            else navigate({ to: "/$nodeId", params: { nodeId: parentId } });
          },
        };
        if (native)
          toast.success(`Added to ${parentId === null ? "Home" : label}`, {
            id: "lab-capture",
            duration: 6000,
            action,
          });
        else toast.success(`Added to ${label}`, { action });
      };
      // An optimistic id alone doesn't confirm the capture.
      if (d.promise) void d.promise.then(notify);
      else if (d.id) notify(d.id);
      else void startBorn(d).then(notify);
    }
    close();
  }, [close, editorRef, startBorn, navigate]);

  // Retarget the CURRENT draft (the input's destination popover). Update BOTH the
  // resolver (for a born that hasn't resolved yet) AND `desiredParent` (for one
  // whose resolve already returned the stale parent) -- so wherever the in-flight
  // born is, it lands under the pick (bug 3). A born draft live-moves now.
  const retargetCurrent = useCallback(
    (target: PickTarget) => {
      destRef.current = {
        label: target.label,
        resolve: async () => target.parentId,
      };
      setDest(destRef.current);
      const d = draftRef.current!;
      d.resolveParent = async () => target.parentId;
      d.desiredParent = { value: target.parentId };
      if (d.id) relocate(d.id, target.parentId, d.scope);
      // Safari puts a bare focus() at the start after leaving the search field.
      if (mobile) editorRef.current?.restore(d.text);
      else requestAnimationFrame(() => editorRef.current?.focus());
    },
    [editorRef, mobile, relocate],
  );

  // Relocate a committed session row (its own destination popover). The node is
  // already live in its old destination; this live-moves it and re-labels the row.
  const relocateRow = useCallback(
    (rowId: string, target: PickTarget) => {
      relocate(rowId, target.parentId);
      setCaptures((c) =>
        c.map((row) =>
          row.id === rowId ? { ...row, label: target.label } : row,
        ),
      );
    },
    [relocate],
  );

  // The PluginContext the slash/menu commands run with. Curated: text edits and
  // node-state changes act on the DRAFT's real id (node-state ones queue until it
  // borns -- runNodeIntent, so no command ever hits the placeholder id); the
  // structural verbs are no-ops (and filtered out of the palette anyway).
  const commands: NodeCommands = useMemo(() => {
    const noop = () => {};
    return {
      onTextChange: (_id, text) => commitText(text),
      onEnter: noop,
      onIndent: noop,
      onOutdent: noop,
      onMoveUp: noop,
      onMoveDown: noop,
      onMoveToEdge: noop,
      onDeleteNode: noop,
      // Structural nav is suppressed by construction here, and a capture draft
      // has no "bullet above" to join into -- the mini editor binds no Backspace
      // at all, so nothing can reach this (the three-path trap).
      onJoinPrevious: noop,
      onToggleCompleted: (_id, completed) =>
        runNodeIntent((id) => toggleCompleted(id, completed)),
      onSetTask: (_id, isTask) => runNodeIntent((id) => setIsTask(id, isTask)),
      onSetKind: (_id, kind, text) =>
        runNodeIntent((id) => setKind(id, kind, text)),
      onSetLocked: noop,
      onRequestMove: noop,
      onRequestMirror: noop,
      onReplaceWithMirror: noop,
      onToggleCollapsed: noop,
      onMoveFocus: noop,
      onZoom: noop,
      onBulletPointerDown: noop,
      onBulletClick: noop,
      setPendingFocus: noop,
    };
  }, [commitText, runNodeIntent]);

  const getCtx = useCallback((): ImageContext => {
    const draft = draftRef.current!;
    const canUploadDraft = () => {
      if (!mountedRef.current || draftRef.current !== draft) return false;
      const tree = getTreeIndex();
      if (!draft.id) {
        const parent = draft.desiredParent?.value;
        return !parent || !isNodeLocked(tree, parent);
      }
      const node = tree.byId.get(draft.id);
      return (
        !!node &&
        !node.mirrorOf &&
        node.kind !== "embed" &&
        !isNodeLocked(tree, draft.id)
      );
    };
    return {
      tree: getTreeIndex(),
      mutations: commands,
      draftScope: draft.scope,
      canUploadDraft,
      undoDraft: (guard) => {
        if (canUploadDraft())
          appRuntime.runFork(
            replayDraft("undo", (index) => canUploadDraft() && guard(index)),
          );
      },
      editDraft: (edit, onRollback) => {
        if (!canUploadDraft()) return false;
        const text = draft.id
          ? getTreeIndex().byId.get(draft.id)!.text
          : draft.text;
        const next = edit(text);
        if (next === text) return false;
        commitText(next, () => {
          if (
            mountedRef.current &&
            draftRef.current === draft &&
            draft.text === next &&
            editorRef.current?.readText() === next
          ) {
            draft.text = text;
            setHasText(text.trim() !== "");
            editorRef.current.syncAttachment(text);
          }
          onRollback?.();
        });
        editorRef.current?.syncAttachment(draft.text);
        return true;
      },
      nav: { zoom: () => {}, open: () => {} },
      openOverlay: (next) => {
        setOverlay(next);
        // The capture owns its DOM instead of reconciling stored text. Apply
        // a popover's write before typing or Enter can read the old draft.
        if (next === null) editorRef.current?.restore(draftRef.current!.text);
      },
      openPanel: () => {},
      run: (effect) => {
        appRuntime.runFork(
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() =>
                console.error(
                  "[quick-add] async task failed:",
                  Cause.pretty(cause),
                ),
              ),
            ),
          ),
        );
      },
    };
  }, [commands, editorRef, commitText, replayDraft]);

  const onAfterPaste: typeof afterPaste = (input, ctx) => {
    const draft = draftRef.current!;
    if (draft.held) return;
    const version = draft.editVersion;
    void (draft.promise ?? startBorn(draft)).then((id) => {
      if (!id) return;
      // An explicit refresh can rename custom labels. Until the node exists
      // there is no live lookup to cancel, even for an identical replacement.
      if (
        !input.inserted &&
        (version !== draft.editVersion || draft.text !== input.text)
      )
        return;
      afterPaste(
        { ...input, nodeId: id },
        {
          ...ctx,
          mutations: {
            ...ctx.mutations,
            // Never route a late result through commitText: the user may have
            // already started another capture or closed this overlay.
            onTextChange: (nodeId, text) => {
              if (!getTreeIndex().byId.has(nodeId)) return;
              setText(nodeId, text);
              if (draft.id === nodeId) draft.text = text;
            },
          },
        },
      );
    });
  };

  const commitAfterAttachments = useCallback((action: () => void) => {
    const d = draftRef.current!;
    if (hasHeldUploads(d.scope)) {
      pendingCommit.current = action;
      setFinalizing(true);
      releaseUploads(d.scope);
      return;
    }
    action();
  }, []);
  const doneAll = useCallback(
    () => commitAfterAttachments(commitAndClose),
    [commitAfterAttachments, commitAndClose],
  );
  const nextAll = useCallback(
    () => commitAfterAttachments(commitAndNext),
    [commitAfterAttachments, commitAndNext],
  );

  const stageSeedFiles = useCallback(
    (attachments?: QuickAddAttachment[]) => {
      if (!attachments?.length) return;
      const ctx = getCtx();
      const target = imageTarget(PLACEHOLDER_NODE.id, ctx);
      for (const { file, imageOnly, error } of attachments)
        stageFiles(target, ctx, [{ file, imageOnly, error }]);
    },
    [getCtx],
  );

  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (seed?.value.attachments?.length) stageSeedFiles(seed.value.attachments);
  }, [seed, stageSeedFiles]);

  useEffect(() => {
    if (!seed || seed.id === handledSeed.current) return;
    handledSeed.current = seed.id;
    const d = draftRef.current!;
    // Quick Add's own rule: an untouched shared draft can be replaced; text the
    // person typed (or a draft already born) stays.
    if (!d.held || d.editVersion > 0 || d.id) return;
    discardUploads(d.scope);
    const next = makeDraft(destRef.current.resolve);
    next.text = seed.value.text;
    next.held = true;
    next.seedText = seed.value.text;
    draftRef.current = next;
    setCurrentDraft(next);
    setHasText(seed.value.text.trim() !== "");
    setDraftId(null);
    setDestinationOpen(false);
    setCaptures([]);
    stageSeedFiles(seed.value.attachments);
  }, [seed, stageSeedFiles]);

  useEffect(() => {
    if (!finalizing) return;
    if (stagedUploads?.some(({ item }) => item.held || !item.failure)) return;
    const action = pendingCommit.current;
    pendingCommit.current = null;
    setFinalizing(false);
    action?.();
  }, [finalizing, stagedUploads]);

  const index = getTreeIndex();

  // The destination glyph (Today = sun, Top level = home) leads the trailing
  // pill, mirroring the Cmd+K command-center chrome.
  const destIcon =
    dest.label === "Today" ? (
      <SunIcon className="size-3.5 text-muted-foreground" />
    ) : dest.label === "Top level" ? (
      <HomeIcon className="size-3.5 text-muted-foreground" />
    ) : null;

  const captureStyle: CSSProperties & Record<`--${string}`, string> = {
    "--sheet-top": `${offsetTop}px`,
    "--sheet-below": `${below}px`,
    "--capture-viewport-height": `${height}px`,
    "--capture-suggestions-height": `${typingSuggestionsHeight(height)}px`,
  };
  function onOpenChange(next: boolean) {
    if (next) return;
    if (overlay) getCtx().openOverlay(null);
    else close();
  }

  const hasAttachment =
    stagedUploads?.some(({ item }) => item.held && !item.failure) ?? false;
  const hasContent = hasText || hasAttachment;
  const working = busy || finalizing;

  const attachFile = () =>
    coarse ? attachmentSheet(node.id, getCtx()) : pickFiles(node.id, getCtx());
  const attach = (
    <ActionButton
      aria-label="Attach file"
      data-native-action={hasNativeHost() ? "" : undefined}
      className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted max-md:size-11 pointer-coarse:size-11"
      onClick={attachFile}
    >
      <AttachmentIcon className="size-5" />
    </ActionButton>
  );
  const content = (
    <>
      {overlay}
      {/* Escape guard: a caret menu (slash / # / [[) or the target picker owns
            Escape to close ITSELF, but Base UI's Dialog listens for Escape on
            `document` and ignores preventDefault -- so without this it would also
            close the whole overlay. While a menu listbox is open (portaled, so it
            survives to this bubble), stop the native event before it reaches that
            document listener. Result: the progressive Escape -- the first
            press closes the menu, the next closes the dialog. */}
      <div
        className="contents"
        onKeyDown={(e) => {
          if (e.key === "Escape" && document.querySelector('[role="listbox"]'))
            e.stopPropagation();
        }}
      >
        {/* TypingSuggestions scrolls the popup itself to reveal the caret. */}
        <div
          className={
            sheet
              ? "capture-input"
              : "min-h-0 overflow-y-auto overscroll-contain p-3"
          }
          onDragOver={dragImages}
          onDrop={(e) => dropImages(e, node.id, getCtx, false)}
        >
          <div
            className={
              sheet
                ? undefined
                : "flex min-h-11 items-center gap-2 rounded-2xl border border-input/30 bg-input/30 px-3 py-2 transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
            }
          >
            {!sheet && <PlusIcon className="size-4 shrink-0 opacity-60" />}
            <div className="min-w-0 flex-1">
              <MiniNodeEditor
                key={sheet ? currentDraft.scope : undefined}
                ref={editorRef}
                node={node}
                getCtx={getCtx}
                onText={commitText}
                onAfterPaste={onAfterPaste}
                onCommit={doneAll}
                onCommitNext={nextAll}
                onEscape={close}
                seedText={currentDraft.seedText ?? undefined}
                onHistory={(kind) => {
                  appRuntime.runFork(replayDraft(kind));
                }}
              />
            </div>
            {!sheet && attach}
          </div>
          <Attachments
            key={currentDraft.scope}
            node={node}
            draftScope={currentDraft.scope}
            getCtx={getCtx}
          />
        </div>

        {captures.length > 0 && (
          <div
            className={
              sheet
                ? "capture-list min-h-0 overflow-y-auto border-t px-3"
                : "min-h-0 flex-1 scroll-fade overflow-y-auto border-t px-1 py-1"
            }
            aria-live="polite"
          >
            <div
              className={
                sheet
                  ? "sr-only"
                  : "px-2 py-1.5 text-xs font-medium text-muted-foreground"
              }
            >
              Captured this session
            </div>
            <ul className="flex flex-col">
              {captures.map((c) => (
                <SessionCaptureRow
                  key={c.id}
                  id={c.id}
                  label={c.label}
                  index={index}
                  onRelocate={(target) => relocateRow(c.id, target)}
                />
              ))}
            </ul>
          </div>
        )}

        <div
          className={
            sheet
              ? "order-first flex shrink-0 items-center justify-between gap-2 px-3"
              : "flex items-center justify-between gap-3 ps-4 pe-3 pb-2"
          }
        >
          <DestinationButton
            index={index}
            excludeId={draftId}
            // Browsers leave the chip's popover to the chip.
            {...(hasNativeHost() && {
              open: destinationOpen,
              onOpenChange: setDestinationOpen,
            })}
            restoreDraft={() =>
              editorRef.current?.restore(draftRef.current!.text)
            }
            onPick={retargetCurrent}
            title={`Capture into ${dest.label}`}
            data-quick-add-dest={dest.label}
            triggerClassName="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 text-sm text-muted-foreground transition-[background-color,scale] duration-100 ease-out hover:bg-muted active:scale-[0.97] max-md:min-h-11"
          >
            {destIcon}
            {sheet && <span className="shrink-0">Add to</span>}
            <span className="max-w-48 truncate font-medium text-foreground">
              {dest.label}
            </span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
          </DestinationButton>

          {sheet ? (
            <Button
              disabled={working}
              appearance="roomy"
              className="h-11"
              data-native-action={hasNativeHost() ? "" : undefined}
              onClick={doneAll}
            >
              Done
            </Button>
          ) : (
            <div className="flex shrink-0 items-center gap-4 text-(length:--text-caption) whitespace-nowrap text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Kbd>Enter</Kbd>
                save &amp; close
              </span>
              <span className="flex items-center gap-1.5">
                <KbdGroup>
                  <Kbd>⌘</Kbd>
                  <Kbd>Enter</Kbd>
                </KbdGroup>
                save &amp; add more
              </span>
              <span className="flex items-center gap-1.5">
                <Kbd>Esc</Kbd>
                close
              </span>
            </div>
          )}
        </div>
        {sheet && (
          <div className="capture-actions flex shrink-0 items-center justify-between gap-2 px-3 pt-1 pb-2">
            {attach}
            <Button
              variant="secondary"
              disabled={working || !hasContent}
              appearance="roomy"
              className="h-11"
              onMouseDown={(e) => e.preventDefault()}
              data-native-action={hasNativeHost() ? "" : undefined}
              onClick={nextAll}
            >
              <PlusIcon /> Save &amp; add another
            </Button>
          </div>
        )}
      </div>
    </>
  );
  return (
    <>
      <NativeView
        name="quickAdd"
        model={{
          destination: dest.label,
          busy: working,
          hasText: hasContent,
          attached,
          attach: attachFile,
          close: () => onOpenChange(false),
          focus: () => editorRef.current?.focus(),
          done: doneAll,
          addAnother: nextAll,
          openDestination: () => setDestinationOpen(true),
          onAttached: () => setAttached(true),
        }}
      />
      {attached &&
        (sheet ? (
          <Drawer open showSwipeHandle onOpenChange={onOpenChange}>
            <DrawerContent
              appearance="capture"
              data-native-panel={hasNativeHost() ? "" : undefined}
              data-compact={height < 190 || undefined}
              initialFocus={false}
              style={captureStyle}
            >
              <DrawerTitle className="sr-only">Quick add</DrawerTitle>
              {content}
            </DrawerContent>
          </Drawer>
        ) : (
          <Dialog open onOpenChange={onOpenChange}>
            <DialogContent
              showCloseButton={false}
              animate={false}
              initialFocus={false}
              aria-label="Quick add"
              appearance="capture"
              className="top-1/3"
            >
              <DialogTitle className="sr-only">Quick add</DialogTitle>
              {content}
            </DialogContent>
          </Dialog>
        ))}
    </>
  );
}

/**
 * The quick-add shell: registers the opener + the global bare-"q"
 * hotkey, and mounts the overlay when
 * open. Client-only (the overlay reads the live tree via TanStack DB, which
 * hard-fails the `/` prerender), so it renders nothing until
 * mounted, mirroring MoveDialog/NodeSwitcher.
 */
export function QuickAdd() {
  const [open, setOpen] = useState(false);
  const [seed, setSeed] = useState<{
    id: number;
    value: QuickAddSeed;
  } | null>(null);
  const nextSeed = useRef(0);
  const editorRef = useRef<MiniEditorHandle | null>(null);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const requestOpen = useCallback((next?: QuickAddSeed) => {
    if (next) setSeed({ id: ++nextSeed.current, value: next });
    const show = () => {
      if (hasNativeHost()) {
        // The native sheet focuses the editor when it appears, so mounting
        // now only lets the sheet cover the outline. A fresh dismissal timer
        // retires the previous capture band.
        toast.dismiss("lab-capture");
        setOpen(true);
        return;
      }
      // iOS opens the keyboard only when focus stays inside the user's tap.
      // Mount the portaled editor now; neither a promise nor rAF can own focus.
      flushSync(() => setOpen(true));
      editorRef.current?.focus();
    };
    if (peekEditorFeatures().ready) {
      show();
      return;
    }
    // Preserve the initial preference gate: never guess a write destination.
    void Effect.runPromise(
      Effect.tryPromise(() => loadEditorFeatures()).pipe(
        Effect.match({
          onSuccess: show,
          onFailure: () =>
            toast.error(
              "Couldn’t load your feature settings. Try again in Settings.",
            ),
        }),
      ),
    );
  }, []);

  useEffect(() => {
    setQuickAddOpener(requestOpen);
    return () => setQuickAddOpener(null);
  }, [requestOpen]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Bare "q" opens Quick-add when you're NOT typing (Todoist parity), replacing
      // Opt+Cmd+N -- browsers and macOS swallow that chord (the in-app browser ate
      // it too). The guards make an accidental open near-impossible: no modifier
      // held (so Cmd/Ctrl/Alt shortcuts pass through), the focus isn't in any text
      // field or contentEditable (so typing "q" in a bullet is untouched), and no
      // dialog is already open (Cmd+K, a confirm dialog, or Quick-add itself).
      if (e.key !== "q" && e.key !== "Q") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (open) return;
      // SAFETY: document.activeElement is an Element or null, elements here are HTMLElements
      const el = document.activeElement as HTMLElement | null;
      if (el?.isContentEditable) return;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      requestOpen();
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, requestOpen]);

  if (!mounted) return null;
  return (
    <>
      {open && (
        <QuickAddOverlay
          editorRef={editorRef}
          seed={seed}
          onClose={() => {
            setOpen(false);
            setSeed(null);
          }}
        />
      )}
    </>
  );
}
