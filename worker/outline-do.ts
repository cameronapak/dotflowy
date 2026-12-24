/// <reference types="@cloudflare/workers-types" />

import { DurableObject } from "cloudflare:workers";
import { Schema } from "effect";

import type { SourceFact } from "../src/data/source-apps";
import type {
  CalendarSyncState,
  ChangeFrame,
  ChangeOp,
  Node,
  ServerMessage,
} from "../src/data/wire-schema";
import type { OutlineSnapshot, SnapshotKvRow } from "./backup";
import type {
  CaptureInput,
  CaptureReceipt,
  CaptureResult,
} from "./capture-input";
import type { NodesPatchBody, StoredActionBody, StoredTextBody } from "./wire";

import manifest from "../changelog/manifest.json" with { type: "json" };
import {
  DEFAULT_WEEK_START,
  PROTECTED_SCAFFOLD_KINDS,
  dayKeyToScaffoldChain,
  scaffoldKeyKind,
  type WeekStart,
} from "../src/data/date-links";
import { fileMarkdown, PRO_FILE_BYTES } from "../src/data/images";
import {
  parseMarkdownForest,
  PASTE_MAX_NODES,
} from "../src/data/markdown-import";
import { initialTips, mergeTips, tipProgress } from "../src/data/tip-progress";
import { buildTreeIndex, childrenOf, createNode } from "../src/data/tree";
import {
  planWeekStartMigration,
  type DailyIndexRow,
} from "../src/data/week-start-migration";
import {
  sameAuthoring,
  SourceLinkSchema,
  sourceFact,
  type SourceLink,
  WeekStartPreferenceSchema,
} from "../src/data/wire-schema";
import {
  OutlineBackupQueue,
  SNAPSHOT_VERSION,
  backupKey,
  deleteOutlineBackups,
} from "./backup";
import { captureDigest } from "./capture-input";
import {
  canResumeChangelog,
  MAX_FRAME_OPS,
  planChangeFrames,
} from "./changelog";
import { recoveryMode, resolveUserId, type RecoveryEnv } from "./identity";
import {
  attachmentTokens,
  manageImages,
  purgeAccountImages,
  readUpload,
  type ImageAction,
} from "./images";
import { validateLockedPatches, validateLockedWrite } from "./lock-policy";
import {
  armHistoryExpiry,
  clearNodeHistory,
  expireNodeHistory,
  forgetNodeHistory,
  type HistoryChannel,
  initializeNodeHistory,
  type NodeHistoryCursor,
  readNodeHistory,
  readRestoreImage,
  recordNodeHistory,
  type TextRestore,
  versionText,
} from "./node-history";
import { legacyNumberedFrame, touchesNumbered } from "./numbered-compat";
import { actionTargets, planOfflineAction } from "./offline-action";
import { planAddSubtreeToDaily, rebaseSplit } from "./outline-ops";
import { batchExceedsNodeLimit, countNetGrowth } from "./plan";
import { assertSafeRestore, type RestorePoint } from "./restore";
import { searchSnapshot, type SearchInput } from "./search";
import { APP_VERSION } from "./version";
import { NodeChangesSchema } from "./wire";

// The wire types (`Node`, `ChangeOp`, `ChangeFrame`, `ServerMessage`) come from
// the shared wire module — the one leaf the client and the Worker both derive
// from, so the DO can't drift from what the client sends. Re-export the two the
// existing importers (worker/index.ts) resolve from here.
export type { ChangeOp, Node };

function changesAuthoring(
  current: readonly Node[],
  ops: readonly ChangeOp[],
): boolean {
  const updates = new Map<string, Node>();
  for (const op of ops) {
    if (op.op !== "update") return true;
    const previous = updates.get(op.value.id);
    if (previous && !sameAuthoring(previous, op.value)) return true;
    updates.set(op.value.id, op.value);
  }
  return current.some((node) => {
    const next = updates.get(node.id);
    return next && !sameAuthoring(node, next);
  });
}

/** A row as stored in the DO's SQLite — booleans are 0/1 integers, and there is
 *  no `owner` column: the DO instance *is* the owner scope. */
interface NodeRow {
  id: string;
  parentId: string | null;
  prevSiblingId: string | null;
  text: string;
  isTask: number;
  completed: number;
  collapsed: number;
  bookmarkedAt: number | null;
  locked: number;
  mirrorOf: string | null;
  createdAt: number;
  updatedAt: number;
  origin: string | null;
  kind: string | null;
}

/** A side-collection row, as carried during the one-time D1 import. */
export interface KvRow {
  collection: string;
  key: string;
  value: unknown;
}

/** A kv claim value: the candidate row, narrowed to what callers store today
 *  (the daily-index claim). Extending to richer side-collection payloads means
 *  widening this owner contract, not passing untyped JSON. */
export interface KvClaim {
  key: string;
  nodeId: string;
}

export type WeekStartMigrationResult =
  | { weekStart: WeekStart; seq: number }
  | { error: "node_limit" | "locked" };

type SqlVal = string | number | null;

/** One decoded PATCH update as the Worker's boundary schema produced it
 *  (the changes record is open; the DO filters it against its
 *  writable-column allowlist at the write). */
type PatchUpdate = (typeof NodesPatchBody.Type)["updates"][number];
/** One value from a PATCH changes record, still uncoerced. */
type FieldChangeValue = PatchUpdate["changes"][keyof PatchUpdate["changes"]];

// Bind the attempt to the decoded intent, not the delivering tab. Never
// store the text itself in this account's membership-only changelog.
function storedIntentDigest(
  receipt: (typeof StoredTextBody.Type)["receipt"],
  intent:
    | (typeof StoredTextBody.Type)["storedText"]
    | (typeof StoredActionBody.Type)["storedAction"],
) {
  return captureDigest(
    JSON.stringify([receipt.since, intent, ...(receipt.creates ?? [])]),
  );
}

/** Columns a client may write, and which of them are stored as 0/1 booleans.
 *  The dynamic PATCH builds its SQL only from this allowlist, so it can't be
 *  injected. */
const BOOL_COLUMNS = new Set(["isTask", "completed", "collapsed", "locked"]);
const WRITABLE_COLUMNS = new Set(Object.keys(NodeChangesSchema.fields));
const releaseOrder = new Map(
  manifest.releases.map(({ version }, index) => [version, index]),
);
const isCursor = Schema.is(
  Schema.Struct({
    id: Schema.Literal("cursor"),
    lastSeenVersion: Schema.String,
  }),
);

// Legacy membership markers can look like complete inserts/deletes while
// omitting updates in the same commit. Only replay explicitly complete rows.
const DeliveryMarker = Schema.Union([
  Schema.Struct({
    v: Schema.Literal(2),
    op: Schema.Literal("delete"),
    key: Schema.NonEmptyString,
  }),
  Schema.Struct({
    v: Schema.Literal(2),
    op: Schema.Literals(["insert", "update"]),
    value: Schema.Struct({ id: Schema.NonEmptyString }),
  }),
]);
const decodeMarkers = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(DeliveryMarker)),
);

// --- Realtime sync protocol -------------------------------------------------
// `ChangeFrame` (the unit recordChange returns to broadcastChange — the SQL
// commit and the WS broadcast are two steps so the broadcast only fires
// post-commit) and `ServerMessage` (the DO→client frames) are imported from the
// shared wire module above, so the DO can't drift from the client's decoder.
// `HelloMessage` is worker-inbound-only, so it stays local.

/** client -> DO. The only inbound message: the handshake, carrying the client's
 *  last-applied seq (null on a fresh/forced-resync connect). */
interface HelloMessage {
  type: "hello";
  since: number | null;
  numbered?: boolean;
  clientId?: string;
}

/** How many recent change frames the DO retains for reconnect replay. A client
 *  offline past this many edits falls back to a full snapshot. */
const CHANGELOG_KEEP = 1000;

/** Delay before `ctx.abort()` fires the armed point-in-time restore. The restore
 *  is already persisted by `onNextSessionRestoreBookmark`, so this only has to
 *  outlast the RPC response leaving the DO — a botched abort still applies on the
 *  next natural restart. See `restoreToTime`. */
const RESTORE_ABORT_DELAY_MS = 1000;

function rowToNode(r: NodeRow): Node {
  return {
    id: r.id,
    parentId: r.parentId,
    prevSiblingId: r.prevSiblingId,
    text: r.text,
    isTask: !!r.isTask,
    completed: !!r.completed,
    collapsed: !!r.collapsed,
    bookmarkedAt: r.bookmarkedAt,
    locked: !!r.locked,
    mirrorOf: r.mirrorOf,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    origin: r.origin,
    // The column is a plain TEXT, so narrow it back to the literal union: an
    // unrecognized value reads as a bullet rather than escaping into a frame the
    // client's `ServerMessageSchema` would then reject.
    kind:
      r.kind === "paragraph" || r.kind === "embed" || r.kind === "numbered"
        ? r.kind
        : null,
  };
}

function toSqlValue(key: string, value: FieldChangeValue): SqlVal {
  if (BOOL_COLUMNS.has(key)) return value ? 1 : 0;
  // SAFETY: after the bool branch, value is a Schema-decoded ChangeOp field: string, number, or null, the whole SqlVal set.
  return (value ?? null) as SqlVal;
}

interface Env extends RecoveryEnv {
  BACKUPS: R2Bucket;
  IMAGES: R2Bucket;
  USER_OUTLINE: DurableObjectNamespace;
  OWNER_USER_ID?: string;
  /** Sentry DSN (Worker secret), read by the Sentry DO wrapper in
   *  worker/index.ts (#227). Unset => error monitoring is dormant. */
  SENTRY_DSN?: string;
}

// Multiple outlines can share the same isolate. Reserve at most two full
// upload buffers between them, leaving room for SQLite, R2 and validation.
let uploadBytesInFlight = 0;

/**
 * One Durable Object per user: the user's entire outline plus the plugin
 * side-collections (tag colors, daily index), in a single colocated SQLite.
 *
 * Replaces the per-owner D1 tables. Inside a per-user DO the `owner` column is
 * redundant (the DO is the scope), and the single thread serializes a user's
 * edits across all their devices — which removes the last-write-wins
 * reconciliation the D1 path needed.
 *
 * The HTTP contract the client speaks (/api/nodes, /api/kv) is unchanged: the
 * Worker translates each request into one RPC call below.
 */
