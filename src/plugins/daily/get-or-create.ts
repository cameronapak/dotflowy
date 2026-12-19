// The daily-note get-or-create engine (ADR 0001 / 0041 / 0052), extracted from
// `index.tsx` so BOTH the plugin definition and the week-calendar subheader
// strip (ADR 0054) can import date navigation without an import cycle (index.tsx
// imports the strip for its slot; the strip imports nav from here).
//
// The cascade is CLAIM-FIRST: when the local replica shows a scaffold/day node
// absent, mint a candidate id and run it through the atomic `claimMapping`. The
// claim winner id is authoritative; missing node rows are materialized locally
// under that id in ONE structural batch (ADR 0009) -- claims resolve up front and
// concurrently, then a single synchronous body materializes every missing level
// + the day + the optional seed. The fast path (today already in the local
// replica) stays synchronous-quick with no scaffold round-trip. See daily-index.ts.

import { Effect } from "effect";
import { toast } from "sonner";

import type { PluginContext } from "../types";

import { setRestoreProgress } from "../../components/history-restore-opener";
import { waitForPendingWritesE } from "../../data/api";
import {
  getAppliedSeq,
  resyncNodes,
  waitForSeqStrictE,
} from "../../data/collection";
import {
  dayKeyToScaffoldChain,
  dayKeyToWeekKey,
  monthKeyToYearKey,
  parentScaffoldKey,
  scaffoldKeyKind,
  scaffoldLabel,
  weekKeyToMonthKey,
  weekKeyToStartDay,
} from "../../data/date-links";
import {
  ensureWeekStartCanonical,
  getEditorFeatures,
} from "../../data/editor-features";
import { RESTORE_SLICE_OPS, capture } from "../../data/history";
import { getLiveNodes } from "../../data/live-nodes";
import {
  appendChild,
  insertChildAtStart,
  insertSibling,
  moveNode,
  setText,
} from "../../data/mutations";
import { isNodesLimitError } from "../../data/nodes-client-effect";
import {
  runStructural,
  runStructuralSliced,
  runStructuralTracked,
} from "../../data/structural";
import { buildTreeIndex, childrenOf, createId } from "../../data/tree";
import {
  CONTAINER_KEY,
  DAILY_CONTAINER_TEXT,
  claimMapping,
  formatDayText,
  getDailyRows,
  getKeyForNode,
  getMappedId,
  refreshDailyIndex,
} from "./daily-index";
import { withDailyNavigation } from "./pending";
import {
  type DailyMigrationPlan,
  inScaffoldScope,
  isOrphanMappedDay,
  planDailyMigration,
  sortedInsertAfterId,
} from "./scaffold";

// --- get-or-create ----------------------------------------------------------

function hasNode(id: string): boolean {
  return getLiveNodes().some((n) => n.id === id);
}

/** One atomic claim for a scaffold/day key: the authoritative id, whether this
 *  caller won it, and whether its node row is already local. The fast path (a
 *  known-and-present mapping) skips the network round-trip entirely. */
type ScaffoldClaim = {
  key: string;
  id: string;
  won: boolean;
  present: boolean;
};

async function claimScaffoldNode(key: string): Promise<ScaffoldClaim> {
  const existing = getMappedId(key);
  if (existing && hasNode(existing))
    return { key, id: existing, won: false, present: true };
  const candidate = createId();
  const { winner, won } = await claimMapping(key, candidate);
  return { key, id: winner, won, present: hasNode(winner) };
}

// --- scaffold cascade (issue #271): Daily > YYYY > Month > Week > Day --------

/**
 * Splice a scaffold / day node (id `id`, text `text`) under `parentNodeId` at
 * its chronological slot (decision 4), relinking the sibling chain. Rebuilds the
 * index from the LIVE collection so successive splices in one batch read each
 * other's optimistic writes (the in-place-index caveat) -- the same discipline
 * `moveManyNodes` follows. Must run inside `runStructural` (ADR 0009).
 */
