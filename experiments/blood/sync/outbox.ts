import { Database } from "bun:sqlite";
import { Effect, Schema } from "effect";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { chainDisagreements } from "../../../src/data/sibling-chain";
import {
  buildTreeIndex,
  childrenOf,
  isNodeLocked,
} from "../../../src/data/tree";
import {
  NodeSchema,
  OutlineSeqSchema,
  type Node,
} from "../../../src/data/wire-schema";
import { StoredActionBody, StoredTextBody } from "../../../worker/wire";
import { pull, type Base, type Transport } from "./client";
import {
  blood,
  capture,
  Complete,
  complete,
  Insert,
  Mirror,
  mirror,
  MoveBefore,
  quickAdd,
  RemoveMirror,
  removeMirror,
  Split,
  split,
  splice,
} from "./move";

export { pull };
export type Book = Base & { revision?: string };
const strict = { onExcessProperty: "error" } as const;
const decodeNodes = Schema.decodeUnknownSync(Schema.Array(NodeSchema), strict);
const Outdent = Schema.Struct({
  kind: Schema.tag("outdent"),
  id: Schema.NonEmptyString,
});
export const Command = Schema.Union([
  Schema.Struct({
    kind: Schema.tag("text"),
    id: Schema.NonEmptyString,
    text: Schema.String.check(Schema.isMaxLength(16_384)),
  }),
  MoveBefore,
  Schema.Struct({
    kind: Schema.tag("move"),
    id: Schema.NonEmptyString,
    to: Schema.NullOr(Schema.NonEmptyString),
  }),
  Outdent,
  Insert,
  Split,
  Mirror,
  RemoveMirror,
  Complete,
]);
export type Command = typeof Command.Type;
export const needsJournal = (command: Command) =>
  command.kind === "insert" ||
  command.kind === "split" ||
  command.kind === "mirror" ||
  command.kind === "removeMirror" ||
  command.kind === "complete" ||
  "before" in command;
const createdId = (command: Command) =>
  command.kind === "insert" ||
  command.kind === "split" ||
  command.kind === "mirror"
    ? command.id
    : null;
const decodeCommands = Schema.decodeUnknownSync(
  Schema.NonEmptyArray(Command).check(Schema.isMaxLength(128)),
  strict,
);
// The branch keeps this compact index even as intents retire. Check the
// remaining bodies against it before releasing any prefix, including text.
const Slot = Schema.Struct({
  createdId: Schema.NullOr(Insert.fields.id),
  digest: Schema.NonEmptyString,
});
const decodeJournal = Schema.decodeUnknownSync(
  Schema.NonEmptyArray(Slot).check(Schema.isMaxLength(128)),
  strict,
);
export const digest = (body: string) =>
  createHash("sha256").update(body).digest("hex");

// Local intent only. The live batch is frozen separately once all preceding
// commands have committed, including their Worker-assigned updatedAt values.
const Exact = Schema.Struct({
  timeline: StoredActionBody.fields.timeline,
  receipt: StoredActionBody.fields.receipt,
  clientId: Schema.NonEmptyString,
  exact: Schema.Struct({
    command: Schema.Union([
      Outdent,
      Insert,
      Split,
      Mirror,
      RemoveMirror,
      Complete,
      MoveBefore,
    ]),
    projected: Schema.Array(NodeSchema),
  }),
});
const decodeBody = Schema.decodeUnknownSync(
  Schema.Union([StoredTextBody, StoredActionBody, Exact]),
  strict,
);

function decode(body: string) {
  const edit = decodeBody(JSON.parse(body));
  if (!edit.clientId || edit.receipt.creates)
    throw new Error("Invalid stored identity");
  if ("exact" in edit) return edit;
  if ("storedText" in edit) {
    const { expectedText, changes } = edit.storedText;
    if (
      changes.text === expectedText ||
      changes.text.length > 16_384 ||
      /[\ud800-\udfff]/u.test(changes.text)
    )
      throw new Error("Invalid text change");
    return edit;
  }
  const action = edit.storedAction;
  if (
    action.kind !== "move" ||
    action.parentId === action.fromParentId ||
    action.nodeId === action.parentId ||
    action.nodeId === action.fromParentId
  )
    throw new Error("Unsupported stored move");
  return { ...edit, storedAction: action };
}

