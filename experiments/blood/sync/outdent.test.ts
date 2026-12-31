import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { NodeSchema, type Node } from "../../../src/data/wire-schema";
import { editor } from "./blood";
import { pull, type Transport } from "./client";
import { start } from "./local";
import { blood } from "./move";
import { serveLab, type LabFixture } from "./server";

const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("ready"),
    base: Schema.NonEmptyString,
    nodes: Schema.Array(NodeSchema),
  }),
);
const blocked = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    code: Schema.Literal("reopen"),
    message: Schema.NonEmptyString,
  }),
);
const pending = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    message: Schema.NonEmptyString,
  }),
  { onExcessProperty: "error" },
);
const command = { kind: "outdent", id: "10" } as const;
function ten(nodes: readonly Node[]) {
  const value = nodes.find((n) => n.id === "10");
  assert(value);
  return value;
}

// Not the planner: literal expectations for Expedition's two lists. Preserve
// metadata (including the mirror's hidden fields) and ignore JSON row order.
function expected(nodes: readonly Node[], text: string, updatedAt: number) {
  return nodes.map((n) => {
    switch (n.id) {
      case "10":
        return {
          ...n,
          text,
          updatedAt,
          parentId: null,
          prevSiblingId: "n_ab_12",
        };
      case "01":
        return { ...n, prevSiblingId: null };
      case "alias":
        return { ...n, prevSiblingId: "10" };
      default:
        return n;
    }
  });
}
const byId = (nodes: readonly Node[]) => new Map(nodes.map((n) => [n.id, n]));