function insertScaffoldNode(
  parentNodeId: string,
  key: string,
  text: string,
  id: string,
): void {
  const index = buildTreeIndex(getLiveNodes());
  const siblings = childrenOf(index, parentNodeId).map((n) => ({
    id: n.id,
    key: getKeyForNode(n.id),
  }));
  const afterId = sortedInsertAfterId(siblings, key);
  if (afterId === null) {
    insertChildAtStart(index, parentNodeId, false, text, id);
  } else {
    insertSibling(index, parentNodeId, afterId, false, text, null, id);
  }
}

/** Heal an EXISTING day note (a pre-migration flat day, or an already-nested
 *  one): restore a blanked title and seed the entry line if a write-intent
 *  surface asked. NEVER scaffolds -- placement is the migration's job (finding
 *  3, mirroring the Worker's `planEnsureDaily` early-return). Reads the LIVE
 *  collection so the seed check can't trust a stale snapshot. */
function healExistingDay(
  dayId: string,
  key: string,
  seedEntryLine: boolean,
): void {
  const node = getLiveNodes().find((n) => n.id === dayId);
  if (node && !node.text.trim()) setText(dayId, formatDayText(key));
  // Seeding is opt-in at the OPEN boundary (ADR 0041): only a write-intent
  // surface (/today, Today button, Cmd+K "Go to Today") asks for an empty line.
  // A reopened-but-emptied day re-seeds in its own isolated batch. No capture()
  // -- stays out of undo like day creation.
  if (seedEntryLine && !hasChildInLiveCollection(dayId)) {
    runStructural(() => appendChild(dayId, null, ""));
  }
}

/** Outcome of a day get-or-create. `id` non-null = the durable day node. `id`
 *  null = the create failed and rolled back; `cause` is the persist rejection
 *  (null on the echo-missing tail) so callers can distinguish the free-tier
 *  ceiling (#170, `isNodesLimitError` -- its upgrade toast ALREADY fired, F3)
 *  and quick-add's Seam-L rejection can rethrow the REAL NodesLimitError.
 *  Contained to this module; {@link getOrCreateDay} translates it back to
 *  `string | null` for external callers. */
/** Shared success/failure shape for day + scaffold-only mint (same map type). */
type GetOrCreateResult = { id: string } | { id: null; cause: unknown };

/**
 * Materialize a genuinely NEW day and whichever calendar levels above it are
 * missing, in ONE structural batch (ADR 0009). Called only when the day node is
 * absent, so an existing day never leaves dangling Y/M/W mappings (finding 3).
 *
 * Claims container/year/month/week/day concurrently up front (finding 2/8a --
 * per-key atomic, so issuing them together only saves round-trips), fires at most
 * ONE resync when a lost claim's node hasn't synced yet (finding 5 -- no
 * per-level 1500ms waits; the batch materializes missing rows under the claimed
 * ids regardless), then a single synchronous body inserts every absent level
 * parents-first + the sorted-inserted day + the optional seed.
 */
