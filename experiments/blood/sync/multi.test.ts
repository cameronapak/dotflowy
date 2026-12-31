import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { Command } from "./outbox";

import { NodeSchema, type Node } from "../../../src/data/wire-schema";
import { editor } from "./blood";
import { pull } from "./client";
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

test("/lab multiple Quick adds: siblings, nested children, text and completion survive a lost reply at every step", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "multi-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: {
        method: string;
        headers: Headers;
        body: string;
        status: number;
      }[] = [];
      let dropping = false;
      const lab = await serveLab(
        dir,
        worker.account,
        async (url, init) => {
          const response = await ios(url, init);
          if (dropping && init.method && init.method !== "GET") {
            assert(isString(init.body));
            writes.push({
              method: init.method,
              headers: new Headers(init.headers),
              body: init.body,
              status: response.status,
            });
            if (writes.length % 2) throw new Error("Lost Worker reply");
          }
          return response;
        },
        web,
      );
      try {
        dropping = true;
        async function send(data: LabFixture, client = "ios", status = 200) {
          const response = await fetch(lab.origin + "/lab", {
            method: "POST",
            headers: { "content-type": "application/json", "X-Blood-Lab": "1" },
            body: JSON.stringify({ client, ...data }),
          });
          assert.equal(response.status, status);
          return response.json();
        }
        const base = await read();
        const mine = ready(await send({ action: "open" }));
        const parent = "n_ab_12";
        // Deliberately identical stamps and titles. Only IDs identify rows.
        const createdAt = Date.now();
        const add = (parentId: string) =>
          ({
            kind: "insert",
            id: crypto.randomUUID(),
            parentId,
            text: " 🧭 ",
            createdAt,
          }) as const;
        const a = add(parent),
          b = add(parent),
          c = add(a.id),
          d = add(a.id);
        const type = editor();
        const commands: Extract<Command, { kind: "insert" | "text" }>[] = [];
        let nodes = mine.nodes;
        function insert(command: ReturnType<typeof add>) {
          const after = blood(nodes, command);
          assert(after);
          nodes = after;
          commands.push(command);
        }
        function append(id: string, suffix: string) {
          const after = type(nodes, id, suffix);
          assert(after);
          nodes = after;
          const edited = nodes.find((n) => n.id === id);
          assert(edited);
          commands.push({ kind: "text", id, text: edited.text });
        }
        append(parent, " before");
        insert(a);
        append(a.id, "1");
        insert(b);
        append(parent, " after");
        insert(c);
        append(b.id, "2");
        insert(d);
        append(a.id, " again");
        append(c.id, "3");
        const sync = (changes = {}) =>
          send({
            action: "sync",
            base: mine.base,
            nodes,
            commands,
            ...changes,
          });
        const order = (rows: readonly Node[]) => {
          for (const [parentId, ids] of [
            [parent, ["10", "01", a.id, b.id]],
            [a.id, [c.id, d.id]],
          ] as const) {
            assert.equal(
              rows.filter((row) => row.parentId === parentId).length,
              ids.length,
            );
            for (const [i, id] of ids.entries()) {
              const row = rows.find((n) => n.id === id);
              assert.equal(row?.parentId, parentId);
              assert.equal(row?.prevSiblingId, ids[i - 1] ?? null);
            }
          }
        };
        order(nodes);
        // A bad tail must not release even the valid leading text PATCH.
        for (const forged of [
          [...commands, a],
          [...commands, { ...d, id: b.id }],
          [commands[0], c, ...commands.slice(1)],
          [commands[0], commands.at(-1), ...commands.slice(1)],
          [...commands, { kind: "move", id: d.id, to: parent }],
          [...commands, { kind: "outdent", id: a.id }],
          commands.map((cmd) =>
            cmd === d ? { ...d, parentId: "archive" } : cmd,
          ),
          commands.map((cmd) => (cmd === c ? { ...c, parentId: b.id } : cmd)),
          commands.map((cmd) => (cmd === c ? d : cmd === d ? c : cmd)),
        ])
          assert.equal((await sync({ commands: forged })).code, "reopen");
        for (const forged of [
          nodes.filter((n) => n.id !== d.id),
          nodes.map((n) => (n.id === d.id ? { ...n, prevSiblingId: null } : n)),
          nodes.map((n) =>
            n.id === b.id ? { ...n, updatedAt: createdAt + 1 } : n,
          ),
          nodes.map((n) => (n.id === a.id ? { ...n, text: a.text } : n)),
        ])
          assert.equal((await sync({ nodes: forged })).code, "reopen");
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), base);

        const births = new Map([
          [parent, 0],
          [a.id, 2],
          [b.id, 4],
          [c.id, 6],
          [d.id, 8],
        ]);
        const receipts = new Set<string>();
        for (const [i, command] of commands.entries()) {
          const reply = await sync();
          assert.equal(reply.state, "error");
          assert.equal(reply.code, undefined, reply.message);
          assert.equal(writes.length, 2 * i + 1);
          const snapshot = await read();
          assert.equal(snapshot.seq, base.seq + i + 1);
          assert.equal(
            snapshot.nodes.find((n) => n.id === command.id)?.text,
            command.text,
          );
          const write = writes[2 * i];
          assert(write);
          assert.equal(write.status, 200);
          const wire = JSON.parse(write.body);
          if (command.kind === "insert") {
            assert.equal(write.method, "POST");
            assert.equal(wire.baseSeq, base.seq + i);
            assert.deepEqual(wire.ops, [
              {
                op: "insert",
                value: {
                  ...nodes.find((n) => n.id === command.id),
                  text: command.text,
                },
              },
            ]);
          } else {
            assert.equal(write.method, "PATCH");
            assert.equal(wire.storedText.id, command.id);
            assert.equal(
              wire.receipt.since,
              base.seq + Number(births.get(command.id)),
            );
          }
          const receipt = wire.batchId ?? wire.receipt.id;
          assert(!births.has(receipt));
          receipts.add(receipt);
          if (i === 5) {
            // Same final rows, different intermediate value: never replace the frozen history.
            const changed = commands.map((cmd) =>
              cmd === a ? { ...a, text: "other" } : cmd,
            );
            assert.equal((await sync({ commands: changed })).code, "reopen");
            assert.equal(writes.length, 11);
          }
        }
        const done = ready(await sync({ nodes: [...nodes].reverse() }));
        assert.equal(receipts.size, 10);
        assert.equal(writes.length, 20);
        for (let i = 0; i < writes.length; i += 2) {
          const first = writes[i],
            retry = writes[i + 1];
          assert(first && retry);
          assert.equal(first.body, retry.body);
          assert.equal(first.method, retry.method);
          assert.deepEqual([...first.headers], [...retry.headers]);
          assert.equal(retry.status, 200);
        }
        const saved = await read();
        assert.equal(saved.seq, base.seq + 10);
        assert.deepEqual(done.nodes, saved.nodes);
        assert.deepEqual(
          ready(await send({ action: "open" }, "web")).nodes,
          saved.nodes,
        );
        order(saved.nodes);
        for (const n of nodes) {
          const row = saved.nodes.find((r) => r.id === n.id);
          assert.deepEqual(
            row,
            [parent, a.id, b.id, c.id].includes(n.id)
              ? { ...n, updatedAt: row?.updatedAt }
              : n,
          );
        }
        assert.deepEqual(ready(await sync()).nodes, saved.nodes);
        assert.equal(writes.length, 20);
        console.log(
          `Four Quick adds at +2/+4/+6/+8, six text edits, ten exact replays; Worker seq ${base.seq} → ${saved.seq}`,
        );

        // A task and a newly captured ordinary bullet. Each changes twice,
        // even though the final completed flags look like no edits at all.
        writes.length = 0;
        const complete = (id: string, completed: boolean) =>
          ({ kind: "complete", id, completed }) as const;
        const task = complete("10", true);
        const bullet = add(parent);
        const start = { kind: "text", id: "10", text: "Ready?" } as const;
        const steps = [
          start,
          task,
          bullet,
          complete(bullet.id, true),
          { kind: "text", id: bullet.id, text: "Packed" },
          complete("10", false),
          complete(bullet.id, false),
        ] as const;
        const added = blood(done.nodes, bullet);
        assert(added);
        const final = added.map((n) =>
          n.id === "10"
            ? { ...n, text: "Ready?" }
            : n.id === bullet.id
              ? { ...n, text: "Packed" }
              : n,
        );
        const submission = {
          action: "sync",
          base: done.base,
          nodes: final,
          commands: steps,
        };
        for (const bad of [
          { ...task, completed: 1 },
          { ...task, completed: "true" },
          { ...task, isTask: false },
          { ...task, expectedCompleted: false },
          { ...task, text: "other" },
          { ...task, batchId: crypto.randomUUID() },
        ])
          await send(
            { ...submission, commands: [start, bad, ...steps.slice(2)] },
            "ios",
            400,
          );
        for (const extra of [
          [complete("10", false)],
          [complete(bullet.id, true)],
          [complete("alias", true), complete("alias", false)],
          [complete("archive", true), complete("archive", false)],
          [complete("field", true), complete("field", false)],
          [complete("01", false), complete("01", true)],
          [complete("n_ab_12", true), complete("n_ab_12", false)],
          [{ kind: "outdent", id: "10" }],
          [{ kind: "move", id: "10", to: null }],
        ])
          assert.equal(
            (
              await send({
                ...submission,
                commands: [start, ...extra, ...steps.slice(1)],
              })
            ).code,
            "reopen",
          );
        for (const change of [
          { text: "other" },
          { completed: true },
          { isTask: false },
          { locked: true },
          { collapsed: true },
          { bookmarkedAt: 8 },
          { parentId: null },
          { prevSiblingId: "01" },
          { origin: "other" },
          { createdAt: 42 },
          { updatedAt: 42 },
          { kind: "paragraph" } satisfies Partial<Node>,
          { mirrorOf: "field" },
        ]) {
          const forged = final.map((n) =>
            n.id === "10" ? { ...n, ...change } : n,
          );
          assert.equal(
            (await send({ ...submission, nodes: forged })).code,
            "reopen",
          );
        }
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), saved);

        let prior = saved;
        for (const [i, step] of steps.entries()) {
          const lost = await send(submission);
          assert.equal(lost.state, "error");
          assert.equal(lost.code, undefined, lost.message);
          assert.equal(writes.length, 2 * i + 1);
          const write = writes.at(-1);
          assert(write);
          const wire = JSON.parse(write.body);
          const current = await read();
          assert.equal(current.seq, prior.seq + 1);
          const row = current.nodes.find((n) => n.id === step.id);
          assert(row);
          if (step.kind === "complete") {
            const before = prior.nodes.find((n) => n.id === step.id);
            assert(before && before.completed !== step.completed);
            assert.deepEqual(row, { ...before, completed: step.completed });
            assert.equal(write.method, "POST");
            assert.equal(
              write.headers.get("x-dotflowy-expected-account"),
              worker.account,
            );
            assert.equal(
              write.headers.get("x-dotflowy-timeline"),
              prior.timeline,
            );
            assert.deepEqual(wire, {
              batchId: wire.batchId,
              baseSeq: prior.seq,
              ops: [{ op: "update", value: row }],
            });
            assert.match(wire.batchId, /^[0-9a-f-]{36}$/);
          } else if (step.kind === "text") {
            assert.equal(row.text, step.text);
            assert.equal(
              wire.receipt.since,
              saved.seq + (step.id === "10" ? 0 : 3),
            );
          } else {
            assert.equal(wire.baseSeq, prior.seq);
            assert.equal(row.isTask, false);
            assert.equal(row.completed, false);
          }
          receipts.add(wire.batchId ?? wire.receipt.id);
          prior = current;
          if (i === 1) {
            // Removing both task changes leaves identical final rows.
            const changed = steps.filter(
              (s) => s.kind !== "complete" || s.id !== "10",
            );
            assert.equal(
              (await send({ ...submission, commands: changed })).code,
              "reopen",
            );
            assert.equal(writes.length, 3);
          }
        }
        assert.deepEqual(ready(await send(submission)).nodes, prior.nodes);
        assert.deepEqual(ready(await send(submission)).nodes, prior.nodes);
        assert.equal(receipts.size, 17);
        assert.equal(writes.length, 14);
        for (let i = 0; i < writes.length; i += 2) {
          const first = writes[i],
            retry = writes[i + 1];
          assert(first && retry);
          assert.equal(first.status, 200);
          assert.equal(retry.status, 200);
          assert.equal(first.body, retry.body);
          assert.deepEqual([...first.headers], [...retry.headers]);
        }
        const other = ready(await send({ action: "open" }, "web"));
        assert.deepEqual(other.nodes, prior.nodes);
        const fields = {
          action: "sync",
          base: other.base,
          commands: [complete(bullet.id, true)],
          nodes: other.nodes.map((n) =>
            n.id === bullet.id ? { ...n, completed: true } : n,
          ),
        };
        assert.equal(
          (await send({ ...fields, commands: undefined }, "web")).state,
          "error",
        );
        assert.deepEqual(await read(), prior);
        const doneAgain = ready(await send(fields, "web"));
        assert.deepEqual(doneAgain.nodes, fields.nodes);
        assert.deepEqual(ready(await send(fields, "web")).nodes, fields.nodes);
        assert.equal((await send(submission)).code, "reopen");
        assert.equal(writes.length, 14);
        const latest = await read();
        assert.equal(latest.seq, prior.seq + 1);
        assert.deepEqual(latest.nodes, fields.nodes);
        console.log(
          `Completion: ${steps.length} lost replies and exact retries, Worker seq ${saved.seq} → ${prior.seq}; web standalone → ${latest.seq}; stale ready retry blocked`,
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
}, 60000);