function planExact(
  nodes: Base["nodes"],
  command: typeof Exact.Type.exact.command,
) {
  if (command.kind === "complete") return complete(nodes, command);
  if (command.kind === "split") return split(nodes, command);
  if (command.kind === "mirror") return mirror(nodes, command);
  if (command.kind === "removeMirror") return removeMirror(nodes, command);
  return command.kind === "insert"
    ? quickAdd(nodes, command)
    : splice(nodes, command);
}

function project(nodes: Base["nodes"], command: Command) {
  if (command.kind === "outdent" || needsJournal(command)) {
    const after = planExact(nodes, command).nodes;
    return { nodes: after, intent: { exact: { command, projected: after } } };
  }
  const tree = buildTreeIndex([...nodes]);
  const { id } = command;
  const source = tree.byId.get(id);
  if (
    tree.byId.size !== nodes.length ||
    source?.mirrorOf !== null ||
    isNodeLocked(tree, id)
  )
    throw new Error("Expected a unique, unlocked source");
  if (command.kind === "text") {
    const { text } = command;
    return {
      nodes: nodes.map((n) => (n.id === id ? { ...n, text } : n)),
      intent: {
        storedText: {
          id,
          expectedText: source.text,
          changes: { text, updatedAt: Date.now() },
        },
      },
    };
  }
  const { to } = command;
  if (
    to !== null &&
    (tree.byId.get(to)?.mirrorOf !== null || isNodeLocked(tree, to))
  )
    throw new Error("Missing or locked destination");
  const after = blood(nodes, { id, to });
  const action = after && capture(nodes, after, id);
  if (!after || !action || action.parentId !== to)
    throw new Error("Unsupported move");
  return { nodes: after, intent: { storedAction: action } };
}

type Branch = {
  timeline: string;
  seq: number;
  seen: number;
  expected: number;
  confirmed: string;
  nodes: string | null;
  journal: string | null;
};
type Row = {
  receipt: string;
  body: string;
  conflict: string | null;
  wire: string | null;
};

// Local Blood edits preserve timestamps; text and move commits can stamp them.
// Ignore only this field when comparing a local projection to a proven prefix.
export function projectedRows(nodes: readonly Node[]) {
  return new Map(nodes.map((n) => [n.id, { ...n, updatedAt: 0 }]));
}

export type Ordered = {
  base: string;
  client: string;
  commands: readonly Command[];
  projected: Map<string, Node>;
  snapshot?: Base; // Only supplied by the original, unused Open ticket.
};
const decodeTicket = Schema.decodeUnknownSync(
  Schema.Tuple([
    Schema.Struct({ expires: Schema.Int, checksum: Schema.String }),
  ]),
  strict,
);

export function openOutbox(
  path: string,
  account: string,
  request: Transport,
  ticket?: Ordered,
) {
  if (!account) throw new Error("Missing account");
  const create = !ticket || !!ticket.snapshot;
  const db = new Database(path, { create, readwrite: true, strict: true });
  try {
    return connect(db, account, request, ticket);
  } catch (cause) {
    db.close();
    throw cause;
  }
}

