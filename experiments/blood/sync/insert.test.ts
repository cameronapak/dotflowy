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

const strict = { onExcessProperty: "error" } as const;
const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("ready"),
    base: Schema.NonEmptyString,
    nodes: Schema.Array(NodeSchema),
  }),
  strict,
);
const pending = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    message: Schema.NonEmptyString,
  }),
  strict,
);
const blocked = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    code: Schema.Literal("reopen"),
    message: Schema.NonEmptyString,
  }),
  strict,
);
const byId = (rows: readonly Node[]) =>
  new Map(rows.map((row) => [row.id, row]));

test("/lab mirrors freeze the source at insertion, survive a lost reply and stop on a competing frame", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "mirror-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: { method: string; body: string; status: number }[] = [];
      let lose = false;
      const track: Transport = async (url, init) => {
        const res = await ios(url, init);
        if (init.method && init.method !== "GET") {
          assert(isString(init.body));
          writes.push({
            method: init.method,
            body: init.body,
            status: res.status,
          });
          if (lose && init.method === "POST" && res.ok) {
            lose = false;
            throw new Error("Dropped committed mirror reply");
          }
        }
        return res;
      };
      const launch = () => serveLab(dir, worker.account, track, web);
      let app = await launch();
      try {
        const send = async (data: LabFixture, status = 200) => {
          const res = await fetch(app.origin + "/lab", {
            method: "POST",
            headers: { "X-Blood-Lab": "1", "content-type": "application/json" },
            body: JSON.stringify({ client: "ios", ...data }),
          });
          assert.equal(res.status, status);
          return res.json();
        };
        const open = async (client = "ios") =>
          ready(await send({ client, action: "open" }));
        writes.length = 0;
        const base = await read();
        const mine = await open();
        const sourceId = "10";
        const id = crypto.randomUUID();
        const parentId = "n_ab_12";
        const createdAt = Date.now();
        const original = byId(mine.nodes).get(sourceId);
        assert(original);
        const before = {
          kind: "text",
          id: sourceId,
          text: original.text + " 🌙",
        };
        const mirror = {
          kind: "mirror",
          id,
          sourceId,
          parentId,
          createdAt,
        } as const;
        const after = { ...before, text: before.text + " 🌞" };
        const instance = {
          id,
          parentId,
          prevSiblingId: "01",
          mirrorOf: sourceId,
          text: before.text,
          createdAt,
          updatedAt: createdAt,
          isTask: false,
          completed: false,
          locked: false,
          collapsed: false,
          kind: null,
          origin: null,
          bookmarkedAt: null,
        };
        const finalRows = mine.nodes.map((n) =>
          n.id === sourceId ? { ...n, text: after.text } : n,
        );
        const type = editor();
        const typed = type(mine.nodes, sourceId, " 🌙");
        assert(typed);
        const added = blood(typed, mirror);
        assert(added);
        const nodes = type(added, sourceId, " 🌞");
        assert.deepEqual(nodes, [...finalRows, instance]);
        assert(nodes);
        const batch = {
          action: "sync",
          base: mine.base,
          commands: [before, mirror, after],
          nodes,
        };
        for (const change of [
          { id: "aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa" },
          { sourceId: 10 },
          { parentId: undefined },
          { createdAt: 0 },
          { text: before.text },
        ])
          await send(
            { ...batch, commands: [before, { ...mirror, ...change }, after] },
            400,
          );
        for (const change of [
          { text: after.text },
          { text: "" },
          { mirrorOf: "01" },
          { prevSiblingId: "10" },
          { updatedAt: createdAt + 1 },
          { isTask: true },
        ])
          blocked(
            await send({
              ...batch,
              nodes: [...finalRows, { ...instance, ...change }],
            }),
          );
        // Supply the matching projection, even where a permissive planner
        // would flatten a mirror ID or allow a locked source at Home.
        for (const [source, target, tail] of [
          ["archive", null, "field"],
          ["field", null, "field"],
          ["alias", null, "field"],
          [sourceId, "alias", "01"],
          [sourceId, "archive", "locked-alias"],
          [sourceId, "field", "child-☁"],
          [sourceId, sourceId, null],
          [parentId, sourceId, null],
        ] as const) {
          const canonical = source === "alias" ? parentId : source;
          const content = byId(typed).get(canonical);
          assert(content);
          const invalid = { ...mirror, sourceId: source, parentId: target };
          const value = {
            ...instance,
            text: content.text,
            mirrorOf: canonical,
            parentId: target === "alias" ? parentId : target,
            prevSiblingId: tail,
          };
          blocked(
            await send({
              ...batch,
              commands: [before, invalid, after],
              nodes: [...finalRows, value],
            }),
          );
        }
        // Neither destination is a physical descendant. Only the second
        // insertion closes the 01 → 10 → 01 cycle through projected content.
        const cross = { ...mirror, parentId: "01" };
        const back = {
          ...mirror,
          id: crypto.randomUUID(),
          sourceId: "01",
          parentId: sourceId,
        };
        const oneWay = blood(typed, cross);
        assert(oneWay);
        assert.equal(blood(oneWay, back), null);
        const source = byId(typed).get("01");
        assert(source);
        blocked(
          await send({
            ...batch,
            commands: [before, cross, back],
            nodes: [
              ...oneWay,
              {
                ...instance,
                id: back.id,
                mirrorOf: "01",
                parentId: sourceId,
                prevSiblingId: null,
                text: source.text,
              },
            ],
          }),
        );
        blocked(
          await send({
            ...batch,
            nodes: batch.nodes.map((n) =>
              n.id === "alias" ? { ...n, text: "unrelated" } : n,
            ),
          }),
        );
        blocked(
          await send({ ...batch, commands: [before, mirror, mirror, after] }),
        );
        blocked(
          await send({
            ...batch,
            commands: [before, mirror, after, { ...after, id }],
          }),
        );
        blocked(
          await send({
            ...batch,
            commands: [
              before,
              { kind: "insert", id, parentId, createdAt, text: before.text },
              after,
            ],
          }),
        );
        pending(await send({ ...batch, commands: undefined }));
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), base);

        lose = true;
        pending(await send(batch));
        const committed = await read();
        assert.equal(committed.seq, base.seq + 2);
        assert.equal(byId(committed.nodes).get(sourceId)?.text, before.text);
        assert.deepEqual(byId(committed.nodes).get(id), instance);
        const post = writes[1];
        assert(post);
        const wire = JSON.parse(post.body);
        assert.notEqual(wire.batchId, id);
        assert.deepEqual(wire, {
          baseSeq: base.seq + 1,
          batchId: wire.batchId,
          ops: [{ op: "insert", value: instance }],
        });
        await app.close();
        app = await launch();
        blocked(
          await send({
            ...batch,
            commands: [before, { ...mirror, parentId: null }, after],
          }),
        );
        const saved = ready(await send(batch));
        assert.deepEqual(ready(await send(batch)).nodes, saved.nodes);
        assert.deepEqual(
          writes.map((w) => w.method),
          ["PATCH", "POST", "POST", "PATCH"],
        );
        assert.deepEqual(writes[2], post);
        const final = await read();
        assert.equal(final.seq, base.seq + 3);
        assert.deepEqual(final.nodes, saved.nodes);
        const last = writes[3];
        assert(last);
        const stamp = JSON.parse(last.body).storedText.changes.updatedAt;
        assert.deepEqual(
          byId(final.nodes),
          byId(
            batch.nodes.map((n) =>
              n.id === sourceId ? { ...n, updatedAt: stamp } : n,
            ),
          ),
        );
        blood(final.nodes); // live mirror reads follow the source, not the fallback
        blocked(
          await send({
            ...batch,
            base: saved.base,
            commands: [mirror],
            nodes: saved.nodes,
          }),
        );
        assert.equal(writes.length, 4);

        const peer = await open("web");
        const stale = await open();
        const home = { ...mirror, id: crypto.randomUUID(), parentId: null };
        const row = {
          ...instance,
          id: home.id,
          parentId: null,
          prevSiblingId: "field",
          text: after.text,
        };
        const suffix = { ...after, text: "must stay unsent" };
        const work = {
          action: "sync",
          base: saved.base,
          commands: [home, suffix],
          nodes: [
            ...saved.nodes.map((n) =>
              n.id === sourceId ? { ...n, text: suffix.text } : n,
            ),
            row,
          ],
        };
        lose = true;
        pending(await send(work));
        const inserted = await read();
        assert.equal(inserted.seq, final.seq + 1);
        assert.deepEqual(byId(inserted.nodes).get(home.id), row);
        const late = { ...work, base: stale.base };
        blocked(await send(late));
        blocked(await send(late));
        assert.equal(writes.length, 6);
        assert.equal(writes[5]?.status, 409);
        ready(
          await send({
            client: "web",
            action: "sync",
            base: peer.base,
            nodes: peer.nodes.map((n) =>
              n.id === "01" ? { ...n, text: "peer" } : n,
            ),
          }),
        );
        const newer = await read();
        assert.equal(newer.seq, inserted.seq + 1);
        assert.equal(byId(newer.nodes).get("01")?.text, "peer");
        assert.deepEqual(byId(newer.nodes).get(home.id), row);
        blocked(await send(work));
        blocked(await send(work));
        assert.equal(writes.length, 7);
        assert.equal(writes[6]?.status, 200);
        assert.deepEqual(writes[6], writes[4]);
        assert.deepEqual(await read(), newer);
        console.log(
          `Mirror: seq ${base.seq} → ${committed.seq} lost → ${final.seq}; Home ${inserted.seq}, stale 409, peer ${newer.seq}, duplicate 200 blocked suffix`,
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

test("/lab Quick add: full Blood projection, three lost replies, stale writer and late retry", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "insert-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(ios, worker.account);
      const writes: {
        method: string;
        status: number;
        body: string;
        headers: Headers;
      }[] = [];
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
              headers: new Headers(init.headers),
            });
            if (
              lose &&
              reply.ok &&
              lose ===
                (init.method === "POST"
                  ? "POST"
                  : JSON.parse(init.body).storedText.id)
            ) {
              lose = "";
              throw new Error("Lost after Worker commit");
            }
          }
          return reply;
        };
      const app = await serveLab(dir, worker.account, track(ios), track(web));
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
        const base = await read();
        const mine = ready(await send("web", { action: "open" }));
        const peer = ready(await send("ios", { action: "open" }));
        const id = crypto.randomUUID(),
          parentId = "n_ab_12",
          createdAt = Date.now();
        const insert = {
          kind: "insert",
          id,
          parentId,
          createdAt,
          text: '  🧭 North\n"trail"  ',
        } as const;
        const type = editor();
        const prefix = type(mine.nodes, parentId, " before");
        assert(prefix);
        const added = blood(prefix, insert);
        assert(added);
        const renamed = type(added, parentId, " after");
        assert(renamed);
        const nodes = type(renamed, id, " ◎");
        assert(nodes);
        // Expedition's physical tail is the numbered '01', not '10' and
        // not the last row of the JSON array. No other row is relinked.
        const child = {
          id,
          parentId,
          prevSiblingId: "01",
          text: insert.text,
          isTask: false,
          completed: false,
          collapsed: false,
          bookmarkedAt: null,
          locked: false,
          mirrorOf: null,
          createdAt,
          updatedAt: createdAt,
          origin: null,
          kind: null,
        };
        assert.deepEqual(added, [...prefix, child]);
        const before = {
          kind: "text",
          id: parentId,
          text: byId(prefix).get(parentId)?.text,
        };
        const after = { ...before, text: byId(renamed).get(parentId)?.text };
        const last = { kind: "text", id, text: insert.text + " ◎" };
        assert.deepEqual(nodes, [
          ...renamed.slice(0, -1),
          { ...child, text: last.text },
        ]);
        const batch = {
          action: "sync",
          base: mine.base,
          nodes,
          commands: [before, insert, after, last],
        };
        const sync = (changes: LabFixture = {}, status = 200) =>
          send("web", { ...batch, ...changes }, status);
        blocked(await send("ios", batch));
        for (const change of [
          { id: 10 },
          { id: "10" },
          { id: "aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa" },
          { id: "aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa" },
          { id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" },
          { parentId: 0 },
          { parentId: null },
          { createdAt: 0 },
          { createdAt: Number.MAX_SAFE_INTEGER + 1 },
          { createdAt: 1.5 },
          { text: "" },
          { text: "x".repeat(16385) },
          { prevSiblingId: "01" },
          { slot: 0 },
          { batchId: crypto.randomUUID() },
        ])
          pending(
            await sync(
              { commands: [before, { ...insert, ...change }, after, last] },
              400,
            ),
          );
        const extraRow = { ...child, text: last.text, extra: true };
        pending(
          await sync(
            {
              nodes: [...renamed.slice(0, -1), extraRow],
            },
            400,
          ),
        );
        pending(await sync({ timeline: base.timeline }, 400));
        const replace = (changes: Partial<Node>) => [
          ...renamed.slice(0, -1),
          { ...child, text: last.text, ...changes },
        ];
        for (const dest of [
          "missing",
          "alias",
          "locked-alias",
          "archive",
          "field",
          "child-☁",
          id,
        ]) {
          const prevSiblingId =
            dest === "archive"
              ? "locked-alias"
              : dest === "field"
                ? "child-☁"
                : null;
          blocked(
            await sync({
              commands: [before, { ...insert, parentId: dest }, after, last],
              nodes: replace({ parentId: dest, prevSiblingId }),
            }),
          );
        }
        for (const text of ["  \t\n", "bad\ud800"])
          blocked(
            await sync({
              commands: [before, { ...insert, text }, after, last],
            }),
          );
        for (const changes of [
          { id: crypto.randomUUID() },
          { parentId: "10" },
          { prevSiblingId: "10" },
          { prevSiblingId: null },
          { text: insert.text },
          { createdAt: createdAt + 1 },
          { updatedAt: createdAt + 1 },
          { isTask: true },
          { completed: true },
          { collapsed: true },
          { bookmarkedAt: 1 },
          { origin: "agent" },
          { locked: true },
          { mirrorOf: "10" },
          { kind: "numbered" } satisfies Partial<Node>,
        ])
          blocked(await sync({ nodes: replace(changes) }));
        for (const wrong of [
          nodes.slice(1),
          [...nodes, child],
          nodes.slice(0, -1),
          nodes.map((n) => (n.id === "alias" ? { ...n, text: "spoof" } : n)),
          nodes.map((n) =>
            n.id === "01"
              ? { ...n, prevSiblingId: id }
              : n.id === id
                ? { ...n, prevSiblingId: "10" }
                : n,
          ),
        ])
          blocked(await sync({ nodes: wrong }));
        for (const commands of [
          [before, last, insert, after],
          [before, insert, insert, after, last],
          [before, insert, after, last, { kind: "outdent", id: "10" }],
          [
            before,
            insert,
            after,
            last,
            { kind: "text", id: "field", text: "no" },
          ],
        ])
          blocked(await sync({ commands }));
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), base);

        lose = "POST";
        pending(await sync());
        const created = await read();
        assert.equal(created.seq, base.seq + 2);
        const normalize = (rows: readonly Node[], changed: string[]) =>
          byId(
            rows.map((n) =>
              changed.includes(n.id) ? { ...n, updatedAt: 0 } : n,
            ),
          );
        assert.deepEqual(
          normalize(created.nodes, [parentId]),
          normalize(added, [parentId]),
        );
        blocked(
          await sync({
            commands: [
              before,
              { ...insert, text: "other history" },
              after,
              last,
            ],
          }),
        );
        blocked(await sync({ nodes: added }));
        blocked(await sync({ commands: undefined }));
        assert.equal(writes.length, 2);
        // Every /lab return closes SQLite. Lose both PATCH replies, forcing
        // the child's membership fence to survive the intervening parent edit.
        lose = parentId;
        pending(await sync());
        assert.equal((await read()).seq, base.seq + 3);
        lose = id;
        pending(await sync());
        assert.equal((await read()).seq, base.seq + 4);
        const result = ready(await sync({ nodes: [...nodes].reverse() }));
        assert.deepEqual(
          writes.map((w) => [w.method, w.status]),
          ["PATCH", "POST", "POST", "PATCH", "PATCH", "PATCH", "PATCH"].map(
            (m) => [m, 200],
          ),
        );
        const [first, post, replay, parent, parentAgain, patch, patchAgain] =
          writes;
        assert(
          first &&
            post &&
            replay &&
            parent &&
            parentAgain &&
            patch &&
            patchAgain,
        );
        for (const [a, b] of [
          [post, replay],
          [parent, parentAgain],
          [patch, patchAgain],
        ] as const) {
          assert.equal(a.body, b.body);
          assert.deepEqual([...a.headers], [...b.headers]);
        }
        assert.equal(
          post.headers.get("x-dotflowy-expected-account"),
          worker.account,
        );
        assert.equal(post.headers.get("x-dotflowy-timeline"), base.timeline);
        const wire = JSON.parse(post.body);
        assert.match(wire.batchId, /^[0-9a-f-]{36}$/);
        assert.notEqual(wire.batchId, id);
        assert.deepEqual(wire, {
          ops: [{ op: "insert", value: child }],
          baseSeq: base.seq + 1,
          batchId: wire.batchId,
        });
        assert.equal(JSON.parse(first.body).receipt.since, base.seq);
        assert.equal(JSON.parse(parent.body).receipt.since, base.seq);
        assert.equal(JSON.parse(patch.body).receipt.since, created.seq);
        assert.equal(
          JSON.parse(patch.body).storedText.expectedText,
          insert.text,
        );
        const saved = await read();
        assert.equal(saved.seq, base.seq + 4);
        assert.deepEqual(result.nodes, saved.nodes);
        assert.deepEqual(
          normalize(saved.nodes, [parentId, id]),
          normalize(nodes, [parentId, id]),
        );
        assert.deepEqual(ready(await sync()).nodes, saved.nodes);
        assert.equal(writes.length, 7);

        // A stale writer must not upsert a now-existing UUID, even if it
        // claims the same physical slot and the same creation timestamp.
        const other = { ...insert, text: "not mine" };
        const old = {
          action: "sync",
          base: peer.base,
          nodes: [...peer.nodes, { ...child, text: "unsent" }],
          commands: [other, { ...last, text: "unsent" }],
        };
        blocked(await send("ios", old));
        blocked(await send("ios", old));
        assert.equal(writes.length, 8);
        assert.equal(writes.at(-1)?.status, 409);
        assert.deepEqual(await read(), saved);
        const fresh = ready(await send("ios", { action: "open" }));
        blocked(
          await send("ios", {
            ...old,
            base: fresh.base,
            nodes: fresh.nodes.map((n) =>
              n.id === id ? { ...n, text: "unsent" } : n,
            ),
          }),
        );
        assert.equal(writes.length, 8);
        const next = { ...insert, id: crypto.randomUUID(), text: "next" };
        const extra = blood(fresh.nodes, next);
        assert(extra);
        const newer = ready(
          await send("ios", {
            action: "sync",
            base: fresh.base,
            nodes: extra,
            commands: [next],
          }),
        );
        assert.equal(byId(newer.nodes).get(next.id)?.prevSiblingId, id);
        blocked(await sync());
        assert.equal(writes.length, 9);
        assert.deepEqual((await read()).nodes, newer.nodes);
        console.log(
          `Quick add: prefix ${base.seq + 1}, insert ${created.seq}, parent ${created.seq + 1}, child ${saved.seq}; 3 lost replies, byte-identical retries; stale collision 409, late retry blocked`,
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
