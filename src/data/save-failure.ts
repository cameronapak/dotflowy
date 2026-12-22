import { Data } from "effect";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";

import { isBrowser } from "../env";
import { isNodesLimitError } from "./nodes-client-effect";
import { offlineShell, recoveryBuild, recoveryEnabled } from "./offline-shell";
import { createId } from "./tree";

export class OfflineActionUnavailable extends Data.TaggedError(
  "OfflineActionUnavailable",
)<{}> {}

type OfflineStatus =
  | "checking"
  | "reconnecting"
  | "offline"
  | "saved"
  | "failed"
  | "syncing"
  | "synced"
  | null;
let offlineStatus: OfflineStatus = null;
let statusTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOfflineStatus() {
  return useSyncExternalStore(
    subscribe,
    () => offlineStatus,
    () => null,
  );
}

// Delay only the announcement, never the write. The next keystroke must
// withdraw even a scheduled confirmation before its own append starts.
export function confirmDeviceSave() {
  cancelWithdrawal();
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => setOfflineStatus("saved"), 900);
}

// A device write finishes in milliseconds, and its completion confirms again.
// Withdraw a shown "Saved" only when a write is still unfinished 900ms after
// the first edit that started it, so a typing burst neither re-announces the
// subheader nor keeps a stalled write's claim alive by typing on.
let withdrawal: ReturnType<typeof setTimeout> | undefined;
function cancelWithdrawal() {
  clearTimeout(withdrawal);
  withdrawal = undefined;
}

// A suspended app can lose its socket without losing the network. Give the
// first retry time to answer in the foreground. Writes and recovery controls
// still treat the connection as unavailable from the moment it drops.
function waitForConnection() {
  clearTimeout(statusTimer);
  if (document.hidden) return;
  if (!navigator.onLine) return setOfflineStatus("offline");
  statusTimer = setTimeout(() => setOfflineStatus("offline"), 1500);
}

export function setOfflineStatus(status: OfflineStatus | "live" | "pending") {
  const quiet =
    offlineStatus === "checking" || offlineStatus === "reconnecting";
  if (status === "offline" && document.hidden) status = "checking";
  if (status === "checking" && !document.hidden && !navigator.onLine)
    status = "offline";
  // Don't announce a routine handshake unless there was a visible outage
  // or work to deliver. A queued edit explicitly requests "syncing".
  if (status === "reconnecting" && offlineStatus && !quiet) status = "syncing";
  if (status === "synced" && quiet) status = "live";
  // Routine refreshes shouldn't cut short the confirmation of a replay.
  if (status === "live") {
    if (offlineStatus === "synced") return;
    status = null;
  }
  // A later successful edit can't rescue a draft held only in this tab.
  if (status && releaseTemporary) status = "failed";
  // A repeated socket failure says nothing about the last local save.
  if (
    (status === "offline" || status === "checking") &&
    (offlineStatus === "offline" ||
      offlineStatus === "saved" ||
      offlineStatus === "failed")
  )
    return;
  if (status === "pending") {
    clearTimeout(statusTimer);
    if (offlineStatus === "failed" || offlineStatus === "syncing") return;
    if (offlineStatus === "saved") {
      // Later edits don't move the deadline; any transition cancels it.
      withdrawal ??= setTimeout(() => {
        withdrawal = undefined;
        offlineStatus = "offline";
        for (const listener of listeners) listener();
      }, 900);
      return;
    }
    status = "offline";
  }
  if (status === offlineStatus) return;
  if (offlineStatus === "checking")
    document.removeEventListener("visibilitychange", waitForConnection);
  clearTimeout(statusTimer);
  cancelWithdrawal();
  offlineStatus = status;
  if (status === "checking") {
    document.addEventListener("visibilitychange", waitForConnection);
    waitForConnection();
  }
  if (status === "synced")
    statusTimer = setTimeout(() => setOfflineStatus(null), 2400);
  if (!status || status === "synced") toast.dismiss("offline-action");
  for (const listener of listeners) listener();
}

export type Draft = {
  id: string;
  text: string;
  temporary: boolean;
  queued?: boolean;
  pending?: boolean;
  unconfirmed?: boolean;
};
type Watch = {
  userId: string;
  prefix: string;
  generationKey: string;
  optedIn: boolean;
};
// AuthGate pins an account to the document, not the React mount. Never let
// a remount adopt a new generation while old writes can still fail into it.
// undefined = not mounted yet; null = revoked for the rest of this document.
let watch: Watch | null | undefined;
let review: (() => void) | undefined;
let generation: string | null | undefined;
const drafts = new Map<string, Draft>();
const latest = new Map<string, Draft>();
const writing = new Map<string, { draft: Draft; release: () => void }>();
const unstored = new Set<string>();

