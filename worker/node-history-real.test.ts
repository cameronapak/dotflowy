import { afterEach, beforeAll, expect, test } from "bun:test";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

import type { UserOutlineDO } from "./outline-do";

import { createNode } from "../src/data/tree";
import {
  decodeNodeHistory,
  type HistoryRow,
  type NodeHistoryCursor,
  type NodeHistoryPage,
} from "./node-history";

let fixtureSource: string;
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { UserOutlineDO } from './worker/outline-do';
        import { readNodeHistory } from './worker/node-history';
        export class Fixture extends UserOutlineDO {
          async imagesAt(action, now) {
            const clock = Date.now;
            Date.now = () => now;
            try { return await this.images(action, 50) }
            finally { Date.now = clock }
          }
          async raceExpiry(name, now, text) {
            const bucket = this.env.IMAGES;
            const remove = bucket.delete.bind(bucket);
            let result;
            bucket.delete = async keys => {
              result = this.tryPatch([{id:'a',changes:{text}}]);
              await remove(keys);
            };
            try { await this.writeBackup(name, now); return result }
            finally { bucket.delete = remove }
          }
          historyDeadline() { return this.ctx.storage.getAlarm() }
          expire() { return this.alarm() }
          historyPage(id, cursor, now = Date.now()) {
            return readNodeHistory(this.ctx.storage.sql, id, now, cursor)
          }
          tryPatch(...args) {
            try { return this.patchNodes(...args) }
            catch (error) { return error.message }
          }
          tryBatch(...args) {
            try { return this.applyBatch(...args) }
            catch (error) { return error.message }
          }
          tryCapture(input) {
            try { return this.captureDaily(input, null) }
            catch (error) { return error.message }
          }
          async tryRestoreText(review) {
            try { return await this.restoreNodeText(review) }
            catch (error) { return error.message }
          }
          bookmark() { return this.ctx.storage.getCurrentBookmark() }
          async armRewind() {
            // Local storage cannot rewind. Exercise the interval between a
            // successful arm and the deferred restart, not the rewind itself.
            this.ctx.storage.onNextSessionRestoreBookmark = async () => 'undo';
            return this.restoreToTime({kind: 'bookmark', bookmark: 'earlier'})
          }
          async tryWipe(name) {
            try { await this.wipe(name); return 'wiped' }
            catch (error) { return error.message }
          }
          async tryRestore(snapshot) {
            try {
              return typeof snapshot === 'string'
                ? await this.restoreToTime({kind: 'bookmark', bookmark: snapshot})
                : await this.restoreSnapshot(snapshot)
            } catch (error) { return error.message }
          }
        }
        export default {};`,
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "browser"],
    external: ["cloudflare:*", "node:*"],
    target: "es2022",
  });
  fixtureSource = outputFiles[0]!.text;
});

let mf: Miniflare;
afterEach(async () => {
  await mf.dispose();
});

async function outline(
  enrollment?: "account" | "owner" | "other" | "mismatch",
) {
  const userId = crypto.randomUUID();
  const name = enrollment === "owner" ? "default" : userId;
  const env = {
    USER_OUTLINE: {
      type: "durable-object",
      worker: "history",
      exportName: "Fixture",
    },
    BACKUPS: { type: "r2", name: "disposable" },
    IMAGES: { type: "r2", name: "disposable-images" },
  } as const;
  mf = new Miniflare({
    unsafeInspectDurableObjects: true,
    workers: [
      {
        config: {
          type: "worker",
          name: "history",
          compatibilityDate: "2026-06-23",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "worker.mjs",
            modulesRoot: process.cwd(),
            modules: {
              "worker.mjs": { type: "esm", contents: fixtureSource },
            },
          },
          env:
            enrollment === undefined
              ? env
              : {
                  ...env,
                  OWNER_USER_ID: {
                    type: "text",
                    value: enrollment === "owner" ? userId : "owner",
                  },
                  NODE_HISTORY_USER_ID: {
                    type: "text",
                    value:
                      enrollment === "other" || enrollment === "mismatch"
                        ? "owner"
                        : userId,
                  },
                  LOCAL_TEXT_USER_ID: {
                    type: "text",
                    value:
                      enrollment === "owner" || enrollment === "mismatch"
                        ? userId
                        : "owner",
                  },
                },
          exports: { Fixture: { type: "durable-object", storage: "sqlite" } },
        },
      },
    ],
  });
  const namespace = await mf.getDurableObjectNamespace("USER_OUTLINE");
  const proxy = namespace.get(namespace.idFromName(name));
  // SAFETY: Miniflare doesn't infer the RPC methods of our bundled subclass.
  const stub = proxy as typeof proxy &
    DurableObjectStub<UserOutlineDO> & {
      imagesAt(
        action: Parameters<UserOutlineDO["images"]>[0],
        now: number,
      ): ReturnType<UserOutlineDO["images"]>;
      raceExpiry(
        name: string,
        now: number,
        text: string,
      ): Promise<string | number>;
      historyDeadline(): Promise<number | null>;
      expire(): Promise<void>;
      historyPage(
        id: string,
        cursor?: NodeHistoryCursor | null,
        now?: number,
      ): Promise<NodeHistoryPage>;
      tryPatch(
        ...args: Parameters<UserOutlineDO["patchNodes"]>
      ): Promise<string | number>;
      tryBatch(
        ...args: Parameters<UserOutlineDO["applyBatch"]>
      ): Promise<string | number>;
      tryCapture(
        input: Parameters<UserOutlineDO["captureDaily"]>[0],
      ): Promise<string | object>;
      tryRestoreText(
        review: Parameters<UserOutlineDO["restoreNodeText"]>[0],
      ): Promise<string | number>;
      bookmark(): Promise<string>;
      armRewind(): ReturnType<UserOutlineDO["restoreToTime"]>;
      tryWipe(name: string): Promise<string>;
      tryRestore(
        snapshot: string | Parameters<UserOutlineDO["restoreSnapshot"]>[0],
      ): Promise<string | object>;
    };
  await stub.upsertNodes([
    createNode({ id: "a", text: "old" }),
    createNode({ id: "b", prevSiblingId: "a" }),
  ]);
  const db = await mf.unsafeGetDurableObjectStorage("history", "Fixture", {
    name,
  });
  const history = async () => {
    const rows = await db.exec(
      "SELECT * FROM node_history ORDER BY seq, opIndex, side",
    );
    // SAFETY: Miniflare does not infer the schema of SELECT *.
    return decodeNodeHistory(rows as HistoryRow[]);
  };
  return { name, stub, db, history };
}

const tables = "SELECT name FROM sqlite_master WHERE name='node_history'";

test("a restored snapshot keeps the original image through expiry, then releases it after the last reference", async () => {
  const { name, stub } = await outline();
  const bucket = await mf.getR2Bucket("IMAGES");
  const day = 86_400_000;
  const start = Date.now() + day;
  const upload = await stub.images(
    {
      kind: "upload",
      bytes: new ArrayBuffer(50),
      extension: "png",
      attemptId: crypto.randomUUID(),
    },
    50,
  );
  if (!upload || !("name" in upload) || !upload.name)
    throw new Error("Upload refused");
  const key = `${stub.id.toString()}/${upload.name}`;
  const text = `![Landscape](images/${upload.name} "50%")`;
  await stub.patchNodes([{ id: "a", changes: { text } }]);
  const snapshot = await stub.exportSnapshot();
  await stub.patchNodes([{ id: "a", changes: { text: "removed" } }]);
  await stub.writeBackup(name, start);
  await stub.writeBackup(name, start + 29 * day);
  expect(await bucket.head(key)).not.toBeNull();
  await stub.restoreSnapshot(snapshot);
  await stub.writeBackup(name, start + 31 * day);
  expect(await bucket.head(key)).not.toBeNull();
  await stub.patchNodes([
    {
      id: "a",
      changes: {
        text: `![Landscape](images/${upload.name} "thumbnail 720x405")`,
      },
    },
  ]);
  expect(
    await stub.images({ kind: "purge", name: upload.name }, 50),
  ).toMatchObject({ status: 409 });
  await stub.patchNodes([{ id: "a", changes: { text: "removed again" } }]);
  await stub.writeBackup(name, start + 32 * day);
  // No image operation observes this reattachment before the second removal.
  await stub.patchNodes([{ id: "a", changes: { text } }]);
  await stub.patchNodes([{ id: "a", changes: { text: "gone" } }]);
  await stub.writeBackup(name, start + 62 * day);
  expect(await bucket.head(key)).not.toBeNull();
  expect(await stub.raceExpiry(name, start + 92 * day, text)).toContain(
    "Image deletion",
  );
  expect((await stub.getNodes()).find((n) => n.id === "a")?.text).toBe("gone");
  expect(await bucket.head(key)).toBeNull();
});

test("a late receipt or replay cannot reserve already occupied space", async () => {
  const { stub } = await outline();
  const first = {
    kind: "upload" as const,
    bytes: new ArrayBuffer(12),
    extension: "csv",
    filename: "First.csv",
    attemptId: crypto.randomUUID(),
  };
  const original = await stub.images(first, 50);
  if (!original || !("name" in original) || !original.name)
    throw new Error("Upload refused");
  const later = Date.now() + 120_000;
  const full = await stub.imagesAt(
    { ...first, bytes: new ArrayBuffer(50), attemptId: crypto.randomUUID() },
    later,
  );
  if (!full || !("name" in full) || !full.name)
    throw new Error("Upload refused");
  await stub.patchNodes([
    { id: "a", changes: { text: `[Full.csv](files/${full.name} "50")` } },
  ]);
  const receipt = { kind: "receipt" as const, attemptId: first.attemptId };
  for (const action of [receipt, first])
    expect(await stub.imagesAt(action, later + 1)).toMatchObject({
      status: 429,
      storageFull: true,
    });
  expect(await stub.imagesAt({ kind: "usage" }, later + 2)).toMatchObject({
    live: 50,
    retained: 12,
  });
  await stub.patchNodes([{ id: "a", changes: { text: "" } }]);
  expect(await stub.imagesAt(receipt, later + 3)).toMatchObject({
    name: original.name,
  });
});

test("purging a removed file preserves other filenames in the response", async () => {
  const { stub } = await outline();
  const upload = (filename: string) =>
    stub.images(
      {
        kind: "upload",
        bytes: new ArrayBuffer(12),
        extension: "csv",
        filename,
        attemptId: crypto.randomUUID(),
      },
      50,
    );
  const first = await upload("First.csv");
  if (!first || !("name" in first) || !first.name)
    throw new Error("Upload refused");
  await upload("Café.csv");
  const later = Date.now() + 120_000;
  const result = await stub.imagesAt(
    { kind: "purge", name: first.name },
    later,
  );
  expect(result).toMatchObject({ removed: [{ filename: "Café.csv" }] });
  expect(result).toEqual(await stub.imagesAt({ kind: "usage" }, later + 1));
});

test("file recovery retains original metadata and protects a renamed second reference", async () => {
  const { stub } = await outline();
  const filename = "Café.gpx";
  const upload = await stub.images(
    {
      kind: "upload",
      bytes: new ArrayBuffer(12),
      extension: "gpx",
      filename,
      attemptId: crypto.randomUUID(),
    },
    50,
  );
  if (!upload || !("name" in upload) || !upload.name)
    throw new Error("Upload refused");
  const name = upload.name;
  const later = Date.now() + 120_000;
  const restore = (nodeLimit: number) =>
    stub.images({ kind: "restore", name, nodeLimit }, 50);
  expect(await restore(2)).toMatchObject({ status: 403 });
  expect(await stub.imagesAt({ kind: "usage" }, later)).toMatchObject({
    removed: [{ name, filename, size: 12 }],
  });
  expect(await restore(3)).toMatchObject({ restored: true });
  const node = (await stub.getNodes()).find(
    (n) => n.text === `[Café.gpx](files/${name} "12")`,
  );
  if (!node) throw new Error("Missing restored reference");
  await stub.patchNodes([
    { id: "a", changes: { text: `[Trail.gpx](files/${name} "12")` } },
    { id: node.id, changes: { text: "" } },
  ]);
  expect(await restore(4)).toMatchObject({ status: 409 });
  expect(await stub.imagesAt({ kind: "purge", name }, later + 1)).toMatchObject(
    { status: 409 },
  );
  await stub.patchNodes([{ id: "a", changes: { text: "" } }]);
  expect(await stub.imagesAt({ kind: "usage" }, later + 2)).toMatchObject({
    removed: [{ name, filename, since: later + 2 }],
  });
});

test("image recovery checks the original and Home limit under the purge queue", async () => {
  const { stub } = await outline();
  const attempt = {
    kind: "upload" as const,
    bytes: new ArrayBuffer(12),
    extension: "png",
    attemptId: crypto.randomUUID(),
  };
  const upload = await stub.images(attempt, 50);
  if (!upload || !("name" in upload) || !upload.name)
    throw new Error("Upload refused");
  const name = upload.name;
  const later = Date.now() + 120_000;
  expect(await stub.imagesAt({ kind: "usage" }, later)).toMatchObject({
    retained: 12,
  });
  const retryAt = later + 29 * 86_400_000;
  expect(await stub.imagesAt(attempt, retryAt)).toMatchObject({ name });
  expect(
    await stub.imagesAt({ kind: "purge", name }, retryAt + 1000),
  ).toMatchObject({ status: 409 });
  expect(await stub.imagesAt({ kind: "usage" }, retryAt + 2000)).toMatchObject({
    retained: 0,
  });
  expect(
    await stub.imagesAt({ kind: "usage" }, retryAt + 61_000),
  ).toMatchObject({
    retained: 12,
    removed: [{ name, since: later }],
  });
  const restore = (nodeLimit: number) =>
    stub.images({ kind: "restore", name, nodeLimit }, 50);
  expect(await restore(2)).toMatchObject({ status: 403 });
  expect(await restore(3)).toMatchObject({ restored: true });
  const home = await stub.getNodes();
  expect(home).toHaveLength(3);
  expect(
    home.find((n) => n.text === `![](images/${name})`)?.prevSiblingId,
  ).toBe("b");
  expect(await stub.images({ kind: "purge", name }, 50)).toMatchObject({
    status: 409,
  });
  expect(await restore(4)).toMatchObject({ status: 409 });
  expect(
    await stub.images(
      { kind: "restore", name: `${crypto.randomUUID()}.png`, nodeLimit: null },
      50,
    ),
  ).toMatchObject({ status: 409 });
  expect(await stub.getNodes()).toEqual(home);
});
const fault = `INSERT INTO node_history (seq,opIndex,nodeId,recordedAt,side,text,channel,
  isTask,completed,collapsed,locked,createdAt,updatedAt)
  VALUES (2,1,?,0,?,'fault',?,0,0,0,0,0,0)`;

test("an armed rewind cannot acknowledge edits or deletion it will reverse on restart", async () => {
  const { stub, name } = await outline("owner");
  const edit = [{ id: "a", changes: { text: "before rewind" } }];
  expect(await stub.tryPatch(edit)).toBe(2);
  expect(await stub.armRewind()).toMatchObject({ targetBookmark: "earlier" });
  const late = await stub.tryPatch([{ id: "a", changes: { text: "lost" } }]);
  const wipe = await stub.tryWipe(name);
  expect({ late, wipe }).toEqual({
    late: "OUTLINE_FROZEN",
    wipe: "OUTLINE_FROZEN",
  });
  expect(await stub.getNodesWithSeq()).toMatchObject({ seq: 2 });
});

test("a restored sequence and identical text cannot authorize an old device", async () => {
  const { stub, name, db } = await outline("owner");
  const base = await stub.recoverySnapshot();
  if (!("nodes" in base)) throw new Error("Expected a full recovery snapshot");
  const storedText = {
    id: "a",
    expectedText: "old",
    changes: { text: "offline", updatedAt: 22 },
  };
  const receipt = { id: crypto.randomUUID(), since: base.seq + 1 };
  expect(
    await stub.patchStoredText({
      storedText,
      receipt,
      timeline: base.timeline,
    }),
  ).toBe("stale");
  // An old device presenting the replacement's exact cursor simulates a
  // reused sequence after PITR. Miniflare cannot run actual Cloudflare PITR.
  await stub.restoreSnapshot({ nodes: base.nodes, kv: [] });
  const replaced = await stub.recoverySnapshot();
  expect(replaced.seq).toBe(receipt.since);
  expect(replaced.timeline).not.toBe(base.timeline);
  expect(
    await stub.livePatch(
      base.timeline,
      [storedText],
      undefined,
      false,
      true,
      receipt,
    ),
  ).toBe("stale");
  expect(
    await stub.patchStoredText({
      storedText,
      receipt,
      timeline: base.timeline,
    }),
  ).toBe("stale");
  expect(await stub.getNodesWithSeq()).toMatchObject({
    nodes: base.nodes,
    seq: replaced.seq,
  });
  const accepted = { storedText, receipt, timeline: replaced.timeline };
  expect(await stub.patchStoredText(accepted)).toBe(3);
  for (const changed of [
    { ...storedText, changes: { text: "different", updatedAt: 22 } },
    { ...storedText, changes: { text: "offline", updatedAt: 23 } },
    { ...storedText, id: "b" },
    { ...storedText, expectedText: "different" },
  ]) {
    expect(
      await stub.patchStoredText({ ...accepted, storedText: changed }),
    ).toBe("stale");
  }
  for (const changed of [
    { ...receipt, since: 3 },
    { ...receipt, creates: [{ nodeId: "a", receiptId: crypto.randomUUID() }] },
  ]) {
    expect(await stub.patchStoredText({ ...accepted, receipt: changed })).toBe(
      "stale",
    );
  }
  const evidence = await db.exec(
    "SELECT ops, patchId FROM changelog WHERE seq = 3",
  );
  expect(evidence).toHaveLength(1);
  expect(JSON.stringify(evidence)).not.toMatch(/offline|old/);
  expect(
    await stub.patchStoredText({
      storedText,
      receipt,
      timeline: base.timeline,
    }),
  ).toBe("stale");
  // An ordinary PATCH can use the same UUID without claiming the stored edit.
  const convert = () =>
    stub.patchNodes(
      [{ id: "a", changes: { mirrorOf: "b" } }],
      undefined,
      false,
      true,
      receipt,
    );
  expect(await convert()).toBe(4);
  expect(await convert()).toBe(4);
  // The mirror now displays b. A lost reply still resolves from another tab;
  // a fresh edit must not write hidden text.
  const mirrored = await stub.getNodesWithSeq();
  expect(
    await stub.patchStoredText({ ...accepted, clientId: "other-tab" }),
  ).toBe(3);
  expect(
    await stub.patchStoredText({
      timeline: replaced.timeline,
      receipt: { id: crypto.randomUUID(), since: 3 },
      storedText: {
        id: "a",
        expectedText: "offline",
        changes: { text: "hidden", updatedAt: 23 },
      },
    }),
  ).toBe("stale");
  expect(await stub.getNodesWithSeq()).toEqual(mirrored);
  const bucket = await mf.getR2Bucket("BACKUPS");
  expect((await bucket.list()).objects).toHaveLength(1);
  await stub.wipe(name);
  expect((await bucket.list()).objects).toHaveLength(0);
  expect(
    await db.exec("SELECT 1 FROM sqlite_master WHERE name = 'stored_refusal'"),
  ).toEqual([]);
});

test("discarded stored edits stay refused after a peer undoes the conflict and unlocks", async () => {
  const { stub, db, history } = await outline("owner");
  const { timeline, seq: since } = await stub.recoverySnapshot();
  const receipt = () => ({ id: crypto.randomUUID(), since });
  const text = {
    timeline,
    receipt: receipt(),
    storedText: {
      id: "a",
      expectedText: "old",
      changes: { text: "private draft", updatedAt: 12 },
    },
  };
  const split = {
    timeline,
    clientId: "phone",
    receipt: receipt(),
    storedAction: {
      kind: "split",
      nodeId: "new",
      sourceId: "a",
      parentId: null,
      followerId: "b",
      leftText: "o",
      text: "ld",
    },
  } as const;
  const lock = (locked: boolean) =>
    stub.patchNodes([{ id: "a", changes: { locked } }], undefined, true);
  const rename = (value: string) =>
    stub.patchNodes([{ id: "a", changes: { text: value } }]);
  expect(await rename("peer")).toBe(2);
  expect(await stub.patchStoredText(text)).toBe("stale");
  expect(await stub.applyStoredAction(split, null)).toBe("stale");
  expect(await rename("old")).toBe(3);
  expect(await lock(true)).toBe(4);
  const lockedText = { ...text, receipt: receipt() };
  const child = {
    ...split,
    receipt: receipt(),
    storedAction: {
      kind: "create",
      nodeId: "child",
      parentId: "a",
      text: "private child",
    },
  } as const;
  expect(await stub.patchStoredText(lockedText)).toBe("locked");
  expect(await stub.applyStoredAction(child, null)).toBe("locked");
  expect(await lock(false)).toBe(5);
  const before = await stub.getNodesWithSeq();
  const revisions = await history();
  expect(await stub.patchStoredText({ ...text, clientId: "tab" })).toBe(
    "stale",
  );
  expect(await stub.applyStoredAction(split, null)).toBe("stale");
  expect(
    await stub.patchStoredText({
      ...lockedText,
      receipt: { ...lockedText.receipt, since: before.seq },
    }),
  ).toBe("stale");
  expect(await stub.patchStoredText(lockedText)).toBe("locked");
  expect(await stub.applyStoredAction(child, null)).toBe("locked");
  expect(await stub.getNodesWithSeq()).toEqual(before);
  expect(await history()).toEqual(revisions);
  expect(await db.exec("SELECT COUNT(*) AS n FROM changelog")).toEqual([
    { n: 5 },
  ]);
  const refusals = await db.exec("SELECT * FROM stored_refusal");
  expect(refusals).toHaveLength(4);
  expect(JSON.stringify(refusals)).not.toMatch(/private|old|phone/);
  // Both plans fit again, and unrelated receipts at the same base still work.
  expect(
    await stub.applyStoredAction({ ...split, receipt: receipt() }, null),
  ).toBe(6);
  expect(
    await stub.applyStoredAction({ ...child, receipt: receipt() }, null),
  ).toBe(7);
});

test("a full refusal log cannot evict a live decision or acknowledge an unrecorded refusal", async () => {
  const { stub, db } = await outline("owner");
  const { timeline, seq: since } = await stub.recoverySnapshot();
  const edit = {
    timeline,
    clientId: "phone",
    receipt: { id: crypto.randomUUID(), since },
    storedAction: { kind: "create", nodeId: "c", parentId: null, text: "new" },
  } as const;
  expect(await stub.applyStoredAction(edit, 2)).toBeNull();
  await db.exec(`WITH RECURSIVE pad(n) AS (
      SELECT 1 UNION ALL SELECT n+1 FROM pad WHERE n < 999
    ) INSERT INTO stored_refusal (id, digest, since, reason)
      SELECT 'pad-' || n, 'digest', 1, 'stale' FROM pad`);
  const next = { ...edit, receipt: { id: crypto.randomUUID(), since } };
  await expect(stub.applyStoredAction(next, 2)).rejects.toThrow();
  expect(await stub.applyStoredAction(edit, 3)).toBeNull();
  expect(await stub.applyStoredAction(next, 3)).toBe(2);
  expect(await stub.applyStoredAction(next, 2)).toBe(2);

  // Permanent removal advances the proof floor. Reclaim the old refusals
  // without making their requests eligible, or losing the successful retry.
  expect(await stub.deleteNodes(["c"])).toBe(true);
  expect(await stub.forgetDeletedNode("c", { timeline, seq: 3 })).toBe(true);
  const fresh = {
    ...edit,
    receipt: { id: crypto.randomUUID(), since: 3 },
    storedAction: { ...edit.storedAction, nodeId: "d" },
  };
  expect(await stub.applyStoredAction(fresh, 2)).toBeNull();
  expect(await db.exec("SELECT since FROM stored_refusal")).toEqual([
    { since: 3 },
  ]);
  expect(await stub.applyStoredAction(edit, 3)).toBe("stale");
  expect(await stub.applyStoredAction(next, 3)).toBe(2);
});

test("forgetting a reviewed deletion prevents stale reinsertion and backup resurrection", async () => {
  const { stub, db } = await outline("owner");
  const initial = await stub.getNodesWithSeq();
  const b = initial.nodes.find((n) => n.id === "b")!;
  const receipt = { id: crypto.randomUUID(), since: initial.seq };
  const edit = () =>
    stub.patchNodes(
      [
        { id: "a", changes: { text: "keep" } },
        { id: "b", changes: { text: "forget" } },
      ],
      undefined,
      false,
      true,
      receipt,
    );
  expect(await edit()).toBe(2);
  const backup = await stub.exportSnapshot();
  const beforeDeletion = await stub.bookmark();
  expect(await stub.deleteNodes(["b"])).toBe(true);
  expect(
    await db.exec("SELECT seq FROM changelog WHERE ops LIKE '%forget%'"),
  ).toEqual([]);
  const { timeline, seq } = await stub.recoverySnapshot();
  expect((await stub.nodeHistory("b"))?.revisions[0]?.before?.text).toBe(
    "forget",
  );
  expect(await stub.forgetDeletedNode("b", { timeline, seq: 2 })).toBe(false);
  expect(await stub.forgetDeletedNode("a", { timeline, seq })).toBe(false);
  expect(await stub.forgetDeletedNode("b", { timeline, seq })).toBe(true);
  expect((await stub.nodeHistory("b"))?.revisions).toEqual([]);
  expect(await edit()).toBe(2);
  expect(
    await stub.patchStoredText({
      timeline,
      receipt: { id: crypto.randomUUID(), since: initial.seq },
      storedText: {
        id: "a",
        expectedText: "keep",
        changes: { text: "stale", updatedAt: 1 },
      },
    }),
  ).toBe("stale");
  expect(await db.exec("SELECT DISTINCT nodeId FROM node_history")).toEqual([
    { nodeId: "a" },
  ]);
  expect(
    await db.exec("SELECT seq FROM changelog WHERE ops LIKE '%forget%'"),
  ).toEqual([]);
  expect(await stub.tryBatch([{ op: "insert", value: b }])).toMatch(
    /permanently removed/,
  );
  expect(await stub.tryRestore({ nodes: backup.nodes, kv: backup.kv })).toMatch(
    /permanently removed/,
  );
  expect((await stub.getNodes()).map((n) => n.text)).toEqual(["keep"]);
  expect(await stub.tryRestore(beforeDeletion)).toMatch(/permanent removal/);
});

test.each([undefined, "other", "mismatch"] as const)(
  "unenrolled writes (%s) keep ordinary sync and create no history schema or cleanup alarm",
  async (enrollment) => {
    const { stub, db } = await outline(enrollment);
    expect(await stub.nodeHistory("a")).toBeNull();
    expect(await stub.patchNodes([{ id: "a", changes: { text: "new" } }])).toBe(
      2,
    );
    expect(await db.exec("SELECT ops FROM changelog WHERE seq = 2")).toEqual([
      { ops: expect.stringContaining('"text":"new"') },
    ]);
    expect(
      await stub.restoreNodeText({
        timeline: (await stub.recoverySnapshot()).timeline,
        expectedSeq: 2,
        nodeId: "a",
        seq: 2,
        opIndex: 0,
        side: "before",
      }),
    ).toBe("stale");
    expect(
      await stub.applyBatch([{ op: "delete", key: "b" }], undefined, 2),
    ).toBe(3);
    expect(await stub.deleteNodes(["a"])).toBe(true);
    expect(await db.exec(tables)).toEqual([]);
    expect(await stub.historyDeadline()).toBeNull();
  },
);

test("text restore commits one reviewed image as a new edit, never a stale or failed attempt", async () => {
  const { stub, db, history } = await outline("account");
  await stub.patchNodes([
    { id: "a", changes: { text: "🍏" } },
    { id: "b", changes: { text: "other" } },
    { id: "a", changes: { text: "🍎" } },
    { id: "a", changes: { text: "latest" } },
  ]);
  const page = await stub.nodeHistory("a");
  if (!page) throw new Error("Expected history");
  const review = {
    timeline: page.timeline,
    expectedSeq: page.seq,
    nodeId: "a",
    seq: 2,
    opIndex: 2,
    side: "after",
  } as const;
  await stub.patchNodes([{ id: "b", changes: { text: "peer" } }]);
  expect(await stub.restoreNodeText(review)).toBe("stale");
  await stub.patchNodes([
    { id: "b", changes: { prevSiblingId: null } },
    {
      id: "a",
      changes: {
        prevSiblingId: "b",
        collapsed: true,
        bookmarkedAt: 7,
        updatedAt: 8,
      },
    },
  ]);
  const reviewed = await stub.nodeHistory("a");
  expect(reviewed?.seq).toBe(4);
  const fresh = { ...review, expectedSeq: 4 };
  const before = await stub.getNodesWithSeq();
  const revisions = await history();
  for (const wrong of [
    { timeline: crypto.randomUUID() },
    { nodeId: "b" },
    { opIndex: 1 },
    { seq: 3 },
  ]) {
    expect(await stub.restoreNodeText({ ...fresh, ...wrong })).toBe("stale");
  }

  const response = await stub.fetch("http://localhost/sync", {
    headers: { upgrade: "websocket" },
  });
  const socket = response.webSocket!;
  socket.accept();
  const change = new Promise<unknown>((resolve) =>
    socket.addEventListener(
      "message",
      (event) => resolve(JSON.parse(String(event.data))),
      { once: true },
    ),
  );
  await db.exec(`CREATE TRIGGER reject_restore BEFORE INSERT ON node_history
    BEGIN SELECT RAISE(ABORT, 'history fault'); END`);
  expect(await stub.tryRestoreText(fresh)).toMatch(/history fault/);
  expect(await stub.getNodesWithSeq()).toEqual(before);
  expect(await history()).toEqual(revisions);
  expect(await db.exec("SELECT MAX(seq) AS seq FROM changelog")).toEqual([
    { seq: 4 },
  ]);
  await db.exec("DROP TRIGGER reject_restore");
  const start = Date.now();
  expect(await stub.restoreNodeText(fresh)).toBe(5);
  expect(await stub.restoreNodeText(fresh)).toBe("stale");
  const live = await stub.getNodesWithSeq();
  const prior = before.nodes.find((node) => node.id === "a")!;
  const restored = live.nodes.find((node) => node.id === "a")!;
  expect(restored.updatedAt).toBeGreaterThanOrEqual(start);
  expect(restored).toEqual({
    ...prior,
    text: "🍎",
    updatedAt: restored.updatedAt,
  });
  expect(live.seq).toBe(5);
  expect(live.nodes).toEqual(
    before.nodes.map((node) => (node.id === "a" ? restored : node)),
  );
  expect(await change).toEqual({
    type: "change",
    seq: 5,
    ops: [{ op: "update", value: restored }],
  });
  socket.close();
  expect(await history()).toEqual([
    ...revisions,
    expect.objectContaining({
      seq: 5,
      opIndex: 0,
      channel: "history-restore",
      before: prior,
      after: restored,
    }),
  ]);
});

test("text restore requires an unexpired revision of the same live bullet even across Undo", async () => {
  const { stub, db } = await outline("owner");
  await stub.patchNodes([{ id: "b", changes: { text: "new" } }]);
  const page = await stub.nodeHistory("b");
  if (!page) throw new Error("Expected history");
  const review = {
    timeline: page.timeline,
    expectedSeq: page.seq,
    nodeId: "b",
    seq: 2,
    opIndex: 0,
    side: "before",
  } as const;
  expect(await stub.restoreNodeText(review)).toBe(3);
  const b = (await stub.getNodes()).find((node) => node.id === "b")!;
  expect(b.text).toBe("");
  await db.exec("UPDATE node_history SET recordedAt=0 WHERE seq=2");
  expect(
    await stub.restoreNodeText({ ...review, expectedSeq: 3, side: "after" }),
  ).toBe("stale");
  await stub.deleteNodes(["b"]);
  const undo = (expectedSeq: number) =>
    stub.restoreNodeText({ ...review, expectedSeq, seq: 3 });
  expect(await undo(4)).toBe("stale");
  await stub.upsertNodesGated([b], null);
  expect(await undo(5)).toBe("stale");
  await stub.applyBatch([
    { op: "update", value: { ...b, text: "other life" } },
    { op: "delete", key: "b" },
    { op: "insert", value: b },
  ]);
  expect(
    await stub.restoreNodeText({
      ...review,
      expectedSeq: 6,
      seq: 6,
      side: "after",
    }),
  ).toBe("stale");
  expect((await stub.getNodesWithSeq()).seq).toBe(6);
  await stub.patchNodes([{ id: "b", changes: { text: "latest" } }]);
  const current = {
    ...review,
    seq: 6,
    opIndex: 2,
    side: "after",
    expectedSeq: 7,
  } as const;
  expect(await stub.restoreNodeText(current)).toBe(8);
  // Simulate delivery expiry. It must neither hide a good revision nor let
  // an older incarnation become eligible after the delete marker is gone.
  await db.exec("DELETE FROM changelog");
  expect(await undo(8)).toBe("stale");
  expect(
    await stub.restoreNodeText({
      ...review,
      seq: 7,
      side: "after",
      expectedSeq: 8,
    }),
  ).toBe(9);
  // A writer without history recording can replace a row byte for byte.
  const latest = (await stub.getNodes()).find((node) => node.id === "b")!;
  await db.exec("DELETE FROM nodes WHERE id='b'");
  await stub.upsertNodes([latest]);
  expect(await stub.restoreNodeText({ ...current, expectedSeq: 10 })).toBe(
    "stale",
  );
});

test("text restore respects live scaffold claims, bullet kind, mirrors and inherited locks", async () => {
  const { stub } = await outline("account");
  await stub.patchNodes([{ id: "b", changes: { text: "new" } }]);
  const page = await stub.nodeHistory("b");
  if (!page) throw new Error("Expected history");
  const restore = (expectedSeq: number) =>
    stub.restoreNodeText({
      timeline: page.timeline,
      expectedSeq,
      nodeId: "b",
      seq: 2,
      opIndex: 0,
      side: "before",
    });
  await stub.upsertKv("daily-index", [
    { key: "2026", value: { key: "2026", nodeId: "b" } },
  ]);
  expect(await restore(2)).toBe("stale");
  await stub.deleteKv("daily-index", ["2026"]);
  const b = (await stub.getNodes()).find((n) => n.id === "b")!;
  for (const changes of [
    { isTask: true },
    { kind: "embed" as const },
    { mirrorOf: "a" },
  ]) {
    await stub.upsertNodesGated([{ ...b, ...changes }], null);
    const before = await stub.getNodesWithSeq();
    expect(await restore(before.seq)).toBe("stale");
    expect(await stub.getNodesWithSeq()).toEqual(before);
  }
  await stub.upsertNodesGated(
    [{ ...b, parentId: "a", prevSiblingId: null }],
    null,
  );
  await stub.patchNodes(
    [{ id: "a", changes: { locked: true } }],
    undefined,
    true,
  );
  const locked = await stub.getNodesWithSeq();
  expect(await restore(locked.seq)).toBe("locked");
  expect(await stub.getNodesWithSeq()).toEqual(locked);
});

test("capture retries and calendar changes record only committed node images", async () => {
  const { stub, db, history: revisions } = await outline("account");
  const input = {
    attemptId: crypto.randomUUID(),
    fingerprint: "summary",
    date: "2026-06-14", // Sunday moves to a different week.
    text: "summary",
    summary: { text: "summary", children: [{ text: "detail" }] },
    origin: "Voicenotes",
  } as const;
  const initial = await stub.getNodesWithSeq();
  await db.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON capture_receipt
    BEGIN SELECT RAISE(ABORT, 'receipt fault'); END`);
  expect(await stub.tryCapture(input)).toMatch(/receipt fault/);
  expect(await stub.getNodesWithSeq()).toEqual(initial);
  expect(await revisions()).toEqual([]);
  await db.exec("DROP TRIGGER reject_receipt");

  const saved = await stub.captureDaily(input, null);
  if (!("receipt" in saved) || saved.replayed)
    throw new Error("expected a new capture");
  const captured = await stub.getNodesWithSeq();
  const day = captured.nodes.find((n) => n.id === saved.receipt.dailyNoteId)!;
  const images = async () =>
    (await revisions()).map(({ seq, channel, before, after }) => ({
      seq,
      channel,
      before,
      after,
    }));
  const inserts = captured.nodes.filter(
    (n) => !initial.nodes.some((old) => old.id === n.id),
  );
  expect(inserts.find((n) => n.id === saved.receipt.nodeId)?.origin).toBe(
    "Voicenotes",
  );
  const first = await images();
  expect(first).toHaveLength(inserts.length);
  for (const node of inserts)
    expect(first).toContainEqual({
      seq: captured.seq,
      channel: "capture",
      before: null,
      after: node,
    });

  expect(
    await stub.migrateWeekStart("sunday", captured.nodes.length),
  ).toMatchObject({
    error: "node_limit",
  });
  expect(await images()).toEqual(first);
  expect(await stub.migrateWeekStart("sunday", null)).toMatchObject({
    weekStart: "sunday",
    seq: captured.seq + 1,
  });
  const migrated = await stub.getNodesWithSeq();
  const moved = migrated.nodes.find((n) => n.id === day.id)!;
  expect(moved.parentId).not.toBe(day.parentId);
  const history = await images();
  expect(history).toContainEqual({
    seq: migrated.seq,
    channel: "calendar",
    before: day,
    after: moved,
  });
  expect(await stub.captureDaily(input, null)).toMatchObject({
    replayed: true,
    receipt: saved.receipt,
  });
  expect(await images()).toEqual(history);

  const id = saved.receipt.nodeId;
  expect(
    await stub.upgradeCaptureText(input.attemptId, "summary", "title"),
  ).toBe(true);
  expect(await stub.upgradeLinkText(id, "title", "linked title")).toBe(true);
  expect(await stub.upgradeLinkText(id, "title", "stale")).toBe(false);
  expect((await images()).slice(history.length)).toMatchObject([
    {
      channel: "enrichment",
      before: { text: "summary" },
      after: { text: "title" },
    },
    {
      channel: "enrichment",
      before: { text: "title" },
      after: { text: "linked title" },
    },
  ]);
});

