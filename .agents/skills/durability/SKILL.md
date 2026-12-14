---
name: durability
description: "Traces Dotflowy outline writes through commit, acknowledgement, and sync recovery. Use when edits disappear, duplicate, or revert, or when changing write ordering, retries, timeouts, WebSocket reconnects, or interrupted saves."
---

# What survives an interrupted edit?

Separate the Durable Object commit, the HTTP acknowledgement (`seq`), the browser's sync cursor, and the rows visible to readers. An echo can beat the HTTP reply. TanStack DB can defer row visibility behind an open local transaction even after the cursor advances. **A timeout only tells you which wait expired.**

For Undo or other readers, check the visible rows and pending-write barrier before planning. Trace dependencies before awaiting a collection commit: if the open structural transaction needs its own echo to finish, blocking that echo on visibility can deadlock it.

## Trace one edit before changing recovery

Start with the affected outline and write lane. Follow the paths below from the repository root. Identify what the user sees, what SQLite contains, and who can resume the work if the tab closes at each step. The browser's send queue and optimistic rows do not survive a reload as an offline outbox.

- **Ordering:** In `src/data/api.ts`, field PATCHes and structural batches share an ordered lane per outline. Coalesce fields only within a generation. A split must separate typing before it from typing after it. If a send fails, reject all callers sharing that send and let the next send proceed. Cancellation of a queued caller must not let its successor overtake an in-flight write.
- **Commit:** In `worker/outline-do.ts`, keep structural operations, sequence increments, and changelog rows in one SQLite transaction. Broadcast only after commit. One batch can produce several frames. Check the final sequence and the whole sibling chain, not just the first frame or the edited node (ADRs 0008–0009).

## Recover at the boundary that failed

- **Request rejected:** Let the mutation reject so TanStack DB rolls back the optimistic change. Use `src/data/save-failure.ts` for the notice: `persistOrNotify` rethrows field failures, while `runStructural` observes the rejected persistence promise with `notifySaveFailed`. Preserve the dedicated node-limit notice. A local rollback cannot undo a remote commit.
- **Reply lost:** Check `src/data/nodes-client-effect.ts`. Only unguarded fetch failures get transport retries. A received HTTP error, malformed acknowledgement, or expired overall deadline does not trigger another attempt. Keep history restores guarded by `expectedSeq` single-attempt: the first commit can advance the sequence and make a second attempt look stale. Before adding retries, show how the receiver handles a duplicate after an intervening edit. `clientId` identifies the writer, not a unique operation.
- **Structural echo late:** Follow `src/data/structural.ts` into `waitForSeqE` in `src/data/collection.ts`. Keep the optimistic overlay until the applied sequence covers the final acknowledgement. On each echo deadline request a fresh snapshot and keep waiting. Do not resend the batch. Calendar activation deliberately uses `waitForSeqStrictE`, which fails on timeout.
- **Field echo late:** PATCH acknowledgement releases the optimistic overlay. Preserve `ackedFields` across older echoes and snapshots until sync catches up. Check the active caret as well as stored text (ADR 0010).
- **Connection lost:** `src/data/realtime.ts` owns socket reconnects with backoff and jitter. Resume from the applied cursor when replay is available. In `collection.ts`, ignore duplicate changes, force a snapshot on gaps, and advance the cursor with the applied data. A snapshot can reset the sequence. Never skip ahead to a sequence learned only from HTTP.
- **Consumer stopped:** Distinguish a socket drop from a failed stream consumer. `src/data/sync-supervision.ts` bounds consecutive consumer recoveries before a visible reload notice. Intentional teardown stops quietly. Keep one scoped consumer and clean up interrupted waiters (ADRs 0013 and 0053).

## Prove the distinction

Choose the interruption that would expose the proposed fix and a control on the other side of the boundary. For example, drop a guarded restore's HTTP reply after commit versus deliver the reply and withhold the last frame. Check the number of sends, persisted state, and visible outcome after recovery. Report any outcome the available evidence cannot distinguish.

Use the nearest existing test: `src/data/api.test.ts` for ordering, `nodes-client-effect.test.ts` for transport, `echo-waiters.test.ts` for deadlines, `realtime.test.ts` for reconnect histories, or `sync-supervision.test.ts` for shutdown. Use a real Worker test for persistence and `e2e/multi-frame-echo.spec.ts` or `e2e/atomic-structural-writes.spec.ts` for browser behavior. Follow `CONTRIBUTING.md` for the test lanes. A mocked response alone cannot prove a commit.

Adapted from [Ratstack's durability principles](https://ratstack.sh/skills/durability).
