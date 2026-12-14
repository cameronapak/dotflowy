import { describe, expect, test } from "bun:test";
import { Arbitrary, Effect, Layer, Schema, Stream } from "effect";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";

import type { ServerMessage, SyncEvent } from "./realtime";
import type { SyncDiagnostic } from "./sync-diagnostics";

import { backoffMillis, createSyncStream } from "./realtime";

// realtime.ts derives the socket URL from window.location; bun test has no DOM.
Object.assign(globalThis, {
  window: { location: { protocol: "http:", host: "localhost" } },
});

// --- Pure backoff policy ----------------------------------------------------
// The reconnect backoff is the one piece of timing policy worth pinning purely:
// exponential floor from 500ms, capped at 30s, jittered ±20%. (The live loop's
// hello-timeout / reset-after-stable timers are exercised by the fake-socket
// harness + e2e; their delay math is this same function.)

test("backoff doubles from 500ms, caps at 30s, and jitters within ±20%", () => {
  // rand=0 is the -20% bound, rand=1 the +20% bound.
  expect([0, 1, 2, 3].map((n) => backoffMillis(n, 0))).toEqual([
    400, 800, 1600, 3200,
  ]);
  expect(backoffMillis(2, 1)).toBeCloseTo(2400, 5);
  // 500·2^n passes 30s by n=6 (32s); every higher attempt stays capped.
  for (const n of [6, 1000]) {
    expect(backoffMillis(n, 0)).toBe(24_000);
    expect(backoffMillis(n, 1)).toBeCloseTo(36_000, 5);
  }
});

// --- Fake WebSocket harness -------------------------------------------------
// Effect's WebSocketConstructor is an injectable service, so we drive the whole
// reconnect/handshake state machine with a controllable socket and zero network.
// This is the testability the Effect rewrite buys (the old hand-rolled socket
// couldn't be unit-tested at all). Events are driven synchronously; we never
// wait out a real timer, so these stay fast and deterministic.

class FakeWebSocket implements WebSocket {
  static readonly CONNECTING = 0 as const;
  static readonly OPEN = 1 as const;
  static readonly CLOSING = 2 as const;
  static readonly CLOSED = 3 as const;
  readonly CONNECTING = 0 as const;
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readonly CLOSED = 3 as const;
  readyState: 0 | 1 | 2 | 3 = 0;
  sent: string[] = [];
  closedWith: number | null = null;
  // Unused EventTarget surface; the client drives everything through listeners.
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  binaryType: BinaryType = "arraybuffer";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  url = "";
  private listeners = new Map<
    string,
    Set<EventListenerOrEventListenerObject>
  >();

  dispatchEvent(): boolean {
    return false;
  }
  accept(): void {}
  serializeAttachment(): void {}
  deserializeAttachment(): string | null {
    return null;
  }
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) return;
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) return;
    this.listeners.get(type)?.delete(listener);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code = 1000): void {
    if (this.closedWith !== null) return;
    this.closedWith = code;
    this.readyState = 3;
    this.fire("close", new CloseEvent("close", { code, reason: "" }));
  }
  private fire(type: string, ev: Event): void {
    const isListenerFn = (
      l: EventListenerOrEventListenerObject,
    ): l is EventListener => typeof l === "function";
    for (const listener of this.listeners.get(type) ?? []) {
      if (isListenerFn(listener)) listener(ev);
    }
  }
  // --- test controls ---
  /** Transition to OPEN and fire the `open` event the client is waiting on. */
  driveOpen(): void {
    this.readyState = 1;
    this.fire("open", new Event("open"));
  }
  /** Deliver a server frame. */
  driveMessage(msg: ServerMessage | string): void {
    const isString = (m: ServerMessage | string): m is string =>
      typeof m === "string";
    this.fire(
      "message",
      new MessageEvent("message", {
        data: isString(msg) ? msg : JSON.stringify(msg),
      }),
    );
  }
  /** Simulate an abnormal server-side drop (1006 = no clean close). */
  driveServerClose(code = 1006, reason = ""): void {
    this.readyState = 3;
    this.fire("close", new CloseEvent("close", { code, reason }));
  }
}

/** Let forked fibers run without advancing backoff or handshake deadlines. */
const settle = TestClock.adjust(0);

interface Harness {
  sockets: FakeWebSocket[];
  collected: SyncEvent[];
  diagnostics: SyncDiagnostic[];
}

/** Indexed socket access that narrows away `undefined` (noUncheckedIndexedAccess). */
function nth(sockets: FakeWebSocket[], i: number): FakeWebSocket {
  const ws = sockets[i];
  if (!ws) throw new Error(`expected a fake socket at index ${i}`);
  return ws;
}

/**
 * Run `body` with a fresh fake-socket layer. `body` drives the sockets and
 * asserts; the surrounding scope tears everything down (interrupting the loop's
 * backoff sleep), so no test waits a real timer out.
 */
