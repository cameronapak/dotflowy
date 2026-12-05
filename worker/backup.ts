/**
 * Off-site backup of per-user Durable Object outlines to R2 (ticket #221,
 * map #151; research in #155). Keys, sweep targeting, snapshot validation,
 * and paginated purge can be tested without a DO or R2 (worker/backup.test.ts).
 * The DO RPCs live in worker/outline-do.ts; the cron sweep and admin routes
 * in worker/index.ts. Operator steps in
 * docs/runbooks/offsite-backup-r2.md.
 */

import { Effect, Schema } from "effect";

import { NodeSchema } from "../src/data/wire-schema";

/** Bump when the snapshot shape changes; the restore path refuses a version it
 *  doesn't know rather than guessing at a partial read. */
export const SNAPSHOT_VERSION = 2;

export function isSupportedSnapshotVersion(version: number): boolean {
  return version === 1 || version === SNAPSHOT_VERSION;
}

/**
 * A kv side-collection row exactly as the DO's SQLite stores it: `value` stays
 * the RAW stored JSON TEXT (never parsed on export, inserted verbatim on
 * restore), so a snapshot round-trips the kv table byte-for-byte and this
 * module never needs to know any side-collection's shape.
 */
export const SnapshotKvRowSchema = Schema.Struct({
  collection: Schema.String,
  key: Schema.String,
  value: Schema.String,
  updatedAt: Schema.Number,
});
export type SnapshotKvRow = Schema.Schema.Type<typeof SnapshotKvRowSchema>;

/**
 * One user's whole outline as exported to R2. `nodes` reuses the shared wire
 * `NodeSchema` (the same leaf the client and the DO already derive from, ADR
 * 0014), so a snapshot a stale export wrote with a missing field is rejected at
 * the restore boundary instead of inserting `undefined` into SQLite. `seq` +
 * `exportedAt` are observability metadata, not restore inputs.
 */
const SnapshotFields = {
  exportedAt: Schema.Number,
  seq: Schema.Number,
  kv: Schema.Array(SnapshotKvRowSchema),
};

const CurrentOutlineSnapshotSchema = Schema.Struct({
  version: Schema.Literal(SNAPSHOT_VERSION),
  ...SnapshotFields,
  nodes: Schema.Array(NodeSchema),
});

// Version 1 predates owner locks. Compatibility belongs only at this persisted
// backup boundary; current wire nodes remain strict and always require locked.
const LegacySnapshotNodeSchema = Schema.Struct({
  ...NodeSchema.fields,
  locked: NodeSchema.fields.locked.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
});

const LegacyOutlineSnapshotSchema = Schema.Struct({
  version: Schema.Literal(1),
  ...SnapshotFields,
  nodes: Schema.Array(LegacySnapshotNodeSchema),
});

export const OutlineSnapshotSchema = Schema.Union([
  CurrentOutlineSnapshotSchema,
  LegacyOutlineSnapshotSchema,
]);
export type OutlineSnapshot = Schema.Schema.Type<typeof OutlineSnapshotSchema>;

/** The UTC calendar date a sweep runs on — one object per DO per day; a re-run
 *  the same day overwrites (idempotent), never duplicates. */
export function utcDateKey(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** Does a restore request's `date` name a sweep object (`YYYY-MM-DD`)? Checked
 *  at the route so a stray path fragment can never reach the R2 key template. */
export function isBackupDateKey(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

/** R2 key prefix for one DO's snapshots (also the list-backups query prefix).
 *  Keyed by the DO NAME (`resolveUserId`'s output — the owner's account maps to
 *  `'default'`), i.e. by what was actually exported, so an OWNER_USER_ID change
 *  can't strand a backup under an id that no longer routes to that data. */
export function backupPrefix(doName: string): string {
  return `backups/${doName}/`;
}

/** The key for an already-shape-checked `YYYY-MM-DD` date string. Pure string
 *  concatenation on purpose: routing a date the operator typed through
 *  `Date.parse` would turn a calendar-invalid shape like `2026-02-31` into
 *  `new Date(NaN).toISOString()` — a thrown RangeError (a 500) instead of the
 *  clean "no backup at <key>" 400 the restore route answers with. */
export function backupKeyForDate(doName: string, date: string): string {
  return `${backupPrefix(doName)}${date}.json`;
}

export function backupKey(doName: string, at: number): string {
  return backupKeyForDate(doName, utcDateKey(at));
}

/** Serialize a single outline's R2 writes and purge without blocking DO input. */
export class OutlineBackupQueue {
  private tail = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

type BackupPage = { objects: { key: string }[] } & (
  | { truncated: false }
  | { truncated: true; cursor: string }
);

interface BackupPurgeBucket {
  list(options: { prefix: string; cursor?: string }): Promise<BackupPage>;
  delete(keys: string[]): Promise<void>;
}

export async function deleteOutlineBackups(
  bucket: BackupPurgeBucket,
  doName: string,
): Promise<void> {
  const prefix = backupPrefix(doName);
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    if (page.objects.length > 0) {
      await bucket.delete(page.objects.map(({ key }) => key));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
}

/**
 * The DO names one sweep must export: every D1 user id mapped through the
 * caller-supplied resolver — the SAME `resolveUserId` the request path and the
 * restore route use, injected so the owner→'default' mapping lives in exactly
 * one place and the sweep's keys can never drift from the keys a restore
 * computes. Deduped in case a stray D1 row ever collides with a resolved
 * name. D1's `user` table is the authoritative id set — deliberately NOT the
 * eventually-consistent DO enumeration API (#155).
 */
export function backupTargets(
  userIds: readonly string[],
  resolveDoName: (userId: string) => string,
): string[] {
  return [...new Set(userIds.map(resolveDoName))];
}
