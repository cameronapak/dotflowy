// Disposable loopback sessions for the browser and simulator.
import { Schema } from "effect";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { chainDisagreements } from "../../../src/data/sibling-chain";
import {
  buildTreeIndex,
  childrenOf,
  isNodeLocked,
} from "../../../src/data/tree";
import { NodeSchema, type Node } from "../../../src/data/wire-schema";
import { changed, prepare, pull, type Base, type Transport } from "./client";
import { start } from "./local";
import {
  openOutbox as openJoint,
  Command,
  digest,
  needsJournal,
  projectedRows,
  type Ordered,
} from "./outbox";
import { openOutbox } from "./text-box";

const client = Schema.Literals(["ios", "web"]);
const token = Schema.String.check(Schema.isUUID());
const edits = { client, base: token, nodes: Schema.Array(NodeSchema) };
const Input = Schema.Union([
  Schema.Struct({ client, action: Schema.Literal("open") }),
  Schema.Struct({ client, action: Schema.Literal("check"), base: token }),
  Schema.Struct({
    ...edits,
    action: Schema.Literal("sync"),
    commands: Schema.optionalKey(
      Schema.NonEmptyArray(Command).check(Schema.isMaxLength(128)),
    ),
  }),
  Schema.Struct({
    ...edits,
    action: Schema.Literal("resolve"),
    review: token,
    choice: Schema.Literals(["keep-mine", "use-server"]),
  }),
]);
const parse = Schema.decodeUnknownSync(Input, { onExcessProperty: "error" });
// Fixtures also send deliberately malformed lab bodies. Keep their concrete
// shape without claiming they satisfy the decoder.
export type LabFixture = {
  client?: string;
  action?: string;
  base?: string;
  timeline?: string;
  review?: string;
  choice?: string;
  text?: string;
  nodes?: readonly Node[] | null;
  commands?: readonly unknown[];
};
const error = (message: string) => ({ state: "error", message }) as const;
const reopen = (message: string) =>
  ({ ...error(message), code: "reopen" }) as const;
const expiredReview = () =>
  error(
    "This review is out of date. Sync the shared test outline again to compare the latest versions.",
  );

async function seed(request: Transport, account: string) {
  // A restarted adapter attaches to the same Worker. Even an empty outline
  // with prior history belongs to that Worker, not the fixture.
  const { timeline, seq, nodes: existing } = await pull(request, account);
  if (seq !== 0 || existing.length) return;
  const source = Schema.decodeUnknownSync(Schema.Array(NodeSchema))(
    await Bun.file(join(import.meta.dir, "../exchange/Expedition.json")).json(),
  );
  const headers = {
    "x-dotflowy-expected-account": account,
    "x-dotflowy-timeline": timeline,
    "x-dotflowy-numbered": "true",
  };
  // The real editor can only change locks in a separate lock-only write.
  const nodes = source.map((n) => ({ ...n, locked: false }));
  const updates = source
    .filter((n) => n.locked)
    .map((n) => ({ id: n.id, changes: { locked: true } }));
  const create = await request("/api/nodes", {
    method: "POST",
    headers,
    body: JSON.stringify({ nodes }),
  });
  assert.equal(create.status, 200, "Failed to seed Expedition");
  const lock = await request("/api/nodes", {
    method: "PATCH",
    headers,
    body: JSON.stringify({ updates }),
  });
  assert.equal(lock.status, 200, "Failed to lock Expedition");
}

// Match physical IDs, not order. Validate the whole book before sending even
// one edit: a mirror's hidden text is not an edit of its canonical source.
function diff(base: Base, submitted: readonly Node[]) {
  const tree = buildTreeIndex([...base.nodes]);
  const byId = new Map(submitted.map((n) => [n.id, n]));
  if (byId.size !== submitted.length || submitted.length !== base.nodes.length)
    return null;
  const nodes = [];
  const changes = [];
  for (const before of base.nodes) {
    const after = byId.get(before.id);
    if (!after || !isDeepStrictEqual(before, { ...after, text: before.text }))
      return null;
    nodes.push(after);
    if (before.text === after.text) continue;
    if (
      before.mirrorOf !== null ||
      isNodeLocked(tree, before.id) ||
      after.text.length > 16384 ||
      /[\ud800-\udfff]/u.test(after.text)
    )
      return null;
    changes.push(after);
  }
  return { nodes, changes };
}

