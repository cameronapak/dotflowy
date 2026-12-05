/**
 * Off-site backup keys, sweep targeting, snapshot validation and coordinated
 * R2 purge. The real account-deletion workflow lives in capture-real.test.ts.
 */

import { expect, test } from "bun:test";
import { Schema } from "effect";

import type { Node } from "../src/data/wire-schema";

import {
  OutlineBackupQueue,
  OutlineSnapshotSchema,
  backupKey,
  backupKeyForDate,
  backupPrefix,
  backupTargets,
  deleteOutlineBackups,
  isBackupDateKey,
  utcDateKey,
} from "./backup";

const decode = Schema.decodeUnknownSync(OutlineSnapshotSchema);

const NODE: Node = {
  id: "a",
  parentId: null,
  prevSiblingId: null,
  text: "Alpha",
  isTask: false,
  completed: false,
  collapsed: false,
  bookmarkedAt: null,
  locked: false,
  mirrorOf: null,
  createdAt: 1,
  updatedAt: 1,
  origin: null,
  kind: null,
};

const SNAPSHOT = {
  version: 2,
  exportedAt: 1_700_000_000_000,
  seq: 42,
  nodes: [NODE],
  kv: [
    {
      collection: "daily-index",
      key: "2026-07-17",
      value: '{"nodeId":"a"}',
      updatedAt: 1,
    },
  ],
};

test("backup keys hold one object per DO per UTC day and reject path fragments", () => {
  // 2026-07-17T23:30Z stays the 17th regardless of the box's local zone.
  const at = Date.parse("2026-07-17T23:30:00Z");
  expect(utcDateKey(at)).toBe("2026-07-17");
  expect(backupKey("u1", at)).toBe("backups/u1/2026-07-17.json");
  expect(backupPrefix("u1")).toBe("backups/u1/");
  // The restore route builds keys from the date string with no Date round-trip,
  // so a calendar-invalid shape (2026-02-31) lands as a clean "no backup" miss,
  // never a NaN→RangeError defect.
  expect(backupKeyForDate("u1", "2026-07-17")).toBe(
    "backups/u1/2026-07-17.json",
  );
  expect(backupKeyForDate("u1", "2026-02-31")).toBe(
    "backups/u1/2026-02-31.json",
  );
  expect(isBackupDateKey("2026-07-17")).toBe(true);
  expect(isBackupDateKey("2026-7-17")).toBe(false);
  expect(isBackupDateKey("../other-user/2026-07-17")).toBe(false);
  expect(isBackupDateKey("2026-07-17.json")).toBe(false);
});

test("backupTargets maps ids through the resolver and dedupes the owner DO", () => {
  // The resolver stands in for resolveUserId — the sweep injects the real one
  // so the owner→'default' mapping lives in exactly one place.
  const resolve = (id: string) => (id === "owner" ? "default" : id);
  expect(backupTargets(["u1", "owner", "u2"], resolve)).toEqual([
    "u1",
    "default",
    "u2",
  ]);
  // A stray literal 'default' row must not double-export the owner DO.
  expect(backupTargets(["owner", "default"], resolve)).toEqual(["default"]);
});

test("a purge waits for an in-flight backup write before deleting every page", async () => {
  const queue = new OutlineBackupQueue();
  const first = "backups/default/2026-07-16.json";
  const last = "backups/default/2026-07-17.json";
  const neighbor = "backups/default-neighbor/2026-07-17.json";
  const archive = "retired/backups/default/2026-07-17.json";
  const keys = new Set([first, neighbor, archive]);
  const started = Promise.withResolvers<void>();
  const finishWrite = Promise.withResolvers<void>();
  const writing = queue.run(async () => {
    started.resolve();
    await finishWrite.promise;
    keys.add(last);
  });
  await started.promise;

  const pages: (string | undefined)[] = [];
  const purging = queue.run(() =>
    deleteOutlineBackups(
      {
        async list(options) {
          expect(options?.prefix).toBe("backups/default/");
          pages.push(options?.cursor);
          const key = options?.cursor ? last : first;
          // SAFETY: the purge only uses each object's key.
          const objects = keys.has(key) ? [{ key } as R2Object] : [];
          return options?.cursor
            ? { objects, truncated: false, delimitedPrefixes: [] }
            : {
                objects,
                truncated: true,
                cursor: "next",
                delimitedPrefixes: [],
              };
        },
        async delete(objects) {
          for (const key of [objects].flat()) keys.delete(key);
        },
      },
      "default",
    ),
  );
  await Promise.resolve();
  expect(pages).toEqual([]);
  finishWrite.resolve();
  await Promise.all([writing, purging]);
  expect(pages).toEqual([undefined, "next"]);
  expect([...keys]).toEqual([neighbor, archive]);
});

test("OutlineSnapshotSchema accepts a well-formed snapshot and rejects malformed ones at the trust boundary", () => {
  expect(() => decode(SNAPSHOT)).not.toThrow();
  const { kind: _kind, ...nodeMissingField } = NODE;
  expect(() => decode({ ...SNAPSHOT, nodes: [nodeMissingField] })).toThrow();
  // locked is required now, but a version-1 snapshot restores as unlocked.
  const { locked: _locked, ...unlockedNode } = NODE;
  expect(() => decode({ ...SNAPSHOT, nodes: [unlockedNode] })).toThrow();
  expect(
    decode({ ...SNAPSHOT, version: 1, nodes: [unlockedNode] }).nodes[0]?.locked,
  ).toBe(false);
  // A kv value must be the raw stored TEXT, not a parsed object.
  const parsedKv = { ...SNAPSHOT.kv[0], value: { nodeId: "a" } };
  expect(() => decode({ ...SNAPSHOT, kv: [parsedKv] })).toThrow();
  const { version: _v, ...noVersion } = SNAPSHOT;
  expect(() => decode(noVersion)).toThrow();
});