test("PATCH records individual text changes once across a lost reply and peer edits", async () => {
  const { stub, db, history } = await outline("account");
  const receipt = { id: crypto.randomUUID(), since: 1 };
  const edit = () =>
    stub.patchNodes(
      [{ id: "a", expectedText: "old", changes: { text: "", updatedAt: 1 } }],
      undefined,
      false,
      true,
      receipt,
    );
  const start = Date.now();
  expect(await edit()).toBe(2);
  expect(
    await stub.patchNodes([
      { id: "a", changes: { collapsed: true } },
      { id: "a", changes: { text: "" } },
      { id: "b", changes: { text: "first" } },
      { id: "b", changes: { text: "second" } },
      { id: "a", changes: { text: "peer" } },
    ]),
  ).toBe(3);
  expect(await edit()).toBe(2);
  const rows = await history();
  expect(
    rows.map(({ recordedAt, seq, opIndex, nodeId, before, after }) => {
      expect(recordedAt).toBeGreaterThanOrEqual(start);
      expect(recordedAt).toBeLessThanOrEqual(Date.now());
      return { seq, opIndex, nodeId, prior: before?.text, next: after?.text };
    }),
  ).toEqual([
    { seq: 2, opIndex: 0, nodeId: "a", prior: "old", next: "" },
    { seq: 3, opIndex: 2, nodeId: "b", prior: "", next: "first" },
    { seq: 3, opIndex: 3, nodeId: "b", prior: "first", next: "second" },
    { seq: 3, opIndex: 4, nodeId: "a", prior: "", next: "peer" },
  ]);
  const month = 30 * 86400000;
  expect(await stub.historyDeadline()).toBe(
    Number(rows[0]!.recordedAt) + month,
  );
  await db.exec(
    "UPDATE node_history SET recordedAt=? WHERE seq=2",
    Date.now() - month,
  );
  await stub.expire();
  expect(await history()).toEqual(rows.slice(1));
  expect(await stub.historyDeadline()).toBe(
    Number(rows[1]!.recordedAt) + month,
  );
  await stub.restoreSnapshot({ nodes: [], kv: [] });
  expect(await history()).toEqual([]);
});

