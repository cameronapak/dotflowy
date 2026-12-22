import { Data, Duration, Effect, Exit, Fiber, Result, Schedule } from "effect";
import { toast } from "sonner";

import type { recoverySync } from "./collection";
import type { SyncSignal } from "./offline-sync.worker";
import type { Node } from "./schema";
import type { OfflineActionSchema, ServerMessage } from "./wire-schema";

import { openSettings } from "../components/settings-nav";
import { setLiveWriteCheck } from "./api";
import { localTextQueueFor, TextQueueStorageError } from "./local-text-queue";
import {
  fallBackIfEmpty,
  isOfflineTrusted,
  offlineUser,
  prepareOfflineShell,
  recoveryBuild,
  recoveryEnabled,
  setOfflineProfile,
  setPreparingOffline,
  shouldPrepareOffline,
} from "./offline-shell";
import {
  confirmDeviceSave,
  hasDraftWriter,
  keepDraft,
  offlineDraftAccount,
  readDrafts,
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
  appendTail?: Promise<void>;
  appendFailed?: boolean;
  // A failed delivery already shows its notice until a retry gets through.
  syncFailed?: boolean;
  connected?: boolean;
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
  if (active?.timeline && phase !== "paused") setOfflineStatus("checking");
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
  if (
    reconnecting &&
    active?.timeline &&
    phase !== "paused" &&
    navigator.onLine
  )
    setOfflineStatus("reconnecting");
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
  stored?: Effect.Success<ReturnType<Queue["list"]>>,
) {
  const actions: ActionDraft[] = [];
  const texts = new Map<string, string>();
  const rows = stored ?? (yield* queue.list());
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
  return rows;
});

