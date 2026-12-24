import { createTransaction, getActiveTransaction } from "@tanstack/react-db";
import { Effect } from "effect";
import { toast } from "sonner";

import type { ChangeOp } from "./realtime";
import type { Node } from "./schema";

import { openSettings } from "../components/settings-nav";
import { getWriteTimeline, persistBatchE } from "./api";
import {
  getAppliedSeq,
  nodesCollection,
  saveDisconnectedBatch,
  saveDisconnectedStructure,
  trackStructuralRows,
  waitForSeqE,
} from "./collection";
import { shouldQueueEdit } from "./editor-recovery";
import {
  NodesLimitError,
  NodesResponseError,
  runPromise,
} from "./nodes-client-effect";
import { notifySaveFailed, OfflineActionUnavailable } from "./save-failure";
import { chainDisagreements } from "./sibling-chain";
import { buildTreeIndex, childrenOf } from "./tree";

/**
 * Send one structural batch and hold until its echo — the shared mutationFn body
 * for every structural path below. On the free-tier node ceiling (#170) it
 * surfaces one upgrade toast, then RE-THROWS so the batch still rolls back
 * (the optimistic insert reverts, so the outline never visibly grows past cap).
 * A fixed toast `id` de-dupes a burst of blocked inserts into one notice.
 */
async function persistStructuralBatch(
  ops: ChangeOp[],
  settled: Promise<unknown>,
  baseSeq: number,
  expectedSeq?: number,
  expectedAccount?: string,
): Promise<void> {
  if (shouldQueueEdit()) throw new OfflineActionUnavailable();
  trackStructuralRows(ops, settled);
  try {
    await runPromise(
      persistBatchE(ops, expectedSeq, baseSeq, expectedAccount).pipe(
        Effect.flatMap(({ seq }) => waitForSeqE(seq)),
      ),
    );
  } catch (err) {
    if (err instanceof NodesLimitError) {
      toast.error(
        `Free plan limit reached (${err.limit.toLocaleString()} bullets)`,
        {
          id: "node-limit",
          description:
            "Upgrade to Pro to keep adding. Your existing outline stays fully editable.",
          // SPA-navigate to /settings' plan & billing (never a hard reload,
          // which would tear down the data layer to change routes). No-op until
          // the SettingsNavRegistrar mounts (it always is, in __root).
          action: {
            label: "Upgrade",
            onClick: () => openSettings(),
          },
        },
      );
    }
    throw err;
  }
}

/**
 * The single choke point for STRUCTURAL outline edits — any mutation that
 * relinks the `prevSiblingId` sibling chain (insert/delete a bullet, move,
 * indent/outdent, reparent, undo/redo restore). Wrapping such an edit gives it
 * two guarantees the per-type collection handlers can't (PLAN.md):
 *
 *  - **P1 (atomic):** every `nodesCollection.insert/update/delete` the body runs
 *    joins ONE transaction whose `mutationFn` ships them as a single
 *    `persistBatchE` request → one DO frame → one broadcast. An insert-and-repoint
 *    can no longer tear into a POST + a PATCH that land (or fail) separately.
 *  - **P2 (hold-until-echo):** the transaction doesn't resolve until its own
 *    change frame echoes back (`waitForSeq`). Because TanStack DB holds optimistic
 *    state until the handler resolves — and a `createTransaction` op, unlike a
 *    direct `collection.update`, is dropped on completion unless its echo has
 *    landed — this keeps the readable state from ever reverting to pre-op while
 *    the write is in flight, so a fast follow-up edit always computes against a
 *    state that includes the prior one.
 *
 * `body` runs SYNCHRONOUSLY inside `tx.mutate`, so its return value (e.g. a new
 * node id to focus) is available immediately; persistence happens async after.
 *
 * FIELD edits (text, completed, collapsed, isTask, bookmark) deliberately do NOT
 * route through here: each is a single-node, single-field PATCH that is already
 * one atomic frame, and the per-keystroke text path must not await an echo.
 */
