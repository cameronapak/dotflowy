import { Data, Duration, Effect, Exit, Fiber } from "effect";
import { toast } from "sonner";

import type { recoverySync } from "./collection";
import type { Node } from "./schema";
import type { OfflineActionSchema, ServerMessage } from "./wire-schema";

import { setLiveWriteCheck } from "./api";
import { localTextQueueFor, TextQueueStorageError } from "./local-text-queue";
import {
  isOfflineTrusted,
  offlineUser,
  prepareOfflineShell,
  recoveryBuild,
  recoveryEnabled,
  setOfflineProfile,
} from "./offline-shell";
import {
  hasDraftWriter,
  keepDraft,
  offlineDraftAccount,
  reloadAfterPause,
  resetDrafts,
  reviewDraftCleanup,
  setOfflineStatus,
  showQueuedDrafts,
  watchDrafts,
} from "./save-failure";

type Queue = Effect.Success<ReturnType<typeof localTextQueueFor>>;
const deviceNotice = "local-text";
let opening: ReturnType<typeof localTextQueueFor> | undefined;
type Session = {
  userId: string;
  queue: Queue;
  timeline?: string;
  reconnect: () => void;
  appending: number;
  appendFailed?: boolean;
  pendingText?: ReadonlyMap<string, string>;
};
let active: Session | undefined;
let phase:
  | "inactive"
  | "opening"
  | "draining"
  | "snapshot"
  | "live"
  | "paused" = "inactive";

// The socket owns the displayed rows. Only the account-checked read supplies
// the device copy. Neither cursor alone proves that these timelines agree.
let visibleTimeline: string | undefined;
let scheduleRefresh: ((seq: number, snapshot: boolean) => void) | undefined;
let disconnected = false;
function showOfflineStatus() {
  if (active?.timeline && phase !== "paused") setOfflineStatus("offline");
}
export function noteDeviceDisconnect() {
  disconnected = true;
  if (phase === "live") phase = "draining";
  showOfflineStatus();
}
export function shouldQueueEdit() {
  return (
    phase !== "inactive" &&
    (phase !== "live" || disconnected || !navigator.onLine)
  );
}
export function replacingDeviceTimeline(next: string | undefined) {
  return visibleTimeline !== next;
}
export function noteDeviceChange(message: ServerMessage) {
  const snapshot = message.type === "snapshot";
  if (snapshot) {
    visibleTimeline = message.timeline;
    if (
      phase === "snapshot" ||
      (phase === "live" && active?.timeline !== visibleTimeline)
    )
      phase = "draining";
  }
  // Even an empty resume must restart delivery after a silent network loss.
  const reconnecting = disconnected;
  disconnected = false;
  scheduleRefresh?.(message.seq, snapshot || reconnecting);
}

export type ActionDraft = {
  receiptId: string;
  action: typeof OfflineActionSchema.Type;
};
let showActions: ((rows: readonly ActionDraft[]) => void) | undefined;
export function watchActionDrafts(
  listener: (rows: readonly ActionDraft[]) => void,
) {
  showActions = listener;
  return () => {
    showActions = undefined;
  };
}

export async function resolveQueuedDraft(receiptId: string) {
  const session = active;
  if (!session) throw new Error("Review unavailable");
  await Effect.runPromise(session.queue.releaseDraft(receiptId));
  if (session.queue === active?.queue)
    await Effect.runPromise(reviewDrafts(session.queue));
}

const reviewDrafts = Effect.fn("EditorRecovery.reviewDrafts")(function* (
  queue: Queue,
) {
  const actions: ActionDraft[] = [];
  const texts = new Map<string, string>();
  const rows = yield* queue.list();
  if (
    active?.queue !== queue ||
    offlineDraftAccount() !== active.userId ||
    (offlineUser && !isOfflineTrusted(offlineUser))
  )
    return;
  for (const row of rows) {
    if (row.state !== "draft") continue;
    if (
      row.action &&
      row.action.kind !== "create" &&
      row.action.kind !== "split"
    ) {
      actions.push({ receiptId: row.receipt.id, action: row.action });
      continue;
    }
    const text =
      row.action?.kind === "split"
        ? `${row.action.leftText}\n${row.action.text}`
        : row.text;
    texts.set(row.receipt.id, text);
  }
  showQueuedDrafts(texts, active.pendingText);
  showActions?.(actions);
});