async function materializeNewDay(
  container: ScaffoldClaim,
  day: ScaffoldClaim,
  indexedSeq: number,
  seedEntryLine: boolean,
): Promise<GetOrCreateResult> {
  // The day is absent -> derive + claim its Y/M/W chain (concurrently). A
  // non-calendar key (defensive) lands the day directly under the container.
  const { key } = day;
  const { weekStart } = getEditorFeatures();
  const chain = dayKeyToScaffoldChain(key, weekStart);
  const levels = chain
    ? await Promise.all([
        claimScaffoldNode(chain.yearKey),
        claimScaffoldNode(chain.monthKey),
        claimScaffoldNode(chain.weekKey),
      ])
    : null;
  const [year, month, week] = levels ?? [null, null, null];

  // Re-drain after each wait: typing can enqueue another edit during an echo
  // or index read. Peer nodes sync without their KV identities, so only use
  // an index fetched at the applied cursor. Bound the entire preparation,
  // never retry the guarded batch itself.
  await Effect.runPromise(
    Effect.gen(function* () {
      const acknowledged = yield* waitForPendingWritesE;
      const applied = getAppliedSeq();
      if (applied < acknowledged) {
        yield* waitForSeqStrictE(acknowledged);
        return false;
      }
      if (applied !== indexedSeq) {
        yield* Effect.tryPromise(() => refreshDailyIndex({ strict: true }));
        indexedSeq = applied;
        return false;
      }
      return true;
    }).pipe(
      Effect.repeat({ until: (ready) => ready }),
      Effect.timeout("8 seconds"),
    ),
  );
  const claimed = [container, day, ...(levels ?? [])];
  if (
    getEditorFeatures().weekStart !== weekStart ||
    getAppliedSeq() !== indexedSeq ||
    claimed.some(
      (c) => getMappedId(c.key) !== c.id || getKeyForNode(c.id) !== c.key,
    )
  )
    return {
      id: null,
      cause: new Error("Calendar changed during day creation"),
    };

  // One resync when any lost-claim node isn't local yet; materialization below
  // (upsert under the claimed id) is what guarantees correctness, so no waits.
  if (claimed.some((c) => !c.won && !c.present)) resyncNodes();

  const parentId = chain && week ? week.id : container.id;

  const { persisted } = runStructuralTracked(() => {
    // Container: appended at the end of the top level (special, not sorted).
    if (!hasNode(container.id)) {
      const tops = childrenOf(buildTreeIndex(getLiveNodes()), null);
      const after = tops.length ? tops[tops.length - 1]!.id : null;
      appendChild(null, after, DAILY_CONTAINER_TEXT, container.id);
    }
    // Year > Month > Week: sorted-inserted, parents-first, only when missing.
    if (chain && year && month && week) {
      if (!hasNode(year.id))
        insertScaffoldNode(
          container.id,
          chain.yearKey,
          scaffoldLabel(chain.yearKey),
          year.id,
        );
      if (!hasNode(month.id))
        insertScaffoldNode(
          year.id,
          chain.monthKey,
          scaffoldLabel(chain.monthKey),
          month.id,
        );
      if (!hasNode(week.id))
        insertScaffoldNode(
          month.id,
          chain.weekKey,
          scaffoldLabel(chain.weekKey),
          week.id,
        );
    }
    // The day itself, sorted chronologically among its week's day-children.
    if (!hasNode(day.id))
      insertScaffoldNode(parentId, key, formatDayText(key), day.id);
    // Seed the entry line in the SAME batch when a write-intent surface asked.
    if (seedEntryLine && !hasChildInLiveCollection(day.id))
      appendChild(day.id, null, "");
  }, indexedSeq);
  // Phantom-success guard (#233): the optimistic overlay makes `hasNode(day.id)`
  // true the instant the batch applies, so returning the id off it would let a
  // caller `setMapping` + navigate to a day that VANISHES on a failed send. Gate
  // the ok-return on the batch's durable echo (the OPML-import discipline, ADR
  // 0037). Two null paths, both reported honestly:
  //   1. PERSIST REJECTED -> the send failed and the overlay rolled back, so
  //      nothing landed. `cause` carries the rejection so each caller can make
  //      its OWN cap-vs-generic toast call (F3) and quick-add's Seam-L rejection
  //      can rethrow a real NodesLimitError.
  //   2. ECHO MISSING -> persist resolved but waitForSeqE COMPLETES on its 8s
  //      timeout without failing (collection.ts), so `hasNode(day.id)` can be
  //      false though the POST committed. `resyncNodes()` self-heals (the durable
  //      mapping makes the next attempt succeed); a null `cause` = non-cap (F4).
  try {
    await persisted;
  } catch (err) {
    return { id: null, cause: err };
  }
  if (hasNode(day.id)) return { id: day.id };
  resyncNodes();
  return { id: null, cause: null };
}

/** Does `parentId` have any child in the LIVE nodes collection? Used for the
 *  reopen-seed check, which must not trust a possibly-stale tree index. */
function hasChildInLiveCollection(parentId: string): boolean {
  return getLiveNodes().some((n) => n.parentId === parentId);
}

// --- one-time flat -> nested migration (issue #271, decision 8) --------------