type Box = ReturnType<typeof openOutbox>;
type Review = Awaited<ReturnType<Box["review"]>>;
type Submission = {
  key: string;
  retired: Set<string>;
  local: Base;
  edits: Map<string, ReturnType<typeof prepare>>;
  accepted: Map<string, string>;
  review?: { note: string; token: string; value: Review };
};
type Ticket = {
  snapshot: Base;
  submission?: Submission;
  box?: Box;
};

// A peer can supersede a saved prefix while a later command is pending, or
// after a lost ready response. Only compare the final requested fields; a
// peer appending after our move is not a conflict.
function stillVisible(work: Ordered, latest: Base, originalSeq: number) {
  // A late retry after a lost ready response must not certify membership alone.
  // Exact branches require one commit per command and no other intervening frame.
  if (work.commands[0]?.kind === "removeMirror")
    return (
      work.commands.length === 1 &&
      latest.seq === originalSeq + 1 &&
      latest.nodes.length === work.projected.size &&
      isDeepStrictEqual(
        new Map(latest.nodes.map((n) => [n.id, n])),
        work.projected,
      )
    );
  if (work.commands.some((c) => c.kind === "outdent" || needsJournal(c)))
    return (
      latest.seq === originalSeq + work.commands.length &&
      latest.nodes.length === work.projected.size &&
      isDeepStrictEqual(
        projectedRows(latest.nodes),
        projectedRows([...work.projected.values()]),
      )
    );
  const tree = buildTreeIndex([...latest.nodes]);
  return (
    tree.byId.size === latest.nodes.length &&
    work.commands.every(({ kind, id }) => {
      const remote = tree.byId.get(id);
      const local = work.projected.get(id);
      if (!local || remote?.mirrorOf !== null) return false;
      if (kind === "text") return remote.text === local.text;
      const { parentId } = local;
      return (
        remote.parentId === parentId &&
        (parentId === null || tree.byId.get(parentId)?.mirrorOf === null) &&
        !chainDisagreements(childrenOf(tree, parentId)).length
      );
    })
  );
}