export function draftsRevoked() {
  return watch === null;
}

export function useDraftsRevoked() {
  return useSyncExternalStore(subscribe, draftsRevoked, () => false);
}

export function hasDraftWriter(userId: string) {
  return watch?.userId === userId;
}

export function useDraftsReady() {
  return useSyncExternalStore(
    subscribe,
    () => !!review,
    () => false,
  );
}

// Sonner can finish dismissing an id several frames later. Reuse the id
// within a burst, never across cleanup and a newly recovered draft.
const rollbackNotice = "save-failed";
let saveNotice: string | number | undefined;
function dismissSaveNotice() {
  if (saveNotice === undefined) return;
  toast.dismiss(saveNotice);
  saveNotice = undefined;
}

function clearWarning(id: string) {
  if (unstored.delete(id) && !unstored.size) toast.dismiss("draft-storage");
}

function holdDraftLock(key: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  void navigator.locks.request(key, { mode: "shared" }, () => held);
  return release;
}

// A tab with no writable storage can't leave a marker for its peers. Hold
// the opt-out lock continuously, but rotate a separate, opaque revision on
// every change. A second draft in the same tab still needs a fresh review.
let releaseTemporary: (() => void) | undefined;
let releaseRevision: (() => void) | undefined;
let tabOnlyShown = false;
function updateTemporaryLock() {
  rotateTemporaryLock();
  // A locked offline page decides whether Reload is safe from this.
  if (hasTabOnlyDraft() === tabOnlyShown) return;
  tabOnlyShown = !tabOnlyShown;
  for (const listener of listeners) listener();
}

function rotateTemporaryLock() {
  releaseRevision?.();
  releaseRevision = undefined;
  if (
    !watch ||
    (!unstored.size && !readDrafts().some((draft) => draft.temporary))
  ) {
    releaseTemporary?.();
    releaseTemporary = undefined;
    return;
  }
  if (!navigator.locks) return;
  releaseTemporary ??= holdDraftLock(`dotflowy-temporary:${watch.userId}`);
  releaseRevision = holdDraftLock(
    `${watch.prefix}temporary:${crypto.randomUUID()}`,
  );
}

export function resetDrafts() {
  window.removeEventListener("storage", onStorage);
  watch = null;
  review = undefined;
  drafts.clear();
  latest.clear();
  for (const pending of writing.values()) pending.release();
  writing.clear();
  unstored.clear();
  toast.dismiss("draft-storage");
  updateTemporaryLock();
  dismissSaveNotice();
  // Live editors normally have no offline status. They still need to lock.
  if (offlineStatus) setOfflineStatus(null);
  else for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (!watch || (event.key !== null && event.key !== watch.generationKey))
    return;
  const open = review;
  resetDrafts();
  open?.(); // Refresh an already-open review with the now empty draft list.
}

function storedDrafts(prefix: string) {
  const stored = new Map<string, string>();
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const text = localStorage.getItem(key);
    if (text !== null) stored.set(key.slice(prefix.length), text);
  }
  return stored;
}

// AuthGate pins one account for the lifetime of the page. Separate keys let
// two tabs save different drafts without replacing each other's list.
export function watchDrafts(userId: string, open: () => void) {
  if (watch === null || (watch && watch.userId !== userId)) return;
  const first = !watch;
  const account = encodeURIComponent(userId);
  watch ??= {
    userId,
    prefix: `dotflowy:draft:${account}:`,
    generationKey: `dotflowy:draft-generation:${account}`,
    optedIn: false,
  };
  review = open;
  try {
    if (recoveryBuild) {
      window.addEventListener("storage", onStorage);
      watch.optedIn ||= recoveryEnabled(userId);
      if (first) generation = localStorage.getItem(watch.generationKey);
      else if (revoked(watch)) {
        resetDrafts();
        return;
      }
    }
    const stored = storedDrafts(watch.prefix);
    for (const [id, draft] of drafts)
      if (!draft.temporary && !stored.has(id)) drafts.delete(id);
    for (const [id, text] of stored) {
      if (drafts.get(id)?.temporary) continue;
      if (id.startsWith("live-") && navigator.locks) {
        // Another tab may still be sending this text. A closed renderer
        // releases its lock without running any JS, leaving the draft behind.
        const current = watch;
        const key = current.prefix + id;
        void navigator.locks.request(key, () => {
          if (watch !== current || review !== open) return;
          try {
            if (revoked(current)) return;
            const remaining = localStorage.getItem(key);
            if (remaining === null) return;
            drafts.set(id, {
              id,
              text: remaining,
              temporary: false,
              unconfirmed: true,
            });
            notifySaveFailed(null);
          } catch {
            // Storage was revoked while waiting. Don't revive the old value.
          }
        });
      } else {
        drafts.set(id, { id, text, temporary: false });
      }
    }
  } catch {
    // Never expose an enrolled editor without a generation to bind writes.
    // Failure to list stored drafts alone doesn't invalidate this writer.
    if (watch.optedIn && generation === undefined) {
      resetDrafts();
      return;
    }
  }
  for (const listener of listeners) listener();
  // A synchronous React remount can queue two notices before Sonner paints
  // either one. Only publish from the watcher that still owns Review.
  if (drafts.size)
    queueMicrotask(() => {
      if (review === open && drafts.size) notifySaveFailed(null);
    });
  return () => {
    // Session expiry can unmount the editor before a PATCH rejects. Detach
    // React, not the writer, the temporary drafts or the revocation listener.
    if (review !== open) return;
    review = undefined;
    dismissSaveNotice();
    for (const listener of listeners) listener();
  };
}