// Legacy accounts have every day sitting DIRECTLY under the "Daily" container.
// The first daily-note touch after ship nests them into Daily > Y > M > W and
// sorts ascending -- ONE undoable batch, derivable entirely from the daily index
// (every day key -> nodeId is known). Automatic, no prompt (a declined prompt
// would leave a permanently half-structured container). Idempotent: it re-detects
// flat days each session and no-ops a fully-nested outline; a brand-new empty
// account has no days, so it never runs.

/** In-flight / completed migration for this session. Non-null once a needed run
 *  starts, so concurrent daily touches share it; reset to null on failure so the
 *  next touch retries. A successful run leaves the resolved promise, and the
 *  post-migration outline is no longer flat, so it never re-runs. */
let dailyMigration: Promise<void> | null = null;

/** Run the migration ONCE per session if any legacy flat day exists.
 *
 *  The `not needed` result is NOT cached (a no-op run never sets
 *  `dailyMigration`): an outline that's still flat on this touch -- because the
 *  index hadn't loaded on an earlier one -- re-probes and migrates on the next.
 *  The probe is cheap because `planDailyMigration` scans only the mapped DAY
 *  ROWS (not the whole outline) with an O(1) `getKeyForNode`.
 *
 *  A SUCCESSFUL run, by contrast, IS cached for the rest of the session (the
 *  resolved promise stays non-null). So undoing the auto-migration and
 *  re-entering `/today` does NOT re-migrate -- deliberate: re-doing an explicit
 *  Cmd+Z is hostile. (Reappears next session if the outline is still flat.) */
async function ensureDailyMigrated(containerId: string): Promise<void> {
  if (dailyMigration) return dailyMigration;
  const plan = planDailyMigration(
    buildTreeIndex(getLiveNodes()),
    containerId,
    getDailyRows(),
    getKeyForNode,
    getEditorFeatures().weekStart,
  );
  if (!plan.needed) return;
  dailyMigration = runDailyMigration(containerId, plan).catch((err) => {
    dailyMigration = null; // let the next daily touch retry a failed run
    console.warn("daily: scaffold migration failed", err);
  });
  return dailyMigration;
}

/** Move a day node to its chronological slot under `weekId` -- one `moveNode`
 *  against a freshly rebuilt index (the in-place-index caveat). Already-correct
 *  placement is a harmless no-op. Runs inside the migration's `runStructural`.
 *  Revalidates at apply time (finding 4): the plan was computed before the async
 *  claims, so it skips a day that vanished or that the user relocated OUT of the
 *  Daily scaffold in that window rather than reversing the move. */
function moveDaySorted(
  dayNodeId: string,
  weekId: string,
  containerId: string,
): void {
  const index = buildTreeIndex(getLiveNodes());
  const day = index.byId.get(dayNodeId);
  if (!day) return; // deleted between plan and apply
  const dayKey = getKeyForNode(dayNodeId);
  if (!dayKey) return;
  // Orphans (dangling/missing parent) are the heal target; otherwise only
  // reparent days still inside the Daily scaffold (finding 1 + 5).
  if (
    !isOrphanMappedDay(index, day) &&
    !inScaffoldScope(index, day, containerId, getKeyForNode)
  ) {
    return;
  }
  const siblings = childrenOf(index, weekId)
    .filter((n) => n.id !== dayNodeId)
    .map((n) => ({ id: n.id, key: getKeyForNode(n.id) }));
  moveNode(index, dayNodeId, weekId, sortedInsertAfterId(siblings, dayKey));
}

/**
 * Execute a needed {@link DailyMigrationPlan}. Two phases so the whole thing is
 * ONE undoable batch (async claims can't live inside the synchronous
 * `runStructural` body):
 *   1. Resolve every scaffold node id up front via atomic claims (get-or-create,
 *      so a node another device already made is reused, not duplicated).
 *   2. Materialize the missing scaffold nodes (parents-first) and reparent every
 *      day under its week, all chronologically sorted, in one structural batch --
 *      `capture()` snapshots the pre-migration tree so a single Cmd+Z reverts it.
 *      Streams through `runStructuralSliced` when large (RESTORE_SLICE_OPS).
 */
