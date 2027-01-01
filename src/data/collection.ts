import type { Socket } from "effect/socket";

import { createCollection } from "@tanstack/react-db";
import { Cause, Duration, Effect, Equal, Fiber, Schema, Stream } from "effect";

import type { localTextQueueFor } from "./local-text-queue";
import type { ChangeOp, ServerMessage, SyncEvent } from "./realtime";
import type { Node } from "./schema";

import {
  recognizeDisconnectedInsert,
  recognizeDisconnectedMove,
  recognizeDisconnectedReorder,
} from "../../worker/offline-action";
import { hasWindow } from "../env";
import {
  createNodes,
  deleteNodes,
  rewindWrites,
  setFieldAckListener,
  updateNodes,
} from "./api";
import { noteServerVersion } from "./app-version";
import { publishCalendarSync } from "./calendar-sync";
import {
  noteDeviceChange,
  noteDeviceDisconnect,
  reopenOfflineEditor,
  replacingDeviceTimeline,
  saveDisconnectedEdit,
  shouldQueueEdit,
} from "./editor-recovery";
import { isMirrorsEnabled } from "./flags";
import { clearHistory } from "./history";
import { offlineUser } from "./offline-shell";
import { createSyncStream } from "./realtime";
import { appRuntime } from "./runtime";
import {
  keepDraft,
  offlineDraftAccount,
  OfflineActionUnavailable,
  persistOrNotify,
} from "./save-failure";
import { nodeSchema } from "./schema";
import { chainDisagreements } from "./sibling-chain";
import { publishSourceLinks } from "./source-links";
import { logSyncDiagnostic } from "./sync-diagnostics";
import {
  decideSyncRecovery,
  nextStreak,
  notifySyncInterrupted,
} from "./sync-supervision";
import { buildTreeIndex, childrenOf, now } from "./tree";
import { sameAuthoring } from "./wire-schema";
import { getWriteClientId } from "./write-origin";

/**
 * Single source of truth for all outline nodes.
 *
 * Backed by a per-user Durable Object over a real-time WebSocket (realtime.ts ->
 * /api/sync). This is a TanStack DB *custom sync* collection: on connect the DO
 * streams a `snapshot` (the full outline), then every edit on any of the user's
 * devices arrives as a `change` delta and is applied live -- no window-focus
 * refetch. A reconnect resumes from the last applied seq (or falls back to a
 * fresh snapshot).
 *
 * The WRITE path has two lanes. FIELD edits (text, completed, ...) take the
 * optimistic handlers below: insert -> onInsert -> POST, update -> onUpdate ->
 * PATCH, each returning `{ refetch: false }` (the socket echoes the persisted
 * change back, reconciling idempotently). STRUCTURAL edits bypass the handlers
 * via `runStructural` (structural.ts), which batches all their writes into one
 * `POST /api/nodes {ops}` and holds the overlay until the echo (`waitForSeq`
 * here) -- so an insert-and-repoint can't tear across two requests.
 * Either way a handler maps over
 * `transaction.mutations` (a field op can still carry several), never `[0]`.
 *
 * The collection interface (insert / update / delete / subscribeChanges /
 * toArray / toArrayWhenReady) is unchanged, so the tree store, mutations, and
 * components don't care that the adapter swapped from query-collection to a live
 * socket.
 *
 * We let the schema drive the item type via inference rather than passing
 * `<Node>` to createCollection (the schema overload keys off StandardSchemaV1;
 * an explicit generic routes inference down the wrong branch).
 */

/** The initial-load error, if the first sync failed, else null. The socket calls
 *  markReady() even when it can't reach the server (so the app doesn't hang),
 *  which would otherwise leave the collection ready+empty -- indistinguishable
 *  from a genuinely empty new account. First-run bootstrap reads this to avoid
 *  seeding welcome bullets over a real-but-unreachable outline (see seed.ts).
 *  Cleared the moment a real snapshot arrives (a recovered socket). */
let initialError: Error | null = null;
export function nodesLoadError(): Error | null {
  return initialError;
}

/**
 * Whether the first sync frame (snapshot, resume, or initial error) has landed --
 * i.e. the collection is ready to render its real state. Distinct from
 * `useHasNodes`, which reads `byId.size > 0` and so CONFLATES "still loading" with
 * "genuinely empty": on first paint both look like zero nodes, which is exactly
 * the state that made the outline flash from empty to populated. This flag flips
 * true exactly once, the moment sync is ready, so the shell can hold a loading
 * spinner until then. Session-lived on purpose: a mid-session reconnect keeps it true, so
 * we never flash the loading state again once the outline has been shown.
 */
let syncReady = false;
const syncReadyListeners = new Set<() => void>();
export function isSyncReady(): boolean {
  return syncReady;
}
export function subscribeSyncReady(listener: () => void): () => void {
  syncReadyListeners.add(listener);
  return () => {
    syncReadyListeners.delete(listener);
  };
}
function markSyncReady(): void {
  if (syncReady) return;
  syncReady = true;
  for (const listener of syncReadyListeners) listener();
}

