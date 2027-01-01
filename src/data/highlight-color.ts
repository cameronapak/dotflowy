// The highlight colour last picked on this device, plus the tint lookup the
// native formatting strip needs. Local storage-only, like the theme and text
// size preferences: a colour choice is a personal device habit, and new
// highlights in this browser start from it.

import { hasWindow, isBrowser } from "../env";
import { HIGHLIGHT_COLOR_KEY } from "../lib/storage-keys";
import {
  HIGHLIGHT_DEFAULT_COLOR,
  parseStoredHighlightColor,
  type HighlightColor,
} from "./highlight";

const listeners = new Set<() => void>();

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
    if (event.key === HIGHLIGHT_COLOR_KEY) onStoreChange();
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
    return parseStoredHighlightColor(
      storage()?.getItem(HIGHLIGHT_COLOR_KEY) ?? null,
    );
  } catch {
    return HIGHLIGHT_DEFAULT_COLOR;
  }
}

export function serverHighlightColor(): HighlightColor {
  return HIGHLIGHT_DEFAULT_COLOR;
}

export function rememberHighlightColor(color: HighlightColor): void {
  try {
    storage()?.setItem(HIGHLIGHT_COLOR_KEY, color);
  } catch {
    // Keep the in-memory choice for this render even when storage is blocked.
  }
  for (const listener of listeners) listener();
}

/** Resolve `--tag-<color>` to an sRGB hex color for a native control; the CSS
 *  palette itself bakes in the current light/dark and colour-theme values. */
export function resolvedHighlightTint(
  color: HighlightColor,
): string | undefined {
  if (!isBrowser() || !document.body) return undefined;
  const probe = document.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;color:var(--tag-${color})`;
  probe.setAttribute("aria-hidden", "true");
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  context.fillStyle = computed;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  const hex = (value: number) => value.toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}
