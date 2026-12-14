import { Data, Effect, Schema } from "effect";

import { outlineApi } from "./outline-api";
import { transportRetries, withRequestBudget } from "./request-policy";

/**
 * The Effect transport core for the /api/kv side-collections — a typed-error,
 * retrying, time-bounded kv REST client. Two shells consume it: the throwing
 * kv-api.ts (kvFetch/kvPut/kvDelete run these programs through `runPromise`, so
 * the TanStack DB mutation path keeps its throw contract) and `claimMapping`
 * (daily-index.ts), which only adopts a validated claim winner.
 * See docs/adr/0012-effect-replaces-errore.md.
 *
 * Design notes (Effect v4):
 *  - Domain errors are tagged classes via `Data.TaggedError('Tag')<{}>`.
 *    routes on the `_tag` discriminator.
 *  - `Effect.tryPromise` lifts `fetch` into the Effect world. Its `catch` maps
 *    the untyped rejection to our `KvTransportError`.
 *  - Retry: `Schedule.max([Schedule.exponential, Schedule.recurs])` — v4
 *    combines schedules with `max` (stop when any input stops), capping
 *    exponential backoff at a bounded attempt count.
 *  - Timeout: `Effect.timeoutOrElse({ duration, orElse })` turns a timeout into
 *    a `KvTimeoutError`, keeping the error channel typed.
 */

const ENDPOINT = `${outlineApi}/kv`;

const url = (collection: string) =>
  `${ENDPOINT}?collection=${encodeURIComponent(collection)}`;

// --- Domain errors ----------------------------------------------------------

export class KvTransportError extends Data.TaggedError("KvTransportError")<{
  collection: string;
  cause: unknown;
}> {
  get message() {
    return `kv '${this.collection}' request failed`;
  }
}

export class KvResponseError extends Data.TaggedError("KvResponseError")<{
  collection: string;
  status: number;
}> {
  get message() {
    return `kv '${this.collection}' -> HTTP ${this.status}`;
  }
}

export class KvTimeoutError extends Data.TaggedError("KvTimeoutError")<{
  collection: string;
}> {
  get message() {
    return `kv '${this.collection}' timed out`;
  }
}

// --- Core fetch effect ------------------------------------------------------

interface FetchArgs {
  collection: string;
  method: string;
  body?: unknown;
  /** Query suffix appended after `?collection=...` (e.g. `&op=claim`). */
  suffix?: string;
}

/**
 * One HTTP request to /api/kv as an Effect. Retries transport failures (network
 * drop, aborted) but NOT 4xx/5xx — a 500 is a deterministic server-side failure
 * and retrying would only amplify a broken state. Reading the body shares
 * the deadline but cannot replay an acknowledged request.
 */
function request<A>(
  { collection, method, body, suffix }: FetchArgs,
  read: (response: Response) => Effect.Effect<A, KvTransportError>,
): Effect.Effect<A, KvTransportError | KvResponseError | KvTimeoutError> {
  const u = suffix ? `${url(collection)}${suffix}` : url(collection);
  return withRequestBudget(
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal;
      const res = yield* Effect.tryPromise({
        try: () =>
          fetch(u, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
          }),
        catch: (cause) => new KvTransportError({ collection, cause }),
      }).pipe(Effect.retry(transportRetries));
      if (!res.ok)
        return yield* new KvResponseError({ collection, status: res.status });
      return yield* read(res);
    }),
    () => new KvTimeoutError({ collection }),
  );
}

function readJson<A>(
  collection: string,
  res: Response,
  schema: Schema.Schema<A>,
) {
  return Effect.gen(function* () {
    const data: unknown = yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (cause) => new KvTransportError({ collection, cause }),
    });
    // Validate in place: whole-row upserts must keep fields from newer clients.
    if (!Schema.is(schema)(data))
      return yield* new KvTransportError({
        collection,
        cause: new Error("Invalid KV response"),
      });
    return data;
  });
}

// --- Public API (Effect-shaped) ---------------------------------------------

/** A partial result would delete omitted rows during reconciliation. */
export function kvFetchE<T>(
  collection: string,
  row: Schema.Schema<T>,
): Effect.Effect<T[], KvTransportError | KvResponseError | KvTimeoutError> {
  return request({ collection, method: "GET" }, (res) =>
    readJson(collection, res, Schema.mutable(Schema.Array(row))),
  );
}

/** Upsert rows. */
export function kvPutE(
  collection: string,
  rows: { key: string; value: unknown }[],
): Effect.Effect<void, KvTransportError | KvResponseError | KvTimeoutError> {
  return request(
    { collection, method: "POST", body: { rows } },
    () => Effect.void,
  );
}

/** Delete rows by key. */
export function kvDeleteE(
  collection: string,
  keys: string[],
): Effect.Effect<void, KvTransportError | KvResponseError | KvTimeoutError> {
  return request(
    {
      collection,
      method: "DELETE",
      body: { keys },
    },
    () => Effect.void,
  );
}

/** Atomic get-or-create; returns the authoritative value. */
export function kvGetOrCreateE<T>(
  collection: string,
  key: string,
  value: T,
  row: Schema.Schema<T>,
): Effect.Effect<T, KvTransportError | KvResponseError | KvTimeoutError> {
  return request(
    {
      collection,
      method: "POST",
      body: { key, value },
      suffix: "&op=claim",
    },
    (res) =>
      readJson(collection, res, Schema.Struct({ value: row })).pipe(
        Effect.map((claim) => claim.value),
      ),
  );
}

// --- Unsafe escape hatch ----------------------------------------------------

// The throw bridge for the TanStack rollback contract lives in one place
// (shared with nodes-client-effect.ts); re-exported here so kv-api.ts and
// daily-index.ts keep importing it from the kv core.
export { runPromise } from "./effect-bridge";
