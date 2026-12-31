import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { createNode } from "../../../src/data/tree";
import { pull, type Transport } from "../sync/client";
import { start } from "../sync/local";
import { serveLab } from "../sync/server";

const engines = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const deltas = {
  removeHome: 3,
  remove: 2,
  removeStale: 3,
  mirror: 4,
  mirrorUndo: 1,
  mirrorConflict: 1,
  mirrorAbsent: 1,
  mirrorMissingParent: 1,
  bounded: 7,
  idle: 3,
  watch: 2,
  textEarlier: 3,
  textShared: 2,
  peerDeletion: 2,
  mixed: 7,
  split: 5,
  position: 1,
  rival: 2,
  swaps: 5,
  gap: 3,
  locate: 2,
  completion: 7,
  conflict: 2,
  consecutive: 10,
  salvage: 2,
  history: 3,
  insert: 3,
  collision: 1,
  stale: 0,
  frozen: 1,
};
const counted = (name: string): name is keyof typeof deltas => name in deltas;
const journeys = process.argv.includes("--peer-deletion")
  ? ["peerDeletion"]
  : process.argv.includes("--peer-removal")
    ? ["peerRemoval"]
    : process.argv.includes("--remove")
      ? Object.keys(deltas).filter((name) => name.startsWith("remove"))
      : process.argv.includes("--mirror")
        ? Object.keys(deltas).filter((name) => name.startsWith("mirror"))
        : process.argv.includes("--watch")
          ? ["bounded", "idle", "watch"]
          : process.argv.includes("--mixed")
            ? ["mixed"]
            : process.argv.includes("--split")
              ? ["split"]
              : process.argv.includes("--text-conflict")
                ? ["textEarlier", "textShared"]
                : process.argv.includes("--position")
                  ? ["gap", "position", "rival", "swaps"]
                  : process.argv.includes("--locate")
                    ? ["locate"]
                    : process.argv.includes("--completion")
                      ? ["completion", "conflict"]
                      : process.argv.includes("--multi")
                        ? ["consecutive"]
                        : process.argv.includes("--salvage")
                          ? ["salvage"]
                          : process.argv.includes("--recovery")
                            ? ["insert", "salvage", "locate", "frozen"]
                            : process.argv.includes("--regression")
                              ? ["ordered", "displaced", "picker"]
                              : Object.keys(deltas);
