import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { Node } from "../../../src/data/wire-schema";
import type { Transport } from "./client";

import { createNode } from "../../../src/data/tree";
import { pull } from "./client";
import { start } from "./local";
import {
  blood,
  MoveBefore,
  split as planSplit,
  splice,
  type Split,
} from "./move";
import { Command, openOutbox, projectedRows } from "./outbox";

const byId = (rows: readonly Node[]) =>
  new Map(rows.map((row) => [row.id, row]));

const row = (
  id: string,
  parentId: string | null,
  prevSiblingId: string | null,
  text: string,
) => createNode({ id, parentId, prevSiblingId, text });

const seed = [
  row("source", null, null, "Alpha beta"),
  row("follower", null, "source", "Following row"),
  row("child", "source", null, "Alpha child"),
  row("tail", "source", "child", "Alpha tail"),
  row("other", null, "follower", "Other row"),
];

const splitCommand = (
  overrides: Partial<typeof Split.Type> = {},
): typeof Split.Type => ({
  kind: "split",
  id: crypto.randomUUID(),
  sourceId: "source",
  leftText: "Alpha",
  text: " beta",
  createdAt: 1_700_000_000_000,
  ...overrides,
});

const appendCommand = (id: string, to: string): typeof MoveBefore.Type => ({
  kind: "move",
  id,
  to,
  before: null,
});

test("append: split then exact append links the fresh row under the shared destination", () => {
  const split = splitCommand();
  const planned = planSplit(seed, split);
  const afterSplit = planned.nodes;
  const splitRows = byId(afterSplit);
  assert.equal(splitRows.get(split.id)?.parentId, null);
  assert.equal(splitRows.get(split.id)?.prevSiblingId, "source");
  assert.equal(splitRows.get("follower")?.prevSiblingId, split.id);
  assert.equal(splitRows.get("source")?.text, "Alpha");

  const decode = Schema.decodeUnknownSync(Command, {
    onExcessProperty: "error",
  });
  const append = appendCommand(split.id, "source");
  assert.deepEqual(decode(append), append);
  assert.throws(() => decode({ ...append, to: null }));

  const result = splice(afterSplit, append);
  const final = byId(result.nodes);
  assert.equal(final.get(split.id)?.parentId, "source");
  assert.equal(final.get(split.id)?.prevSiblingId, "tail");
  assert.equal(final.get("child")?.parentId, "source");
  assert.equal(final.get("child")?.prevSiblingId, null);
  assert.equal(final.get("tail")?.prevSiblingId, "child");
  assert.equal(final.get("follower")?.prevSiblingId, "source");
  assert.equal(final.get("source")?.text, "Alpha");
  assert.deepEqual(
    result.ops.map((op) => op.value.id),
    [split.id, "follower"],
  );
  assert.deepEqual(blood(afterSplit, append), result.nodes);

  // A writable destination is insufficient if it is no longer adjacent.
  assert.throws(() => splice(afterSplit, appendCommand("other", "source")));

  const locked = afterSplit.map((n) =>
    n.id === "source" ? { ...n, locked: true } : n,
  );
  assert.throws(() => splice(locked, append));
  assert.equal(blood(locked, append), null);
  assert.throws(() => splice(afterSplit, appendCommand("source", "child")));
  assert.equal(blood(afterSplit, appendCommand("source", "child")), null);
  assert.throws(() => splice(afterSplit, appendCommand("tail", "source")));
  assert.equal(blood(afterSplit, appendCommand("tail", "source")), null);
  assert.throws(() => splice(afterSplit, appendCommand(split.id, "missing")));
});