// Fresh tabs may have authenticated with the outgoing cookie. A remount
// already owns its generation and possibly the only copy of a draft: wait
// for the cleanup decision, then recheck that generation in watchDrafts.
export function watchEditorRecovery(
  userId: string,
  sync: typeof recoverySync,
  review: () => void,
) {
  if (!recoveryBuild || offlineDraftAccount() === undefined)
    return watchDrafts(userId, review);
  if (offlineUser) {
    const stop = watchDrafts(userId, review);
    // A cold page has no delivery loop. Its queue was opened before the
    // outline mounted, but Review can only publish once the watcher exists.
    if (active?.userId !== userId) return stop;
    const pending = Effect.runFork(
      reviewDrafts(active.queue).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            if (offlineDraftAccount() === userId && isOfflineTrusted(userId))
              toast.error(
                "Couldn’t load drafts. Reopen Dotflowy to try again.",
              );
          }),
        ),
      ),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(pending));
      stop?.();
    };
  }
  let stopped = false;
  let stopDrafts: (() => void) | undefined;
  let stopSync: (() => void) | undefined;
  function stop() {
    stopped = true;
    stopSync?.();
    stopSync = undefined;
    stopDrafts?.();
  }
  void navigator.locks?.request(
    `dotflowy-recovery:${userId}`,
    { mode: "shared", ifAvailable: !hasDraftWriter(userId) },
    (lock) => {
      if (stopped) return;
      if (!lock) return resetDrafts();
      stopDrafts = watchDrafts(userId, () => {
        // Peer cleanup revokes both kinds of review. A pending sync must
        // not repopulate the action list after the draft watcher closes.
        if (offlineDraftAccount() !== userId) {
          stop();
          showActions?.([]);
        }
        review();
      });
      stopSync = startSync(userId, sync);
    },
  );
  return stop;
}