export function offlineDraftAccount() {
  try {
    if (review && watch?.optedIn && generation !== undefined && !revoked(watch))
      return watch.userId;
    // A missing watcher after local cleanup is not the same as opting out.
    // Another tab may already have new work by the time sign-out is retried.
    return watch === null || watch?.optedIn || recoveryEnabled()
      ? null
      : undefined;
  } catch {
    return null;
  }
}

// A missing or uninitialized watcher doesn't prove non-enrollment: startup
// may have missed the lock or failed to read the generation. Another tab
// can also enable the browser-wide flag after this watcher mounted.
export function liveWriteAccount() {
  if (!recoveryBuild || !isBrowser()) return undefined;
  return offlineDraftAccount();
}

// Check synchronously too: a pending failure can race the storage event.
function revoked(current: Watch) {
  return (
    generation !== undefined &&
    generation !== localStorage.getItem(current.generationKey)
  );
}

export async function reviewDraftCleanup() {
  const current = watch;
  if (!review || !current?.optedIn || revoked(current))
    throw new Error("Draft account unavailable");
  // Probe without waiting: a frozen peer can hold its only copy indefinitely.
  const temporaryLock = `dotflowy-temporary:${current.userId}`;
  const temporary = await navigator.locks.request(
    temporaryLock,
    { ifAvailable: true },
    (lock) => lock === null,
  );
  const revisions = async () => {
    const { held } = await navigator.locks.query();
    const prefix = `${current.prefix}temporary:`;
    const tokens = held?.flatMap(({ name }) =>
      name?.startsWith(prefix) ? [name] : [],
    );
    // Never accept a presence-only review, including from an older client.
    if (!tokens?.length) throw new Error("Drafts changed");
    return tokens.sort().join();
  };
  const reviewed = temporary ? await revisions() : undefined;
  const stored = storedDrafts(current.prefix);
  const memory = new Map(drafts);
  const isCurrent = () => {
    if (
      !review ||
      watch !== current ||
      revoked(current) ||
      !recoveryEnabled(current.userId) ||
      memory.size !== drafts.size
    )
      return false;
    for (const [id, draft] of memory)
      if (drafts.get(id) !== draft) return false;
    const now = storedDrafts(current.prefix);
    if (now.size !== stored.size) return false;
    for (const [id, text] of stored) if (now.get(id) !== text) return false;
    return true;
  };
  return {
    // The warning only needs a lower bound: a peer's text never leaves it.
    count:
      new Set([...stored.keys(), ...memory.keys()]).size || Number(temporary),
    revokePeers() {
      // If we saw no temporary work, require exclusive access through the
      // generation write. A newly arrived peer draft needs a fresh review.
      return navigator.locks.request(
        temporaryLock,
        { ifAvailable: true },
        async (lock) => {
          if (
            (lock === null) !== temporary ||
            (temporary && (await revisions()) !== reviewed) ||
            !isCurrent()
          )
            throw new Error("Drafts changed");
          const next = crypto.randomUUID();
          localStorage.setItem(current.generationKey, next);
          generation = next;
        },
      );
    },
    confirm() {
      if (!isCurrent()) return false;
      resetDrafts();
      for (const [id, text] of stored) {
        const key = current.prefix + id;
        if (localStorage.getItem(key) !== text) return false;
        localStorage.removeItem(key);
      }
      return !storedDrafts(current.prefix).size;
    },
  };
}