/**
 * Resolve once the classic outline is ready to read. The socket fires this on
 * its first frame and on initial-load error, so callers never hang forever on
 * an unreachable server.
 *
 * The single implementation of that rule. `seed.ts` and `routes/today.tsx` both
 * call it; do not grow a private copy in a third place.
 */
export function whenNodesSyncReady(): Promise<void> {
  if (syncReady || !hasWindow()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsub = subscribeSyncReady(() => {
      unsub();
      resolve();
    });
  });
}

/** Force the outline to reconcile against server truth now (a fresh snapshot).
 *  Used by the daily plugin's claim loser-path; a no-op before the socket
 *  connects (or during the `/` prerender). */
let resyncFn: (() => void) | null = null;
let publishLocal:
  | ((
      nodes: readonly Node[],
      insertedId: string | undefined,
      since: number,
    ) => void)
  | undefined;
export function saveDisconnectedBatch(
  ops: readonly ChangeOp[],
  originals: readonly (Partial<Node> | undefined)[],
  since: number,
) {
  const publish = publishLocal;
  if (!publish || !shouldQueueEdit()) return;
  const action =
    recognizeDisconnectedInsert(ops, originals) ??
    recognizeDisconnectedMove(ops, originals) ??
    recognizeDisconnectedReorder(ops, originals);
  const [first, ...rest] = ops.flatMap((op) =>
    op.op === "delete" ? [] : [op.value],
  );
  if (!action || !first) return;
  return saveDisconnectedEdit(
    first,
    {},
    since,
    (accepted, insertedId) =>
      publish([...accepted, ...rest], insertedId, since),
    action,
  );
}

export function saveDisconnectedStructure(
  op: ChangeOp,
  original: Partial<Node> | undefined,
  since: number,
) {
  if (!publishLocal || op.op === "delete" || !shouldQueueEdit()) return;
  const node = op.value;
  if (node.mirrorOf || node.locked) return;
  if (op.op === "insert") {
    if (
      node.kind ||
      node.isTask ||
      node.completed ||
      node.origin ||
      node.bookmarkedAt ||
      node.collapsed
    )
      return;
    return saveDisconnectedEdit(node, {}, since, publishLocal, {
      kind: "create",
      nodeId: node.id,
      parentId: node.parentId,
      text: node.text,
    });
  }
  const action = recognizeDisconnectedMove([op], [original]);
  if (action)
    return saveDisconnectedEdit(node, {}, since, publishLocal, action);
}
export function resyncNodes(): void {
  resyncFn?.();
}

// Another tab can finish replay or discard a refusal. Only this collection
// knows which locally published rows still lack an authoritative echo.
const localRows = new Map<string, Node>();
// Read the live sync adapter's base, never an optimistic row, a PATCH
// acknowledgement over an older frame, or the disposable offline shell.
let serverRows: ReadonlyMap<string, Node> | undefined;
type DeviceQueue = Effect.Success<ReturnType<typeof localTextQueueFor>>;
type DeviceCopy = NonNullable<
  Effect.Success<ReturnType<DeviceQueue["readCopy"]>>
>;
let applyDevice: ((copy: DeviceCopy, rewound: boolean) => boolean) | undefined;
export const recoverySync = {
  refresh: resyncNodes,
  waitForSeq: waitForSeqStrictE,
  hasLocalRows: () => localRows.size > 0,
  applyDevice: (copy: DeviceCopy, rewound: boolean) =>
    applyDevice?.(copy, rewound),
  serverNode: (id: string) => serverRows?.get(id),
};

/**
 * The highest change-frame `seq` this client has applied (snapshot, resume, or
 * live change). A module-level mirror of the sync cursor so `waitForSeq` can be
 * awaited from outside the sync closure. Starts at 0 (nothing applied).
 */
let appliedSeq = 0;
export function getAppliedSeq(): number {
  return appliedSeq;
}

// TanStack DB replays active structural rows over completed field edits.
// An older indent can therefore put empty text back over a saved URL.
const structuralRows = new Map<Promise<unknown>, Set<string>>();
export function trackStructuralRows(
  ops: readonly ChangeOp[],
  settled: Promise<unknown>,
) {
  const ids = new Set<string>();
  for (const op of ops) if (op.op !== "delete") ids.add(op.value.id);
  structuralRows.set(settled, ids);
  const clear = () => structuralRows.delete(settled);
  void settled.then(clear, clear);
}

/** Silent: Undo explains the clear if the user reaches for it. */
function resetExternalHistory(): void {
  clearHistory(true);
}
type SeqWaiter = { seq: number; resolve: () => void; rewind: () => void };
const seqWaiters = new Set<SeqWaiter>();

/**
 * The last synced text per node, only while it came from this page. A peer's
 * edit must repaint even a focused row after a rejected save. The focused bullet
 * uses this to tell an echo-driven store change from a local one: while you are
 * typing, the contentEditable DOM is authoritative, so a store change whose text
 * equals the echo we just received is the network reflecting your own (possibly
 * stale or out-of-order) keystrokes back -- repainting it mid-type is exactly
 * what scrambles characters and jumps the caret. A LOCAL change (undo/redo, a
 * slash insert) carries a value that does NOT match the latest echo, so it still
 * repaints. See OutlineRow's store-sync effect.
 */