test("/lab: stale middle outdent refused; mixed text → outdent → text retries one frozen batch after SQLite reopen", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "lift-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: {
        method: string;
        status: number;
        body: string;
        headers: Headers;
      }[] = [];
      let drop = false;
      const track =
        (request: Transport): Transport =>
        async (path, init) => {
          const reply = await request(path, init);
          if (init.method && init.method !== "GET") {
            assert(isString(init.body));
            writes.push({
              method: init.method,
              status: reply.status,
              body: init.body,
              headers: new Headers(init.headers),
            });
            if (drop && init.method === "POST" && reply.ok) {
              drop = false;
              throw new Error("Lost outdent response after commit");
            }
          }
          return reply;
        };
      const app = await serveLab(
        dir,
        worker.account,
        track(ios),
        track(web),
        0,
      );
      try {
        writes.length = 0;
        const send = async (
          client: "web" | "ios",
          data: LabFixture,
          status = 200,
        ) => {
          const res = await fetch(app.origin + "/lab", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "X-Blood-Lab": "1",
              origin: app.origin,
            },
            body: JSON.stringify({ client, ...data }),
          });
          assert.equal(res.status, status);
          return res.json();
        };
        const open = async (client: "web" | "ios") =>
          ready(await send(client, { action: "open" }));
        const old = await open("web");
        const peer = await open("ios");
        const stale = {
          action: "sync",
          base: old.base,
          commands: [command, { kind: "text", id: "10", text: "unsent" }],
          nodes: expected(old.nodes, "unsent", ten(old.nodes).updatedAt),
        };
        ready(
          await send("ios", {
            action: "sync",
            base: peer.base,
            nodes: peer.nodes.map((n) =>
              n.id === "n_ab_12" ? { ...n, text: "peer" } : n,
            ),
          }),
        );
        const base = await read();
        assert.equal(byId(base.nodes).get("01")?.kind, "numbered");
        blocked(await send("web", stale));
        blocked(await send("web", stale));
        assert.deepEqual(
          writes.map((w) => [w.method, w.status]),
          [
            ["PATCH", 200],
            ["POST", 409],
          ],
        );
        assert.deepEqual(await read(), base);
        writes.length = 0;

        const fresh = await open("ios");
        const type = editor();
        const before = type(fresh.nodes, "10", " α");
        assert(before);
        const lifted = blood(before, command);
        assert(lifted);
        const nodes = type(lifted, "10", " ⚡");
        assert(nodes);
        const first = { kind: "text", id: "10", text: ten(before).text };
        const last = { ...first, text: ten(nodes).text };
        const batch = {
          action: "sync",
          base: fresh.base,
          commands: [first, command, last],
          nodes,
        };
        assert.deepEqual(
          byId(nodes),
          byId(expected(base.nodes, last.text, ten(base.nodes).updatedAt)),
        );
        blocked(await send("web", batch));
        for (const extra of [
          { to: null },
          { from: "n_ab_12" },
          { place: "after" },
          { id: 10 },
        ])
          pending(
            await send(
              "ios",
              { ...batch, commands: [first, { ...command, ...extra }, last] },
              400,
            ),
          );
        for (const id of [
          "missing",
          "alias",
          "locked-alias",
          "archive",
          "n_ab_12",
          "child-☁",
          "01",
        ])
          blocked(
            await send("ios", {
              ...batch,
              commands: [first, { ...command, id }, last],
            }),
          );
        blocked(
          await send("ios", {
            ...batch,
            commands: [first, { kind: "move", id: "10", to: null }, last],
          }),
        );
        for (const wrong of [
          nodes.map((n) =>
            n.id === "10"
              ? { ...n, prevSiblingId: "field" }
              : n.id === "alias"
                ? { ...n, prevSiblingId: "n_ab_12" }
                : n,
          ),
          nodes.map((n) => (n.id === "01" ? { ...n, prevSiblingId: "10" } : n)),
          nodes.map((n) =>
            n.id === "alias" ? { ...n, prevSiblingId: "n_ab_12" } : n,
          ),
          nodes.map((n) => (n.id === "alias" ? { ...n, text: "spoof" } : n)),
          nodes.slice(1),
        ])
          blocked(await send("ios", { ...batch, nodes: wrong }));
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), base);

        drop = true;
        pending(await send("ios", batch));
        const committed = await read();
        assert.equal(committed.seq, base.seq + 2);
        assert.deepEqual(
          byId(committed.nodes),
          byId(
            expected(base.nodes, first.text, ten(committed.nodes).updatedAt),
          ),
        );
        blocked(await send("ios", { ...batch, commands: [command, last] }));
        blocked(await send("ios", { ...batch, nodes: lifted }));
        blocked(
          await send("ios", {
            action: "sync",
            base: fresh.base,
            nodes: fresh.nodes,
          }),
        );
        assert.equal(writes.length, 2);
        const result = ready(await send("ios", batch));
        assert.deepEqual(
          writes.map((w) => [w.method, w.status]),
          [
            ["PATCH", 200],
            ["POST", 200],
            ["POST", 200],
            ["PATCH", 200],
          ],
        );
        const [, post, replay] = writes;
        assert(post && replay);
        assert.equal(post.body, replay.body);
        assert.deepEqual([...post.headers], [...replay.headers]);
        assert.equal(
          post.headers.get("x-dotflowy-expected-account"),
          worker.account,
        );
        assert.equal(post.headers.get("x-dotflowy-timeline"), base.timeline);
        const wire = JSON.parse(post.body);
        assert.match(wire.batchId, /^[a-f0-9-]{36}$/);
        const after = byId(committed.nodes);
        assert.deepEqual(wire, {
          batchId: wire.batchId,
          baseSeq: base.seq + 1,
          ops: ["10", "01", "alias"].map((id) => ({
            op: "update",
            value: after.get(id),
          })),
        });
        const saved = await read();
        assert.equal(saved.seq, base.seq + 3);
        assert.deepEqual(
          byId(saved.nodes),
          byId(expected(base.nodes, last.text, ten(saved.nodes).updatedAt)),
        );
        assert.deepEqual(result.nodes, saved.nodes);
        assert.deepEqual(ready(await send("ios", batch)).nodes, saved.nodes);
        assert.equal(writes.length, 4);

        // The other host outdents the remaining child into the same slot.
        // Membership of 10 hasn't changed; its promised position has.
        const next = await open("web");
        const other = ready(
          await send("web", {
            action: "sync",
            base: next.base,
            commands: [{ kind: "outdent", id: "01" }],
            nodes: next.nodes.map((n) =>
              n.id === "01"
                ? { ...n, parentId: null, prevSiblingId: "n_ab_12" }
                : n.id === "10"
                  ? { ...n, prevSiblingId: "01" }
                  : n,
            ),
          }),
        );
        assert.equal(ten(other.nodes).prevSiblingId, "01");
        blocked(await send("ios", batch));
        assert.equal(writes.length, 5);
        assert.deepEqual((await read()).nodes, other.nodes);
        console.log(
          `Stale POST 409; prefix ${base.seq + 1}, lost POST ${committed.seq}, identical ${Buffer.byteLength(post.body)}-byte replay, final ${saved.seq}; second session took slot, late retry blocked`,
        );
      } finally {
        await app.close();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