function startSync(userId: string, sync: typeof recoverySync) {
  if (offlineDraftAccount() !== userId) return;
  let running: Fiber.Fiber<void> | undefined;
  let stopped = false;
  let again = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cachedSeq = -1;
  const open = Effect.runSync(
    Effect.cachedWithTTL(
      localTextQueueFor(userId, () => offlineDraftAccount() === userId),
      (exit) => (Exit.isSuccess(exit) ? Duration.infinity : 0),
    ),
  );
  opening = open;
  phase = "opening";
  setLiveWriteCheck({
    allowed: open.pipe(
      Effect.flatMap((queue) => queue.list()),
      Effect.map(
        (rows) =>
          (phase === "inactive" ||
            (phase === "live" && active?.timeline === visibleTimeline)) &&
          !rows.some((row) => row.state === "pending"),
      ),
      Effect.orElseSucceed(() => false),
    ),
    timeline: () => visibleTimeline,
    waitForSeq: sync.waitForSeq,
  });
  scheduleRefresh = (seq, snapshot) => {
    if (!snapshot && seq <= cachedSeq) return;
    dirty = true;
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (dirty && navigator.onLine && !disconnected) reconnect();
    }, 350);
  };
  function requestSnapshot() {
    phase = "snapshot";
    sync.refresh();
  }
  const connect = Effect.gen(function* () {
    const queue = yield* open;
    if (!active) {
      // A stale trust read can otherwise delete a snapshot another tab just
      // installed between its IndexedDB commit and publishing the marker.
      const run = Effect.runPromiseExitWith(yield* Effect.context());
      const session = yield* Effect.tryPromise({
        try: (signal) =>
          navigator.locks.request(
            `dotflowy-offline:${userId}`,
            { mode: "shared", signal },
            () =>
              run(queue.setSession(userId, isOfflineTrusted(userId)), {
                signal,
              }),
          ),
        catch: (cause) => new TextQueueStorageError({ cause }),
      });
      yield* session;
      if (stopped || opening !== open || offlineDraftAccount() !== userId)
        return;
      active = { userId, queue, reconnect, appending: 0 };
    }
    if (!active.timeline || dirty) {
      // A slow or failed startup read must not hide earlier refusals. This
      // grants review access only; appends still require a verified timeline.
      if (!active.timeline) yield* reviewDrafts(queue);
      if (stopped || !active) return;
      dirty = false;
      const snapshot = yield* queue.sync().pipe(
        // A second tab can commit the same read, or remove the offline copy,
        // before this one finishes. Only retry the read, never a write.
        Effect.retry({
          times: 1,
          while: (error) =>
            error._tag === "TextQueueUnavailable" &&
            error.reason === "staleSnapshot",
        }),
        // The experiment is browser-wide but enrollment is per account. A
        // definitive refusal can bypass recovery only on an empty startup.
        Effect.catchTag("NodesResponseError", (error) =>
          error.status === 403 && !active?.timeline
            ? queue
                .list()
                .pipe(
                  Effect.flatMap((rows) =>
                    rows.length ? Effect.fail(error) : Effect.succeed(null),
                  ),
                )
            : Effect.fail(error),
        ),
        Effect.tapError(() =>
          Effect.sync(() => {
            dirty = true;
          }),
        ),
      );
      if (stopped || opening !== open || offlineDraftAccount() !== userId)
        return;
      if (!snapshot) {
        active = undefined;
        phase = "inactive";
        toast.dismiss(deviceNotice);
        return;
      }
      const { timeline, seq } = snapshot;
      cachedSeq = seq;
      active.timeline = timeline;
      if (disconnected || !navigator.onLine) showOfflineStatus();
    }
    // The first GET can win the race with the first socket frame, or see
    // a restore that the visible rows missed, even at the same sequence.
    if (!visibleTimeline) return;
    if (active.timeline !== visibleTimeline) {
      requestSnapshot();
      return;
    }
    while (
      navigator.onLine &&
      !disconnected &&
      active.timeline === visibleTimeline
    ) {
      const result = yield* queue.deliverNext();
      if (result.status === "empty") break;
      // The next delivery can stall or fail indefinitely. Its outcome must
      // never control access to an already refused edit.
      if (result.status === "draft") yield* reviewDrafts(queue);
      if (
        result.status === "acked" &&
        !(yield* Effect.isSuccess(sync.waitForSeq(result.seq)))
      ) {
        // A restore may have removed the acknowledged sequence entirely.
        // Let the next snapshot restart the drain and check the timeline.
        requestSnapshot();
        return;
      }
    }
    // A socket handshake is not a drained queue. Stay on the same lane until
    // both the final echo and any appends racing the empty read have landed.
    if (
      !active ||
      stopped ||
      !navigator.onLine ||
      disconnected ||
      active.appending ||
      again
    )
      return;
    // A refusal has no echo. Even if a peer already discarded the draft,
    // replace this tab's local rows before offering further writes or Undo.
    if (sync.hasLocalRows()) {
      requestSnapshot();
      return;
    }
    yield* reviewDrafts(queue);
    if (
      stopped ||
      active.timeline !== visibleTimeline ||
      disconnected ||
      !navigator.onLine ||
      active.appending ||
      again
    )
      return;
    phase = "live";
    setOfflineStatus(null);
    toast.dismiss(deviceNotice);
  });
  function reconnect() {
    if (
      stopped ||
      opening !== open ||
      phase === "inactive" ||
      phase === "paused" ||
      phase === "snapshot"
    )
      return;
    if (running) {
      // An IndexedDB append may finish just after the drain read an empty queue.
      again = true;
      return;
    }
    running = Effect.runFork(
      connect.pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (stopped || opening !== open) return;
            setOfflineStatus(null);
            if (
              (error._tag === "NodesResponseError" &&
                (error.status === 401 || error.status === 412)) ||
              (error._tag === "TextQueueUnavailable" &&
                error.reason === "paused")
            ) {
              phase = "paused";
              setOfflineProfile();
              toast.error("Sync paused", {
                id: deviceNotice,
                duration: Infinity,
                className: "recovery-notice",
                description:
                  "Sign in to the same account in another tab, then reload to sync.",
                action: {
                  label: "Reload",
                  onClick: reloadAfterPause,
                },
              });
              return;
            }
            toast.error("Couldn’t sync this device", {
              id: deviceNotice,
              duration: Infinity,
              description: "Check your connection and try again.",
              className: "recovery-notice",
              action: { label: "Retry", onClick: reconnect },
            });
          }),
        ),
      ),
    );
    // A cached open while offline can finish synchronously, before runFork
    // returns. Observe after assignment so the next reconnect isn't skipped.
    running.addObserver(() => {
      running = undefined;
      if (again) {
        again = false;
        queueMicrotask(reconnect);
      }
    });
  }
  window.addEventListener("offline", showOfflineStatus);
  window.addEventListener("online", reconnect);
  reconnect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    scheduleRefresh = undefined;
    setLiveWriteCheck(undefined);
    opening = undefined;
    active = undefined;
    phase = "inactive";
    window.removeEventListener("offline", showOfflineStatus);
    window.removeEventListener("online", reconnect);
    if (running) Effect.runFork(Fiber.interrupt(running));
    setOfflineStatus(null);
    toast.dismiss(deviceNotice);
  };
}