const echoedText = new Map<string, string>();
export function echoedTextFor(id: string): string | undefined {
  return echoedText.get(id);
}

/**
 * Field PATCHes from this tab that the server acknowledged but whose own echo
 * has not landed. Each field expires at its own sequence. TanStack DB
 * drops a completed direct update's overlay at the next sync commit, so the
 * synced row must already hold these values. Otherwise the echo of an older
 * keystroke shows the row from before them until the newer echo lands: `[]`
 * makes a task, then the checkbox blinks out a moment later.
 */
const ackedFields = new Map<
  string,
  Map<string, { seq: number; value: Node[keyof Node] }>
>();

/** A synced row with any newer acknowledged field changes on top. */
function withAckedFields(value: Node, seq: number): Node {
  const acked = ackedFields.get(value.id);
  if (!acked) return value;
  const merged = { ...value };
  for (const [key, field] of acked) {
    if (field.seq <= seq) acked.delete(key);
    else Object.assign(merged, { [key]: field.value });
  }
  if (!acked.size) ackedFields.delete(value.id);
  return merged;
}

/** Advance the applied cursor and release any waiters it satisfies. Monotonic:
 *  a lower/equal seq (a redundant frame) is ignored. Called wherever a LIVE
 *  frame is applied (live change, resume). Snapshots use `resetAppliedSeq`. */
function advanceAppliedSeq(seq: number): void {
  if (seq <= appliedSeq) return;
  resetAppliedSeq(seq);
}

/** A snapshot replaces the cursor, including a lower authoritative sequence.
 *  Only release writes covered by that snapshot: one captured before a later
 *  write committed cannot replace that write's optimistic state. */
function resetAppliedSeq(seq: number, rewound = seq < appliedSeq): void {
  appliedSeq = seq;
  for (const w of seqWaiters) {
    if (rewound || seq >= w.seq) {
      seqWaiters.delete(w);
      if (rewound) w.rewind();
      else w.resolve();
    }
  }
}

/**
 * Complete once this client has applied change-frame `seq` (the originator's own
 * echo, a resume gap, or a superseding snapshot all advance the cursor past it).
 * `runStructural` composes this onto its batch send (structural.ts) so a
 * structural transaction stays optimistic until its write echoes back — never
 * reverting to a pre-op state a fast follow-up edit could read (PLAN.md, P2).
 *
 * A missing echo triggers a fresh snapshot, not completion or rollback: the
 * write is already acknowledged, but the synced base may still be pre-write.
 * Retain the overlay until a frame covers its seq, retrying resync if needed.
 * Each timed wait unregisters on interruption, so recovery cannot leak waiters.
 */
export function waitForSeqE(
  seq: number,
  timeoutMs = 8000,
): Effect.Effect<void> {
  return waitForSeqStrictE(seq, timeoutMs, true).pipe(
    Effect.catchTag("TimeoutError", () =>
      Effect.sync(() => {
        logSyncDiagnostic({ event: "resync", reason: "echo-timeout" });
        resyncNodes();
      }).pipe(
        Effect.andThen(Effect.suspend(() => waitForSeqE(seq, timeoutMs))),
      ),
    ),
  );
}

/** Like waitForSeqE, but a missing echo is a failure. Calendar activation uses
 * this stricter barrier because publishing a preference before its migrated node
 * frame arrives would expose two calendar meanings in one tab. */
export function waitForSeqStrictE(
  seq: number,
  timeoutMs = 8000,
  releaseOnRestore = false,
): Effect.Effect<void, Cause.TimeoutError> {
  return Effect.callback<void, Cause.TimeoutError>((resume) => {
    if (appliedSeq >= seq) {
      resume(Effect.void);
      return;
    }
    const waiter: SeqWaiter = {
      seq,
      resolve: () => resume(Effect.void),
      rewind: () =>
        resume(
          releaseOnRestore
            ? Effect.void
            : Effect.fail(new Cause.TimeoutError("Outline restored")),
        ),
    };
    seqWaiters.add(waiter);
    return Effect.sync(() => {
      seqWaiters.delete(waiter);
    });
  }).pipe(Effect.timeout(Duration.millis(timeoutMs)));
}

/**
 * Heal a shattered sibling order.
 *
 * Order within a parent is a `prevSiblingId` linked list, rebuilt at read time
 * by buildTreeIndex (tree.ts). A write race (a structural move/insert relinking
 * pointers against a stale TreeIndex, or an optimistic edit reconciling with the
 * sync echo) can persist a broken chain: two siblings sharing one
 * `prevSiblingId` (a "fan"), or a pointer to a node that is no longer a sibling
 * (a "dangle"). buildTreeIndex tolerates that by appending the unreachable nodes
 * as orphans, BUT a contiguous orphan block can no longer be reordered -- both
 * keyboard moves and drag relink within the block without ever re-threading it
 * into the head chain, so every move is a silent no-op (and survives refresh,
 * since the broken pointers are persisted).
 *
 * The repair: adopt the exact order buildTreeIndex already renders as canonical,
 * and rewrite only the `prevSiblingId` pointers that disagree with it. Nothing
 * visibly reorders -- the orphaned nodes simply become movable again. It's
 * idempotent: clean data yields zero fixes, so it auto-corrects any future
 * corruption on the next snapshot and is a no-op forever after.
 *
 * Returns the minimal set of pointer corrections.
 */
