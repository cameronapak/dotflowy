// The shared formatting surface for a text selection: the
// facade type, the button set, and the "is this selection a formatting target"
// read. The desktop floating toolbar and the mobile actions bar's format mode
// both render from FORMAT_BUTTONS, so the two can't drift apart.

import {
  useEffect,
  useSyncExternalStore,
  type ComponentType,
  type CSSProperties,
} from "react";

import {
  BoldIcon,
  HighlighterIcon,
  ItalicIcon,
  LinkIcon,
  SpoilerIcon,
  StrikethroughIcon,
  UnderlineIcon,
} from "@/lib/icons";

import {
  HIGHLIGHT_COLORS,
  highlightColorLabel,
  highlightSelectionRun,
  type HighlightColor,
} from "../data/highlight";
import {
  lastHighlightColor,
  serverHighlightColor,
  subscribeHighlightColor,
} from "../data/highlight-color";
import { getHistoryState } from "../data/history";
import { getSelectedAtom, getSelectionRange } from "./inline-code";
import {
  detectMarkerWrap,
  type MarkerPair,
  readActiveSelectionSource,
} from "./wrap";

/**
 * The zero-arg command surface both formatting surfaces drive. The facade
 * `useSelectionFormatActions` in OutlineEditor resolves the focused
 * (mirror-aware) content node internally, so the chrome stays dumb over the
 * existing emphasis/highlight/link machinery — no new mutation path, same
 * field-edit semantics as the keymap.
 */
export interface SelectionFormatActions {
  /** Toggle an emphasis marker (`**`, `*`, `~~`, `~`) over the selection. */
  toggleMarker: (marker: MarkerPair) => void;
  /** Toggle a highlight over the selection in the last color used. */
  toggleHighlight: () => void;
  /** Rewrite the selection's highlight in `color` (wrapping or recoloring). */
  applyHighlight: (color: HighlightColor) => void;
  /** Wrap the selection in a link + open the edit form, or null when the
   *  links plugin isn't loaded. */
  createLink: (() => void) | null;
}

/** The last highlight color picked on this device. */
export function useHighlightColor(): HighlightColor {
  return useSyncExternalStore(
    subscribeHighlightColor,
    lastHighlightColor,
    serverHighlightColor,
  );
}

/** The native long-press color menu for the highlight format button. */
export const HIGHLIGHT_MENU_COLORS = HIGHLIGHT_COLORS.map((color) => ({
  id: `highlight-color:${color}`,
  label: highlightColorLabel(color),
  color,
}));

const BOLD: MarkerPair = { pre: "**", post: "**" };
const ITALIC: MarkerPair = { pre: "*", post: "*" };
const STRIKE: MarkerPair = { pre: "~~", post: "~~" };
const UNDER: MarkerPair = { pre: "~", post: "~" };
const HIGHLIGHT: MarkerPair = { pre: "==", post: "==" };
const SPOILER: MarkerPair = { pre: "||", post: "||" };

const NATIVE_FORMAT = new Map<string, MarkerPair>([
  ["formatBold", BOLD],
  ["formatItalic", ITALIC],
  ["formatUnderline", UNDER],
  ["formatStrikeThrough", STRIKE],
]);

/** Native formatting uses the focused editor's writer, never another owner's
 *  facade. Cancel all format input so browser HTML cannot enter text source;
 *  only representable ranges inside this owner's editable can toggle markers. */
export function useNativeFormatInput(
  ownsEditable: (el: HTMLElement) => boolean,
  toggleMarker: SelectionFormatActions["toggleMarker"],
): void {
  useEffect(() => {
    const onBeforeInput = (e: InputEvent) => {
      if (
        !e.inputType.startsWith("format") ||
        !(e.target instanceof HTMLElement)
      )
        return;
      const el = e.target.closest<HTMLElement>(".node-text");
      if (!el || !ownsEditable(el)) return;
      e.preventDefault();
      if (
        getHistoryState().busy ||
        document.activeElement !== el ||
        !el.isContentEditable ||
        !getSelectionRange(el) ||
        getSelectedAtom(el)
      )
        return;
      const marker = NATIVE_FORMAT.get(e.inputType);
      if (marker) toggleMarker(marker);
    };
    document.addEventListener("beforeinput", onBeforeInput, true);
    return () =>
      document.removeEventListener("beforeinput", onBeforeInput, true);
  }, [ownsEditable, toggleMarker]);
}

