import { useEffect, useRef, type RefObject } from "react";

import { echoedTextFor } from "../data/collection";
import { getHistoryState } from "../data/history";
import { selectionAfterTitleChange } from "../data/link-unfurl";
import { getLiveNode } from "../data/live-nodes";
import { deferLinkTitles } from "../plugins/links/unfurl";
import { hasFoldingToken } from "../plugins/registry";
import { keepsFocusedDom } from "./focused-repaint";
import {
  decorate,
  getCaretOffset,
  getSelectionRange,
  readSource,
  revealLinkAtCaret,
  useEditorFeatureDecoration,
  watchCaretReveal,
} from "./inline-code";

/** Mutations and menus remain surface-owned; only the DOM decoration waits for IME. */
export function useInputDecoration(ref: RefObject<HTMLElement | null>) {
  const syncedRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  useEditorFeatureDecoration(ref, composingRef);

  function paintInput(el: HTMLElement, text: string) {
    if (composingRef.current) return;
    decorate(el, text, getCaretOffset(el), true);
    syncedRef.current = text;
  }

  return {
    syncedRef,
    composingRef,
    paintInput,
    startComposition() {
      composingRef.current = true;
    },
    endComposition(el: HTMLElement, write: (text: string) => void) {
      composingRef.current = false;
      const text = readSource(el);
      write(text);
      paintInput(el, text);
    },
  };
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
    const selection =
      range && selectionAfterTitleChange(readSource(el), node.text, range);
    decorate(el, node.text, selection?.end ?? null, selection ?? false);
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