async function runDailyMigration(
  containerId: string,
  plan: DailyMigrationPlan,
): Promise<void> {
  // Phase 1: claim ids for every needed scaffold key. Claims are per-key atomic
  // and independent, so run them CONCURRENTLY (finding 5 -- after an undo the
  // scaffold mappings point at deleted nodes, and serial claims paid a full RTT
  // per key). No per-key `waitForNode`: phase 2 materializes any missing node
  // under its claimed id regardless, so waiting is pure loss. A single resync
  // for a missing lost-claim node nudges genuinely-remote nodes in for the NEXT
  // touch without stalling this one. Winning claims need no resync: a snapshot
  // would invalidate the migration's own undo point.
  // Parents-first (plan.scaffoldKeys order): when claiming each key we can look
  // under an already-resolved parent for a same-label child and adopt it —
  // recovers hand-reattached / MCP-repaired scaffolds that never got a
  // daily-index row, so we don't mint a duplicate June/Week beside them.
  const indexAtClaim = buildTreeIndex(getLiveNodes());
  const claims: Array<{ key: string; id: string; present: boolean }> = [];
  const claimedIds = new Map<string, string>();
  let needsResync = false;
  for (const key of plan.scaffoldKeys) {
    const existing = getMappedId(key);
    if (existing && hasNode(existing)) {
      claimedIds.set(key, existing);
      claims.push({ key, id: existing, present: true });
      continue;
    }
    const parentKey = parentScaffoldKey(key);
    const parentId = parentKey ? claimedIds.get(parentKey) : containerId;
    const label = scaffoldLabel(key);
    const adoptable =
      parentId != null
        ? childrenOf(indexAtClaim, parentId).find((n) => n.text === label)?.id
        : undefined;
    // Adopt only when the label match isn't already claimed as another key.
    const adoptKey = adoptable ? getKeyForNode(adoptable) : null;
    const candidate =
      adoptable && (adoptKey === null || adoptKey === key)
        ? adoptable
        : createId();
    const { winner, won } = await claimMapping(key, candidate);
    claimedIds.set(key, winner);
    const present = hasNode(winner);
    claims.push({ key, id: winner, present });
    if (!won && !present) needsResync = true;
  }
  const keymap = new Map(claims.map((c) => [c.key, c.id]));
  const toCreate = new Set(claims.filter((c) => !c.present).map((c) => c.key));
  if (needsResync) resyncNodes();

  // Phase 2: build the synchronous steps (parents-first creates, then day moves).
  const createSteps: Array<() => void> = [];
  for (const key of plan.scaffoldKeys) {
    if (!toCreate.has(key)) continue;
    const id = keymap.get(key)!;
    const parentKey = parentScaffoldKey(key);
    const parentId = parentKey ? keymap.get(parentKey) : containerId;
    if (!parentId) continue; // parent claim failed -> skip (retry next touch)
    createSteps.push(() => {
      // Revalidate at apply time (finding 4): a resync between the async claims
      // and this synchronous batch may have already materialized the node under
      // `id` (its mapping now resolves), so re-inserting would duplicate it.
      if (hasNode(id)) return;
      insertScaffoldNode(parentId, key, scaffoldLabel(key), id);
    });
  }
  const moveSteps: Array<() => void> = [];
  for (const { nodeId, weekKey } of plan.days) {
    const weekId = keymap.get(weekKey);
    if (!weekId) continue;
    moveSteps.push(() => moveDaySorted(nodeId, weekId, containerId));
  }
  const steps = [...createSteps, ...moveSteps];
  if (steps.length === 0) return;

  // Estimate collection WRITES, not step count (finding 8a): every other sliced
  // consumer measures RESTORE_SLICE_OPS in writes (history.ts), and a sorted
  // create is ~2 writes (insert + follower repoint), a day move ~3 (old follower
  // + node + new follower). Counting steps would undercount and wrongly take the
  // synchronous burst path on a mid-size migration.
  const estimatedWrites = createSteps.length * 2 + moveSteps.length * 3;

  // One undo point: snapshot the whole pre-migration tree, then apply.
  const captureStep = () =>
    capture(buildTreeIndex(getLiveNodes()), containerId);
  if (estimatedWrites < RESTORE_SLICE_OPS) {
    const { persisted } = runStructuralTracked(() => {
      captureStep();
      for (const step of steps) step();
    });
    // Creation captures a stale-write precondition after this migration. Wait
    // for the committed frame so its sequence and migrated nodes are both
    // authoritative before the next Daily batch is planned.
    await persisted;
  } else {
    // Wire the modal progress (finding 8c): a big migration streams behind the
    // history-restore dialog instead of freezing a blank /today, exactly like
    // undo/redo + the big delete (setRestoreProgress).
    const all = [captureStep, ...steps];
    let applied = 0;
    setRestoreProgress({
      kind: "restoring",
      label: "Organizing",
      total: all.length,
      applied: 0,
    });
    try {
      await runStructuralSliced(all, () =>
        setRestoreProgress({
          kind: "restoring",
          label: "Organizing",
          total: all.length,
          applied: ++applied,
        }),
      );
    } finally {
      setRestoreProgress({ kind: "closed" });
    }
  }
  toast.success("Organized your daily notes by week");
}