function session(
  name: typeof client.Type,
  account: string,
  request: Transport,
  directory: string,
) {
  const bases = new Map<string, Ticket>();

  function ready(snapshot: Base) {
    const base = crypto.randomUUID();
    bases.set(base, { snapshot });
    return { state: "ready", base, nodes: snapshot.nodes } as const;
  }

  async function ordered(
    base: string,
    nodes: readonly Node[],
    commands: readonly Command[],
    snapshot?: Base,
  ) {
    const invalid = () =>
      reopen(
        "The edits don’t match supported moves, outdents, Quick add, mirrors, completion or text changes. Keep this copy and open the shared test outline again.",
      );
    const blocked = () =>
      reopen(
        "The shared outline changed. Some earlier edits may have synced. Keep this copy and open the shared test outline again.",
      );
    const pending = () =>
      error("Couldn’t confirm sync. Try again with the same edits.");
    const submitted = new Map(nodes.map((n) => [n.id, n]));
    if (
      submitted.size !== nodes.length ||
      !commands.some((c) => c.kind !== "text")
    )
      return invalid();
    const work = {
      base,
      client: name,
      commands,
      projected: submitted,
      snapshot,
    };
    const path = join(directory, `ordered-${digest(base)}.sqlite`);
    let box;
    try {
      // Once staged, SQLite is the only authority, including before a restart.
      // Never reconstruct a missing branch from submitted rows or a fresh pull.
      box = openJoint(path, account, request, work);
      bases.delete(base);
      while (true) {
        const result = await box.send();
        if (result.state === "empty") break;
        if (result.state === "draft" || result.state === "blocked")
          return blocked();
        if (result.state !== "saved") return pending();
      }
      const latest = await pull(request, account).catch(() => undefined);
      if (!latest) return pending();
      const result = box.finish(latest, (seq) =>
        stillVisible(work, latest, seq),
      );
      if (result === "blocked") return blocked();
      if (result === "pending") return pending();
      return ready(latest);
    } catch {
      return snapshot && !box ? invalid() : blocked();
    } finally {
      box?.close();
    }
  }

  async function handle(input: typeof Input.Type) {
    if (input.action === "open") return ready(await pull(request, account));
    const ticket = bases.get(input.base);
    if (input.action === "check") {
      if (!ticket) return { state: "expired" } as const;
      return {
        state: (await changed(request, ticket.snapshot))
          ? "changed"
          : "unchanged",
      } as const;
    }
    // A ticket can have exactly one protocol. A text-only resolution must
    // never jump a refused move or silently resume its dependent suffix.
    if (input.action === "sync" && input.commands && !ticket?.submission)
      return ordered(input.base, input.nodes, input.commands, ticket?.snapshot);
    if (!ticket)
      return reopen(
        "This copy can no longer sync. Keep your edits and open the shared test outline again.",
      );
    if (input.action === "sync" && input.commands)
      return reopen(
        "Retry sync with the same edits you last sent to the shared test outline.",
      );
    let work = ticket.submission;
    // Compare against the last local text, including a revert to the original.
    // Only text advances; keep the original timeline, sequence and metadata.
    const before = work?.local ?? ticket.snapshot;
    const delta = diff(before, input.nodes);
    if (!delta)
      return error(
        "Only text on unlocked source rows may change. Keep all rows and metadata.",
      );

    // One unresolved book must not block a new Open or lend its drafts to it.
    const outbox = () =>
      (ticket.box ??= openOutbox(
        join(directory, `${name}-${crypto.randomUUID()}.sqlite`),
        account,
        request,
      ));
    // diff puts every row in snapshot order. Without a client revision number,
    // a return to a retired submission is indistinguishable from a late retry.
    const key = JSON.stringify(delta.nodes.map((n) => n.text));
    if (!work || work.key !== key) {
      if (input.action === "resolve") return expiredReview();
      if (work?.retired.has(key))
        return reopen(
          "These edits match an earlier sync. Keep your copy and open the shared test outline again.",
        );
      if (work && !work.review)
        return reopen(
          "Retry sync with the same edits you last sent to the shared test outline.",
        );

      // Only an outstanding review can be revised. Append continuations as
      // drafts, never as automatic writes, before expiring the old choices.
      const additions = delta.changes.map((n) =>
        prepare(before, name, n.id, delta.nodes),
      );
      if (additions.length)
        outbox().appendAll(additions, work ? "draft" : "pending");
      const retired = work?.retired ?? new Set<string>();
      if (work) retired.add(work.key);
      const edits =
        work?.edits ?? new Map<string, ReturnType<typeof prepare>>();
      for (const edit of additions) edits.set(edit.storedText.id, edit);
      work = {
        key,
        retired,
        local: { ...before, nodes: delta.nodes },
        edits,
        accepted: new Map(),
      };
      ticket.submission = work;
    }
    if (input.action === "resolve") {
      const prior = work.accepted.get(input.review);
      if (prior !== undefined) {
        if (prior !== input.choice)
          return error("A different choice was already confirmed.");
      } else {
        if (work.review?.token !== input.review) return expiredReview();
        const result = await work.review.value.confirm(input.choice);
        if (result === "unavailable")
          return error("Cannot keep this text on a missing or read-only note.");
        if (result === "discarded") work.edits.delete(work.review.note);
        if (result !== "changed") work.accepted.set(input.review, input.choice);
        work.review = undefined;
      }
    }
    if (ticket.box) {
      for (const id of work.edits.keys()) {
        const outcome = await ticket.box.send(id);
        if (
          outcome.state === "pending" ||
          outcome.state === "busy" ||
          outcome.state === "obsolete"
        )
          return error("Couldn’t confirm sync. Try again with the same edits.");
      }
    }
    // The app may have missed our ready reply, or another edit may have
    // landed during review. Preserve superseded text for review, never resend
    // a retired intent or undo an explicit Use server.
    const latest = await pull(request, account);
    const waiting = new Set(
      ticket.box?.list().map((row) => row.edit.storedText.id),
    );
    const superseded = [...work.edits.values()].filter(
      ({ storedText: { id, changes } }) =>
        !waiting.has(id) &&
        latest.nodes.find((row) => row.id === id && row.mirrorOf === null)
          ?.text !== changes.text,
    );
    if (superseded.length) outbox().appendAll(superseded, "draft");
    const next = ticket.box?.list()[0];
    if (!next) {
      ticket.box?.close();
      ticket.box = undefined;
      return ready(latest);
    }
    const note = next.edit.storedText.id;
    const value = await outbox().review(note);
    const review = crypto.randomUUID();
    work.review = { note, token: review, value };
    const { mine, server, canKeep } = value;
    return { state: "conflict", note, review, mine, server, canKeep } as const;
  }
  return {
    handle,
    close() {
      for (const ticket of bases.values()) ticket.box?.close();
    },
  };
}

