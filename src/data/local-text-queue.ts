import { Clock, Data, Effect, Result, Schema } from "effect";

import { actionTargets, planOfflineAction } from "../../worker/offline-action";
import { replayStoredTextE } from "./api";
import {
  NodesFetch,
  NodesResponseError,
  NodesTimeoutError,
  NodesTransportError,
  type sendStoredTextE,
} from "./nodes-client-effect";
import { outlineApi } from "./outline-api";
import { withRequestBudget } from "./request-policy";
import { buildTreeIndex } from "./tree";
import {
  ChangeFrameSchema,
  ChangeOpSchema,
  NodeSchema,
  OfflineActionSchema,
  OutlineSeqSchema,
  StoredReceiptSchema,
} from "./wire-schema";
import { getWriteClientId } from "./write-origin";

const UUID = Schema.String.check(Schema.isUUID());
const MAX_EDITS = 128;
const Cursor = Schema.Struct({ timeline: UUID, seq: OutlineSeqSchema });
const Snapshot = Schema.Struct({
  ...Cursor.fields,
  nodes: Schema.Array(NodeSchema),
});
type Snapshot = typeof Snapshot.Type;
const decodeSnapshot = Schema.decodeUnknownEffect(Snapshot);
const decodeRefresh = Schema.decodeUnknownEffect(
  Schema.Union([
    Snapshot,
    Schema.Struct({
      ...Cursor.fields,
      changes: Schema.Array(
        Schema.Struct({
          ...ChangeFrameSchema.fields,
          createdBy: Schema.optionalKey(UUID),
        }),
      ),
    }),
  ]),
);
const decodeChanges = Schema.decodeUnknownEffect(Schema.Array(ChangeOpSchema));

const fetchSnapshot = Effect.fn("LocalTextQueue.fetchSnapshot")(function* (
  account: string,
  cursor?: typeof Cursor.Type,
) {
  const fetch = yield* Effect.service(NodesFetch);
  const signal = yield* Effect.abortSignal;
  const transport = (cause: unknown) => new NodesTransportError({ cause });
  const headers = new Headers({ "x-dotflowy-account": account });
  if (cursor) {
    headers.set("x-dotflowy-since", String(cursor.seq));
    headers.set("x-dotflowy-timeline", cursor.timeline);
  }
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(`${outlineApi}/nodes`, {
        headers,
        cache: "no-store",
        signal,
      }),
    catch: transport,
  });
  if (!response.ok)
    return yield* new NodesResponseError({ status: response.status });
  const body: unknown = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: transport,
  });
  return yield* decodeRefresh(body);
});

const Edit = Schema.Struct({
  action: Schema.optional(OfflineActionSchema),
  nodeId: Schema.NonEmptyString,
  expectedText: Schema.String,
  text: Schema.String,
  timeline: UUID,
  updatedAt: Schema.Int,
  clientId: Schema.NonEmptyString,
  receipt: StoredReceiptSchema,
  visibleThrough: Schema.optionalKey(OutlineSeqSchema),
  insertedAt: Schema.optionalKey(OutlineSeqSchema),
  state: Schema.Literals(["pending", "draft"]),
});
type Edit = typeof Edit.Type;

function targets(edit: Edit) {
  return edit.action ? actionTargets(edit.action) : [edit.nodeId];
}

function inserts(row: Edit) {
  return row.action?.kind === "create" || row.action?.kind === "split";
}

// Only the first pending row can have been sent. The socket can introduce its
// bullet before HTTP returns, so later, still unsent edits may already have
// captured that identity. Never advance their base past a delete/reinsert.
function retire(record: Account, edit: Edit, seq: number) {
  const remaining = record.rows.filter(
    (row) => row.receipt.id !== edit.receipt.id,
  );
  if (!inserts(edit)) return { rows: remaining };
  const rows = remaining.map((row) => {
    const { id, since, creates } = row.receipt;
    if (
      row.state !== "pending" ||
      row.timeline !== edit.timeline ||
      since < seq ||
      !creates
    )
      return row;
    const needed = creates.filter(
      (c) => c.nodeId !== edit.nodeId || c.receiptId !== edit.receipt.id,
    );
    if (needed.length === creates.length) return row;
    return {
      ...row,
      receipt: needed.length ? { id, since, creates: needed } : { id, since },
    };
  });
  // HTTP and its covering GET can also win the race. Keep one queue's
  // worth of insertion proofs for tabs still editing before the socket echo.
  const settledCreates = (record.settledCreates ?? []).filter(
    (proof) => proof.nodeId !== edit.nodeId,
  );
  settledCreates.push({ nodeId: edit.nodeId, receiptId: edit.receipt.id, seq });
  return { rows, settledCreates: settledCreates.slice(-MAX_EDITS) };
}