// A live PATCH can hang before the socket detects a disconnect. Save the
// latest words synchronously, even while an older generation owns the lane.
// A live receipt isn't persisted: offer a copy, never resend the request.
export function stageLiveText(nodeId: string, text: string, previous?: string) {
  const current = watch;
  if (!current?.optedIn || !navigator.locks || !liveWriteAccount()) return;
  const last = writing.get(nodeId);
  const continuation = last?.draft.text === previous ? last : undefined;
  const id = continuation?.draft.id ?? `live-${createId()}`;
  const key = current.prefix + id;
  const draft = { id, text, temporary: false };
  const pending = continuation ?? { draft, release: holdDraftLock(key) };
  try {
    if (text.trim()) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    if (revoked(current)) {
      localStorage.removeItem(key);
      pending.release();
      return;
    }
    if (unstored.has(id)) {
      clearWarning(id);
      updateTemporaryLock();
    }
  } catch {
    // Keep sending. An earlier, shorter copy may still be on disk, but it
    // cannot protect the words that just exceeded the storage quota.
    draft.temporary = true;
    if (!unstored.size)
      toast.warning("Couldn’t save a copy on this device", {
        id: "draft-storage",
        className: "recovery-notice",
        dismissible: false,
        duration: Infinity,
        description: "Keep this tab open until your text syncs.",
      });
    unstored.add(id);
    updateTemporaryLock();
  }
  pending.draft = draft;
  writing.set(nodeId, pending);
  return (saved: boolean, unconfirmed = false) => {
    if (pending.draft !== draft) return false;
    if (writing.get(nodeId) === pending) writing.delete(nodeId);
    pending.release();
    if (draft.temporary) {
      clearWarning(id);
      updateTemporaryLock();
    }
    if (watch !== current || !text.trim()) return false;
    try {
      if (revoked(current)) return false;
      if (saved) {
        localStorage.removeItem(key);
        return false;
      }
    } catch {
      if (saved) return false;
      draft.temporary = true;
    }
    const failed = { ...draft, unconfirmed };
    drafts.set(id, failed);
    latest.set(nodeId, failed);
    updateTemporaryLock();
    // Without Review, the notice would claim a rollback. A remount will
    // surface this draft instead.
    return unconfirmed && !!review;
  };
}

// Text that exists only in this tab's memory. A reload would lose it.
function hasTabOnlyDraft() {
  return !!releaseTemporary || unstored.size > 0;
}

export function useTabOnlyDraft() {
  return useSyncExternalStore(subscribe, hasTabOnlyDraft, () => false);
}

export function reloadAfterPause(event: { preventDefault(): void }) {
  if (!hasTabOnlyDraft()) return window.location.reload();
  event.preventDefault();
  // A locked offline launch has already unmounted Review.
  if (drafts.size && review) review();
  else toast.warning("Some text is only in this tab. Keep it open.");
}

export function keepDraft(nodeId: string, text: string, previous?: string) {
  if (!watch || !text.trim()) return;
  const last = latest.get(nodeId);
  // Consecutive failed generations of one typing burst are one draft.
  const id = last && last.text === previous ? last.id : createId();
  const draft = { id, text, temporary: false };
  try {
    if (revoked(watch)) return;
    // A tab that couldn't read the generation at startup must not start
    // persisting old failures just because storage became available again.
    if (recoveryBuild && generation === undefined) draft.temporary = true;
    else localStorage.setItem(watch.prefix + id, text);
  } catch {
    draft.temporary = true;
  }
  drafts.set(id, draft);
  latest.set(nodeId, draft);
  updateTemporaryLock();
}

// IndexedDB already owns these immutable drafts. A second durable copy in
// localStorage would require two independent deletes to resolve one draft.
export function showQueuedDrafts(
  rows: ReadonlyMap<string, string>,
  pendingText?: ReadonlyMap<string, string>,
) {
  if (!watch) return;
  let changed = false;
  for (const [id, draft] of drafts) {
    if (draft.queued && !rows.has(id) && !pendingText?.has(id)) {
      drafts.delete(id);
      changed = true;
    }
  }
  for (const [id, text] of rows) {
    const existing = drafts.get(id);
    if (existing?.queued && !existing.pending) continue;
    drafts.set(id, { id, text, temporary: false, queued: true });
    changed = true;
  }
  for (const [id, text] of pendingText ?? []) {
    if (rows.has(id) || drafts.get(id)?.pending) continue;
    drafts.set(id, {
      id,
      text,
      temporary: false,
      queued: true,
      pending: true,
      unconfirmed: true,
    });
    changed = true;
  }
  if (!changed) return;
  if (drafts.size) notifySaveFailed(null);
  else dismissSaveNotice();
}

export function readDrafts() {
  return [...drafts.values()];
}