/** In-flight NEW-day creates, keyed by date key (F1). A create's optimistic
 *  rows + mapping exist the instant its batch applies, but its DURABILITY isn't
 *  confirmed until the echo lands -- so a concurrent caller for the SAME key
 *  reading those optimistic rows would return a phantom id (the #233 defect,
 *  re-openable because quick-add borns with `trackNavigation:false` and
 *  `withDailyNavigation` is a counter, not a mutex). A same-key second caller
 *  JOINS the entry here instead of re-running the fast path. Only the CREATE
 *  path registers, so an already-durable day never touches this map. The map
 *  caches the RAW {@link GetOrCreateResult} -- never a toast-translated chain -- so
 *  every joiner evaluates its OWN toast/rejection decision on the shared result
 *  (a baked-in side effect would inherit the ORIGINATOR's copy/suppression). */
const inFlightDays = new Map<string, Promise<GetOrCreateResult>>();

/** The shared get-or-create body: readiness + claims + migration + heal-or-
 *  create, single-flighted per key. Returns the RAW {@link GetOrCreateResult} and
 *  performs NO toasting -- callers ({@link getOrCreateDay}, the Seam-L
 *  `captureDestination.resolve`) each translate per their own surface. */
export async function getOrCreateDayResult(
  key: string,
  opts?: { seedEntryLine?: boolean; trackNavigation?: boolean },
): Promise<GetOrCreateResult> {
  const run = async (): Promise<GetOrCreateResult> => {
    // Single-flight join, checked FIRST (F1): while a same-key create is in
    // flight, the claims + `day.present` fast path below read the creator's
    // OPTIMISTIC rows (the claim already set the mapping, the batch already
    // applied locally) -- durability pending -- so they'd return a phantom via
    // healExistingDay without ever reaching the create path's check. The present
    // fast path cannot be trusted while a create is in flight; join it instead.
    // With nothing in flight, the genuinely-durable fast path runs untouched.
    const joined = inFlightDays.get(key);
    if (joined) return joined;
    // Capture BEFORE the GET: even a change during the read can make its
    // mappings too old for placement after the claims.
    await ensureWeekStartCanonical();
    const indexedSeq = getAppliedSeq();
    await refreshDailyIndex();
    // Container + this day: independent per-key atomic claims, run concurrently
    // (finding 2/8a). The claim winner is authoritative; a loser reuses it.
    const [container, day] = await Promise.all([
      claimScaffoldNode(CONTAINER_KEY),
      claimScaffoldNode(key),
    ]);
    // Nest any legacy flat days before placing this one (issue #271) -- its own
    // inline batch (deliberate: the new day must land in the migrated scaffold).
    await ensureDailyMigrated(container.id);
    // An EXISTING day (pre-migration flat OR already nested): reuse it, heal a
    // blank title + optional seed, and DO NOT mint Y/M/W scaffold beside it --
    // placement is the migration's job (finding 3).
    if (day.present) {
      healExistingDay(day.id, key, opts?.seedEntryLine ?? false);
      return { id: day.id };
    }
    // Re-check at the create seam (F1): a caller that entered run() BEFORE this
    // create registered (the top check saw nothing) can land here after its own
    // claims -- join rather than double-create. Registered synchronously (no
    // await between the materializeNewDay call and the `set`), deleted in
    // `finally`. A joiner inherits this create's seed decision.
    const inFlight = inFlightDays.get(key);
    if (inFlight) return inFlight;
    const creating = materializeNewDay(
      container,
      day,
      indexedSeq,
      opts?.seedEntryLine ?? false,
    ).catch((cause): GetOrCreateResult => ({ id: null, cause }));
    inFlightDays.set(key, creating);
    void creating.finally(() => {
      if (inFlightDays.get(key) === creating) inFlightDays.delete(key);
    });
    return creating;
  };
  // `trackNavigation: false` skips the shared nav-pending signal (ADR 0049): a
  // background quick-add born resolves today's note WITHOUT spinning the
  // unrelated header "Today" button, which is reserved for an actual navigation.
  return (
    opts?.trackNavigation === false ? run() : withDailyNavigation(run)
  ).catch((cause): GetOrCreateResult => ({ id: null, cause }));
}

