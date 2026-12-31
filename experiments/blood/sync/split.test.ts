import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { Node } from "../../../src/data/wire-schema";
import type { Transport } from "./client";

import { createNode } from "../../../src/data/tree";
import { NodeSchema } from "../../../src/data/wire-schema";
import { pull } from "./client";
import { start } from "./local";
import { split as planSplit, type Split } from "./move";
import { openOutbox } from "./outbox";
import { serveLab, type LabFixture } from "./server";

const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("ready"),
    base: Schema.NonEmptyString,
    nodes: Schema.Array(NodeSchema),
  }),
  { onExcessProperty: "error" },
);
const pending = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    message: Schema.NonEmptyString,
  }),
  { onExcessProperty: "error" },
);
const blocked = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    code: Schema.Literal("reopen"),
    message: Schema.NonEmptyString,
  }),
  { onExcessProperty: "error" },
);
const byId = (rows: readonly Node[]) =>
  new Map(rows.map((row) => [row.id, row]));

const row = (
  id: string,
  parentId: string | null,
  prevSiblingId: string | null,
  text: string,
  extra: Partial<Node> = {},
) => ({
  ...createNode({ id, parentId, prevSiblingId, text }),
  ...extra,
});

const seed = [
  row("a", null, null, "Alpha beta"),
  row("b", null, "a", "Second row"),
  row("child", "a", null, "Alpha child"),
  row("leaf", null, "b", "Leaf source"),
  row("other", null, "leaf", "Split me"),
  row("tail", null, "other", "Tail"),
  row("task", null, "tail", "Task", { isTask: true }),
  row("para", null, "task", "Para", { kind: "paragraph" }),
  row("done", null, "para", "Done", { completed: true }),
  row("locked", null, "done", "Locked", { locked: true }),
  row("mirror", null, "locked", "fallback", { mirrorOf: "a" }),
];

const splitCommand = (
  overrides: Partial<typeof Split.Type> = {},
): typeof Split.Type => ({
  kind: "split",
  id: crypto.randomUUID(),
  sourceId: "a",
  leftText: "Alpha",
  text: " beta",
  createdAt: 1_700_000_000_000,
  ...overrides,
});

