/**
 * Reading and choosing a cadence update independent rows (ADR 0046).
 *
 * It lives in a `/api/kv` side-collection (ADR 0008) rather than localStorage,
 * because "I've read the changelog" is ACCOUNT state, not device state — reading
 * it on your laptop should clear the badge on your phone. Modelled on
 * `tag-colors.ts` down to the reactive-read shape, and passing its CONCRETE
 * Effect Schema inline (ADR 0008 forbids a generic kv-collection factory).
 *
 * `null` means BOTH "not loaded" and "no row", which is why readiness is tracked
 * separately (`toArrayWhenReady`, not a row-change subscription -- a collection
 * that resolves to zero rows emits no changes and would never notify).
 *
 * **Seeding silently is load-bearing.** The first badge a user ever sees defines
 * what the badge means. Firing it for a release they already lived through
 * teaches them, on day one, that it isn't about change.
 */

import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { createCollection } from "@tanstack/react-db";
import { Schema } from "effect";
import { useSyncExternalStore } from "react";

import { hasWindow } from "../env";
import {
  badgeCount,
  cadenceSchema,
  chicagoDay,
  type Cadence,
} from "./changelog";
import { latestVersion, releases, unseenCount } from "./changelog-data";
import { kvFetch, kvPut, toKvRows } from "./kv-api";
import { queryClient } from "./query-client";

const rowSchema = Schema.Union([
  Schema.Struct({
    id: Schema.Literal("cursor"),
    lastSeenVersion: Schema.String,
  }),
  Schema.Struct({ id: Schema.Literal("cadence"), cadence: cadenceSchema }),
]);
type Row = Schema.Schema.Type<typeof rowSchema>;

const KV = "changelog";

const collection = createCollection(
  queryCollectionOptions({
    id: "changelog-cursor",
    queryKey: ["kv", KV],
    queryClient,
    queryFn: () => kvFetch(KV, rowSchema),
    getKey: (row: Row) => row.id,
    schema: Schema.toStandardSchemaV1(rowSchema),
    onInsert: async ({ transaction }) => {
      await kvPut(KV, toKvRows(transaction));
      return { refetch: false };
    },
    onUpdate: async ({ transaction }) => {
      await kvPut(KV, toKvRows(transaction));
      return { refetch: false };
    },
  }),
);

export async function saveCadence(value: string) {
  if (!Schema.is(cadenceSchema)(value)) return;
  const transaction = collection.has("cadence")
    ? collection.update("cadence", (draft) => {
        if (draft.id === "cadence") draft.cadence = value;
      })
    : collection.insert({ id: "cadence", cadence: value });
  await transaction.isPersisted.promise;
}

/** Snapshot the whole unread range before advancing, even when the reader
 * opens the dialog while the initial KV request is still in flight. */
export function markChangelogSeen(
  onRead: (unread: typeof releases) => void,
): void {
  if (!snapshot.ready) {
    const unsubscribe = subscribe(() => {
      unsubscribe();
      markChangelogSeen(onRead);
    });
    return;
  }
  onRead(snapshot.unread);
  const latest = snapshot.unread[0];
  if (!latest) return;
  collection.update("cursor", (draft) => {
    if (draft.id === "cursor") draft.lastSeenVersion = latest.version;
  });
}

// --- Reactive read -----------------------------------------------------------
// subscribeChanges + useSyncExternalStore, never useLiveQuery -- it hard-fails
// the `/` prerender, and the badge lives in the header, which prerenders.
// Readiness rides `toArrayWhenReady()` because a collection that loads to zero
// rows emits no change and would leave a row-only subscription waiting forever.

const HIDDEN = {
  ready: false,
  version: null,
  cadence: "daily",
  today: "",
  unread: [],
  count: 0,
} as const;

type ChangelogSnapshot = {
  ready: boolean;
  version: string | null;
  cadence: Cadence;
  today: string;
  unread: typeof releases;
  count: number;
};
let snapshot: ChangelogSnapshot = HIDDEN;
let collectionReady = false;
const listeners = new Set<() => void>();
let started = false;
/** At most one silent seed per session, so a rejected kv write (offline) can't
 *  become a retry loop against the optimistic rollback. */
let seeded = false;

function rebuild() {
  if (!collectionReady) return;
  const cursor = collection.get("cursor");
  const preference = collection.get("cadence");
  const version = cursor?.id === "cursor" ? cursor.lastSeenVersion : null;
  const cadence = preference?.id === "cadence" ? preference.cadence : "daily";
  const today = chicagoDay(new Date());
  // Referential stability: useSyncExternalStore re-renders on identity change.
  if (
    snapshot.today === today &&
    snapshot.version === version &&
    snapshot.cadence === cadence
  )
    return;
  const unread = releases.slice(0, unseenCount(releases, version));
  snapshot = {
    ready: true,
    version,
    cadence,
    today,
    unread,
    count: badgeCount(unread, cadence, today),
  };
  for (const l of listeners) l();

  // Ready with no row = a user who has never seen the badge. Adopt the current
  // release as already-read, and say nothing.
  if (!cursor && latestVersion && !seeded) {
    seeded = true;
    collection.insert({ id: "cursor", lastSeenVersion: latestVersion });
  }
}

function ensureStarted() {
  if (started || !hasWindow()) return;
  started = true;
  // One clock for both headers and the dialog, including tabs left open overnight.
  window.setInterval(rebuild, 60_000);
  document.addEventListener("visibilitychange", rebuild);
  collection.subscribeChanges(() => rebuild(), {
    includeInitialState: true,
  });
  void collection
    .toArrayWhenReady()
    .then(() => {
      collectionReady = true;
      rebuild();
    })
    // A kv fetch that never lands leaves the badge hidden. Fail closed: a badge
    // we can't justify is worse than no badge.
    .catch(() => {});
}

function subscribe(cb: () => void): () => void {
  ensureStarted();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot() {
  ensureStarted();
  return snapshot;
}

export function useChangelog() {
  return useSyncExternalStore(subscribe, getSnapshot, () => HIDDEN);
}

export function useUnseenReleaseCount(): number {
  return useChangelog().count;
}
