// One immutable, serializable edit. Storage, scheduling and conflict review are host-owned.
import { Effect, Result, Schema } from "effect";

import {
  NodesFetch,
  sendStoredTextE,
} from "../../../src/data/nodes-client-effect";
import { NodeSchema, OutlineSeqSchema } from "../../../src/data/wire-schema";
import { StoredTextBody } from "../../../worker/wire";

export type Transport = (path: string, init: RequestInit) => Promise<Response>;
const Revision = Schema.Struct({
  timeline: StoredTextBody.fields.timeline,
  seq: OutlineSeqSchema,
});
const decodeRevision = Schema.decodeUnknownSync(Revision);
const decodeSnapshot = Schema.decodeUnknownSync(
  Schema.Struct({ ...Revision.fields, nodes: Schema.Array(NodeSchema) }),
);
async function read(
  request: Transport,
  account: string,
  cursor?: typeof Revision.Type,
) {
  const headers: HeadersInit = { "x-dotflowy-account": account };
  if (cursor) {
    headers["x-dotflowy-timeline"] = cursor.timeline;
    headers["x-dotflowy-since"] = String(cursor.seq);
  }
  const response = await request("/api/nodes", {
    method: "GET",
    headers,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`);
  return response.json();
}
export async function pull(request: Transport, account: string) {
  return { account, ...decodeSnapshot(await read(request, account)) };
}
export type Base = Awaited<ReturnType<typeof pull>>;

// Both a delta (empty when current) and a snapshot fallback carry a revision.
// Never adopt either: the original ticket still guards any later submission.
export async function changed(request: Transport, base: Base) {
  const current = decodeRevision(await read(request, base.account, base));
  return current.timeline !== base.timeline || current.seq !== base.seq;
}

const Draft = Schema.Struct({
  account: Schema.NonEmptyString,
  ...StoredTextBody.fields,
  clientId: Schema.NonEmptyString,
});
export const decodeDraft = Schema.decodeUnknownSync(Draft);

export function prepare(
  base: Base,
  clientId: string,
  id: string,
  edited: readonly (typeof NodeSchema.Type)[],
) {
  const before = base.nodes.find((n) => n.id === id);
  const after = edited.find((n) => n.id === id);
  if (
    !before ||
    !after ||
    before.mirrorOf !== null ||
    before.text === after.text
  )
    throw new Error("Expected a changed source node");
  return decodeDraft({
    account: base.account,
    timeline: base.timeline,
    receipt: { id: crypto.randomUUID(), since: base.seq },
    clientId,
    storedText: {
      id,
      expectedText: before.text,
      changes: { text: after.text, updatedAt: Date.now() },
    },
  });
}

// Only `saved` permits retiring this receipt. Never rebase automatically, even
// if a replacement node with the same ID and text looks like the old source.
export async function deliver(request: Transport, draft: typeof Draft.Type) {
  const { account, timeline, receipt, clientId, storedText } = draft;
  const { id, changes, expectedText } = storedText;
  const reply = await sendStoredTextE(account, {
    timeline,
    receipt,
    clientId,
    nodeId: id,
    expectedText,
    ...changes,
  }).pipe(
    Effect.provideService(NodesFetch, request),
    Effect.result,
    Effect.runPromise,
  );
  if (Result.isFailure(reply)) {
    const error = reply.failure;
    if (error._tag === "NodesResponseError") {
      const { status } = error;
      if (status === 409 || status === 423)
        return { state: "draft", status } as const;
      return { state: "pending", status } as const;
    }
    return { state: "pending", error: error._tag } as const;
  }
  const ack = reply.success.seq;
  // The HTTP receipt may describe an earlier commit, not the visible text.
  const current = await pull(request, account).catch(() => undefined);
  if (!current) return { state: "pending", ack } as const;
  if (current.timeline !== timeline)
    return { state: "draft", reason: "timeline", ack } as const;
  if (ack <= receipt.since || current.seq < ack)
    return { state: "pending", ack } as const;
  const node = current.nodes.find((n) => n.id === id);
  if (node?.mirrorOf !== null || node.text !== changes.text)
    return { state: "draft", reason: "superseded", ack } as const;
  return { state: "saved", ack } as const;
}