function withHarness(
  cursor: () => number | null,
  body: (h: Harness, resync: Effect.Effect<void>) => Effect.Effect<void>,
): Promise<void> {
  const sockets: FakeWebSocket[] = [];
  const collected: SyncEvent[] = [];
  const diagnostics: SyncDiagnostic[] = [];
  const layer = Layer.succeed(Socket.WebSocketConstructor)((
    _url: string,
    _options?: Socket.WebSocketConstructorOptions,
  ): WebSocket => {
    const ws = new FakeWebSocket();
    sockets.push(ws);
    return ws;
  });

  const program = Effect.gen(function* () {
    const { events, resync } = yield* createSyncStream(
      Effect.sync(cursor),
      (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    );
    yield* Stream.runForEach(events, (e: SyncEvent) =>
      Effect.sync(() => {
        collected.push(e);
      }),
    ).pipe(Effect.forkScoped);
    yield* settle; // let the first connection reach "waiting for open"
    yield* body({ sockets, collected, diagnostics }, resync);
  });

  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(layer, TestClock.layer())),
    ),
  );
}

const helloOf = (
  ws: FakeWebSocket,
): { type: string; since: number | null; numbered: boolean } => {
  const first = ws.sent[0];
  if (first === undefined) throw new Error("no hello frame was sent");
  // SAFETY: the stream's first send is the JSON hello frame it serializes itself.
  return JSON.parse(first) as {
    type: string;
    since: number | null;
    numbered: boolean;
  };
};

describe("createSyncStream", () => {
  test("emits decoded frames as Message events in order", () =>
    withHarness(
      () => null,
      ({ sockets, collected }) =>
        Effect.gen(function* () {
          nth(sockets, 0).driveOpen();
          const a: ServerMessage = { type: "snapshot", seq: 1, nodes: [] };
          const b: ServerMessage = { type: "change", seq: 2, ops: [] };
          nth(sockets, 0).driveMessage(a);
          nth(sockets, 0).driveMessage(b);
          yield* settle;
          expect(collected).toEqual([
            { _tag: "Message", message: a },
            { _tag: "Message", message: b },
          ]);
        }),
    ));

  test("coalesces resyncs until the authoritative handshake arrives", () =>
    withHarness(
      () => 99, // a non-null cursor we expect resync to IGNORE
      ({ sockets, collected, diagnostics }, resync) =>
        Effect.gen(function* () {
          expect(sockets.length).toBe(1);
          nth(sockets, 0).driveOpen();
          nth(sockets, 0).driveMessage({ type: "snapshot", seq: 1, nodes: [] });
          yield* settle;
          expect(helloOf(nth(sockets, 0))).toEqual({
            type: "hello",
            since: 99,
            numbered: true,
          });

          yield* resync;
          yield* settle;
          // old socket closed, a fresh one opened
          expect(nth(sockets, 0).closedWith).not.toBeNull();
          expect(sockets.length).toBe(2);
          nth(sockets, 1).driveOpen();
          yield* settle;
          // the reconnect ignored the cursor -> full snapshot
          expect(helloOf(nth(sockets, 1))).toEqual({
            type: "hello",
            since: null,
            numbered: true,
          });
          // Another acknowledged write times out while recovery is connecting.
          // It must not cancel the connection already fetching server truth.
          yield* resync;
          yield* settle;
          expect(sockets.length).toBe(2);
          expect(nth(sockets, 1).closedWith).toBeNull();

          // Accepted sockets can receive a live broadcast before the hello
          // reply. That delta alone cannot establish the recovered base.
          nth(sockets, 1).driveMessage({ type: "change", seq: 101, ops: [] });
          yield* settle;
          expect(collected).toHaveLength(1);
          nth(sockets, 1).driveMessage({
            type: "snapshot",
            seq: 101,
            nodes: [],
          });
          yield* settle;
          expect(collected).toHaveLength(2);

          // A completed recovery must not suppress a later, independent resync.
          yield* resync;
          yield* settle;
          expect(sockets.length).toBe(3);
          expect(diagnostics).toEqual([
            { event: "connect", mode: "resume" },
            { event: "connect", mode: "snapshot" },
            { event: "connect", mode: "snapshot" },
          ]);
        }),
    ));

  test("emits InitialError when the socket drops before any frame", () =>
    withHarness(
      () => null,
      ({ sockets, collected, diagnostics }) =>
        Effect.gen(function* () {
          nth(sockets, 0).driveOpen();
          nth(sockets, 0).driveServerClose(1006, "private close reason");
          yield* settle;
          const initialErrors = collected.filter(
            (e) => e._tag === "InitialError",
          );
          expect(initialErrors.length).toBe(1);
          expect(diagnostics).toEqual([
            { event: "connect", mode: "snapshot" },
            {
              event: "retry",
              reason: "SocketCloseError",
              closeCode: 1006,
              attempt: 1,
              delayMs: expect.any(Number),
              hadHandshake: false,
            },
          ]);
        }),
    ));

  test("does NOT emit InitialError once a frame has been delivered", () =>
    withHarness(
      () => null,
      ({ sockets, collected }) =>
        Effect.gen(function* () {
          nth(sockets, 0).driveOpen();
          nth(sockets, 0).driveMessage({ type: "snapshot", seq: 1, nodes: [] });
          yield* settle;
          nth(sockets, 0).driveServerClose(); // drop AFTER delivering
          yield* settle;
          const initialErrors = collected.filter(
            (e) => e._tag === "InitialError",
          );
          expect(initialErrors.length).toBe(0);
        }),
    ));
});

