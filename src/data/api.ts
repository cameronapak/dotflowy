import { Effect, Latch } from "effect";

import type { ChangeOp } from "./realtime";
import type { Node } from "./schema";

import {
  createNodesE,
  deleteNodesE,
  type FieldUpdate,
  type NodesError,
  NodesFetch,
  NodesResponseError,
  runPromise,
  sendBatchE,
  updateNodesE,
} from "./nodes-client-effect";
import { keepDraft } from "./save-failure";

/**
 * Throw-based client for the /api/nodes Worker (which routes to the user's
 * Durable Object). Same-origin, so the Better Auth session cookie rides along
 * automatically. The collection's mutation handlers (collection.ts) call
 * create/update/delete on the write path; the initial snapshot + live reads now
 * arrive over the sync socket (realtime.ts), not a GET here. See
 * docs/adr/0008-sync-via-a-per-user-durable-object.md.
 *
 * These are thin SHELLS over the Effect transport core in nodes-client-effect.ts
 * (the outline twin of kv-api.ts over kv-client-effect.ts): each runs the
 * matching Effect program through `runPromise`, so every outline write inherits
 * the core's retry, 8s timeout, typed errors, and `{ seq }` envelope validation.
 * They keep THROWING on failure on purpose — TanStack DB mutation handlers
 * signal failure by throwing (a throw triggers optimistic rollback), so the
 * throw is now Effect-backed, not a hand-rolled bare fetch.
 * See docs/adr/0021-effect-first-one-schema-language.md.
 *
 * STRUCTURAL writes (insert/delete a bullet — anything that relinks the sibling
 * chain) go through `persistBatchE` instead: one request carrying every op, so
 * the DO commits them as one atomic frame. The per-type create/update/delete
 * helpers below stay for FIELD edits (text, completed, …) and the first-run
 * seed. See structural.ts and PLAN.md.
 *
 * Field generations and structural writes share one ordered send lane. A
 * structural submission seals the open generation, so fields from opposite
 * sides of a split cannot coalesce or overtake the split on the wire.
 */

/** One ordered lane per outline. Bind the transport here because field flushes
 * run in their own fibers, outside the structural caller's Effect context. */
