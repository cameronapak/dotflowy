import { useEffect, useState } from "react";
import { toast } from "sonner";

import { getAppliedSeq } from "../data/collection";
import { capture } from "../data/history";
import { insertSibling } from "../data/mutations";
import {
  type Draft,
  notifySaveFailed,
  readDrafts,
  removeDraft,
  watchDrafts,
} from "../data/save-failure";
import { runStructuralTracked } from "../data/structural";
import { childrenOf } from "../data/tree";
import { getTreeIndex, useSyncReady } from "../data/tree-store";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export function RecoveryDrafts({ userId }: { userId: string }) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = useSyncReady();
  useEffect(
    () =>
      watchDrafts(userId, () => {
        setDrafts(readDrafts());
        setError("");
      }),
    [userId],
  );

  async function resolve(draft: Draft, save: boolean) {
    if (!save && !window.confirm("Discard this draft from this device?"))
      return;
    setBusy(true);
    setError("");
    let drop: (() => void) | undefined;
    try {
      if (save) {
        const index = getTreeIndex();
        // Reuse the draft ID so a lost reply cannot create another copy.
        const existing = index.byId.get(draft.id);
        if (existing && existing.text !== draft.text) {
          setError(
            "The saved copy has changed. Copy the draft text to keep both versions.",
          );
          return;
        }
        if (!existing) {
          const tail = childrenOf(index, null).at(-1)?.id ?? null;
          drop = capture(index, null, null, { label: "capture" });
          await runStructuralTracked(
            () =>
              insertSibling(
                index,
                null,
                tail,
                false,
                draft.text,
                null,
                draft.id,
              ),
            getAppliedSeq(),
          ).persisted;
          drop = undefined;
        }
        toast.success("Saved at the bottom of Home");
      }
      removeDraft(draft);
      setDrafts(readDrafts());
    } catch {
      drop?.();
      setError("Your draft is still here. Try again or copy the text.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setError("");
      toast.success("Copied draft");
    } catch {
      setError("Select the draft text and copy it manually.");
    }
  }

  if (!drafts.length) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          setDrafts([]);
          notifySaveFailed(null);
        }
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-md"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>Unsaved text</DialogTitle>
          <DialogDescription>
            Save a copy at the bottom of Home without changing the original
            bullet.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {drafts.map((draft) => (
          <div key={draft.id} className="grid min-w-0 gap-2">
            {draft.temporary && (
              <p>This draft is only available in this tab.</p>
            )}
            <p className="rounded-lg bg-muted p-3 text-base wrap-anywhere whitespace-pre-wrap select-text">
              {draft.text}
            </p>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                className="h-11"
                variant="ghost"
                disabled={busy}
                onClick={() => resolve(draft, false)}
              >
                Discard
              </Button>
              <Button
                className="ms-auto h-11"
                variant="outline"
                disabled={busy}
                onClick={() => copy(draft.text)}
              >
                Copy
              </Button>
              <Button
                className="h-11"
                disabled={busy || !ready}
                onClick={() => resolve(draft, true)}
              >
                Save as new bullet
              </Button>
            </div>
          </div>
        ))}
      </DialogContent>
    </Dialog>
  );
}
