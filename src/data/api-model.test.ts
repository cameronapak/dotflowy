import { expect, test } from "bun:test";
import { Arbitrary, Effect, Schema } from "effect";

import { createWriteQueue } from "./api";
import { runPromise } from "./nodes-client-effect";
import { createNode } from "./tree";

const Command = Schema.Literals(["type", "check", "move", "ack", "fail"]);
type Command = typeof Command.Type;

async function runModel(commands: readonly Command[]) {
  const wire: unknown[] = [];
  let response = Promise.withResolvers<Response>();
  let arrival = Promise.withResolvers<void>();
  let closing = false;
  const { persistBatchE, updateNodes, waitForPendingWrites } = createWriteQueue(
    (_url, init) => {
      if (closing) return Promise.resolve(new Response(null, { status: 500 }));
      const { ops, updates } = JSON.parse(String(init.body));
      wire.push(ops ?? updates);
      arrival.resolve();
      return response.promise;
    },
  );
  let seq = 0;

  // One bullet: a PATCH must contain the last keystroke and the last checkbox
  // value in its run. A move or an already sent request ends a run.
  type Frame = {
    body: unknown;
    edits?: { text?: string; completed?: boolean };
    call: Promise<unknown>;
    succeeded?: boolean;
  };
  const pending: Frame[] = [];
  const writes: Promise<unknown>[] = [];
  let drained: number | undefined;
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const at = ["type", ...commands].join(", ");

  async function reply(success: boolean) {
    const frame = pending.shift();
    if (!frame) return;
    await turn();
    expect(wire, at).toEqual([frame.body]);
    expect(frame.succeeded, at).toBeUndefined();
    expect(drained, at).toBeUndefined();
    wire.shift();
    arrival = Promise.withResolvers<void>();
    response.resolve(
      success
        ? Response.json({ seq: ++seq })
        : new Response(null, { status: 500 }),
    );
    response = Promise.withResolvers<Response>();
    if (pending.length) await arrival.promise;
    await turn();
    expect(frame.succeeded, at).toBe(success);
    expect(drained, at).toBe(pending.length ? undefined : seq);
  }

  try {
    for (const [step, command] of (["type", ...commands] as const).entries()) {
      if (command === "ack" || command === "fail") {
        await reply(command === "ack");
        continue;
      }
      let frame: Frame;
      if (command === "move") {
        const ops = [
          {
            op: "update" as const,
            value: createNode({ id: "a", parentId: `p${step}` }),
          },
        ];
        frame = { body: ops, call: runPromise(persistBatchE(ops)) };
      } else {
        const changes =
          command === "type"
            ? { text: `${step}` }
            : { completed: step % 2 === 0 };
        const call = updateNodes([{ id: "a", changes }]);
        const tail = pending.length > 1 ? pending.at(-1) : undefined;
        if (tail?.edits) {
          writes.push(call);
          expect(call === tail.call, at).toBe(true);
          Object.assign(tail.edits, changes);
          continue;
        }
        expect(
          pending.some((older) => older.call === call),
          at,
        ).toBe(false);
        const edits = { ...changes };
        frame = { body: [{ id: "a", changes: edits }], edits, call };
      }
      pending.push(frame);
      writes.push(frame.call);
      frame.call.then(
        () => {
          frame.succeeded = true;
        },
        () => {
          frame.succeeded = false;
        },
      );
      if (pending.length === 1) {
        drained = undefined;
        void waitForPendingWrites().then((cursor) => {
          drained = cursor;
        });
        await arrival.promise;
      }
    }
    while (pending.length) await reply(true);
    expect(wire, at).toEqual([]);
  } finally {
    closing = true;
    response.resolve(new Response(null, { status: 500 }));
    await Promise.allSettled(writes);
  }
}

test("mixed edit histories drain to the last acknowledged outline write before undo", async () => {
  const result = await Effect.runPromise(
    Arbitrary.checkEffect(
      Arbitrary.array(Arbitrary.schema(Command), { maxLength: 30 }),
      (commands) =>
        Effect.isSuccess(Effect.tryPromise(() => runModel(commands))),
      { seed: 20261214, runs: 100, size: 30 },
    ),
  );
  if (result._tag === "Falsified") await runModel(result.shrunkInput);
  expect(result._tag).toBe("Passed");
});