export function createWriteQueue(fetch?: typeof NodesFetch.Service) {
  let writeTail = Latch.makeUnsafe(true);

  let pendingWrites = 0;
  let acknowledgedSeq = 0;
  let timeline = 0;
  const drained = Latch.makeUnsafe(true);
  let failures = 0;

  function rewindWrites(seq: number) {
    timeline++;
    acknowledgedSeq = seq;
    currentGen = null;
  }

  // A restore can happen while queued or after the server commits but before
  // HTTP returns. Neither case may install a receipt from the discarded future.
  function onTimeline(
    submitted: number,
    request: Effect.Effect<{ seq: number }, NodesError>,
  ) {
    const check = Effect.suspend(() =>
      submitted === timeline
        ? Effect.void
        : Effect.fail(new NodesResponseError({ status: 409 })),
    );
    return check.pipe(
      Effect.andThen(request),
      Effect.tap(() => check),
      Effect.tap(({ seq }) =>
        Effect.sync(() => {
          acknowledgedSeq = Math.max(acknowledgedSeq, seq);
        }),
      ),
    );
  }

  function trackWrite<A>(
    effect: Effect.Effect<A, NodesError>,
  ): Effect.Effect<A, NodesError> {
    return Effect.suspend(() => {
      pendingWrites++;
      drained.closeUnsafe();
      return effect.pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            failures++;
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            pendingWrites--;
            if (pendingWrites === 0) drained.openUnsafe();
          }),
        ),
      );
    });
  }

  /** Reserve send order before yielding. Only the HTTP request owns the slot,
   * never its WebSocket echo. Each caller keeps its own failure result. */
  function enqueueWrite<A>(
    effect: Effect.Effect<A, NodesError>,
    closesFields = true,
  ): Effect.Effect<A, NodesError> {
    const request = fetch
      ? Effect.provideService(effect, NodesFetch, fetch)
      : effect;
    return trackWrite(
      Effect.uninterruptibleMask((restore) =>
        Effect.suspend(() => {
          if (closesFields) currentGen = null;
          const previous = writeTail;
          const finished = Latch.makeUnsafe(false);
          writeTail = finished;
          // A canceled queued caller must not release its successor before its
          // predecessor finishes. The request itself remains interruptible.
          return previous.await.pipe(
            Effect.andThen(restore(request)),
            Effect.ensuring(Effect.sync(() => finished.openUnsafe())),
          );
        }),
      ),
    );
  }

  /** Replay waits for older writes before planning against the authoritative cursor. */
  const waitForPendingWritesE = Effect.gen(function* () {
    // Let collection mutationFns armed in this tick enter their send lanes.
    yield* Effect.yieldNow;
    yield* drained.await;
    return acknowledgedSeq;
  });

  function waitForPendingWrites(): Promise<number> {
    return runPromise(waitForPendingWritesE);
  }

  // For optional follow-ups only. A concurrent failure can suppress a tip
  // completion, but a rolled-back command must never earn one.
  async function writesSucceeded() {
    const before = failures;
    const submitted = timeline;
    await waitForPendingWrites();
    return before === failures && submitted === timeline;
  }

  /**
   * Persist a structural mutation as one atomic batch — the Effect core. The DO
   * applies every op and commits a SINGLE change frame, returning its sequence
   * number. The send lane serializes field and structural writes in submission
   * order, releasing on the HTTP response, not the echo. Exposed in
   * Effect shape so `runStructural` can compose the P2 echo-wait (`waitForSeqE`)
   * onto it as ONE program (structural.ts), bridged once at the mutationFn seam.
   */
  const persistBatchE = (
    ops: ChangeOp[],
    expectedSeq?: number,
    baseSeq?: number,
  ): Effect.Effect<{ seq: number }, NodesError> =>
    enqueueWrite(onTimeline(timeline, sendBatchE(ops, expectedSeq, baseSeq)));

  const createNodes = (nodes: Node[]): Promise<void> =>
    runPromise(enqueueWrite(createNodesE(nodes)));

  // --- Field-edit PATCH: serialize + coalesce ---------------------------------
  //
  // FIELD edits (text, completed, collapsed, isTask, bookmark) each open their own
  // optimistic transaction -> onUpdate -> updateNodes. Sending one PATCH per call
  // has two costs on the per-keystroke text path:
  //
  //   1) Races. Nothing pins independent fetches to call order (HTTP/2 muxing,
  //      Worker dispatch), so PATCH("ab") can reach the DO AFTER PATCH("abc").
  //      Last-writer-wins then persists the stale "ab" and broadcasts it as the
  //      newest seq -- the echo overwrites the live row with older text and the
  //      "c" is lost (and survives refresh). The field-edit twin of the structural
  //      fan that `persistBatchE` serializes away.
  //   2) Cost. One Worker + Durable Object invocation (a SQL write + a broadcast)
  //      PER CHARACTER. A 40-character bullet billed 40 round trips.
  //
  // The fix is an ordered send lane plus coalescing into GENERATIONS. A
  // generation is a pending field-merge map (field-wise last-write-wins -- correct
  // because a PATCH carries only changed columns) plus ONE shared promise. While a
  // request is in flight, later field edits MERGE into the open generation until
  // it drains or a structural submission seals it. The next generation drains
  // everything accumulated as ONE ordered PATCH. Structural fences prevent a
  // pre-split field value from overwriting a later split, or a newly created
  // node's text PATCH from arriving before its insertion.
  //
  // Shared-fate (the ADR 0010 invariant): every caller that merges into a
  // generation returns that generation's SINGLE `runPromise(flush)` promise, so if
  // the flush fails they ALL reject together -> all roll back. The naive
  // one-fiber-per-call port breaks this (only the draining fiber would learn of the
  // failure); the shared promise is what preserves it.
  //
  // This deliberately does NOT await the echo (the text path must stay snappy,
  // per docs/adr/0010-field-edits-serialize-coalesce-ignore-echoes.md); the overlay still drops on the PATCH ack. The
  // companion client guard (the focused bullet ignores echo-driven repaints, see
  // collection.ts `echoedText` + OutlineRow) keeps that ack/echo gap from ever
  // touching the DOM you're typing into.
  //
  // See .scratch/effect-tightening issue 02 for the timing proof (why the merge
  // must precede arming the flush, and why `yieldNow` buys exact same-tick parity).

  interface FieldGen {
    since: number;
    /** Field-wise last-write-wins merge accumulated for this generation. */
    pending: Map<string, FieldUpdate>;
    /** The one promise every caller of this generation shares (shared-fate). */
    promise: Promise<void>;
  }

  let currentGen: FieldGen | null = null;

  type FieldAckListener = (
    updates: { id: string; changes: Partial<Node> }[],
    seq: number,
  ) => void;
  let onFieldAck: FieldAckListener | null = null;

  /** The collection folds each acknowledged field PATCH into its synced rows
   *  until that PATCH echoes (collection.ts `ackedFields`, ADR 0010). */
  function setFieldAckListener(listener: FieldAckListener | null): void {
    onFieldAck = listener;
  }

  /**
   * Arm a generation's flush: reserve our place, then drain everything
   * that coalesced and PATCH it as one request. `yieldNow` defers the drain past
   * the current synchronous tick so same-tick callers all merge into this
   * generation first, without letting a later structural write overtake it.
   */
  function startFieldFlush(gen: FieldGen): Promise<void> {
    const submitted = timeline;
    const flush = Effect.flatMap(Effect.yieldNow, () =>
      Effect.suspend(() => {
        // An older fenced generation must not detach a newer open generation.
        if (currentGen === gen) currentGen = null;
        if (gen.pending.size === 0) return Effect.void;
        const updates = [...gen.pending.values()];
        return onTimeline(
          submitted,
          updateNodesE(updates, Math.max(gen.since, acknowledgedSeq)),
        ).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              for (const { id, changes, expectedText } of updates) {
                if (changes.text && changes.text !== expectedText)
                  keepDraft(id, changes.text, expectedText);
              }
            }),
          ),
          Effect.tap(({ seq }) =>
            Effect.sync(() => {
              onFieldAck?.(updates, seq);
            }),
          ),
          Effect.asVoid,
        );
      }),
    );
    return runPromise(enqueueWrite(flush, false));
  }

  function updateNodes(updates: FieldUpdate[], since = 0): Promise<void> {
    // Join the open generation, or open one. Assign `currentGen` and merge BEFORE
    // arming the flush, so its reservation follows this field submission and the
    // eventual drain includes this caller's changes.
    let gen = currentGen;
    const fresh = !gen;
    if (!gen) {
      gen = { since, pending: new Map(), promise: Promise.resolve() };
      currentGen = gen;
    }
    for (const u of updates) {
      const prev = gen.pending.get(u.id);
      // Only the first text edit's starting value exists on the server.
      gen.pending.set(u.id, {
        id: u.id,
        expectedText: prev?.expectedText ?? u.expectedText,
        changes: { ...prev?.changes, ...u.changes },
      });
    }
    if (fresh) gen.promise = startFieldFlush(gen);
    return gen.promise;
  }

  const deleteNodes = (ids: string[]): Promise<void> =>
    runPromise(enqueueWrite(deleteNodesE(ids)));

  return {
    createNodes,
    updateNodes,
    deleteNodes,
    persistBatchE,
    rewindWrites,
    setFieldAckListener,
    writesSucceeded,
    waitForPendingWrites,
    waitForPendingWritesE,
  };
}

// Collection mutations, structural edits and history must share the same lane.
export const {
  createNodes,
  updateNodes,
  deleteNodes,
  persistBatchE,
  rewindWrites,
  setFieldAckListener,
  writesSucceeded,
  waitForPendingWrites,
  waitForPendingWritesE,
} = createWriteQueue();