export class UserOutlineDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private backupQueue = new OutlineBackupQueue();
  private uploadQueue = new OutlineBackupQueue();
  private deletingImages = new Set<string>();
  private timeline?: string;
  private restoring = false;
  private readonly historyEnabled: boolean;
  private readonly ephemeralDelivery: boolean;
  // Compare only consecutive live writes. An eviction starts a fresh group;
  // a session identifier never belongs in SQLite, a frame or a history page.
  private typing?: {
    session: string;
    id: string;
    seq: number;
    at: number;
    start: number;
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    const account = env.NODE_HISTORY_USER_ID;
    const mode = recoveryMode(
      env,
      env.RECOVERY_MODE === undefined &&
        account &&
        ctx.id.equals(env.USER_OUTLINE.idFromName(resolveUserId(account, env)))
        ? account
        : undefined,
    );
    this.historyEnabled = mode !== "off";
    this.ephemeralDelivery = mode === "active";
    // Schema setup only — never hold blockConcurrencyWhile across external I/O.
    // Runs before any request is served, so no reader ever sees a half-built
    // schema (e.g. getNodes reading a missing `mirrorOf` column).
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      if (this.historyEnabled) {
        ctx.storage.transactionSync(() => initializeNodeHistory(this.sql));
      }
      // Repair a restart between commit and scheduling, even after opt-out.
      await armHistoryExpiry(ctx.storage);
    });
  }

  // Retention continues if capture is later switched off. Only re-arm while
  // there are revisions left, including on an otherwise idle outline.
  async alarm() {
    const next = expireNodeHistory(this.sql, Date.now());
    if (next !== undefined) await this.ctx.storage.setAlarm(next);
  }

  // --- schema migration ------------------------------------------------------
  // Ordered, versioned migrator. `meta.schema_version` records the
  // last-applied step; on construct we run every step `> current`, each inside a
  // `transactionSync`, and bump the version. This replaces the constructor's
  // ad-hoc `CREATE TABLE IF NOT EXISTS` block AND the hand-rolled
  // `PRAGMA table_info` / `ALTER TABLE mirrorOf` dance — schema
  // evolution is now append-only: a change is a new MIGRATIONS entry.

  /** Ordered schema steps. v1 is the IDEMPOTENT BASELINE: a fresh DO and a
   *  pre-versioning deployed DO both read version 0 (absent `schema_version`),
   *  so v1 must be safe on both — it is today's `CREATE TABLE IF NOT EXISTS` set
   *  plus the guarded `mirrorOf` add. From v2 onward every step is guaranteed to
   *  run exactly once, so no future step needs a `PRAGMA`/`IF NOT EXISTS` guard.
   *  (This idempotent-baseline / exactly-once-tail split is the load-bearing
   *  invariant.) */
  private static readonly MIGRATIONS: ReadonlyArray<{
    version: number;
    up: (sql: SqlStorage) => void;
  }> = [
    {
      version: 1,
      up: (sql) => {
        sql.exec(`
          CREATE TABLE IF NOT EXISTS nodes (
            id            TEXT PRIMARY KEY,
            parentId      TEXT,
            prevSiblingId TEXT,
            text          TEXT NOT NULL,
            isTask        INTEGER NOT NULL DEFAULT 0,
            completed     INTEGER NOT NULL DEFAULT 0,
            collapsed     INTEGER NOT NULL DEFAULT 0,
            bookmarkedAt  INTEGER,
            mirrorOf      TEXT,
            createdAt     INTEGER NOT NULL,
            updatedAt     INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parentId);
          CREATE TABLE IF NOT EXISTS kv (
            collection TEXT NOT NULL,
            key        TEXT NOT NULL,
            value      TEXT NOT NULL,
            updatedAt  INTEGER NOT NULL,
            PRIMARY KEY (collection, key)
          );
          CREATE TABLE IF NOT EXISTS meta (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS changelog (
            seq INTEGER PRIMARY KEY,
            ops TEXT NOT NULL
          );
        `);
        // Pre-mirror `nodes` tables (a deployed DO) were created without
        // `mirrorOf`, and `CREATE TABLE IF NOT EXISTS` above no-ops for them.
        // Add the column once, guarded by a column-existence check since SQLite
        // has no `ADD COLUMN IF NOT EXISTS`. A fresh DO already has it from the
        // CREATE, so this skips. The guard lives here (not in a later step)
        // because v1 is the one migration that can meet an already-populated DB.
        // SAFETY: PRAGMA table_info rows always carry a `name` column in SQLite.
        const hasMirrorOf = (
          sql.exec(`PRAGMA table_info(nodes)`).toArray() as Array<{
            name: string;
          }>
        ).some((c) => c.name === "mirrorOf");
        if (!hasMirrorOf)
          sql.exec(`ALTER TABLE nodes ADD COLUMN mirrorOf TEXT`);
      },
    },
    {
      // Node provenance (write-once): who created a node. NULL = human (every
      // pre-existing row backfills to NULL, the correct "made by the user"
      // default); a harness name = an agent via MCP. Exactly-once tail step, so
      // no existence guard needed. ADD COLUMN defaults existing rows
      // to NULL, which is exactly the semantics we want.
      version: 2,
      up: (sql) => {
        sql.exec(`ALTER TABLE nodes ADD COLUMN origin TEXT`);
      },
    },
    {
      // Node kind: NULL = a bullet or a task (per `isTask`), which is
      // exactly what every pre-existing row is, so ADD COLUMN's NULL default is
      // the correct backfill. Exactly-once tail step, no existence guard.
      version: 3,
      up: (sql) => {
        sql.exec(`ALTER TABLE nodes ADD COLUMN kind TEXT`);
      },
    },
    {
      // Per-page write correlation. NULL marks retained rows written by old
      // clients and non-browser callers, which remain genuine external changes.
      version: 4,
      up: (sql) => {
        sql.exec(`ALTER TABLE changelog ADD COLUMN clientId TEXT`);
      },
    },
    {
      // Exactly-once capture attempts: one row per attemptId so a
      // retried shortcut captures once, with the fingerprint that detects an
      // attempt ID reused for different content.
      version: 5,
      up: (sql) => {
        sql.exec(`CREATE TABLE capture_receipt (
          attemptId TEXT PRIMARY KEY,
          fingerprint TEXT NOT NULL,
          nodeId TEXT NOT NULL,
          dailyNoteId TEXT NOT NULL,
          date TEXT NOT NULL,
          createdAt INTEGER NOT NULL
        )`);
      },
    },
    {
      // Owner-controlled subtree locking. Existing nodes are
      // unlocked; descendants derive effective state without row rewrites.
      version: 6,
      up: (sql) => {
        sql.exec(
          `ALTER TABLE nodes ADD COLUMN locked INTEGER NOT NULL DEFAULT 0`,
        );
      },
    },
    {
      version: 7,
      up: (sql) => {
        sql.exec("ALTER TABLE changelog ADD COLUMN patchId TEXT");
        sql.exec(
          "CREATE UNIQUE INDEX changelog_patch ON changelog(patchId) WHERE patchId IS NOT NULL",
        );
      },
    },
    {
      version: 8,
      up: (sql) => {
        // Older frames cannot prove they changed only browsing state.
        sql.exec(
          "ALTER TABLE changelog ADD COLUMN authoring INTEGER NOT NULL DEFAULT 1",
        );
      },
    },
  ];

  /** Run every migration newer than the recorded schema version, each atomically
   *  (its DDL + the version bump commit together or roll back together). */
  private migrate(): void {
    // Bootstrap: `meta` must exist before we can read the version. Idempotent —
    // a fresh DO has no tables; a deployed DO already has `meta` populated.
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    );
    const current = this.schemaVersion();
    for (const step of UserOutlineDO.MIGRATIONS) {
      if (step.version <= current) continue;
      this.ctx.storage.transactionSync(() => {
        step.up(this.sql);
        this.sql.exec(
          "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          String(step.version),
        );
      });
    }
  }

  /** The last-applied schema version (0 if never migrated / pre-versioning).
   *  Same meta single-column read shape as `currentSeq`. */
  private schemaVersion(): number {
    const row = this.sql
      .exec<{ value: string }>(
        "SELECT value FROM meta WHERE key = 'schema_version'",
      )
      .toArray()[0];
    return row ? Number(row.value) : 0;
  }

  /** Run a read query and return its rows as `T[]`. The one seam for the
   *  wide-row reads that need the runtime-shape cast — it replaces the inline
   *  `as unknown as NodeRow[]` at the `nodes` SELECT sites (`getNodes`,
   *  `patchNodes`). The narrow single-column reads elsewhere
   *  (`currentSeq`, `getKv`, `initialFrame`, …) keep using the type-checked
   *  `exec<{…}>()` overload, which needs no cast. */
  private readRows<T>(query: string, ...params: SqlVal[]): T[] {
    // SAFETY: each caller's SELECT column list defines T; every call site's column list matches its T.
    return this.sql.exec(query, ...params).toArray() as T[];
  }

  // --- nodes -----------------------------------------------------------------

  private sourceLinks() {
    return this.getKv("source-links").filter(Schema.is(SourceLinkSchema));
  }

  search(input: typeof SearchInput.Type) {
    const sources = /source:|has:source-link/i.test(input.query);
    const sourceFacts = new Map<string, SourceFact>();
    for (const link of sources ? this.sourceLinks() : []) {
      const fact = sourceFact(link);
      if (fact) sourceFacts.set(link.nodeId, fact);
    }
    // Keep date assignments and their nodes in the same synchronous read.
    return searchSnapshot(
      input,
      this.getNodes(),
      sourceFacts,
      input.startDate !== undefined ? this.getKv("daily-index") : undefined,
    );
  }

  getNodes(): Node[] {
    return this.readRows<NodeRow>(
      "SELECT id, parentId, prevSiblingId, text, isTask, completed, collapsed, bookmarkedAt, locked, mirrorOf, createdAt, updatedAt, origin, kind FROM nodes",
    ).map(rowToNode);
  }

  getNodesWithSeq() {
    return { nodes: this.getNodes(), seq: this.currentSeq() };
  }

  // PITR rewinds all local storage, including meta and the receipt log. Keep
  // just the random timeline ID outside the rollback domain. The same queue
  // serializes issuance, replay, restore and wipe without blocking live reads.
  private timelineKey() {
    return `recovery-timelines/${this.ctx.id.toString()}`;
  }

  private async assertRecoverable() {
    if (this.restoring || (await this.ctx.storage.get("backups-erased")))
      throw new Error("Recovery unavailable");
  }

  private async recoveryTimeline() {
    await this.assertRecoverable();
    if (this.timeline) return this.timeline;
    const object = await this.env.BACKUPS.get(this.timelineKey());
    const id = object
      ? Schema.decodeSync(Schema.String.check(Schema.isUUID()))(
          await object.text(),
        )
      : crypto.randomUUID();
    // Persist enrollment first so disabling replay cannot bypass invalidation.
    this.sql.exec(
      "INSERT OR IGNORE INTO meta (key,value) VALUES ('recovery_enrolled','1')",
    );
    // Optional recovery schema, not a migration for every outline. Refusals
    // have no sequence or frame of their own and must survive DO eviction.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS stored_refusal (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, since INTEGER NOT NULL,
      reason TEXT NOT NULL CHECK(reason IN ('stale','locked','limit'))
    ) WITHOUT ROWID`);
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS refusal_base ON stored_refusal(since)",
    );
    if (!object) await this.env.BACKUPS.put(this.timelineKey(), id);
    this.timeline = id;
    return id;
  }

  recoverySnapshot(previousTimeline?: string | null, since?: number) {
    return this.backupQueue.run(async () => {
      const timeline = await this.recoveryTimeline();
      if (timeline === previousTimeline && since !== undefined) {
        const seq = this.currentSeq();
        const changes =
          since === seq ? [] : this.resumeUpdates(since, seq, true);
        if (changes) return { timeline, seq, changes };
      }
      return { ...this.getNodesWithSeq(), timeline };
    });
  }

  // A restore can reuse the cursor, text and even an earlier receipt. Keep
  // the comparison and synchronous commit in one turn of the restore queue.
  private liveWrite<T>(timeline: string | undefined, commit: () => T) {
    if (timeline === undefined) return commit();
    return this.backupQueue.run(async () => {
      if (
        !this.ephemeralDelivery ||
        this.restoring ||
        timeline !== (await this.recoveryTimeline())
      )
        return "stale" as const;
      return commit();
    });
  }

  livePatch(
    timeline: string | undefined,
    ...args: Parameters<UserOutlineDO["patchNodes"]>
  ) {
    return this.liveWrite(timeline, () => this.patchNodes(...args));
  }

  liveBatch(
    timeline: string | undefined,
    ...args: Parameters<UserOutlineDO["applyBatchGated"]>
  ) {
    return this.liveWrite(timeline, () => this.applyBatchGated(...args));
  }

  liveUpsert(
    timeline: string | undefined,
    ...args: Parameters<UserOutlineDO["upsertNodesGated"]>
  ) {
    return this.liveWrite(timeline, () => this.upsertNodesGated(...args));
  }

  liveDelete(
    timeline: string | undefined,
    ...args: Parameters<UserOutlineDO["deleteNodes"]>
  ) {
    return this.liveWrite(timeline, () => this.deleteNodes(...args));
  }

  patchStoredText(edit: typeof StoredTextBody.Type) {
    return this.backupQueue.run(async () => {
      if (edit.timeline !== (await this.recoveryTimeline()))
        return "stale" as const;
      const { storedText, receipt, clientId } = edit;
      const digest = await storedIntentDigest(receipt, storedText);
      return this.patchNodes([storedText], clientId, false, true, {
        ...receipt,
        id: `text:${receipt.id.toLowerCase()}`,
        stored: { nodeId: storedText.id, digest },
      });
    });
  }

  applyStoredAction(edit: typeof StoredActionBody.Type, limit: number | null) {
    return this.backupQueue.run(async () => {
      if (edit.timeline !== (await this.recoveryTimeline()))
        return "stale" as const;
      const { storedAction: action, receipt, clientId } = edit;
      const id = `action:${receipt.id.toLowerCase()}`;
      const digest = await storedIntentDigest(receipt, action);
      this.assertWritable();
      const frames = this.storedTransaction(
        { ...receipt, id },
        digest,
        actionTargets(action),
        (patchId) => {
          const current = this.getNodes();
          const ops = planOfflineAction(
            current,
            action,
            Date.now(),
            this.protectedScaffoldIds(),
          );
          if (!ops) return "stale" as const;
          return this.commitBrowserBatch(
            current,
            ops,
            limit,
            clientId,
            patchId,
          );
        },
      );
      if (frames === null || frames === "stale" || frames === "locked")
        return frames;
      if ("seq" in frames) return frames.seq;
      return this.broadcastChange(frames);
    });
  }

  private async invalidateTimeline() {
    if (!this.metaValue("recovery_enrolled")) return;
    this.timeline = undefined;
    await this.env.BACKUPS.delete(this.timelineKey());
  }

  // Internal recovery can inspect deleted nodes. The disposable browser view
  // must instead resolve the live bullet, its revisions and seq in one turn.
  nodeHistory(
    id: string,
    cursor?: NodeHistoryCursor & { timeline: string },
    scope?: "live",
  ) {
    return this.backupQueue.run(async () => {
      if (!this.historyEnabled) return null;
      const timeline = await this.recoveryTimeline();
      if (cursor && cursor.timeline !== timeline) return null;
      const now = Date.now();
      let currentText: string | null = null;
      if (scope === "live") {
        const [row] = this.readRows<NodeRow>(
          "SELECT * FROM nodes WHERE id = ?",
          id,
        );
        if (!row || this.protectedScaffoldIds().has(id)) return null;
        currentText = versionText(rowToNode(row));
        if (currentText === null) return null;
        if (
          cursor &&
          (cursor.nodeId !== id ||
            !readRestoreImage(this.sql, { ...cursor, side: "after" }, now))
        )
          return null;
      }
      const { revisions, nextCursor } = readNodeHistory(
        this.sql,
        id,
        now,
        cursor,
        scope === "live",
      );
      return {
        timeline,
        seq: this.currentSeq(),
        currentText,
        revisions,
        nextCursor: nextCursor && { ...nextCursor, timeline },
      };
    });
  }

  // This is a new edit of a live bullet, not a rewind of
  // the outline. The reviewed cursor covers peers' changes to any node.
  restoreNodeText(review: TextRestore, scope?: "live") {
    return this.backupQueue.run(async () => {
      if (
        !this.historyEnabled ||
        review.timeline !== (await this.recoveryTimeline())
      )
        return "stale" as const;
      const frames = this.ctx.storage.transactionSync(() => {
        this.assertWritable();
        if (
          review.expectedSeq !== this.currentSeq() ||
          review.seq > review.expectedSeq
        )
          return "stale" as const;
        const now = Date.now();
        const image = readRestoreImage(this.sql, review, now);
        if (!image) return "stale" as const;
        const unavailable =
          scope === "live" ? ("unavailable" as const) : ("stale" as const);
        if (this.protectedScaffoldIds().has(review.nodeId)) return unavailable;
        const current = this.getNodes();
        const node = current.find((n) => n.id === review.nodeId);
        if (!node || versionText(node) === null || versionText(image) === null)
          return unavailable;
        if (node.text === image.text) return "stale" as const;
        const value = { ...node, text: image.text, updatedAt: now };
        if (validateLockedWrite(current, [{ op: "update", value }]))
          return "locked" as const;
        return this.recordChange([this.putNode(value)], undefined, {
          history: { channel: "history-restore", before: current },
        });
      });
      if (frames === "stale" || frames === "locked" || frames === "unavailable")
        return frames;
      return this.broadcastChange(frames);
    });
  }

  // Internal only. No browser or agent operation can invoke permanent removal.
  forgetDeletedNode(id: string, review: { timeline: string; seq: number }) {
    return this.backupQueue.run(async () => {
      if (
        !this.historyEnabled ||
        review.timeline !== (await this.recoveryTimeline())
      )
        return false;
      // An unavailable or non-advancing bookmark cannot prove the removal
      // made it into a restore point. Keep the pending fence in that case.
      const before = await this.ctx.storage
        .getCurrentBookmark()
        .catch(() => null);
      const forgotten = this.ctx.storage.transactionSync(() => {
        this.assertWritable();
        if (review.seq !== this.currentSeq() || this.nodeExists(id))
          return false;
        if (!forgetNodeHistory(this.sql, id, review.seq, Date.now()))
          return false;
        // Removal also erased membership evidence. Honor its new resume floor for retries.
        this.sql.exec("DELETE FROM meta WHERE key = 'retry_floor'");
        return true;
      });
      if (forgotten && before) {
        await this.ctx.storage.sync();
        const bookmark = await this.ctx.storage
          .getCurrentBookmark()
          .catch(() => null);
        if (bookmark && bookmark > before)
          this.sql.exec(
            "UPDATE meta SET value = ? WHERE key = 'last_removal'",
            bookmark,
          );
      }
      return forgotten;
    });
  }

  /** Upsert one node into SQLite and return the change op describing it (insert
   *  for a new id, update for an existing one). Shared by upsertNodes (one frame
   *  per call) and applyBatch (many ops, one frame). One indexed point-lookup
   *  picks insert vs update so the broadcast carries the right ChangeMessage
   *  type (the client's sync layer distinguishes them). */
  private putNode(n: Node): ChangeOp {
    const existed =
      this.sql.exec("SELECT 1 FROM nodes WHERE id = ?", n.id).toArray().length >
      0;
    // `origin` is WRITE-ONCE: it's in the INSERT column list but deliberately
    // absent from the ON CONFLICT SET, so a later upsert (a move/reparent that
    // re-puts the full node) can never flip a node's provenance. Existing rows
    // keep whatever they were born with; legacy rows stay NULL (human).
    this.sql.exec(
      `INSERT INTO nodes (id, parentId, prevSiblingId, text, isTask, completed, collapsed, bookmarkedAt, locked, mirrorOf, createdAt, updatedAt, origin, kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         parentId=excluded.parentId, prevSiblingId=excluded.prevSiblingId, text=excluded.text,
         isTask=excluded.isTask, completed=excluded.completed, collapsed=excluded.collapsed,
         bookmarkedAt=excluded.bookmarkedAt, locked=excluded.locked, mirrorOf=excluded.mirrorOf, updatedAt=excluded.updatedAt,
         kind=excluded.kind`,
      n.id,
      n.parentId,
      n.prevSiblingId,
      n.text,
      n.isTask ? 1 : 0,
      n.completed ? 1 : 0,
      n.collapsed ? 1 : 0,
      n.bookmarkedAt,
      n.locked ? 1 : 0,
      n.mirrorOf,
      n.createdAt,
      n.updatedAt,
      n.origin,
      n.kind,
    );
    return { op: existed ? "update" : "insert", value: n };
  }

  /** Delete one node from SQLite and return its delete op. Shared by deleteNodes
   *  and applyBatch. */
  private deleteNodeRow(id: string): ChangeOp {
    this.sql.exec("DELETE FROM nodes WHERE id = ?", id);
    this.deleteKv("source-links", [id]);
    return { op: "delete", key: id };
  }

  upsertNodes(nodes: readonly Node[]): void {
    this.assertWritable();
    const ops = nodes.map((value) => ({ op: "update" as const, value }));
    const violation = validateLockedWrite(this.getNodes(), ops);
    if (violation) throw new Error(`NODE_LOCKED: ${violation.reason}`);
    this.broadcastChange(
      this.ctx.storage.transactionSync(() =>
        this.recordChange(nodes.map((n) => this.putNode(n))),
      ),
    );
  }

  // --- free-tier node ceiling (#170) -----------------------------------------
  // The DO enforces a numeric cap it is TOLD by its trusted Worker; it never
  // learns what a "plan" is (the Worker resolves that from D1 via getPlan and
  // passes the limit). `null` = unlimited (paid). The check runs INSIDE the
  // write transaction and, on reject, returns without applying — so the commit
  // is a clean no-op and no frame is broadcast (the batch simply didn't happen).
  // Only genuine growth past the ceiling is refused; see batchExceedsNodeLimit.

  /** Total live node rows (the cap counts every node — bullets, tasks, mirrors,
   *  containers). A single indexed COUNT: sub-millisecond even at 17k rows, so no
   *  maintained counter is worth its drift/backfill risk at a 10,000-node cap. */
  private nodeCount(): number {
    const row = this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM nodes")
      .toArray()[0];
    return row?.n ?? 0;
  }

  private nodeExists(id: string): boolean {
    return (
      this.sql.exec("SELECT 1 FROM nodes WHERE id = ?", id).toArray().length > 0
    );
  }

  // An armed rewind will discard any writes before the deferred restart.
  private assertWritable(): void {
    if (this.restoring || this.metaValue("write_freeze") !== null)
      throw new Error("OUTLINE_FROZEN");
  }

  private metaValue(key: string): string | null {
    return (
      this.sql
        .exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
        .toArray()[0]?.value ?? null
    );
  }

  /**
   * `applyBatch`, gated by a free-tier node ceiling. Returns the committed seq,
   * or `null` when the batch would grow the outline past `limit` (the Worker maps
   * that to a 403 the client surfaces). A `null` limit skips the check entirely
   * (paid users take the same path as ungated applyBatch, one extra no-op branch).
   *
   * Growth is counted by `countNetGrowth` via read-only existence probes BEFORE
   * any write: for each DISTINCT id its LAST op wins, so a delete of an absent
   * row, an upsert of an existing id, AND a delete+reinsert of the same id all
   * contribute zero — only ids that end the batch newly-present count as inserts,
   * only ids that end newly-absent as deletes. The decision
   * (batchExceedsNodeLimit) is pure and unit-tested; here we just feed it the two
   * net counts plus the SQLite total. Rejecting writes nothing, so the client's
   * optimistic overlay rolls back cleanly.
   */
  applyBatchGated(
    ops: readonly ChangeOp[],
    limit: number | null,
    clientId?: string,
    expectedSeq?: number,
    allowLockChanges = false,
    supportsNumbered = true,
    baseSeq?: number,
    batchId?: string,
  ): number | null | "stale" | "locked" | "upgrade" {
    this.assertWritable();
    const frames = this.ctx.storage.transactionSync(() => {
      // History replay is conditional on exactly the state it was planned
      // against. This check is inside the write transaction and precedes both
      // cap probes and node writes, so rejection has no observable side effect.
      if (expectedSeq !== undefined && this.currentSeq() !== expectedSeq)
        return "stale" as const;
      // A peer may have joined the halves again. Check the original commit
      // before deciding whether the split still fits the current outline.
      const patchId = batchId === undefined ? undefined : `batch:${batchId}`;
      if (patchId !== undefined) {
        if (baseSeq === undefined) return "stale" as const;
        const prior = this.lookupReceipt(patchId, baseSeq);
        if (prior) return prior;
      }
      const current = this.getNodes();
      // Earlier writes from this page are already in its optimistic view.
      // Across peer edits only replay a split we can prove still fits.
      if (baseSeq !== undefined) {
        const gap = this.currentSeq() - baseSeq;
        if (gap !== 0) {
          if (!clientId || gap < 0 || gap > CHANGELOG_KEEP)
            return "stale" as const;
          const { total, own } = this.sql
            .exec<{ total: number; own: number }>(
              "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE clientId = ?) AS own FROM changelog WHERE seq > ?",
              clientId,
              baseSeq,
            )
            .one();
          if (total !== gap) return "stale" as const;
          if (own !== gap) {
            const split = rebaseSplit(current, ops);
            if (!split) return "stale" as const;
            ops = split;
          }
        }
      }
      if (
        !supportsNumbered &&
        touchesNumbered(
          current,
          ops.map((op) => (op.op === "delete" ? op.key : op.value.id)),
        )
      )
        return "upgrade" as const;
      return this.commitBrowserBatch(
        current,
        ops,
        limit,
        clientId,
        patchId,
        allowLockChanges,
      );
    });
    if (
      frames === null ||
      frames === "stale" ||
      frames === "locked" ||
      frames === "upgrade"
    )
      return frames;
    if ("seq" in frames) return frames.seq;
    return this.broadcastChange(frames);
  }

  // Called only inside the same transaction as planning and receipt lookup.
  private commitBrowserBatch(
    current: readonly Node[],
    ops: readonly ChangeOp[],
    limit: number | null,
    clientId?: string,
    patchId?: string,
    allowLockChanges = false,
  ) {
    if (validateLockedWrite(current, ops, allowLockChanges))
      return "locked" as const;
    if (limit !== null) {
      const { inserts, deletes } = countNetGrowth(ops, (id) =>
        this.nodeExists(id),
      );
      if (batchExceedsNodeLimit(this.nodeCount(), inserts, deletes, limit))
        return null;
    }
    return this.recordChange(
      ops.map((op) =>
        op.op === "delete"
          ? this.deleteNodeRow(op.key)
          : this.putNode(op.value),
      ),
      clientId,
      {
        patchId,
        before: current,
        history: { channel: "browser-batch", before: current },
      },
    );
  }

  /** `upsertNodes`, gated by the same ceiling (the legacy first-run/seed create
   *  path — a raw POST could otherwise bypass the cap the batch path enforces).
   *  Every node is an upsert, so growth = ids not already present; returns false
   *  when applying would exceed the cap (nothing written), true otherwise. */
  upsertNodesGated(
    nodes: readonly Node[],
    limit: number | null,
    clientId?: string,
    supportsNumbered = true,
  ): boolean | "locked" | "upgrade" {
    this.assertWritable();
    const frames = this.ctx.storage.transactionSync(() => {
      const ops = nodes.map((value) => ({ op: "update" as const, value }));
      const current = this.getNodes();
      if (
        !supportsNumbered &&
        touchesNumbered(
          current,
          nodes.map((node) => node.id),
        )
      )
        return "upgrade" as const;
      if (validateLockedWrite(current, ops)) return "locked" as const;
      if (limit !== null) {
        const newIds = new Set<string>();
        for (const n of nodes) if (!this.nodeExists(n.id)) newIds.add(n.id);
        if (batchExceedsNodeLimit(this.nodeCount(), newIds.size, 0, limit))
          return null;
      }
      return this.recordChange(
        nodes.map((node) => this.putNode(node)),
        clientId,
        { history: { channel: "browser-upsert", before: current } },
      );
    });
    if (frames === null) return false;
    if (frames === "locked" || frames === "upgrade") return frames;
    this.broadcastChange(frames);
    return true;
  }

  /**
   * Apply a heterogeneous batch of ops (insert/update/delete) as ONE atomic
   * commit: every SQL write — the ops AND the seq bumps / changelog rows — runs
   * inside a single `transactionSync`, so a throw on any op rolls the whole batch
   * back; only on full commit does `broadcastChange` emit the frames. A batch
   * over 500 ops commits as multiple consecutive-seq changelog rows/frames
   * (chunked `recordChange`, issue #124 — SQLite's 2 MB row cap), but the
   * commit itself is still all-or-nothing. This is the structural write path —
   * an insert-and-repoint (or delete-and-repoint) lands all-or-nothing, so no
   * reader ever observes a half-relinked sibling chain, even if an op faults
   * mid-loop. Returns the FINAL seq the batch committed at (the current seq if
   * the batch was empty), which the originating client waits for before
   * dropping its optimistic overlay (so a fast follow-up edit can't read a
   * reverted state).
   *
   * Insert/update ops carry the full post-mutation node (an upsert); the DO
   * recomputes insert-vs-update from row existence, so the client's op type is
   * advisory. Apply order follows the array, but within one frame the ops are
   * absolute (keyed by id), so the final state is order-independent.
   */
  applyBatch(
    ops: readonly ChangeOp[],
    expectedWeekStart?: WeekStart,
    expectedSeq?: number,
    sources?: SourceLink[],
  ): number | "stale" {
    this.assertWritable();
    const sourceLinks = new Map<string, SourceLink>();
    const frames = this.ctx.storage.transactionSync(() => {
      // Only an explicit pre-write refusal is safe to retry across RPC.
      if (expectedSeq !== undefined && this.currentSeq() !== expectedSeq)
        return "stale" as const;
      if (
        expectedWeekStart !== undefined &&
        this.currentWeekStart() !== expectedWeekStart
      ) {
        throw new Error(
          "CALENDAR_CHANGED: retry against the current Week start",
        );
      }
      const current = this.getNodes();
      const violation = validateLockedWrite(current, ops);
      if (violation) throw new Error(`NODE_LOCKED: ${violation.reason}`);
      const out: ChangeOp[] = [];
      for (const op of ops) {
        out.push(
          op.op === "delete"
            ? this.deleteNodeRow(op.key)
            : this.putNode(op.value),
        );
      }
      if (sources?.length) {
        const created = new Set(
          out.flatMap((op) =>
            op.op === "insert" && op.value.origin && !op.value.mirrorOf
              ? [op.value.id]
              : [],
          ),
        );
        for (const link of sources) {
          if (!created.has(link.nodeId) || !sourceFact(link))
            throw new Error("Invalid source for new node");
          sourceLinks.set(link.nodeId, link);
        }
        this.upsertKv(
          "source-links",
          sources.map((value) => ({ key: value.nodeId, value })),
        );
      }
      return this.recordChange(out, undefined, {
        before: current,
        history: { channel: "mcp", before: current },
      });
    });
    if (frames === "stale") return frames;
    return this.broadcastChange(frames, undefined, sourceLinks);
  }

  private currentWeekStart(): WeekStart {
    const row = this.sql
      .exec<{ value: string }>(
        "SELECT value FROM kv WHERE collection = 'account-prefs' AND key = 'daily:week-start'",
      )
      .toArray()[0];
    if (!row) return DEFAULT_WEEK_START;
    try {
      const decoded = Schema.decodeUnknownOption(WeekStartPreferenceSchema)(
        JSON.parse(row.value),
      );
      return decoded._tag === "Some"
        ? decoded.value.weekStart
        : DEFAULT_WEEK_START;
    } catch {
      return DEFAULT_WEEK_START;
    }
  }

  /** Preference, mappings, and tree move together or not at all. */
  migrateWeekStart(
    weekStart: WeekStart,
    limit: number | null,
  ): WeekStartMigrationResult {
    return this.applyWeekStartMigration(weekStart, limit);
  }

  /** Canonicalize legacy keys against the preference read inside this DO turn.
   * Automatic callers never echo a stale client-side preference back here. */
  canonicalizeWeekStart(limit: number | null): WeekStartMigrationResult {
    return this.applyWeekStartMigration(this.currentWeekStart(), limit);
  }

  private dailyRows(): DailyIndexRow[] {
    return this.getKv("daily-index").map((row) =>
      Schema.decodeUnknownSync(
        Schema.Struct({ key: Schema.String, nodeId: Schema.String }),
      )(row),
    );
  }

  private protectedScaffoldIds() {
    const ids = new Set<string>();
    for (const row of this.dailyRows()) {
      const kind = scaffoldKeyKind(row.key);
      if (kind && PROTECTED_SCAFFOLD_KINDS.has(kind)) ids.add(row.nodeId);
    }
    return ids;
  }

  private applyWeekStartMigration(
    weekStart: WeekStart,
    limit: number | null,
  ): WeekStartMigrationResult {
    this.assertWritable();
    const committed = this.ctx.storage.transactionSync<
      | {
          result: WeekStartMigrationResult;
          frames: ChangeFrame[];
          calendar: CalendarSyncState;
        }
      | { result: { error: "node_limit" | "locked" }; frames: [] }
    >(() => {
      const rows = this.dailyRows();
      const previousWeekStart = this.currentWeekStart();
      if (
        previousWeekStart === weekStart &&
        rows.every(
          (row) =>
            scaffoldKeyKind(row.key) !== "week" || row.key.startsWith("week:"),
        )
      ) {
        return {
          result: { weekStart, seq: this.currentSeq() },
          frames: [],
          calendar: { weekStart },
        };
      }
      const current = this.getNodes();
      const plan = planWeekStartMigration(
        current,
        rows,
        weekStart,
        Date.now(),
        () => crypto.randomUUID(),
      );
      const growth = countNetGrowth(plan.ops, (id) => this.nodeExists(id));
      if (
        batchExceedsNodeLimit(
          this.nodeCount(),
          growth.inserts,
          growth.deletes,
          limit,
        )
      ) {
        return { result: { error: "node_limit" }, frames: [] };
      }
      if (validateLockedWrite(current, plan.ops)) {
        return { result: { error: "locked" }, frames: [] };
      }

      const now = Date.now();
      for (const key of plan.deletes) {
        this.sql.exec(
          "DELETE FROM kv WHERE collection = 'daily-index' AND key = ?",
          key,
        );
      }
      for (const row of plan.upserts) {
        this.sql.exec(
          `INSERT INTO kv (collection, key, value, updatedAt)
           VALUES ('daily-index', ?, ?, ?)
           ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`,
          row.key,
          JSON.stringify(row),
          now,
        );
      }
      this.sql.exec(
        `INSERT INTO kv (collection, key, value, updatedAt)
         VALUES ('account-prefs', 'daily:week-start', ?, ?)
         ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`,
        JSON.stringify({ key: "daily:week-start", weekStart }),
        now,
      );
      const frames = this.recordChange(
        plan.ops.map((op) =>
          op.op === "delete"
            ? this.deleteNodeRow(op.key)
            : this.putNode(op.value),
        ),
        undefined,
        {
          history: { channel: "calendar", before: current },
          forceFrame:
            previousWeekStart !== weekStart ||
            plan.upserts.length > 0 ||
            plan.deletes.length > 0,
        },
      );
      const seq = frames.at(-1)?.seq ?? this.currentSeq();
      return {
        result: { weekStart, seq },
        frames,
        calendar: {
          weekStart,
          upserts: plan.upserts,
          deletes: plan.deletes,
        },
      };
    });
    if ("calendar" in committed) {
      this.broadcastChange(committed.frames, committed.calendar);
    }
    return committed.result;
  }

  /** Claims, current-tail planning, quota, nodes, receipt, and changelog share
   *  one synchronous transaction. No stale Worker snapshot or per-level RPCs. */
  captureDaily(input: CaptureInput, limit: number | null): CaptureResult {
    this.assertWritable();
    const weekStart = this.currentWeekStart();
    const migration = this.migrateWeekStart(weekStart, limit);
    if ("error" in migration) {
      if (migration.error === "node_limit") return { error: "node_limit" };
      throw new Error("NODE_LOCKED: calendar migration blocked by a lock");
    }
    const committed = this.ctx.storage.transactionSync<{
      result: CaptureResult;
      frames: ChangeFrame[];
    }>(() => {
      const prior = this.sql
        .exec<{
          fingerprint: string;
          nodeId: string;
          dailyNoteId: string;
          date: string;
        }>(
          "SELECT fingerprint, nodeId, dailyNoteId, date FROM capture_receipt WHERE attemptId = ?",
          input.attemptId,
        )
        .toArray()[0];
      if (prior) {
        const result: CaptureResult =
          prior.fingerprint !== input.fingerprint
            ? { error: "attempt_conflict" }
            : {
                receipt: {
                  saved: true,
                  nodeId: prior.nodeId,
                  dailyNoteId: prior.dailyNoteId,
                  date: prior.date,
                },
                replayed: true,
              };
        return { result, frames: [] };
      }
      const now = Date.now();
      const current = this.getNodes();
      const index = buildTreeIndex(current);
      const rows = this.dailyRows();
      const ids = new Map(rows.map((row) => [row.key, row.nodeId]));
      const pending: KvRow[] = [];
      const claim = (key: string) => {
        const existing = ids.get(key);
        if (existing) return existing;
        const nodeId = crypto.randomUUID();
        ids.set(key, nodeId);
        pending.push({
          collection: "daily-index",
          key,
          value: { key, nodeId },
        });
        return nodeId;
      };
      const containerId = claim("container");
      const dayId = claim(input.date);
      const chain = dayKeyToScaffoldChain(input.date, weekStart);
      if (!chain) throw new Error("invalid capture date");
      const levels = index.byId.has(dayId)
        ? {}
        : {
            yearId: claim(chain.yearKey),
            monthId: claim(chain.monthKey),
            weekId: claim(chain.weekKey),
          };
      const nodeIds: string[] = [];
      const plan = planAddSubtreeToDaily(index, {
        dateKey: input.date,
        weekStart,
        containerId,
        dayId,
        ...levels,
        keyByNodeId: new Map([...ids].map(([key, id]) => [id, key])),
        nodes: input.summary
          ? [input.summary]
          : parseMarkdownForest(input.text),
        newId: () => {
          const id = crypto.randomUUID();
          nodeIds.push(id);
          return id;
        },
        maxNodes: PASTE_MAX_NODES,
        origin: input.summary ? null : (input.origin ?? null),
        timestamp: now,
      });
      // HTTP intake already rejects blank text and bounds source to 10,000
      // characters, below the shared 50,000-node ceiling.
      if (!("ops" in plan)) throw new Error("invalid capture forest");
      const growth = countNetGrowth(plan.ops, (id) => this.nodeExists(id));
      if (
        batchExceedsNodeLimit(
          this.nodeCount(),
          growth.inserts,
          growth.deletes,
          limit,
        )
      ) {
        const result: CaptureResult = { error: "node_limit" };
        return { result, frames: [] };
      }
      const violation = validateLockedWrite(current, plan.ops);
      if (violation) throw new Error(`NODE_LOCKED: ${violation.reason}`);
      for (const row of pending) {
        this.sql.exec(
          "INSERT INTO kv (collection, key, value, updatedAt) VALUES (?, ?, ?, ?)",
          row.collection,
          row.key,
          JSON.stringify(row.value),
          now,
        );
      }
      const frames = this.recordChange(
        plan.ops.map((op) => {
          if (op.op === "delete") return this.deleteNodeRow(op.key);
          // Find returns one result per summary, not one per supporting point.
          if (input.summary && op.value.id === plan.rootIds[0])
            return this.putNode({ ...op.value, origin: input.origin ?? null });
          return this.putNode(op.value);
        }),
        undefined,
        { history: { channel: "capture", before: current } },
      );
      const receipt: CaptureReceipt = {
        saved: true,
        nodeId: plan.rootIds[0]!,
        dailyNoteId: dayId,
        date: input.date,
      };
      this.sql.exec(
        "INSERT INTO capture_receipt (attemptId, fingerprint, nodeId, dailyNoteId, date, createdAt) VALUES (?, ?, ?, ?, ?, ?)",
        input.attemptId,
        input.fingerprint,
        receipt.nodeId,
        dayId,
        input.date,
        now,
      );
      const result: CaptureResult = { receipt, replayed: false, nodeIds };
      return { result, frames };
    });
    this.broadcastChange(committed.frames);
    return committed.result;
  }

  /** Only untouched nodes created with this receipt may receive enrichment.
   *  Replays/deletion never recreate it; the compare and patch are atomic. */
  upgradeCaptureText(
    attemptId: string,
    expected: string,
    text: string,
    nodeId?: string,
  ): boolean {
    this.assertWritable();
    const frames = this.ctx.storage.transactionSync(() => {
      const row = this.sql
        .exec<NodeRow & Record<string, SqlStorageValue>>(
          `SELECT n.* FROM nodes n JOIN capture_receipt r ON n.createdAt = r.createdAt
         WHERE r.attemptId = ? AND n.id = COALESCE(?, r.nodeId)
         AND n.text = ? AND n.updatedAt = r.createdAt`,
          attemptId,
          nodeId ?? null,
          expected,
        )
        .toArray()[0];
      if (!row) return [];
      const value = { ...rowToNode(row), text, updatedAt: Date.now() };
      const current = this.getNodes();
      if (validateLockedWrite(current, [{ op: "update", value }])) return [];
      return this.recordChange([this.putNode(value)], undefined, {
        history: { channel: "enrichment", before: current },
      });
    });
    this.broadcastChange(frames);
    return frames.length > 0;
  }

  /** Best-effort metadata must never overwrite a concurrent edit. The text
   * comparison and patch share one transaction, including the lock guard. */
  upgradeLinkText(nodeId: string, expected: string, text: string): boolean {
    this.assertWritable();
    const frames = this.ctx.storage.transactionSync(() => {
      const row = this.sql
        .exec<NodeRow & Record<string, SqlStorageValue>>(
          "SELECT * FROM nodes WHERE id = ? AND text = ?",
          nodeId,
          expected,
        )
        .toArray()[0];
      if (!row || row.mirrorOf || row.kind === "embed" || text === expected)
        return [];
      const value = { ...rowToNode(row), text, updatedAt: Date.now() };
      const current = this.getNodes();
      if (validateLockedWrite(current, [{ op: "update", value }])) return [];
      return this.recordChange([this.putNode(value)], undefined, {
        history: { channel: "enrichment", before: current },
      });
    });
    this.broadcastChange(frames);
    return frames.length > 0;
  }

  private lookupReceipt(id: string, since: number) {
    const prior = this.readRows<{ seq: number }>(
      "SELECT seq FROM changelog WHERE patchId = ?",
      id,
    )[0];
    if (prior) return prior;
    // A missing receipt only proves a first attempt while the entire
    // interval in which it could have committed still has receipts.
    if (!this.canResume(since, this.currentSeq(), this.retryFloor()))
      return "stale" as const;
  }

  // A terminal reply lets the device discard the edit. A delayed copy must
  // get the same decision even after an unlock, peer Undo or plan change.
  private storedTransaction<
    T extends ChangeFrame[] | "locked" | "stale" | "upgrade" | null,
  >(
    receipt: (typeof StoredTextBody.Type)["receipt"],
    digest: string,
    targets: readonly string[],
    commit: (patchId: string) => T,
  ) {
    return this.ctx.storage.transactionSync(() => {
      const { id, since } = receipt;
      const patchId = `${id}:${digest}`;
      // The GLOB prefix contains only a fixed namespace and validated UUID.
      const [saved] = this.readRows<{ seq: number; patchId: string }>(
        "SELECT seq, patchId FROM changelog WHERE patchId GLOB ?",
        `${id}:*`,
      );
      if (saved) return saved.patchId === patchId ? saved : ("stale" as const);
      const [refused] = this.readRows<{
        digest: string;
        reason: "stale" | "locked" | "limit";
      }>("SELECT digest, reason FROM stored_refusal WHERE id = ?", id);
      if (refused) {
        if (refused.digest !== digest) return "stale" as const;
        return refused.reason === "limit" ? null : refused.reason;
      }

      // Below this floor the base can never be proven again. A future base,
      // however, may become current and needs its own refusal like any gap.
      const seq = this.currentSeq();
      const floor = Math.max(this.retryFloor(), seq - CHANGELOG_KEEP);
      if (since < floor) return "stale" as const;
      const result = this.continuousTargets(targets, receipt, seq)
        ? commit(patchId)
        : ("stale" as const);
      if (result === null || result === "locked" || result === "stale") {
        this.sql.exec("DELETE FROM stored_refusal WHERE since < ?", floor);
        // Even at one unchanged sequence, storage must stay bounded. Never
        // evict a live decision or tell the device to discard without proof.
        const { n } = this.sql
          .exec<{ n: number }>("SELECT COUNT(*) AS n FROM stored_refusal")
          .one();
        if (n >= CHANGELOG_KEEP) throw new Error("Stored refusal log full");
        this.sql.exec(
          "INSERT INTO stored_refusal (id, digest, since, reason) VALUES (?, ?, ?, ?)",
          id,
          digest,
          since,
          result ?? "limit",
        );
      }
      return result;
    });
  }

  // Text and even createdAt can survive a delete followed by Undo. Require
  // uninterrupted membership since the stored edit's base. Bound JSON work
  // after a large import; on insufficient evidence keep a draft instead.
  private continuousTargets(
    ids: readonly string[],
    { since, creates = [] }: (typeof StoredActionBody.Type)["receipt"],
    seq: number,
  ) {
    const gap = seq - since;
    if (gap < 0) return false;
    if (!gap) return !creates.length;
    const { frames, bytes } = this.sql
      .exec<{ frames: number; bytes: number }>(
        `SELECT COUNT(*) AS frames, SUM(octet_length(ops)) AS bytes
       FROM changelog WHERE seq > ?`,
        since,
      )
      .one();
    if (frames !== gap || bytes > 4 * 1024 * 1024) return false;
    // Only the named creation can introduce a target after the original
    // cursor. A delete, a second insert or a missing proof fails closed.
    const expected = new Map(
      creates.map(({ nodeId, receiptId }) => [nodeId, receiptId]),
    );
    if (expected.size !== creates.length) return false;
    const changes = this.sql.exec<{
      target: string;
      op: string;
      patchId: string | null;
    }>(
      `SELECT c.patchId, entry.value ->> '$.op' AS op,
       CASE entry.value ->> '$.op'
         WHEN 'delete' THEN entry.value ->> '$.key'
         WHEN 'insert' THEN entry.value ->> '$.value.id'
       END AS target FROM changelog c, json_each(c.ops) entry
       WHERE c.seq > ?1 AND target IN (SELECT value FROM json_each(?2)) LIMIT ?3`,
      since,
      JSON.stringify(ids),
      expected.size + 1,
    );
    for (const { target, op, patchId } of changes) {
      const id = expected.get(target);
      if (
        op !== "insert" ||
        !id ||
        !patchId?.startsWith(`action:${id.toLowerCase()}:`)
      )
        return false;
      expected.delete(target);
    }
    return !expected.size;
  }

  patchNodes(
    updates: readonly PatchUpdate[],
    clientId?: string,
    allowLockChanges = false,
    supportsNumbered = true,
    receipt?: (typeof StoredTextBody.Type)["receipt"] & {
      stored?: { nodeId: string; digest: string };
    },
    session?: string,
  ): number | "locked" | "upgrade" | "stale" {
    this.assertWritable();
    const stored = receipt?.stored;
    const commit = (patchId?: string) => {
      const current = this.getNodes();
      if (
        !supportsNumbered &&
        touchesNumbered(
          current,
          updates
            .filter(
              (update) =>
                "kind" in update.changes || "isTask" in update.changes,
            )
            .map((update) => update.id),
        )
      )
        return "upgrade" as const;
      if (validateLockedPatches(current, updates, allowLockChanges))
        return "locked" as const;
      // Legacy clients without receipts may retry an already committed value.
      const expected = new Map(
        updates
          .filter((u) => u.expectedText !== undefined)
          .map((u) => [u.id, u]),
      );
      for (const node of current) {
        if (!expected.size) break;
        const update = expected.get(node.id);
        if (!update) continue;
        // A mirror displays its source, even if its own hidden text still matches.
        if (node.id === stored?.nodeId && node.mirrorOf !== null)
          return "stale" as const;
        if (
          node.text !== update.expectedText &&
          node.text !== update.changes.text
        )
          return "stale" as const;
        expected.delete(node.id);
      }
      if (expected.size) return "stale" as const;
      const ops: Extract<ChangeOp, { op: "update" }>[] = [];
      for (const u of updates) {
        const sets: string[] = [];
        const vals: SqlVal[] = [];
        for (const [k, v] of Object.entries(u.changes)) {
          if (!WRITABLE_COLUMNS.has(k)) continue;
          sets.push(`${k} = ?`);
          vals.push(toSqlValue(k, v));
        }
        if (!sets.length) continue;
        vals.push(u.id);
        this.sql.exec(
          `UPDATE nodes SET ${sets.join(", ")} WHERE id = ?`,
          ...vals,
        );
        // Broadcast the full post-patch row (canonical booleans, every field) so
        // a remote client applies an unambiguous update regardless of rowUpdateMode.
        // SAFETY: the SELECT lists exactly the NodeRow columns; index 0 is absent when the row vanished, hence the union.
        const row = this.readRows<NodeRow>(
          "SELECT id, parentId, prevSiblingId, text, isTask, completed, collapsed, bookmarkedAt, locked, mirrorOf, createdAt, updatedAt, origin, kind FROM nodes WHERE id = ?",
          u.id,
        )[0] as NodeRow | undefined;
        if (row) ops.push({ op: "update", value: rowToNode(row) });
      }
      const edit = updates.length === 1 ? updates[0] : undefined;
      const typing =
        session &&
        edit &&
        edit.changes.text !== undefined &&
        Object.keys(edit.changes).every(
          (key) => key === "text" || key === "updatedAt",
        )
          ? { session, id: edit.id }
          : undefined;
      return this.recordChange(ops, clientId, {
        patchId,
        before: current,
        history: { channel: "browser-patch", before: current, typing },
      });
    };
    const frames =
      receipt && stored
        ? this.storedTransaction(
            receipt,
            stored.digest,
            [stored.nodeId],
            commit,
          )
        : this.ctx.storage.transactionSync(() => {
            const prior =
              receipt && this.lookupReceipt(receipt.id, receipt.since);
            return prior ?? commit(receipt?.id);
          });
    // A text patch cannot have a node-limit receipt.
    if (frames === null) return "stale";
    if (frames === "locked" || frames === "upgrade" || frames === "stale")
      return frames;
    if ("seq" in frames) return frames.seq;
    return this.broadcastChange(frames);
  }

  deleteNodes(
    ids: readonly string[],
    clientId?: string,
    supportsNumbered = true,
  ): boolean | "upgrade" {
    this.assertWritable();
    const ops = ids.map((key) => ({ op: "delete" as const, key }));
    const frames = this.ctx.storage.transactionSync(() => {
      const current = this.getNodes();
      if (!supportsNumbered && touchesNumbered(current, ids))
        return "upgrade" as const;
      if (validateLockedWrite(current, ops)) return false;
      return this.recordChange(
        ids.map((id) => this.deleteNodeRow(id)),
        clientId,
        { history: { channel: "browser-delete", before: current } },
      );
    });
    if (frames === false || frames === "upgrade") return frames;
    this.broadcastChange(frames);
    return true;
  }

  // --- realtime sync (WebSocket Hibernation) ---------------------------------

  /** The latest committed sequence number (0 if nothing has changed yet). */
  private currentSeq(): number {
    const row = this.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'seq'")
      .toArray()[0];
    return row ? Number(row.value) : 0;
  }

  /** Persist a committed sequence number (the meta cursor `currentSeq` reads). */
  private setSeq(seq: number): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(seq),
    );
  }

  /**
   * Record a batch of ops as ≤500-op changelog rows and prune the changelog to
   * its window — the SQL half of a commit, run INSIDE the caller's
   * `transactionSync` alongside the row writes so the seq bump and every
   * changelog row roll back with the ops on any fault. A large batch (an OPML
   * import can be thousands of ops, megabytes of JSON) is CHUNKED via
   * `planChangeFrames` (worker/changelog.ts) into consecutive-seq rows so no
   * single row nears SQLite's 2 MB cap; op order is preserved across chunk
   * boundaries, so every frame prefix stays chain-valid for a live remote
   * client. An empty batch normally leaves seq unchanged; `forceFrame` records
   * an empty frame when committed calendar semantics changed without node ops.
   * Returns the frames (committed seqs + ops) for `broadcastChange` to emit, in
   * order, once the transaction has committed.
   */
  private recordChange(
    ops: ChangeOp[],
    clientId?: string,
    {
      forceFrame = false,
      patchId,
      before,
      history,
    }: {
      forceFrame?: boolean;
      patchId?: string;
      before?: readonly Node[];
      history?: {
        channel: HistoryChannel;
        before: readonly Node[];
        typing?: { session: string; id: string };
      };
    } = {},
  ): ChangeFrame[] {
    let frames = planChangeFrames(ops, this.currentSeq(), undefined, clientId);
    // A missing target may be restored before retry. Persist the receipt even
    // when there was no row to update, using the normal replay window.
    if (!frames.length && (forceFrame || patchId !== undefined)) {
      const seq = this.currentSeq() + 1;
      const frame: ChangeFrame =
        clientId === undefined ? { seq, ops: [] } : { seq, ops: [], clientId };
      frames = [frame];
    }
    if (!frames.length) return frames;
    const authoring = before ? changesAuthoring(before, ops) : ops.length > 0;
    for (const f of frames) {
      const stored = this.ephemeralDelivery
        ? f.ops.map((op): typeof DeliveryMarker.Type =>
            op.op === "delete"
              ? { v: 2, op: op.op, key: op.key }
              : { v: 2, op: op.op, value: { id: op.value.id } },
          )
        : f.ops;
      this.sql.exec(
        "INSERT INTO changelog (seq, ops, clientId, patchId, authoring) VALUES (?, ?, ?, ?, ?)",
        f.seq,
        JSON.stringify(stored),
        f.clientId ?? null,
        f === frames.at(-1) ? (patchId ?? null) : null,
        authoring ? 1 : 0,
      );
    }
    const finalSeq = frames[frames.length - 1]?.seq;
    if (finalSeq === undefined) return frames;
    for (const op of ops) {
      if (op.op !== "delete") this.markImages(op.value.text, finalSeq);
    }
    this.setSeq(finalSeq);
    if (this.ephemeralDelivery) {
      // Keep the original receipt boundary. Never serve membership markers
      // as socket changes, even after enrollment ends or the DO restarts.
      this.sql.exec(`INSERT OR IGNORE INTO meta (key,value) VALUES
        ('retry_floor',COALESCE((SELECT value FROM meta WHERE key='resume_floor'),'0'))`);
      this.sql.exec(
        "INSERT OR REPLACE INTO meta (key,value) VALUES ('resume_floor',?)",
        String(finalSeq),
      );
    }
    this.sql.exec(
      "DELETE FROM changelog WHERE seq <= ?",
      finalSeq - CHANGELOG_KEEP,
    );
    if (this.historyEnabled && authoring && history) {
      const now = Date.now();
      const prior = this.typing;
      const { typing } = history;
      const start =
        typing &&
        prior &&
        prior.seq === finalSeq - 1 &&
        prior.session === typing.session &&
        prior.id === typing.id &&
        now >= prior.at &&
        now - prior.at < 60_000
          ? prior.start
          : finalSeq;
      recordNodeHistory(
        this.sql,
        history.before,
        frames,
        history.channel,
        now,
        typing && start,
      );
      this.typing = typing && { ...typing, seq: finalSeq, at: now, start };
    }
    return frames;
  }

  /**
   * Broadcast the committed frames to every connected device, in seq order, and
   * return the FINAL seq (what the originating client `waitForSeq`s before
   * dropping its optimistic overlay). Runs AFTER `recordChange`'s
   * `transactionSync` has committed — events only go out for state that durably
   * landed, never for a batch that rolled back. A no-op for an empty commit
   * (nothing changed, so nobody is notified; returns the current seq).
   *
   * Broadcasting is free (outgoing WS); the send runs inside the DO window the
   * triggering write already opened, so it adds negligible billed duration.
   */
  private broadcastChange(
    frames: readonly ChangeFrame[],
    calendar?: CalendarSyncState,
    links?: ReadonlyMap<string, SourceLink>,
  ): number {
    if (!frames.length) return this.currentSeq();
    if (this.historyEnabled) {
      this.ctx.waitUntil(armHistoryExpiry(this.ctx.storage));
    }
    const sockets = this.ctx.getWebSockets();
    for (const [index, frame] of frames.entries()) {
      const frameCalendar = index === frames.length - 1 ? calendar : undefined;
      let message: ServerMessage = {
        type: "change",
        seq: frame.seq,
        ops: frame.ops,
      };
      if (frame.clientId !== undefined) {
        message = { ...message, clientId: frame.clientId };
      }
      if (frameCalendar !== undefined) {
        message = { ...message, calendar: frameCalendar };
      }
      const data = JSON.stringify(message);
      const legacyData = JSON.stringify(legacyNumberedFrame(message));
      // Embedded sockets carry expiry tags. Only the owner's app receives links.
      const sourceLinks = links?.size
        ? frame.ops.flatMap((op) => {
            if (op.op !== "insert") return [];
            const link = links.get(op.value.id);
            return link ? [link] : [];
          })
        : [];
      const privateData = sourceLinks.length
        ? JSON.stringify({ ...message, sourceLinks })
        : undefined;
      for (const ws of sockets) {
        // A socket can race a close; the runtime will fire webSocketClose for it.
        try {
          if (this.expired(ws)) continue;
          if (ws.deserializeAttachment() !== true) ws.send(legacyData);
          else
            ws.send(
              privateData && !this.ctx.getTags(ws).length ? privateData : data,
            );
        } catch {
          // already gone
        }
      }
    }
    return frames[frames.length - 1]?.seq ?? this.currentSeq();
  }

  /**
   * Accept a WebSocket upgrade with the Hibernation API. The runtime owns the
   * socket set (survives eviction), so idle connections cost nothing — the
   * budget rule. We never call the legacy `ws.accept()`. The client drives the
   * handshake by sending a `hello` (see webSocketMessage); we just return 101.
   */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const url = new URL(request.url);
    const tags =
      url.pathname === "/embed-sync"
        ? [url.searchParams.get("expires") ?? "0"]
        : [];
    this.ctx.acceptWebSocket(server, tags);
    return new Response(null, { status: 101, webSocket: client });
  }

  // Hibernation retains tags. Never send another snapshot or change after expiry.
  private expired(ws: WebSocket) {
    const [until] = this.ctx.getTags(ws);
    if (until === undefined || Number(until) > Date.now()) return false;
    ws.close(4001, "Session expired");
    return true;
  }

  /** The only inbound message is the `hello` handshake; reply with the snapshot
   *  or the gap since the client's cursor. Anything else is ignored. */
  async webSocketMessage(
    ws: WebSocket,
    raw: string | ArrayBuffer,
  ): Promise<void> {
    const hello = this.parseHello(raw);
    if (!hello || this.expired(ws)) return;
    ws.serializeAttachment(hello.numbered === true);
    const personal = hello.numbered && !this.ctx.getTags(ws).length;
    const send = (timeline?: string) => {
      const frame = this.initialFrame(hello.since, hello.clientId);
      if (personal) {
        const links = this.sourceLinks().filter(sourceFact);
        ws.send(
          JSON.stringify({
            ...frame,
            timeline,
            sourceLinks: links.length ? links : undefined,
          }),
        );
        // Count reconnect handshakes, never the cursor, client or outline.
        if (timeline && hello.since !== null)
          console.info({ event: "sync.reconnect", result: frame.type });
      } else {
        ws.send(
          JSON.stringify(
            hello.numbered === true ? frame : legacyNumberedFrame(frame),
          ),
        );
      }
    };
    if (personal && this.ephemeralDelivery) {
      // A rewind can reuse the entire cursor. Sample the frame and send it
      // under the same restore fence as the authenticated recovery read.
      return this.backupQueue.run(async () =>
        send(await this.recoveryTimeline()),
      );
    }
    send();
  }

  /** Complete the closing handshake (CF best practice for Hibernation). */
  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "error");
    } catch {
      // already closed
    }
  }

  private parseHello(raw: string | ArrayBuffer): HelloMessage | null {
    if (raw instanceof ArrayBuffer) return null;
    try {
      // SAFETY: the m.type === "hello" guard on the next line rejects anything that is not a HelloMessage.
      const m = JSON.parse(raw) as HelloMessage;
      return m && m.type === "hello" ? m : null;
    } catch {
      return null;
    }
  }

  private retryFloor() {
    return Number(
      this.metaValue("retry_floor") ?? this.metaValue("resume_floor") ?? 0,
    );
  }

  private canResume(
    since: number,
    seq: number,
    floor = Number(this.metaValue("resume_floor") ?? 0),
  ): boolean {
    if (since === seq) return true;
    const oldest =
      this.sql
        .exec<{ m: number | null }>("SELECT MIN(seq) AS m FROM changelog")
        .toArray()[0]?.m ?? null;
    return canResumeChangelog(since, seq, oldest, floor);
  }

  // A current row can reproduce an upsert only if nothing touched that ID
  // again. Never invent an intermediate state or advance past missing evidence.
  private resumeUpdates(
    since: number,
    seq: number,
    forDevice = false,
  ): ChangeFrame[] | undefined {
    if (
      !this.ephemeralDelivery ||
      since < this.retryFloor() ||
      since >= seq ||
      seq - since > MAX_FRAME_OPS
    )
      return;
    const markers = this.sql.exec<{
      seq: number;
      clientId: string | null;
      patchId: string | null;
      ops: string;
      bytes: number;
    }>(
      "SELECT seq,clientId,patchId,ops,octet_length(ops) AS bytes FROM changelog WHERE seq > ? AND seq <= ? ORDER BY seq",
      since,
      seq,
    );
    const ids = new Set<string>();
    const frames: {
      seq: number;
      clientId: string | null;
      createdBy: string | undefined;
      ops: readonly (typeof DeliveryMarker.Type)[];
    }[] = [];
    // Bound the single SQLite JSON parameter even for unusually long IDs.
    let remaining = 128 * 1024;
    for (const row of markers) {
      remaining -= row.bytes;
      if (remaining < 0 || row.seq !== since + frames.length + 1) return;
      const decoded = decodeMarkers(row.ops);
      if (decoded._tag === "None") return;
      const ops = decoded.value;
      if (!ops.length || ids.size + ops.length > MAX_FRAME_OPS) return;
      for (const op of ops) {
        const id = op.op === "delete" ? op.key : op.value.id;
        if (ids.has(id)) return;
        ids.add(id);
      }
      // Only the account-checked device refresh needs proof of which queued
      // creation introduced this ID. Never send receipts over the socket.
      const createdBy =
        forDevice &&
        ops[0]?.op === "insert" &&
        row.patchId?.startsWith("action:")
          ? row.patchId.split(":")[1]
          : undefined;
      frames.push({ seq: row.seq, clientId: row.clientId, createdBy, ops });
    }
    if (frames.length !== seq - since) return;
    const nodes = new Map(
      this.readRows<NodeRow>(
        "SELECT * FROM nodes WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify([...ids]),
      ).map((row) => [row.id, rowToNode(row)]),
    );
    const changes: ChangeFrame[] = [];
    for (const { seq, clientId, createdBy, ops: markers } of frames) {
      const ops: ChangeOp[] = [];
      for (const marker of markers) {
        if (marker.op === "delete") {
          if (nodes.has(marker.key)) return;
          ops.push({ op: "delete", key: marker.key });
          continue;
        }
        const value = nodes.get(marker.value.id);
        if (!value) return;
        ops.push({ op: marker.op, value });
      }
      changes.push({
        seq,
        clientId: clientId ?? undefined,
        ops,
        ...(createdBy && { createdBy }),
      });
    }
    return changes;
  }

  /**
   * The frame to send right after a `hello`. If the client's `since` cursor is
   * still inside the retained changelog window, send just the gap (`resume`);
   * otherwise send the whole outline (`snapshot`). A null cursor always takes
   * the snapshot path.
   *
   * Both handshake frames carry `serverVersion` — the deploy the client is now
   * talking to. It rides here rather than on `change` frames because a reconnect
   * is exactly when a days-old tab meets a newer Worker.
   */
  private initialFrame(since: number | null, clientId?: string): ServerMessage {
    const seq = this.currentSeq();
    let changes: ChangeFrame[] | undefined;
    if (since !== null && this.canResume(since, seq)) {
      const rows = this.sql
        .exec<{ seq: number; ops: string; clientId: string | null }>(
          "SELECT seq, ops, clientId FROM changelog WHERE seq > ? ORDER BY seq",
          since,
        )
        .toArray();
      changes = rows.map((r) => {
        // SAFETY: above resume_floor recordChange stores only full ChangeOp arrays.
        const ops = JSON.parse(r.ops) as ChangeOp[];
        return r.clientId === null
          ? { seq: r.seq, ops }
          : { seq: r.seq, ops, clientId: r.clientId };
      });
    } else if (since !== null) {
      changes = this.resumeUpdates(since, seq);
    }
    if (changes) {
      return {
        type: "resume",
        seq,
        changes,
        serverVersion: APP_VERSION,
        calendar: { weekStart: this.currentWeekStart() },
      };
    }
    // A snapshot loses the individual authors of intermediate changes. Only
    // a retained receipt window can still prove which edits came from peers.
    let historyFloor = seq;
    if (
      (since === null || this.ephemeralDelivery) &&
      Schema.is(Schema.String)(clientId)
    ) {
      const { oldest, peer } = this.sql
        .exec<{ oldest: number | null; peer: number | null }>(
          `SELECT MIN(seq) AS oldest,
                MAX(seq) FILTER (WHERE authoring AND clientId IS NOT ?) AS peer
         FROM changelog`,
          clientId,
        )
        .one();
      historyFloor = Math.max(
        oldest === null ? seq : oldest - 1,
        peer ?? 0,
        this.retryFloor(),
      );
    }
    return {
      type: "snapshot",
      seq,
      historyFloor,
      nodes: this.getNodes(),
      serverVersion: APP_VERSION,
      calendar: { weekStart: this.currentWeekStart() },
    };
  }

  // --- kv side-collections ---------------------------------------------------

  getKv(collection: string): unknown[] {
    return this.sql
      .exec<{ value: string }>(
        "SELECT value FROM kv WHERE collection = ?",
        collection,
      )
      .toArray()
      .map((r) => JSON.parse(r.value));
  }

  upsertKv(
    collection: string,
    rows: readonly { key: string; value: unknown }[],
  ): void {
    this.assertWritable();
    const ts = Date.now();
    for (const r of rows) {
      let value = r.value;
      if (collection === "account-prefs" && r.key === "tips:progress") {
        const valid = Schema.is(tipProgress);
        if (!valid(value)) continue;
        value = mergeTips(
          this.getKv(collection).find(valid) ?? initialTips,
          value,
        );
      }
      // A stale tab can race a newer read even after checking its cached cursor.
      // Compare inside the DO, with no await between the read and upsert.
      if (collection === "changelog" && r.key === "cursor") {
        if (!isCursor(r.value)) continue;
        const next = releaseOrder.get(r.value.lastSeenVersion);
        const current = this.getKv(collection).find(isCursor);
        if (
          next === undefined ||
          (current &&
            next <= (releaseOrder.get(current.lastSeenVersion) ?? Infinity))
        )
          continue;
      }
      this.sql.exec(
        `INSERT INTO kv (collection, key, value, updatedAt)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`,
        collection,
        r.key,
        JSON.stringify(value),
        ts,
      );
    }
  }

  deleteKv(collection: string, keys: readonly string[]): void {
    this.assertWritable();
    for (const k of keys)
      this.sql.exec(
        "DELETE FROM kv WHERE collection = ? AND key = ?",
        collection,
        k,
      );
  }

  /**
   * Atomic get-or-create on a kv key. Insert `value` only if (collection, key)
   * is absent, then return the AUTHORITATIVE value — the pre-existing one wins.
   * Atomic because the DO is single-threaded across all the user's devices, so
   * two devices racing to create the same key (e.g. today's daily note) both
   * resolve to the one winner instead of each minting a duplicate.
   *
   * Generic on purpose: the DO never learns what "daily" is, it just gains an
   * atomic op on its existing kv table, reusable by any future side-collection.
   */
  getOrCreateKv(collection: string, key: string, value: KvClaim): KvClaim {
    this.assertWritable();
    this.sql.exec(
      `INSERT INTO kv (collection, key, value, updatedAt) VALUES (?, ?, ?, ?)
       ON CONFLICT(collection, key) DO NOTHING`,
      collection,
      key,
      JSON.stringify(value),
      Date.now(),
    );
    const row = this.sql
      .exec<{ value: string }>(
        "SELECT value FROM kv WHERE collection = ? AND key = ?",
        collection,
        key,
      )
      .toArray()[0];
    return row ? JSON.parse(row.value) : value;
  }

  // --- account deletion ------------------------------------------------------

  /**
   * Erase this user's R2 backups, outline and side-collections and drop every
   * live sync socket. Waits for any pending backup write before purging R2.
   * Called from the self-serve account-deletion lifecycle
   * (worker/auth.ts `user.deleteUser.beforeDelete`) AFTER the user's Stripe
   * subscription is cancelled and BEFORE Better Auth removes the D1 identity
   * rows, so a deletion always takes the DO with it (ticket #224).
   *
   * `deleteAll()` on a SQLite-backed DO wipes BOTH the SQL tables and the KV
   * storage in one atomic operation — nodes, kv side-collections, changelog,
   * seq cursor, the `seeded` flag, and the schema version all go. The DO is
   * never routed to again (the caller's `user.id` is gone and Better Auth mints
   * fresh ids, so a re-signup with the same email gets a DIFFERENT DO), and
   * `ensureSeeded` (worker/index.ts) re-imports legacy D1 rows ONLY for the
   * 'default' owner DO — which self-serve deletion refuses. So a wiped DO stays
   * empty and inert; nothing resurrects it. Note the constructor does NOT
   * re-run on a live, non-evicted instance reached post-wipe: its `migrate()`
   * only runs at construction, so a straggler request against this same
   * instance throws on the dropped tables (safe — no data can materialize; a
   * fresh instance after eviction re-creates empty tables).
   *
   * Closing the sockets first tells any live tab's sync stream to drop; the
   * client also hard-navigates away at the auth boundary, so this is belt-and-
   * suspenders, not the only teardown.
   */
  wipe(doName: string): Promise<void> {
    return this.backupQueue.run(async () => {
      // Ordinary write freezes allow account deletion. A pending rewind
      // would undo the wipe itself, including the backups-erased marker.
      if (this.restoring) throw new Error("OUTLINE_FROZEN");
      await this.invalidateTimeline();
      await deleteOutlineBackups(this.env.BACKUPS, doName);
      await purgeAccountImages(this.env.IMAGES, this.ctx.id.toString());
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1000, "account deleted");
        } catch {
          // already gone
        }
      }
      await this.ctx.storage.deleteAll();
      // A sweep may already have selected this account. Remember the fence
      // even if the DO is evicted before that sweep reaches it.
      await this.ctx.storage.put("backups-erased", true);
    });
  }

  // --- one-time import from the legacy D1 tables -----------------------------

  isSeeded(): boolean {
    const row = this.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'seeded'")
      .toArray()[0];
    return row?.value === "1";
  }

  /** Idempotently load the user's existing rows (read from D1 by the Worker,
   *  which owns the D1 binding) into this DO, then mark it seeded so it never
   *  re-imports. Non-destructive: D1 is left intact. */
  seed(data: { nodes: Node[]; kv: KvRow[] }): void {
    this.assertWritable();
    if (this.isSeeded()) return;
    this.upsertNodes(data.nodes);
    for (const collection of new Set(data.kv.map((r) => r.collection))) {
      this.upsertKv(
        collection,
        data.kv
          .filter((r) => r.collection === collection)
          .map((r) => ({ key: r.key, value: r.value })),
      );
    }
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('seeded', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
    );
  }

  // --- operator restore (Point-in-Time Recovery, ticket #220) ----------------

  /**
   * Roll this DO's entire storage back to a point within Cloudflare's free
   * 30-day PITR window, driven by an admin-gated Worker route. Isolation is by
   * construction: DO = user, so restoring one object never touches another.
   *
   * Sequencing is the load-bearing subtlety. `ctx.abort()` restarts the object
   * IMMEDIATELY — calling it inline would kill this RPC's in-flight reply and the
   * operator would never receive `previousBookmark`, the handle that makes a bad
   * restore itself reversible (pass it back as `{ kind: "bookmark" }` to undo).
   * So we: capture the pre-recovery bookmark ("now"), resolve the target, ARM the
   * restore (`onNextSessionRestoreBookmark`, which persists across the restart),
   * return the two bookmarks, and only THEN — after the response has left the DO —
   * `ctx.abort()`. Because the restore is already armed and durable, a lost abort
   * timer (eviction) still applies on the next natural restart; the delay only
   * makes the rollback prompt for any live tabs.
   *
   * Live clients reconnect after the abort with their last-applied seq, which now
   * sits ABOVE the restored DO's seq (time went backwards). The DO's handshake
   * (`initialFrame`) already answers a `since > seq` cursor with a full snapshot,
   * not a resume, and the client's `resetAppliedSeq` drops its cursor to match —
   * so a restore can't leave a live tab on a broken resume. No client
   * change needed; see docs/runbooks/restore-user-pitr.md.
   */
  async restoreToTime(
    point: RestorePoint,
  ): Promise<{ previousBookmark: string; targetBookmark: string }> {
    return this.backupQueue.run(async () => {
      await this.assertRecoverable();
      const floor = this.metaValue("last_removal");
      const targetBookmark =
        point.kind === "bookmark"
          ? point.bookmark
          : await this.ctx.storage.getBookmarkForTime(point.at);
      assertSafeRestore(floor, targetBookmark);
      await this.invalidateTimeline();
      const result = await this.ctx.blockConcurrencyWhile(async () => {
        this.assertWritable();
        // Persisted cutover receipts must still prevent restoring pre-cutover data.
        if (
          this.metaValue("preserve_classic_receipt") ||
          this.metaValue("applied_retirement_migration") ||
          this.metaValue("lunora_retired")
        ) {
          throw new Error("PITR is unavailable after retirement has begun");
        }
        this.sql.exec(
          "INSERT INTO meta (key, value) VALUES ('pitr_armed', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
        );
        try {
          // These are local Durable Object storage operations, not remote I/O.
          const previousBookmark = await this.ctx.storage.getCurrentBookmark();
          await this.ctx.storage.onNextSessionRestoreBookmark(targetBookmark);
          this.restoring = true;
          return { previousBookmark, targetBookmark };
        } catch (error) {
          this.sql.exec("DELETE FROM meta WHERE key = 'pitr_armed'");
          throw error;
        }
      });
      this.deferredAbort("point-in-time restore");
      return result;
    });
  }

  /** Restart the DO shortly after the current RPC reply has left, kicking
   *  every live socket into a reconnect. Shared by both restore paths — the
   *  delay-then-abort choreography (and its lost-abort tolerance) must stay
   *  identical between them. A lost abort is harmless in both: the PITR
   *  restore is armed durably and applies on the next natural restart, and
   *  the snapshot restore's data is already committed. */
  private deferredAbort(reason: string): void {
    setTimeout(() => {
      try {
        this.ctx.abort(reason);
      } catch {
        // Already torn down / restarted.
      }
    }, RESTORE_ABORT_DELAY_MS);
  }

  // --- off-site backup: R2 export / snapshot restore (ticket #221) -----------

  // A reference can come and go between two sweeps. Remember it in the same
  // transaction as the edit, until R2 acknowledges a fresh recovery window.
  private markImages(text: string, seq: number) {
    for (const match of attachmentTokens(text)) {
      // Timeline-free edits can arrive while R2 deletion is awaiting I/O.
      // Roll back the whole edit rather than acknowledging a broken reference.
      if (this.deletingImages.has(match[2]!))
        throw new Error("Image deletion in progress");
      this.sql.exec(
        "INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)",
        `image:${match[2]}`,
        String(seq),
      );
    }
  }

  private imageReferences() {
    const names = new Set<string>();
    for (const row of this.sql.exec<{ text: string }>(
      "SELECT text FROM nodes WHERE instr(text, '](images/') > 0 OR instr(text, '](files/') > 0",
    )) {
      for (const match of attachmentTokens(row.text)) names.add(match[2]!);
    }
    const seq = this.currentSeq();
    const seen = new Set<string>();
    for (const row of this.sql.exec<{ key: string }>(
      "SELECT key FROM meta WHERE key GLOB 'image:*'",
    ))
      seen.add(row.key.slice(6));
    return {
      liveNames: names,
      seen,
      deleting: this.deletingImages,
      acknowledge: () => {
        // Preserve writes that landed while R2 was saving the ledger.
        if (seen.size)
          this.sql.exec(
            "DELETE FROM meta WHERE key GLOB 'image:*' AND CAST(value AS INTEGER) <= ?",
            seq,
          );
      },
    };
  }

  images(action: ImageAction, limit: number) {
    if (action.kind !== "incoming")
      return this.commitImageAction(action, limit);
    // A slow request body must not block backups, account erasure or restore.
    return this.uploadQueue.run(async () => {
      if (uploadBytesInFlight + action.size > 2 * PRO_FILE_BYTES)
        return {
          error: "Uploads are busy. Try again shortly.",
          storageFull: false,
          status: 429,
        };
      uploadBytesInFlight += action.size;
      try {
        const prepared = await readUpload(action);
        if ("error" in prepared) return prepared;
        return await this.commitImageAction(prepared, limit);
      } finally {
        uploadBytesInFlight -= action.size;
      }
    });
  }

  private commitImageAction(
    action: Exclude<ImageAction, { kind: "incoming" }>,
    limit: number,
  ) {
    return this.backupQueue.run(async () => {
      if (await this.ctx.storage.get<boolean>("backups-erased"))
        throw new Error("Account deleted");
      if (action.kind === "restore") {
        const original = await this.env.IMAGES.head(
          `${this.ctx.id}/${action.name}`,
        );
        // Purge and expiry hold this same queue. No await between reading the
        // current Home tail and committing through the normal sync/limit gate.
        const nodes = this.getNodes();
        if (
          !original ||
          nodes.some((node) =>
            attachmentTokens(node.text).some(
              (match) => match[2] === action.name,
            ),
          )
        )
          return {
            error: "File already restored or no longer available.",
            status: 409,
          };
        const value = createNode({
          id: crypto.randomUUID(),
          prevSiblingId:
            childrenOf(buildTreeIndex(nodes), null).at(-1)?.id ?? null,
          text: original.customMetadata?.filename
            ? fileMarkdown(
                action.name,
                decodeURIComponent(original.customMetadata.filename),
                original.size,
              )
            : `![](images/${action.name})`,
        });
        const seq = this.applyBatchGated(
          [{ op: "insert", value }],
          action.nodeLimit,
        );
        if (seq === null) return { error: "Node limit reached.", status: 403 };
        if (seq === "locked" || seq === "stale" || seq === "upgrade")
          return { error: "Could not restore this file.", status: 409 };
        return { restored: true, seq };
      }
      return manageImages(
        this.env.IMAGES,
        this.ctx.id.toString(),
        () => this.imageReferences(),
        action,
        limit,
        Date.now(),
      );
    });
  }

  writeBackup(doName: string, now: number): Promise<boolean> {
    return this.backupQueue.run(async () => {
      if (await this.ctx.storage.get<boolean>("backups-erased")) return false;
      await this.env.BACKUPS.put(
        backupKey(doName, now),
        JSON.stringify(this.exportSnapshot()),
        { httpMetadata: { contentType: "application/json" } },
      );
      await manageImages(
        this.env.IMAGES,
        this.ctx.id.toString(),
        () => this.imageReferences(),
        { kind: "sweep" },
        0,
        now,
      );
      return true;
    });
  }

  /**
   * The whole outline as one portable JSON value: every node plus every kv row
   * with its `value` left as the RAW stored TEXT (parsed by nobody on the way
   * out, inserted verbatim on the way back), so a snapshot round-trips the kv
   * table byte-for-byte.
   */
  exportSnapshot(): OutlineSnapshot {
    return {
      version: SNAPSHOT_VERSION,
      exportedAt: Date.now(),
      seq: this.currentSeq(),
      nodes: this.getNodes(),
      kv: this.readRows<SnapshotKvRow>(
        "SELECT collection, key, value, updatedAt FROM kv",
      ),
    };
  }

  /**
   * Replace this DO's entire contents with a snapshot: truncate nodes + kv +
   * changelog and reinsert, all in ONE transactionSync (a mid-restore fault
   * rolls the whole thing back, never a half-restored outline). The seq is
   * BUMPED (not reset) and the changelog emptied, so every reconnecting client
   * fails the resume check and falls back to a full snapshot — a reset-to-0 seq
   * would let a client whose cursor is coincidentally 0 "resume" its stale
   * view. The deferred abort then kicks live sockets into that reconnect (the
   * `restoreToTime` pattern; the data is already committed, so a lost abort
   * only delays the refresh until the next natural restart).
   *
   * `seeded` is stamped so the legacy D1 import (`ensureSeeded`, 'default' DO
   * only) can never run again on top of restored data. Returns the
   * pre-restore bookmark: the undo path is the existing PITR restore
   * (`/api/admin/restore`) with that bookmark. Best-effort null where PITR
   * doesn't exist (local dev) — the restore itself is plain SQL and works
   * everywhere.
   */
  async restoreSnapshot(data: {
    nodes: readonly Node[];
    kv: readonly SnapshotKvRow[];
  }): Promise<{ previousBookmark: string | null; nodes: number; kv: number }> {
    return this.backupQueue.run(async () => {
      await this.assertRecoverable();
      // Refuse before invalidating devices or entering blockConcurrencyWhile:
      // throwing inside that block would also restart the live outline.
      if (this.metaValue("last_removal")) {
        const ids = new Set(data.nodes.map((n) => `forgotten:${n.id}`));
        for (const { key } of this.sql.exec<{ key: string }>(
          "SELECT key FROM meta WHERE key GLOB 'forgotten:*'",
        )) {
          if (ids.has(key))
            throw new Error("Snapshot contains a permanently removed node");
        }
      }
      await this.invalidateTimeline();
      const previousBookmark = await this.ctx.blockConcurrencyWhile(
        async () => {
          this.assertWritable();
          if (
            this.metaValue("preserve_classic_receipt") ||
            this.metaValue("lunora_retired")
          ) {
            throw new Error(
              "snapshot replacement is unavailable after permanent retirement",
            );
          }
          let bookmark: string | null = null;
          try {
            bookmark = await this.ctx.storage.getCurrentBookmark();
          } catch {
            // PITR bookmarks are unavailable in local development.
          }
          this.ctx.storage.transactionSync(() => {
            this.assertWritable();
            this.sql.exec("DELETE FROM nodes");
            this.sql.exec("DELETE FROM kv");
            this.sql.exec("DELETE FROM changelog");
            // A previously enrolled outline can be replaced with recovery off.
            if (
              this.sql
                .exec(
                  "SELECT 1 FROM sqlite_master WHERE name = 'stored_refusal'",
                )
                .toArray().length
            )
              this.sql.exec("DELETE FROM stored_refusal");
            clearNodeHistory(this.sql);
            const nextSeq = this.currentSeq() + 1;
            for (const n of data.nodes) {
              this.putNode(n);
              this.markImages(n.text, nextSeq);
            }
            for (const r of data.kv) {
              this.sql.exec(
                "INSERT INTO kv (collection, key, value, updatedAt) VALUES (?, ?, ?, ?)",
                r.collection,
                r.key,
                r.value,
                r.updatedAt,
              );
            }
            this.setSeq(nextSeq);
            this.sql.exec(
              "INSERT INTO meta (key, value) VALUES ('seeded', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
            );
          });
          return bookmark;
        },
      );
      this.deferredAbort("snapshot restore");
      return { previousBookmark, nodes: data.nodes.length, kv: data.kv.length };
    });
  }
}