// Installing static assets grants no access. Recheck the session after it
// finishes, and never race sign-out or another tab changing this setting.
export async function changeOfflineTrust(userId: string, enable: boolean) {
  const open = opening;
  const current = () => open === opening && offlineDraftAccount() === userId;
  if (!open || !current() || !recoveryEnabled(userId)) return false;
  return navigator.locks.request(
    `dotflowy-offline:${userId}`,
    { ifAvailable: true },
    async (lock) => {
      if (!lock) return false;
      // ServiceWorkerContainer.ready can wait indefinitely. A late install
      // may finish caching static assets but must never grant access.
      if (enable)
        await Effect.runPromise(
          Effect.tryPromise(prepareOfflineShell).pipe(
            Effect.timeout("30 seconds"),
          ),
        );
      return navigator.locks.request(
        `dotflowy-recovery:${userId}`,
        { mode: "shared", ifAvailable: true },
        async (session) => {
          if (!session || !current()) return false;
          const queue = await Effect.runPromise(open);
          if (!enable) {
            // Don't lock a writer out of their only copy to change a setting.
            return navigator.locks.request(
              `dotflowy-temporary:${userId}`,
              { ifAvailable: true },
              async (clear) => {
                if (!clear) return "temporaryDraft" as const;
                if (!current()) return false;
                const revoked = setOfflineProfile();
                await Effect.runPromise(queue.forgetCopy());
                return revoked;
              },
            );
          }
          await Effect.runPromise(queue.sync("enable"));
          if (current() && setOfflineProfile(userId)) return true;
          await Effect.runPromise(queue.forgetCopy());
          return false;
        },
      );
    },
  );
}

export const reopenOfflineEditor = Effect.fn("EditorRecovery.reopen")(
  function* (userId: string) {
    if (offlineUser !== userId) return null;
    const queue = yield* localTextQueueFor(userId, () =>
      isOfflineTrusted(userId),
    );
    // Never resume a paused account or start network delivery from this page.
    const snapshot = yield* queue.reopen();
    if (!snapshot || !isOfflineTrusted(userId)) return null;
    phase = "draining";
    active = {
      userId,
      queue,
      timeline: snapshot.timeline,
      pendingText: snapshot.pendingText,
      reconnect: () => {},
      appending: 0,
    };
    showOfflineStatus();
    return snapshot;
  },
);

class EditNeedsReview extends Data.TaggedError("EditNeedsReview")<{}> {}

