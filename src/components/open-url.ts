import { nativeHost } from "@/host/native";

import { safeLinkHref } from "../data/links";

function resolveHref(href: string, origin: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  try {
    return new URL(href, origin).href;
  } catch {
    return null;
  }
}

/** Opens a URL in a new tab, or in the system browser under a native host. */
export function openExternalUrl(url: string): void {
  const host = nativeHost();
  if (!host) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const href = safeLinkHref(url);
  if (!href) return;
  const target = resolveHref(href, host.origin);
  if (target) void host.openUrl(target).catch(() => {});
}

export function openUrlInFocusedTab(
  url: string,
  options: { restoreFocus?: () => void } = {},
): void {
  const href = safeLinkHref(url);
  if (!href) return; // javascript:, data:, ... never open
  const host = nativeHost();
  if (host) {
    const target = resolveHref(href, host.origin);
    if (!target) return;
    void host.openUrl(target).then(
      () => {
        if (options.restoreFocus) restoreOnReturn(options.restoreFocus);
      },
      () => {},
    );
    return;
  }
  const tab = window.open(href, "_blank");
  if (!tab) return; // popup blocked -- nothing opened, nothing to restore
  if (options.restoreFocus) restoreOnReturn(options.restoreFocus);
  tab.focus();
  try {
    tab.opener = null;
  } catch {
    // Some browsers disallow mutating opener; the tab has already opened.
  }
}

function restoreOnReturn(restoreFocus: () => void): void {
  const restore = () => {
    cleanup();
    requestAnimationFrame(restoreFocus);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") restore();
  };
  // If the browser kept the new tab in the background this window never
  // blurs, so the armed restore would fire on some much-later focus event and
  // yank the caret. Any local interaction means the user stayed -- disarm.
  // Capture phase: listeners added mid-dispatch can't catch the very keydown/
  // click that triggered the open (window's capture pass already ran).
  const disarm = () => cleanup();
  const cleanup = () => {
    window.removeEventListener("focus", restore);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pointerdown", disarm, true);
    window.removeEventListener("keydown", disarm, true);
  };
  window.addEventListener("focus", restore);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pointerdown", disarm, true);
  window.addEventListener("keydown", disarm, true);
}
