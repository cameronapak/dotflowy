import { toast } from "sonner";

import { isNodesLimitError } from "./nodes-client-effect";
import { createId } from "./tree";

export type Draft = { id: string; text: string; temporary: boolean };
let prefix = "";
const drafts = new Map<string, Draft>();
const latest = new Map<string, Draft>();
let review: (() => void) | undefined;

// AuthGate pins one account for the lifetime of the page. Separate keys let
// two tabs save different drafts without replacing each other's list.
export function watchDrafts(userId: string, open: () => void) {
  prefix = `dotflowy:draft:${encodeURIComponent(userId)}:`;
  review = open;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      const text = localStorage.getItem(key);
      if (text && !drafts.has(id))
        drafts.set(id, { id, text, temporary: false });
    }
  } catch {
    /* Storage may be blocked. Keep this tab's copies. */
  }
  if (drafts.size) notifySaveFailed(null);
  return () => {
    review = undefined;
    toast.dismiss("save-failed");
  };
}

export function keepDraft(nodeId: string, text: string, previous?: string) {
  if (!prefix || !text.trim()) return;
  const last = latest.get(nodeId);
  // Consecutive failed generations of one typing burst are one draft.
  const id = last && last.text === previous ? last.id : createId();
  const draft = { id, text, temporary: false };
  try {
    localStorage.setItem(prefix + id, text);
  } catch {
    draft.temporary = true;
  }
  drafts.set(id, draft);
  latest.set(nodeId, draft);
}

export function readDrafts() {
  return [...drafts.values()];
}

export function removeDraft(draft: Draft) {
  if (drafts.get(draft.id) !== draft) return;
  if (!draft.temporary) {
    const key = prefix + draft.id;
    const stored = localStorage.getItem(key);
    // Another tab may have finished typing while Review was open.
    if (stored && stored !== draft.text) {
      drafts.set(draft.id, { ...draft, text: stored });
      return;
    }
    localStorage.removeItem(key);
  }
  drafts.delete(draft.id);
  for (const [node, last] of latest) if (last === draft) latest.delete(node);
}

export function deleteAccountDrafts() {
  if (!prefix) return;
  const account = prefix;
  prefix = "";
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
 *  - **Fixed toast `id`.** A coalesced burst of field generations (or a rapid
 *    run of structural edits) that all fail offline collapses into ONE notice,
 *    not N stacked toasts. Sonner de-dupes on the id.
 */
export function notifySaveFailed(cause: unknown): void {
  if (isNodesLimitError(cause)) return;
  if (review && drafts.size) {
    toast.error("Couldn’t save your changes", {
      id: "save-failed",
      duration: Infinity,
      actionButtonStyle: { minHeight: 44 },
      description: readDrafts().some((draft) => draft.temporary)
        ? "Copy your text before closing this tab. Device storage is unavailable."
        : "Your text is on this device. Review it before saving a copy.",
      action: { label: "Review", onClick: review },
    });
    return;
  }
  toast.error("Couldn’t save your changes", {
    id: "save-failed",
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
