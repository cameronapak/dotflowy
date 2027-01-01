import { useEffect, useState } from "react";
import { toast } from "sonner";

import { NativeView } from "@/host/native";
import { LoaderIcon, WarningIcon } from "@/lib/icons";

import { nodesCollection } from "../data/collection";
import { capture } from "../data/history";
import { runStructuralSliced } from "../data/structural";
import { now, planRemoveSubtrees } from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import {
  setDeleteConfirmOpener,
  type BigDeleteRequest,
} from "./delete-confirm-opener";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

/**
 * The big-delete confirm + progress dialog — the OPML import dialog's
 * destructive twin. Every delete funnel routes subtrees of
 * `DELETE_CONFIRM_THRESHOLD`+ bullets here (see `delete-confirm-opener.ts`):
 * one dialog carries confirm ("Delete N bullets?") → modal sliced progress →
 * done (a toast; the outline visibly changed) or an error that states nothing
 * was deleted. Mounted once in `__root.tsx`.
 *
 * The commit mirrors the import exactly, inverted: one history `capture` (a
 * single Cmd+Z restores the whole subtree), then `planRemoveSubtrees` applied
 * through ONE `runStructuralSliced` transaction — repoints first, then deletes
 * in ~500-node yielding slices so the progress counter paints instead of the
 * app freezing (a 17k-node cascade is seconds of main-thread work). Still one
 * batch POST → one DO `applyBatch` → chunked frames → one echo-hold. Any fault
 * rolls the optimistic state back and reports "nothing was deleted".
 */

type Stage =
  | { kind: "closed" }
  | { kind: "confirm"; req: BigDeleteRequest }
  | { kind: "deleting"; count: number; applied: number }
  | { kind: "error" };

declare module "@/host/native" {
  interface NativeViews {
    deletion: { stage: Stage; close: () => void; confirm: () => void };
  }
}

/** Sliced-apply chunk size — the import dialog's, inverted. */
const DELETE_SLICE_NODES = 500;

export function DeleteConfirmDialog() {
  const [stage, setStage] = useState<Stage>({ kind: "closed" });

  useEffect(() => {
    setDeleteConfirmOpener((req) => setStage({ kind: "confirm", req }));
    return () => setDeleteConfirmOpener(null);
  }, []);

  const onConfirm = async () => {
    if (stage.kind !== "confirm") return;
    const { rootIds, captureKey } = stage.req;
    // Plan from the LIVE index at confirm time (the outline may have synced
    // while the dialog sat open); unknown ids are skipped by the planner.
    const index = getTreeIndex();
    const plan = planRemoveSubtrees(index, rootIds);
    if (plan.deleteIds.length === 0) {
      setStage({ kind: "closed" });
      return;
    }
    const count = plan.deleteIds.length;
    setStage({ kind: "deleting", count, applied: 0 });

    // ONE undo point BEFORE the batch: a single Cmd+Z restores everything.
    const drop = capture(index, captureKey, null, { label: "delete" });

    let applied = 0;
    const slices: Array<() => void> = [];
    if (plan.repoints.length > 0) {
      slices.push(() => {
        const ts = now();
        for (const r of plan.repoints) {
          nodesCollection.update(r.id, (draft) => {
            draft.prevSiblingId = r.prevSiblingId;
            draft.updatedAt = ts;
          });
        }
      });
    }
    for (let i = 0; i < plan.deleteIds.length; i += DELETE_SLICE_NODES) {
      const chunk = plan.deleteIds.slice(i, i + DELETE_SLICE_NODES);
      slices.push(() => {
        for (const id of chunk) nodesCollection.delete(id);
        applied += chunk.length;
      });
    }
    try {
      await runStructuralSliced(slices, () =>
        setStage({ kind: "deleting", count, applied }),
      );
      stage.req.onApplied?.();
      setStage({ kind: "closed" });
      toast.success(
        `Deleted ${count.toLocaleString()} bullets. Cmd+Z restores them.`,
      );
    } catch {
      // The transaction rolled back (a failed slice rolls back inside
      // runStructuralSliced; a failed send rolls back in TanStack), so the
      // outline already matches the captured snapshot — drop the redundant
      // undo point.
      drop();
      setStage({ kind: "error" });
    }
  };

  const open = stage.kind !== "closed";
  const deleting = stage.kind === "deleting";

  return (
    <>
      <NativeView
        name="deletion"
        model={{
          stage,
          close: () => setStage({ kind: "closed" }),
          confirm: onConfirm,
        }}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          // The modal progress can't be dismissed mid-commit (Escape/backdrop
          // are ignored) — same rule as the import dialog.
          if (!next && !deleting) setStage({ kind: "closed" });
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          showCloseButton={!deleting}
          data-testid="delete-confirm-dialog"
        >
          {stage.kind === "confirm" && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <WarningIcon className="size-4 text-destructive" />
                  Delete {stage.req.count.toLocaleString()} bullets?
                </DialogTitle>
                <DialogDescription data-testid="delete-confirm-summary">
                  This deletes{" "}
                  {stage.req.rootIds.length > 1
                    ? "the selected nodes"
                    : "this node"}{" "}
                  and everything inside — {stage.req.count.toLocaleString()}{" "}
                  bullets in total. One undo (Cmd+Z) brings it all back.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  variant="outline"
                  data-testid="delete-cancel"
                  onClick={() => setStage({ kind: "closed" })}
                >
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  data-testid="delete-confirm"
                  onClick={onConfirm}
                >
                  Delete {stage.req.count.toLocaleString()} bullets
                </Button>
              </DialogFooter>
            </>
          )}
          {stage.kind === "deleting" && (
            <div
              className="flex flex-col items-center gap-3 py-6"
              data-testid="delete-deleting"
            >
              <LoaderIcon className="size-6 animate-spin text-muted-foreground" />
              <DialogTitle>Deleting…</DialogTitle>
              <DialogDescription>
                {stage.applied < stage.count
                  ? `Removing bullets… ${stage.applied.toLocaleString()} / ${stage.count.toLocaleString()}`
                  : `Saving the deletion of ${stage.count.toLocaleString()} bullets as one atomic batch.`}
              </DialogDescription>
            </div>
          )}
          {stage.kind === "error" && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <WarningIcon className="size-4 text-destructive" />
                  Delete failed
                </DialogTitle>
                <DialogDescription>
                  The change could not be saved. Nothing was deleted.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setStage({ kind: "closed" })}
                >
                  Close
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