export interface FormatButton {
  key: string;
  label: string;
  Icon: ComponentType<{ className?: string; style?: CSSProperties }>;
  /** Buttons in the same group sit together; a divider separates groups. */
  group: number;
  /** The marker whose wrap lights the button. Link is create-only, so none. */
  marker?: MarkerPair;
  /** The action, or null when it isn't available (link without the plugin). */
  action: (actions: SelectionFormatActions) => (() => void) | null;
}

const toggle =
  (marker: MarkerPair) =>
  (a: SelectionFormatActions): (() => void) =>
  () =>
    a.toggleMarker(marker);

/** The button set, in order. Spoiler is a plain marker, so it rides
 *  `toggleMarker`; highlight strips its in-source color emoji on toggle-off,
 *  so it has its own action but still lights via its fence. */
export const FORMAT_BUTTONS: readonly FormatButton[] = [
  {
    key: "bold",
    label: "Bold",
    Icon: BoldIcon,
    group: 0,
    marker: BOLD,
    action: toggle(BOLD),
  },
  {
    key: "italic",
    label: "Italic",
    Icon: ItalicIcon,
    group: 0,
    marker: ITALIC,
    action: toggle(ITALIC),
  },
  {
    key: "strike",
    label: "Strikethrough",
    Icon: StrikethroughIcon,
    group: 0,
    marker: STRIKE,
    action: toggle(STRIKE),
  },
  {
    key: "underline",
    label: "Underline",
    Icon: UnderlineIcon,
    group: 0,
    marker: UNDER,
    action: toggle(UNDER),
  },
  {
    key: "highlight",
    label: "Highlight",
    Icon: HighlighterIcon,
    group: 1,
    marker: HIGHLIGHT,
    action: (a) => a.toggleHighlight,
  },
  {
    key: "spoiler",
    label: "Spoiler",
    Icon: SpoilerIcon,
    group: 1,
    marker: SPOILER,
    action: toggle(SPOILER),
  },
  {
    key: "link",
    label: "Link",
    Icon: LinkIcon,
    group: 1,
    action: (a) => a.createLink,
  },
];

/** The `.node-text` contentEditable containing a DOM node, or null. Both an
 *  outline bullet and the zoomed title carry `.node-text`, so this is the honest
 *  "the selection is inside one editable outline span" test. */
function outlineSpanOf(node: Node): HTMLElement | null {
  // SAFETY: nodeType === 1 means the node is an Element, rendered here as HTMLElement
  const el = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  return el?.closest<HTMLElement>(".node-text") ?? null;
}

export interface FormatTarget {
  rect: DOMRect;
  /** The button keys whose marker already wraps the selection (lit buttons). */
  active: Set<string>;
}

/** The current selection as a formatting target, or null when it isn't one: no
 *  selection, collapsed, spanning more than one bullet (a cross-bullet range
 *  can't be wrapped in source), or exactly one folded atom (a chip can't be
 *  source-wrapped). */
export function readFormatTarget(): FormatTarget | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const host = outlineSpanOf(range.startContainer);
  if (!host || !host.isContentEditable) return null;
  if (outlineSpanOf(range.endContainer) !== host) return null;
  if (getSelectedAtom(host)) return null;

  const rect = range.getBoundingClientRect();
  if (!rect.width && !rect.height) return null;

  const active = new Set<string>();
  const src = readActiveSelectionSource();
  if (src) {
    for (const b of FORMAT_BUTTONS) {
      const highlightActive =
        b.key === "highlight" &&
        (highlightSelectionRun(src.source, src.start, src.end) ||
          (b.marker &&
            detectMarkerWrap(src.source, src.start, src.end, b.marker)));
      if (highlightActive) active.add(b.key);
      else if (
        b.key !== "highlight" &&
        b.marker &&
        detectMarkerWrap(src.source, src.start, src.end, b.marker)
      )
        active.add(b.key);
    }
  }
  return { rect, active };
}