export function runStructural<T>(body: () => T): T {
  const { result, persisted } = runStructuralTracked(body);
  // Nobody awaits the outcome here — a failed batch already rolls the
  // transaction back — but the edit vanishing silently is the #230 bug. Surface
  // the rollback with the shared save-failure toast (which skips the node-limit
  // case, already toasted by persistStructuralBatch, to avoid a double notice).
  // This also marks the derived promise handled, so an offline structural write
  // never trips an unhandled-rejection report.
  persisted.catch(notifySaveFailed);
  return result;
}

/**
 * `runStructural`, plus a `persisted` promise that settles when the batch's
 * echo has landed (resolves) or the send failed and the optimistic overlay
 * rolled back (rejects). For flows that must REPORT the outcome — the OPML
 * import dialog awaits it to flip from "importing" to success/failure (any fault means "nothing was imported"). Same single-batch guarantees
 * as `runStructural`; this only exposes the transaction's own completion.
 */
/** A structural run's outcome: the body's value plus its persistence promise. */
export interface StructuralRun<T> {
  result: T;
  persisted: Promise<void>;
}

export function runStructuralTracked<T>(
  body: () => T,
  expectedSeq?: number,
  expectedAccount?: string,
): StructuralRun<T> {
  // Nesting guard: a compound flow (e.g. the daily get-or-create, which creates
  // a container then a day) may call runStructural while already inside one.
  // Join the outer transaction so the whole flow is ONE frame; never open a
  // second (which would re-tear the very thing we're fixing). The outer
  // transaction owns persistence, so there is nothing separate to track.
  // CONSTRAINT: this `persisted` resolves INSTANTLY (carries no durability
  // guarantee), so a persist-gated flow (e.g. daily #233's materializeNewDay,
  // which navigates only after `persisted`) must NEVER run nested.
  if (getActiveTransaction())
    return { result: body(), persisted: Promise.resolve() };

  let result!: T;
  const baseSeq = getAppliedSeq();
  const tx = createTransaction({
    mutationFn: async ({ transaction }) => {
      const ops = transaction.mutations.map(toChangeOp);
      // A captured-but-no-op command (e.g. indent at the top of a list) makes no
      // mutations; skip the network round-trip entirely.
      if (ops.length === 0) return;
      // A single insert or reparent has no follower rewrites, so its
      // destination is the tail. Never reinterpret a split or Undo this way.
      if (expectedSeq === undefined && ops.length === 1 && ops[0]) {
        const local = saveDisconnectedStructure(
          ops[0],
          transaction.mutations[0]?.original,
          baseSeq,
        );
        if (local) return local;
      } else if (
        expectedSeq === undefined &&
        (ops.length === 2 || ops.length === 3)
      ) {
        const local = saveDisconnectedBatch(
          ops,
          transaction.mutations.map((mutation) => mutation.original),
          baseSeq,
        );
        if (local) return local;
      }
      // P1 (atomic, ordered send) → P2 (hold optimistic until the
      // echo) as ONE Effect program, bridged once here at the async mutationFn
      // seam. waitForSeqE never fails, so the only rejection — which
      // rolls the transaction back — comes from the batch send (incl. the free
      // node-ceiling 403, which also toasts). A chunked >500-op batch replies
      // with its FINAL seq (worker/outline-do.ts), so the wait spans every frame.
      await persistStructuralBatch(
        ops,
        transaction.isPersisted.promise,
        baseSeq,
        expectedSeq,
        expectedAccount,
      );
    },
  });
  tx.mutate(() => {
    result = body();
  });
  if (import.meta.env.DEV) assertTouchedChainsClean(tx.mutations);
  return { result, persisted: tx.isPersisted.promise.then(() => undefined) };
}

/**
 * `runStructuralTracked` for a batch too large to apply in one synchronous
 * burst — the OPML import, where ~18k optimistic inserts lock the main thread
 * for seconds and the modal progress dialog freezes mid-paint (a "hang" to the
 * user). Applies `slices` as multiple `mutate` calls on ONE
 * manually-committed transaction, yielding before each slice so the browser
 * paints progress, then commits once. Call immediately after planning: even
 * the first paint must be guarded against a restore. The wire guarantees are
 * UNCHANGED from `runStructural`:
 * still one batch POST → one DO `applyBatch` → one echo-hold → one undo point.
 * Slicing is purely a main-thread scheduling concern, never a wire one.
 *
 * The returned promise settles like `runStructuralTracked`'s `persisted`:
 * resolves once the batch's echo has landed, rejects when anything failed —
 * a slice that throws (schema validation) rolls the whole transaction back
 * first, so failure always means "nothing was imported".
 */
