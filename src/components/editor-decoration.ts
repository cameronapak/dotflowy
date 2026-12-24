import { useEffect, useRef, type RefObject } from "react";

import { splitAttachments } from "../data/attachment-references";
import { echoedTextFor } from "../data/collection";
import { getHistoryState } from "../data/history";
import { selectionAfterTitleChange, titleChanges } from "../data/link-unfurl";
import { getLiveNode } from "../data/live-nodes";
import { deferLinkTitles } from "../plugins/links/unfurl";
import { hasFoldingToken } from "../plugins/registry";
import { keepsFocusedDom } from "./focused-repaint";
import {
  decorate,
  getCaretOffset,
  getSelectionRange,
  readEditableSource,
  readSource,
  revealLinkAtCaret,
  useEditorFeatureDecoration,
  watchCaretReveal,
} from "./inline-code";

/** Mutations and menus remain surface-owned; only the DOM decoration waits for IME. */
export function useInputDecoration(
  ref: RefObject<HTMLElement | null>,
  nodeId?: string,
) {
  const syncedRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  useEditorFeatureDecoration(ref, composingRef);

  // Uploads can finish while IME owns the DOM or before the next repaint.
  // Merge only live references, never replace the keyboard's composing text.
  function readInput(el: HTMLElement) {
    const live = nodeId ? getLiveNode(nodeId)?.text : undefined;
    if (live === undefined || live === syncedRef.current) return readSource(el);
    return readEditableSource(el) + splitAttachments(live).attachments;
  }

  function paintInput(el: HTMLElement, text: string) {
    if (composingRef.current) return;
    decorate(el, text, getCaretOffset(el), true);
    syncedRef.current = text;
  }

  return {
    syncedRef,
    composingRef,
    readInput,
    paintInput,
    startComposition() {
      composingRef.current = true;
    },
    endComposition(el: HTMLElement, write: (text: string) => void) {
      composingRef.current = false;
      const text = readInput(el);
      write(text);
      paintInput(el, text);
    },
  };
}

const titleResizes = new WeakMap<HTMLElement, Animation>();

function revealTitleChange(
  el: HTMLElement,
  from: number,
  changes: ReturnType<typeof titleChanges>,
) {
  const height = el.getBoundingClientRect().height;
  const extra = Math.max(0, height - from);
  const writer = document.activeElement;
  if (
    extra &&
    writer?.matches(".node-text") &&
    el.compareDocumentPosition(writer) & Node.DOCUMENT_POSITION_FOLLOWING
  ) {
    // The virtualizer already compensates for growth above the caret. On a
    // short outline the browser clamps that scroll, so reserve just enough
    // room alongside the outline region's 50vh bottom margin.
    const scroller = el.closest<HTMLElement>(".outline-scroll");
    const region = scroller?.firstElementChild;
    if (region instanceof HTMLElement && scroller?.contains(writer)) {
      const target = Math.ceil(scroller.scrollTop + extra);
      if (
        region.clientHeight < scroller.clientHeight &&
        target > scroller.scrollHeight - scroller.clientHeight
      )
        region.style.minHeight = `calc(100% - 50vh + ${target}px)`;
    }
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const timing = { duration: 160, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
  if (height !== from) {
    // The virtualizer moves following rows after ResizeObserver runs. Give
    // it room before revealing new lines over the next bullet's caret.
    const resize = el.animate(
      [
        { height: `${from}px`, clipPath: "inset(0)" },
        { offset: 0.65, clipPath: `inset(0 0 ${extra * 0.65}px)` },
        { height: `${height}px`, clipPath: "inset(0)" },
      ],
      timing,
    );
    titleResizes.set(el, resize);
    resize.onfinish = resize.oncancel = () => {
      if (titleResizes.get(el) === resize) titleResizes.delete(el);
    };
  }
  const changed = new Set(changes.map(({ link }) => link.token));
  for (const anchor of el.querySelectorAll<HTMLElement>("a[data-link]")) {
    if (!changed.has(anchor.dataset.src ?? "")) continue;
    anchor.animate({ opacity: [0.6, 1] }, timing);
    anchor.animate(
      { filter: ["blur(1px)", "blur(0px)"] },
      extra ? { duration: timing.duration, easing: "ease-in-out" } : timing,
    );
  }
}

/** Store-to-DOM reconciliation for rows and titles, not Quick-add's live draft. */
export function useStoredTextDecoration({
  ref,
  node,
  syncedRef,
  composingRef,
}: {
  ref: RefObject<HTMLElement | null>;
  node: { id: string; text: string };
  syncedRef: RefObject<string | null>;
  composingRef: RefObject<boolean>;
}) {
  // Run after every render: focus, history, and composition are not reactive
  // dependencies. A skipped echo must not mark the DOM as synced.
  useEffect(() => {
    const el = ref.current;
    if (!el || composingRef.current) return;
    if (syncedRef.current === node.text) return;
    const focused = document.activeElement === el;
    if (
      focused &&
      !getHistoryState().busy &&
      keepsFocusedDom({
        rendered: node.text,
        live: getLiveNode(node.id)?.text,
        echoed: echoedTextFor(node.id),
      })
    ) {
      return;
    }
    const range = focused ? getSelectionRange(el) : null;
    const changes = titleChanges(
      focused ? readSource(el) : (syncedRef.current ?? ""),
      node.text,
    );
    const selection = range && selectionAfterTitleChange(changes, range);
    const from =
      !focused && changes.length ? el.getBoundingClientRect().height : 0;
    titleResizes.get(el)?.cancel();
    decorate(el, node.text, selection?.end ?? null, selection ?? false);
    if (from) revealTitleChange(el, from, changes);
    syncedRef.current = node.text;
  });
}

/** A focused editor owns one watcher, including when it disconnects without blur. */
export function useCaretReveal(
  composing: RefObject<boolean>,
  synced: RefObject<string | null>,
) {
  const dispose = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      dispose.current?.();
      dispose.current = null;
    };
  }, []);

  return {
    focus(el: HTMLElement, text: string) {
      dispose.current?.();
      titleResizes.get(el)?.cancel();
      const stop = watchCaretReveal(el, () => composing.current);
      const id = el.dataset.historyNodeId;
      const finish =
        id && el.closest(".outline-row, .zoomed-title")
          ? deferLinkTitles(id)
          : null;
      dispose.current = () => {
        stop();
        finish?.();
      };
      if (!hasFoldingToken(text)) return;
      // Re-read source at frame time, after the browser settles the click caret.
      revealLinkAtCaret(el, (source) => {
        synced.current = source;
      });
    },
    blur() {
      dispose.current?.();
      dispose.current = null;
    },
  };
}
