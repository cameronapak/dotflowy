import { Effect, Schema, Stream } from "effect";

import { localTextQueueFor } from "./local-text-queue";
import { NodesFetch } from "./nodes-client-effect";
import { pinRecoveryAccount } from "./offline-shell";
import { createSyncStream } from "./realtime";
import { appRuntime } from "./runtime";

// This dedicated worker belongs to one mounted editor. It accepts no URL,
// credentials or mutation payload. Only the stored queue can supply an edit.
const request = Schema.is(
  Schema.Struct({
    account: Schema.NonEmptyString,
    generation: Schema.String.check(Schema.isUUID()),
  }),
);
export type SyncSignal =
  | "changed"
  | "reachable"
  | "disconnected"
  | "drained"
  | "unreachable"
  | "retry"
  | "paused"
  | "failed";
const notify = (signal: SyncSignal) => self.postMessage(signal);

let account: string | undefined;
let cursor: number | null = null;
let draining = false;
let changed: number | undefined;
const listen = Effect.gen(function* () {
  const { events } = yield* createSyncStream(Effect.sync(() => cursor));
  yield* Stream.runForEach(events, (event) =>
    Effect.sync(() => {
      if (event._tag !== "Message") return notify("disconnected");
      // A socket is only a wake-up signal. A new account-checked HTTP read
      // must commit to IndexedDB before the editor sees anything.
      if (event.message.type !== "change") return notify("changed");
      if (draining) changed = event.message.seq;
      else if (event.message.seq !== cursor) notify("changed");
    }),
  );
});

const drain = Effect.fn("OfflineSync.drain")(function* (
  userId: string,
  generation: string,
) {
  const queue = yield* localTextQueueFor(userId, (copy) => copy === generation);
  // Recovery GET verifies the session, origin, account and enrollment. Every
  // replay independently rechecks them and validates its original timeline.
  const snapshot = yield* queue.sync();
  cursor = snapshot.seq;
  if (!account) {
    notify("reachable");
    account = userId;
    pinRecoveryAccount(account);
    appRuntime.runFork(listen);
  }
  for (;;) {
    const result = yield* queue.deliverNext();
    // Let the editor surface a refusal before attempting another delivery.
    if (result.status !== "acked") return "drained" as const;
    cursor = result.seq;
  }
});

self.onmessage = (event: MessageEvent<unknown>) => {
  if (draining || !request(event.data)) return;
  const { account: userId, generation } = event.data;
  if (account && account !== userId) return;
  draining = true;
  const pass = drain(userId, generation).pipe(
    Effect.provideService(NodesFetch, (url, init) =>
      fetch(url, { ...init, redirect: "error", mode: "same-origin" }),
    ),
    Effect.catch((error): Effect.Effect<SyncSignal> => {
      if (error._tag === "TextQueueUnavailable")
        return Effect.succeed(
          error.reason === "staleSnapshot" ? "retry" : "paused",
        );
      if (
        error._tag === "NodesResponseError" &&
        (error.status === 401 || error.status === 412)
      )
        return Effect.succeed("paused");
      if (
        error._tag === "NodesTransportError" ||
        error._tag === "NodesTimeoutError"
      )
        return Effect.succeed("unreachable");
      return Effect.succeed("failed");
    }),
  );
  const shared = { mode: "shared", ifAvailable: true } as const;
  // Don't let cleanup finish while a sealed edit is still crossing the wire.
  const run = navigator.locks.request(
    `dotflowy-offline:${userId}`,
    shared,
    (offline) => {
      if (!offline) return "retry" as const;
      return navigator.locks.request(
        `dotflowy-recovery:${userId}`,
        shared,
        (lock) => (lock ? Effect.runPromise(pass) : ("retry" as const)),
      );
    },
  );
  void run.then(
    (result) => {
      draining = false;
      if (changed !== undefined && changed !== cursor) notify("changed");
      changed = undefined;
      notify(result);
    },
    () => notify("failed"),
  );
};