export function saveDisconnectedEdit(
  original: Node,
  changes: Partial<Node>,
  since: number,
  publish: (
    nodes: readonly Node[],
    insertedId: string | undefined,
    since: number,
  ) => void,
  action?: typeof OfflineActionSchema.Type,
) {
  const session = active;
  if (
    !session?.timeline ||
    !shouldQueueEdit() ||
    (!offlineUser && session.timeline !== visibleTimeline)
  )
    return;
  if (!action) {
    const fields = Object.keys(changes).filter((key) => key !== "updatedAt");
    if (fields.length !== 1) return;
    if (original.isTask && changes.completed !== undefined) {
      action = {
        kind: "complete",
        nodeId: original.id,
        expectedCompleted: original.completed,
        completed: changes.completed,
      };
    } else if (changes.text === undefined) return;
  }
  const text = changes.text ?? original.text;
  const inserts = action?.kind === "create" || action?.kind === "split";
  const { timeline, userId } = session;
  if (phase === "live") phase = "draining";
  if (!session.appending) session.appendFailed = false;
  session.appending++;
  if (phase !== "paused") setOfflineStatus("offline", true);
  const save = () =>
    Effect.runPromise(
      session.queue
        .append({
          action,
          nodeId: original.id,
          expectedText: original.text,
          text,
          since,
          timeline,
        })
        .pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              if (!action || inserts)
                keepDraft(original.id, text, original.text);
            }),
          ),
          Effect.flatMap((edit) =>
            Effect.gen(function* () {
              if (
                active?.queue !== session.queue ||
                (!offlineUser && timeline !== visibleTimeline)
              )
                return;
              if (edit.state === "draft") {
                yield* reviewDrafts(session.queue);
                // Reject the optimistic update. Only Review owns this text.
                return yield* new EditNeedsReview();
              }
              // A move can fold into an unsent creation after typing has
              // already changed its text. Publish the version IndexedDB kept.
              publish(
                [
                  {
                    ...original,
                    ...changes,
                    text: edit.text,
                    updatedAt: edit.updatedAt,
                  },
                ],
                inserts ? original.id : undefined,
                since,
              );
            }),
          ),
        ),
    );
  // Cleanup must see the append or its fallback, even when a peer already
  // has a temporary draft. Opt-out must also wait for the cold tab's save.
  const shared = { mode: "shared", ifAvailable: true } as const;
  return navigator.locks
    .request(`dotflowy-recovery:${userId}`, shared, (lock) => {
      if (!lock || session !== active || offlineDraftAccount() !== userId)
        throw new Error("Device cleanup in progress");
      if (!offlineUser) return save();
      return navigator.locks.request(
        `dotflowy-temporary:${userId}`,
        shared,
        (held) => {
          if (!held || !isOfflineTrusted(userId))
            throw new Error("Offline access revoked");
          return save();
        },
      );
    })
    .catch((error) => {
      session.appendFailed = true;
      throw error;
    })
    .finally(() => {
      session.appending--;
      if (
        active === session &&
        !session.appending &&
        !session.appendFailed &&
        phase !== "paused" &&
        (offlineUser || disconnected || !navigator.onLine)
      )
        setOfflineStatus("saved");
      if (navigator.onLine && !disconnected) session.reconnect();
    });
}

export async function clearEditorRecovery() {
  if (!opening) return offlineDraftAccount() === undefined;
  if (!navigator.onLine) {
    toast.error("Reconnect before signing out or deleting your account.");
    return false;
  }
  try {
    const queue = await Effect.runPromise(opening);
    const review = await Effect.runPromise(queue.reviewCleanup("signOut"));
    const drafts = await reviewDraftCleanup();
    if (
      (review.rows.length || drafts.count) &&
      !window.confirm(
        "Discard unsynced changes from this device? This cannot be undone, even if the account request fails.",
      )
    )
      return false;
    await drafts.revokePeers();
    setOfflineProfile();
    await Effect.runPromise(review.confirm());
    active = undefined;
    if (!drafts.confirm()) throw new Error("Drafts changed");
    showActions?.([]);
    opening = undefined;
    return true;
  } catch {
    toast.error(
      "Couldn’t clear this device. Review your changes and try again.",
    );
    return false;
  }
}