/** Ensure the container + the day exist and return the day's node id (no nav).
 *  Reads the LIVE collection throughout (not a passed index) so the Today button,
 *  the `/` command, AND the Cmd+K virtual action (Seam J -- which has no
 *  `PluginContext`) all reuse the exact same get-or-create (ADR 0001).
 *  Async: it may round-trip the atomic claims before the node ids are settled.
 *  On a failed create THIS caller decides its own toast (F3): the cap skips the
 *  generic notice (the upgrade toast already fired), everything else shows the
 *  caller's `failureToast` copy -- per-caller even across an in-flight join. */
export async function getOrCreateDay(
  key: string,
  opts?: {
    seedEntryLine?: boolean;
    trackNavigation?: boolean;
    /** Copy for the generic "couldn't open" toast when the create fails for a
     *  NON-cap reason. Default: today's-note copy. */
    failureToast?: string;
  },
): Promise<string | null> {
  const result = await getOrCreateDayResult(key, opts);
  if (result.id !== null) return result.id;
  if (!isNodesLimitError(result.cause))
    toast.error(opts?.failureToast ?? "Couldn’t open today’s daily note");
  return null;
}

/** Where opening a date lands: the day's note when it exists, otherwise the
 *  date itself, whose page stands in until something is written there (issue
 *  #608). Reads only, so browsing dates never writes. */
export function dateTarget(key: string): string {
  const id = getMappedId(key);
  return id && hasNode(id) ? id : key;
}

/** Open a date -- a date-chip click or a month-picker pick (a reference,
 *  seed-free and write-free; the Today button creates and seeds instead).
 *  `morph` (default true) picks the nav: a date chip is an element in the
 *  outgoing view, so it MORPHS into the new title (`ctx.nav.zoom`). Pass false
 *  for a PLAIN swap when another element already carries the transition. A date
 *  with no note has no title to morph into, so it always swaps. */
export function goToDate(
  key: string,
  ctx: PluginContext,
  opts?: { morph?: boolean },
): void {
  const target = dateTarget(key);
  if (opts?.morph === false || target === key) ctx.nav.open(target);
  else ctx.nav.zoom(target);
}

// --- scaffold-only mint (ADR 0057): Cmd+K → week/month/year without a day ----

const inFlightScaffolds = new Map<string, Promise<GetOrCreateResult>>();

/**
 * Mint the Daily > Y > M > W chain up to `key` (year / month / week) WITHOUT
 * creating a day child. Used when Cmd+K navigates a period scaffold that does
 * not exist yet. Returns null for non-scaffold keys (callers must not pass a
 * day — use {@link getOrCreateDay}).
 */