export function siblingChainRepairs(
  nodes: Node[],
): Array<{ id: string; prevSiblingId: string | null }> {
  const index = buildTreeIndex(nodes);
  const fixes: Array<{ id: string; prevSiblingId: string | null }> = [];
  // childrenByParent holds ordered child *ids* now; map them back to the rows
  // chainDisagreements compares (the ids are canonical-order by construction).
  for (const ids of index.childrenByParent.values()) {
    const ordered = ids
      .map((id) => index.byId.get(id))
      .filter((n): n is Node => n != null);
    for (const d of chainDisagreements(ordered)) {
      fixes.push({ id: d.id, prevSiblingId: d.expectedPrev });
    }
  }
  return fixes;
}

/** Apply sibling-chain repairs as one optimistic transaction (so the Worker
 *  persists them in a single round trip and the socket echoes them back). Runs
 *  in a microtask, after the snapshot commit has settled, and never throws into
 *  the sync path. */
function healSiblingChains(nodes: Node[]): void {
  let fixes: ReturnType<typeof siblingChainRepairs>;
  try {
    fixes = siblingChainRepairs(nodes);
  } catch {
    return;
  }
  if (fixes.length === 0) return;
  queueMicrotask(() => {
    try {
      for (const fix of fixes) {
        nodesCollection.update(fix.id, (draft) => {
          draft.prevSiblingId = fix.prevSiblingId;
          draft.updatedAt = now();
        });
      }
    } catch {
      // A node may have been deleted between snapshot and microtask; a failed
      // heal is harmless -- the next snapshot retries.
    }
  });
}

/**
 * Rescue nodes stranded UNDER a mirror instance. A mirror windows its
 * SOURCE's children, so a node whose `parentId` points at a mirror instance
 * (`parent.mirrorOf != null`) is orphaned -- the render walk reads the source's
 * children, never the instance's, so the node is invisible (the "disappears on
 * Tab" bug, before keyboard indent learned to resolve the mirror boundary the
 * drag path already did). Repoint each such node at the true source, appended
 * after the source's current real children, so it reappears in every instance;
 * runs alongside `healSiblingChains` at snapshot load and persists the same way.
 *
 * Gated on the mirrors flag ON PURPOSE: with mirrors OFF, a node carrying
 * `mirrorOf` renders as a plain node with its OWN children, so a child parented
 * to it is legitimately placed and must NOT be moved. Early-returns on any
 * flag-off / mirror-free / orphan-free outline (the mirrorOf lookups all miss).
 */
function healMirrorOrphans(nodes: Node[]): void {
  if (!isMirrorsEnabled()) return;
  const byId = new Map<string, Node>();
  for (const n of nodes) byId.set(n.id, n);

  // Group orphans by their true source. `parent.mirrorOf` is already the true
  // source (mirror-of-mirror is flattened at creation), so there's
  // no chain to resolve here.
  const orphansBySource = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.parentId == null) continue;
    const source = byId.get(n.parentId)?.mirrorOf;
    // A broken mirror (source deleted) renders as a leaf, not a window -- repointing
    // the child at a missing id would persist a dangling parentId AND stop the node
    // matching this heal on the next snapshot. Leave it and heal once the source
    // (if ever) returns.
    if (!source || !byId.has(source)) continue;
    const list = orphansBySource.get(source);
    if (list) list.push(n.id);
    else orphansBySource.set(source, [n.id]);
  }
  if (orphansBySource.size === 0) return;

  // Thread each rescued run after the source's current LAST real child (its own
  // children hang off the source id, so the orphans -- bucketed under the mirror
  // instance id -- are excluded from this read). Keeps the orphans' snapshot
  // order among themselves.
  const index = buildTreeIndex(nodes);
  const fixes: {
    id: string;
    parentId: string;
    prevSiblingId: string | null;
  }[] = [];
  for (const [source, orphanIds] of orphansBySource) {
    const existing = childrenOf(index, source);
    let prev: string | null =
      existing.length > 0 ? existing[existing.length - 1]!.id : null;
    for (const id of orphanIds) {
      fixes.push({ id, parentId: source, prevSiblingId: prev });
      prev = id;
    }
  }

  queueMicrotask(() => {
    for (const fix of fixes) {
      try {
        nodesCollection.update(fix.id, (draft) => {
          draft.parentId = fix.parentId;
          draft.prevSiblingId = fix.prevSiblingId;
          draft.updatedAt = now();
        });
      } catch {
        // A node may have been deleted between snapshot and microtask; harmless --
        // isolate per fix so one stale id doesn't abort the rest. Next snapshot retries.
      }
    }
  });
}

