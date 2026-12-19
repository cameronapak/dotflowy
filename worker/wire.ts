/**
 * The Worker's request-body schemas for /api/nodes and /api/kv — the single
 * source of truth for the Worker's request-body types AND their runtime
 * validation at the trust boundary.
 *
 * Why this file exists: the Worker receives untrusted JSON from the client and
 * forwards it into the per-user Durable Object's SQLite. A malformed body (e.g.
 * an op with no `value`) used to sail through an unchecked `as` cast and
 * dereference `undefined` deep inside the SQLite write loop — a 500 from inside
 * storage. Decoding each body against these schemas at the boundary turns that
 * into a clean typed `BadRequest` (→ 400) before it ever reaches the DO. See
 * docs/adr/0014-validate-the-worker-do-trust-boundary.md.
 *
 * `Node` / `ChangeOp` (and their schemas) come from the shared wire module
 * `../src/data/wire-schema.ts` — the one leaf both the client and the Worker
 * derive from, so the type the DO trusts can never drift from the type the
 * client sends. The request-body wrappers below stay worker-local (the client
 * never decodes a request body). Re-exported so existing importers
 * (worker/index.ts, worker/wire.test.ts) keep resolving `Node`/`ChangeOp` here.
 */

import { Schema, Struct } from "effect";

import {
  ChangeOpSchema,
  NodeSchema,
  OutlineSeqSchema,
  WeekStartSchema,
} from "../src/data/wire-schema";
export type { Node } from "../src/data/wire-schema";

// --- Request-body schemas (the /api/nodes + /api/kv trust boundary) ----------

/** POST /api/nodes. Either an atomic structural batch (`ops`) or the legacy
 *  upsert / first-run seed (`nodes`); both optional, an empty body is a no-op. */
export const NodesPostBody = Schema.Struct({
  ops: Schema.optional(Schema.Array(ChangeOpSchema)),
  nodes: Schema.optional(Schema.Array(NodeSchema)),
  clientId: Schema.optional(Schema.String),
  expectedSeq: Schema.optional(OutlineSeqSchema),
  baseSeq: Schema.optional(OutlineSeqSchema),
  batchId: Schema.optional(Schema.String.check(Schema.isUUID())),
});

// Unknown fields remain ignored. Node identity and write-once provenance are
// never PATCH-writable; every other value uses the canonical Node validator.
export const NodeChangesSchema = NodeSchema.mapFields((fields) =>
  Struct.map(Struct.omit(fields, ["id", "origin"]), Schema.optionalKey),
);

export const NodesPatchBody = Schema.Struct({
  receipt: Schema.optional(
    Schema.Struct({
      id: Schema.String.check(Schema.isUUID()),
      since: OutlineSeqSchema,
    }),
  ),
  updates: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      changes: NodeChangesSchema,
      expectedText: Schema.optional(Schema.String),
    }),
  ),
  clientId: Schema.optional(Schema.String),
});

/** DELETE /api/nodes. */
export const NodesDeleteBody = Schema.Struct({
  ids: Schema.Array(Schema.String),
  clientId: Schema.optional(Schema.String),
});

/** POST /api/kv?op=claim — atomic get-or-create on one key. */
export const KvClaimBody = Schema.Struct({
  key: Schema.String,
  value: Schema.Unknown,
});

/** POST /api/kv — batch upsert of side-collection rows. */
export const KvUpsertBody = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({ key: Schema.String, value: Schema.Unknown }),
  ),
});

/** DELETE /api/kv. */
export const KvDeleteBody = Schema.Struct({
  keys: Schema.Array(Schema.String),
});

/** POST /api/daily/week-start — atomically change calendar meaning and migrate
 *  the derived Daily scaffold in the caller's per-user Durable Object. */
export const WeekStartPostBody = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("canonicalize") }),
  Schema.Struct({
    operation: Schema.Literal("set"),
    weekStart: WeekStartSchema,
  }),
]);

/** POST /api/admin/announce — email the launch "Dotflowy is open" blast (#294).
 *  Admin-gated in the route (session + ADMIN_USER_IDS). Provide `emails` to announce to
 *  specific addresses, or `all`/`limit` to pull not-yet-notified waitlist rows.
 *  The schema only guards shape; targeting + idempotent stamping live in the
 *  route (runAnnounceBatch -> sendAnnouncements). */
export const AdminAnnouncePostBody = Schema.Struct({
  emails: Schema.optional(Schema.Array(Schema.String)),
  all: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Number),
});

/** POST /api/admin/restore — restore one user's outline to a point in time via
 *  the DO's 30-day PITR (#220). Admin-gated in the route (session + ADMIN_EMAILS).
 *  Identify the user by `email` OR `userId`; restore to a time (`at`, epoch ms or
 *  ISO string) OR a raw `bookmark` (the undo path). The schema only guards shape —
 *  the exactly-one-of rules and the 30-day window are validated in the route
 *  (resolveRestorePoint) and mapped to a clean 400. */
export const AdminRestorePostBody = Schema.Struct({
  email: Schema.optional(Schema.String),
  userId: Schema.optional(Schema.String),
  at: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  bookmark: Schema.optional(Schema.String),
});

/** Restore one user from an R2 snapshot (#221): the target (exactly one of
 *  userId/email, enforced in the route like the PITR restore) plus the UTC
 *  calendar date of the backup object to load (shape-checked in the route via
 *  `isBackupDateKey` — pure, worker/backup.ts). */
export const AdminSnapshotRestorePostBody = Schema.Struct({
  email: Schema.optional(Schema.String),
  userId: Schema.optional(Schema.String),
  date: Schema.String,
});
