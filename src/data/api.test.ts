import { describe, expect, test } from "bun:test";
import { Effect } from "effect";

import type { ChangeOp } from "./realtime";

import { createWriteQueue } from "./api";
import { runPromise } from "./nodes-client-effect";
import { createNode } from "./tree";

// Pins ordered outline persistence:
// rapid batches must NOT overlap on the wire (else the DO can reorder them and
// re-tear a sibling chain), and a failed batch must not wedge the
// queue. A controllable fetch parks each request until the test resolves it, so
// we observe send order directly (the unit twin of the e2e `postDelayMs` seam).

interface Pending {
  body: string;
  headers: Headers;
  resolve: (r: Response) => void;
}

function controlledQueue() {
  const pending: Pending[] = [];
  let arrival = Promise.withResolvers<void>();
  const queue = createWriteQueue(
    (_url, init) =>
      new Promise<Response>((resolve) => {
        pending.push({
          body: String(init.body),
          headers: new Headers(init.headers),
          resolve,
        });
        arrival.resolve();
        arrival = Promise.withResolvers<void>();
      }),
  );
  const persistBatch = (ops: ChangeOp[]) =>
    runPromise(queue.persistBatchE(ops));

  /** A pending request, narrowed away from undefined (noUncheckedIndexedAccess). */
  function at(i: number): Pending {
    const p = pending[i];
    if (!p) throw new Error(`expected a pending request at index ${i}`);
    return p;
  }

  async function requestsArrived(count: number): Promise<void> {
    while (pending.length < count) await arrival.promise;
    await drain();
  }
  return { ...queue, persistBatch, pending, at, requestsArrived };
}

// Cross an event-loop turn before asserting that a queued write stays unsent.
const drain = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));
const ok = (seq: number): Response =>
  new Response(JSON.stringify({ seq }), { status: 200 });
const op = (key: string): ChangeOp => ({ op: "delete", key });

test("a restore discards late acknowledgements and queued writes from the previous outline", async () => {
  const queue = controlledQueue();
  const acks: number[] = [];
  queue.setFieldAckListener((_, seq) => acks.push(seq));
  const first = queue.updateNodes(
    [{ id: "x", changes: { collapsed: true } }],
    8,
  );
  await queue.requestsArrived(1);
  const queued = queue.persistBatch([op("x")]);
  queue.rewindWrites(1);
  queue.at(0).resolve(ok(9));
  for (const result of await Promise.allSettled([first, queued])) {
    expect(result).toMatchObject({
      status: "rejected",
      reason: { status: 409 },
    });
  }
  expect(queue.pending).toHaveLength(1);
  expect(acks).toEqual([]);
  expect(await queue.waitForPendingWrites()).toBe(1);
});

test("a tab that rewinds before receipt selection can deliver a peer's new work", async () => {
  const queue = controlledQueue();
  const selected = queue.replayStoredTextE((send) =>
    Effect.suspend(() => {
      queue.rewindWrites(1);
      return send("owner", {
        timeline: crypto.randomUUID(),
        nodeId: "a",
        expectedText: "restored",
        text: "continued",
        updatedAt: 42,
        clientId: "peer",
        receipt: { id: crypto.randomUUID(), since: 1 },
      });
    }),
  );
  const result = runPromise(Effect.exit(selected));
  await drain();
  expect(queue.pending).toHaveLength(1);
  queue.rewindWrites(0);
  queue.at(0).resolve(ok(2));
  // The queue's covering read decides whether to retire the receipt. A
  // rewind is neither a 409 refusal nor an ack on the new timeline.
  expect(await result).toMatchObject({ value: { seq: 2 } });
  expect(await queue.waitForPendingWrites()).toBe(0);
});

test("command completion waits for its write and skips a rejected change", async () => {
  const queue = controlledQueue();
  for (const success of [false, true]) {
    const write = queue.updateNodes([{ id: "x", changes: { isTask: true } }]);
    const completion = queue.writesSucceeded();
    await queue.requestsArrived(success ? 2 : 1);
    queue
      .at(success ? 1 : 0)
      .resolve(success ? ok(1) : new Response(null, { status: 403 }));
    await Promise.allSettled([write]);
    expect(await completion).toBe(success);
  }
});