// Keep this editor on its durable write lane even after reconnecting. The
// document never inherits the cookie's authority or opens an ordinary API.
function watchOfflineReturn(session: Session, sync: typeof recoverySync) {
  const { userId, queue } = session;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let worker: Worker | undefined;
  let applied: { timeline: string; seq: number } | undefined;
  let running = false;
  let again = false;
  let deferred = false;
  let composing = false;
  let retries = 0;
  let unreachable = false;
  let suspended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = () =>
    !events.signal.aborted &&
    active === session &&
    offlineDraftAccount() === userId &&
    isOfflineTrusted(userId);

  function close() {
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    running = false;
    again = false;
    session.connected = false;
  }
  function disconnected() {
    close();
    if (current()) showOfflineStatus();
  }
  function schedule() {
    clearTimeout(timer);
    if (running) again = true;
    else timer = setTimeout(check, 350);
  }
  function failed() {
    disconnected();
    if (current() && navigator.onLine)
      // The worker reports a lost network as unreachable, not as a failure.
      toast.error("Couldn’t reconnect to Dotflowy", {
        id: deviceNotice,
        className: "recovery-notice",
        duration: Infinity,
        description: "Try again in a moment.",
        action: { label: "Retry", onClick: check },
      });
  }
  const reconcile = Effect.fn("EditorRecovery.reconcile")(function* (
    source: Worker,
  ) {
    const copy = yield* queue.readCopy(applied);
    if (source !== worker || !current()) return;
    if (!copy) return setOfflineProfile();
    const pending = copy.rows.some((row) => row.state === "pending");
    if (!pending) session.pendingText = undefined;
    const rows = yield* reviewDrafts(queue, copy.rows);
    if (!rows || source !== worker || !current()) return;
    running = false;
    retries = 0;
    if (again || session.appending || composing || pending) {
      schedule();
      return;
    }
    toast.dismiss(deviceNotice);
    const rewound = copy.cursor.timeline !== session.timeline;
    deferred = !sync.applyDevice(copy, rewound);
    if (!deferred) {
      applied = copy.cursor;
      session.timeline = applied.timeline;
    }
    const announce =
      !session.connected &&
      !deferred &&
      !session.appendFailed &&
      !rows.length &&
      !readDrafts().length;
    session.connected = true;
    setOfflineStatus(announce ? "synced" : "live");
  });
  function check() {
    if (!current()) return close();
    if (
      suspended ||
      !navigator.onLine ||
      document.hidden ||
      composing ||
      session.appending
    )
      return;
    if (running) {
      again = true;
      return;
    }
    clearTimeout(timer);
    running = true;
    again = false;
    if (!worker) {
      let source: Worker;
      try {
        source = new Worker(
          new URL("./offline-sync.worker.ts", import.meta.url),
          { type: "module" },
        );
      } catch {
        return failed();
      }
      worker = source;
      source.onerror = () => {
        if (worker === source) failed();
      };
      source.onmessage = ({ data }: MessageEvent<SyncSignal>) => {
        if (worker !== source || !current()) return;
        switch (data) {
          case "changed":
            return schedule();
          case "reachable":
            return setOfflineStatus("reconnecting");
          case "unreachable":
            unreachable = true;
            return disconnected();
          case "disconnected":
            session.connected = false;
            return setOfflineStatus("checking");
          case "paused":
            close();
            setOfflineProfile();
            return;
          case "retry":
            running = false;
            if (++retries > 3) return failed();
            return schedule();
          case "failed":
            return failed();
          case "drained":
            unreachable = false;
            Effect.runFork(
              reconcile(source).pipe(
                Effect.catch(() =>
                  Effect.sync(() => {
                    if (worker === source) failed();
                  }),
                ),
              ),
            );
        }
      };
    }
    worker.postMessage({ account: userId, generation: queue.generation });
  }
  session.reconnect = () => {
    if (!unreachable) schedule();
  };
  document.addEventListener(
    "compositionstart",
    () => {
      composing = true;
    },
    options,
  );
  document.addEventListener(
    "compositionend",
    () => {
      composing = false;
      schedule();
    },
    options,
  );
  document.addEventListener(
    "focusout",
    () => {
      if (deferred) schedule();
    },
    options,
  );
  function resume() {
    suspended = false;
    unreachable = false;
    check();
  }
  window.addEventListener("online", resume, options);
  window.addEventListener("offline", disconnected, options);
  window.addEventListener(
    "pagehide",
    () => {
      suspended = true;
      close();
    },
    options,
  );
  window.addEventListener("pageshow", resume, options);
  document.addEventListener("visibilitychange", check, options);
  // A suspended PWA can miss `online`, or see it before DNS recovers.
  const poll = Effect.runFork(
    Effect.sync(() => {
      if (!session.connected && !running) check();
    }).pipe(Effect.repeat(Schedule.spaced("15 seconds"))),
  );
  return () => {
    events.abort();
    close();
    session.reconnect = () => {};
    toast.dismiss(deviceNotice);
    Effect.runFork(Fiber.interrupt(poll));
  };
}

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
    // The queue opened before the outline mounted. Review can only publish
    // once its watcher exists.
    if (active?.userId !== userId) return stop;
    setOfflineStatus("checking");
    const stopReturn = watchOfflineReturn(active, sync);
    const pending = Effect.runFork(
      reviewDrafts(active.queue).pipe(
        Effect.map((rows) => {
          if (navigator.onLine && rows?.some((row) => row.state === "pending"))
            setOfflineStatus("syncing");
        }),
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
      stopReturn();
      setOfflineStatus(null);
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
  const first = !hasDraftWriter(userId);
  async function onlineOnly(cause: unknown) {
    if (
      !first ||
      stopped ||
      !(cause instanceof DOMException) ||
      cause.name !== "SecurityError" ||
      !(await fallBackIfEmpty(
        userId,
        () => !stopped && !hasDraftWriter(userId),
      ))
    )
      return false;
    if (!stopped) stopDrafts = watchDrafts(userId, review);
    return true;
  }
  void navigator.locks
    ?.request(
      `dotflowy-recovery:${userId}`,
      { mode: "shared", ifAvailable: first },
      async (lock) => {
        if (stopped) return;
        if (!lock) return resetDrafts();
        // Open under the same lock as sign-out, before exposing the editor.
        // On remount the original writer still owns the generation check.
        const open = Effect.runSync(
          Effect.cachedWithTTL(
            localTextQueueFor(
              userId,
              () =>
                !stopped &&
                ((first && !hasDraftWriter(userId)) ||
                  offlineDraftAccount() === userId),
            ),
            (exit) => (Exit.isSuccess(exit) ? Duration.infinity : 0),
          ),
        );
        if (first && import.meta.env.DOTFLOWY_OFFLINE_SHELL) {
          const result = await Effect.runPromise(Effect.result(open));
          if (
            Result.isFailure(result) &&
            result.failure._tag === "TextQueueStorageError" &&
            (await onlineOnly(result.failure.cause))
          )
            return;
          if (stopped) return;
        }
        stopDrafts = watchDrafts(userId, () => {
          // Peer cleanup revokes both kinds of review. A pending sync must
          // not repopulate the action list after the draft watcher closes.
          if (offlineDraftAccount() !== userId) {
            stop();
            showActions?.([]);
          }
          review();
        });
        stopSync = startSync(userId, sync, open);
      },
    )
    .catch(async (cause: unknown) => {
      if (!(await onlineOnly(cause)) && !stopped) resetDrafts();
    });
  return stop;
}

// Startup, Settings and peer tabs can finish reads against the same revision.
// Fetch again once if another transaction won. Never retry a refusal or write.
function readSnapshot(queue: Queue, mode: "refresh" | "enable") {
  return Effect.retry(queue.sync(mode), {
    times: 1,
    while: (error) =>
      error._tag === "TextQueueUnavailable" && error.reason === "staleSnapshot",
  });
}

function startSync(
  userId: string,
  sync: typeof recoverySync,
  open: ReturnType<typeof localTextQueueFor>,
) {
  if (offlineDraftAccount() !== userId) return;
  let running: Fiber.Fiber<void> | undefined;
  let stopped = false;
  let again = false;
  let dirty = false;
  let delivered = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cachedSeq = -1;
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
      if (!active.timeline) {
        const rows = yield* reviewDrafts(queue);
        if (
          navigator.onLine &&
          !disconnected &&
          rows?.some((row) => row.state === "pending")
        )
          setOfflineStatus("syncing");
      }
      if (stopped || !active) return;
      dirty = false;
      const snapshot = yield* readSnapshot(queue, "refresh").pipe(
        // A delivery pause permits ordinary writes only on an empty startup.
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
      // Only the first authenticated read starts setup. The editor and any
      // pending deliveries must not wait for the static build to install.
      if (!active.timeline && shouldPrepareOffline()) {
        setPreparingOffline(true);
        void changeOfflineTrust(userId, "automatic")
          .then((enabled) => {
            if (enabled !== true || stopped || !isOfflineTrusted(userId))
              return;
            toast("Your outline is available offline", {
              id: "offline-ready",
              className: "offline-ready",
              duration: 12000,
              closeButton: true,
              description:
                "Anyone using this browser profile can read it without signing in.",
              action: {
                label: "Settings",
                onClick: () => openSettings("account"),
              },
            });
          })
          // Leave the switch off on failure. Settings can retry immediately,
          // and the next online launch will try again.
          .catch(() => false)
          .finally(() => setPreparingOffline(false));
      }
      active.timeline = timeline;
      if (disconnected || !navigator.onLine) setOfflineStatus("checking");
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
      if (result.status === "acked") delivered = true;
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
    const remaining = yield* reviewDrafts(queue);
    if (
      stopped ||
      active.timeline !== visibleTimeline ||
      disconnected ||
      !navigator.onLine ||
      active.appending ||
      again
    )
      return;
    const synced = delivered && remaining?.length === 0 && !readDrafts().length;
    active.syncFailed = false;
    setOfflineStatus(synced ? "synced" : "live");
    delivered = false;
    phase = "live";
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
    if (phase === "draining" && navigator.onLine && !disconnected)
      setOfflineStatus("reconnecting");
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
            // A refresh can outlive the connection and finish after a local
            // save. Losing the network doesn't invalidate that confirmation.
            if (
              active?.timeline &&
              (disconnected || !navigator.onLine) &&
              (error._tag === "NodesTransportError" ||
                error._tag === "NodesTimeoutError")
            )
              return showOfflineStatus();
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
            if (active) active.syncFailed = true;
            toast.error("Couldn’t sync this device", {
              id: deviceNotice,
              duration: Infinity,
              // Only a server or network failure leaves the device copy
              // known; storage or a revoked queue can't promise it.
              description: !(
                error._tag.startsWith("Nodes") ||
                (error._tag === "TextQueueUnavailable" &&
                  error.reason === "staleSnapshot")
              )
                ? "Try again in a moment."
                : error._tag === "NodesTransportError" ||
                    error._tag === "NodesTimeoutError"
                  ? "Edits saved on this device are still here. Check your connection and try again."
                  : "Edits saved on this device are still here. Try again in a moment.",
              className: "recovery-notice",
              action: {
                label: "Retry",
                onClick() {
                  // Show the retry, and let its success say "Synced".
                  if (active) active.syncFailed = false;
                  if (phase === "draining" && navigator.onLine && !disconnected)
                    setOfflineStatus("syncing");
                  reconnect();
                },
              },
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
  function resume() {
    if (!document.hidden && navigator.onLine && phase === "draining")
      reconnect();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pageshow", resume);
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
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("offline", showOfflineStatus);
    window.removeEventListener("online", reconnect);
    if (running) Effect.runFork(Fiber.interrupt(running));
    setOfflineStatus(null);
    toast.dismiss(deviceNotice);
    toast.dismiss("offline-ready");
  };
}

// Installing static assets grants no access. Recheck the session after it
// finishes, and never race sign-out or another tab changing this setting.
export async function changeOfflineTrust(
  userId: string,
  enable: boolean | "automatic",
) {
  const open = opening;
  const current = () =>
    open === opening &&
    offlineDraftAccount() === userId &&
    (enable !== "automatic" || (phase !== "paused" && shouldPrepareOffline()));
  if (!open || !current() || !recoveryEnabled(userId)) return false;
  return navigator.locks.request(
    `dotflowy-offline:${userId}`,
    { ifAvailable: true },
    async (lock) => {
      if (!lock || !current()) return false;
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
                toast.dismiss("offline-ready");
                const revoked = setOfflineProfile(undefined, true);
                await Effect.runPromise(queue.forgetCopy());
                return revoked;
              },
            );
          }
          await Effect.runPromise(readSnapshot(queue, "enable"));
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
    // Never resume a paused account. The mounted editor owns reconnection.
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
  // The first offline edit can land after the initial snapshot commits but
  // before the first empty queue read would have made this editor live.
  if (phase === "opening" || phase === "live") phase = "draining";
  if (!session.appending) session.appendFailed = false;
  session.appending++;
  // A new edit is not covered by the previous “Synced” confirmation.
  if (phase !== "paused") {
    if (session.connected) setOfflineStatus(null);
    else if (!offlineUser && navigator.onLine && !disconnected) {
      // During an outage each keystroke's retry fails at once. Don't flash
      // Syncing for each one under the failure notice.
      if (!session.syncFailed) setOfflineStatus("syncing");
    } else setOfflineStatus("pending");
  }
  // Reserve input order before the shared lock callbacks can race. Otherwise
  // a keystroke can land before its create and the next looks like a conflict.
  const previous = session.appendTail;
  const save = async (lock: Lock | null) => {
    await previous;
    if (!lock || session !== active || offlineDraftAccount() !== userId)
      throw new Error("Device cleanup in progress");
    if (offlineUser && !isOfflineTrusted(userId))
      throw new Error("Offline access revoked");
    return Effect.runPromise(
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
                // Keep the writer's caret on the device version until blur.
                // Review owns this text; it must never be sent as a new edit.
                if (!offlineUser) return yield* new EditNeedsReview();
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
  };
  // Take both locks before waiting so cleanup sees every append or fallback
  // and opt-out still waits for a cold tab's outstanding saves.
  const shared = { mode: "shared", ifAvailable: true } as const;
  const append = navigator.locks
    .request(`dotflowy-recovery:${userId}`, shared, (lock) =>
      lock && offlineUser
        ? navigator.locks.request(`dotflowy-temporary:${userId}`, shared, save)
        : save(lock),
    )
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
        !session.connected &&
        !readDrafts().length &&
        phase !== "paused" &&
        (offlineUser || disconnected || !navigator.onLine)
      )
        confirmDeviceSave();
      if (navigator.onLine && !disconnected) session.reconnect();
    });
  // Reject only this mutation. Even a failed lock request must not let the
  // next edit overtake a predecessor that is still saving.
  session.appendTail = append.catch(() => previous);
  return append;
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