// A refused creation invalidates every branch that needs that exact ID.
// Dependencies always point backwards, so one pass covers grandchildren too.
function refusedBranch(rows: readonly Edit[], edit: Edit) {
  const blocked = new Set([edit.nodeId]);
  const missing = new Set<string>();
  return rows.map((row) => {
    if (
      row.state !== "pending" ||
      row.timeline !== edit.timeline ||
      (!blocked.has(row.nodeId) &&
        !(row.action?.kind === "split" && blocked.has(row.action.sourceId)) &&
        !row.receipt.creates?.some((c) => missing.has(c.receiptId)))
    )
      return row;
    blocked.add(row.nodeId);
    if (row.action?.kind === "split") blocked.add(row.action.sourceId);
    if (inserts(row)) missing.add(row.receipt.id);
    return { ...row, state: "draft" as const };
  });
}

// Keep only the latest server operation per ID, including deletions, between
// full snapshots. The snapshot itself uses the shorter key [account].
function changedKeys(account: string) {
  return IDBKeyRange.bound([account, 0], [account, 1], false, true);
}
const Account = Schema.Struct({
  generation: UUID,
  revision: UUID,
  paused: Schema.Boolean,
  cursor: Schema.optional(Cursor),
  hasCopy: Schema.optional(Schema.Boolean),
  baseSeq: Schema.optional(OutlineSeqSchema),
  changedCount: Schema.optional(OutlineSeqSchema),
  openReceipt: Schema.optional(UUID),
  settledCreates: Schema.optional(
    Schema.Array(
      Schema.Struct({
        nodeId: Schema.NonEmptyString,
        receiptId: UUID,
        seq: OutlineSeqSchema,
      }),
    ).check(Schema.isMaxLength(MAX_EDITS)),
  ),
  rows: Schema.Array(Edit),
});
type Account = typeof Account.Type;
const decodeQueue = Schema.decodeUnknownResult(
  Schema.Union([Account, Schema.Literal("disabled"), Schema.Undefined]),
);

export class TextQueueFull extends Data.TaggedError("TextQueueFull")<{}> {}
export class TextQueueUnavailable extends Data.TaggedError(
  "TextQueueUnavailable",
)<{
  reason: "paused" | "disabled" | "revoked" | "reviewChanged" | "staleSnapshot";
}> {}
export class TextQueueStorageError extends Data.TaggedError(
  "TextQueueStorageError",
)<{
  cause: unknown;
}> {}

// Reserve this tab's ordered lane first. Serialize selection and settlement
// across tabs; the server also remembers refusals in case a tab dies mid-send.
function withDeliveryLock<A, E>(account: string, deliver: Effect.Effect<A, E>) {
  return Effect.callback<A, E | TextQueueStorageError>((resume, signal) => {
    const fail = (cause: unknown) =>
      resume(Effect.fail(new TextQueueStorageError({ cause })));
    if (!navigator.locks) return fail("Web Locks unavailable");
    void navigator.locks
      .request(`dotflowy-delivery:${account}`, { signal }, () => {
        if (signal.aborted) return;
        return new Promise<void>((release) => {
          resume(deliver.pipe(Effect.ensuring(Effect.sync(release))));
        });
      })
      .catch(fail);
  });
}

type Change<A> =
  | { value: A; next?: Account | "disabled" | null; snapshot?: Snapshot | null }
  | TextQueueUnavailable
  | TextQueueFull;