function connect(
  db: Database,
  account: string,
  request: Transport,
  ticket?: Ordered,
) {
  db.run("PRAGMA synchronous = FULL");
  if (!ticket || ticket.snapshot) {
    db.run(`CREATE TABLE IF NOT EXISTS branches (
    account TEXT PRIMARY KEY, timeline TEXT NOT NULL, seq INTEGER NOT NULL,
    seen INTEGER NOT NULL, nodes TEXT, expected INTEGER NOT NULL, confirmed TEXT NOT NULL,
    journal TEXT
  )`);
    db.run(`CREATE TABLE IF NOT EXISTS intents (
    position INTEGER PRIMARY KEY, account TEXT NOT NULL, receipt TEXT NOT NULL UNIQUE,
    body TEXT NOT NULL, conflict TEXT, wire TEXT
  )`);
  }
  const branch = db.query<Branch, [string]>(
    "SELECT timeline,seq,seen,nodes,expected,confirmed,journal FROM branches WHERE account=?",
  );
  const queue = db.query<Row, [string]>(
    "SELECT receipt,body,conflict,wire FROM intents WHERE account=? ORDER BY position",
  );
  // One private DB per ordered submission. The caller supplies the full frozen
  // submission on every retry; keep its fingerprint, not the bearer base or a
  // second copy of the book. Include every remaining receipt, position and
  // frozen wire, even on move branches without a Quick add journal.
  const identity =
    ticket &&
    digest(
      JSON.stringify([
        account,
        ticket.client,
        ticket.base,
        ticket.commands,
        [...ticket.projected.keys()]
          .sort()
          .map((id) => ticket.projected.get(id)),
      ]),
    );
  const checksum = (expires: number) =>
    digest(
      JSON.stringify([
        identity,
        expires,
        db.query("SELECT * FROM branches ORDER BY account").all(),
        db.query("SELECT * FROM intents ORDER BY position").all(),
      ]),
    );
  // Check before changing SQLite and checkpoint in the same transaction as
  // wire creation, conflict or retirement. Never hold a lock across HTTP.
  function guarded<T>(run: () => T) {
    return db.transaction(() => {
      if (!ticket) return run();
      const [row] = decodeTicket(db.query("SELECT * FROM ticket").all());
      if (row.expires <= Date.now() || row.checksum !== checksum(row.expires))
        throw new Error("Invalid or expired ordered submission");
      const result = run();
      const next = checksum(row.expires);
      if (next !== row.checksum) db.run("UPDATE ticket SET checksum=?", [next]);
      return result;
    }).immediate;
  }
  const read = db.transaction(() => {
    const saved = branch.get(account);
    const rows = queue.all(account).map(({ receipt, body, conflict, wire }) => {
      const edit = decode(body);
      if (
        !saved ||
        receipt !== edit.receipt.id ||
        edit.timeline !== saved.timeline ||
        edit.receipt.since !== saved.seq
      )
        throw new Error("Receipt mismatch");
      return { edit, body, conflict, wire };
    });
    const tail = rows.at(-1);
    if (!tail && !saved?.nodes) return { saved, rows, book: null };
    if (!tail || !saved?.nodes) throw new Error("Broken branch");
    const book: Book = {
      account,
      timeline: saved.timeline,
      seq: saved.seq,
      nodes: decodeNodes(JSON.parse(saved.nodes)),
      revision: tail.edit.receipt.id,
    };
    return { saved, rows, book };
  });

  // All commands in a submission become durable together. They are NOT one
  // server transaction. Always continue the tail, even after a prefix retires.
  const append = db.transaction(
    (base: Book, clientId: string, ...commands: Command[]): Book => {
      if (base.account !== account) throw new Error("Account changed");
      const { saved, rows, book } = read();
      if (rows[0]?.conflict) throw new Error("Blocked branch");
      const { timeline, seq } = base;
      if (
        book
          ? !isDeepStrictEqual(book, base)
          : base.revision !== undefined ||
            (saved && (saved.timeline !== timeline || seq < saved.seen))
      )
        throw new Error("Stale local book");
      let nodes = decodeNodes(base.nodes);
      let revision: string | undefined;
      const steps = decodeCommands(commands);
      if (
        steps.length !== 1 &&
        steps.some((step) => step.kind === "removeMirror")
      )
        throw new Error("Mirror removal must be submitted alone");
      const sealed = steps.some(needsJournal);
      // Positional moves, new rows and completion share one confirmed
      // prefix. Never admit a legacy append or outdent into that journal.
      if (
        (book && (saved?.journal || sealed)) ||
        (sealed &&
          steps.some((step) => step.kind !== "text" && !needsJournal(step)))
      )
        throw new Error("Expected one sealed journal with compatible commands");
      const journal: (typeof Slot.Type)[] = [];
      for (const command of steps) {
        const next = project(nodes, command);
        revision = crypto.randomUUID();
        const body = JSON.stringify({
          timeline,
          receipt: { id: revision, since: seq },
          clientId,
          ...next.intent,
        });
        decode(body);
        if (sealed)
          journal.push({
            createdId: createdId(command),
            digest: digest(body),
          });
        db.run("INSERT INTO intents(account,receipt,body) VALUES (?,?,?)", [
          account,
          revision,
          body,
        ]);
        nodes = next.nodes;
      }
      db.run(
        `INSERT INTO branches(account,timeline,seq,seen,nodes,expected,confirmed,journal) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(account) DO UPDATE SET seq=excluded.seq,seen=excluded.seen,nodes=excluded.nodes,
      expected=excluded.expected,confirmed=excluded.confirmed,journal=excluded.journal`,
        [
          account,
          timeline,
          seq,
          saved && book ? saved.seen : seq,
          JSON.stringify(nodes),
          saved && book ? saved.expected : seq,
          saved && book ? saved.confirmed : JSON.stringify(base.nodes),
          sealed ? JSON.stringify(journal) : null,
        ],
      );
      return { account, timeline, seq, nodes, revision };
    },
  ).immediate;

  const snapshot = ticket?.snapshot;
  if (snapshot && ticket) {
    db.transaction(() => {
      db.run(
        "CREATE TABLE ticket (expires INTEGER NOT NULL, checksum TEXT NOT NULL)",
      );
      const local = append(snapshot, ticket.client, ...ticket.commands);
      const projected = new Map(local.nodes.map((n) => [n.id, n]));
      if (!isDeepStrictEqual(projected, ticket.projected))
        throw new Error("Invalid ordered projection");
      const expires = Date.now() + 24 * 60 * 60 * 1000;
      db.run("INSERT INTO ticket VALUES (?,?)", [expires, checksum(expires)]);
    }).immediate();
  }

  // Only the confirmed base or a contiguous prefix can supply a full-row
  // batch. Never advance baseSeq to a peer's read, even after a slot ABA.
  const prepare = guarded(() => {
    const { saved, rows } = read();
    const head = rows[0];
    if (!head || !saved) return { state: "empty" } as const;
    if (head.conflict) return { state: "blocked" } as const;
    const stale = () => {
      db.run(
        "UPDATE intents SET conflict='stale' WHERE account=? AND receipt=?",
        [account, head.edit.receipt.id],
      );
      return { state: "draft", reason: "stale" } as const;
    };
    const { edit } = head;
    const journal =
      saved.journal === null ? null : decodeJournal(JSON.parse(saved.journal));
    if ((journal || "exact" in edit) && saved.seen !== saved.expected)
      return stale();
    if (
      !journal &&
      rows.some(
        ({ edit }) => "exact" in edit && needsJournal(edit.exact.command),
      )
    )
      return stale();
    const retired = saved.expected - saved.seq;
    if (
      journal &&
      (retired < 0 ||
        retired + rows.length !== journal.length ||
        rows.some((row, i) => {
          const slot = journal[retired + i];
          if (
            !slot ||
            slot.digest !== digest(row.body) ||
            (i > 0 && row.wire !== null)
          )
            return true;
          if ("storedText" in row.edit) return slot.createdId !== null;
          if (!("exact" in row.edit)) return true;
          const { command } = row.edit.exact;
          return (
            !needsJournal(command) ||
            (command.kind === "removeMirror" && journal.length !== 1) ||
            slot.createdId !== createdId(command)
          );
        }))
    )
      return stale();
    let body: string;
    let exact: readonly Node[] | undefined;
    if ("exact" in edit) {
      const { command, projected } = edit.exact;
      const before = decodeNodes(JSON.parse(saved.confirmed));
      const { nodes, ops } = planExact(before, command);
      // Standalone deletion has no earlier PATCH that could restamp a row.
      if (
        command.kind === "removeMirror"
          ? !isDeepStrictEqual(nodes, projected)
          : nodes.length !== projected.length ||
            !isDeepStrictEqual(projectedRows(nodes), projectedRows(projected))
      )
        return stale();
      exact = nodes;
      body = JSON.stringify({
        ops,
        baseSeq: saved.seen,
        batchId: edit.receipt.id,
      });
    } else if (journal && "storedText" in edit) {
      // Every retired slot proved exactly one frame. Only that confirmed
      // prefix gives a birth sequence; later pulls must never replace it.
      const { id, expectedText, changes } = edit.storedText;
      const birth = journal.findIndex((slot) => slot.createdId === id);
      if (birth >= retired) return stale();
      const since = birth < 0 ? saved.seq : saved.seq + birth + 1;
      const before = decodeNodes(JSON.parse(saved.confirmed));
      if (before.find((n) => n.id === id)?.text !== expectedText)
        return stale();
      exact = before.map((n) => (n.id === id ? { ...n, ...changes } : n));
      body = JSON.stringify({ ...edit, receipt: { ...edit.receipt, since } });
    } else {
      if (head.wire !== null) return stale();
      return { head, seen: saved.seen };
    }
    if (head.wire === null) {
      db.run("UPDATE intents SET wire=? WHERE account=? AND receipt=?", [
        body,
        account,
        head.edit.receipt.id,
      ]);
    } else if (head.wire !== body) return stale();
    return {
      head: { ...head, wire: head.wire ?? body },
      seen: saved.seen,
      exact,
    };
  });

  let busy = false;
  async function send() {
    if (busy) return { state: "busy" } as const;
    const attempt = prepare();
    if ("state" in attempt) return attempt;
    const { head, seen, exact } = attempt;
    busy = true;
    try {
      const result = await deliver(request, account, head, seen, exact).pipe(
        Effect.scoped,
        Effect.timeout("8 seconds"),
        Effect.orElseSucceed(() => ({ state: "pending" }) as const),
        Effect.runPromise,
      );
      return guarded(() => {
        // No lock spans HTTP. A delayed reply cannot consume or block a
        // successor, including one of the other kind or on another node.
        const current = queue.get(account);
        if (!current || current.conflict || current.body !== head.body)
          return { state: "obsolete" } as const;
        if (result.state === "draft") {
          db.run(
            "UPDATE intents SET conflict=? WHERE account=? AND receipt=?",
            [result.reason, account, current.receipt],
          );
        } else if (result.state === "saved") {
          db.run("DELETE FROM intents WHERE account=? AND receipt=?", [
            account,
            current.receipt,
          ]);
          db.run(
            `UPDATE branches SET seen=?, expected=expected+1, confirmed=?, nodes=CASE WHEN EXISTS
            (SELECT 1 FROM intents WHERE account=?) THEN nodes ELSE NULL END WHERE account=?`,
            [result.seen, JSON.stringify(result.confirmed), account, account],
          );
          return {
            state: "saved",
            ack: result.ack,
            seen: result.seen,
          } as const;
        }
        return result;
      })();
    } finally {
      busy = false;
    }
  }
  return {
    append,
    send,
    finish(latest: Base, visible: (originalSeq: number) => boolean) {
      return guarded(() => {
        const saved = branch.get(account);
        if (
          !ticket ||
          !saved ||
          saved.nodes !== null ||
          queue.get(account) ||
          saved.expected !== saved.seq + ticket.commands.length
        )
          throw new Error("Incomplete ordered history");
        if (latest.timeline === saved.timeline && latest.seq < saved.seen)
          return "pending" as const;
        if (latest.timeline !== saved.timeline || !visible(saved.seq)) {
          // A later peer revert cannot revive a superseded ready response.
          db.run("DELETE FROM ticket");
          return "blocked" as const;
        }
        db.run("UPDATE branches SET seen=? WHERE account=?", [
          latest.seq,
          account,
        ]);
        return "ready" as const;
      })();
    },
    local: () => read().book,
    list: () => read().rows,
    close: () => db.close(),
  };
}