test("append: split then linked append survives a lost reply, rejects a stale prefix and replays identically", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "append-"));
  try {
    const worker = await start(dir);
    try {
      const [a, b] = await Promise.all([worker.login(), worker.login()]);
      const account = worker.account;
      const read = () => pull(b, account);
      const initial = await read();
      const live = async (
        method: "POST" | "PATCH",
        data:
          | { nodes: Node[] }
          | { updates: { id: string; changes: Partial<Node> }[] },
      ) => {
        const res = await b("/api/nodes", {
          method,
          headers: {
            "x-dotflowy-expected-account": account,
            "x-dotflowy-timeline": initial.timeline,
          },
          body: JSON.stringify(data),
        });
        assert.equal(res.status, 200, await res.text());
      };
      await live("POST", { nodes: seed });

      const base = await pull(a, account);
      const split = splitCommand();
      const append = appendCommand(split.id, "source");
      const planned = planSplit(base.nodes, split);
      const final = splice(planned.nodes, append);
      const writes: { method: string; status: number; body: string }[] = [];
      let lose = 2;
      const track: Transport = async (url, init) => {
        const response = await a(url, init);
        if (init.method && init.method !== "GET") {
          assert(isString(init.body));
          writes.push({
            method: init.method,
            status: response.status,
            body: init.body,
          });
          if (lose === writes.length && response.ok) {
            lose = 0;
            throw new Error("Lost append reply");
          }
        }
        return response;
      };
      const path = join(dir, "append.sqlite");
      const box = openOutbox(path, account, track);
      const projected = box.append(base, "A", split, append);
      assert.deepEqual(byId(projected.nodes), byId(final.nodes));
      assert.equal((await box.send()).state, "saved");
      assert.equal(writes.length, 1);
      assert.equal((await box.send()).state, "pending");
      assert.equal(writes.length, 2);

      const committed = await read();
      assert.equal(committed.seq, base.seq + 2);
      const rows = byId(committed.nodes);
      assert.equal(rows.get(split.id)?.parentId, "source");
      assert.equal(rows.get(split.id)?.prevSiblingId, "tail");
      assert.equal(rows.get(split.id)?.text, " beta");
      assert.equal(rows.get("source")?.text, "Alpha");
      assert.equal(rows.get("child")?.prevSiblingId, null);
      assert.equal(rows.get("tail")?.prevSiblingId, "child");
      assert.equal(rows.get("follower")?.prevSiblingId, "source");
      assert.deepEqual(
        projectedRows(committed.nodes),
        projectedRows(final.nodes),
      );

      const [splitWrite, appendWrite] = writes;
      assert(splitWrite && appendWrite);
      assert.equal(splitWrite.method, "POST");
      assert.equal(appendWrite.method, "POST");
      assert.equal(splitWrite.status, 200);
      assert.equal(appendWrite.status, 200);
      const splitWire = JSON.parse(splitWrite.body);
      const appendWire = JSON.parse(appendWrite.body);
      assert.equal(splitWire.baseSeq, base.seq);
      assert.equal(appendWire.baseSeq, base.seq + 1);
      assert.match(appendWire.batchId, /^[a-f0-9-]{36}$/);
      assert.deepEqual(appendWire.ops, [
        { op: "update", value: rows.get(split.id) },
        { op: "update", value: rows.get("follower") },
      ]);
      box.close();

      const retry = openOutbox(path, account, track);
      assert.equal((await retry.send()).state, "saved");
      assert.equal(writes.length, 3);
      assert.equal(writes[2]?.body, writes[1]?.body);
      assert.deepEqual(await read(), committed);
      retry.close();

      const staleBase = await pull(a, account);
      const staleSplit = splitCommand({
        sourceId: "other",
        leftText: "Other",
        text: " row",
      });
      const staleAppend = appendCommand(staleSplit.id, "other");
      const staleBox = openOutbox(join(dir, "stale.sqlite"), account, a);
      staleBox.append(staleBase, "A", staleSplit, staleAppend);
      assert.equal((await staleBox.send()).state, "saved");
      await live("PATCH", {
        updates: [{ id: "other", changes: { text: "Peer wording" } }],
      });
      assert.deepEqual(await staleBox.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      assert.deepEqual(await staleBox.send(), { state: "blocked" });
      staleBox.close();
      const afterStale = await read();
      assert.equal(afterStale.seq, staleBase.seq + 2);
      const staleRows = byId(afterStale.nodes);
      assert.equal(staleRows.get("other")?.text, "Peer wording");
      assert.equal(staleRows.get(staleSplit.id)?.parentId, null);
      assert.equal(staleRows.get(staleSplit.id)?.prevSiblingId, "other");
      console.log(
        `Append: seq ${base.seq} split → ${committed.seq} lost append → replay; stale prefix kept ${staleSplit.id} as a sibling`,
      );
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