test("a blocked outline cannot merge, acknowledge or delay another outline's writes", async () => {
  const a = controlledQueue();
  const b = controlledQueue();
  const acksA: number[] = [];
  const acksB: number[] = [];
  a.setFieldAckListener((_, seq) => acksA.push(seq));
  b.setFieldAckListener((_, seq) => acksB.push(seq));

  const first = a.updateNodes([{ id: "x", changes: { text: "left" } }]);
  const second = b.updateNodes([{ id: "x", changes: { text: "right" } }]);
  expect(second).not.toBe(first);
  const batch = b.persistBatch([op("y")]);
  let drainedA = false;
  const barrierA = a.waitForPendingWrites().then((seq) => {
    drainedA = true;
    return seq;
  });
  const barrierB = runPromise(b.waitForPendingWritesE);
  await Promise.all([a.requestsArrived(1), b.requestsArrived(1)]);
  expect(JSON.parse(a.at(0).body).updates).toEqual([
    { id: "x", changes: { text: "left" } },
  ]);
  expect(JSON.parse(b.at(0).body).updates).toEqual([
    { id: "x", changes: { text: "right" } },
  ]);
  b.at(0).resolve(ok(40));
  await b.requestsArrived(2);
  b.at(1).resolve(ok(41));
  await Promise.all([second, batch]);
  expect(await barrierB).toBe(41);
  expect(drainedA).toBe(false);
  expect(acksA).toEqual([]);
  expect(acksB).toEqual([40]);

  a.at(0).resolve(ok(3));
  await first;
  expect(await barrierA).toBe(3);
  expect(acksA).toEqual([3]);
  expect(acksB).toEqual([40]);
});

test.each([false, true])(
  "field coalescing cannot cross a structural edit (older request held: %s)",
  async (holdOlder) => {
    const { updateNodes, persistBatch, requestsArrived, pending, at } =
      controlledQueue();
    const older = holdOlder ? persistBatch([op("unrelated")]) : null;
    if (older) await requestsArrived(1);
    const before = [
      updateNodes([{ id: "a", changes: { text: "old" } }]),
      updateNodes([{ id: "a", changes: { text: "Xafter" } }]),
    ];
    const split = persistBatch([
      { op: "update", value: createNode({ id: "a", text: "X" }) },
      {
        op: "insert",
        value: createNode({ id: "b", prevSiblingId: "a", text: "after" }),
      },
    ]);
    const after = [
      updateNodes([{ id: "a", changes: { text: "Z" } }]),
      updateNodes([{ id: "b", changes: { text: "Yafter" } }]),
    ];
    const writes = [...(older ? [older] : []), ...before, split, ...after];
    expect(before[0]).toBe(before[1]);
    expect(after[0]).toBe(after[1]);
    expect(before[0]).not.toBe(after[0]);
    await requestsArrived(1);
    expect(pending.length).toBe(1);
    if (older) {
      at(0).resolve(ok(1));
      await requestsArrived(2);
    }
    const offset = older ? 1 : 0;
    expect(JSON.parse(at(offset).body).updates).toEqual([
      { id: "a", changes: { text: "Xafter" } },
    ]);
    at(offset).resolve(ok(2));
    await requestsArrived(offset + 2);
    expect(pending.length).toBe(offset + 2);
    expect(
      JSON.parse(at(offset + 1).body).ops.map(
        ({ value }: { value: { id: string; text: string } }) => [
          value.id,
          value.text,
        ],
      ),
    ).toEqual([
      ["a", "X"],
      ["b", "after"],
    ]);
    at(offset + 1).resolve(ok(3));
    await requestsArrived(offset + 3);
    expect(pending.length).toBe(offset + 3);
    expect(JSON.parse(at(offset + 2).body).updates).toEqual([
      { id: "a", changes: { text: "Z" } },
      { id: "b", changes: { text: "Yafter" } },
    ]);
    at(offset + 2).resolve(ok(4));
    await Promise.all(writes);
  },
);

describe("persistBatchE serialization", () => {
  test("a second batch stays off the wire until the first responds", async () => {
    const { persistBatch, persistBatchE, requestsArrived, pending, at } =
      controlledQueue();
    const p1 = persistBatch([op("a")]);
    const p2 = runPromise(persistBatchE([op("b")], 1, 0, "reviewed"));
    await requestsArrived(1);

    // Only batch A is in flight; B is parked on the semaphore.
    expect(pending.length).toBe(1);
    expect(at(0).body).toContain('"a"');
    expect(at(0).headers.has("x-dotflowy-expected-account")).toBe(false);

    at(0).resolve(ok(1));
    await requestsArrived(2);

    // A's response lands → B's request now leaves the client, in order.
    expect(pending.length).toBe(2);
    expect(at(1).body).toContain('"b"');
    expect(at(1).headers.get("x-dotflowy-expected-account")).toBe("reviewed");
    expect(at(1).headers.has("x-dotflowy-account")).toBe(false);
    expect(JSON.parse(at(1).body)).toHaveProperty("expectedSeq", 1);

    at(1).resolve(ok(2));
    expect(await p1).toEqual({ seq: 1 });
    expect(await p2).toEqual({ seq: 2 });
  });
});
