import { Context, Data, Effect, Schema } from "effect";

import type { ChangeOp } from "./realtime";
import type { Node } from "./schema";
import type { OfflineActionSchema, StoredReceiptSchema } from "./wire-schema";

import { offlineUser } from "./offline-shell";
import { outlineApi } from "./outline-api";
import { transportRetries, withRequestBudget } from "./request-policy";
import { OutlineSeqSchema } from "./wire-schema";
import { getWriteClientId } from "./write-origin";

/**
 * The Effect transport core for the /api/nodes Worker (which routes to the
 * user's Durable Object) — a typed-error, retrying, time-bounded REST client,
 * the outline twin of kv-client-effect.ts. `api.ts` is the throwing shell over
 * it (so the TanStack DB mutation path keeps its throw-on-failure rollback
 * contract).
 *
 * Why this exists: the primary data path (the outline itself) used to be raw
 * `fetch` with none of the resilience the kv side-collections already had. This
 * brings parity — retry (exponential backoff), 8s timeout, typed errors, and
 * response-shape validation on the `{ seq }` batch envelope.
 *
 * Design notes (Effect v4) — mirrors kv-client-effect.ts deliberately:
 *  - Domain errors are tagged classes via `Data.TaggedError`.
 *  - `Effect.tryPromise` lifts `fetch`; its `catch` maps the rejection to
 *    `NodesTransportError`.
 *  - Retry wraps only the fetch, so only TRANSPORT failures (the fetch
 *    promise rejects: network drop, abort) retry. A received response — even a
 *    5xx — resolves the fetch, so the `res.ok` check sits AFTER `retry` and is
 *    NOT retried (a 500 is deterministic; retrying amplifies a broken write).
 *    PATCH and structural retries reuse a receipt id to return the original
 *    sequence without overwriting an intervening peer edit. Guarded
 *    history restores do NOT retry: a committed first attempt advances seq,
 *    so retrying its precondition would misreport success as a stale failure.
 *  - Timeout: `Effect.timeoutOrElse` turns a stall into a typed `NodesTimeoutError`.
 */

const ENDPOINT = `${outlineApi}/nodes`;

/**
 * The `fetch` every /api/nodes request goes through. Provide one with
 * `Effect.provideService(NodesFetch, fetch)` to give a program its own
 * transport, as the tests do. The default looks up `globalThis.fetch` on each
 * call rather than once: the demo backend swaps `window.fetch` at boot, and
 * Effect's `FetchHttpClient.Fetch` would cache whichever fetch it saw first.
 */
export const NodesFetch = Context.Reference<
  (input: string, init: RequestInit) => Promise<Response>
>("dotflowy/data/NodesFetch", {
  defaultValue: () => (input, init) => globalThis.fetch(input, init),
});

/** A JSON-parsed value of unchecked shape — the domain `res.json()` produces. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type FieldUpdate = {
  id: string;
  changes: Partial<Node>;
  expectedText?: string;
};

/** Request bodies /api/nodes accepts, one shape per verb. */
type NodesRequestBody =
  | { nodes: Node[]; clientId: string }
  | {
      storedAction: typeof OfflineActionSchema.Type;
      timeline: string;
      clientId: string;
      receipt: typeof StoredReceiptSchema.Type;
    }
  | {
      storedText: FieldUpdate;
      timeline: string;
      clientId: string;
      receipt: typeof StoredReceiptSchema.Type;
    }
  | {
      updates: FieldUpdate[];
      clientId: string;
      receipt: { id: string; since: number };
    }
  | { ids: string[]; clientId: string }
  | {
      ops: ChangeOp[];
      clientId: string;
      expectedSeq?: number;
      baseSeq?: number;
      batchId?: string;
    };

const decodeAck = Schema.decodeUnknownEffect(
  Schema.Struct({ seq: OutlineSeqSchema }),
);

/** typeof name for a JSON-parsed value (null and array report "object"). */
const jsonTypeOf = (value: JsonValue): string => {
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  if (tag === "Null" || tag === "Array") return "object";
  return tag.toLowerCase();
};

// --- Domain errors ----------------------------------------------------------

export class NodesTransportError extends Data.TaggedError(
  "NodesTransportError",
)<{
  cause: unknown;
}> {
  get message() {
    return "nodes request failed";
  }
}

export class NodesResponseError extends Data.TaggedError("NodesResponseError")<{
  status: number;
}> {
  get message() {
    return `nodes -> HTTP ${this.status}`;
  }
}