test("history pages stay on one node through repeated frame edits, newer writes and pending expiry", async () => {
  const { stub, db } = await outline("account");
  const now = Date.now();
  await stub.patchNodes([{ id: "a", changes: { text: "base" } }]);
  await db.exec(
    "UPDATE node_history SET recordedAt=? WHERE seq=2",
    now - 30 * 86400000,
  );
  expect(await stub.historyPage("a", null, now)).toEqual({
    revisions: [],
    nextCursor: null,
  });
  // Reading at the cutoff hides the record but does not run cleanup.
  expect((await stub.historyPage("a", null, now - 1)).revisions).toHaveLength(
    1,
  );

  const edits = Array.from({ length: 25 }, (_, i) => ({
    id: "a",
    changes: { text: String(i + 1) },
  }));
  edits.splice(1, 0, { id: "b", changes: { text: "other" } });
  expect(await stub.patchNodes(edits)).toBe(3);
  const exact = await stub.historyPage("a");
  expect(exact.revisions).toHaveLength(25);
  expect(exact.nextCursor).toBeNull();

  await stub.patchNodes([{ id: "a", changes: { text: "26" } }]);
  const first = await stub.nodeHistory("a");
  if (!first?.nextCursor) throw new Error("Expected a history cursor");
  expect(first.nextCursor).toEqual({
    nodeId: "a",
    seq: 3,
    opIndex: 2,
    timeline: first.timeline,
  });
  await expect(stub.nodeHistory("b", first.nextCursor)).rejects.toThrow();
  await stub.patchNodes([{ id: "a", changes: { text: "27" } }]);
  const last = await stub.nodeHistory("a", first.nextCursor);
  if (!last) throw new Error("Missing second page");
  expect(last.nextCursor).toBeNull();
  expect(last.revisions).toHaveLength(1);
  expect(
    [...first.revisions, ...last.revisions].map(({ nodeId, before, after }) => [
      nodeId,
      before?.text,
      after?.text,
    ]),
  ).toEqual([
    ...Array.from({ length: 25 }, (_, i) => [
      "a",
      String(25 - i),
      String(26 - i),
    ]),
    ["a", "base", "1"],
  ]);
  await stub.restoreSnapshot({ nodes: await stub.getNodes(), kv: [] });
  expect(await stub.nodeHistory("a", first.nextCursor)).toBeNull();
  expect((await stub.nodeHistory("a"))?.revisions).toEqual([]);
});

