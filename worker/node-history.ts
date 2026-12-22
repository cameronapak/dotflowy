import {
  sameAuthoring,
  type ChangeFrame,
  type Node,
} from "../src/data/wire-schema";

// The DO entry point proves the channel, not the identity of the editor.
// Neither the original creator (origin) nor clientId identifies the writer.
// Node images do not restore capture receipts, daily mappings or preferences.
export type HistoryChannel =
  | "browser-patch"
  | "browser-batch"
  | "browser-upsert"
  | "browser-delete"
  | "capture"
  | "enrichment"
  | "calendar"
  | "history-restore"
  | "mcp";

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// Stored delta indexes refer to this order. Only append new fields.
const fields = [
  "parentId",
  "prevSiblingId",
  "isTask",
  "completed",
  "collapsed",
  "bookmarkedAt",
  "locked",
  "mirrorOf",
  "createdAt",
  "updatedAt",
  "origin",
  "kind",
] as const satisfies readonly (keyof Node)[];
const BEFORE = 0,
  AFTER = 1,
  PAIR = 2;

// Optional, per-outline schema: never advance the shared migration cursor for
// a step that would be skipped while the flag is off.
// (seq, opIndex) identifies one revision, even for two
// edits to the same node within one frame.
export function initializeNodeHistory(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS node_history (
    seq INTEGER NOT NULL, opIndex INTEGER NOT NULL, nodeId TEXT NOT NULL,
    recordedAt INTEGER NOT NULL, side INTEGER NOT NULL, text TEXT NOT NULL,
    channel TEXT NOT NULL, parentId TEXT, prevSiblingId TEXT,
    isTask INTEGER NOT NULL, completed INTEGER NOT NULL, collapsed INTEGER NOT NULL,
    bookmarkedAt INTEGER, locked INTEGER NOT NULL, mirrorOf TEXT,
    createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, origin TEXT, kind TEXT,
    prefix INTEGER, suffix INTEGER, middle TEXT, delta TEXT, typingStart INTEGER,
    PRIMARY KEY (seq, opIndex, side)
  )`);
  if (
    !sql
      .exec<{ name: string }>("PRAGMA table_info(node_history)")
      .toArray()
      .some((column) => column.name === "typingStart")
  )
    sql.exec("ALTER TABLE node_history ADD COLUMN typingStart INTEGER");
  sql.exec(
    "CREATE INDEX IF NOT EXISTS history_expiry ON node_history(recordedAt)",
  );
  sql.exec(
    "CREATE INDEX IF NOT EXISTS history_by_node ON node_history(nodeId, seq, opIndex)",
  );
  // One position per live bullet, independent of the short delivery log.
  // SQLite drops it even when a writer deletes with history switched off.
  sql.exec(`CREATE TABLE IF NOT EXISTS history_live (
    nodeId TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL, opIndex INTEGER NOT NULL
  ) WITHOUT ROWID`);
}

// Called inside the same transaction that checks the review cursor. Keep no
// text in the fence. Every insert goes through SQLite, including old clients,
// snapshot replacement, MCP, and a structural Undo with the original ID.
export function forgetNodeHistory(
  sql: SqlStorage,
  id: string,
  seq: number,
  now: number,
) {
  const latest = sql
    .exec<{ side: number; recordedAt: number }>(
      `SELECT side, recordedAt FROM node_history WHERE nodeId = ?
     ORDER BY seq DESC, opIndex DESC, side DESC LIMIT 1`,
      id,
    )
    .toArray()[0];
  if (latest?.side !== BEFORE || latest.recordedAt <= now - RETENTION_MS)
    return false;
  sql.exec("DELETE FROM node_history WHERE nodeId = ?", id);
  // Frames may contain a mixture of multiple nodes' full text and receipts.
  // Force a fresh snapshot but retain receipt IDs so a lost reply cannot
  // turn already accepted text into a draft when a device reconnects.
  sql.exec("UPDATE changelog SET ops = '[]' WHERE ops != '[]'");
  sql.exec(
    "INSERT OR REPLACE INTO meta (key,value) VALUES ('resume_floor',?)",
    String(seq),
  );
  sql.exec("INSERT INTO meta (key,value) VALUES (?, '1')", `forgotten:${id}`);
  // A crash before the post-commit bookmark must refuse rewinds, even if
  // an earlier deletion already had a valid bookmark.
  sql.exec(
    "INSERT OR REPLACE INTO meta (key,value) VALUES ('last_removal','pending')",
  );
  sql.exec(`CREATE TRIGGER IF NOT EXISTS prevent_resurrection BEFORE INSERT ON nodes
    WHEN EXISTS (SELECT 1 FROM meta WHERE key = 'forgotten:' || NEW.id)
    BEGIN SELECT RAISE(ABORT, 'node permanently removed'); END`);
  return true;
}

export function clearNodeHistory(sql: SqlStorage) {
  // Snapshot replacement can happen after recording has been switched off.
  if (hasHistoryTable(sql)) sql.exec("DELETE FROM node_history");
}

function hasHistoryTable(sql: SqlStorage) {
  return (
    sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='node_history'",
      )
      .toArray().length > 0
  );
}

export function expireNodeHistory(sql: SqlStorage, now: number) {
  if (!hasHistoryTable(sql)) return;
  sql.exec(
    "DELETE FROM node_history WHERE recordedAt <= ?",
    now - RETENTION_MS,
  );
  return nextExpiry(sql);
}

function nextExpiry(sql: SqlStorage) {
  const oldest = sql
    .exec<{ recordedAt: number }>(
      "SELECT recordedAt FROM node_history ORDER BY recordedAt LIMIT 1",
    )
    .toArray()[0];
  if (oldest) return oldest.recordedAt + RETENTION_MS;
}

type Field = (typeof fields)[number];
type Delta = [number, string | number | null][];
type Revision = {
  seq: number;
  opIndex: number;
  nodeId: string;
  recordedAt: number;
  channel: HistoryChannel;
  typingStart: number | null;
  before: Node | null;
  after: Node | null;
};
export type HistoryRow = Omit<Revision, "before" | "after"> & {
  [K in Field]: Node[K] extends boolean ? number : Node[K];
} & { text: string } & (
    | { side: typeof BEFORE | typeof AFTER }
    | {
        side: typeof PAIR;
        prefix: number;
        suffix: number;
        middle: string;
        delta: string;
      }
  );

function packed(value: Node[Field]) {
  if (value === true) return 1;
  if (value === false) return 0;
  return value;
}

function difference(before: Node, after: Node) {
  const delta: Delta = [];
  fields.forEach((key, index) => {
    if (before[key] !== after[key]) delta.push([index, packed(after[key])]);
  });
  // Count code points, not UTF-16 units: storing half an emoji as SQLite
  // TEXT would replace the unmatched surrogate during UTF-8 conversion.
  const a = Array.from(before.text),
    b = Array.from(after.text);
  const limit = Math.min(a.length, b.length);
  let prefix = 0,
    suffix = 0;
  while (prefix < limit && a[prefix] === b[prefix]) prefix++;
  while (suffix < limit - prefix && a.at(-1 - suffix) === b.at(-1 - suffix))
    suffix++;
  return {
    prefix,
    suffix,
    middle: b.slice(prefix, b.length - suffix).join(""),
    delta: JSON.stringify(delta),
  };
}

function image(row: HistoryRow): Node {
  return {
    id: row.nodeId,
    text: row.text,
    parentId: row.parentId,
    prevSiblingId: row.prevSiblingId,
    isTask: !!row.isTask,
    completed: !!row.completed,
    collapsed: !!row.collapsed,
    bookmarkedAt: row.bookmarkedAt,
    locked: !!row.locked,
    mirrorOf: row.mirrorOf,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    origin: row.origin,
    kind: row.kind,
  };
}

// Pass complete revisions ordered by (seq, opIndex), either direction. No
// live node, adjacent revision or changelog entry is needed for replay.
export function decodeNodeHistory(rows: Iterable<HistoryRow>): Revision[] {
  const revisions: Revision[] = [];
  for (const row of rows) {
    const { seq, opIndex, nodeId, recordedAt, channel } = row;
    let revision = revisions.at(-1);
    if (!revision || revision.seq !== seq || revision.opIndex !== opIndex) {
      revision = {
        seq,
        opIndex,
        nodeId,
        recordedAt,
        channel,
        typingStart: row.typingStart,
        before: null,
        after: null,
      };
      revisions.push(revision);
    }
    if (row.side === AFTER) revision.after = image(row);
    else revision.before = image(row);
    if (row.side === PAIR) {
      const text = Array.from(row.text);
      const next = {
        ...row,
        text:
          text.slice(0, row.prefix).join("") +
          row.middle +
          text.slice(text.length - row.suffix).join(""),
      };
      const delta: Delta = JSON.parse(row.delta);
      for (const [index, value] of delta) {
        const key = fields[index];
        if (!key) throw new Error("Unknown node history field");
        Object.assign(next, { [key]: value });
      }
      revision.after = image(next);
    }
  }
  return revisions;
}

export type NodeHistoryCursor = Pick<Revision, "nodeId" | "seq" | "opIndex">;
export type TextRestore = NodeHistoryCursor & {
  timeline: string;
  expectedSeq: number;
  side: "before" | "after";
};

// Treat an unfinished spoiler as sensitive too: keystroke saves can precede
// the closing fence. A hidden side must never be selectable by guessing its key.
export function versionText(node: Node | null) {
  return node &&
    node.mirrorOf === null &&
    !node.isTask &&
    !node.completed &&
    node.kind === null &&
    !node.text.includes("||")
    ? node.text
    : null;
}

function validPosition(seq: number, opIndex: number) {
  return (
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    Number.isSafeInteger(opIndex) &&
    opIndex >= 0
  );
}

// Resolve exactly one retained image, never caller-supplied text. Read both
// halves of large edits and reject a deletion even when selecting its before.
export function readRestoreImage(
  sql: SqlStorage,
  { nodeId, seq, opIndex, side }: NodeHistoryCursor & Pick<TextRestore, "side">,
  now: number,
) {
  if (
    !nodeId ||
    !validPosition(seq, opIndex) ||
    (side !== "before" && side !== "after")
  )
    return null;
  const rows = sql
    .exec<HistoryRow>(
      `SELECT h.* FROM node_history h JOIN history_live l USING (nodeId)
       WHERE h.seq = ? AND h.opIndex = ? AND h.nodeId = ?
       AND (h.seq, h.opIndex) >= (l.seq, l.opIndex)`,
      seq,
      opIndex,
      nodeId,
    )
    .toArray();
  if (rows.some((row) => row.recordedAt <= now - RETENTION_MS)) return null;
  const revision = decodeNodeHistory(rows)[0];
  return revision?.after ? revision[side] : null;
}

export type NodeHistoryPage = {
  revisions: Revision[];
  nextCursor: NodeHistoryCursor | null;
};
const PAGE_REVISIONS = 25;
const PAGE_BYTES = 1024 * 1024;

// The enrolled DO supplies its own clock. Keep both reads synchronous: no
// write, expiry or restore can interleave between sizing and fetching images.
export function readNodeHistory(
  sql: SqlStorage,
  nodeId: string,
  now: number,
  cursor: NodeHistoryCursor | null = null,
  liveOnly = false,
): NodeHistoryPage {
  if (
    cursor !== null &&
    (cursor.nodeId !== nodeId || !validPosition(cursor.seq, cursor.opIndex))
  )
    throw new RangeError("Invalid node history cursor");

  // Apply the lifetime fence before sizing and lookahead, not just to the
  // returned rows. Without a fence the live node has no proven revisions.
  const floor = liveOnly
    ? sql
        .exec<{ seq: number; opIndex: number }>(
          "SELECT seq, opIndex FROM history_live WHERE nodeId = ?",
          nodeId,
        )
        .toArray()[0]
    : { seq: 0, opIndex: 0 };
  if (!floor) return { revisions: [], nextCursor: null };

  // Walk history_by_node backwards. Size every TEXT column in UTF-8, plus
  // room for the numeric columns and row header. Neither the lookahead nor
  // a revision rejected for size should bring its text into the Worker.
  const candidates = sql.exec<{ seq: number; opIndex: number; bytes: number }>(
    `SELECT seq, opIndex, SUM(160 + octet_length(nodeId) + octet_length(text)
       + octet_length(channel) + coalesce(octet_length(parentId), 0)
       + coalesce(octet_length(prevSiblingId), 0) + coalesce(octet_length(mirrorOf), 0)
       + coalesce(octet_length(origin), 0) + coalesce(octet_length(kind), 0)
       + coalesce(octet_length(middle), 0) + coalesce(octet_length(delta), 0)) AS bytes
     FROM node_history WHERE nodeId = ? AND (seq, opIndex) < (?, ?)
       AND (seq, opIndex) >= (?, ?)
     GROUP BY seq, opIndex HAVING MIN(recordedAt) > ?
     ORDER BY seq DESC, opIndex DESC LIMIT ?`,
    nodeId,
    cursor?.seq ?? Number.MAX_SAFE_INTEGER,
    cursor?.opIndex ?? Number.MAX_SAFE_INTEGER,
    floor.seq,
    floor.opIndex,
    now - RETENTION_MS,
    PAGE_REVISIONS + 1,
  );
  const keys: [number, number][] = [];
  let remaining = PAGE_BYTES;
  let nextCursor: NodeHistoryCursor | null = null;
  for (const { seq, opIndex, bytes } of candidates) {
    // Always make progress, even if the newest revision alone exceeds budget.
    const last = keys.at(-1);
    if (last && (keys.length === PAGE_REVISIONS || bytes > remaining)) {
      nextCursor = { nodeId, seq: last[0], opIndex: last[1] };
      break;
    }
    keys.push([seq, opIndex]);
    remaining -= bytes;
  }
  if (!keys.length) return { revisions: [], nextCursor: null };

  // Only fetch complete, unexpired keys, not the intervening range.
  const rows = sql.exec<HistoryRow>(
    `SELECT * FROM node_history WHERE nodeId = ? AND (seq, opIndex) IN
       (SELECT value ->> 0, value ->> 1 FROM json_each(?))
     ORDER BY seq DESC, opIndex DESC`,
    nodeId,
    JSON.stringify(keys),
  );
  return { revisions: decodeNodeHistory(rows), nextCursor };
}

const insert = `INSERT INTO node_history (seq, opIndex, nodeId, recordedAt, side, text, channel,
  ${fields.join(",")}, prefix, suffix, middle, delta, typingStart)
  VALUES (?, ?, ?, ?, ?, ?, ?, ${fields.map(() => "?").join(",")}, ?, ?, ?, ?, ?)`;

export function recordNodeHistory(
  sql: SqlStorage,
  before: readonly Node[],
  frames: readonly ChangeFrame[],
  channel: HistoryChannel,
  now: number,
  typingStart?: number,
) {
  // Reuse the lock check's snapshot. Track only touched IDs and advance their
  // images in op order, including repeated changes across frame boundaries.
  const nodes = new Map<string, Node | undefined>();
  // The live table already reflects the whole transaction. Only the first
  // operation after the last deletion may start the surviving lifetime.
  const firstLive = new Map<string, [number, number]>();
  for (const { seq, ops } of frames) {
    for (const [index, op] of ops.entries()) {
      const id = op.op === "delete" ? op.key : op.value.id;
      nodes.set(id, undefined);
      if (op.op === "delete") firstLive.delete(id);
      else if (!firstLive.has(id)) firstLive.set(id, [seq, index]);
    }
  }
  for (const node of before) {
    if (nodes.has(node.id)) nodes.set(node.id, node);
  }
  for (const { seq, ops } of frames) {
    const starts: [string, number][] = [];
    for (const [index, op] of ops.entries()) {
      const id = op.op === "delete" ? op.key : op.value.id;
      const first = firstLive.get(id);
      if (first?.[0] === seq && first[1] === index) starts.push([id, index]);
      const previous = nodes.get(id);
      let next = op.op === "delete" ? undefined : op.value;
      // putNode's conflict update preserves these columns. PATCH already
      // supplies the canonical row read back from SQLite.
      if (previous && next && channel !== "browser-patch") {
        next = {
          ...next,
          origin: previous.origin,
          createdAt: previous.createdAt,
        };
      }
      nodes.set(id, next);
      if (previous && next && sameAuthoring(previous, next)) continue;
      const put = (
        side: number,
        node: Node,
        diff?: ReturnType<typeof difference>,
      ) => {
        sql.exec(
          insert,
          seq,
          index,
          id,
          now,
          side,
          node.text,
          channel,
          ...fields.map((key) => packed(node[key])),
          diff?.prefix ?? null,
          diff?.suffix ?? null,
          diff?.middle ?? null,
          diff?.delta ?? null,
          typingStart ?? null,
        );
      };
      // Bound code-point arrays and never combine two huge texts in one
      // 2 MB SQLite row. Raw TEXT avoids JSON escaping even on deletion.
      if (
        previous &&
        next &&
        previous.text.length + next.text.length <= 100_000
      ) {
        put(PAIR, previous, difference(previous, next));
      } else {
        if (previous) put(BEFORE, previous);
        if (next) put(AFTER, next);
      }
    }
    if (starts.length)
      sql.exec(
        `INSERT OR IGNORE INTO history_live (nodeId, seq, opIndex)
         SELECT value ->> 0, ?, value ->> 1 FROM json_each(?)`,
        seq,
        JSON.stringify(starts),
      );
  }
}

export async function armHistoryExpiry(storage: DurableObjectStorage) {
  if ((await storage.getAlarm()) !== null) return;
  if (!hasHistoryTable(storage.sql)) return;
  const next = nextExpiry(storage.sql);
  if (next !== undefined) await storage.setAlarm(next);
}