const ackText = Schema.decodeUnknownEffect(
  Schema.Struct({ ok: Schema.Literal(true), seq: OutlineSeqSchema }),
  strict,
);
const ackMove = Schema.decodeUnknownEffect(
  Schema.Struct({ seq: OutlineSeqSchema }),
  strict,
);

const deliver = Effect.fn("Joint.deliver")(function* (
  request: Transport,
  account: string,
  {
    body,
    edit,
    wire,
  }: { body: string; edit: ReturnType<typeof decode>; wire: string | null },
  seen: number,
  exact?: readonly Node[],
) {
  const text = "storedText" in edit;
  const batch = "exact" in edit;
  if (batch && (!wire || !exact))
    return { state: "draft", reason: "stale" } as const;
  const signal = yield* Effect.abortSignal;
  const response = yield* Effect.tryPromise(() =>
    request("/api/nodes", {
      method: text ? "PATCH" : "POST",
      headers: batch
        ? {
            "content-type": "application/json",
            "x-dotflowy-expected-account": account,
            "x-dotflowy-timeline": edit.timeline,
            "x-dotflowy-numbered": "true",
          }
        : {
            "content-type": "application/json",
            "x-dotflowy-account": account,
          },
      signal,
      body: wire ?? body,
    }),
  );
  const { status } = response;
  if (status === 409 || status === 423 || (batch && status === 412))
    return {
      state: "draft",
      reason: status === 423 ? "locked" : "stale",
      status,
    } as const;
  if (status !== 200) return { state: "pending", status } as const;
  const data: unknown = yield* Effect.tryPromise(() => response.json());
  const { seq: ack } = text ? yield* ackText(data) : yield* ackMove(data);
  // `seen` may have advanced past the branch's immutable `since`. No new
  // head could have been sent before its predecessor's covering snapshot.
  if (ack <= seen || (batch && ack !== seen + 1))
    return { state: "pending" } as const;
  const latest = yield* Effect.tryPromise(() =>
    pull((url, init) => request(url, { ...init, signal }), account),
  );
  if (latest.timeline !== edit.timeline)
    return { state: "draft", reason: "timeline", ack } as const;
  if (latest.seq < ack) return { state: "pending", ack } as const;
  const tree = buildTreeIndex([...latest.nodes]);
  if (tree.byId.size !== latest.nodes.length)
    return { state: "pending", ack } as const;
  const superseded = { state: "draft", reason: "superseded", ack } as const;
  if (batch || exact) {
    if (
      !exact ||
      ack !== seen + 1 ||
      latest.seq !== ack ||
      !isDeepStrictEqual(tree.byId, new Map(exact.map((n) => [n.id, n])))
    )
      return { state: "draft", reason: "committed-review", ack } as const;
  } else if (text) {
    const node = tree.byId.get(edit.storedText.id);
    if (node?.mirrorOf !== null || node.text !== edit.storedText.changes.text)
      return superseded;
  } else {
    const { nodeId, parentId } = edit.storedAction;
    const node = tree.byId.get(nodeId);
    if (
      node?.mirrorOf !== null ||
      node.parentId !== parentId ||
      (parentId !== null && tree.byId.get(parentId)?.mirrorOf !== null) ||
      chainDisagreements(childrenOf(tree, parentId)).length
    )
      return superseded;
  }
  return {
    state: "saved",
    ack,
    seen: latest.seq,
    confirmed: latest.nodes,
  } as const;
});
