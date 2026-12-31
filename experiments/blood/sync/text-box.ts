import { Database } from "bun:sqlite";

import { buildTreeIndex, isNodeLocked } from "../../../src/data/tree";
import { decodeDraft, deliver, pull, type Transport } from "./client";

type Edit = ReturnType<typeof decodeDraft>;
type State = "pending" | "draft" | "retained";
type Row = { note: string; receipt: string; state: State; payload: string };

// One FIFO per account/note. The immutable payload, not the editor at retry
// time, determines every byte of the write. Never hold SQLite across HTTP.
export function openOutbox(path: string, account: string, request: Transport) {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA synchronous = FULL");
  db.run(`CREATE TABLE IF NOT EXISTS outbox (
    position INTEGER PRIMARY KEY, account TEXT NOT NULL, note TEXT NOT NULL,
    receipt TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','draft','retained'))
  )`);
  const query = db.query<Row, [string, string | null]>(
    `SELECT note, receipt, state, payload FROM outbox
     WHERE account = ?1 AND (?2 IS NULL OR note = ?2) ORDER BY position`,
  );
  function list(note?: string) {
    return query.all(account, note ?? null).map((row) => {
      const edit = decodeDraft(JSON.parse(row.payload));
      if (
        edit.account !== account ||
        edit.storedText.id !== row.note ||
        edit.receipt.id !== row.receipt
      )
        throw new Error("Outbox identity mismatch");
      return { state: row.state, edit };
    });
  }
  function insert(edit: Edit, state: State) {
    db.run(
      `INSERT INTO outbox(account,note,receipt,payload,state) VALUES (?,?,?,?,?)`,
      [
        account,
        edit.storedText.id,
        edit.receipt.id,
        JSON.stringify(edit),
        state,
      ],
    );
  }
  function enqueue(input: Edit, state: "pending" | "draft") {
    const edit = decodeDraft(input);
    if (edit.account !== account) throw new Error("Account changed");
    const tail = list(edit.storedText.id).at(-1);
    if (
      tail &&
      (tail.edit.timeline !== edit.timeline ||
        tail.edit.receipt.since !== edit.receipt.since ||
        tail.edit.storedText.changes.text !== edit.storedText.expectedText)
    )
      throw new Error("Stale local edit; reopen the current draft");
    insert(edit, tail?.state ?? state);
  }
  // Admit a submitted book all at once, before sending any of its receipts.
  const appendAll = db.transaction(
    (edits: readonly Edit[], state: "pending" | "draft" = "pending") => {
      for (const edit of edits) enqueue(edit, state);
    },
  ).immediate;
  const append = (edit: Edit) => appendAll([edit]);

  const active = new Set<string>();
  async function send(note: string) {
    if (active.has(note)) return { state: "busy" } as const;
    const head = () => list(note).find((row) => row.state !== "retained");
    const first = head();
    if (!first) return { state: "empty" } as const;
    if (first.state === "draft") return { state: "blocked" } as const;
    const receipt = first.edit.receipt.id;
    active.add(note);
    try {
      const result = await deliver(request, first.edit);
      return db
        .transaction(() => {
          // A different host may have already settled this exact receipt. A
          // delayed completion must never retire or block the new head.
          const now = head();
          if (now?.state !== "pending" || now.edit.receipt.id !== receipt)
            return { state: "obsolete" } as const;
          if (result.state === "saved") {
            db.run(
              `DELETE FROM outbox WHERE account=? AND note=? AND
            (receipt=? OR state='retained')`,
              [account, note, receipt],
            );
          } else if (result.state === "draft") {
            // Include continuations appended while the head was in flight.
            db.run(
              "UPDATE outbox SET state='draft' WHERE account=? AND note=?",
              [account, note],
            );
          }
          return result;
        })
        .immediate();
    } finally {
      active.delete(note);
    }
  }

  async function review(note: string) {
    const rows = list(note);
    const tail = rows.at(-1)?.edit;
    if (!tail || rows.some((row) => row.state !== "draft"))
      throw new Error("Only a refused draft can be reviewed");
    const base = await pull(request, account);
    const tree = buildTreeIndex([...base.nodes]);
    const remote = tree.byId.get(note);
    const mine = tail.storedText.changes.text;
    const canKeep =
      remote?.mirrorOf === null &&
      base.timeline === tail.timeline &&
      !isNodeLocked(tree, note);
    const confirm = async (choice: "keep-mine" | "use-server") => {
      const latest = await pull(request, account);
      // Deliberately conservative: even a change followed by Undo or a
      // delete/reinsert with identical text invalidates this review.
      if (
        latest.timeline !== base.timeline ||
        latest.seq !== base.seq ||
        latest.nodes.find((n) => n.id === note)?.text !== remote?.text
      )
        return "changed" as const;
      return db
        .transaction(() => {
          const current = list(note);
          if (
            current.length !== rows.length ||
            current.some(
              (row, i) =>
                row.state !== "draft" ||
                row.edit.receipt.id !== rows[i]?.edit.receipt.id,
            )
          )
            return "changed" as const;
          if (choice === "use-server") {
            db.run("DELETE FROM outbox WHERE account=? AND note=?", [
              account,
              note,
            ]);
            return "discarded" as const;
          }
          if (choice !== "keep-mine" || !canKeep || !remote)
            return "unavailable" as const;
          // Keep all reviewed versions until this new, guarded intent has a
          // covering read. Preserve the original identity fence across review.
          db.run(
            "UPDATE outbox SET state='retained' WHERE account=? AND note=?",
            [account, note],
          );
          insert(
            decodeDraft({
              ...tail,
              receipt: { id: crypto.randomUUID(), since: tail.receipt.since },
              storedText: {
                id: note,
                expectedText: remote.text,
                changes: { text: mine, updatedAt: Date.now() },
              },
            }),
            "pending",
          );
          return "queued" as const;
        })
        .immediate();
    };
    return { mine, server: remote?.text ?? null, canKeep, confirm };
  }

  return { list, append, appendAll, send, review, close: () => db.close() };
}