export function removeDraft(draft: Draft) {
  if (!watch || drafts.get(draft.id) !== draft) return;
  if (!draft.temporary || draft.id.startsWith("live-")) {
    if (revoked(watch)) return;
    const key = watch.prefix + draft.id;
    const stored = localStorage.getItem(key);
    // Another tab may have finished typing while Review was open.
    if (!draft.temporary && stored !== null && stored !== draft.text) {
      drafts.set(draft.id, { ...draft, text: stored });
      return;
    }
    localStorage.removeItem(key);
  }
  drafts.delete(draft.id);
  for (const [node, last] of latest) if (last === draft) latest.delete(node);
  updateTemporaryLock();
  if (!drafts.size) dismissSaveNotice();
}

export function deleteAccountDrafts() {
  if (!watch) return;
  const account = watch.prefix;
  resetDrafts();
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(account)) localStorage.removeItem(key);
    }
  } catch {
    // Blocked storage must not prevent teardown of the deleted account.
  }
}

/**
 * The shared "your write didn't land" signal for the core outline path (#230).
 *
 * Both write seams fail by rejecting a promise that TanStack DB turns into an
 * optimistic ROLLBACK — the structural batch (`runStructural`, structural.ts)
 * and the field/insert/delete handlers (collection.ts). Before this, that
 * rejection was swallowed (structural) or merely re-thrown into the void (the
 * handlers), so a failed edit just vanished with no word to the user. This puts
 * one honest toast on that path: the edit was undone, here's why.
 *
 * Two deliberate shapes:
 *  - **Skips `NodesLimitError`.** The free-tier node ceiling (#170) is already
 *    surfaced by `persistStructuralBatch`'s dedicated upgrade toast, and it
 *    re-throws — so this would double-toast it. That case is NOT a mystery
 *    failure; it has its own copy.
 *  - **One toast `id` per burst.** Repeated field or structural failures
 *    update one notice instead of stacking a toast for every generation.
 */
export function notifySaveFailed(cause: unknown): void {
  // No write was attempted. Keep the last save and any Review notice intact.
  if (cause instanceof OfflineActionUnavailable) {
    if (offlineShell) {
      toast.info("This action isn’t available in this tab", {
        id: "offline-action",
        className: "recovery-notice",
        description: "Open Dotflowy online in a new tab to try again.",
      });
      return;
    }
    toast.info(
      offlineStatus && offlineStatus !== "syncing"
        ? "This action needs a connection"
        : "This action needs to wait for sync",
      {
        id: "offline-action",
        className: "recovery-notice",
        description: "Try again after your outline syncs.",
      },
    );
    return;
  }
  // A refused edit opens Review while the rest of the queue is syncing.
  // It doesn't mean the connection dropped again.
  if (offlineStatus && offlineStatus !== "syncing")
    setOfflineStatus(offlineStatus === "synced" ? null : "failed");
  if (isNodesLimitError(cause)) return;
  if (review && drafts.size) {
    // Never let the transient rollback's close timer own a Review button.
    if (saveNotice === rollbackNotice) dismissSaveNotice();
    const pending = readDrafts();
    // Saving is on this device; syncing reaches other devices.
    const title = pending.some((draft) => draft.unconfirmed)
      ? "Couldn’t confirm your last edit synced"
      : pending.some((draft) => draft.temporary)
        ? "Couldn’t save your changes"
        : "Couldn’t sync your changes";
    const id = toast.error(title, {
      id: saveNotice,
      className: "recovery-notice",
      dismissible: false,
      duration: Infinity,
      description: pending.some((draft) => draft.temporary)
        ? "Your text is only in this tab. Copy it before closing or reloading."
        : "Your text is on this device.",
      action: {
        label: "Review text",
        onClick(event) {
          // Keep the trigger mounted. Sonner's delayed removal can otherwise
          // erase a notice recreated by a quick Escape.
          event.preventDefault();
          if (saveNotice === id) review?.();
        },
      },
    });
    saveNotice = id;
    return;
  }
  saveNotice = toast.error("Couldn’t save your changes", {
    id: rollbackNotice,
    description:
      "Your recent edits were undone. Check your connection and try again.",
  });
}

/**
 * Await a write promise, and if it rejects, surface the rollback via
 * `notifySaveFailed` before RE-THROWING — the throw is load-bearing: it's what
 * triggers TanStack DB's optimistic rollback, so the failure must propagate.
 * The collection field/insert/delete handlers wrap their persistence call in
 * this so all three share one failure seam (#230).
 */
export async function persistOrNotify<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    notifySaveFailed(err);
    throw err;
  }
}