// The outline lives under a separate array key so typing only reads and writes
// the bounded queue. All tabs re-read inside the same transaction
// that writes the new record. Never yield to a fiber between get and put, and
// never report success on a request event: even a successful put can roll back.
function transact<A>(
  account: string,
  change: (record: Account | undefined, store: IDBObjectStore) => Change<A>,
) {
  return Effect.tryPromise({
    try: () =>
      new Promise<A>((resolve, reject) => {
        const open = indexedDB.open("dotflowy-local-text", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("accounts");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          try {
            const tx = db.transaction("accounts", "readwrite", {
              durability: "strict",
            });
            tx.onabort = () => reject(tx.error);
            const store = tx.objectStore("accounts");
            const read = store.get(account);
            read.onsuccess = () => {
              try {
                const raw: unknown = read.result;
                const decoded = decodeQueue(raw);
                if (Result.isFailure(decoded)) return reject(decoded.failure);
                if (decoded.success === "disabled")
                  return reject(
                    new TextQueueUnavailable({ reason: "disabled" }),
                  );
                const result = change(decoded.success, store);
                if (
                  result instanceof TextQueueFull ||
                  result instanceof TextQueueUnavailable
                )
                  return reject(result);
                if (result.next === null) store.delete(account);
                else if (result.next !== undefined)
                  store.put(result.next, account);
                if (
                  result.next === null ||
                  result.next === "disabled" ||
                  result.snapshot !== undefined
                ) {
                  if (result.snapshot) store.put(result.snapshot, [account]);
                  else store.delete([account]);
                  // Include older per-node text overlays in device cleanup.
                  store.delete(
                    IDBKeyRange.bound([account], [account, []], true, true),
                  );
                }
                tx.oncomplete = () => resolve(result.value);
              } catch (cause) {
                tx.abort();
                reject(cause);
              }
            };
          } catch (cause) {
            reject(cause);
          } finally {
            db.close(); // Existing transactions finish before the connection closes.
          }
        };
      }),
    catch: (cause) =>
      cause instanceof TextQueueFull || cause instanceof TextQueueUnavailable
        ? cause
        : new TextQueueStorageError({ cause }),
  });
}