export async function runStructuralSliced(
  slices: ReadonlyArray<() => void>,
  onProgress?: () => void,
  expectedSeq?: number,
): Promise<void> {
  // Nesting guard (same as runStructuralTracked): inside an ambient
  // transaction, apply synchronously — the outer transaction owns persistence,
  // and yielding mid-ambient-transaction would detach the later slices.
  if (getActiveTransaction()) {
    for (const slice of slices) slice();
    return;
  }
  // A restore can reuse baseSeq. The send lane only fences writes from
  // enqueue onward, so keep the plan on its original timeline until commit.
  const timeline = getWriteTimeline();
  const baseSeq = getAppliedSeq();
  const tx = createTransaction({
    autoCommit: false,
    mutationFn: async ({ transaction }) => {
      const ops = transaction.mutations.map(toChangeOp);
      if (ops.length === 0) return;
      await persistStructuralBatch(
        ops,
        transaction.isPersisted.promise,
        baseSeq,
        expectedSeq,
      );
    },
  });
  try {
    for (const slice of slices) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (timeline !== getWriteTimeline())
        throw new NodesResponseError({ status: 409 });
      tx.mutate(slice);
      onProgress?.();
    }
  } catch (error) {
    // Before the first mutation no collection observes rollback's rejected
    // receipt. The caller receives the original error below.
    void tx.isPersisted.promise.catch(() => {});
    tx.rollback();
    throw error;
  }
  if (import.meta.env.DEV) assertTouchedChainsClean(tx.mutations);
  await tx.commit();
}

/** A PendingMutation, narrowed to the fields the batch wire format needs. */
type MutationLike = { type: string; key: unknown; modified: unknown };

/** Map an optimistic mutation to the DO's wire op. Insert/update carry the full
 *  post-mutation node (an upsert); the DO recomputes insert-vs-update itself. */
function toChangeOp(m: MutationLike): ChangeOp {
  if (m.type === "delete") return { op: "delete", key: String(m.key) };
  // SAFETY: delete returned above and TanStack DB mutations are only insert/update/delete; insert and update carry the full post-mutation Node.
  return { op: m.type as "insert" | "update", value: m.modified as Node };
}

/**
 * Dev-only invariant tripwire: after a structural op applies optimistically,
 * assert the sibling chains under every parent it touched are total and acyclic
 * (the canonical order buildTreeIndex renders must equal the persisted
 * `prevSiblingId` chain). A mismatch means this op produced a fan/dangle —
 * exactly the corruption the cure exists to prevent — so surface it loudly and
 * located. Scoped to the touched parents so pre-existing corruption elsewhere
 * (repaired separately by healSiblingChains) doesn't cry wolf. Zero cost in prod.
 */
/** Type-guard predicate: a modified value usable as a full Node row. */
const isNodeLike = (mod: MutationLike["modified"]): mod is Node =>
  mod !== null && mod !== undefined && typeof mod === "object";

function assertTouchedChainsClean(mutations: readonly MutationLike[]): void {
  try {
    // SAFETY: nodesCollection is a Collection<Node, string>, so toArray is the live Node rows.
    const index = buildTreeIndex(nodesCollection.toArray as Node[]);
    const parents = new Set<string | null>();
    for (const m of mutations) {
      // SAFETY: insert/update modified values are full Node rows; the mod && typeof check guards before any field read.
      const mod = m.modified as Node | undefined;
      if (isNodeLike(mod)) parents.add(mod.parentId);
      const live = index.byId.get(String(m.key));
      if (live) parents.add(live.parentId);
    }
    for (const parentId of parents) {
      const [bad] = chainDisagreements(childrenOf(index, parentId));
      if (bad) {
        console.error(
          "[structural] sibling-chain invariant broken after a structural write",
          {
            parent: parentId,
            node: bad.id,
            expectedPrev: bad.expectedPrev,
            actualPrev: bad.actualPrev,
          },
        );
        return;
      }
    }
  } catch (err) {
    console.error("[structural] invariant check threw", err);
  }
}