test("a retained revision replays Unicode and metadata without its predecessor or the live node", async () => {
  const { stub, db, history } = await outline("account");
  const before = createNode({
    id: "c",
    prevSiblingId: "b",
    text: '🙂\n🍏𝌆é\t"',
    origin: "agent",
    updatedAt: 10,
  });
  const after = {
    ...before,
    text: '🙂\n🍎𝌆é\t"',
    updatedAt: 20,
    collapsed: true,
    bookmarkedAt: 15,
    kind: "numbered" as const,
  };
  expect(await stub.upsertNodesGated([before], null)).toBe(true);
  expect(await stub.upsertNodesGated([after], null)).toBe(true);
  expect(await stub.deleteNodes(["c"])).toBe(true);
  await db.exec("UPDATE node_history SET recordedAt=0 WHERE seq=2");
  await stub.expire();
  expect(
    await db.exec(
      "SELECT side,prefix,suffix,middle,delta FROM node_history WHERE seq=3",
    ),
  ).toEqual([
    {
      side: 2,
      prefix: 2,
      suffix: 2,
      middle: "🍎𝌆é",
      delta: '[[4,1],[5,15],[9,20],[11,"numbered"]]',
    },
  ]);
  expect((await history()).map((r) => [r.before, r.after])).toEqual([
    [before, after],
    [after, null],
  ]);
});