/**
 * Backfill nullable-required fields added after some rows were persisted (`mirrorOf`, node `origin`, and `kind`). The per-user DO adds
 * each column with a NULL default in its migrator, so a healthy DO always sends
 * them; this guards the brief pre-migration window and any mock/snapshot that
 * predates the field (e.g. the e2e Worker mock). Done inline rather than via the
 * post-commit sibling-chain heal because the value must be present BEFORE the
 * schema-typed collection write (every one is required, no default),
 * and it allocates a new object only when something is actually absent (the
 * never-taken branch once every DO has migrated). */
function withNodeDefaults(n: Node): Node {
  // The wire/DO type says these are always present, so read them through a loose
  // cast: a row persisted before a field existed (or the e2e mock) may omit it
  // at runtime even though the type can't express that.
  // SAFETY: a row persisted before a field existed, or the e2e mock, may omit it at runtime even though the Node type cannot express that.
  const loose = n as {
    mirrorOf?: unknown;
    origin?: unknown;
    kind?: unknown;
    locked?: unknown;
  };
  if (
    loose.mirrorOf !== undefined &&
    loose.origin !== undefined &&
    loose.kind !== undefined &&
    loose.locked !== undefined
  ) {
    return n;
  }
  return {
    ...n,
    mirrorOf: loose.mirrorOf === undefined ? null : n.mirrorOf,
    origin: loose.origin === undefined ? null : n.origin,
    kind: loose.kind === undefined ? null : n.kind,
    locked: loose.locked === undefined ? false : n.locked,
  };
}

