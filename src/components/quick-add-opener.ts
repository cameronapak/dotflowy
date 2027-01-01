import { offlineShell } from "../data/offline-shell";
import {
  notifySaveFailed,
  OfflineActionUnavailable,
} from "../data/save-failure";

/** Files a shared draft brings with it. They stay staged (held) until Done. */
export type QuickAddAttachment = {
  file: File;
  imageOnly: boolean;
  error?: string;
};

export type QuickAddSeed = {
  text: string;
  attachments?: QuickAddAttachment[];
};

let opener: ((seed?: QuickAddSeed) => void) | null = null;

export function setQuickAddOpener(fn: typeof opener) {
  opener = fn;
}

/** Open the quick-add capture overlay from anywhere (Opt+Cmd+N, the Cmd+K
 *  action, the phone More menu). No-op until the overlay mounts. A seed opens
 *  a shared draft whose text and files wait for Done before anything is saved. */
export function openQuickAdd(seed?: QuickAddSeed) {
  if (offlineShell) return notifySaveFailed(new OfflineActionUnavailable());
  opener?.(seed);
}