export class NodesTimeoutError extends Data.TaggedError(
  "NodesTimeoutError",
)<{}> {
  get message() {
    return "nodes request timed out";
  }
}

/**
 * The write was refused because a free-tier outline is at its node ceiling and
 * this batch would grow it past the cap (#170 — the Worker's 403 `node_limit`
 * body). A distinct error, not a generic `NodesResponseError`, so the structural
 * funnel can surface a dedicated upgrade toast (structural.ts) before the
 * optimistic overlay rolls back. `limit` is the ceiling the server reported.
 */
export class NodesLimitError extends Data.TaggedError("NodesLimitError")<{
  limit: number;
}> {
  get message() {
    return `nodes -> node limit (${this.limit})`;
  }
}

/** Was this the free-tier node-ceiling refusal (#170)? The cap has its own
 *  upgrade toast (structural.ts), so failure funnels use this to SKIP a generic
 *  "couldn't save/open" notice and avoid double-toasting the same event. */
export function isNodesLimitError(cause: unknown): cause is NodesLimitError {
  return cause instanceof NodesLimitError;
}

export type NodesError =
  | NodesTransportError
  | NodesResponseError
  | NodesTimeoutError
  | NodesLimitError;

// --- Core request effect ----------------------------------------------------

/**
 * One HTTP request to /api/nodes as an Effect. Retries transport failures only
 * (see the module note); a non-2xx response lands as `NodesResponseError`, a
 * stall as `NodesTimeoutError`.
 */
function request<A>(
  method: string,
  body: NodesRequestBody,
  read: (response: Response) => Effect.Effect<A, NodesError>,
  account?: string,
  timeline?: string,
): Effect.Effect<A, NodesError> {
  if (offlineUser)
    return Effect.fail(new NodesTransportError({ cause: "offline profile" }));
  return withRequestBudget(
    Effect.gen(function* () {
      const fetch = yield* Effect.service(NodesFetch);
      const signal = yield* Effect.abortSignal;
      const headers: HeadersInit = {
        "content-type": "application/json",
        "x-dotflowy-numbered": "true",
      };
      if (account !== undefined) {
        // x-dotflowy-account selects the separate stored-edit protocol.
        if ("storedText" in body || "storedAction" in body)
          headers["x-dotflowy-account"] = account;
        else {
          headers["x-dotflowy-expected-account"] = account;
          if (timeline) headers["x-dotflowy-timeline"] = timeline;
        }
      }
      const send = Effect.tryPromise({
        try: () =>
          fetch(ENDPOINT, {
            method,
            headers,
            body: JSON.stringify(body),
            signal,
          }),
        catch: (cause) => new NodesTransportError({ cause }),
      });
      const guarded = "expectedSeq" in body && body.expectedSeq !== undefined;
      const attempt = guarded
        ? send
        : send.pipe(Effect.retry(transportRetries));
      return yield* attempt.pipe(
        Effect.flatMap(classifyResponse),
        Effect.flatMap(read),
      );
    }),
    () => new NodesTimeoutError(),
  );
}

/**
 * Map a received (already non-retried) response to success or a typed failure.
 * A 403 on /api/nodes is the free-tier node ceiling (#170): read the
 * `{ error: "node_limit", limit }` body to classify it apart from a generic
 * failure so the caller can surface an upgrade prompt. Any other non-2xx (incl.
 * a 403 without that body) stays a plain `NodesResponseError`.
 */
function classifyResponse(res: Response): Effect.Effect<Response, NodesError> {
  if (res.ok) return Effect.succeed(res);
  if (res.status === 403) {
    return Effect.tryPromise({
      // SAFETY: widening Promise<any> to Promise<JsonValue>; the body is validated by isNodeLimitBody below.
      try: () => res.json() as Promise<JsonValue>,
      catch: () => new NodesResponseError({ status: 403 }),
    }).pipe(
      Effect.flatMap((body): Effect.Effect<never, NodesError> =>
        isNodeLimitBody(body)
          ? Effect.fail(new NodesLimitError({ limit: body.limit }))
          : Effect.fail(new NodesResponseError({ status: 403 })),
      ),
    );
  }
  return Effect.fail(new NodesResponseError({ status: res.status }));
}

