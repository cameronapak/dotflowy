import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { getAppliedSeq, recoverySync } from "../data/collection";
import {
  type ActionDraft,
  resolveQueuedDraft,
  watchActionDrafts,
  watchEditorRecovery,
} from "../data/editor-recovery";
import { capture } from "../data/history";
import { flattenInline } from "../data/inline-text";
import { insertSibling } from "../data/mutations";
import { offlineUser } from "../data/offline-shell";
import {
  type Draft,
  readDrafts,
  removeDraft,
  useOfflineStatus,
} from "../data/save-failure";
import { redactSpoilers } from "../data/spoiler";
import { runStructuralTracked } from "../data/structural";
import { childrenOf, isNodeLocked, trueSourceOf } from "../data/tree";
import { getTreeIndex, useSyncReady, useTreeIndex } from "../data/tree-store";
import { useKeyboardViewport } from "../hooks/use-keyboard-viewport";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export function RecoveryDialog({
  busy,
  close,
  children,
  className,
}: {
  busy: boolean;
  close: () => void;
  children: ReactNode;
  className?: string;
}) {
  // Start at the top of even a long draft, never on a discard action.
  const panel = useRef<HTMLDivElement>(null);
  const { height, offsetTop } = useKeyboardViewport();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        ref={panel}
        initialFocus={() => {
          // Base UI has now remembered the trigger for Escape. Let Sonner
          // finish restoring the editor before the dialog takes focus.
          const trigger = document.activeElement;
          if (
            trigger instanceof HTMLElement &&
            trigger.closest(".recovery-notice")
          )
            trigger.blur();
          return panel.current;
        }}
        className={className}
        data-recovery-review=""
        appearance="recovery"
        animate={false}
        // SAFETY: CSSProperties omits custom properties. Both are CSS lengths.
        style={
          {
            "--sheet-top": `${offsetTop}px`,
            "--sheet-below": `max(0px, 100dvh - ${offsetTop + height}px)`,
          } as React.CSSProperties
        }
        showCloseButton={!busy}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

function ReviewError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="text-destructive"
      ref={(el) => el?.scrollIntoView({ block: "nearest" })}
    >
      {message}
    </p>
  );
}

