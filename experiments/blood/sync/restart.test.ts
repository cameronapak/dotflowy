import { Database } from "bun:sqlite";
import { setSystemTime, test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { createNode } from "../../../src/data/tree";
import { NodeSchema } from "../../../src/data/wire-schema";
import { validateLockedWrite } from "../../../worker/lock-policy";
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
const rejected = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    code: Schema.Literal("reopen"),
  }),
);
async function post(
  origin: string,
  data: LabFixture,
  client = "ios",
  status = 200,
) {
  const response = await fetch(origin + "/lab", {
    method: "POST",
    headers: { "content-type": "application/json", "x-blood-lab": "1" },
    body: JSON.stringify({ ...data, client }),
  });
  assert.equal(response.status, status);
  return response.json();
}

test("standalone removeMirror relinks a locked follower without touching its protected projection", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "relink-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: { body: string; status: number }[] = [];
      let drop = false;
      const track =
        (request: Transport): Transport =>
        async (url, init) => {
          const response = await request(url, init);
          if (init.method !== "GET") {
            assert(isString(init.body));
            writes.push({ body: init.body, status: response.status });
            if (drop && response.ok) {
              drop = false;
              throw new Error("Dropped after commit");
            }
          }
          return response;
        };
      const launch = () =>
        serveLab(dir, worker.account, track(ios), track(web));
      let app = await launch();
      try {
        const open = async (client: string) =>
          ready(await post(app.origin, { action: "open" }, client));
        const mine = await open("ios");
        const other = await open("web");
        const before = await read();
        writes.length = 0;
        const byId = new Map(before.nodes.map((n) => [n.id, n]));
        const archive = byId.get("archive");
        assert(archive?.locked && archive.prevSiblingId === "alias");
        assert.equal(byId.get("locked-alias")?.parentId, "archive");
        assert.equal(byId.get("locked-alias")?.mirrorOf, "field");
        assert.equal(byId.get("child-☁")?.parentId, "field");
        const relink = { ...archive, prevSiblingId: "n_ab_12" };
        const ops = [
          { op: "update", value: relink },
          { op: "delete", key: "alias" },
        ] as const;
        assert.equal(validateLockedWrite(before.nodes, ops), null);
        const nodes = before.nodes
          .filter((n) => n.id !== "alias")
          .map((n) => (n.id === "archive" ? relink : n));
        const command = {
          kind: "removeMirror",
          id: "alias",
          sourceId: "n_ab_12",
        } as const;
        const work = {
          action: "sync",
          base: mine.base,
          commands: [command],
          nodes,
        };
        // The lock covers authored content through the protected mirror.
        // The adapter must also reject non-authored changes like timestamps.
        for (const id of ["archive", "field", "child-☁"]) {
          const root = nodes.find((n) => n.id === id);
          assert(root);
          const value = { ...root, text: "not a relink" };
          assert(
            validateLockedWrite(before.nodes, [
              ...ops,
              { op: "update", value },
            ]),
          );
          rejected(
            await post(app.origin, {
              ...work,
              nodes: nodes.map((n) => (n.id === id ? value : n)),
            }),
          );
        }
        assert(
          validateLockedWrite(before.nodes, [
            ...ops,
            { op: "delete", key: "locked-alias" },
          ]),
        );
        for (const wrong of [
          nodes.filter((n) => n.id !== "locked-alias"),
          nodes.map((n) =>
            n.id === "locked-alias" ? { ...n, text: "changed fallback" } : n,
          ),
          ...[
            { locked: false },
            { updatedAt: archive.updatedAt + 1 },
            { collapsed: false },
            { prevSiblingId: null },
          ].map((change) =>
            nodes.map((n) => (n.id === "archive" ? { ...n, ...change } : n)),
          ),
        ])
          rejected(await post(app.origin, { ...work, nodes: wrong }));
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), before);

        drop = true;
        const lost = await post(app.origin, work);
        assert.equal(lost.state, "error");
        assert.equal(lost.code, undefined);
        const committed = await read();
        assert.deepEqual(committed, { ...before, seq: before.seq + 1, nodes });
        assert.deepEqual(blood(mine.nodes, command), nodes);
        const first = writes[0];
        assert(first && first.status === 200);
        const { batchId } = JSON.parse(first.body);
        assert.deepEqual(JSON.parse(first.body), {
          ops,
          batchId,
          baseSeq: before.seq,
        });

        // Absence is not evidence of this writer's success. A different
        // ticket on the same original sequence must receive a stale refusal.
        const stale = { ...work, base: other.base };
        rejected(await post(app.origin, stale, "web"));
        rejected(await post(app.origin, stale, "web"));
        assert.equal(writes[1]?.status, 409);
        await app.close();
        app = await launch();
        assert.deepEqual(ready(await post(app.origin, work)).nodes, nodes);
        assert.deepEqual(ready(await post(app.origin, work)).nodes, nodes);
        assert.equal(writes.length, 3);
        assert.deepEqual(writes[2], first);
        assert.deepEqual(await read(), committed);
        console.log(
          `Expedition alias: seq ${before.seq} → ${committed.seq}, archive locked with updatedAt ${archive.updatedAt}; stale peer 409, identical replay 200, no further frame`,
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

test("standalone removeMirror preserves the source, relinks only the follower and fences replay across restart", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "unmirror-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: { method: string; body: string; status: number }[] = [];
      let drop = false;
      const track: Transport = async (url, init) => {
        const response = await ios(url, init);
        if (init.method && init.method !== "GET") {
          assert(isString(init.body));
          writes.push({
            method: init.method,
            body: init.body,
            status: response.status,
          });
          if (drop && response.ok) {
            drop = false;
            throw new Error("Committed before reply");
          }
        }
        return response;
      };
      const launch = () => serveLab(dir, worker.account, track, web);
      let lab = await launch();
      try {
        const seed = await read();
        const sourceId = "n_ab_12";
        const add = await web("/api/nodes", {
          method: "POST",
          headers: {
            "x-dotflowy-expected-account": worker.account,
            "x-dotflowy-timeline": seed.timeline,
            "x-dotflowy-numbered": "true",
          },
          body: JSON.stringify({
            nodes: [
              createNode({
                id: "tail",
                prevSiblingId: "next",
                mirrorOf: sourceId,
                text: "old two",
              }),
              createNode({
                id: "next",
                prevSiblingId: "middle",
                text: "untouched",
                updatedAt: 54321,
              }),
              createNode({
                id: "anchor",
                prevSiblingId: "field",
                text: "previous",
              }),
              createNode({
                id: "middle",
                prevSiblingId: "anchor",
                mirrorOf: sourceId,
                text: "old one",
              }),
              createNode({
                id: "linked",
                parentId: "anchor",
                mirrorOf: sourceId,
                text: "[[old]]",
              }),
              createNode({
                id: "nested",
                parentId: "anchor",
                prevSiblingId: "linked",
                mirrorOf: sourceId,
                text: "old three",
              }),
            ],
          }),
        });
        assert.equal(add.status, 200);
        writes.length = 0;
        const send = (data: LabFixture) => post(lab.origin, data);
        const open = async () => ready(await send({ action: "open" }));
        const peerEdit = async (id: string, text: string) => {
          const peer = ready(await post(lab.origin, { action: "open" }, "web"));
          ready(
            await post(
              lab.origin,
              {
                action: "sync",
                base: peer.base,
                nodes: peer.nodes.map((n) =>
                  n.id === id ? { ...n, text } : n,
                ),
              },
              "web",
            ),
          );
        };
        const first = await open();
        const remove = {
          kind: "removeMirror",
          id: "middle",
          sourceId,
        } as const;
        const middle = (book: ReturnType<typeof ready>) => ({
          action: "sync",
          base: book.base,
          commands: [remove],
          nodes: book.nodes
            .filter((n) => n.id !== "middle")
            .map((n) =>
              n.id === "next" ? { ...n, prevSiblingId: "anchor" } : n,
            ),
        });
        const stale = middle(first);
        await peerEdit("next", "peer follower");
        const before = await read();
        rejected(await send(stale));
        rejected(await send(stale));
        assert.deepEqual(
          writes.map((w) => w.status),
          [409],
        );
        assert.deepEqual(await read(), before);
        const fresh = await open();
        const work = middle(fresh);
        const next = work.nodes.find((n) => n.id === "next");
        assert(next && next.text === "peer follower");
        for (const change of [
          { id: 1 },
          { sourceId: undefined },
          { updatedAt: 42 },
        ])
          await post(
            lab.origin,
            { ...work, commands: [{ ...remove, ...change }] },
            "ios",
            400,
          );
        for (const changes of [
          { text: "overwrite" },
          { updatedAt: next.updatedAt + 1 },
          { prevSiblingId: null },
          { prevSiblingId: "middle" },
          { collapsed: true },
        ])
          rejected(
            await send({
              ...work,
              nodes: work.nodes.map((n) =>
                n.id === "next" ? { ...n, ...changes } : n,
              ),
            }),
          );
        for (const id of [sourceId, "10", "01", "tail"]) {
          rejected(
            await send({
              ...work,
              nodes: work.nodes.filter((n) => n.id !== id),
            }),
          );
          rejected(
            await send({
              ...work,
              nodes: work.nodes.map((n) =>
                n.id === id ? { ...n, text: "changed" } : n,
              ),
            }),
          );
        }
        const text = { kind: "text", id: "anchor", text: "also edited" };
        for (const commands of [
          [text, remove],
          [remove, text],
        ])
          rejected(
            await send({
              ...work,
              commands,
              nodes: work.nodes.map((n) =>
                n.id === text.id ? { ...n, text: text.text } : n,
              ),
            }),
          );
        rejected(
          await send({ ...work, commands: [{ ...remove, sourceId: "10" }] }),
        );
        rejected(
          await send({ ...work, commands: [{ ...remove, id: "absent" }] }),
        );
        // Only Blood refuses the linked fallback: a valid delete plan alone
        // would incorrectly authorize the transformation.
        assert.equal(blood(fresh.nodes, { ...remove, id: "linked" }), null);
        for (const [id, source, follower, prev] of [
          ["next", "next", "tail", "middle"],
          ["linked", sourceId, "nested", null],
          ["locked-alias", "field", null, null],
        ] as const)
          rejected(
            await send({
              ...work,
              commands: [{ ...remove, id, sourceId: source }],
              nodes: fresh.nodes
                .filter((n) => n.id !== id)
                .map((n) =>
                  n.id === follower ? { ...n, prevSiblingId: prev } : n,
                ),
            }),
          );
        rejected(
          await send({
            ...work,
            nodes: fresh.nodes.map((n) =>
              n.id === "middle" ? { ...n, mirrorOf: null } : n,
            ),
          }),
        );
        assert.equal(
          (await send({ ...work, commands: undefined })).state,
          "error",
        );
        assert.equal(writes.length, 1);
        assert.deepEqual(await read(), before);

        drop = true;
        const lost = await send(work);
        assert.equal(lost.state, "error");
        assert.equal(lost.code, undefined);
        const committed = await read();
        assert.deepEqual(committed, {
          ...before,
          seq: before.seq + 1,
          nodes: work.nodes,
        });
        const sent = writes[1];
        assert(sent && sent.method === "POST" && sent.status === 200);
        const wire = JSON.parse(sent.body);
        assert.deepEqual(wire, {
          baseSeq: before.seq,
          batchId: wire.batchId,
          ops: [
            { op: "update", value: next },
            { op: "delete", key: "middle" },
          ],
        });
        await lab.close();
        lab = await launch();
        rejected(
          await send({ ...work, commands: [{ ...remove, sourceId: "01" }] }),
        );
        const saved = ready(await send(work));
        assert.deepEqual(ready(await send(work)).nodes, committed.nodes);
        assert.equal(writes.length, 3);
        assert.deepEqual(writes[2], sent);
        assert.deepEqual(await read(), committed);

        const nested = {
          action: "sync",
          base: saved.base,
          commands: [{ ...remove, id: "nested" }],
          nodes: saved.nodes.filter((n) => n.id !== "nested"),
        };
        const done = ready(await send(nested));
        const branch = await read();
        assert.deepEqual(branch, {
          ...committed,
          seq: committed.seq + 1,
          nodes: nested.nodes,
        });
        assert.deepEqual(done.nodes, nested.nodes);
        const tail = {
          action: "sync",
          base: done.base,
          commands: [{ ...remove, id: "tail" }],
          nodes: done.nodes.filter((n) => n.id !== "tail"),
        };
        drop = true;
        assert.equal((await send(tail)).state, "error");
        const deleted = await read();
        assert.deepEqual(deleted, {
          ...branch,
          seq: branch.seq + 1,
          nodes: tail.nodes,
        });
        const last = writes[4];
        assert(last);
        assert.deepEqual(JSON.parse(last.body).ops, [
          { op: "delete", key: "tail" },
        ]);
        await peerEdit("10", "retained child");
        const newer = await read();
        assert.equal(newer.seq, deleted.seq + 1);
        assert.equal(
          newer.nodes.find((n) => n.id === "10")?.text,
          "retained child",
        );
        rejected(await send(tail));
        rejected(await send(tail));
        rejected(await send(work));
        assert.equal(writes.length, 6);
        assert.deepEqual(writes[5], last);
        assert.deepEqual(await read(), newer);
        console.log(
          `Unmirror: stale 409 at ${before.seq}, middle ${committed.seq} replayed after restart, nested tail ${branch.seq}, Home tail ${deleted.seq}, peer ${newer.seq} blocked duplicate 200`,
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

test("mixed journal: adapter SIGKILL after PATCH, positional POST and ready replays only unconfirmed commands", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "crash-"));
  try {
    const worker = await start(dir);
    try {
      const ios = await worker.login();
      const web = await worker.login();
      const read = () => pull(web, worker.account);
      const writes: { method: string; body: string; status: number }[] = [];
      let reads = 0;
      let interruptAt = 0;
      async function launch() {
        const listening = Promise.withResolvers<string>();
        const child = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "adapter-child.ts"),
            dir,
            worker.account,
          ],
          {
            stderr: "inherit",
            onExit: () =>
              listening.reject(new Error("Adapter exited before listening")),
            async ipc(message, child) {
              if (message.origin) return listening.resolve(message.origin);
              const { client, url, method, headers, body } = message;
              const response = await (client === "ios" ? ios : web)(url, {
                method,
                headers,
                body,
              });
              if (method === "GET") reads++;
              else {
                writes.push({ method, body, status: response.status });
                if (writes.length === interruptAt && response.status === 200) {
                  interruptAt = 0;
                  child.kill("SIGKILL");
                  return;
                }
              }
              child.send({
                status: response.status,
                text: await response.text(),
              });
            },
          },
        );
        const origin = await listening.promise;
        return {
          send: (data: LabFixture, client?: string) =>
            post(origin, data, client),
          async stop() {
            if (child.exitCode === null && !child.signalCode)
              child.kill("SIGKILL");
            await child.exited;
            assert.equal(child.signalCode, "SIGKILL");
          },
        };
      }
      let lab = await launch();
      try {
        const before = await read();
        const { base, nodes } = ready(await lab.send({ action: "open" }));
        const done = { kind: "complete", id: "10", completed: true };
        const edit = {
          kind: "text",
          id: "10",
          text: "Saved at the interruption",
        };
        const undo = { ...done, completed: false };
        const parentId = "n_ab_12";
        const move = (id: string, before: string) =>
          ({ kind: "move", id, to: parentId, before }) as const;
        const id = crypto.randomUUID();
        const insert = {
          kind: "insert",
          id,
          parentId,
          createdAt: Date.now(),
          text: "Tent",
        } as const;
        const rename = { kind: "text", id, text: "Tent ⛺" };
        const swap = move("01", "10");
        const first = move(id, "01");
        const second = move(id, "10");
        const finish = move("10", id);
        const steps = [
          done,
          edit,
          swap,
          insert,
          first,
          { ...done, id },
          rename,
          second,
          finish,
          undo,
        ];
        // The first swap changes the Quick add tail to 10. The next three
        // moves cancel out, but each intermediate position must be committed.
        const swapped = blood(nodes, swap);
        assert(swapped);
        const added = blood(swapped, insert);
        assert(added);
        assert.equal(added.find((n) => n.id === id)?.prevSiblingId, "10");
        const batch = {
          action: "sync",
          base,
          commands: steps,
          nodes: added.map((n) =>
            n.id === "10"
              ? { ...n, text: edit.text }
              : n.id === id
                ? { ...n, text: rename.text, completed: true }
                : n,
          ),
        };
        writes.length = 0;
        // Invalid history, including otherwise valid legacy operations with
        // matching final projections, must not release the first completion.
        for (const legacy of [
          { kind: "move", id, to: "10" },
          { kind: "outdent", id },
        ] as const) {
          const projected = blood(batch.nodes, legacy);
          assert(projected);
          rejected(
            await lab.send({
              ...batch,
              commands: [...steps, legacy],
              nodes: projected,
            }),
          );
        }
        rejected(await lab.send({ ...batch, commands: [first, ...steps] }));
        rejected(await lab.send({ ...batch, commands: [...steps, finish] }));
        rejected(await lab.send({ ...batch, nodes: added }));
        assert.equal(writes.length, 0);
        interruptAt = 2;
        await assert.rejects(lab.send(batch));
        await lab.stop();
        const middle = await read();
        assert.equal(middle.seq, before.seq + 2);
        assert.deepEqual(
          middle.nodes
            .filter((n) => n.id === "10")
            .map((n) => [n.text, n.completed]),
          [[edit.text, true]],
        );
        console.log(
          `Worker seq ${before.seq} → ${middle.seq}; killed adapter before PATCH acknowledgement`,
        );

        lab = await launch();
        assert.deepEqual(await read(), middle, "restart must not reseed");
        rejected(await lab.send(batch, "web"));
        rejected(
          await lab.send({
            ...batch,
            commands: [edit, done, ...steps.slice(2)],
          }),
        );
        rejected(await lab.send({ ...batch, nodes }));
        rejected(await lab.send({ action: "sync", base, nodes: batch.nodes }));
        rejected(
          await lab.send({
            action: "resolve",
            base,
            nodes,
            review: crypto.randomUUID(),
            choice: "keep-mine",
          }),
        );
        assert.equal(writes.length, 2);
        interruptAt = 6;
        await assert.rejects(lab.send(batch));
        await lab.stop();
        const moved = await read();
        assert.equal(moved.seq, before.seq + 5);
        const row = (key: string) => moved.nodes.find((n) => n.id === key);
        assert.equal(row(id)?.prevSiblingId, null);
        assert.equal(row("01")?.prevSiblingId, id);
        assert.equal(row("10")?.prevSiblingId, "01");
        assert.equal(row(id)?.completed, false);
        assert.equal(row(id)?.text, insert.text);
        assert.deepEqual(writes[1], writes[2]);
        lab = await launch();
        const shorter = steps.filter(
          (s) => s !== first && s !== second && s !== finish,
        );
        rejected(await lab.send({ ...batch, commands: shorter }));
        assert.equal(writes.length, 6);
        const resumed = await lab.send(batch);
        console.log("Retry after restart:", resumed.state, resumed.code ?? "");
        const saved = ready(resumed);
        const after = await read();
        assert.equal(after.seq, before.seq + 10);
        assert.deepEqual(saved.nodes, after.nodes);
        assert.deepEqual(writes[5], writes[6]);
        const commits = writes.filter((_, i) => i !== 2 && i !== 6);
        assert.equal(commits.length, steps.length);
        const timestamps = new Map<string, number>();
        for (const [i, write] of commits.entries()) {
          const wire = JSON.parse(write.body);
          const step = steps[i];
          assert(step);
          assert.equal(write.status, 200);
          if (step.kind === "text") {
            assert.equal(write.method, "PATCH");
            assert.equal(wire.storedText.id, step.id);
            assert.equal(
              wire.receipt.since,
              before.seq + (step.id === id ? 4 : 0),
            );
            timestamps.set(step.id, wire.storedText.changes.updatedAt);
          } else {
            assert.equal(write.method, "POST");
            assert.equal(wire.baseSeq, before.seq + i);
            assert.equal(wire.ops[0].value.id, step.id);
            if ("before" in step) {
              const follower = wire.ops.at(-1).value;
              assert.equal(follower.id, step.before);
              assert.equal(follower.prevSiblingId, step.id);
            }
          }
        }
        for (const expected of batch.nodes) {
          const actual = after.nodes.find((n) => n.id === expected.id);
          assert.deepEqual(actual, {
            ...expected,
            updatedAt: timestamps.get(expected.id) ?? expected.updatedAt,
          });
        }
        await lab.stop(); // Host never installs saved.base; it still has the original submission.
        lab = await launch();
        assert.deepEqual(
          ready(await lab.send({ ...batch, nodes: [...batch.nodes].reverse() }))
            .nodes,
          after.nodes,
        );
        assert.deepEqual(await read(), after);
        assert.equal(writes.length, 12);
        console.log(
          `Mixed: lost PATCH at ${middle.seq}, lost move at ${moved.seq}, both replayed identically → seq ${after.seq}; ready retry sent no writes`,
        );

        const peer = ready(await lab.send({ action: "open" }, "web"));
        ready(
          await lab.send(
            {
              action: "sync",
              base: peer.base,
              nodes: peer.nodes.map((n) =>
                n.id === "10" ? { ...n, text: "A peer changed it" } : n,
              ),
            },
            "web",
          ),
        );
        const newer = await read();
        assert.equal(newer.seq, after.seq + 1);
        await lab.stop();
        lab = await launch();
        rejected(await lab.send(batch));
        await lab.stop();
        lab = await launch();
        const atStartup = reads;
        rejected(await lab.send(batch));
        assert.equal(
          reads,
          atStartup,
          "superseded ticket must stay retired on disk",
        );
        rejected(
          await lab.send(
            {
              action: "sync",
              base: peer.base,
              nodes: peer.nodes,
            },
            "web",
          ),
        );
        assert.deepEqual(await read(), newer);
        assert.equal(writes.length, 13);
      } finally {
        await lab.stop();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("a frozen move cannot release its suffix on the wrong account, expiry, damaged queue or peer reversal", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "recovery-"));
  try {
    const worker = await start(dir);
    try {
      const ios = await worker.login();
      const web = await worker.login();
      const read = () => pull(web, worker.account);
      const writes: string[] = [];
      let dropping = false;
      const track: Transport = async (path, init) => {
        const response = await web(path, init);
        if (init.method !== "GET") {
          assert(isString(init.body));
          writes.push(init.body);
          if (dropping && response.ok) {
            dropping = false;
            throw new Error("Lost move acknowledgement");
          }
        }
        return response;
      };
      const lab = await serveLab(dir, worker.account, ios, track);
      const before = await read();
      const { base, nodes } = ready(
        await post(lab.origin, { action: "open" }, "web"),
      );
      const batch = {
        action: "sync",
        base,
        commands: [
          { kind: "move", id: "01", to: "10" },
          { kind: "text", id: "01", text: "Never sent" },
        ],
        nodes: nodes.map((n) =>
          n.id === "01"
            ? { ...n, parentId: "10", prevSiblingId: null, text: "Never sent" }
            : n,
        ),
      };
      try {
        dropping = true;
        const lost = await post(lab.origin, batch, "web");
        assert.equal(lost.state, "error");
        assert.equal(lost.code, undefined);
      } finally {
        await lab.close();
      }
      const moved = await read();
      assert.equal(moved.seq, before.seq + 1);
      assert.equal(moved.nodes.find((n) => n.id === "01")?.parentId, "10");
      assert.equal(writes.length, 1);
      const files = (await readdir(dir)).filter((name) =>
        name.endsWith(".sqlite"),
      );
      assert.equal(files.length, 1);
      const [file] = files;
      assert(file && !file.includes(base));
      const bytes = await Bun.file(join(dir, file)).bytes();
      for (const forbidden of [base, "better-auth", "cookie", "authorization"])
        assert(!Buffer.from(bytes).includes(forbidden));

      // Same directory and frozen request, another authenticated account.
      const foreign = await start(await mkdtemp(join(dir, "foreign-")));
      try {
        const other = await foreign.login();
        let calls = 0;
        const wrong = await serveLab(
          dir,
          foreign.account,
          other,
          (path, init) => {
            calls++;
            return other(path, init);
          },
        );
        try {
          rejected(await post(wrong.origin, batch, "web"));
          assert.equal(calls, 0);
        } finally {
          await wrong.close();
        }
      } finally {
        await foreign.close();
      }

      // Check the real expiry, not an edited deadline that would also break
      // the checksum. Leave the clock unchanged for Worker/Miniflare startup.
      const old = await serveLab(dir, worker.account, ios, track);
      try {
        setSystemTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
        rejected(await post(old.origin, batch, "web"));
      } finally {
        setSystemTime();
        await old.close();
      }
      const damaged = await mkdtemp(join(dir, "damaged-"));
      const path = join(damaged, file);
      await copyFile(join(dir, file), path);
      const db = new Database(path);
      try {
        assert.equal(db.run("DELETE FROM intents WHERE position=2").changes, 1);
      } finally {
        db.close();
      }
      const broken = await serveLab(damaged, worker.account, ios, track);
      try {
        rejected(await post(broken.origin, batch, "web"));
        await copyFile(join(dir, file), path);
        const forged = new Database(path);
        try {
          assert.equal(
            forged.run("UPDATE ticket SET expires=expires+1").changes,
            1,
          );
        } finally {
          forged.close();
        }
        rejected(await post(broken.origin, batch, "web"));
        await rm(path);
        rejected(await post(broken.origin, batch, "web"));
        assert.equal(await Bun.file(path).exists(), false);
      } finally {
        await broken.close();
      }
      assert.equal(writes.length, 1);
      assert.deepEqual(await read(), moved);

      // The peer moves the source back. Even though the receipt replays a
      // successful ACK, the latest snapshot contradicts the move.
      const peer = await serveLab(dir, worker.account, ios, track);
      try {
        const current = ready(await post(peer.origin, { action: "open" }));
        ready(
          await post(peer.origin, {
            action: "sync",
            base: current.base,
            commands: [{ kind: "move", id: "01", to: "n_ab_12" }],
            nodes: current.nodes.map((n) =>
              n.id === "01"
                ? { ...n, parentId: "n_ab_12", prevSiblingId: "10" }
                : n,
            ),
          }),
        );
        rejected(await post(peer.origin, batch, "web"));
        assert.deepEqual(writes, [writes[0], writes[0]]);
      } finally {
        await peer.close();
      }
      const reverted = await read();
      assert.equal(reverted.seq, moved.seq + 1);
      assert.equal(
        reverted.nodes.find((n) => n.id === "01")?.parentId,
        "n_ab_12",
      );
      assert.equal(
        reverted.nodes.find((n) => n.id === "01")?.text,
        before.nodes.find((n) => n.id === "01")?.text,
      );
      const blocked = await serveLab(dir, worker.account, ios, track);
      try {
        rejected(await post(blocked.origin, batch, "web"));
        assert.equal(writes.length, 2);
        assert.deepEqual(await read(), reverted);
        console.log(
          `Move seq ${moved.seq}; foreign, expired, damaged and missing branches sent nothing; peer seq ${reverted.seq} blocked the suffix across restart`,
        );
      } finally {
        await blocked.close();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
