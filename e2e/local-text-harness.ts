import { Effect } from "effect";

import type { OfflineActionSchema } from "../src/data/wire-schema";

export { updateNodes, waitForPendingWrites } from "../src/data/api";
import { localTextQueueFor } from "../src/data/local-text-queue";

// Bundled only into the Playwright-controlled blank document.
export function queue(userId = "session-user") {
  // Hold one handle across calls, just as a tab would across a sign-out.
  const make = Effect.runSync(Effect.cached(localTextQueueFor(userId)));
  return {
    sync: (mode?: "enable") =>
      Effect.runPromise(Effect.flatMap(make, (q) => q.sync(mode))),
    forgetCopy: () =>
      Effect.runPromise(Effect.flatMap(make, (q) => q.forgetCopy())),
    reopen: async () => {
      const snapshot = await Effect.runPromise(
        Effect.flatMap(make, (q) => q.reopen()),
      );
      // Serialize the Map before crossing Playwright's page boundary.
      return (
        snapshot && {
          ...snapshot,
          pendingText: Object.fromEntries(snapshot.pendingText),
        }
      );
    },
    list: () => Effect.runPromise(Effect.flatMap(make, (q) => q.list())),
    releaseDraft: (id: string) =>
      Effect.runPromise(Effect.flatMap(make, (q) => q.releaseDraft(id))),
    setSession: (currentUserId: string | null) =>
      Effect.runPromise(
        Effect.flatMap(make, (q) => q.setSession(currentUserId)),
      ),
    reviewCleanup: async (action: "signOut" | "disable") => {
      const review = await Effect.runPromise(
        Effect.flatMap(make, (q) => q.reviewCleanup(action)),
      );
      return {
        rows: review.rows,
        confirm: () => Effect.runPromise(review.confirm()),
      };
    },
    append: (
      expectedText: string,
      text: string,
      timeline = "00000000-0000-4000-8000-000000000017",
      since = 17,
      nodeId = "n",
      action?: typeof OfflineActionSchema.Type,
    ) =>
      Effect.runPromise(
        Effect.flatMap(make, (q) =>
          q.append({ nodeId, expectedText, text, since, timeline, action }),
        ),
      ),
    deliver: (signal?: AbortSignal) =>
      Effect.runPromise(
        Effect.flatMap(make, (q) => q.deliverNext()).pipe(
          Effect.catchTags({
            NodesResponseError: (e) => Effect.succeed(e.status),
            NodesTransportError: () => Effect.succeed("unknown"),
          }),
        ),
        { signal },
      ),
  };
}