function ActionReview({
  rows,
  close,
}: {
  rows: readonly ActionDraft[];
  close: () => void;
}) {
  const index = useTreeIndex();
  const [busy, setBusy] = useState(false);
  const [failedId, setFailedId] = useState<string>();

  function label(id: string | null) {
    if (id === null) return "Home";
    if (isNodeLocked(index, id)) return "Locked bullet";
    const node = index.byId.get(trueSourceOf(index, id));
    if (!node) return "Unavailable bullet";
    return flattenInline(redactSpoilers(node.text)).trim() || "Untitled";
  }
  function position(id: string | null) {
    return id === null ? "first place" : `after “${label(id)}”`;
  }
  function describeAction(action: ActionDraft["action"]) {
    switch (action.kind) {
      case "move":
        return `Move from “${label(action.fromParentId)}” to the end of “${label(action.parentId)}”.`;
      case "complete":
        return action.completed ? "Mark as complete." : "Mark as incomplete.";
      case "reorder":
        return `Reorder in “${label(action.parentId)}” from ${position(action.fromPrevSiblingId)} to ${position(action.prevSiblingId)}.`;
      case "create":
        return `Add a bullet under “${label(action.parentId)}”.`;
    }
  }

  async function dismiss(receiptId: string) {
    if (
      !window.confirm(
        "Keep the current version and discard this offline change from this device?",
      )
    )
      return;
    setBusy(true);
    setFailedId(undefined);
    try {
      await resolveQueuedDraft(receiptId);
    } catch {
      setFailedId(receiptId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <RecoveryDialog busy={busy} close={close}>
      <DialogHeader>
        <DialogTitle className="me-10">Offline changes</DialogTitle>
        <DialogDescription>
          These changes couldn’t sync. They’re still on this device. Keep the
          current version to discard a change, or review it later.
        </DialogDescription>
      </DialogHeader>
      {rows.map(({ receiptId, action }) => (
        <div key={receiptId} className="grid min-w-0 gap-2 wrap-anywhere">
          <p className="text-base font-medium">{label(action.nodeId)}</p>
          <p>{describeAction(action)}</p>
          {failedId === receiptId && (
            <ReviewError message="Couldn’t dismiss this change. Try again." />
          )}
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={busy}
            onClick={() => dismiss(receiptId)}
          >
            Keep current version
          </Button>
        </div>
      ))}
      <DialogFooter appearance="sticky">
        <Button disabled={busy} onClick={close}>
          Review later
        </Button>
      </DialogFooter>
    </RecoveryDialog>
  );
}

export function RecoveryDrafts({ userId }: { userId: string }) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [actions, setActions] = useState<readonly ActionDraft[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ id: string; message: string }>();
  const status = useOfflineStatus();
  const ready = useSyncReady() && (!status || status === "synced");
  useEffect(
    () =>
      watchEditorRecovery(userId, recoverySync, () => {
        setDrafts(readDrafts());
        setError(undefined);
      }),
    [userId],
  );
  useEffect(
    () =>
      watchActionDrafts((rows) => {
        setActions(rows);
        if (!rows.length) setReviewing(false);
      }),
    [userId],
  );
  useEffect(() => {
    if (!actions.length || drafts.length) return;
    const id = toast.error("Couldn’t sync offline changes", {
      className: "recovery-notice",
      dismissible: false,
      duration: Infinity,
      description: "Your changes are still on this device.",
      action: {
        label: "Review changes",
        onClick(event) {
          event.preventDefault();
          setReviewing(true);
        },
      },
    });
    return () => {
      toast.dismiss(id);
    };
  }, [actions.length, drafts.length]);
  async function resolve(draft: Draft, save: boolean) {
    if (draft.pending) return;
    if (!save && !window.confirm("Discard this draft from this device?"))
      return;
    setBusy(true);
    setError(undefined);
    let drop: (() => void) | undefined;
    try {
      if (save) {
        const index = getTreeIndex();
        // Retry the same node ID. The live writer's storage prefix isn't
        // part of the UUID recognized by node links and offline routes.
        const nodeId = draft.id.replace(/^live-/, "");
        const existing = index.byId.get(nodeId);
        if (existing && existing.text !== draft.text) {
          setError({
            id: draft.id,
            message:
              "The saved copy has changed. Copy the draft text to keep both versions.",
          });
          return;
        }
        if (!existing) {
          // A pending deletion can hide a previous copy. Don't upsert over it.
          if (recoverySync.serverNode(nodeId))
            throw new Error("Draft copy is changing");
          const tail = childrenOf(index, null).at(-1)?.id ?? null;
          drop = capture(index, null, null, { label: "capture" });
          await runStructuralTracked(
            () =>
              insertSibling(index, null, tail, false, draft.text, null, nodeId),
            getAppliedSeq(),
            userId,
          ).persisted;
        }
        // A restore releases structural waiters and can reuse the receipt's
        // sequence. Even on a retry, only a synced Home bullet proves the copy.
        const copy = recoverySync.serverNode(nodeId);
        if (
          !copy ||
          copy.text !== draft.text ||
          copy.parentId !== null ||
          copy.mirrorOf !== null ||
          copy.kind !== null ||
          copy.isTask ||
          copy.completed
        )
          throw new Error("Draft copy not confirmed");
        drop = undefined;
      }
      if (draft.queued) await resolveQueuedDraft(draft.id);
      else removeDraft(draft);
      setDrafts(readDrafts());
      if (save) toast.success("Saved at the bottom of Home");
    } catch {
      drop?.();
      setError({
        id: draft.id,
        message: "Your draft is still here. Try again or copy the text.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function copy(draft: Draft) {
    try {
      await navigator.clipboard.writeText(draft.text);
      setError(undefined);
      toast.success("Copied draft", { position: "top-center" });
    } catch {
      setError({
        id: draft.id,
        message: "Select the draft text and copy it manually.",
      });
    }
  }

  if (!drafts.length)
    return reviewing && actions.length ? (
      <ActionReview rows={actions} close={() => setReviewing(false)} />
    ) : null;
  const unconfirmed = drafts.some((draft) => draft.unconfirmed);
  const pending = drafts.some((draft) => draft.pending);
  return (
    <RecoveryDialog busy={busy} close={() => setDrafts([])}>
      <DialogHeader>
        <DialogTitle className="me-10">
          {pending || unconfirmed ? "Recovered text" : "Unsynced text"}
        </DialogTitle>
        <DialogDescription>
          {pending
            ? "You can copy pending text now. Sync resumes automatically."
            : offlineUser
              ? "Copy your text, then paste it into a new bullet to keep both versions."
              : unconfirmed
                ? "Check your outline first, since your text may already be there. Saving a copy adds a bullet at the bottom of Home."
                : "Save a copy at the bottom of Home without changing the original bullet."}
        </DialogDescription>
      </DialogHeader>
      {drafts.map((draft) => (
        <div key={draft.id} className="grid min-w-0 gap-2">
          {draft.pending && <p>Pending sync. Saved on this device.</p>}
          {draft.temporary && (
            <p>
              This draft is only in this tab. Copy it before closing or
              reloading.
            </p>
          )}
          <p
            dir="auto"
            className="rounded-lg bg-muted p-3 text-base wrap-anywhere whitespace-pre-wrap select-text"
          >
            {draft.text}
          </p>
          {error?.id === draft.id && <ReviewError message={error.message} />}
          <div className="flex flex-wrap items-center gap-1">
            {!draft.pending && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => resolve(draft, false)}
              >
                Discard
              </Button>
            )}
            <Button
              className="ms-auto"
              variant={offlineUser || draft.pending ? "default" : "outline"}
              disabled={busy}
              onClick={() => copy(draft)}
            >
              Copy
            </Button>
            {!draft.pending && !offlineUser && (
              <Button
                disabled={busy || !ready}
                onClick={() => resolve(draft, true)}
              >
                Save as new bullet
              </Button>
            )}
          </div>
        </div>
      ))}
    </RecoveryDialog>
  );
}
