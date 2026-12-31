import { Database } from "bun:sqlite";
import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { Node } from "../../../src/data/wire-schema";
import type { Transport } from "./client";

import { createNode } from "../../../src/data/tree";
import { editor } from "./blood";
import { start } from "./local";
import { blood } from "./move";
import { openOutbox, pull, type Book, type Command } from "./outbox";

function row(
  id: string,
  parentId: string | null,
  prevSiblingId: string | null,
) {
  return createNode({ id, text: id, parentId, prevSiblingId });
}
const seed = [
  row("next", "left", "2"),
  { ...row("2", "left", "first"), isTask: true, origin: "test" },
  row("left", null, null),
  row("first", "left", null),
  row("right", null, "left"),
  row("tail", "right", null),
  row("child", "2", null),
  { ...row("alias", null, "right"), mirrorOf: "2" },
];
const text = (id: string, text: string): Command => ({
  kind: "text",
  id,
  text,
});
const move = (id: string, to: string | null): Command => ({
  kind: "move",
  id,
  to,
});

function node(book: Book, id: string) {
  const found = book.nodes.find((n) => n.id === id);
  assert(found, id);
  return found;
}
function chain(book: Book, parent: string | null, ids: string[]) {
  assert.equal(
    book.nodes.filter((n) => n.parentId === parent).length,
    ids.length,
  );
  for (const [i, id] of ids.entries()) {
    assert.equal(node(book, id).parentId, parent);
    assert.equal(node(book, id).prevSiblingId, ids[i - 1] ?? null);
  }
}

type LiveChange = Partial<Pick<Node, "text" | "locked" | "completed">>;
type LivePayload =
  | { nodes: readonly Node[] }
  | { ids: readonly string[] }
  | {
      clientId?: string;
      updates: readonly { id: string; changes: LiveChange }[];
    };

async function sessions(dir: string) {
  const lab = await start(dir);
  try {
    const { account } = lab;
    const [a, b] = await Promise.all([lab.login(), lab.login()]);
    const read = () => pull(b, account);
    const { timeline } = await read();
    async function live(method: string, data: LivePayload) {
      const res = await b("/api/nodes", {
        method,
        body: JSON.stringify(data),
        headers: {
          "x-dotflowy-expected-account": account,
          "x-dotflowy-timeline": timeline,
        },
      });
      assert.equal(res.status, 200, await res.text());
    }
    const patch = (
      id: string,
      changes: { text: string } | { locked: boolean },
    ) => live("PATCH", { updates: [{ id, changes }] });
    await live("POST", { nodes: seed });
    const base = await pull(a, account);
    assert.deepEqual(await read(), base);
    const path = join(dir, "client.sqlite");
    const open = (request = a) => openOutbox(path, account, request);
    return {
      a,
      b,
      base,
      account,
      open,
      path,
      read,
      patch,
      live,
      close: lab.close,
    };
  } catch (e) {
    await lab.close();
    throw e;
  }
}

async function isolated(
  run: (s: Awaited<ReturnType<typeof sessions>>) => Promise<void>,
) {
  const dir = await mkdtemp(join(import.meta.dir, "run-"));
  try {
    const lab = await sessions(dir);
    try {
      await run(lab);
    } finally {
      await lab.close();
    }
  } finally {
    await rm(dir, { recursive: true });
  }
}

const dispatch = Schema.decodeUnknownSync(
  Schema.Struct({
    url: Schema.Literal("/api/nodes"),
    method: Schema.Literal("POST"),
    headers: Schema.Record(Schema.String, Schema.String),
    body: Schema.String,
  }),
);

