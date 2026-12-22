import { offlineShell } from "../data/offline-shell";
import {
  notifySaveFailed,
  OfflineActionUnavailable,
} from "../data/save-failure";

let opener: (() => void) | null = null;

export function setQuickAddOpener(fn: typeof opener) {
  opener = fn;
}

/** Open the quick-add capture overlay from anywhere (Opt+Cmd+N, the Cmd+K
 *  action, the phone More menu). No-op until the overlay mounts. */
export function openQuickAdd() {
  if (offlineShell) return notifySaveFailed(new OfflineActionUnavailable());
  opener?.();
}
