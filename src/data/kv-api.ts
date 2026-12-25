/**
 * Throw-based client for the generic /api/kv side-collection store.
 * Each plugin side-collection (tag colors, the daily index) is one `collection`
 * namespace; `value` is the full item object, `key` is the collection's getKey.
 *
 * These are thin SHELLS over the Effect transport core in kv-client-effect.ts:
 * each runs the matching Effect program through `runPromise`, so every kv write
 * inherits the core's retry (exponential backoff), 8s timeout, typed errors, and
 * response-shape validation — instead of the bespoke bare-fetch they used to be.
 *
 * They keep THROWING on failure on purpose: TanStack DB mutation handlers signal
 * failure by throwing (a throw triggers optimistic rollback).
 *
 * Same-origin, so the Better Auth session cookie rides along automatically. See
 * CONTRIBUTING.md "typed-error channel in Effect".
 */

import type { Schema } from "effect";

import { kvDeleteE, kvFetchE, kvPutE, runPromise } from "./kv-client-effect";

/** Complete state for one collection (the query collection treats it as
 *  authoritative, so the Worker returns every owned row). */
export const kvFetch = <T>(
  collection: string,
  row: Schema.Schema<T>,
): Promise<T[]> => runPromise(kvFetchE(collection, row));

/** Upsert rows (insert + update both map here — the items are tiny). */
export const kvPut = (
  collection: string,
  rows: { key: string; value: unknown }[],
): Promise<void> => runPromise(kvPutE(collection, rows));

// --- Mutation-transaction shaping --------------------------------------------
// A side-collection's onInsert/onUpdate both upsert the WHOLE value (the items
// are tiny key->value rows), and onDelete sends the keys. These map a query
// collection's mutation transaction to those payloads. The param is structural
// (just the fields read), so the concrete transaction type satisfies it without
// importing TanStack's mutation generics.

type KvMutations = {
  mutations: readonly { key: unknown; modified?: unknown }[];
};

/** Upsert rows from a transaction: `{ key, value }` per mutation. */
export const toKvRows = (t: KvMutations): { key: string; value: unknown }[] =>
  t.mutations.map((m) => ({ key: String(m.key), value: m.modified }));

/** The keys to delete from a transaction. */
export const toKvKeys = (t: KvMutations): string[] =>
  t.mutations.map((m) => String(m.key));

export function kvUpserts(collection: string) {
  const save = async ({ transaction }: { transaction: KvMutations }) => {
    await kvPut(collection, toKvRows(transaction));
    return { refetch: false };
  };
  return { onInsert: save, onUpdate: save };
}

export function kvMutations(collection: string) {
  return {
    ...kvUpserts(collection),
    async onDelete({ transaction }: { transaction: KvMutations }) {
      await runPromise(kvDeleteE(collection, toKvKeys(transaction)));
      return { refetch: false };
    },
  };
}