test.each([
  // Two 360 KB images fit a page but not alongside the prior 360 KB insert.
  { label: "cumulative UTF-8 budget", from: "🍏", to: "🍎", count: 90_000 },
  // Both texts together exceed even the size of one SQLite row.
  { label: "oversized revision", from: "a", to: "b", count: 1_100_000 },
])(
  "history pages never split a two-row edit ($label)",
  async ({ from, to, count }) => {
    const { stub, db, history } = await outline("account");
    const before = createNode({
      id: "c",
      prevSiblingId: "b",
      text: from.repeat(count),
    });
    const after = { ...before, text: to.repeat(count), isTask: true };
    expect(await stub.upsertNodesGated([before], null)).toBe(true);
    expect(await stub.upsertNodesGated([after], null)).toBe(true);
    const page = await stub.historyPage("c");
    expect(page.revisions.map((r) => [r.before, r.after])).toEqual([
      [before, after],
    ]);
    expect(page.nextCursor).toEqual({ nodeId: "c", seq: 3, opIndex: 0 });
    const older = await stub.historyPage("c", page.nextCursor);
    expect(older.revisions.map((r) => [r.before, r.after])).toEqual([
      [null, before],
    ]);
    expect(older.nextCursor).toBeNull();
    await db.exec("UPDATE node_history SET recordedAt=0 WHERE seq=2");
    await stub.expire();
    expect(await stub.historyPage("c", page.nextCursor)).toEqual({
      revisions: [],
      nextCursor: null,
    });
    expect(
      await db.exec("SELECT side FROM node_history ORDER BY side"),
    ).toEqual([{ side: 0 }, { side: 1 }]);
    expect((await history()).map((r) => [r.before, r.after])).toEqual([
      [before, after],
    ]);
  },
);