// --- Model: generated connection histories ----------------------------------
// A few lines of state say what the stream should do; generated command lists
// mix repeated resyncs, drops before the snapshot, broadcasts that beat the
// handshake, and backoff reconnects. Every step runs on the real stream and on
// the model, and the first disagreement fails with the shrunk history.

const CURSOR = 7;
const Command = Schema.Literals([
  "open", // the current socket opens and sends hello
  "reply", // the server answers hello: snapshot for since=null, else resume
  "change", // the server broadcasts a live change on the current socket
  "drop", // the server drops the current socket
  "stall", // eight seconds pass with no hello reply
  "reconnect", // the backoff delay elapses
  "resync", // a write times out and asks for server truth
]);
type Command = typeof Command.Type;

interface Model {
  phase: "connecting" | "open" | "synced" | "backoff";
  /** A snapshot is owed: set by resync, cleared only by a snapshot frame. */
  pending: boolean;
  delivered: boolean;
  sockets: number;
  since: number | null;
  seq: number;
  events: SyncEvent[];
}

function runModel(commands: readonly Command[]): Promise<void> {
  const m: Model = {
    phase: "connecting",
    pending: false,
    delivered: false,
    sockets: 1,
    since: CURSOR,
    seq: 0,
    events: [],
  };
  const connect = (): void => {
    m.sockets += 1;
    m.phase = "connecting";
    m.since = m.pending ? null : CURSOR;
  };
  const fail = (): void => {
    if (!m.delivered)
      m.events.push({
        _tag: "InitialError",
        error: new Error("sync socket closed before initial data"),
      });
    m.phase = "backoff";
  };
  return withHarness(
    () => CURSOR,
    ({ sockets, collected, diagnostics }, resync) =>
      Effect.gen(function* () {
        for (const [step, command] of commands.entries()) {
          const ws = nth(sockets, sockets.length - 1);
          switch (command) {
            case "open":
              if (m.phase !== "connecting") continue;
              ws.driveOpen();
              m.phase = "open";
              break;
            case "reply": {
              if (m.phase !== "open") continue;
              const message: ServerMessage =
                m.since === null
                  ? { type: "snapshot", seq: ++m.seq, nodes: [] }
                  : { type: "resume", seq: ++m.seq, changes: [] };
              ws.driveMessage(message);
              if (message.type === "snapshot") m.pending = false;
              m.delivered = true;
              m.phase = "synced";
              m.events.push({ _tag: "Message", message });
              break;
            }
            case "change": {
              if (m.phase !== "open" && m.phase !== "synced") continue;
              const message: ServerMessage = {
                type: "change",
                seq: ++m.seq,
                ops: [],
              };
              ws.driveMessage(message);
              if (m.phase === "synced")
                m.events.push({ _tag: "Message", message });
              break;
            }
            case "drop":
              if (m.phase !== "open" && m.phase !== "synced") continue;
              ws.driveServerClose();
              fail();
              break;
            case "stall":
              if (m.phase !== "connecting" && m.phase !== "open") continue;
              yield* TestClock.adjust(8_000);
              fail();
              break;
            case "reconnect": {
              if (m.phase !== "backoff") continue;
              // A failed connection reports its retry last; wait out its delay.
              const retry = diagnostics.at(-1);
              if (retry?.event !== "retry")
                throw new Error("no retry was scheduled");
              yield* TestClock.adjust(retry.delayMs);
              connect();
              break;
            }
            case "resync":
              yield* resync;
              if (m.pending) break;
              m.pending = true;
              if (m.phase !== "backoff") connect();
              break;
          }
          yield* settle;
          const at = `after step ${step} (${command}) of ${commands.join(", ")}`;
          expect(sockets.length, at).toBe(m.sockets);
          expect(collected, at).toEqual(m.events);
          if (m.phase === "open" || m.phase === "synced")
            expect(helloOf(nth(sockets, m.sockets - 1)).since, at).toBe(
              m.since,
            );
        }
      }),
  );
}

test("recovers to the model across generated resync and drop histories", async () => {
  const result = await Effect.runPromise(
    Arbitrary.checkEffect(
      Arbitrary.array(Arbitrary.schema(Command), { maxLength: 30 }),
      (commands) =>
        Effect.isSuccess(Effect.tryPromise(() => runModel(commands))),
      { seed: 20261214, runs: 100, size: 30 },
    ),
  );
  // Replay the shrunk history so the failure shows its assertion diff.
  if (result._tag === "Falsified") await runModel(result.shrunkInput);
  expect(result._tag).toBe("Passed");
});
