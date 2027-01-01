// The highlight colour last picked on this device. Local storage-only, like
// the theme and text size preferences: a colour choice is a personal device
// habit, and new highlights in this browser start from it.

import { hasWindow } from "../env";
import { HIGHLIGHT_COLOR_KEY } from "../lib/storage-keys";
import {
  HIGHLIGHT_DEFAULT_COLOR,
  parseStoredHighlightColor,
  type HighlightColor,
} from "./highlight";

const listeners = new Set<() => void>();
/** Fallback when storage is blocked, and the mirror other tabs refresh. */
let memory: HighlightColor | null = null;

function storage(): Storage | null {
  if (!hasWindow()) return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function subscribeHighlightColor(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== HIGHLIGHT_COLOR_KEY && event.key !== null) return;
    try {
      const stored = storage()?.getItem(HIGHLIGHT_COLOR_KEY) ?? null;
      memory = stored == null ? null : parseStoredHighlightColor(stored);
    } catch {
      // Storage unavailable: keep the in-memory choice.
    }
    onStoreChange();
  };
  if (hasWindow()) window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onStoreChange);
    if (hasWindow()) window.removeEventListener("storage", onStorage);
  };
}

/** The last highlight colour picked in this browser, blue on a fresh device. */
export function lastHighlightColor(): HighlightColor {
  try {
    const value = storage()?.getItem(HIGHLIGHT_COLOR_KEY) ?? null;
    if (value != null) return parseStoredHighlightColor(value);
  } catch {
    // Fall back to the in-memory choice below.
  }
  return memory ?? HIGHLIGHT_DEFAULT_COLOR;
}

export function serverHighlightColor(): HighlightColor {
  return HIGHLIGHT_DEFAULT_COLOR;
}

export function rememberHighlightColor(color: HighlightColor): void {
  memory = color;
  try {
    storage()?.setItem(HIGHLIGHT_COLOR_KEY, color);
  } catch {
    // Keep the in-memory choice even when storage is blocked or full; drop a
    // stale stored value so the next read sees the memory value.
    try {
      storage()?.removeItem(HIGHLIGHT_COLOR_KEY);
    } catch {
      // Storage itself is unavailable; memory still wins in this tab.
    }
  }
  for (const listener of listeners) listener();
}