test("split: ordinary source only, lost reply replay, stale and locked conflicts", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "split-"));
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
      await live("POST", {
        nodes: seed.map((node) => ({ ...node, locked: false })),
      });
      await live("PATCH", {
        updates: [{ id: "locked", changes: { locked: true } }],
      });
      const base = await pull(a, account);

      const command = splitCommand();
      const planned = planSplit(base.nodes, command);
      assert.deepEqual(
        planned.ops.map((op) => op.op),
        ["insert", "update", "update"],
      );
      const local = byId(planned.nodes);
      const added = local.get(command.id);
      assert(added);
      assert.equal(added.parentId, null);
      assert.equal(added.prevSiblingId, "a");
      assert.equal(added.text, " beta");
      assert.equal(added.createdAt, command.createdAt);
      assert.equal(added.updatedAt, command.createdAt);
      assert.equal(local.get("a")?.text, "Alpha");
      assert.equal(local.get("b")?.prevSiblingId, command.id);
      assert.equal(local.get("child")?.parentId, "a");
      assert.equal(planned.nodes.length, base.nodes.length + 1);

      const leafEnd = planSplit(
        base.nodes,
        splitCommand({ sourceId: "child", leftText: "Alpha", text: " child" }),
      );
      assert.deepEqual(
        leafEnd.ops.map((op) => op.op),
        ["insert", "update"],
      );
      assert.equal(
        byId(leafEnd.nodes).get(leafEnd.ops[0]!.value.id)?.text,
        " child",
      );

      for (const overrides of [
        { sourceId: "task" },
        { sourceId: "para" },
        { sourceId: "done" },
        { sourceId: "locked" },
        { sourceId: "mirror" },
        { sourceId: "missing" },
        { leftText: "Alpha", text: "beta" },
        { id: "b" },
        { leftText: "", text: "Alpha beta" },
        { leftText: "Alpha beta", text: "" },
      ])
        assert.throws(() => planSplit(base.nodes, splitCommand(overrides)));

      const writes: { method: string; status: number; body: string }[] = [];
      let lose = false;
      const track: Transport = async (url, init) => {
        const response = await a(url, init);
        if (init.method && init.method !== "GET") {
          assert(isString(init.body));
          writes.push({
            method: init.method,
            status: response.status,
            body: init.body,
          });
          if (lose && init.method === "POST" && response.ok) {
            lose = false;
            throw new Error("Lost split reply");
          }
        }
        return response;
      };
      const path = join(dir, "split.sqlite");
      const box = openOutbox(path, account, track);
      const projected = box.append(base, "A", command);
      assert.equal(byId(projected.nodes).get(command.id)?.text, " beta");
      lose = true;
      assert.deepEqual(await box.send(), { state: "pending" });
      box.close();
      const committed = await read();
      assert.equal(committed.seq, base.seq + 1);
      assert.deepEqual(byId(committed.nodes).get(command.id), {
        ...added,
        text: " beta",
      });
      assert.equal(byId(committed.nodes).get("a")?.text, "Alpha");
      assert.equal(byId(committed.nodes).get("b")?.prevSiblingId, command.id);
      assert.equal(byId(committed.nodes).get("child")?.parentId, "a");
      const post = writes[0];
      assert(post);
      assert.equal(post.method, "POST");
      assert.equal(post.status, 200);
      const prepared = JSON.parse(post.body);
      assert.equal(prepared.baseSeq, base.seq);
      assert.match(prepared.batchId, /^[0-9a-f-]{36}$/);
      assert.notEqual(prepared.batchId, command.id);
      assert.deepEqual(prepared.ops, planned.ops);

      const retry = openOutbox(path, account, track);
      assert.equal((await retry.send()).state, "saved");
      assert.equal(writes.length, 2);
      assert.equal(writes[1]?.status, 200);
      assert.equal(writes[1]?.body, post.body);
      assert.deepEqual(await read(), committed);
      retry.close();

      const staleBase = await pull(a, account);
      const staleCommand = splitCommand({
        sourceId: "leaf",
        leftText: "Leaf",
        text: " source",
      });
      const staleBox = openOutbox(join(dir, "stale.sqlite"), account, a);
      staleBox.append(staleBase, "A", staleCommand);
      await live("PATCH", {
        updates: [{ id: "leaf", changes: { text: "Peer wording" } }],
      });
      assert.deepEqual(await staleBox.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      assert.deepEqual(await staleBox.send(), { state: "blocked" });
      staleBox.close();
      const peerEdited = await read();
      assert.equal(byId(peerEdited.nodes).get("leaf")?.text, "Peer wording");
      assert.equal(
        peerEdited.nodes.some((node) => node.id === staleCommand.id),
        false,
      );

      const lockBase = await pull(a, account);
      const lockCommand = splitCommand({
        sourceId: "other",
        leftText: "Split",
        text: " me",
      });
      const lockBox = openOutbox(join(dir, "lock.sqlite"), account, a);
      lockBox.append(lockBase, "A", lockCommand);
      await live("PATCH", {
        updates: [{ id: "other", changes: { locked: true } }],
      });
      assert.deepEqual(await lockBox.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      await live("PATCH", {
        updates: [{ id: "other", changes: { locked: false } }],
      });
      assert.deepEqual(await lockBox.send(), { state: "blocked" });
      lockBox.close();
      const unlocked = await read();
      assert.equal(byId(unlocked.nodes).get("other")?.locked, false);
      assert.equal(
        unlocked.nodes.some((node) => node.id === lockCommand.id),
        false,
      );

      const raceBase = await pull(a, account);
      const raceA = openOutbox(join(dir, "race-a.sqlite"), account, a);
      const raceB = openOutbox(join(dir, "race-b.sqlite"), account, b);
      const commandA = splitCommand({
        sourceId: "other",
        leftText: "Split",
        text: " me",
      });
      const commandB = splitCommand({
        sourceId: "other",
        leftText: "Split",
        text: " me",
      });
      raceA.append(raceBase, "A", commandA);
      raceB.append(raceBase, "B", commandB);
      const outcomes = await Promise.all([raceA.send(), raceB.send()]);
      raceA.close();
      raceB.close();
      assert.deepEqual(outcomes.map((outcome) => outcome.state).sort(), [
        "draft",
        "saved",
      ]);
      const raced = await read();
      assert.equal(raced.seq, raceBase.seq + 1);
      const winner = raced.nodes.some((node) => node.id === commandA.id)
        ? commandA
        : commandB;
      const loser = winner === commandA ? commandB : commandA;
      assert.equal(
        raced.nodes.some((node) => node.id === winner.id),
        true,
      );
      assert.equal(
        raced.nodes.some((node) => node.id === loser.id),
        false,
      );
      assert.equal(byId(raced.nodes).get("other")?.text, "Split");
      assert.equal(byId(raced.nodes).get("tail")?.prevSiblingId, winner.id);
      console.log(
        `Split: seq ${base.seq} lost → ${committed.seq}; source/lock conflicts 409, race winner ${winner.id}`,
      );
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("/lab ordered split: lost reply replay and stale peer edit block the suffix", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "split-lab-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const account = worker.account;
      const writes: { method: string; status: number; body: string }[] = [];
      let lose = "";
      const track =
        (request: Transport): Transport =>
        async (url, init) => {
          const reply = await request(url, init);
          if (init.method && init.method !== "GET") {
            assert(isString(init.body));
            writes.push({
              method: init.method,
              status: reply.status,
              body: init.body,
            });
            if (lose && reply.ok && lose === init.method) {
              lose = "";
              throw new Error("Lost after Worker commit");
            }
          }
          return reply;
        };
      const app = await serveLab(dir, account, track(ios), track(web));
      try {
        writes.length = 0;
        const send = async (
          client: "ios" | "web",
          data: LabFixture,
          status = 200,
        ) => {
          const res = await fetch(app.origin + "/lab", {
            method: "POST",
            headers: {
              origin: app.origin,
              "X-Blood-Lab": "1",
              "content-type": "application/json",
            },
            body: JSON.stringify({ client, ...data }),
          });
          assert.equal(res.status, status);
          return res.json();
        };
        const seeded = await pull(web, account);
        const added = await web("/api/nodes", {
          method: "POST",
          headers: {
            "x-dotflowy-expected-account": account,
            "x-dotflowy-timeline": seeded.timeline,
            "x-dotflowy-numbered": "true",
          },
          body: JSON.stringify({
            nodes: [
              createNode({
                id: "plain",
                prevSiblingId: "field",
                text: "Split this line",
              }),
              createNode({
                id: "plain-follower",
                prevSiblingId: "plain",
                text: "Follower",
              }),
            ],
          }),
        });
        assert.equal(added.status, 200);
        const base = await pull(web, account);
        const open = ready(await send("web", { action: "open" }));
        const command = splitCommand({
          sourceId: "plain",
          leftText: "Split",
          text: " this line",
        });
        const split = planSplit(open.nodes, command);
        const batch = {
          action: "sync",
          base: open.base,
          commands: [command],
          nodes: split.nodes,
        };
        lose = "POST";
        pending(await send("web", batch));
        const created = await pull(web, account);
        assert.equal(created.seq, base.seq + 1);
        const addedRow = byId(created.nodes).get(command.id);
        assert(addedRow);
        assert.equal(addedRow.parentId, null);
        assert.equal(addedRow.prevSiblingId, "plain");
        assert.equal(addedRow.text, " this line");
        assert.equal(byId(created.nodes).get("plain")?.text, "Split");
        assert.equal(
          byId(created.nodes).get("plain-follower")?.prevSiblingId,
          command.id,
        );
        assert.equal(writes.length, 1);
        assert.equal(writes[0]?.method, "POST");
        assert.equal(writes[0]?.status, 200);
        const replay = ready(await send("web", batch));
        assert.deepEqual(replay.nodes, created.nodes);
        assert.equal(writes.length, 2);
        assert.equal(writes[1]?.body, writes[0]?.body);
        assert.equal(writes[1]?.status, 200);
        assert.deepEqual(await pull(web, account), created);
        const staleOpen = ready(await send("web", { action: "open" }));
        const staleCommand = splitCommand({
          sourceId: "plain",
          leftText: "Spl",
          text: "it",
        });
        const staleSplit = planSplit(staleOpen.nodes, staleCommand);
        const staleBatch = {
          action: "sync",
          base: staleOpen.base,
          commands: [staleCommand],
          nodes: staleSplit.nodes,
        };
        const peer = ready(await send("ios", { action: "open" }));
        ready(
          await send("ios", {
            action: "sync",
            base: peer.base,
            nodes: peer.nodes.map((node) =>
              node.id === "plain" ? { ...node, text: "Peer wording" } : node,
            ),
          }),
        );
        const latest = await pull(web, account);
        assert.equal(byId(latest.nodes).get("plain")?.text, "Peer wording");
        assert.equal(latest.seq, created.seq + 1);
        blocked(await send("web", staleBatch));
        const after = await pull(web, account);
        assert.equal(byId(after.nodes).get("plain")?.text, "Peer wording");
        assert.equal(
          after.nodes.some((node) => node.id === staleCommand.id),
          false,
        );
        console.log(
          `Ordered split: lost ${base.seq + 1}, peer text blocked stale split`,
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
}, 60_000);