for (const engine of engines.length ? engines : ["chromium", "webkit"])
  for (const journey of journeys) {
    const dir = await mkdtemp(join(import.meta.dir, "fixture-"));
    try {
      const worker = await start(dir);
      try {
        const peer = await worker.login();
        const deleter =
          journey === "peerDeletion" ? await worker.login() : null;
        const successful: string[] = [];
        const statuses: number[] = [];
        let seeded = false;
        let dropped: string | undefined;
        let deleted = false,
          deleteError: unknown;
        const race = journey === "peerRemoval";
        const retry =
          journey === "remove"
            ? 1
            : journey === "mirror" || race
              ? 2
              : journey === "consecutive"
                ? 5
                : journey === "position"
                  ? 1
                  : journey === "completion" || journey === "mixed"
                    ? 4
                    : journey === "split"
                      ? 3
                      : 0;
        const observe =
          (send: Transport): Transport =>
          async (path, init) => {
            const reply = await send(path, init);
            if (seeded && isString(init.body)) statuses.push(reply.status);
            if (seeded && reply.ok && isString(init.body)) {
              successful.push(init.body);
              if (successful.length === retry) {
                dropped = init.body;
                throw Error("Lost reply after commit");
              }
            }
            return reply;
          };
        async function delete01() {
          if (deleted) return;
          try {
            assert(deleter);
            const beforeDelete = await pull(deleter, worker.account);
            const row = beforeDelete.nodes.find((row) => row.id === "01");
            assert(row, "Expected 01 before peer deletion");
            assert.equal(row.text, "Meet at dawn ||secret A||");
            const body = JSON.stringify({ ids: ["01"] });
            const response = await deleter("/api/nodes", {
              method: "DELETE",
              headers: {
                "x-dotflowy-expected-account": worker.account,
                "x-dotflowy-timeline": beforeDelete.timeline,
                "x-dotflowy-numbered": "true",
              },
              body,
            });
            assert.equal(response.status, 200);
            statuses.push(response.status);
            successful.push(body);
            deleted = true;
          } catch (error) {
            deleteError = error;
            throw error;
          }
        }
        const web = observe(await worker.login());
        const ios: Transport = async (path, init) => {
          // The browser's first peer read after the reload triggers another
          // login's direct throwaway-Worker DELETE before returning its snapshot.
          if (
            journey === "peerDeletion" &&
            !deleted &&
            successful.length >= 1 &&
            path === "/api/nodes" &&
            (!init.method || init.method === "GET")
          )
            await delete01();
          return observe(peer)(path, init);
        };
        const open = () => serveLab(dir, worker.account, ios, web, 0);
        let app = await open();
        seeded = true;
        // Keep browser storage at the same origin while replacing the adapter.
        // Restart after both the ambiguous prefix and the lost final response.
        let restarts = 0,
          opened = 0;
        const relay = [
          "remove",
          "mirror",
          "watch",
          "mixed",
          "split",
          "completion",
          "position",
          "peerRemoval",
        ].includes(journey)
          ? Bun.serve({
              hostname: "127.0.0.1",
              port: 0,
              development: false,
              async fetch(req, server) {
                const url = new URL(req.url);
                if (
                  url.host !== `127.0.0.1:${server.port}` ||
                  (req.headers.has("origin") &&
                    req.headers.get("origin") !== url.origin)
                )
                  return new Response(null, { status: 403 });
                const headers = new Headers(req.headers);
                headers.delete("host");
                headers.delete("content-length");
                headers.set("origin", app.origin);
                const body =
                  req.method === "POST" ? await req.text() : undefined;
                const result = await fetch(app.origin + url.pathname, {
                  method: req.method,
                  headers,
                  body,
                  redirect: "error",
                });
                const input = body && JSON.parse(body);
                // Lose unsubmitted tickets after the first read-only comparison.
                if (
                  journey === "watch" &&
                  input?.client === "web" &&
                  input.action === "open" &&
                  ++opened === 2
                ) {
                  await app.close();
                  app = await open();
                  restarts++;
                } else if (
                  input?.client === "web" &&
                  input.commands &&
                  restarts < 2
                ) {
                  const state = await result.clone().json();
                  assert.equal(
                    state.state,
                    restarts === 0 || race ? "error" : "ready",
                  );
                  await app.close();
                  app = await open();
                  restarts++;
                }
                return result;
              },
            })
          : null;
        try {
          const middleId = crypto.randomUUID();
          if (journey === "remove" || journey === "removeStale") {
            const { timeline } = await pull(peer, worker.account),
              mirrorOf = "n_ab_12";
            const added = await peer("/api/nodes", {
              method: "POST",
              headers: {
                "x-dotflowy-expected-account": worker.account,
                "x-dotflowy-timeline": timeline,
                "x-dotflowy-numbered": "true",
              },
              body: JSON.stringify({
                nodes: [
                  createNode({
                    id: "tail",
                    prevSiblingId: "next",
                    mirrorOf,
                    text: "tail fallback",
                  }),
                  createNode({
                    id: "next",
                    prevSiblingId: middleId,
                    text: "Night hike",
                    updatedAt: 54321,
                  }),
                  createNode({
                    id: "anchor",
                    prevSiblingId: "field",
                    text: "Packing ||secret||",
                  }),
                  createNode({
                    id: middleId,
                    prevSiblingId: "anchor",
                    mirrorOf,
                    text: "middle fallback",
                  }),
                  createNode({
                    id: "linked",
                    parentId: "anchor",
                    mirrorOf,
                    text: "[[old]]",
                  }),
                  createNode({
                    id: "nested",
                    parentId: "anchor",
                    prevSiblingId: "linked",
                    mirrorOf,
                    text: "nested fallback",
                  }),
                ],
              }),
            });
            assert.equal(added.status, 200);
          }
          successful.length = 0;
          const before = await pull(peer, worker.account);
          const test = Bun.spawn(
            [
              "node",
              join(import.meta.dir, "browser.cjs"),
              relay?.url.origin ?? app.origin,
              engine,
              journey,
              ...(process.argv.includes("--capture") ? ["--capture"] : []),
            ],
            {
              stdout: "inherit",
              stderr: "inherit",
              env: { ...process.env, LAB_PROFILE: join(dir, "profile") },
            },
          );
          if (await test.exited) throw deleteError ?? Error(`${engine} failed`);
          if (relay) assert.equal(restarts, journey === "watch" ? 1 : 2);
          const after = await pull(peer, worker.account);
          assert.equal(after.timeline, before.timeline);
          if (journey === "remove" || journey === "removeHome")
            assert.deepEqual(statuses, [200, 200, 200]);
          if (journey === "removeStale")
            assert.deepEqual(statuses, [200, 409, 200, 200]);
          if (journey === "peerDeletion")
            assert.deepEqual(statuses, [200, 200]);
          if (race) {
            assert.equal(after.seq, before.seq + 3);
            assert.deepEqual(statuses, [200, 200, 200, 200]);
            assert.equal(successful[3], dropped);
            const mirror = JSON.parse(successful[1]!).ops[0].value;
            assert.equal(mirror.mirrorOf, "10");
            assert.deepEqual(JSON.parse(successful[2]!).ops, [
              { op: "delete", key: mirror.id },
            ]);
            const expected = before.nodes.map((n) =>
              n.id === "01"
                ? { ...n, prevSiblingId: null }
                : n.id === "10"
                  ? { ...n, prevSiblingId: "01" }
                  : n,
            );
            assert.deepEqual(
              new Map(after.nodes.map((n) => [n.id, n])),
              new Map(expected.map((n) => [n.id, n])),
            );
          }
          if (counted(journey)) {
            assert.equal(after.seq - before.seq, deltas[journey]);
            if (retry) {
              assert(dropped);
              assert.equal(successful[retry], dropped);
              successful.splice(retry, 1); // Receipt replay produced no new frame.
            }
            // Cross-check every final field including the laboratory's own PATCH
            // timestamps, in addition to the browser's independent fixture oracle.
            assert.equal(successful.length, after.seq - before.seq);
            const rows = new Map(before.nodes.map((row) => [row.id, row]));
            const batches = new Set();
            let addedId: string | undefined;
            for (const [index, body] of successful.entries()) {
              const { ops, storedText, baseSeq, batchId, clientId } =
                JSON.parse(body);
              if (journey === "peerDeletion" && index === 1) {
                assert.deepEqual(JSON.parse(body), { ids: ["01"] });
                rows.delete("01");
                continue;
              }
              if (ops) {
                if (
                  journey === "remove" ||
                  (journey === "removeHome" && index > 0) ||
                  (journey === "removeStale" && index === 1)
                ) {
                  const id: string =
                    journey === "removeHome"
                      ? index === 1
                        ? JSON.parse(successful[0]!).ops[0].value.id
                        : "alias"
                      : journey === "removeStale" || index === 0
                        ? middleId
                        : "nested";
                  const next: (typeof before.nodes)[number] | null =
                    id === middleId
                      ? { ...rows.get("next")!, prevSiblingId: "anchor" }
                      : id === "alias"
                        ? { ...rows.get("archive")!, prevSiblingId: "n_ab_12" }
                        : null;
                  assert(batchId && !batches.has(batchId));
                  batches.add(batchId);
                  assert.deepEqual(JSON.parse(body), {
                    baseSeq: before.seq + index,
                    batchId,
                    ops: [
                      ...(next ? [{ op: "update", value: next }] : []),
                      { op: "delete", key: id },
                    ],
                  });
                  rows.delete(id);
                  if (next) rows.set(next.id, next);
                  continue;
                }
                if (journey === "split" && (index === 1 || index === 2)) {
                  assert.equal(clientId, undefined);
                  assert.equal(baseSeq, before.seq + index);
                  assert(batchId && !batches.has(batchId));
                  batches.add(batchId);
                  const source = rows.get(addedId!);
                  const follower = rows.get("01");
                  assert(source && follower);
                  if (index === 1) {
                    // The Quick add moves before 01, which becomes its follower.
                    assert.equal(ops[0].op, "update");
                    assert.equal(addedId, [...rows.keys()].at(-1));
                    assert.equal(source.text, "Trail map north");
                    assert.equal(source.prevSiblingId, "01");
                    assert(
                      ![...rows.values()].some(
                        (row) => row.prevSiblingId === addedId,
                      ),
                    );
                    assert.deepEqual(ops, [
                      {
                        op: "update",
                        value: {
                          ...source,
                          prevSiblingId: follower.prevSiblingId,
                        },
                      },
                      {
                        op: "update",
                        value: { ...follower, prevSiblingId: addedId },
                      },
                    ]);
                  } else {
                    // The split inserts the right half, relinks 01 and cuts the source.
                    assert.equal(ops.length, 3);
                    assert.equal(ops[0].op, "insert");
                    const half = ops[0].value;
                    assert.equal(source.prevSiblingId, "10");
                    assert.equal(follower.prevSiblingId, addedId);
                    assert.equal(source.text, "Trail map north");
                    assert(!rows.has(half.id));
                    assert.equal(half.updatedAt, half.createdAt);
                    assert(Number.isSafeInteger(half.createdAt));
                    assert(half.createdAt > 0);
                    assert.equal(half.text, "p north");
                    assert.equal(half.parentId, source.parentId);
                    assert.equal(half.prevSiblingId, source.id);
                    assert.deepEqual(
                      {
                        ...half,
                        id: addedId,
                        prevSiblingId: addedId,
                        createdAt: 0,
                        updatedAt: 0,
                      },
                      {
                        ...source,
                        id: addedId,
                        prevSiblingId: addedId,
                        text: half.text,
                        createdAt: 0,
                        updatedAt: 0,
                      },
                    );
                    assert.deepEqual(ops.slice(1), [
                      {
                        op: "update",
                        value: { ...follower, prevSiblingId: half.id },
                      },
                      { op: "update", value: { ...source, text: "Trail ma" } },
                    ]);
                  }
                  for (const op of ops) rows.set(op.value.id, op.value);
                  continue;
                }
                const mixedSwap: boolean =
                  journey === "mixed" && [0, 3, 6].includes(index);
                if (
                  mixedSwap ||
                  (["position", "rival", "swaps", "gap"].includes(journey) &&
                    ops[0].op === "update")
                ) {
                  assert.equal(clientId, undefined);
                  assert.equal(baseSeq, before.seq + index);
                  assert(batchId && !batches.has(batchId));
                  batches.add(batchId);
                  const liftAdded: boolean =
                    (mixedSwap && index !== 0) ||
                    (journey === "gap" && index === 2);
                  const firstIsTen = rows.get("10")?.prevSiblingId === null;
                  const source: string = liftAdded
                    ? [...rows.keys()].at(-1)!
                    : firstIsTen
                      ? "01"
                      : "10";
                  const anchor: string = liftAdded
                    ? index === 6
                      ? "01"
                      : "10"
                    : firstIsTen
                      ? "10"
                      : "01";
                  const moving = rows.get(source),
                    target = rows.get(anchor);
                  assert(moving && target);
                  assert.equal(moving.prevSiblingId, anchor);
                  const follower = [...rows.values()].find(
                    (row) => row.prevSiblingId === source,
                  );
                  assert.deepEqual(ops, [
                    {
                      op: "update",
                      value: { ...moving, prevSiblingId: target.prevSiblingId },
                    },
                    ...(follower
                      ? [
                          {
                            op: "update",
                            value: { ...follower, prevSiblingId: anchor },
                          },
                        ]
                      : []),
                    {
                      op: "update",
                      value: { ...target, prevSiblingId: source },
                    },
                  ]);
                  for (const op of ops) rows.set(op.value.id, op.value);
                  continue;
                }
                assert.equal(ops.length, 1);
                const row = ops[0].value;
                if (ops[0].op === "update") {
                  assert.equal(clientId, undefined);
                  assert.equal(baseSeq, before.seq + index);
                  assert(batchId && !batches.has(batchId));
                  batches.add(batchId);
                  const prior = rows.get(row.id);
                  assert(prior);
                  assert.deepEqual(row, {
                    ...prior,
                    completed: !prior.completed,
                  });
                } else {
                  assert.equal(ops[0].op, "insert");
                  assert(!rows.has(row.id));
                  if (row.mirrorOf !== null) {
                    assert.equal(clientId, undefined);
                    assert.equal(baseSeq, before.seq + index);
                    assert(batchId && !batches.has(batchId));
                    batches.add(batchId);
                    assert.equal(row.text, rows.get(row.mirrorOf)?.text);
                  }
                  if (journey === "split" && index === 0) {
                    assert.equal(clientId, undefined);
                    assert.equal(baseSeq, before.seq + index);
                    assert(batchId && !batches.has(batchId));
                    batches.add(batchId);
                    assert.equal(row.text, "Trail map north");
                    assert.equal(row.parentId, "n_ab_12");
                    assert.equal(row.prevSiblingId, "01");
                  }
                }
                rows.set(row.id, row);
                if (journey === "split" && index === 0) addedId = row.id;
              } else {
                const { id, expectedText, changes } = storedText;
                const current = rows.get(id);
                assert(current);
                assert.equal(current.text, expectedText);
                assert.equal(current.mirrorOf, null);
                if (journey === "peerDeletion")
                  assert.equal(changes.text, "Meet at dawn ||secret A||");
                if (journey === "split") {
                  assert.equal(expectedText, "p north");
                  assert.deepEqual(Object.keys(changes).sort(), [
                    "text",
                    "updatedAt",
                  ]);
                  assert.equal(changes.text, "p north ridge");
                }
                rows.set(id, { ...current, ...changes });
              }
            }
            assert.deepEqual(
              new Map(after.nodes.map((row) => [row.id, row])),
              rows,
            );
          }
          if (journey === "peerDeletion") {
            assert(deleted);
            assert(
              !after.nodes.some(
                (row) =>
                  row.id === "01" ||
                  row.text.includes("Private plan") ||
                  row.text.includes("secret C"),
              ),
            );
            assert(!successful.join("\n").includes("Private plan"));
            assert(!successful.join("\n").includes("secret C"));
          }
          console.log(
            engine,
            journey,
            "Worker seq",
            before.seq,
            "→",
            after.seq,
            "rows",
            after.nodes.length,
          );
        } finally {
          await relay?.stop(true);
          await app.close();
        }
      } finally {
        await worker.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