test(
  "completion: corrupt suffix, stale task and lost bullet reply across a peer reversal",
  () =>
    isolated(async ({ a, base, account, path, read, live }) => {
      const task = { kind: "complete", id: "2", completed: true } as const;
      const bullet = { ...task, id: "tail" };
      const writes: string[] = [];
      let lose = false;
      const track: Transport = async (url, init) => {
        const response = await a(url, init);
        if (init.method !== "GET") {
          assert(isString(init.body));
          writes.push(init.body);
          if (lose) {
            lose = false;
            throw new Error("Lost completion reply");
          }
        }
        return response;
      };
      const damaged = openOutbox(path + ".damaged", account, track);
      damaged.append(base, "A", text("first", "never"), task);
      damaged.close();
      const disk = new Database(path + ".damaged");
      disk.run(
        "UPDATE intents SET body=json_set(body,'$.exact.command.id','tail') WHERE position=2",
      );
      disk.close();
      const forged = openOutbox(path + ".damaged", account, track);
      assert.deepEqual(await forged.send(), {
        state: "draft",
        reason: "stale",
      });
      forged.close();
      assert.deepEqual(writes, []);

      const stale = openOutbox(path + ".stale", account, track);
      stale.append(base, "A", task, text("first", "never"));
      // A matching writer label must not authorize rebasing a full row.
      await live("PATCH", {
        clientId: "A",
        updates: [{ id: "2", changes: { text: "peer" } }],
      });
      const edited = await read();
      assert.equal(node(edited, "2").text, "peer");
      assert.deepEqual(await stale.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      assert.deepEqual(await stale.send(), { state: "blocked" });
      stale.close();
      assert.deepEqual(await read(), edited);

      const box = openOutbox(path, account, track);
      const local = box.append(
        edited,
        "A",
        bullet,
        task,
        text("first", "never"),
      );
      assert.throws(() => box.append(local, "A", text("first", "late")));
      lose = true;
      assert.deepEqual(await box.send(), { state: "pending" });
      box.close();
      const committed = await read();
      assert.equal(committed.seq, edited.seq + 1);
      assert.equal(node(committed, "tail").completed, true);
      await live("PATCH", {
        updates: [
          {
            id: "tail",
            changes: { completed: false, text: "reopened by peer" },
          },
        ],
      });
      const peer = await read();
      assert.equal(node(peer, "tail").completed, false);
      assert.equal(node(peer, "tail").text, "reopened by peer");
      const retry = openOutbox(path, account, track);
      assert.deepEqual(await retry.send(), {
        state: "draft",
        reason: "committed-review",
        ack: committed.seq,
      });
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.equal(retry.list().length, 3);
      assert.deepEqual(retry.local(), local);
      retry.close();
      assert.equal(writes.length, 3);
      assert.equal(writes[1], writes[2]);
      assert.deepEqual(await read(), peer);
      console.log(
        `Completion: stale 409; lost ${committed.seq}, peer ${peer.seq}, unchanged after identical replay; both successors blocked`,
      );
    }),
  60000,
);

test(
  "Quick add: wrong timeline, two writers racing for one slot and an identical replacement before typing",
  () =>
    isolated(async ({ account, a, b, base, path, read, live }) => {
      const add = {
        kind: "insert",
        id: crypto.randomUUID(),
        parentId: "child",
        createdAt: Date.now(),
        text: "original",
      } as const;
      const obsolete = openOutbox(path + ".old", account, a);
      obsolete.append({ ...base, timeline: crypto.randomUUID() }, "A", add);
      assert.deepEqual(await obsolete.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      obsolete.close();
      assert.deepEqual(await read(), base);

      const rival = { ...add, id: crypto.randomUUID(), text: "rival" };
      const writers = [
        { db: path, transport: a, command: add },
        { db: path + ".peer", transport: b, command: rival },
      ].map(({ db, transport, command }) => {
        const reopen = () => openOutbox(db, account, transport);
        const box = reopen();
        const local = box.append(
          base,
          "same writer label",
          command,
          text(command.id, "typing"),
          text("first", "never"),
        );
        return { box, local, reopen, command };
      });
      const outcomes = await Promise.all(writers.map((w) => w.box.send()));
      writers.forEach((w) => w.box.close());
      assert.deepEqual(outcomes.map((o) => o.state).sort(), ["draft", "saved"]);
      const winner = writers[outcomes.findIndex((o) => o.state === "saved")];
      const loser = writers[outcomes.findIndex((o) => o.state === "draft")];
      assert(winner && loser);
      const committed = await read();
      assert.equal(committed.seq, base.seq + 1);
      const id = winner.command.id;
      chain(committed, "child", [id]);
      assert.deepEqual(node(committed, id), {
        ...node(winner.local, id),
        text: winner.command.text,
      });
      const blocked = loser.reopen();
      assert.deepEqual(await blocked.send(), { state: "blocked" });
      assert.deepEqual(blocked.local(), loser.local);
      assert.equal(blocked.list().length, 3);
      blocked.close();

      // Same physical ID, creation stamp, text and predecessor, different life.
      await live("DELETE", { ids: [id] });
      await live("POST", { nodes: [node(committed, id)] });
      const replacement = await read();
      assert.deepEqual(node(replacement, id), node(committed, id));
      assert.equal(replacement.seq, committed.seq + 2);
      const retry = winner.reopen();
      assert.deepEqual(await retry.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.deepEqual(retry.local(), winner.local);
      assert.equal(retry.list().length, 2);
      retry.close();
      assert.deepEqual(await read(), replacement);
    }),
  60000,
);

test(
  "Quick add: lost commit replay cannot release typing after a peer edits the new row",
  () =>
    isolated(async ({ a, base, open, read, patch }) => {
      const id = crypto.randomUUID();
      const add = {
        kind: "insert",
        id,
        parentId: "left",
        createdAt: Date.now(),
        text: "initial",
      } as const;
      const writes: string[] = [];
      const track: Transport = async (url, init) => {
        const response = await a(url, init);
        if (init.method !== "GET") {
          assert(isString(init.body));
          writes.push(init.body);
          if (writes.length === 1) throw new Error("lost committed insert");
        }
        return response;
      };
      const first = open(track);
      const malformed = base.nodes.map((n) =>
        n.id === "next" ? { ...n, prevSiblingId: "first" } : n,
      );
      assert.throws(() =>
        first.append(
          { ...base, nodes: malformed },
          "A",
          text("child", "prefix"),
          add,
        ),
      );
      assert.deepEqual(first.list(), []);
      const local = first.append(base, "A", add, text(id, "mine"));
      assert.deepEqual(await first.send(), { state: "pending" });
      first.close();
      const committed = await read();
      chain(committed, "left", ["first", "2", "next", id]);
      assert.equal(node(committed, id).text, "initial");
      await patch(id, { text: "peer" });
      const peer = await read();
      const retry = open(track);
      assert.equal(retry.list()[0]?.wire, writes[0]);
      assert.deepEqual(await retry.send(), {
        state: "draft",
        reason: "committed-review",
        ack: committed.seq,
      });
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.deepEqual(retry.local(), local);
      assert.equal(retry.list().length, 2);
      retry.close();
      assert.equal(writes.length, 2);
      assert.equal(writes[0], writes[1]);
      assert.equal(node(peer, id).text, "peer");
      assert.deepEqual(await read(), peer);
    }),
  60000,
);

test(
  "multiple Quick adds: a peer takes the nested UUID between inserts; no upsert or dependent typing",
  () =>
    isolated(async ({ a, base, open, read, live }) => {
      const parent = {
        kind: "insert",
        id: crypto.randomUUID(),
        parentId: "left",
        text: "parent",
        createdAt: Date.now(),
      } as const;
      const nested = {
        ...parent,
        id: crypto.randomUUID(),
        parentId: parent.id,
        text: "mine",
      };
      const writes: string[] = [];
      const track: Transport = async (url, init) => {
        if (init.method !== "GET") {
          assert(isString(init.body));
          writes.push(init.body);
        }
        return a(url, init);
      };
      const box = open(track);
      const local = box.append(
        base,
        "A",
        parent,
        text(parent.id, "renamed"),
        nested,
        text(nested.id, "never"),
      );
      assert.equal((await box.send()).state, "saved");
      assert.equal((await box.send()).state, "saved");
      assert.throws(() => box.append(local, "A", text("2", "not in journal")));
      box.close();
      const prefix = await read();
      assert.equal(prefix.seq, base.seq + 2);
      chain(prefix, "left", ["first", "2", "next", parent.id]);
      assert.equal(node(prefix, parent.id).text, "renamed");
      await live("POST", {
        nodes: [{ ...node(local, nested.id), text: "peer" }],
      });
      const peer = await read();
      chain(peer, parent.id, [nested.id]);
      const retry = open(track);
      assert.deepEqual(await retry.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.equal(retry.list().length, 2);
      assert.deepEqual(retry.local(), local);
      retry.close();
      assert.equal(writes.length, 3);
      assert.equal(JSON.parse(writes[2] ?? "").baseSeq, prefix.seq);
      assert.equal(node(peer, nested.id).text, "peer");
      assert.deepEqual(await read(), peer);
    }),
  60000,
);

test(
  "multiple Quick adds: forged SQLite suffixes block the prefix; a peer after a lost text reply blocks the next insert",
  () =>
    isolated(async ({ a, account, path, base, read, patch }) => {
      const first = {
        kind: "insert",
        id: crypto.randomUUID(),
        parentId: "left",
        text: "first",
        createdAt: Date.now(),
      } as const;
      const second = { ...first, id: crypto.randomUUID(), text: "second" };
      const steps = [
        first,
        text(first.id, "typed"),
        second,
        text(second.id, "unsent"),
      ];
      const writes: string[] = [];
      const track: Transport = async (url, init) => {
        const response = await a(url, init);
        if (init.method !== "GET") {
          assert(isString(init.body));
          writes.push(init.body);
          if (writes.length === 2) throw new Error("Lost PATCH reply");
        }
        return response;
      };
      for (const [i, sql] of [
        "UPDATE intents SET body=json_set(body,'$.storedText.changes.text','forged') WHERE position=4",
        "UPDATE intents SET position=5 WHERE position=2",
        "DELETE FROM intents WHERE position=3",
        "UPDATE intents SET wire='{}' WHERE position=3",
      ].entries()) {
        const db = path + i;
        const stage = openOutbox(db, account, track);
        stage.append(base, "A", ...steps);
        stage.close();
        const disk = new Database(db);
        disk.run(sql);
        disk.close();
        const forged = openOutbox(db, account, track);
        assert.deepEqual(await forged.send(), {
          state: "draft",
          reason: "stale",
        });
        assert.deepEqual(await forged.send(), { state: "blocked" });
        forged.close();
      }
      assert.deepEqual(writes, []);
      assert.deepEqual(await read(), base);

      const box = openOutbox(path, account, track);
      const local = box.append(base, "A", ...steps);
      assert.equal((await box.send()).state, "saved");
      assert.deepEqual(await box.send(), { state: "pending" });
      box.close();
      const prefix = await read();
      assert.equal(node(prefix, first.id).text, "typed");
      assert.equal(prefix.seq, base.seq + 2);
      await patch("tail", { text: "peer elsewhere" });
      const peer = await read();
      const retry = openOutbox(path, account, track);
      assert.deepEqual(await retry.send(), {
        state: "draft",
        reason: "committed-review",
        ack: prefix.seq,
      });
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.equal(retry.list().length, 3);
      assert.deepEqual(retry.local(), local);
      retry.close();
      assert.equal(writes.length, 3);
      assert.equal(writes[1], writes[2]);
      chain(peer, "left", ["first", "2", "next", first.id]);
      assert.deepEqual(await read(), peer);
    }),
  60000,
);

const liftTwo = { kind: "outdent", id: "2" } as const;
test(
  "middle lift rejects tail-only and damaged lists; wrong account fences the entire admitted branch",
  () =>
    isolated(async ({ a, base, open, read }) => {
      let posts = 0;
      const box = open(async (url, init) => {
        const headers = new Headers(init.headers);
        headers.set("x-dotflowy-expected-account", crypto.randomUUID());
        posts++;
        return a(url, { ...init, headers });
      });
      // Without the last top-level mirror, lifting tail would be indistinguishable
      // from an append. Blood permits this; the explicit middle contract does not.
      const tailOnly = {
        ...base,
        nodes: base.nodes.filter((n) => n.id !== "alias"),
      };
      const tail = { kind: "outdent", id: "tail" } as const;
      assert(blood(tailOnly.nodes, tail));
      assert.throws(
        () => box.append(tailOnly, "A", text("first", "no prefix"), tail),
        /middle outdent/,
      );
      for (const nodes of [
        base.nodes.map((n) =>
          n.id === "next" ? { ...n, prevSiblingId: "first" } : n,
        ),
        base.nodes.map((n) =>
          n.id === "right" ? { ...n, prevSiblingId: null } : n,
        ),
        base.nodes.map((n) => (n.id === "child" ? { ...n, locked: true } : n)),
        base.nodes.map((n) =>
          n.id === "child" ? { ...n, mirrorOf: "tail" } : n,
        ),
      ])
        assert.throws(() => box.append({ ...base, nodes }, "A", liftTwo));
      assert.deepEqual(box.list(), []);
      assert.equal(box.local(), null);
      const local = box.append(base, "A", liftTwo, text("2", "not sent"));
      assert.deepEqual(await box.send(), {
        state: "draft",
        reason: "stale",
        status: 412,
      });
      assert.equal(posts, 1);
      box.close();
      const retry = open();
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.deepEqual(retry.local(), local);
      retry.close();
      assert.deepEqual(await read(), base);
    }),
  60000,
);

test(
  "mixed lift freezes the confirmed prefix; a late sender cannot steal the suffix",
  () =>
    isolated(async ({ a, open, base, read }) => {
      const first = open();
      // Change the source list, then stamp the row the live batch will lift.
      const book = first.append(
        base,
        "A",
        move("tail", "left"),
        text("2", "before"),
        liftTwo,
        text("2", "after"),
      );
      chain(book, null, ["left", "2", "right", "alias"]);
      chain(book, "left", ["first", "next", "tail"]);
      assert.equal((await first.send()).state, "saved");
      assert.equal((await first.send()).state, "saved");
      const prefix = await read();
      assert.equal(prefix.seq, base.seq + 2);
      const liftId = first.list()[0]?.edit.receipt.id;
      first.close();
      const writes: string[] = [];
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const tracking =
        (hold: boolean): Transport =>
        async (url, init) => {
          const reply = await a(url, init);
          if (init.method === "POST") {
            assert(isString(init.body));
            writes.push(init.body);
            if (hold) {
              started.resolve();
              await release.promise;
            }
          }
          return reply;
        };
      const slow = open(tracking(true));
      const delayed = slow.send();
      await started.promise;
      const fast = open(tracking(false));
      try {
        assert.deepEqual(await slow.send(), { state: "busy" });
        assert.equal(fast.list()[0]?.wire, writes[0]);
        assert.deepEqual(await fast.send(), {
          state: "saved",
          ack: prefix.seq + 1,
          seen: prefix.seq + 1,
        });
        const committed = await read();
        assert.equal(committed.seq, prefix.seq + 1);
        chain(committed, null, ["left", "2", "right", "alias"]);
        chain(committed, "left", ["first", "next", "tail"]);
        chain(committed, "2", ["child"]);
        const ops = [
          { ...node(prefix, "2"), parentId: null, prevSiblingId: "left" },
          { ...node(prefix, "next"), prevSiblingId: "first" },
          { ...node(prefix, "right"), prevSiblingId: "2" },
        ].map((value) => ({ op: "update", value }));
        assert.equal(writes.length, 2);
        assert.equal(writes[0], writes[1]);
        assert.deepEqual(JSON.parse(writes[0] ?? ""), {
          ops,
          baseSeq: prefix.seq,
          batchId: liftId,
        });
        for (const { value } of ops)
          assert.deepEqual(node(committed, value.id), value);
        assert.equal((await fast.send()).state, "saved");
        release.resolve();
        assert.deepEqual(await delayed, { state: "obsolete" });
        assert.equal(fast.local(), null);
        assert.equal(node(await read(), "2").text, "after");
      } finally {
        release.resolve();
        await delayed;
        slow.close();
        fast.close();
      }
    }),
  60000,
);

test(
  "a peer frame covered by the prefix read cannot authorize an exact lift",
  () =>
    isolated(async ({ a, base, open, read, patch }) => {
      const methods: string[] = [];
      const box = open(async (path, init) => {
        const reply = await a(path, init);
        if (init.method === "PATCH") await patch("tail", { text: "peer" });
        methods.push(init.method ?? "");
        return reply;
      });
      const local = box.append(
        base,
        "A",
        text("2", "prefix"),
        liftTwo,
        text("2", "unsent"),
      );
      assert.deepEqual(await box.send(), {
        state: "saved",
        ack: base.seq + 1,
        seen: base.seq + 2,
      });
      assert.deepEqual(await box.send(), { state: "draft", reason: "stale" });
      assert.deepEqual(methods, ["PATCH", "GET"]);
      box.close();
      const retry = open();
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.deepEqual(retry.local(), local);
      assert.deepEqual(
        retry.list().map((r) => [r.conflict, r.wire]),
        [
          ["stale", null],
          [null, null],
        ],
      );
      retry.close();
      const remote = await read();
      assert.equal(remote.seq, base.seq + 2);
      assert.equal(node(remote, "2").text, "prefix");
      assert.equal(node(remote, "tail").text, "peer");
      chain(remote, "left", ["first", "2", "next"]);
    }),
  60000,
);

test(
  "a peer after a lost lift reply blocks the dependent text and preserves the peer order",
  () =>
    isolated(async ({ a, base, open, read, live }) => {
      const requests: string[] = [];
      const track: Transport = async (path, init) => {
        const reply = await a(path, init);
        if (init.method === "POST") {
          assert(isString(init.body));
          requests.push(init.body);
          if (requests.length === 1) throw new Error("lost after commit");
          if (requests.length === 2) return new Response("{");
        }
        if (init.method === "GET" && requests.length === 3)
          return Response.json(base);
        return reply;
      };
      const box = open(track);
      const local = box.append(base, "A", liftTwo, text("2", "unsent"));
      assert.deepEqual(await box.send(), { state: "pending" });
      const frozen = box.list();
      assert.equal(frozen[0]?.wire, requests[0]);
      box.close();
      const saved = await read();
      chain(saved, null, ["left", "2", "right", "alias"]);
      const uncertain = open(track);
      assert.deepEqual(await uncertain.send(), { state: "pending" });
      assert.deepEqual(await uncertain.send(), {
        state: "pending",
        ack: saved.seq,
      });
      assert.deepEqual(uncertain.list(), frozen);
      uncertain.close();
      assert.deepEqual(await read(), saved);
      await live("POST", {
        nodes: [
          { ...node(saved, "right"), prevSiblingId: "left" },
          { ...node(saved, "2"), prevSiblingId: "right" },
          { ...node(saved, "alias"), prevSiblingId: "2" },
        ],
      });
      const peer = await read();
      chain(peer, null, ["left", "right", "2", "alias"]);
      const retry = open(track);
      assert.deepEqual(retry.list(), frozen);
      assert.deepEqual(await retry.send(), {
        state: "draft",
        reason: "committed-review",
        ack: saved.seq,
      });
      assert.deepEqual(await retry.send(), { state: "blocked" });
      assert.equal(requests.length, 4);
      assert.equal(new Set(requests).size, 1);
      assert.deepEqual(retry.local(), local);
      retry.close();
      assert.deepEqual(await read(), peer);
    }),
  60000,
);

test(
  "PATCH → POST → PATCH survives two lost replies and SIGKILL without overwriting a peer",
  () =>
    isolated(async ({ a, account, path, base, read, open, live, patch }) => {
      const writes: unknown[] = [];
      let fault: "lost" | "lag" | undefined = "lost";
      const transport: Transport = async (url, init) => {
        if (init.method !== "GET") writes.push([init.method, init.body]);
        const reply = await a(url, init);
        if (fault === "lost") throw new Error("reply lost after dispatch");
        if (fault === "lag" && init.method === "GET")
          return Response.json(base);
        return reply;
      };
      const box = open(transport);
      const first = box.append(base, "A", text("2", "2 α"));
      assert.deepEqual(first.nodes, editor()(base.nodes, "2", " α"));
      const tail = box.append(
        first,
        "A",
        move("2", "right"),
        text("2", "⚡ final"),
      );
      const rows = box.list();
      const [p, m, q] = rows;
      assert(p && m && q);
      assert.equal(new Set(rows.map((r) => r.edit.receipt.id)).size, 3);
      for (const row of rows) {
        assert.equal(row.edit.receipt.since, base.seq);
        assert.equal(row.edit.timeline, base.timeline);
      }
      for (const [row, expectedText, value] of [
        [p, "2", "2 α"],
        [q, "2 α", "⚡ final"],
      ] as const) {
        assert("storedText" in row.edit);
        const { updatedAt } = row.edit.storedText.changes;
        assert(Number.isSafeInteger(updatedAt));
        assert.deepEqual(JSON.parse(row.body), {
          timeline: base.timeline,
          receipt: row.edit.receipt,
          clientId: "A",
          storedText: {
            id: "2",
            expectedText,
            changes: { text: value, updatedAt },
          },
        });
      }
      assert.deepEqual(JSON.parse(m.body), {
        timeline: base.timeline,
        receipt: m.edit.receipt,
        clientId: "A",
        storedAction: {
          kind: "move",
          nodeId: "2",
          fromParentId: "left",
          parentId: "right",
        },
      });
      assert.deepEqual(await box.send(), { state: "pending" });
      const typed = await read();
      assert.equal(typed.seq, base.seq + 1);
      assert.equal(node(typed, "2").text, "2 α");
      chain(typed, "left", ["first", "2", "next"]);
      fault = "lag";
      assert.deepEqual(await box.send(), { state: "pending", ack: typed.seq });
      assert.deepEqual(box.list(), rows);
      await patch("next", { text: "peer follower" });
      await live("POST", { nodes: [row("peer", "right", "tail")] });
      const before = await read();
      fault = undefined;
      assert.deepEqual(await box.send(), {
        state: "saved",
        ack: typed.seq,
        seen: before.seq,
      });
      assert.deepEqual(box.list(), rows.slice(1));
      box.close();

      // Child loads the mixed suffix from disk. No login cookie crosses IPC.
      const sent = Promise.withResolvers<unknown>();
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "interrupted.ts"),
          path,
          account,
        ],
        {
          stdin: "pipe",
          stderr: "inherit",
          ipc: (msg) => sent.resolve(msg),
          onExit: () => sent.reject(new Error("Exited before dispatch")),
        },
      );
      try {
        const msg = dispatch(await sent.promise);
        assert.equal(msg.headers["x-dotflowy-account"], account);
        assert.equal(msg.body, m.body);
        writes.push([msg.method, msg.body]);
        const reply = await a(msg.url, msg);
        assert.equal(reply.status, 200);
        assert.deepEqual(await reply.json(), { seq: before.seq + 1 });
      } finally {
        child.kill("SIGKILL");
        await child.exited;
      }
      assert.equal(child.signalCode, "SIGKILL");
      const moved = await read();
      assert.equal(moved.seq, before.seq + 1);
      chain(moved, "right", ["tail", "peer", "2"]);
      assert.equal(node(moved, "2").text, "2 α");
      await live("POST", { nodes: [row("later", "right", "2")] });
      const later = await read();
      const restart = open(transport);
      assert.deepEqual(restart.list(), rows.slice(1));
      assert.deepEqual(restart.local(), tail);
      assert.deepEqual(await restart.send(), {
        state: "saved",
        ack: moved.seq,
        seen: later.seq,
      });
      assert.deepEqual(await read(), later);
      assert.deepEqual(await restart.send(), {
        state: "saved",
        ack: later.seq + 1,
        seen: later.seq + 1,
      });
      assert.deepEqual(writes, [
        ...[p, p, p].map((r) => ["PATCH", r.body]),
        ["POST", m.body],
        ["POST", m.body],
        ["PATCH", q.body],
      ]);
      assert.equal(restart.local(), null);
      assert.deepEqual(await restart.send(), { state: "empty" });
      const final = await read();
      assert.equal(final.seq, later.seq + 1);
      assert.equal(node(final, "2").text, "⚡ final");
      assert.equal(node(final, "2").origin, "test");
      assert.equal(node(final, "2").isTask, true);
      assert.equal(node(final, "next").text, "peer follower");
      assert.deepEqual(node(final, "alias"), node(base, "alias"));
      chain(final, "left", ["first", "next"]);
      chain(final, "right", ["tail", "peer", "2", "later"]);
      chain(final, "2", ["child"]);
      blood(final.nodes);
      assert.throws(
        () => restart.append(later, "A", text("2", "stale")),
        /Stale/,
      );
      assert.throws(
        () =>
          restart.append(
            { ...final, timeline: crypto.randomUUID() },
            "A",
            move("2", null),
          ),
        /Stale/,
      );
      restart.close();
      console.log(
        `PATCH committed ${typed.seq}, replay seen ${before.seq}; SIGKILL after POST ${moved.seq}, replay seen ${later.seq}; final PATCH ${final.seq}`,
      );
    }),
  60_000,
);

test(
  "409 on a text head retains a move and unrelated edits, including one added in flight",
  () =>
    isolated(async ({ a, base, read, patch, open }) => {
      const writes: unknown[] = [];
      const refused = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const request: Transport = async (url, init) => {
        writes.push(init.body);
        const response = await a(url, init);
        refused.resolve();
        await release.promise;
        return response;
      };
      const box = open(request);
      const local = box.append(
        base,
        "A",
        text("2", "mine"),
        move("2", "right"),
      );
      await patch("2", { text: "peer" });
      const peer = await read();
      const sending = box.send();
      await refused.promise;
      assert.deepEqual(await box.send(), { state: "busy" });
      const tail = box.append(local, "A", text("next", "unrelated"));
      const bodies = box.list().map((r) => r.body);
      release.resolve();
      assert.deepEqual(await sending, {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      box.close();
      const restart = open(request);
      assert.deepEqual(restart.local(), tail);
      assert.equal(node(tail, "2").text, "mine");
      chain(tail, "right", ["tail", "2"]);
      assert.deepEqual(
        restart.list().map((r) => r.body),
        bodies,
      );
      assert.deepEqual(
        restart.list().map((r) => r.conflict),
        ["stale", null, null],
      );
      assert.deepEqual(await restart.send(), { state: "blocked" });
      assert.throws(
        () => restart.append(tail, "A", move("next", null)),
        /Blocked/,
      );
      assert.deepEqual(writes, [bodies[0]]);
      assert.deepEqual(await read(), peer);
      restart.close();
    }),
  60_000,
);

test(
  "locked move blocks a text suffix even after unlock; a retired prefix stays committed",
  () =>
    isolated(async ({ a, base, read, patch, open }) => {
      const writes: unknown[] = [];
      const request: Transport = (url, init) => {
        if (init.method !== "GET") writes.push(init.method);
        return a(url, init);
      };
      const box = open(request);
      const tail = box.append(
        base,
        "A",
        text("tail", "prefix"),
        move("2", "right"),
        text("child", "blocked"),
      );
      assert.equal((await box.send()).state, "saved");
      const suffix = box.list().map((r) => r.body);
      await patch("left", { locked: true });
      assert.deepEqual(await box.send(), {
        state: "draft",
        reason: "locked",
        status: 423,
      });
      box.close();
      await patch("left", { locked: false });
      const restart = open(request);
      assert.deepEqual(restart.local(), tail);
      assert.deepEqual(
        restart.list().map((r) => r.body),
        suffix,
      );
      assert.deepEqual(await restart.send(), { state: "blocked" });
      assert.deepEqual(writes, ["PATCH", "POST"]);
      const remote = await read();
      assert.equal(node(remote, "tail").text, "prefix");
      assert.equal(node(remote, "child").text, "child");
      chain(remote, "left", ["first", "2", "next"]);
      restart.close();
    }),
  60_000,
);

test(
  "a replayed acknowledgement cannot retire text or a placement superseded by a peer",
  () =>
    isolated(async ({ a, b, account, path, base, read, patch, open }) => {
      const lost = open(async (url, init) => {
        await a(url, init);
        return new Response("{");
      });
      const local = lost.append(
        base,
        "A",
        move("2", "right"),
        text("2", "not sent"),
      );
      assert.deepEqual(await lost.send(), { state: "pending" });
      const moved = await read();
      chain(moved, "right", ["tail", "2"]);
      lost.close();
      const peer = openOutbox(`${path}.peer`, account, b);
      peer.append(moved, "B", move("2", null));
      assert.equal((await peer.send()).state, "saved");
      peer.close();
      const restart = open();
      assert.deepEqual(await restart.send(), {
        state: "draft",
        reason: "superseded",
        ack: moved.seq,
      });
      assert.deepEqual(restart.local(), local);
      assert.deepEqual(await restart.send(), { state: "blocked" });
      restart.close();
      const current = await read();
      chain(current, null, ["left", "right", "alias", "2"]);
      assert.equal(node(current, "2").text, "2");

      const second = openOutbox(`${path}.other`, account, async (url, init) => {
        const res = await a(url, init);
        if (init.method === "PATCH") await patch("2", { text: "newer" });
        return res;
      });
      const tail = second.append(
        current,
        "C",
        text("2", "mine"),
        move("2", "right"),
      );
      assert.deepEqual(await second.send(), {
        state: "draft",
        reason: "superseded",
        ack: current.seq + 1,
      });
      assert.deepEqual(second.local(), tail);
      assert.deepEqual(await second.send(), { state: "blocked" });
      second.close();
      const final = await read();
      assert.equal(node(final, "2").text, "newer");
      assert.equal(node(final, "2").parentId, null);
      assert.equal(final.seq, current.seq + 2);
    }),
  60_000,
);

test(
  "a continuation after prefix retirement still rejects an identical replacement",
  () =>
    isolated(async ({ base, read, live, open }) => {
      const box = open();
      const tail = box.append(
        base,
        "A",
        move("2", "right"),
        text("2", "draft"),
      );
      const original = node(base, "child");
      await live("DELETE", { ids: ["child"] });
      await live("POST", { nodes: [original] });
      assert.equal((await box.send()).state, "saved");
      const moved = await read();
      assert.deepEqual(node(moved, "child"), original);
      const continued = box.append(
        tail,
        "A",
        text("child", "do not overwrite"),
        move("next", "right"),
      );
      assert.equal((await box.send()).state, "saved");
      assert.deepEqual(
        box.list().map((r) => r.edit.receipt.since),
        [base.seq, base.seq],
      );
      const before = await read();
      assert.deepEqual(await box.send(), {
        state: "draft",
        reason: "stale",
        status: 409,
      });
      assert.deepEqual(box.local(), continued);
      assert.deepEqual(await box.send(), { state: "blocked" });
      assert.deepEqual(await read(), before);
      box.close();
    }),
  60_000,
);

test(
  "atomic admission, guarded revisions and competing senders survive SQLite faults",
  () =>
    isolated(async ({ a, path, base, patch, read, open }) => {
      const box = open();
      const disk = new Database(path);
      const first = text("2", "new");
      const next = move("2", "right");
      const foreign = openOutbox(path, crypto.randomUUID(), a);
      assert.throws(() => foreign.append(base, "A", first), /Account/);
      await patch("next", { locked: true });
      const lockedFollower = await read();
      assert.throws(() => box.append(lockedFollower, "A", next), /Unsupported/);
      await patch("next", { locked: false });
      await patch("left", { locked: true });
      const locked = await read();
      assert.throws(() => box.append(locked, "A", first));
      assert.throws(() => box.append(locked, "A", next));
      await patch("left", { locked: false });
      const fresh = await read();
      for (const invalid of [
        move("2", "left"),
        move("2", "child"),
        move("2", "alias"),
        move("alias", "right"),
        text("alias", "hidden"),
        text("2", "new"),
        text("2", "\ud800"),
        text("2", "a".repeat(16385)),
        text("missing", "x"),
      ])
        assert.throws(() => box.append(fresh, "A", first, invalid));
      const mixed = {
        kind: "move",
        id: "2",
        to: "right",
        text: "lost",
      } as const;
      assert.throws(() => box.append(fresh, "A", mixed));
      disk.run(
        `CREATE TRIGGER fail BEFORE INSERT ON branches BEGIN SELECT RAISE(ABORT,'disk fault'); END`,
      );
      assert.throws(() => box.append(fresh, "A", first, next), /disk fault/);
      disk.run("DROP TRIGGER fail");
      assert.deepEqual(box.list(), []);
      assert.equal(box.local(), null);
      const one = box.append(fresh, "A", first);
      assert.throws(() => box.append(fresh, "A", next), /Stale/);
      const two = box.append(one, "A", text("2", "2"), first);
      assert.deepEqual(two.nodes, one.nodes);
      assert.throws(() => box.append(one, "A", next), /Stale/);
      assert.equal(foreign.local(), null);
      assert.deepEqual(await foreign.send(), { state: "empty" });
      foreign.close();
      assert.equal((await box.send()).state, "saved");
      assert.equal((await box.send()).state, "saved");

      const held = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const slow = open(async (url, init) => {
        const res = await a(url, init);
        if (init.method === "PATCH") {
          held.resolve();
          await release.promise;
        }
        return res;
      });
      const delayed = slow.send();
      await held.promise;
      const projected = box.append(two, "A", next);
      assert.equal((await box.send()).state, "saved");
      release.resolve();
      assert.deepEqual(await delayed, { state: "obsolete" });
      slow.close();
      const remaining = box.list();
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0]?.edit.receipt.id, projected.revision);
      const before = await read();
      const badAck = open(async (url, init) => {
        const reply = await a(url, init);
        return init.method === "POST"
          ? Response.json({ seq: before.seq })
          : reply;
      });
      assert.deepEqual(await badAck.send(), { state: "pending" });
      badAck.close();
      disk.run(`CREATE TRIGGER retire BEFORE UPDATE ON branches WHEN NEW.nodes IS NULL
      BEGIN SELECT RAISE(ABORT,'retire fault'); END`);
      await assert.rejects(box.send(), /retire fault/);
      disk.run("DROP TRIGGER retire");
      disk.close();
      box.close();
      const committed = await read();
      assert.equal(committed.seq, before.seq + 1);
      chain(committed, "right", ["tail", "2"]);
      assert.equal(node(committed, "2").text, "new");
      const restart = open();
      assert.deepEqual(restart.local(), projected);
      assert.deepEqual(restart.list(), remaining);
      assert.deepEqual(await restart.send(), {
        state: "saved",
        ack: committed.seq,
        seen: committed.seq,
      });
      assert.equal(restart.local(), null);
      assert.deepEqual(await read(), committed);
      restart.close();
    }),
  60_000,
);