test("MCP and browser operations preserve the committed placement and provenance through moves, retries and deletion", async () => {
  const { stub, history } = await outline("account");
  const initial = await stub.getNodes();
  const b = initial.find((n) => n.id === "b")!;
  const edited = { ...b, text: "edited", isTask: true, completed: true };
  const child = createNode({
    id: "c",
    parentId: "b",
    text: "agent child",
    origin: "agent",
  });
  const agent = () =>
    stub.applyBatch(
      [
        { op: "update", value: edited },
        { op: "insert", value: child },
      ],
      undefined,
      1,
    );
  expect(await agent()).toBe(2);
  expect(await agent()).toBe("stale");
  expect(await stub.historyDeadline()).not.toBeNull();

  const moved = { ...child, parentId: null, prevSiblingId: "b" };
  const batchId = crypto.randomUUID();
  const browser = () =>
    stub.applyBatchGated(
      [{ op: "update", value: { ...moved, origin: "forged", createdAt: 1 } }],
      null,
      "mcp",
      undefined,
      false,
      true,
      2,
      batchId,
    );
  expect(await browser()).toBe(3);
  const nested = { ...moved, parentId: "a", prevSiblingId: null };
  expect(
    await stub.applyBatch([{ op: "update", value: nested }], undefined, 3),
  ).toBe(4);
  expect(await browser()).toBe(3);
  expect(
    await stub.applyBatch([{ op: "delete", key: "c" }], undefined, 4),
  ).toBe(5);
  expect(await stub.deleteNodes(["b", "missing"], "mcp")).toBe(true);
  expect(await stub.deleteNodes(["b"])).toBe(true);
  expect(await stub.upsertNodesGated([b], null)).toBe(true);
  expect(
    (await history()).map(({ seq, opIndex, channel, before, after }) => [
      seq,
      opIndex,
      channel,
      before,
      after,
    ]),
  ).toEqual([
    [2, 0, "mcp", b, edited],
    [2, 1, "mcp", null, child],
    [3, 0, "browser-batch", child, moved],
    [4, 0, "mcp", moved, nested],
    [5, 0, "mcp", nested, null],
    [6, 0, "browser-delete", edited, null],
    [8, 0, "browser-upsert", null, b],
  ]);
});