export async function getOrCreateScaffold(
  key: string,
  opts?: {
    trackNavigation?: boolean;
    failureToast?: string;
  },
): Promise<string | null> {
  const kind = scaffoldKeyKind(key);
  if (kind !== "year" && kind !== "month" && kind !== "week") return null;

  const run = async (): Promise<GetOrCreateResult> => {
    const joined = inFlightScaffolds.get(key);
    if (joined) return joined;
    await ensureWeekStartCanonical();
    await refreshDailyIndex();

    const container = await claimScaffoldNode(CONTAINER_KEY);
    await ensureDailyMigrated(container.id);

    // A preference switch can land after this action was constructed but before
    // it writes. Re-anchor Week identity to the server-synced current calendar;
    // year and month identities are preference-independent.
    const startDay = kind === "week" ? weekKeyToStartDay(key) : null;
    const effectiveKey =
      kind === "week" && startDay
        ? dayKeyToWeekKey(startDay, getEditorFeatures().weekStart)
        : key;
    if (!effectiveKey) return { id: null, cause: null };
    const expectedSeq = getAppliedSeq();

    const existing = getMappedId(effectiveKey);
    if (existing && hasNode(existing)) return { id: existing };

    // Derive parent keys (week → month → year).
    let monthKey: string | null = null;
    let yearKey: string | null = null;
    if (kind === "week") {
      monthKey = weekKeyToMonthKey(effectiveKey);
      yearKey = monthKey ? monthKeyToYearKey(monthKey) : null;
    } else if (kind === "month") {
      monthKey = effectiveKey;
      yearKey = monthKeyToYearKey(effectiveKey);
    } else {
      yearKey = effectiveKey;
    }
    if (!yearKey) return { id: null, cause: null };

    const [year, month, week] = await Promise.all([
      claimScaffoldNode(yearKey),
      monthKey ? claimScaffoldNode(monthKey) : Promise.resolve(null),
      kind === "week" ? claimScaffoldNode(effectiveKey) : Promise.resolve(null),
    ]);

    const target = kind === "week" ? week : kind === "month" ? month : year;
    if (!target) return { id: null, cause: null };
    if (target.present) return { id: target.id };

    const inFlight = inFlightScaffolds.get(key);
    if (inFlight) return inFlight;

    const creating = (async (): Promise<GetOrCreateResult> => {
      const claimed = [container, year, month, week].filter((c) => c != null);
      if (claimed.some((c) => !c.won && !c.present)) resyncNodes();

      const { persisted } = runStructuralTracked(() => {
        if (!hasNode(container.id)) {
          const tops = childrenOf(buildTreeIndex(getLiveNodes()), null);
          const after = tops.length ? tops[tops.length - 1]!.id : null;
          appendChild(null, after, DAILY_CONTAINER_TEXT, container.id);
        }
        if (!hasNode(year.id))
          insertScaffoldNode(
            container.id,
            yearKey,
            scaffoldLabel(yearKey),
            year.id,
          );
        if (monthKey && month && !hasNode(month.id))
          insertScaffoldNode(
            year.id,
            monthKey,
            scaffoldLabel(monthKey),
            month.id,
          );
        if (kind === "week" && week && monthKey && month && !hasNode(week.id))
          insertScaffoldNode(
            month.id,
            effectiveKey,
            scaffoldLabel(effectiveKey),
            week.id,
          );
      }, expectedSeq);
      try {
        await persisted;
      } catch (err) {
        return { id: null, cause: err };
      }
      if (hasNode(target.id)) return { id: target.id };
      resyncNodes();
      return { id: null, cause: null };
    })().catch((cause): GetOrCreateResult => ({ id: null, cause }));

    inFlightScaffolds.set(key, creating);
    void creating.finally(() => {
      if (inFlightScaffolds.get(key) === creating)
        inFlightScaffolds.delete(key);
    });
    return creating;
  };

  const result = await (
    opts?.trackNavigation === false ? run() : withDailyNavigation(run)
  ).catch((cause): GetOrCreateResult => ({ id: null, cause }));
  if (result.id !== null) return result.id;
  if (!isNodesLimitError(result.cause))
    toast.error(opts?.failureToast ?? "Couldn’t open that calendar page");
  return null;
}