/** Narrow the Worker's 403 body to the node-limit shape. */
function isNodeLimitBody(
  body: JsonValue,
): body is { error: string; limit: number } {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return false;
  // SAFETY: body is narrowed to a non-array JSON object by the checks above; each field is then checked before use.
  const record = body as { error?: JsonValue; limit?: JsonValue };
  return record.error === "node_limit" && typeof record.limit === "number";
}

// --- Public API (Effect-shaped) ---------------------------------------------

/** Seed/create nodes (first-run + non-structural creates). */
export const createNodesE = (
  nodes: Node[],
  expectedAccount?: string,
  timeline?: string,
): Effect.Effect<void, NodesError> =>
  request(
    "POST",
    { nodes, clientId: getWriteClientId() },
    () => Effect.void,
    expectedAccount,
    timeline,
  );

/** Field-edit PATCH (text, completed, …) — one or more `{ id, changes }`. */
export const updateNodesE = (
  updates: FieldUpdate[],
  since: number,
  expectedAccount?: string,
  timeline?: string,
): Effect.Effect<{ seq: number }, NodesError> =>
  request(
    "PATCH",
    {
      updates,
      clientId: getWriteClientId(),
      receipt: { id: crypto.randomUUID(), since },
    },
    decodeSeq,
    expectedAccount,
    timeline,
  );

/** Only for explicit delivery of a persisted, account-bound edit. */
export const sendStoredTextE = (
  account: string,
  edit: {
    action?: typeof OfflineActionSchema.Type;
    timeline: string;
    nodeId: string;
    expectedText: string;
    text: string;
    updatedAt: number;
    clientId: string;
    receipt: typeof StoredReceiptSchema.Type;
  },
) =>
  edit.action
    ? request(
        "POST",
        {
          storedAction: edit.action,
          timeline: edit.timeline,
          clientId: edit.clientId,
          receipt: edit.receipt,
        },
        decodeSeq,
        account,
      )
    : request(
        "PATCH",
        {
          timeline: edit.timeline,
          storedText: {
            id: edit.nodeId,
            expectedText: edit.expectedText,
            changes: { text: edit.text, updatedAt: edit.updatedAt },
          },
          clientId: edit.clientId,
          receipt: edit.receipt,
        },
        decodeSeq,
        account,
      );

/** Delete nodes by id. */
export const deleteNodesE = (
  ids: string[],
  expectedAccount?: string,
  timeline?: string,
): Effect.Effect<void, NodesError> =>
  request(
    "DELETE",
    { ids, clientId: getWriteClientId() },
    () => Effect.void,
    expectedAccount,
    timeline,
  );

/**
 * Persist a structural batch and return the committed frame's seq. Validates
 * the `{ seq: number }` envelope before returning: a non-object / missing /
 * non-numeric `seq` (a proxy 200 with an HTML body, a server bug) is a contract
 * violation, coerced to a transport error — NOT an `undefined` success that
 * would later make `waitForSeq(undefined)` hang to its timeout.
 */
export const sendBatchE = (
  ops: ChangeOp[],
  expectedSeq?: number,
  baseSeq?: number,
  expectedAccount?: string,
  timeline?: string,
): Effect.Effect<{ seq: number }, NodesError> => {
  const body: Extract<NodesRequestBody, { ops: ChangeOp[] }> = {
    ops,
    clientId: getWriteClientId(),
  };
  if (expectedSeq !== undefined) body.expectedSeq = expectedSeq;
  else if (baseSeq !== undefined) {
    body.baseSeq = baseSeq;
    body.batchId = crypto.randomUUID();
  }
  return request("POST", body, decodeSeq, expectedAccount, timeline);
};

function decodeSeq(res: Response): Effect.Effect<{ seq: number }, NodesError> {
  return Effect.tryPromise({
    try: (): Promise<JsonValue> => res.json(),
    catch: (cause) => new NodesTransportError({ cause }),
  }).pipe(
    Effect.flatMap((data) =>
      decodeAck(data).pipe(
        Effect.mapError(
          () =>
            new NodesTransportError({
              cause: new Error(
                `expected { seq: non-negative int }, got ${jsonTypeOf(data)}`,
              ),
            }),
        ),
      ),
    ),
  );
}

// --- Unsafe escape hatch ----------------------------------------------------

// The throw bridge for the TanStack rollback contract lives in one place
// (shared with kv-client-effect.ts); re-exported here so api.ts/structural.ts/
// collection.ts keep importing it from the nodes core.
export { runPromise } from "./effect-bridge";
