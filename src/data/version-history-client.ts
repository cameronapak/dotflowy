import { Effect, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import type { RestoreVersionBody, VersionHistoryBody } from "../../worker/wire";

import { isProtected } from "../plugins/registry";
import { persistVersionRestoreE, waitForPendingWritesE } from "./api";
import {
  getAppliedSeq,
  recoverySync,
  resyncNodes,
  waitForSeqStrictE,
} from "./collection";
import { shouldQueueEdit } from "./editor-recovery";
import { getHistoryState, waitForPendingCapturesE } from "./history";
import { getLiveNode } from "./live-nodes";
import { NodesResponseError, NodesTransportError } from "./nodes-client-effect";
import { isNodeLocked, type TreeIndex } from "./tree";
import { getTreeIndex } from "./tree-store";
import {
  hasVersionHistory,
  versionHistoryAccount,
} from "./version-history-access";
import {
  type VersionHistoryPage,
  VersionHistoryPageSchema,
} from "./version-history-schema";
import { OutlineSeqSchema } from "./wire-schema";

export type VersionReview = { page: VersionHistoryPage; index: TreeIndex };

const stale = () => new NodesResponseError({ status: 409 });
const acknowledgement = Schema.Struct({ seq: OutlineSeqSchema });

// Both requests contain private data. Never follow redirects, cache responses
// or retry a restore: a lost acknowledgement may conceal a committed edit.
function post<A>(
  account: string,
  path: string,
  body: typeof VersionHistoryBody.Type | typeof RestoreVersionBody.Type,
  schema: Schema.Decoder<A>,
) {
  return Effect.gen(function* () {
    if (versionHistoryAccount() !== account)
      return yield* new NodesResponseError({ status: 412 });
    const request = yield* HttpClientRequest.post(
      new URL(path, location.origin),
      {
        headers: { "x-dotflowy-expected-account": account },
      },
    ).pipe(HttpClientRequest.bodyJson(body));
    const response = yield* HttpClient.execute(request);
    if (response.status !== 200)
      return yield* new NodesResponseError({ status: response.status });
    return yield* HttpClientResponse.schemaBodyJson(schema)(response);
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, {
      cache: "no-store",
      redirect: "error",
    }),
    Effect.timeout("8 seconds"),
    Effect.mapError((cause) =>
      cause instanceof NodesResponseError
        ? cause
        : new NodesTransportError({ cause }),
    ),
  );
}

// An optimistic edit can appear before its write enters the lane, and
// acknowledgement can beat the socket. Compare only after both have settled.
const settle = Effect.gen(function* () {
  yield* waitForPendingCapturesE;
  yield* waitForSeqStrictE(yield* waitForPendingWritesE);
  if (
    shouldQueueEdit() ||
    recoverySync.hasLocalRows() ||
    getHistoryState().busy
  )
    return yield* stale();
}).pipe(Effect.timeout("10 seconds"), Effect.mapError(stale));

function matches(nodeId: string, { index, page }: VersionReview) {
  const node = getLiveNode(nodeId);
  return (
    index === getTreeIndex() &&
    page.seq === getAppliedSeq() &&
    hasVersionHistory(node) &&
    node?.text === page.currentText &&
    index.byId.get(nodeId)?.text === page.currentText &&
    !isProtected(nodeId)
  );
}

export const readVersions = Effect.fn("VersionHistory.read")(function* (
  account: string,
  nodeId: string,
  previous?: VersionReview,
) {
  yield* settle;
  const seq = getAppliedSeq();
  const cursor = previous?.page.nextCursor;
  if (previous && (!cursor || !matches(nodeId, previous)))
    return yield* stale();
  const page = yield* post(
    account,
    "/api/version-history",
    cursor ? { nodeId, cursor } : { nodeId },
    VersionHistoryPageSchema,
  );
  // Retiring the optimistic overlay can replace the tree wrapper after the
  // echo. Pin it when the first comparison is ready, then never rebase it.
  const index = previous?.index ?? getTreeIndex();
  if (
    versionHistoryAccount() !== account ||
    page.seq !== seq ||
    !matches(nodeId, { index, page }) ||
    (cursor && cursor.timeline !== page.timeline) ||
    (page.nextCursor &&
      (page.nextCursor.nodeId !== nodeId ||
        page.nextCursor.timeline !== page.timeline))
  )
    return yield* stale();
  return { index, page };
});

export const restoreVersion = Effect.fn("VersionHistory.restore")(function* (
  account: string,
  nodeId: string,
  review: VersionReview,
  version: { seq: number; opIndex: number; side: "before" | "after" },
) {
  yield* settle;
  if (!matches(nodeId, review)) return yield* stale();
  if (isNodeLocked(review.index, nodeId))
    return yield* new NodesResponseError({ status: 423 });
  const { seq, opIndex, side } = version;
  const { seq: expectedSeq, timeline } = review.page;
  const ack = yield* persistVersionRestoreE(
    account,
    Effect.suspend(() => {
      if (!matches(nodeId, review) || shouldQueueEdit())
        return Effect.fail(stale());
      return post(
        account,
        "/api/version-history/restore",
        { nodeId, timeline, expectedSeq, seq, opIndex, side },
        acknowledgement,
      );
    }),
  ).pipe(Effect.tapError(() => Effect.sync(resyncNodes)));
  // Never paint the selected text over a newer frame. Only sync may update
  // the outline, and a slow echo does not undo the acknowledged restore.
  return yield* waitForSeqStrictE(ack.seq).pipe(
    Effect.tapError(() => Effect.sync(resyncNodes)),
    Effect.isSuccess,
  );
});