test("a history failure on the second MCP deletion rolls back both nodes, sequence and earlier images", async () => {
  const { stub, db, history } = await outline("account");
  const initial = await stub.getNodesWithSeq();
  await db.exec(fault, "a", 0, "mcp");
  const remove = () =>
    stub.tryBatch(
      [
        { op: "delete", key: "b" },
        { op: "delete", key: "a" },
      ],
      undefined,
      1,
    );
  expect(await remove()).toMatch(/UNIQUE/);
  expect(await stub.getNodesWithSeq()).toEqual(initial);
  expect(await db.exec("SELECT text FROM node_history")).toEqual([
    { text: "fault" },
  ]);
  await db.exec("DELETE FROM node_history");
  expect(await remove()).toBe(2);
  expect(await history()).toHaveLength(2);
});

test("a history fault rolls back the PATCH, seq and receipt; account wipe removes the retry's history", async () => {
  const { stub, db, name, history } = await outline("account");
  const receipt = { id: crypto.randomUUID(), since: 1 };
  const edit = () =>
    stub.tryPatch(
      [
        { id: "a", changes: { text: "new" } },
        { id: "b", changes: { text: "later" } },
      ],
      undefined,
      false,
      true,
      receipt,
    );
  await db.exec(fault, "b", 2, "browser-patch");
  expect(await edit()).toMatch(/UNIQUE/);
  expect(await db.exec("SELECT id,text FROM nodes ORDER BY id")).toEqual([
    { id: "a", text: "old" },
    { id: "b", text: "" },
  ]);
  expect(await db.exec("SELECT seq FROM changelog")).toEqual([{ seq: 1 }]);
  expect(await db.exec("SELECT text FROM node_history")).toEqual([
    { text: "fault" },
  ]);
  await db.exec("DELETE FROM node_history");
  expect(await edit()).toBe(2);
  expect(await history()).toHaveLength(2);
  await stub.wipe(name);
  expect(await db.exec(tables)).toEqual([]);
  expect(await stub.historyDeadline()).toBeNull();
});