export const nodesCollection = createCollection({
  id: "nodes",
  getKey: (node: Node) => node.id,
  schema: Schema.toStandardSchemaV1(nodeSchema),
  sync: {
    // Updates carry only changed fields (a PATCH) OR a full row (an upsert);
    // partial merges both correctly.
    rowUpdateMode: "partial",
    sync: ({ begin, write, commit: commitSync, markReady, truncate }) => {
      // SPA / no-SSR: never open a socket during the `/` prerender. Mark ready so
      // any defensive server-side read resolves empty instead of hanging.
      if (!hasWindow()) {
        markReady();
        return () => {};
      }

      // A persisting mutation can be waiting for this very echo. Waiting for
      // row visibility here would deadlock it. Cleanup cancels deferred rows.
      function commit() {
        const receipt = commitSync();
        if (receipt !== true)
          receipt.catch((error) => {
            if (!(error instanceof Error && error.name === "AbortError"))
              reportError(error);
          });
      }
      let ready = false;
      const ensureReady = () => {
        if (ready) return;
        ready = true;
        markReady();
        // Release the shell's loading spinner (module signal, see markSyncReady).
        markSyncReady();
      };
      // Compare snapshots with acknowledged server state, not optimistic rows:
      // an unchanged resync can arrive while a local write is still pending.
      const syncedNodes = new Map<string, Node>();
      // Retire the optimistic overlay without advancing the server cursor.
      publishLocal = (nodes, insertedId, since) => {
        if (since !== appliedSeq) return;
        if (
          nodes.some((node) =>
            node.id === insertedId
              ? syncedNodes.has(node.id)
              : !syncedNodes.has(node.id) && !localRows.has(node.id),
          )
        )
          return;
        begin();
        for (const node of nodes) {
          const insert = node.id === insertedId;
          localRows.set(node.id, node);
          write({ type: insert ? "insert" : "update", value: node });
        }
        commit();
      };
      if (offlineUser) {
        // A refreshed copy replaces the local projection in one transaction.
        // Don't advance the base of a subsequent edit past a deferred change.
        applyDevice = ({ nodes, deleted, cursor, full }, rewound) => {
          const previous = (id: string) =>
            localRows.get(id) ?? syncedNodes.get(id);
          // A refused local edit can have no corresponding server change.
          // In that case restore the base, including removing new bullets.
          for (const id of localRows.keys()) {
            if (nodes.has(id) || deleted.has(id)) continue;
            const base = !full && syncedNodes.get(id);
            if (base) nodes.set(id, base);
            else deleted.add(id);
          }
          if (full) {
            for (const id of syncedNodes.keys())
              if (!nodes.has(id)) deleted.add(id);
          }
          const focused = document.activeElement;
          if (focused instanceof HTMLElement && focused.dataset.historyNodeId) {
            const protectedIds = new Set([focused.dataset.historyNodeId]);
            const instance =
              focused.closest<HTMLElement>("li[data-node-id]")?.dataset.nodeId;
            if (instance) protectedIds.add(instance);
            // Virtualized rows are siblings in the DOM. Walk the visible
            // tree, including both the mirror instance and its source.
            for (const id of protectedIds) {
              const before = previous(id);
              if (before?.parentId) protectedIds.add(before.parentId);
              if (!rewound && !nodes.has(id) && !deleted.has(id)) continue;
              const after = nodes.get(id);
              if (
                !before ||
                !after ||
                rewound ||
                before.parentId !== after.parentId ||
                before.locked !== after.locked ||
                before.collapsed !== after.collapsed ||
                before.mirrorOf !== after.mirrorOf ||
                before.completed !== after.completed ||
                (id === focused.dataset.historyNodeId &&
                  before.text !== after.text)
              )
                return false;
            }
          }
          const changed = [...nodes.values()].filter(
            (node) => !Equal.equals(previous(node.id), node),
          );
          const removed = [...deleted].filter((id) => previous(id));
          if (
            rewound ||
            removed.length ||
            changed.some((node) => {
              const old = previous(node.id);
              return !old || !sameAuthoring(old, node);
            })
          )
            resetExternalHistory();
          if (changed.length || removed.length) {
            begin();
            for (const key of removed) write({ type: "delete", key });
            for (const value of changed)
              write({
                type: previous(value.id) ? "update" : "insert",
                value,
              });
            commit();
          }
          for (const id of removed) syncedNodes.delete(id);
          for (const node of nodes.values()) syncedNodes.set(node.id, node);
          localRows.clear();
          resetAppliedSeq(cursor.seq, rewound);
          return true;
        };
        const local = appRuntime.runFork(
          reopenOfflineEditor(offlineUser).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((snapshot) => {
              if (!snapshot) {
                initialError = new Error("Reconnect to load your outline");
              } else {
                begin();
                for (const value of snapshot.nodes) {
                  write({ type: "insert", value });
                  syncedNodes.set(value.id, value);
                }
                commit();
                resetAppliedSeq(snapshot.seq);
              }
              ensureReady();
            }),
          ),
        );
        return () => {
          applyDevice = undefined;
          publishLocal = undefined;
          localRows.clear();
          appRuntime.runFork(Fiber.interrupt(local));
        };
      }
      serverRows = syncedNodes;
      // A pending edit can defer collection metadata past the next frame.
      // Validate and resume from the frames we've accepted, never a PATCH
      // acknowledgement. A fresh session needs its own snapshot, even at 0.
      let hasSnapshot = false;
      const getCursor = () => (hasSnapshot ? appliedSeq : null);
      const applyOps = (
        ops: readonly ChangeOp[],
        seq: number,
        clientId?: string,
      ): void => {
        const fromThisPage = clientId === getWriteClientId();
        if (
          (!fromThisPage || localRows.size > 0) &&
          ops.some((op) => {
            if (op.op === "delete")
              return (
                localRows.has(op.key) ||
                (!fromThisPage && syncedNodes.has(op.key))
              );
            // Even a metadata-only frame can replace text that a later Undo
            // captured offline. Never let Undo resubmit the displaced text.
            const local = localRows.get(op.value.id);
            const value = withNodeDefaults(op.value);
            if (local && !sameAuthoring(local, value)) return true;
            if (fromThisPage) return false;
            const previous = syncedNodes.get(op.value.id);
            return !previous || !sameAuthoring(previous, value);
          })
        )
          resetExternalHistory();
        begin();
        for (const op of ops) {
          if (op.op === "delete") {
            write({ type: "delete", key: op.key });
            localRows.delete(op.key);
            echoedText.delete(op.key);
            syncedNodes.delete(op.key);
            ackedFields.delete(op.key);
          } else {
            const value = withNodeDefaults(op.value);
            write({
              type: localRows.delete(value.id) ? "update" : op.op,
              value: withAckedFields(value, seq),
            });
            syncedNodes.set(value.id, value);
            if (fromThisPage) echoedText.set(value.id, value.text);
            else echoedText.delete(value.id);
          }
        }
        commit();
        // Release any runStructural transaction awaiting its own echo (P2).
        advanceAppliedSeq(seq);
      };

      // The server committed these fields at `seq`; hold them in the synced row
      // until that seq echoes, so an older echo cannot roll them back on screen.
      setFieldAckListener((updates, seq) => {
        if (seq <= appliedSeq) return;
        begin();
        for (const { id, changes } of updates) {
          // The PATCH reply can beat the new bullet's empty insert echo.
          // Remember the fields now, even if there's no synced row to update.
          const fields = ackedFields.get(id) ?? new Map();
          for (const [key, value] of Object.entries(changes))
            fields.set(key, { seq, value });
          ackedFields.set(id, fields);
          const synced = syncedNodes.get(id);
          if (synced)
            write({
              type: "update",
              value: withAckedFields(synced, appliedSeq),
            });
        }
        commit();
      });

      // Apply one decoded server frame. Unchanged from the old onMessage body —
      // it just runs on the sync fiber now (driven by Stream.runForEach below).
      const applyMessage = (msg: ServerMessage): void => {
        const cursor = getCursor();
        if (msg.type === "change" && cursor !== null && msg.seq <= cursor)
          return;
        // Validate coverage before publishing either nodes or calendar state.
        // A later delta is not evidence that a missing earlier write arrived.
        if (
          (msg.type === "change" &&
            (cursor === null || msg.seq !== cursor + 1)) ||
          (msg.type === "resume" &&
            (replacingDeviceTimeline(msg.timeline) ||
              msg.changes.some(
                (frame, index) =>
                  cursor === null || frame.seq !== cursor + index + 1,
              )))
        ) {
          logSyncDiagnostic({ event: "resync", reason: "sequence-gap" });
          resyncNodes();
          return;
        }
        // Both handshake frames carry the Worker's version; a mismatch means this
        // tab's bundle is stale and offers a reload. Live `change`
        // frames don't carry it -- a reconnect is when the deploy gap appears.
        if (msg.type !== "change") noteServerVersion(msg.serverVersion);
        // Calendar preference/index state is committed with the node frame.
        // Publish it first so date semantics and mappings cross the boundary
        // before migrated nodes become visible to render and event handlers.
        if (msg.calendar) publishCalendarSync(msg.calendar);
        publishSourceLinks(msg);
        if (msg.type === "snapshot") {
          const rewound =
            msg.seq < appliedSeq ||
            (cursor !== null && replacingDeviceTimeline(msg.timeline));
          if (rewound) {
            rewindWrites(msg.seq);
            ackedFields.clear();
          }
          // The server knows which page committed each change, even if its
          // HTTP reply is still in flight. Older servers only supply rows.
          if (
            !ready ||
            rewound ||
            localRows.size > 0 ||
            (msg.historyFloor !== undefined
              ? appliedSeq < msg.historyFloor
              : msg.nodes.length !== syncedNodes.size ||
                msg.nodes.some((node) => {
                  const previous = syncedNodes.get(node.id);
                  return (
                    !previous ||
                    !sameAuthoring(previous, withNodeDefaults(node))
                  );
                }))
          )
            resetExternalHistory();
          // Replace the whole collection: truncate, then write the full set.
          // Idempotent on first connect and on a resync past the changelog window.
          begin();
          truncate();
          localRows.clear();
          syncedNodes.clear();
          // A peer can restore the text of a much older local echo. It must
          // repaint the focused editor before the next keystroke.
          echoedText.clear();
          for (const node of msg.nodes) {
            const value = withNodeDefaults(node);
            write({ type: "insert", value: withAckedFields(value, msg.seq) });
            syncedNodes.set(value.id, value);
          }
          // An older snapshot may predate the insert as well.
          for (const [id, fields] of ackedFields) {
            if (syncedNodes.has(id)) continue;
            for (const [key, field] of fields)
              if (field.seq <= msg.seq) fields.delete(key);
            if (!fields.size) ackedFields.delete(id);
          }
          commit();
          // Reset to this snapshot's cursor, releasing only writes it covers.
          // A newer acknowledged write may still be waiting for its own echo.
          resetAppliedSeq(msg.seq, rewound);
          hasSnapshot = true;
          initialError = null;
          ensureReady();
          logSyncDiagnostic({ event: "applied", mode: "snapshot" });
          // Self-heal any persisted sibling-chain corruption now that the full
          // outline is in hand (deferred so it writes outside this commit).
          // Copy: msg.nodes is a readonly wire array; the heal path wants Node[].
          healSiblingChains(msg.nodes.slice());
          // Rescue any node stranded under a mirror instance (boundary
          // gap). Queued AFTER the chain heal so its parentId+prevSiblingId write
          // wins on the rescued node if both touch it.
          healMirrorOrphans(msg.nodes.slice());
        } else if (msg.type === "resume") {
          // The gap since our cursor. Empty = already current; the cursor is
          // unchanged so there's nothing to write.
          for (const frame of msg.changes)
            applyOps(frame.ops, frame.seq, frame.clientId);
          initialError = null;
          ensureReady();
          logSyncDiagnostic({ event: "applied", mode: "resume" });
        } else {
          // A live change broadcast from this or another device.
          applyOps(msg.ops, msg.seq, msg.clientId);
        }
        noteDeviceChange(msg);
      };

      // Allocate the producer synchronously (state only, no services), so the
      // resync bridge is wired before sync() returns; then fork the consuming
      // fiber onto the app runtime. The fiber drains the event stream for the
      // session; the cleanup interrupts it, which closes the WebSocket via the
      // socket's scope finalizer.
      const { events, resync } = Effect.runSync(
        createSyncStream(Effect.sync(getCursor)),
      );
      resyncFn = () => {
        appRuntime.runFork(resync);
      };

      // Drain the event stream once. A throw inside `applyMessage` (schema drift,
      // a future wire change) surfaces here as a DIE — without supervision it
      // kills the consumer permanently while the socket still looks connected
      // (issue #234). `drainOnce` folding is otherwise unchanged from before.
      const drainOnce = Stream.runForEach(events, (event: SyncEvent) =>
        Effect.sync(() => {
          if (event._tag === "InitialError") {
            initialError = event.error;
            ensureReady();
          } else if (event._tag === "Disconnected") {
            noteDeviceDisconnect();
          } else {
            applyMessage(event.message);
          }
        }),
      );

      // Supervise the drain inside ONE outer fiber so cleanup's interrupt still
      // tears everything down (the socket's scope finalizer closes the WS). On a
      // genuine defect we log the cause and re-establish (a fresh snapshot heals a
      // transient one-frame glitch) up to a bounded budget; when it exhausts we
      // flip a visible "reload" notice instead of dying silently. The policy —
      // and crucially the interrupt-vs-fault split, so an intentional teardown is
      // NOT treated as a failure — lives in `decideSyncRecovery`.
      //
      // The budget is a STREAK, not a lifetime count: `lastFailureAt` lives here
      // (the impure wiring layer; the policy stays clock-free) and `nextStreak`
      // resets the count when a failure lands long after the previous one — a
      // tab open for days must not flip the give-up toast on its 4th ever
      // transient glitch when each recovery held.
      let lastFailureAt: number | null = null;
      const superviseDrain = (
        recoveriesUsed: number,
      ): Effect.Effect<void, never, Socket.WebSocketConstructor> =>
        drainOnce.pipe(
          Effect.catchCause((cause) => {
            const failedAt = Date.now();
            const streak = nextStreak(lastFailureAt, failedAt, recoveriesUsed);
            lastFailureAt = failedAt;
            const decision = decideSyncRecovery(cause, streak);
            switch (decision._tag) {
              case "Stop":
                // Intentional interrupt (cleanup / account switch). Re-raise the
                // cause so the fiber terminates as interrupted rather than
                // swallowing it — no recovery, no toast.
                return Effect.failCause(cause);
              case "GiveUp":
                console.error(
                  "[sync] consumer fiber gave up after retries",
                  Cause.pretty(cause),
                );
                return Effect.sync(notifySyncInterrupted);
              case "Reestablish":
                console.error(
                  "[sync] consumer fiber failed; re-establishing",
                  Cause.pretty(cause),
                );
                // Force the next connection to ignore the cursor (fresh snapshot),
                // back off, then re-open the stream on the SAME fiber.
                return resync.pipe(
                  Effect.andThen(Effect.sleep(decision.delay)),
                  Effect.andThen(
                    Effect.suspend(() => superviseDrain(streak + 1)),
                  ),
                );
            }
          }),
        );

      const fiber = appRuntime.runFork(superviseDrain(0));

      return () => {
        resyncFn = null;
        publishLocal = undefined;
        serverRows = undefined;
        localRows.clear();
        setFieldAckListener(null);
        ackedFields.clear();
        appRuntime.runFork(Fiber.interrupt(fiber));
      };
    },
  },
  // Each handler THROWS on a failed write so TanStack DB rolls the optimistic
  // edit back; `persistOrNotify` surfaces that rollback to the user (#230) and
  // re-throws — the throw is load-bearing (swallowing it would drop the failure
  // AND the rollback). A no-op toast for the node-limit case, already toasted
  // upstream.
  onInsert: async ({ transaction }) => {
    // SAFETY: insert mutations on this collection always carry the full Node row that was inserted.
    const nodes = transaction.mutations.map((m) => m.modified as Node);
    await persistOrNotify(
      shouldQueueEdit()
        ? Promise.reject(new OfflineActionUnavailable())
        : createNodes(nodes),
    );
    return { refetch: false };
  },
  onUpdate: async ({ transaction }) => {
    const [mutation] = transaction.mutations;
    if (publishLocal && mutation && transaction.mutations.length === 1) {
      const saved = saveDisconnectedEdit(
        mutation.original,
        mutation.changes,
        appliedSeq,
        publishLocal,
      );
      if (saved) {
        await persistOrNotify(saved);
        return { refetch: false };
      }
    }
    // Never send an unsupported edit around a pending offline predecessor.
    if (shouldQueueEdit()) {
      const account = offlineDraftAccount();
      const textChanged = transaction.mutations.some(
        ({ original, changes }) =>
          changes.text !== undefined && changes.text !== original.text,
      );
      if (account && textChanged)
        await navigator.locks.request(
          `dotflowy-recovery:${account}`,
          { mode: "shared", ifAvailable: true },
          (lock) => {
            if (!lock || offlineDraftAccount() !== account) return;
            for (const { original, changes } of transaction.mutations)
              if (changes.text !== undefined && changes.text !== original.text)
                keepDraft(original.id, changes.text, original.text);
          },
        );
      return persistOrNotify(
        Promise.reject(
          textChanged
            ? new Error("Offline update unavailable")
            : new OfflineActionUnavailable(),
        ),
      );
    }
    // Capture only earlier batches touching these rows. Hold the optimistic
    // edit outside the send queue, never waiting for the PATCH's own echo.
    const earlier = [...structuralRows].flatMap(([settled, ids]) =>
      transaction.mutations.some((m) => ids.has(m.modified.id))
        ? [settled]
        : [],
    );
    // SAFETY: update mutations on this collection only change Node fields, and keys are node ids (getKey: node.id).
    await persistOrNotify(
      updateNodes(
        transaction.mutations.map((m) => ({
          id: m.key as string,
          changes: m.changes as Partial<Node>,
          expectedText: "text" in m.changes ? m.original.text : undefined,
        })),
        appliedSeq,
      ),
    );
    // Keystrokes on either side of an insert echo can share one PATCH.
    // Awaiting an already settled insert lets the later keystroke finish
    // first and briefly repaints the focused editor with the older prefix.
    if (earlier.some((batch) => structuralRows.has(batch)))
      await Promise.allSettled(earlier);
    return { refetch: false };
  },
  onDelete: async ({ transaction }) => {
    // SAFETY: delete mutation keys are node ids (getKey: node.id).
    const ids = transaction.mutations.map((m) => m.key as string);
    await persistOrNotify(
      shouldQueueEdit()
        ? Promise.reject(new OfflineActionUnavailable())
        : deleteNodes(ids),
    );
    return { refetch: false };
  },
});
