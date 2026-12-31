import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { createNode } from "../../../src/data/tree";
import { NodeSchema, type Node } from "../../../src/data/wire-schema";
import { pull, type Transport } from "./client";
import { start } from "./local";
import { blood, splice } from "./move";
import { serveLab, type LabFixture } from "./server";

const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("ready"),
    base: Schema.NonEmptyString,
    nodes: Schema.Array(NodeSchema),
  }),
);
const parent = "n_ab_12";
const move = (id: string, before: string, to: string | null = parent) =>
  ({ kind: "move", id, to, before }) as const;
const byId = (nodes: readonly Node[]) =>
  new Map(nodes.map((row) => [row.id, row]));

// Literal physical chains, independent of both Blood and the move planner.
function chain(nodes: readonly Node[], to: string | null, ids: string[]) {
  const children = nodes.filter((row) => row.parentId === to);
  assert.equal(children.length, ids.length);
  const rows = byId(children);
  for (const [index, id] of ids.entries())
    assert.equal(rows.get(id)?.prevSiblingId, ids[index - 1] ?? null, id);
}

test("all four-sibling gaps use physical identity, not visibility, numeric IDs or titles", () => {
  const ids = ["01", "1", "東京", "z"];
  const rows = [
    createNode({ id: parent, collapsed: true }),
    ...ids.map((id, i) =>
      createNode({
        id,
        text: "same",
        parentId: parent,
        prevSiblingId: ids[i - 1] ?? null,
      }),
    ),
    createNode({ id: "nested", parentId: "1" }),
    createNode({ id: "outside", prevSiblingId: parent }),
  ].reverse();
  for (const id of ids)
    for (const before of ids) {
      const command = move(id, before);
      if (id === before || ids.indexOf(id) + 1 === ids.indexOf(before)) {
        assert.equal(blood(rows, command), null);
        assert.throws(() => splice(rows, command));
        continue;
      }
      const expected = ids.filter((key) => key !== id);
      expected.splice(expected.indexOf(before), 0, id);
      const result = splice(rows, command);
      chain(result.nodes, parent, expected);
      assert.equal(result.ops[0]?.value.id, id);
      assert.deepEqual(
        byId(result.nodes).get("nested"),
        byId(rows).get("nested"),
      );
    }
  const command = move("1", "z");
  // Old predecessor, moved branch, old follower/new predecessor and target.
  for (const key of [...ids, "nested"]) {
    for (const change of [{ locked: true }, { mirrorOf: "outside" }]) {
      const guarded = rows.map((n) => (n.id === key ? { ...n, ...change } : n));
      assert.throws(() => splice(guarded, command));
      // A physical mirror with a child isn't even a valid Blood import.
      if (key !== "1" || !("mirrorOf" in change))
        assert.equal(blood(guarded, command), null);
    }
  }
  assert.throws(() =>
    splice(
      rows.map((n) => (n.id === "z" ? { ...n, prevSiblingId: "missing" } : n)),
      command,
    ),
  );
});

