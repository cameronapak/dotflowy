import { describe, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  createNodesE,
  deleteNodesE,
  NodesFetch,
  NodesResponseError,
  runPromise,
  sendBatchE,
  updateNodesE,
} from "./nodes-client-effect";

function stubResponses(make: () => Response) {
  const requestBodies: Array<{ clientId?: string; expectedSeq?: number }> = [];
  const withStub = Effect.provideService(NodesFetch, async (_input, init) => {
    requestBodies.push(JSON.parse(String(init.body)));
    return make();
  });
  return { requestBodies, withStub };
}

test("PATCH returns only the sequence from the Worker's acknowledgement", async () => {
  const { withStub } = stubResponses(() => Response.json({ ok: true, seq: 0 }));
  expect(await runPromise(withStub(updateNodesE([])))).toEqual({ seq: 0 });
});

describe("sendBatchE", () => {
  test.each([200, 403])(
    "a stalled %i body uses the remaining budget without replaying the write",
    async (status) => {
      let attempts = 0;
      let signal: AbortSignal | null | undefined;
      await Effect.runPromise(
        Effect.gen(function* () {
          const request = yield* sendBatchE([]).pipe(
            Effect.provideService(NodesFetch, async (_, init) => {
              if (++attempts === 1) throw new TypeError("offline");
              signal = init.signal;
              return new Response(new ReadableStream(), { status });
            }),
            Effect.flip,
            Effect.forkScoped,
          );
          yield* TestClock.adjust(7999);
          expect(signal?.aborted).toBe(false);
          yield* TestClock.adjust(1);
          expect(signal?.aborted).toBe(true);
          expect((yield* Fiber.join(request))._tag).toBe("NodesTimeoutError");
          expect(attempts).toBe(2);
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
      );
    },
  );

  test("returns { seq } on a valid envelope", async () => {
    const { withStub, requestBodies } = stubResponses(() =>
      Response.json({ seq: 7 }),
    );
    expect(await runPromise(withStub(sendBatchE([])))).toEqual({ seq: 7 });
    expect(requestBodies).toHaveLength(1);
  });

  test("correlates every write from this page and sends expectedSeq only for history batches", async () => {
    const { withStub, requestBodies } = stubResponses(() =>
      Response.json({ seq: 8 }),
    );
    await runPromise(withStub(createNodesE([])));
    await runPromise(withStub(deleteNodesE([])));
    await runPromise(withStub(sendBatchE([], 7)));

    const clientIds = requestBodies.map((body) => body.clientId);
    expect(clientIds[0]).toEqual(expect.any(String));
    expect(new Set(clientIds).size).toBe(1);
    expect(requestBodies[0]).not.toHaveProperty("expectedSeq");
    expect(requestBodies[1]).not.toHaveProperty("expectedSeq");
    expect(requestBodies[2]).toHaveProperty("expectedSeq", 7);
  });

  test.each([
    ["stale expectedSeq", 409, 6],
    ["server error", 500, undefined],
  ] as const)(
    "a %s fails NodesResponseError with its status and is never retried",
    async (_name, status, expectedSeq) => {
      const { withStub, requestBodies } = stubResponses(
        () => new Response("err", { status }),
      );
      const err = await Effect.runPromise(
        Effect.flip(withStub(sendBatchE([], expectedSeq))),
      );
      expect(err).toBeInstanceOf(NodesResponseError);
      if (!(err instanceof NodesResponseError)) throw err;
      expect(err.status).toBe(status);
      expect(requestBodies).toHaveLength(1);
    },
  );

  test("does not retry a guarded restore after losing its acknowledgement", async () => {
    const { withStub, requestBodies } = stubResponses(() => {
      throw new TypeError("connection lost after commit");
    });
    const err = await Effect.runPromise(
      Effect.flip(withStub(sendBatchE([], 6))),
    );
    expect(err._tag).toBe("NodesTransportError");
    expect(requestBodies).toHaveLength(1);
  });

  test.each([
    ["a missing seq", JSON.stringify({ ok: true })],
    ["a numeric string", '{"seq":"1"}'],
    ["a negative seq", '{"seq":-1}'],
    ["a fractional seq", '{"seq":1.5}'],
    ["an unsafe seq", '{"seq":9007199254740992}'],
    ["an overflowing JSON number", '{"seq":1e400}'],
    ["a non-JSON 200 (proxy HTML)", "<html>nope</html>"],
  ])("fails NodesTransportError on %s", async (_name, body) => {
    const { withStub, requestBodies } = stubResponses(() => new Response(body));
    const err = await Effect.runPromise(Effect.flip(withStub(sendBatchE([]))));
    expect(err._tag).toBe("NodesTransportError");
    expect(requestBodies).toHaveLength(1);
  });
});

test("createNodesE / deleteNodesE resolve on 2xx and fail NodesResponseError on 5xx", async () => {
  const { withStub, requestBodies } = stubResponses(() => new Response(null));
  await runPromise(withStub(createNodesE([])));
  await runPromise(withStub(deleteNodesE([])));
  expect(requestBodies).toHaveLength(2);

  const failed = stubResponses(() => new Response("err", { status: 503 }));
  const err = await Effect.runPromise(
    Effect.flip(failed.withStub(createNodesE([]))),
  );
  expect(err._tag).toBe("NodesResponseError");
});

test("concurrent programs send through their own transport, and interruption aborts only its own", async () => {
  const seenA: string[] = [];
  const seenB: string[] = [];
  let parkedSignal: AbortSignal | undefined;
  const parked = (_input: string, init: RequestInit): Promise<Response> => {
    seenA.push(String(init.body));
    parkedSignal = init.signal ?? undefined;
    return new Promise(() => {});
  };
  const answered = (_input: string, init: RequestInit): Promise<Response> => {
    seenB.push(String(init.body));
    return Promise.resolve(new Response(JSON.stringify({ seq: 2 })));
  };

  await Effect.runPromise(
    Effect.gen(function* () {
      const a = yield* sendBatchE([{ op: "delete", key: "a" }]).pipe(
        Effect.provideService(NodesFetch, parked),
        Effect.forkChild({ startImmediately: true }),
      );
      const b = yield* sendBatchE([{ op: "delete", key: "b" }]).pipe(
        Effect.provideService(NodesFetch, answered),
      );
      expect(b).toEqual({ seq: 2 });
      expect(parkedSignal?.aborted).toBe(false);
      yield* Fiber.interrupt(a);
    }),
  );

  expect(seenA).toHaveLength(1);
  expect(seenA[0]).toContain('"a"');
  expect(seenB).toHaveLength(1);
  expect(seenB[0]).toContain('"b"');
  expect(parkedSignal?.aborted).toBe(true);
});