const policy = [
  "default-src 'none'",
  "connect-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "sandbox allow-same-origin allow-scripts allow-downloads allow-modals",
].join("; ");

export async function serveLab(
  directory: string,
  account: string,
  ios: Transport,
  web: Transport,
  port = 0,
) {
  const root = join(import.meta.dir, "../web");
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (
      entry.isFile() &&
      /^[a-zA-Z0-9_-]+\.(html|js|css|wasm|ttf|woff2|png)$/.test(entry.name)
    )
      files.set(`/${entry.name}`, join(root, entry.name));
  }
  await seed(ios, account);
  const sessions = {
    ios: session("ios", account, ios, directory),
    web: session("web", account, web, directory),
  };
  // Serialize both sessions so the review check and delivery cannot be
  // interleaved by a second HTTP call to this lab.
  let lane = Promise.resolve();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    development: false,
    maxRequestBodySize: 2 * 1024 * 1024,
    async fetch(req, instance) {
      const host = `127.0.0.1:${instance.port}`;
      const origin = `http://${host}`;
      const url = new URL(req.url);
      const headers = {
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": policy,
      };
      const fail = (status: number, message: string) =>
        Response.json(error(message), { status, headers });
      if (
        req.headers.get("host") !== host ||
        url.origin !== origin ||
        (req.headers.has("origin") && req.headers.get("origin") !== origin)
      )
        return fail(403, "Loopback only.");
      if (url.pathname !== "/lab") {
        const file = files.get(
          url.pathname === "/" ? "/index.html" : url.pathname,
        );
        if (!file || !["GET", "HEAD"].includes(req.method))
          return fail(404, "Not found.");
        return new Response(Bun.file(file), { headers });
      }
      if (req.method !== "POST") return fail(405, "POST required.");
      if (req.headers.get("x-blood-lab") !== "1")
        return fail(403, "Lab header required.");
      if (
        req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      )
        return fail(415, "JSON required.");
      let input: typeof Input.Type;
      try {
        input = parse(await req.json());
      } catch {
        return fail(400, "Invalid lab request.");
      }
      const run = lane.then(() => sessions[input.client].handle(input));
      lane = run.then(
        () => undefined,
        () => undefined,
      );
      const result = await run.catch(() =>
        input.action === "check"
          ? null
          : error("Sync was interrupted. Try again with the same edits."),
      );
      if (result === null) return new Response(null, { status: 503, headers });
      return Response.json(result, { headers });
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    async close() {
      await server.stop(true);
      await lane;
      sessions.ios.close();
      sessions.web.close();
    },
  };
}

if (import.meta.main) {
  const directory = await mkdtemp(join(import.meta.dir, "lab-"));
  try {
    const worker = await start(directory);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const server = await serveLab(directory, worker.account, ios, web);
      console.log(`Disposable Blood sync lab listening at ${server.origin}`);
      await new Promise<void>((resolve) => {
        process.once("SIGINT", () => resolve());
        process.once("SIGTERM", () => resolve());
      });
      await server.close();
    } finally {
      await worker.close();
    }
  } finally {
    await rm(directory, { recursive: true });
  }
}