test("/lab binds the exact sibling across restart, lost replies and a competing move into the same gap", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "positions-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: {
        body: string;
        status: number;
        headers: Headers;
        method: string;
      }[] = [];
      let lose = false;
      const track: Transport = async (path, init) => {
        const response = await ios(path, init);
        if (init.method && init.method !== "GET") {
          assert(isString(init.body));
          writes.push({
            body: init.body,
            status: response.status,
            method: init.method,
            headers: new Headers(init.headers),
          });
          if (lose && init.method === "POST" && response.ok) {
            lose = false;
            throw new Error("lost POST acknowledgement");
          }
        }
        return response;
      };
      const launch = () => serveLab(dir, worker.account, track, web);
      let lab = await launch();
      try {
        const send = async (data: LabFixture, client = "ios", status = 200) => {
          const res = await fetch(lab.origin + "/lab", {
            method: "POST",
            headers: { "content-type": "application/json", "X-Blood-Lab": "1" },
            body: JSON.stringify({ ...data, client }),
          });
          assert.equal(res.status, status);
          return res.json();
        };
        const open = async (client = "ios") =>
          ready(await send({ action: "open" }, client));
        const seed = await read();
        const added = await web("/api/nodes", {
          method: "POST",
          headers: {
            "x-dotflowy-expected-account": worker.account,
            "x-dotflowy-timeline": seed.timeline,
            "x-dotflowy-numbered": "true",
          },
          body: JSON.stringify({
            nodes: [
              createNode({
                id: "9",
                text: "same",
                parentId: parent,
                prevSiblingId: "09",
              }),
              createNode({
                id: "child",
                text: "nested",
                parentId: "10",
                prevSiblingId: null,
              }),
              createNode({
                id: "09",
                text: "same",
                parentId: parent,
                prevSiblingId: "01",
              }),
            ],
          }),
        });
        assert.equal(added.status, 200);
        writes.length = 0;
        const startBook = await read();
        const mine = await open();
        chain(mine.nodes, parent, ["10", "01", "09", "9"]);
        const prefix = { kind: "text", id: "10", text: "prefix" };
        const up = move("09", "10");
        const suffix = { kind: "text", id: "09", text: "suffix" };
        const nodes = mine.nodes.map((row) => {
          switch (row.id) {
            case "10":
              return { ...row, prevSiblingId: "09", text: prefix.text };
            case "09":
              return { ...row, prevSiblingId: null, text: suffix.text };
            case "9":
              return { ...row, prevSiblingId: "01" };
            default:
              return row;
          }
        });
        const batch = {
          action: "sync",
          base: mine.base,
          commands: [prefix, up, suffix],
          nodes,
        };
        for (const before of [10, "", false])
          await send({ ...batch, commands: [{ ...up, before }] }, "ios", 400);
        await send(
          { ...batch, commands: [{ ...up, prevSiblingId: null }] },
          "ios",
          400,
        );
        for (const bad of [
          move("10", "01"),
          move("10", "10"),
          move("09", "missing"),
          move("09", "10", null),
          move("09", "10", "alias"),
          move("alias", "10"),
          move("09", "alias", null),
          move("10", "child", "10"),
          move("field", "10"),
          move("09", "child-☁", "field"),
          move("09", "archive", null),
          move("child-☁", "10"),
        ])
          assert.equal(
            (await send({ ...batch, commands: [prefix, bad, suffix] })).code,
            "reopen",
          );
        for (const wrong of [
          nodes.map((n) => (n.id === "9" ? { ...n, prevSiblingId: "09" } : n)),
          nodes.map((n) => (n.id === "alias" ? { ...n, text: "tampered" } : n)),
          nodes.map((n) => (n.id === "10" ? { ...n, updatedAt: 0 } : n)),
          [...nodes, ...nodes.slice(0, 1)],
          nodes.slice(1),
        ])
          assert.equal((await send({ ...batch, nodes: wrong })).code, "reopen");
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), startBook);

        lose = true;
        const lost = await send(batch);
        assert.equal(lost.state, "error");
        assert.equal(lost.code, undefined);
        const committed = await read();
        assert.equal(committed.seq, startBook.seq + 2);
        chain(committed.nodes, parent, ["09", "10", "01", "9"]);
        const current = byId(committed.nodes);
        assert.equal(current.get("10")?.text, prefix.text);
        assert.equal(current.get("09")?.text, "same");
        const post = writes[1];
        assert(post);
        const wire = JSON.parse(post.body);
        assert.match(wire.batchId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(wire, {
          batchId: wire.batchId,
          baseSeq: startBook.seq + 1,
          ops: ["09", "9", "10"].map((id) => ({
            op: "update",
            value: current.get(id),
          })),
        });
        assert.equal(
          post.headers.get("x-dotflowy-expected-account"),
          worker.account,
        );
        assert.equal(post.headers.get("x-dotflowy-timeline"), seed.timeline);
        await lab.close();
        lab = await launch();
        assert.equal((await send(batch, "web")).code, "reopen");
        assert.equal(
          (
            await send({
              ...batch,
              commands: [prefix, move("09", "01"), suffix],
            })
          ).code,
          "reopen",
        );
        assert.equal(writes.length, 2);
        const saved = ready(
          await send({ ...batch, nodes: [...nodes].reverse() }),
        );
        const final = await read();
        assert.equal(final.seq, committed.seq + 1);
        assert.deepEqual(saved.nodes, final.nodes);
        const first = writes[0];
        const last = writes[3];
        assert(first && last);
        const expected = nodes.map((n) => {
          if (n.id === "10")
            return {
              ...n,
              updatedAt: JSON.parse(first.body).storedText.changes.updatedAt,
            };
          if (n.id === "09")
            return {
              ...n,
              updatedAt: JSON.parse(last.body).storedText.changes.updatedAt,
            };
          return n;
        });
        assert.deepEqual(byId(final.nodes), byId(expected));
        assert.deepEqual(
          writes.map((w) => w.method),
          ["PATCH", "POST", "POST", "PATCH"],
        );
        assert.deepEqual(writes[1], writes[2]);
        assert.deepEqual(ready(await send(batch)).nodes, final.nodes);
        assert.equal(writes.length, 4);
        console.log(
          `Same parent: seq ${startBook.seq} → ${committed.seq} lost → ${final.seq}; identical ${post.body.length}-char replay after restart, suffix once`,
        );

        // Both sessions choose the gap before 01. A newer snapshot is not
        // a license to rebase the other session's original request.
        const stale = move("9", "01");
        const other = await open("web");
        const down = move("09", "01");
        const peer = ready(
          await send(
            {
              action: "sync",
              base: other.base,
              commands: [down],
              nodes: blood(other.nodes, down),
            },
            "web",
          ),
        );
        chain(peer.nodes, parent, ["10", "09", "01", "9"]);
        const staleBatch = {
          action: "sync",
          base: saved.base,
          commands: [stale],
          nodes: blood(saved.nodes, stale),
        };
        for (const retry of [batch, staleBatch, staleBatch])
          assert.equal((await send(retry)).code, "reopen");
        assert.equal(writes.length, 5);
        assert.equal(writes[4]?.status, 409);
        assert.deepEqual((await read()).nodes, peer.nodes);

        // Cross to Home, carrying a child. Peer takes just the follower:
        // source ID, parent and predecessor all still match the request.
        const fresh = await open();
        const cross = move("10", parent, null);
        const lifted = blood(fresh.nodes, cross);
        assert(lifted);
        const insert = {
          kind: "insert",
          id: crypto.randomUUID(),
          parentId: parent,
          text: "Unsent capture",
          createdAt: Date.now(),
        } as const;
        const captured = blood(lifted, insert);
        assert(captured);
        const complete = { kind: "complete", id: insert.id, completed: true };
        const later = { kind: "text", id: "10", text: "must not send" };
        const work = {
          action: "sync",
          base: fresh.base,
          commands: [cross, insert, complete, later],
          nodes: captured.map((n) =>
            n.id === "10"
              ? { ...n, text: later.text }
              : n.id === insert.id
                ? { ...n, completed: true }
                : n,
          ),
        };
        lose = true;
        assert.equal((await send(work)).state, "error");
        const home = await read();
        assert.equal(home.seq, final.seq + 2);
        chain(home.nodes, null, ["10", parent, "alias", "archive", "field"]);
        chain(home.nodes, parent, ["09", "01", "9"]);
        chain(home.nodes, "10", ["child"]);
        const interpose = move("9", parent, null);
        const now = await open("web");
        const competing = {
          action: "sync",
          base: now.base,
          commands: [interpose],
          nodes: blood(now.nodes, interpose),
        };
        ready(await send(competing, "web"));
        const intervening = await read();
        chain(intervening.nodes, null, [
          "10",
          "9",
          parent,
          "alias",
          "archive",
          "field",
        ]);
        assert.deepEqual(
          byId(home.nodes).get("10"),
          byId(intervening.nodes).get("10"),
        );
        assert.equal((await send(work)).code, "reopen");
        await lab.close();
        lab = await launch();
        assert.equal((await send(work)).code, "reopen");
        assert.deepEqual(
          writes.slice(5).map((w) => w.status),
          [200, 200],
        );
        assert.deepEqual(writes[5], writes[6]);
        assert.deepEqual(await read(), intervening);
        console.log(
          `Competing position: stale POST 409; cross-parent seq ${home.seq} → peer ${intervening.seq}, ACK replay 200 blocked insert, completion and text across restart`,
        );

        // Swap and swap back. The peer's drained ticket has a matching
        // projection again, but the two new frames must invalidate it.
        const roundTrip = await open();
        ready(
          await send({
            action: "sync",
            base: roundTrip.base,
            nodes: roundTrip.nodes,
            commands: [move("9", "10", null), move("10", "9", null)],
          }),
        );
        const restored = await read();
        assert.deepEqual(restored, {
          ...intervening,
          seq: intervening.seq + 2,
        });
        assert.equal((await send(competing, "web")).code, "reopen");
        assert.deepEqual(await read(), restored);
        console.log(
          `Same rows at seq ${intervening.seq} and ${restored.seq}; drained ticket rejected after both swaps`,
        );
      } finally {
        await lab.close();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