/** Construct explicitly for an authenticated account. No automatic drain. */
export const localTextQueueFor = Effect.fn("LocalTextQueue.forAccount")(
  function* (userId: string, mayOpen?: (copyGeneration?: string) => boolean) {
    // Reject identities that would change when normalized as a header value.
    const account = yield* Schema.decodeEffect(
      Schema.NonEmptyString.check(Schema.isPattern(/^[!-~]+$/)),
    )(userId);

    // Only construction can create an account. Deletion (including clearing
    // site data) invalidates every existing handle, even after a new sign-in.
    const generation = yield* transact(account, (record) => {
      // Opening the database can finish after another tab's cleanup.
      if (mayOpen && !mayOpen(record?.hasCopy ? record.generation : undefined))
        return new TextQueueUnavailable({ reason: "revoked" });
      if (record) return { value: record.generation };
      const value = crypto.randomUUID();
      return {
        value,
        next: {
          generation: value,
          revision: crypto.randomUUID(),
          paused: false,
          rows: [],
        },
      };
    });

    // Fail closed on this handle even if persisting the pause fails. The
    // Worker account check remains mandatory for races with a session change.
    let locallyPaused = false;
    function active<A>(
      change: (record: Account, store: IDBObjectStore) => Change<A>,
    ) {
      return transact<A>(account, (record, store) => {
        if (record?.generation !== generation)
          return new TextQueueUnavailable({ reason: "revoked" });
        if (locallyPaused || record.paused)
          return new TextQueueUnavailable({ reason: "paused" });
        return change(record, store);
      });
    }

    const setSession = Effect.fn("LocalTextQueue.setSession")(function* (
      currentUserId: string | null,
      trusted = false,
    ) {
      const paused = currentUserId !== account;
      if (paused) locallyPaused = true;
      yield* transact(account, (record) => {
        if (record?.generation !== generation)
          return new TextQueueUnavailable({ reason: "revoked" });
        // Repair an interrupted opt-out on the next authenticated start.
        // A legacy snapshot without explicit consent also needs clearing.
        if ((paused || !trusted) && record.hasCopy !== false)
          return withoutCopy({ ...record, paused });
        if (record.paused === paused) return { value: undefined };
        return {
          value: undefined,
          next: { ...record, paused, revision: crypto.randomUUID() },
        };
      });
      locallyPaused = paused;
    });

    const list = () => active(({ rows }) => ({ value: rows }));

    // Keep pending work, the cursor and bounded creation receipts: a live
    // peer may still be typing before its insertion echo. The revision stops
    // a refresh already in flight from putting the outline back.
    function withoutCopy(record: Account): Change<void> {
      return {
        value: undefined,
        snapshot: null,
        next: {
          ...record,
          hasCopy: false,
          baseSeq: undefined,
          changedCount: undefined,
          revision: crypto.randomUUID(),
        },
      };
    }
    const forgetCopy = () => active(withoutCopy);

    // Only a confirmed discard or a successfully saved copy retires a conflict.
    const releaseDraft = (id: string) =>
      active((record) => {
        const rows = record.rows.filter(
          (row) => row.state !== "draft" || row.receipt.id !== id,
        );
        return {
          value: undefined,
          next: { ...record, rows, revision: crypto.randomUUID() },
        };
      });

    // A restore can lower seq. Only a fresh authenticated GET started against
    // this revision can replace the timeline; a late reply cannot undo it.
    const sync = Effect.fn("LocalTextQueue.sync")(function* (
      mode: "refresh" | "enable" = "refresh",
    ) {
      const { revision, previous } = yield* active((record) => ({
        value: {
          revision: record.revision,
          previous:
            mode !== "enable" && (record.changedCount ?? 0) < 500
              ? record.cursor
              : undefined,
        },
      }));
      const snapshot = yield* withRequestBudget(
        fetchSnapshot(account, previous),
        () => new NodesTimeoutError(),
      ).pipe(
        Effect.catchTag("NodesResponseError", (error) =>
          error.status === 401 || error.status === 412
            ? setSession(null).pipe(Effect.andThen(Effect.fail(error)))
            : Effect.fail(error),
        ),
      );
      const cursor = { timeline: snapshot.timeline, seq: snapshot.seq };
      return yield* active((record, store) => {
        if (
          record.revision !== revision ||
          (record.cursor?.timeline === cursor.timeline &&
            record.cursor.seq > cursor.seq)
        )
          return new TextQueueUnavailable({ reason: "staleSnapshot" });
        if ("changes" in snapshot) {
          if (
            !previous ||
            previous.timeline !== cursor.timeline ||
            previous.seq + snapshot.changes.length !== cursor.seq ||
            snapshot.changes.some(
              (frame, i) =>
                frame.seq !== previous.seq + i + 1 || !frame.ops.length,
            )
          )
            return new TextQueueUnavailable({ reason: "staleSnapshot" });
          if (!snapshot.changes.length) return { value: cursor };
        }
        const settledCreates =
          record.cursor?.timeline === cursor.timeline
            ? record.settledCreates
            : undefined;
        // A live session needs the timeline for safe replay even when the
        // browser has no permission to keep the rest of the outline.
        if (mode !== "enable" && !record.hasCopy) {
          return {
            value: cursor,
            next: {
              ...record,
              hasCopy: false,
              cursor,
              settledCreates,
              revision: crypto.randomUUID(),
            },
          };
        }
        if ("changes" in snapshot) {
          let changedCount = record.changedCount ?? 0;
          const membership = new Map<
            string,
            { receiptId: string; seq: number } | null
          >();
          for (const frame of snapshot.changes) {
            for (const op of frame.ops) {
              const id = op.op === "delete" ? op.key : op.value.id;
              if (op.op !== "update")
                membership.set(
                  id,
                  op.op === "insert" && frame.createdBy && !membership.has(id)
                    ? { receiptId: frame.createdBy, seq: frame.seq }
                    : null,
                );
              store.put(op, [account, 0, id]);
              changedCount++;
            }
          }
          // Advance only the local projection through a proven gap. Record
          // the actual insertion frame, not the end of a multi-frame refresh.
          const rows = record.rows.map((row) => {
            if (
              row.state !== "pending" ||
              row.timeline !== cursor.timeline ||
              (row.visibleThrough ?? row.receipt.since) !== previous?.seq
            )
              return row;
            const insertion = membership.get(row.nodeId);
            if (inserts(row) && insertion?.receiptId === row.receipt.id)
              return { ...row, insertedAt: insertion.seq };
            for (const id of targets(row)) {
              const creator = membership.get(id);
              if (creator === undefined) continue;
              if (
                !creator ||
                !row.receipt.creates?.some(
                  (c) => c.nodeId === id && c.receiptId === creator.receiptId,
                )
              )
                return row;
            }
            return { ...row, visibleThrough: cursor.seq };
          });
          return {
            value: cursor,
            next: {
              ...record,
              rows,
              cursor,
              changedCount,
              revision: crypto.randomUUID(),
            },
          };
        }
        return {
          value: cursor,
          snapshot,
          next: {
            ...record,
            hasCopy: true,
            cursor,
            settledCreates,
            baseSeq: cursor.seq,
            changedCount: 0,
            revision: crypto.randomUUID(),
          },
        };
      });
    });

    // A mounted editor already has the base. Read only the compacted changes
    // unless another tab replaced that base or the server changed timelines.
    const readCopy = Effect.fn("LocalTextQueue.readCopy")(function* (
      since?: typeof Cursor.Type,
    ) {
      const { read, changes, cursor, rows } = yield* active((record, store) => {
        const incremental =
          since &&
          record.cursor?.timeline === since.timeline &&
          record.baseSeq !== undefined &&
          record.baseSeq <= since.seq &&
          since.seq <= record.cursor.seq;
        return {
          value: {
            read:
              record.hasCopy && !incremental ? store.get([account]) : undefined,
            cursor: record.hasCopy ? record.cursor : undefined,
            changes: store.getAll(changedKeys(account)),
            rows: record.rows,
          },
        };
      });
      if (!cursor) return null;
      // The transaction has completed, so all reads saw the same revision.
      const base = read ? yield* decodeSnapshot(read.result) : undefined;
      if (base && (cursor.timeline !== base.timeline || cursor.seq < base.seq))
        return yield* new TextQueueUnavailable({ reason: "staleSnapshot" });
      const nodes = new Map(base?.nodes.map((node) => [node.id, node]));
      const deleted = new Set<string>();
      for (const op of yield* decodeChanges(changes.result)) {
        if (op.op === "delete") {
          nodes.delete(op.key);
          deleted.add(op.key);
        } else nodes.set(op.value.id, op.value);
      }
      return { cursor, rows, nodes, deleted, full: !!base };
    });

    const reopen = Effect.fn("LocalTextQueue.reopen")(function* () {
      const copy = yield* readCopy();
      if (!copy) return null;
      const { cursor, rows, nodes } = copy;
      let index = buildTreeIndex([...nodes.values()]);
      const pendingText = new Map<string, string>();
      for (const edit of rows) {
        if (edit.state !== "pending") continue;
        // Keep the words available for copying unless projection succeeds.
        // Only delivery can decide whether these receipts become drafts.
        if (!edit.action || inserts(edit))
          pendingText.set(
            edit.receipt.id,
            edit.action?.kind === "split"
              ? `${edit.action.leftText}\n${edit.action.text}`
              : edit.text,
          );
        if (
          edit.timeline !== cursor.timeline ||
          (edit.visibleThrough ?? edit.receipt.since) !== cursor.seq
        )
          continue;
        if (edit.action) {
          const ops = planOfflineAction(
            [...index.byId.values()],
            edit.action,
            edit.updatedAt,
          );
          if (!ops) continue;
          for (const op of ops) {
            if (op.op !== "delete") index.byId.set(op.value.id, op.value);
          }
          index = buildTreeIndex([...index.byId.values()]);
          pendingText.delete(edit.receipt.id);
          continue;
        }
        const node = index.byId.get(edit.nodeId);
        // Even identical text on a later snapshot cannot prove that an ID was
        // not deleted and reused. Only the Worker can check intervening history.
        if (
          node &&
          node.mirrorOf === null &&
          !index.lockedContentIds.has(node.id) &&
          node.text === edit.expectedText
        ) {
          index.byId.set(node.id, {
            ...node,
            text: edit.text,
            updatedAt: edit.updatedAt,
          });
          pendingText.delete(edit.receipt.id);
        }
      }
      return { ...cursor, nodes: [...index.byId.values()], pendingText };
    });

    // The confirmation is bound to this account, action and exact snapshot;
    // dropping it cancels. Never sign out or disable on failed confirmation.
    const reviewCleanup = Effect.fn("LocalTextQueue.reviewCleanup")(function* (
      action: "signOut" | "disable",
    ) {
      const snapshot = yield* active((record) => ({ value: record }));
      const confirm = () =>
        active((record) => {
          if (record.revision !== snapshot.revision)
            return new TextQueueUnavailable({ reason: "reviewChanged" });
          return {
            value: undefined,
            next: action === "disable" ? "disabled" : null,
          };
        });
      return { action, rows: snapshot.rows, confirm };
    });

    // A continuous burst in this tab needs one slot, not one per keystroke.
    // Keep the original precondition and never reuse a receipt for new text.
    const append = Effect.fn("LocalTextQueue.append")(function* (input: {
      action?: typeof OfflineActionSchema.Type;
      nodeId: string;
      expectedText: string;
      text: string;
      since: number;
      timeline: string;
    }) {
      const edit = yield* Schema.decodeEffect(Edit)({
        action: input.action,
        nodeId: input.nodeId,
        expectedText: input.expectedText,
        text: input.text,
        timeline: input.timeline,
        updatedAt: yield* Clock.currentTimeMillis,
        clientId: getWriteClientId(),
        receipt: { id: crypto.randomUUID(), since: input.since },
        state: "pending",
      });
      return yield* active<Edit>((record) => {
        const { rows } = record;
        // A split ends the earlier typing burst on the left. Neither half
        // may change the split's exact source precondition.
        const siblings = rows.filter(
          (row) =>
            row.timeline === edit.timeline &&
            ((row.nodeId === edit.nodeId && (!row.action || inserts(row))) ||
              (row.action?.kind === "split" &&
                row.action.sourceId === edit.nodeId)),
        );
        const tail = siblings.filter((row) => row.state === "pending").at(-1);
        const tailText =
          tail?.action?.kind === "split" && tail.action.sourceId === edit.nodeId
            ? tail.action.leftText
            : tail?.text;
        const diverged =
          !edit.action &&
          (tail
            ? tailText !== edit.expectedText
            : siblings.some((row) => row.text === edit.expectedText));
        const next = [...rows];
        let value = edit;
        if (diverged) {
          // A cold editor can keep typing on a refused version until blur.
          // Fold only this writer's unsent continuation, never a sealed
          // refusal or a draft another tab could already be reviewing.
          const last = rows.at(-1);
          if (
            last?.state === "draft" &&
            !last.action &&
            last.receipt.id === record.openReceipt &&
            last.clientId === edit.clientId &&
            last.timeline === edit.timeline &&
            last.nodeId === edit.nodeId &&
            last.text === edit.expectedText
          )
            next.pop();
          value = { ...edit, state: "draft" };
        } else if (
          tail &&
          tail.action?.kind !== "split" &&
          (!edit.action ||
            (tail.action?.kind === "create" &&
              !tail.action.slot &&
              edit.action.kind === "move" &&
              tail.action.parentId === edit.action.fromParentId)) &&
          tail === rows.at(-1) &&
          tail.receipt.id === record.openReceipt &&
          tail.clientId === edit.clientId &&
          tail.receipt.since === edit.receipt.since
        ) {
          // An unsent new bullet has no server identity yet. Fold immediate
          // typing or placement into the creation, never into a sealed retry.
          // A move changes only placement; its row can predate the last keystroke.
          const text = edit.action?.kind === "move" ? tail.text : edit.text;
          value =
            tail.action?.kind === "create"
              ? {
                  ...edit,
                  expectedText: tail.expectedText,
                  text,
                  action: {
                    ...tail.action,
                    text,
                    parentId:
                      edit.action?.kind === "move"
                        ? edit.action.parentId
                        : tail.action.parentId,
                  },
                }
              : { ...edit, expectedText: tail.expectedText };
          next.pop();
        }
        // The base cursor predates these bullets. Keep it for every other
        // identity and bind only these targets to the earlier insertions.
        const ids = targets(value);
        const creates = ids.flatMap((nodeId) => {
          const row = next.find(
            (r) =>
              r.state === "pending" &&
              r.timeline === value.timeline &&
              inserts(r) &&
              r.nodeId === nodeId,
          );
          if (row)
            return row.insertedAt !== undefined &&
              row.insertedAt <= value.receipt.since
              ? []
              : [{ nodeId, receiptId: row.receipt.id }];
          if (record.cursor?.timeline === value.timeline) {
            const proof = record.settledCreates?.find(
              (c) => c.nodeId === nodeId,
            );
            if (proof)
              return value.receipt.since < proof.seq
                ? [{ nodeId, receiptId: proof.receiptId }]
                : [];
          }
          // Keep a folded edit's proof even after it ages out of the window.
          return next.length < rows.length
            ? (tail?.receipt.creates?.filter((c) => c.nodeId === nodeId) ?? [])
            : [];
        });
        if (creates.length)
          value = { ...value, receipt: { ...value.receipt, creates } };
        next.push(value);
        // Bound both entry count and variable-sized content, including drafts.
        const units = next.reduce(
          (n, row) =>
            n +
            row.nodeId.length +
            row.text.length +
            row.expectedText.length +
            (row.receipt.creates
              ? JSON.stringify(row.receipt.creates).length
              : 0) +
            (row.action ? JSON.stringify(row.action).length : 0),
          0,
        );
        if (next.length > MAX_EDITS || units > 2_000_000)
          return new TextQueueFull();
        return {
          value,
          next: {
            ...record,
            openReceipt: edit.receipt.id,
            rows: next,
            revision: crypto.randomUUID(),
          },
        };
      });
    });

    const deliver = Effect.fn("LocalTextQueue.deliverNext")(function* (
      send: typeof sendStoredTextE,
    ) {
      // Seal the payload in the transaction that selects it. Even a crash
      // immediately after send must leave the exact original retry available.
      const edit = yield* active((record) => {
        const value = record.rows.find((row) => row.state === "pending");
        if (!value || value.receipt.id !== record.openReceipt) return { value };
        return { value, next: { ...record, openReceipt: undefined } };
      });
      if (!edit) return { status: "empty" } as const;

      // No transaction across the network. Unknown results (including 412)
      // leave the entire queue intact.
      const reply = yield* send(account, edit).pipe(
        Effect.map(({ seq }) => ({ status: "acked", seq }) as const),
        Effect.catchTags({
          NodesLimitError: () => Effect.succeed({ status: "draft" } as const),
          NodesResponseError: (error) => {
            if (error.status === 401 || error.status === 412)
              return setSession(null).pipe(Effect.andThen(Effect.fail(error)));
            return error.status === 409 || error.status === 423
              ? Effect.succeed({ status: "draft" } as const)
              : Effect.fail(error);
          },
        }),
      );
      // A restore may have discarded the commit while the reply was in flight.
      // Even a cursor already past the receipt can belong to the old timeline.
      if (reply.status === "acked") yield* sync();
      return yield* active((record) => {
        // Another tab can sync a restore during the send or even after our
        // covering GET. Only the timeline in this transaction can retire work.
        const { cursor } = record;
        const outcome =
          cursor && cursor.timeline !== edit.timeline
            ? ({ status: "draft" } as const)
            : reply;
        if (outcome.status === "acked" && (!cursor || cursor.seq < outcome.seq))
          return new TextQueueUnavailable({ reason: "staleSnapshot" });
        // A refused predecessor invalidates every queued continuation on this
        // node. Keep those texts too, including appends made during the send.
        const next =
          outcome.status === "acked"
            ? retire(record, edit, outcome.seq)
            : { rows: refusedBranch(record.rows, edit) };
        return {
          value: outcome,
          next: {
            ...record,
            ...next,
            revision: crypto.randomUUID(),
          },
        };
      }).pipe(Effect.uninterruptible);
    });

    return {
      generation,
      sync,
      forgetCopy,
      readCopy,
      reopen,
      list,
      releaseDraft,
      append,
      deliverNext: () =>
        replayStoredTextE((send) => withDeliveryLock(account, deliver(send))),
      setSession,
      reviewCleanup,
    };
  },
);
