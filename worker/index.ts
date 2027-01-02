/// <reference types="@cloudflare/workers-types" />

/**
 * Cloudflare Worker: serves the static SPA (via the ASSETS binding) and the
 * sync API — /api/nodes (the outline) and /api/kv (plugin side-collections).
 * Each request is routed to the current user's Durable Object (UserOutlineDO),
 * whose colocated SQLite holds that user's entire outline.
 *
 * Identity = Better Auth (worker/auth.ts), open email + password and Google
 * signup behind the SIGNUP_OPEN switch, sessions in D1. The static shell is
 * PUBLIC (the login screen must load); only the data API (/api/nodes, /api/kv)
 * is gated, by a valid session. The DO
 * routing key is the session's stable `user.id` — a DO name is *permanent*, so
 * it must never be an email or any value that can change (see resolveUserId).
 *
 * D1 holds (1) Better Auth's identity tables (user/session/account), and (2) the
 * pre-DO legacy outline rows, kept only as the source for the one-time,
 * non-destructive import into the owner's DO (`ensureSeededE`).
 *
 * Error handling: typed domain errors flow through Effect's error channel and
 * are mapped to HTTP status codes in one place at the outer boundary. Unexpected
 * failures (DO errors, network errors) become Effect *defects* — they bypass the
 * typed channel and are caught by the `runPromise().catch()` fallback, giving
 * unambiguous 500s without collapsing known validation errors into the same bucket.
 */

import {
  oauthProviderAuthServerMetadata,
  type AuthServerMetadata,
  type ResourceServerMetadata,
} from "@better-auth/oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { Data, Effect, Schema } from "effect";

import type { VersionHistoryPage } from "../src/data/version-history-schema";
import type { AfterTextWrite } from "./mcp-tools";
import type { KvClaim, WeekStartMigrationResult } from "./outline-do";
import type { Node } from "./wire";

import { AmpFeedbackConfig } from "../src/data/amp-feedback";
import { CustomThemeId } from "../src/data/custom-theme";
import {
  FREE_FILE_BYTES,
  FREE_STORAGE_BYTES,
  PRO_FILE_BYTES,
  PRO_STORAGE_BYTES,
} from "../src/data/images";
import {
  permissionsFor,
  scopePermissionsFor,
  type ScopeCan,
} from "../src/data/permissions";
import {
  pendingAnnounceEmails,
  sendAnnouncements,
  type AnnounceBatchResult,
} from "./announce";
import { runApiKeyReminderSweep } from "./api-key-reminders";
import { createAuth, type AuthEnv } from "./auth";
import {
  OutlineSnapshotSchema,
  backupKeyForDate,
  backupPrefix,
  backupTargets,
  isBackupDateKey,
} from "./backup";
import { readBillingSummary } from "./billing";
import {
  handleCaptureKeys,
  handleCaptureRequest,
  handleShareCapture,
  handleShareLaunch,
} from "./capture";
import { authenticateCaptureKey } from "./capture-keys";
import { handleWebhookCapture } from "./capture-webhooks";
import { lookupEmbedE } from "./embeds";
import { handleFeedbackRequest, handleFeedbackInboxRequest } from "./feedback";
import { withFramePolicy } from "./frame-policy";
import {
  OWNER_DO_ID,
  isPlausibleEmail,
  isRecoveryOrigin,
  isSignupOpen,
  normalizeEmail,
  recoveryMode,
  resolveUserId,
} from "./identity";
import { handleImages, rasterPath } from "./images";
import { handleMcp, mcpCorsPreflight } from "./mcp";
import { handleMcpConnections, readMcpConsent } from "./mcp-oauth";
import { chatgptPath, mcpPaths } from "./mcp-paths";
import { handleMcpAuthRequest } from "./mcp-provider";
import { acknowledgeWelcome, readMembership } from "./membership";
import { versionText } from "./node-history";
import { legacyNumberedNode } from "./numbered-compat";
import { UserOutlineDO as BaseUserOutlineDO } from "./outline-do";
import { embedSession, issueTicket, redeemTicket } from "./outline-embed";
import {
  FREE_NODE_LIMIT,
  getPlan,
  getPrincipal,
  nodeLimitForPlan,
  sessionRole,
} from "./plan";
import { handleRewards } from "./pro-reward";
import { trialCheckout } from "./pro-trial";
import {
  ReconnectNoticeBody,
  reconnectBearerAuthorized,
  runReconnectNotice,
} from "./reconnect-notice";
import { resolveRestorePoint } from "./restore";
import { workerSentryOptions } from "./sentry";
import { isHttpUrlString, rateLimitedTitleE, unfurlTitleE } from "./unfurl";
import { unfurlTextE } from "./unfurl-text";
import {
  AdminAnnouncePostBody,
  AdminRestorePostBody,
  AdminSnapshotRestorePostBody,
  KvClaimBody,
  KvDeleteBody,
  KvUpsertBody,
  NodesDeleteBody,
  NodesPatchBody,
  NodesPostBody,
  RestoreVersionBody,
  StoredActionBody,
  StoredTextBody,
  VersionHistoryBody,
  WeekStartPostBody,
} from "./wire";

// Re-export the DO class so the Workers runtime can instantiate it (the
// wrangler `durable_objects` binding resolves `UserOutlineDO` from the entry).
// Wrap the EXPORT with Sentry (#227) — instrumenting the class alone drops
// events in v10; the wrapper must be what wrangler resolves by name. The type
// alias preserves the `UserOutlineDO` type name the bindings/stubs below use.
export const UserOutlineDO = Sentry.instrumentDurableObjectWithSentry(
  (env: ConstructorParameters<typeof BaseUserOutlineDO>[1]) =>
    workerSentryOptions(env),
  BaseUserOutlineDO,
);
type UserOutlineDO = BaseUserOutlineDO;

// Preserve the deployed storage class without the retired backend runtime.
export { ShardDO } from "./retained-shard";

interface Env extends AuthEnv {
  RECONNECT_NOTICE_TOKEN?: string;
  /** Sentry DSN (a Worker secret, kept out of wrangler.jsonc so forks stay
   *  silent). Unset => error monitoring is dormant. See worker/sentry.ts
   *  (ticket #227, decided in #156). */
  SENTRY_DSN?: string;
  DB: D1Database;
  ASSETS: Fetcher;
  USER_OUTLINE: DurableObjectNamespace<UserOutlineDO>;
  /** The owner's Better Auth `user.id`. When set, that one account routes to
   *  the constant 'default' DO (where the pre-auth outline already lives), so
   *  the owner's existing data carries over with zero copy. Everyone else
   *  routes to their own `user.id`. See resolveUserId. */
  OWNER_USER_ID?: string;
  /** Optional feedback reviewer, pinned to one Better Auth user.id. Separate
   *  from admin access and DO routing; no email fallback. Both widget settings
   *  must be present or the integration stays off. */
  AMP_FEEDBACK_USER_ID?: string;
  /** Public client ID from Amp's widget script tag, not an access token. */
  AMP_FEEDBACK_CLIENT_ID?: string;
  /** Owner key the legacy D1 rows are scoped under, read once during the
   *  one-time import into the owner's DO. Defaults to 'owner'. */
  APP_OWNER?: string;
  /** Off-site outline backups (#221): the daily cron sweep writes one JSON
   *  snapshot per user DO here (`backups/<doName>/<YYYY-MM-DD>.json`); the
   *  admin restore-snapshot route reads them back. Lifecycle expiry is set on
   *  the bucket itself — see docs/runbooks/offsite-backup-r2.md. */
  BACKUPS: R2Bucket;
  IMAGES: R2Bucket;
  /** Per-user rate limiter for the link-title unfurl endpoint. */
  UNFURL_LIMIT: RateLimit;
  /** Account-scoped external Quick-add and key-management abuse limit. */
  CAPTURE_LIMIT: RateLimit;
  /** Comma-separated Better Auth `user.id`s allowed on admin surfaces — the
   *  PINNED admin identity (#232). When set, this is the sole admin check and
   *  ADMIN_EMAILS is ignored, closing the register-the-admin-email-first path
   *  (email is unverified during beta; a `user.id` can't be forged). Fail-closed.
   *  See isAdminSession in worker/identity.ts. */
  ADMIN_USER_IDS?: string;
  /** Legacy comma-separated admin email allowlist. Honored ONLY as a fallback
   *  when ADMIN_USER_IDS is empty (so an older deploy keeps working). Prefer
   *  ADMIN_USER_IDS. Fail-closed: neither set = no admins. */
  ADMIN_EMAILS?: string;
  /** Private feedback alerts; independent of admin authorization. */
  FEEDBACK_NOTIFICATION_EMAIL?: string;
  FEEDBACK_REPLY_MODE?: string;
  /** Cloudflare Turnstile SITE key (#293) — PUBLIC (it ships to the browser), so
   *  a wrangler.jsonc var, not a secret. Surfaced to the SPA via
   *  GET /api/auth-config so the AuthScreen can render the widget. Unset = no
   *  key = no widget in the client (and the plugin is unregistered server-side
   *  when TURNSTILE_SECRET_KEY is also unset — dev/no-key parity). */
  TURNSTILE_SITE_KEY?: string;
}

/** A legacy D1 node row (booleans as 0/1). Only read during the one-time import
 *  of pre-DO data into a user's Durable Object. */
interface NodeRow {
  id: string;
  parentId: string | null;
  prevSiblingId: string | null;
  text: string;
  isTask: number;
  completed: number;
  collapsed: number;
  bookmarkedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// Plugin side-collections backed by the kv store. The allowlist stops a client
// writing arbitrary collection namespaces.
const KV_COLLECTIONS = new Set([
  "tag-colors",
  "daily-index",
  "changelog",
  "saved-queries",
  "account-prefs",
]);
const ExternalEmbedsPreference = Schema.Struct({
  key: Schema.Literal("external-embeds"),
  enabled: Schema.Literal(true),
});

function rowToNode(r: NodeRow): Node {
  return {
    id: r.id,
    parentId: r.parentId,
    prevSiblingId: r.prevSiblingId,
    text: r.text,
    isTask: !!r.isTask,
    completed: !!r.completed,
    collapsed: !!r.collapsed,
    bookmarkedAt: r.bookmarkedAt,
    // Legacy D1 rows predate owner-controlled locks.
    locked: false,
    // Legacy D1 data predates mirrors; the import source has no such
    // column, so every imported node is its own source.
    mirrorOf: null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    // Legacy D1 rows predate provenance and were all authored by the owner in
    // the editor, so they import as human (null) — never agent-stamped.
    origin: null,
    // Legacy D1 data predates paragraphs: every imported node is a
    // bullet or a task, which is exactly what a null `kind` means.
    kind: null,
  };
}

function json<T>(
  data: T,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

// --- Typed domain errors ----------------------------------------------------

/**
 * The legacy D1 tables don't exist — expected on a clean deploy or a dev
 * environment without the legacy migrations applied. The seed import simply
 * skips; the DO starts from whatever state it already has.
 */
class SeedLegacyTablesAbsent extends Data.TaggedError(
  "SeedLegacyTablesAbsent",
)<{}> {}

/**
 * The `?collection=` parameter is missing or not in the KV_COLLECTIONS
 * allow-list. The client sent a collection name we don't serve.
 */
class UnknownCollection extends Data.TaggedError("UnknownCollection")<{
  collection: string | null;
}> {
  get message() {
    return `unknown kv collection: ${this.collection ?? "(none)"}`;
  }
}

/**
 * The request body failed validation at the trust boundary — malformed JSON, or
 * a shape the route's Effect Schema (worker/wire.ts) rejected (e.g. an op missing
 * its `value`). Caught at the outer boundary as a 400, so a bad body never
 * reaches the DO and dereferences `undefined` deep inside the SQLite write loop
 * (which would surface as a 500 from inside storage).
 */
class BadRequest extends Data.TaggedError("BadRequest")<{ reason: string }> {
  get message() {
    return `bad request: ${this.reason}`;
  }
}

/**
 * /api/sync was reached without a WebSocket Upgrade header. The caller must
 * open a proper WebSocket connection — plain HTTP is not accepted on this route.
 */
class UpgradeRequired extends Data.TaggedError("UpgradeRequired")<{}> {}

/** The request URL didn't match any /api/* route we own. */
class RouteNotFound extends Data.TaggedError("RouteNotFound")<{
  path: string;
}> {}

/**
 * A free-tier outline is at its node ceiling and the write would grow it past
 * the cap (#170). Mapped to a 403 whose body names the reason + limit so the
 * client can surface an upgrade prompt (mirroring the protected-node rejection).
 * Never raised for edits/moves/deletes, and never for a paid user — see
 * batchExceedsNodeLimit / the DO's applyBatchGated.
 */
class NodeLimitExceeded extends Data.TaggedError("NodeLimitExceeded")<{}> {}

/** The edit would overwrite a newer outline state. */
class StaleOutlineWrite extends Data.TaggedError("StaleOutlineWrite")<{}> {}

/** An ordinary write would change owner-locked content. */
class NodeLocked extends Data.TaggedError("NodeLocked")<{}> {}

/** A legacy client cannot safely rewrite a numbered node it sees as a bullet. */
class ClientUpgradeRequired extends Data.TaggedError(
  "ClientUpgradeRequired",
)<{}> {}

// --- ensureSeededE ----------------------------------------------------------

/**
 * Effect-native one-time D1 → DO import. Returns `Effect<void, never>`:
 *
 * - `SeedLegacyTablesAbsent` (no legacy tables on a fresh deploy) is absorbed
 *   here — the seed call is skipped and the DO starts empty/as-is, which is
 *   the correct behaviour.
 * - A *real* D1 failure (network error, malformed SQL, unexpected table error)
 *   is promoted to an Effect *defect* via `Effect.die` so the DO is NOT marked
 *   seeded — the import will retry on the next load rather than silently losing
 *   the owner's pre-DO data.
 */
function ensureSeededE(
  stub: DurableObjectStub<UserOutlineDO>,
  env: Env,
): Effect.Effect<void> {
  const owner = env.APP_OWNER ?? "owner";

  // Fetch both legacy tables in parallel. The `SeedLegacyTablesAbsent` typed
  // error signals the expected "no legacy tables" case; any other thrown error
  // is promoted to a defect so the DO stays un-seeded and retries on next load.
  const queryLegacyData = Effect.callback<
    {
      nodeRows: NodeRow[];
      kvRows: { collection: string; key: string; value: string }[];
    },
    SeedLegacyTablesAbsent
  >((resume) => {
    Promise.all([
      env.DB.prepare(
        "SELECT id, parentId, prevSiblingId, text, isTask, completed, collapsed, bookmarkedAt, createdAt, updatedAt FROM nodes WHERE owner = ?",
      )
        .bind(owner)
        .all<NodeRow>(),
      env.DB.prepare("SELECT collection, key, value FROM kv WHERE owner = ?")
        .bind(owner)
        .all<{ collection: string; key: string; value: string }>(),
    ]).then(
      ([nodeResult, kvResult]) =>
        resume(
          Effect.succeed({
            nodeRows: nodeResult.results,
            kvRows: kvResult.results,
          }),
        ),
      (err) => {
        if (/no such table/i.test(String(err))) {
          // Expected on fresh deploys — no legacy rows to import.
          resume(Effect.fail(new SeedLegacyTablesAbsent()));
        } else {
          // Real D1 failure — promote to defect so we don't mark the DO seeded.
          resume(Effect.die(err));
        }
      },
    );
  });

  return Effect.gen(function* () {
    const seeded = yield* Effect.promise(() => stub.isSeeded());
    if (seeded) return;

    const data = yield* queryLegacyData.pipe(
      // Absorb the expected no-tables case: produce empty seed data so the
      // stub.seed() call still runs and marks the DO seeded, preventing
      // repeated D1 queries on every subsequent request.
      Effect.catchTag("SeedLegacyTablesAbsent", () =>
        Effect.succeed({
          // SAFETY: empty array literals, so the asserted element types hold trivially.
          nodeRows: [] as NodeRow[],
          // SAFETY: empty array literal, so the asserted element type holds trivially.
          kvRows: [] as { collection: string; key: string; value: string }[],
        }),
      ),
    );

    yield* Effect.promise(() =>
      stub.seed({
        nodes: data.nodeRows.map(rowToNode),
        kv: data.kvRows.map((r) => ({
          collection: r.collection,
          key: r.key,
          // SAFETY: casting to unknown is a no-op; the JSON value is re-encoded, never interpreted here.
          value: JSON.parse(r.value) as unknown,
        })),
      }),
    );
  });
}

// --- Route handlers ---------------------------------------------------------
// These return Effects whose typed error channel carries only `BadRequest` (a
// validation failure → 400). Real DO/runtime throws stay defects → 500. The DO
// write methods below operate only on already-decoded input, so they stay total.

/**
 * Parse a request's JSON body and decode it against `schema`, failing with a
 * typed `BadRequest` on either malformed JSON or a shape the schema rejects.
 * This is the trust-boundary gate (the schemas live in worker/wire.ts): a bad
 * body is rejected here, before it can reach the DO and fault mid-write.
 */
function decodeBody<S extends Schema.Top>(
  request: Request,
  schema: S,
): Effect.Effect<S["Type"], BadRequest, S["DecodingServices"]> {
  return Effect.gen(function* () {
    const raw = yield* Effect.tryPromise({
      try: () => request.json(),
      catch: () => new BadRequest({ reason: "malformed JSON body" }),
    });
    return yield* Schema.decodeUnknownEffect(schema)(raw).pipe(
      Effect.mapError((issue) => new BadRequest({ reason: issue.message })),
    );
  });
}

const historyPaths = ["/api/version-history", "/api/version-history/restore"];

const handleVersionHistory = Effect.fn("Worker.versionHistory")(function* (
  request: Request,
  url: URL,
  env: Env,
  account: string | undefined,
) {
  if (
    !isRecoveryOrigin(url.origin, env.BETTER_AUTH_URL) ||
    request.method !== "POST" ||
    request.headers.has("authorization") ||
    request.headers.get("origin") !== env.BETTER_AUTH_URL ||
    request.headers.get("content-type")?.split(";")[0]?.trim() !==
      "application/json"
  )
    return json({ error: "not found" }, 404);
  if (!account) return json({ error: "unauthorized" }, 401);
  if (request.headers.get("x-dotflowy-expected-account") !== account)
    return json({ error: "account changed" }, 412);
  if (recoveryMode(env, account) === "off")
    return json({ error: "not found" }, 404);

  const stub = env.USER_OUTLINE.get(
    env.USER_OUTLINE.idFromName(resolveUserId(account, env)),
  );
  if (url.pathname === "/api/version-history/restore") {
    const review = yield* decodeBody(request, RestoreVersionBody);
    const seq = yield* Effect.promise(async () =>
      stub.restoreNodeText(review, "live"),
    );
    if (seq === "stale") return yield* new StaleOutlineWrite();
    if (seq === "locked") return yield* new NodeLocked();
    if (seq === "unavailable") return json({ error: "not found" }, 404);
    return json({ seq });
  }

  const { nodeId, cursor } = yield* decodeBody(request, VersionHistoryBody);
  const page = yield* Effect.promise(async () =>
    stub.nodeHistory(nodeId, cursor, "live"),
  );
  if (!page || page.currentText === null) {
    if (cursor) return yield* new StaleOutlineWrite();
    return json({ error: "not found" }, 404);
  }
  // Project each side separately. Never send raw node images, unrelated IDs,
  // provenance, or the hidden text on either side of a kind change.
  return json({
    timeline: page.timeline,
    seq: page.seq,
    currentText: page.currentText,
    revisions: page.revisions
      // Hiding an unchanged side must not credit a kind change for the text.
      .filter(({ before, after }) => before?.text !== after?.text)
      .map(
        ({
          seq,
          opIndex,
          recordedAt,
          channel,
          typingStart,
          before,
          after,
        }) => ({
          seq,
          opIndex,
          recordedAt,
          channel,
          ...(typingStart !== null && { typingStart }),
          before: versionText(before),
          after: versionText(after),
        }),
      )
      .filter(({ before, after }) => before !== null || after !== null),
    nextCursor: page.nextCursor,
  } satisfies VersionHistoryPage);
});

function handleNodes(
  request: Request,
  stub: DurableObjectStub<UserOutlineDO>,
  env: Env,
  billingUserId: string,
  scope: ScopeCan,
  editingSession?: string,
): Effect.Effect<
  Response,
  | BadRequest
  | NodeLimitExceeded
  | StaleOutlineWrite
  | NodeLocked
  | ClientUpgradeRequired
> {
  return Effect.gen(function* () {
    const supportsNumbered =
      request.headers.get("x-dotflowy-numbered") === "true";
    // Bind ordinary requests to the original session without selecting the
    // separate recovery protocol. Neither header chooses the outline.
    const expected = request.headers.get("x-dotflowy-expected-account");
    if (expected !== null && expected !== billingUserId)
      return json({ error: "account changed" }, 412);
    const account = request.headers.get("x-dotflowy-account");
    const timeline = request.headers.get("x-dotflowy-timeline") ?? undefined;
    if (request.method !== "GET" && timeline !== undefined) {
      if (expected === null) return json({ error: "account changed" }, 412);
      if (
        account !== null ||
        !Schema.is(StoredTextBody.fields.timeline)(timeline)
      )
        return yield* new BadRequest({ reason: "invalid live timeline" });
    }
    if (account !== null) {
      if (account !== billingUserId)
        return json({ error: "account changed" }, 412);
      const url = new URL(request.url);
      if (
        url.pathname !== "/api/nodes" ||
        !isRecoveryOrigin(url.origin, env.BETTER_AUTH_URL) ||
        request.headers.has("authorization") ||
        ((request.headers.has("origin") ||
          (url.protocol === "https:" && request.method !== "GET")) &&
          request.headers.get("origin") !== env.BETTER_AUTH_URL)
      )
        return json({ error: "local editing paused" }, 503);
      // Only a read may signal fallback. Queued writes must stay pending.
      if (recoveryMode(env, billingUserId) !== "active")
        return json(
          { error: "local editing paused" },
          request.method === "GET" ? 403 : 503,
        );
    }
    switch (request.method) {
      case "GET": {
        if (account !== null) {
          const since = request.headers.get("x-dotflowy-since");
          const base = yield* Effect.promise(async () =>
            stub.recoverySnapshot(
              timeline,
              since !== null && /^\d{1,15}$/.test(since)
                ? Number(since)
                : undefined,
            ),
          );
          return json(base, 200, { "cache-control": "private, no-store" });
        }
        const nodes = yield* Effect.promise(() => stub.getNodes());
        return json(supportsNumbered ? nodes : nodes.map(legacyNumberedNode));
      }
      case "POST": {
        if (account !== null) {
          const body = yield* decodeBody(request, StoredActionBody);
          const limit =
            body.storedAction.kind === "create" ||
            body.storedAction.kind === "split"
              ? nodeLimitForPlan(
                  yield* Effect.promise(() => getPlan(billingUserId, env)),
                )
              : null;
          const seq = yield* Effect.promise(async () =>
            stub.applyStoredAction(body, limit),
          );
          if (seq === "stale") return yield* new StaleOutlineWrite();
          if (seq === "locked") return yield* new NodeLocked();
          if (seq === null) return yield* new NodeLimitExceeded();
          return json({ seq });
        }
        const { ops, nodes, clientId, expectedSeq, baseSeq, batchId } =
          yield* decodeBody(request, NodesPostBody);
        // Atomic-batch path: a single structural mutation arrives as a list of
        // ops and persists as ONE DO frame (one seq, one broadcast). Reply with
        // that seq so the client can hold its optimistic overlay until the frame
        // echoes back — closing the half-applied / reverted-state window.
        //
        // Free-tier node ceiling (#170): resolve the caller's limit and let the
        // DO reject a batch that would grow the outline past it (null seq → 403).
        // A pure-delete batch can never grow the outline, so skip the plan query
        // (deletes are never blocked) — most structural edits (moves) DO touch
        // existing nodes, but the DO's per-op growth count makes that safe.
        //
        // getPlan takes the BILLING id (`session.user.id`), NOT the DO-routing id:
        // the subscription table is keyed on the raw Better Auth `user.id`, but
        // resolveUserId collapses the OWNER to the constant 'default' DO — so
        // querying the resolved id would miss the owner's comp row and wrongly
        // read `free`. Same split the MCP branch makes (getPlan(token.userId) with
        // a separately-resolved DO stub).
        if (ops) {
          const growable = ops.some((o) => o.op !== "delete");
          const limit = growable
            ? nodeLimitForPlan(
                yield* Effect.promise(() => getPlan(billingUserId, env)),
              )
            : null;
          const seq = yield* Effect.promise(async () =>
            stub.liveBatch(
              timeline,
              ops,
              limit,
              clientId,
              expectedSeq,
              scope("outline.lock"),
              supportsNumbered,
              baseSeq,
              batchId,
            ),
          );
          if (seq === "upgrade")
            return yield* Effect.fail(new ClientUpgradeRequired());
          if (seq === "stale")
            return yield* Effect.fail(new StaleOutlineWrite());
          if (seq === "locked") return yield* Effect.fail(new NodeLocked());
          if (seq === null) return yield* Effect.fail(new NodeLimitExceeded());
          return json({ seq });
        }
        // Legacy upsert path: the first-run seed and any pre-batch client. Kept
        // for back-compat during rollout — gated too, so a raw POST can't slip
        // past the cap the batch path enforces.
        if (nodes?.length) {
          const limit = nodeLimitForPlan(
            yield* Effect.promise(() => getPlan(billingUserId, env)),
          );
          const applied = yield* Effect.promise(async () =>
            stub.liveUpsert(timeline, nodes, limit, clientId, supportsNumbered),
          );
          if (applied === "stale") return yield* new StaleOutlineWrite();
          if (applied === "upgrade")
            return yield* Effect.fail(new ClientUpgradeRequired());
          if (applied === "locked") return yield* Effect.fail(new NodeLocked());
          if (!applied) return yield* Effect.fail(new NodeLimitExceeded());
        }
        return json({ ok: true });
      }
      case "PATCH": {
        const body =
          account === null
            ? yield* decodeBody(request, NodesPatchBody)
            : yield* decodeBody(request, StoredTextBody);
        const seq = yield* Effect.promise(async () =>
          "storedText" in body
            ? stub.patchStoredText(body)
            : stub.livePatch(
                timeline,
                body.updates,
                body.clientId,
                scope("outline.lock"),
                supportsNumbered,
                body.receipt,
                editingSession,
              ),
        );
        if (seq === "stale") return yield* Effect.fail(new StaleOutlineWrite());
        if (seq === "upgrade")
          return yield* Effect.fail(new ClientUpgradeRequired());
        if (seq === "locked") return yield* Effect.fail(new NodeLocked());
        return json({ ok: true, seq });
      }
      case "DELETE": {
        const { ids, clientId } = yield* decodeBody(request, NodesDeleteBody);
        if (ids.length) {
          const deleted = yield* Effect.promise(async () =>
            stub.liveDelete(timeline, ids, clientId, supportsNumbered),
          );
          if (deleted === "stale") return yield* new StaleOutlineWrite();
          if (deleted === "upgrade")
            return yield* Effect.fail(new ClientUpgradeRequired());
          if (!deleted) return yield* Effect.fail(new NodeLocked());
        }
        return json({ ok: true });
      }
      default:
        return json({ error: "method not allowed" }, 405);
    }
  });
}

/** A theme write: a preset id, or a well-formed custom theme.
 *  A malformed `custom:` value never reaches storage. */
const ThemePreferenceRow = Schema.Struct({
  key: Schema.Literal("appearance:color-theme"),
  theme: Schema.Union([
    CustomThemeId,
    Schema.String.check(Schema.isPattern(/^(?!custom:)[a-z0-9-]{1,40}$/)),
  ]),
});

function handleKv(
  request: Request,
  stub: DurableObjectStub<UserOutlineDO>,
  collection: string,
  env: Env,
  billingUserId: string,
): Effect.Effect<Response, BadRequest> {
  return Effect.gen(function* () {
    switch (request.method) {
      case "GET":
        return json(yield* Effect.promise(() => stub.getKv(collection)));
      case "POST": {
        // `?op=claim` is the atomic get-or-create: insert the value only if the
        // key is absent, return the authoritative one. Used by the daily plugin
        // to race-safely create today's note / container (the DO serializes it).
        if (new URL(request.url).searchParams.get("op") === "claim") {
          const { key, value } = yield* decodeBody(request, KvClaimBody);
          if (
            collection === "account-prefs" &&
            (key === "appearance:color-theme" ||
              Schema.is(
                Schema.Struct({
                  key: Schema.Literal("appearance:color-theme"),
                }),
              )(value))
          )
            return json(
              { error: "theme preferences do not support claims" },
              400,
            );
          // SAFETY: value came from a JSON-parsed request body validated as { nodeId } by the daily claim client
          const claimValue = value as KvClaim;
          const claimed: KvClaim = yield* Effect.promise(() =>
            stub.getOrCreateKv(collection, key, claimValue),
          );
          return json({ value: claimed });
        }
        const { rows } = yield* decodeBody(request, KvUpsertBody);
        if (collection === "account-prefs") {
          const themeRows = rows.filter(
            (row) =>
              row.key === "appearance:color-theme" ||
              Schema.is(
                Schema.Struct({
                  key: Schema.Literal("appearance:color-theme"),
                }),
              )(row.value),
          );
          if (themeRows.length) {
            const can = permissionsFor(
              yield* Effect.promise(() =>
                getPrincipal(billingUserId, env, "session"),
              ),
            );
            for (const row of themeRows) {
              if (row.key !== "appearance:color-theme")
                return json({ error: "invalid theme key" }, 400);
              const value = yield* Schema.decodeUnknownEffect(
                ThemePreferenceRow,
              )(row.value).pipe(
                Effect.mapError(
                  () => new BadRequest({ reason: "invalid theme preference" }),
                ),
              );
              if (!can("theme.save", { theme: value.theme })) {
                return json(
                  {
                    error: "paid_theme",
                    message: "Themes are included with Unlimited and Founding.",
                  },
                  403,
                );
              }
            }
          }
        }
        if (rows.length)
          yield* Effect.promise(() => stub.upsertKv(collection, rows));
        return json({ ok: true });
      }
      case "DELETE": {
        const { keys } = yield* decodeBody(request, KvDeleteBody);
        if (keys.length)
          yield* Effect.promise(() => stub.deleteKv(collection, keys));
        return json({ ok: true });
      }
      default:
        return json({ error: "method not allowed" }, 405);
    }
  });
}

/** Link title unfurl: fetch a pasted URL's <title> server-side so a
 *  bare-url link can upgrade its label. The ONLY 400 is a missing or
 *  non-http(s) `url` param; every other "no title" reason (blocked target,
 *  non-HTML, unreachable, timeout) is a 200 `{title:null}` from unfurlTitleE.
 *  Per-user rate-limited (the fetch is an authenticated SSRF surface). Shared
 *  by the browser session and the ChatGPT frame. */
function handleUnfurl(
  url: URL,
  env: Env,
  userId: string,
): Effect.Effect<Response, BadRequest> {
  return Effect.gen(function* () {
    const target = url.searchParams.get("url");
    if (!target || !isHttpUrlString(target)) {
      return yield* Effect.fail(
        new BadRequest({ reason: "missing or non-http(s) url param" }),
      );
    }
    const { success } = yield* Effect.promise(() =>
      env.UNFURL_LIMIT.limit({ key: userId }),
    );
    if (!success) return json({ error: "rate limited" }, 429);
    return json({ title: yield* unfurlTitleE(target) }, 200, {
      "cache-control": "private, no-store",
    });
  });
}

/** Rich embed lookup, only after the user opted into external embeds. Shared
 *  by the browser session and the ChatGPT frame. */
function handleEmbedLookup(
  request: Request,
  url: URL,
  stub: DurableObjectStub<UserOutlineDO>,
  env: Env,
  userId: string,
): Effect.Effect<Response> {
  return Effect.gen(function* () {
    if (request.method !== "GET")
      return json({ error: "method not allowed" }, 405);
    const target = url.searchParams.get("url");
    if (!target) return json({ embed: null });
    const preferencesResult = Schema.decodeUnknownOption(
      Schema.Array(Schema.Unknown),
    )(yield* Effect.promise(() => stub.getKv("account-prefs")));
    const preferences =
      preferencesResult._tag === "Some" ? preferencesResult.value : [];
    const enabled = preferences.some(Schema.is(ExternalEmbedsPreference));
    if (!enabled) return json({ embed: null });
    const { success } = yield* Effect.promise(() =>
      env.UNFURL_LIMIT.limit({ key: userId }),
    );
    if (!success) return json({ error: "rate limited" }, 429);
    return json({ embed: yield* lookupEmbedE(target) });
  });
}

function handleWeekStart(
  request: Request,
  stub: DurableObjectStub<UserOutlineDO>,
  env: Env,
  billingUserId: string,
): Effect.Effect<Response, BadRequest | NodeLimitExceeded | NodeLocked> {
  return Effect.gen(function* () {
    if (request.method !== "POST")
      return json({ error: "method not allowed" }, 405);
    const body = yield* decodeBody(request, WeekStartPostBody);
    const limit = nodeLimitForPlan(
      yield* Effect.promise(() => getPlan(billingUserId, env)),
    );
    // SAFETY: the generated DurableObjectStub surface does not preserve this
    // class method's concrete RPC return type, but the called method does.
    const result = yield* Effect.promise(
      () =>
        (body.operation === "set"
          ? stub.migrateWeekStart(body.weekStart, limit)
          : stub.canonicalizeWeekStart(
              limit,
            )) as Promise<WeekStartMigrationResult>,
    );
    if ("error" in result) {
      if (result.error === "node_limit")
        return yield* Effect.fail(new NodeLimitExceeded());
      return yield* Effect.fail(new NodeLocked());
    }
    return json(result);
  });
}

/** Default number of pending waitlist rows a batch announces to when neither
 *  explicit emails nor `all` is given. Kept small so a bare call is safe. */
const ANNOUNCE_BATCH_DEFAULT = 25;
const ANNOUNCE_BATCH_MAX = 500;

/** The public site where signup is now open (#294). The launch blast points at
 *  the marketing origin, NOT the app origin. Pinned, not derived from url.origin. */
const ANNOUNCE_SIGNUP_URL = "https://dotflowy.com";

/**
 * Resolve the target addresses for an admin announcement batch, then email + stamp
 * each (#294). Explicit `emails` win; otherwise it pulls not-yet-notified waitlist
 * rows — every row with `all`, else the oldest `limit`. Runs on the Worker because
 * sendAnnouncements sends through the `send_email` binding, which only exists here.
 * The `notifiedAt` stamp (migration 0009) makes a re-run safe to re-send.
 */
async function runAnnounceBatch(
  env: Env,
  body: { emails?: readonly string[]; all?: boolean; limit?: number },
): Promise<AnnounceBatchResult & { count: number }> {
  let targets: string[];
  if (body.emails && body.emails.length > 0) {
    targets = body.emails.map(normalizeEmail).filter(isPlausibleEmail);
  } else {
    const limit = body.all
      ? null
      : Math.max(
          1,
          Math.min(body.limit ?? ANNOUNCE_BATCH_DEFAULT, ANNOUNCE_BATCH_MAX),
        );
    targets = await pendingAnnounceEmails(env, limit);
  }
  const result = await sendAnnouncements(env, targets, ANNOUNCE_SIGNUP_URL);
  return { ...result, count: result.notified.length };
}

// --- Admin restore (PITR) ----------------------------------------------------

/**
 * Resolve the target user id for an admin restore from EXACTLY one of `userId`
 * / `email`. The DO is keyed by the stable `user.id` (a DO name is permanent —
 * never key it off an email); an `email` is only a lookup into D1's identity
 * `user` table (case-insensitive, forgiving of how it was entered). Fails with a
 * typed `BadRequest` on both-or-neither, or an email with no account — mapped to
 * a clean 400, never a DO round-trip.
 */
function resolveRestoreUserId(
  env: Env,
  body: { userId?: string; email?: string },
): Effect.Effect<string, BadRequest> {
  return Effect.gen(function* () {
    const userId = body.userId?.trim();
    const email = body.email?.trim();
    if (userId && email) {
      return yield* Effect.fail(
        new BadRequest({
          reason: "provide either a user id or an email, not both",
        }),
      );
    }
    if (userId) return userId;
    if (!email) {
      return yield* Effect.fail(
        new BadRequest({ reason: "a user id or an email is required" }),
      );
    }
    const row = yield* Effect.promise(() =>
      env.DB.prepare('SELECT id FROM "user" WHERE lower(email) = lower(?)')
        .bind(email)
        .first<{ id: string }>(),
    );
    if (!row) {
      return yield* Effect.fail(
        new BadRequest({ reason: `no user with email ${email}` }),
      );
    }
    return row.id;
  });
}

// --- Main API pipeline ------------------------------------------------------

function agentTextWrites(
  stub: DurableObjectStub<UserOutlineDO>,
  outlineId: string,
  env: Env,
  executionCtx: ExecutionContext,
): AfterTextWrite {
  return (writes) => {
    executionCtx.waitUntil(
      Effect.runPromise(
        Effect.forEach(
          writes,
          (write) =>
            Effect.gen(function* () {
              const text = yield* unfurlTextE(write.before, write.text, (url) =>
                rateLimitedTitleE(url, env.UNFURL_LIMIT, outlineId),
              );
              if (text !== write.text)
                yield* Effect.promise(() =>
                  stub.upgradeLinkText(write.nodeId, write.text, text),
                );
            }),
          { concurrency: 3, discard: true },
        ),
      ).catch(() => console.warn("MCP title lookup failed")),
    );
  };
}

/**
 * Routes an authenticated /api/* request. Returns an Effect whose typed error
 * channel carries only the *expected* validation failures — callers can
 * exhaustively handle them with `Effect.catchTag`. Unexpected failures (DO
 * errors, D1 errors, runtime throws) escape as defects and surface as 500s via
 * the `runPromise().catch()` in `fetch`.
 */
function handleApiRequest(
  request: Request,
  url: URL,
  env: Env,
  executionCtx: ExecutionContext,
): Effect.Effect<
  Response,
  | UnknownCollection
  | UpgradeRequired
  | RouteNotFound
  | BadRequest
  | NodeLimitExceeded
  | NodeLocked
  | StaleOutlineWrite
  | ClientUpgradeRequired
> {
  return Effect.gen(function* () {
    // Separate ingress: a frame never falls back to a browser account.
    if (url.pathname.startsWith("/api/embed/")) {
      const match =
        /^\/api\/embed\/([a-f0-9-]{36})\/(redeem|status|sync|nodes|kv|unfurl|embeds|daily\/week-start)$/.exec(
          url.pathname,
        );
      if (!match) return json({ error: "not found" }, 404);
      const [, frame, action] = match;
      const origin = request.headers.get("origin");
      if (
        origin !== url.origin &&
        (origin || request.method !== "GET" || action === "sync")
      )
        return json({ error: "invalid origin" }, 403);
      if (action === "redeem") {
        if (request.method !== "POST")
          return json({ error: "expected POST" }, 405);
        const { ticket } = yield* decodeBody(
          request,
          Schema.Struct({ ticket: Schema.String.check(Schema.isUUID()) }),
        );
        return yield* Effect.promise(() =>
          redeemTicket(env.DB, ticket, frame!),
        );
      }
      const session = yield* Effect.promise(() =>
        embedSession(env.DB, request, frame!),
      );
      if (!session) return json({ error: "expired" }, 401);
      const scope = session.writable ? "write" : "read";
      const can = permissionsFor(
        yield* Effect.promise(() => getPrincipal(session.userId, env, scope)),
      );
      if (
        !can("agent.use") ||
        (request.method !== "GET" && !can("outline.write"))
      )
        return json({ error: "forbidden" }, 403);
      const { expires } = session;
      // Time left, not a timestamp, so the frame's clock cannot skew renewal.
      if (action === "status")
        return json(
          { ttl: expires - Date.now(), writable: can("outline.write") },
          200,
          {
            "cache-control": "no-store",
          },
        );
      const id = resolveUserId(session.userId, env);
      if (action === "unfurl") return yield* handleUnfurl(url, env, id);
      const stub = env.USER_OUTLINE.get(env.USER_OUTLINE.idFromName(id));
      if (id === OWNER_DO_ID && request.method === "GET")
        yield* ensureSeededE(stub, env);
      if (action === "embeds")
        return yield* handleEmbedLookup(request, url, stub, env, id);
      if (action === "daily/week-start")
        return yield* handleWeekStart(request, stub, env, session.userId);
      if (action === "sync") {
        if (request.headers.get("upgrade") !== "websocket")
          return yield* new UpgradeRequired();
        // Bound revocation lag without querying D1 on every broadcast. An
        // active frame resumes through the normal authenticated reconnect.
        const lease = Math.min(expires, Date.now() + 60_000);
        const upgrade = new Request(
          `${url.origin}/embed-sync?expires=${lease}`,
          { headers: { Upgrade: "websocket" } },
        );
        return yield* Effect.promise(() => stub.fetch(upgrade));
      }
      if (action === "nodes")
        return yield* handleNodes(
          request,
          stub,
          env,
          session.userId,
          scopePermissionsFor(scope),
        );
      // The editor's own collections, as in the app: its header and view menu
      // read release state and toggle preferences.
      const collection = url.searchParams.get("collection");
      if (!collection || !KV_COLLECTIONS.has(collection))
        return json({ error: "unavailable collection" }, 403);
      return yield* handleKv(request, stub, collection, env, session.userId);
    }
    // executionCtx lets auth ride transactional-email sends on waitUntil
    // (worker/auth.ts sendResetPassword) instead of blocking the response.
    const auth = createAuth(env, url.origin, executionCtx);

    // Better Auth owns everything under /api/auth/* (sign-up/in/out, session,
    // and — via the mcp plugin — the OAuth authorize/token/register endpoints).
    if (url.pathname.startsWith("/api/auth/")) {
      // Another tab can switch the cookie during local cleanup. Check the
      // session on this very request before Better Auth can change it.
      const expected = request.headers.get("x-dotflowy-expected-account");
      if (
        expected !== null &&
        (url.pathname === "/api/auth/sign-out" ||
          url.pathname === "/api/auth/delete-user")
      ) {
        const session = yield* Effect.promise(() =>
          auth.api.getSession({ headers: request.headers }),
        );
        if (session?.user.id !== expected)
          return json(
            { message: "Your account changed. Reload and try again." },
            412,
          );
      }
      return yield* Effect.promise(() =>
        handleMcpAuthRequest(auth, request, env.DB),
      );
    }

    // Public signup config (#293): the SPA reads whether signup is OPEN (offer
    // the sign-up form or say signups are paused) and the PUBLIC Turnstile site key (render the widget).
    // No session, no DO — dumb + static, like the OAuth discovery routes. Sits
    // before the session gate on purpose (the signed-out AuthScreen fetches it).
    // A missing key returns null so the client renders no widget, which matches
    // the server registering no captcha plugin — dev/no-key parity.
    if (url.pathname === "/api/auth-config") {
      return json({
        signupOpen: isSignupOpen(env),
        turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? null,
      });
    }

    // This is a widget-loading gate, not an Amp credential. Never authorize by
    // email/admin status or accept a caller-supplied identity or script URL.
    if (url.pathname === "/api/feedback-widget") {
      const config = {
        clientId: env.AMP_FEEDBACK_CLIENT_ID,
        userId: env.AMP_FEEDBACK_USER_ID,
      };
      if (!Schema.is(AmpFeedbackConfig)(config)) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      const session = yield* Effect.promise(() =>
        auth.api.getSession({ headers: request.headers }),
      );
      if (!session || session.user.id !== config.userId) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      if (request.method !== "GET")
        return json({ error: "method not allowed" }, 405, { Allow: "GET" });
      return json(config);
    }

    if (url.pathname === "/api/admin/reconnect-notice") {
      const bearerAuthorized = reconnectBearerAuthorized(
        request.headers.get("authorization"),
        env.RECONNECT_NOTICE_TOKEN,
      );
      const session = bearerAuthorized
        ? null
        : yield* Effect.promise(() =>
            auth.api.getSession({ headers: request.headers }),
          );
      const can = sessionRole(session, env);
      if (!bearerAuthorized && !can?.("admin.access")) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      if (request.method !== "POST") {
        return json({ error: "method not allowed" }, 405);
      }
      if (
        request.headers.get("content-type")?.split(";")[0]?.trim() !==
          "application/json" ||
        (request.headers.get("origin") &&
          request.headers.get("origin") !== url.origin)
      ) {
        return json({ error: "invalid origin or content type" }, 403);
      }
      const body = yield* decodeBody(request, ReconnectNoticeBody);
      // Await the sequential batch so the operator receives every send outcome.
      return json(yield* Effect.promise(() => runReconnectNotice(env, body)));
    }

    // Admin-only: email the launch "Dotflowy is open" blast to the waitlist
    // (#294). Admin-gate FIRST, then method-check: a non-admin gets the same
    // 404 for any method (not 401), so a probe can't confirm the route — the surface shouldn't advertise itself. Driven by scripts/announce.ts.
    // Lives on the Worker because the send needs the `send_email` binding; the
    // `notifiedAt` stamp (migration 0009) makes it safe to re-run.
    if (url.pathname === "/api/admin/announce") {
      const session = yield* Effect.promise(() =>
        auth.api.getSession({ headers: request.headers }),
      );
      const can = sessionRole(session, env);
      if (!can?.("admin.access")) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      if (request.method !== "POST") {
        return json({ error: "method not allowed" }, 405);
      }
      const body = yield* decodeBody(request, AdminAnnouncePostBody);
      return json(yield* Effect.promise(() => runAnnounceBatch(env, body)));
    }

    // Admin-only: restore ONE user's outline to a point in the DO's free 30-day
    // Point-in-Time Recovery window (#220). Same 404-not-401 admin gate as the
    // announce route (the surface shouldn't advertise itself). Isolation
    // is by construction: the route addresses one DO by the target's user id, so
    // no other user is ever touched. The route resolves the id (never the email)
    // and routes through resolveUserId, so restoring the OWNER hits the 'default'
    // DO. PITR is unavailable in local dev — see docs/runbooks/restore-user-pitr.md.
    if (url.pathname === "/api/admin/restore") {
      const session = yield* Effect.promise(() =>
        auth.api.getSession({ headers: request.headers }),
      );
      const can = sessionRole(session, env);
      if (!can?.("admin.access")) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      if (request.method !== "POST") {
        return json({ error: "method not allowed" }, 405);
      }
      const body = yield* decodeBody(request, AdminRestorePostBody);

      // Identity: EXACTLY one of userId / email. The DO is keyed by the stable
      // user id, never the email (a DO name is permanent) — an email only looks
      // one up in D1's identity table.
      const targetUserId = yield* resolveRestoreUserId(env, body);

      // Where in time (pure, unit-tested): a timestamp within the 30-day window
      // or a raw bookmark (the undo path). A bad shape is a clean 400 here, not a
      // 500 from getBookmarkForTime deep in the DO.
      const target = resolveRestorePoint(body, Date.now());
      if (!target.ok) {
        return yield* Effect.fail(new BadRequest({ reason: target.reason }));
      }

      const restoreStub = env.USER_OUTLINE.get(
        env.USER_OUTLINE.idFromName(resolveUserId(targetUserId, env)),
      );
      const result = yield* Effect.promise(() =>
        restoreStub.restoreToTime(target.point),
      );
      return json(result);
    }

    // Admin-only: list one user's off-site snapshots in R2 (#221) — what dates
    // are available to restore-snapshot below. Same 404-not-401 admin gate.
    if (url.pathname === "/api/admin/backups") {
      const session = yield* Effect.promise(() =>
        auth.api.getSession({ headers: request.headers }),
      );
      const can = sessionRole(session, env);
      if (!can?.("admin.access")) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      if (request.method !== "GET") {
        return json({ error: "method not allowed" }, 405);
      }
      const targetUserId = yield* resolveRestoreUserId(env, {
        userId: url.searchParams.get("userId") ?? undefined,
        email: url.searchParams.get("email") ?? undefined,
      });
      const doName = resolveUserId(targetUserId, env);
      // R2 list caps at 1000 objects per call; follow the cursor so the
      // listing stays complete even if the lifecycle expiry was never applied
      // (list order is lexicographic-ascending = oldest date first, so a
      // truncated single call would hide exactly the recent, useful dates).
      const backups: { key: string; size: number; uploaded: string }[] = [];
      let cursor: string | undefined;
      do {
        const listed: R2Objects = yield* Effect.promise(() =>
          env.BACKUPS.list({ prefix: backupPrefix(doName), cursor }),
        );
        for (const o of listed.objects) {
          backups.push({
            key: o.key,
            size: o.size,
            uploaded: o.uploaded.toISOString(),
          });
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
      return json({ doName, backups });
    }

    // Admin-only: restore ONE user's outline from an off-site R2 snapshot
    // (#221) — the deep path pairing the daily export sweep, for losses older
    // than PITR's 30-day window. DESTRUCTIVE (truncate + reseed), but the DO
    // returns the pre-restore bookmark, so the undo path is the PITR route
    // above with that bookmark. Same identity resolution and 404-not-401 admin
    // gate as the PITR restore; the snapshot is schema-validated before it can
    // reach the DO's SQLite (R2 content is still a trust boundary).
    if (url.pathname === "/api/admin/restore-snapshot") {
      const session = yield* Effect.promise(() =>
        auth.api.getSession({ headers: request.headers }),
      );
      const can = sessionRole(session, env);
      if (!can?.("admin.access")) {
        return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
      }
      if (request.method !== "POST") {
        return json({ error: "method not allowed" }, 405);
      }
      const body = yield* decodeBody(request, AdminSnapshotRestorePostBody);
      if (!isBackupDateKey(body.date)) {
        return yield* Effect.fail(
          new BadRequest({ reason: "date must be YYYY-MM-DD" }),
        );
      }
      const targetUserId = yield* resolveRestoreUserId(env, body);
      const doName = resolveUserId(targetUserId, env);
      // String concatenation, never Date.parse: a calendar-invalid shape like
      // 2026-02-31 must land as a clean "no backup" 400, not a NaN→RangeError
      // defect (a 500) from re-deriving the key through a Date round-trip.
      const key = backupKeyForDate(doName, body.date);
      const object = yield* Effect.promise(() => env.BACKUPS.get(key));
      if (!object) {
        return yield* Effect.fail(
          new BadRequest({ reason: `no backup at ${key}` }),
        );
      }
      const raw = yield* Effect.tryPromise({
        try: () => object.json(),
        catch: () => new BadRequest({ reason: "snapshot is not valid JSON" }),
      });
      const snapshot = yield* Schema.decodeUnknownEffect(OutlineSnapshotSchema)(
        raw,
      ).pipe(
        Effect.mapError(
          (issue) =>
            new BadRequest({ reason: `snapshot rejected: ${issue.message}` }),
        ),
      );
      const snapshotStub = env.USER_OUTLINE.get(
        env.USER_OUTLINE.idFromName(doName),
      );
      const result = yield* Effect.promise(() =>
        snapshotStub.restoreSnapshot({
          nodes: snapshot.nodes,
          kv: snapshot.kv,
        }),
      );
      return json({ key, ...result });
    }

    // OAuth and personal API keys share the same MCP transport and plan gate.
    // Neither grants browser-session access. Capture-only keys cannot use MCP.
    if (mcpPaths.includes(url.pathname)) {
      if (request.method === "OPTIONS") return mcpCorsPreflight();
      const authorization = request.headers.get("authorization");
      const isApiKey = /^Bearer (?:dfc|dfk)_/i.test(authorization ?? "");
      const apiKey = isApiKey
        ? yield* Effect.promise(() =>
            authenticateCaptureKey(env.DB, authorization, Date.now()),
          )
        : null;
      const token = isApiKey
        ? apiKey &&
          (apiKey.permission === "read" || apiKey.permission === "write")
          ? apiKey
          : null
        : yield* Effect.promise(() =>
            auth.api.getMcpSession({ headers: request.headers }),
          );
      if (!token?.userId) {
        // RFC 9728: point the client at the protected-resource metadata so it
        // can discover the authorization server and start the OAuth flow.
        return new Response(
          JSON.stringify({
            error: "unauthorized",
            error_description:
              url.pathname === chatgptPath
                ? "Reconnect Dotflowy in ChatGPT."
                : "Remove the Dotflowy connector in your AI app's settings and add it again with https://app.dotflowy.com/mcp. For the CLI, run `dotflowy login`.",
          }),
          {
            status: 401,
            headers: {
              "content-type": "application/json",
              "www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource${url.pathname}"`,
              "access-control-allow-origin": "*",
              "access-control-expose-headers": "WWW-Authenticate",
            },
          },
        );
      }
      // Token ownership gives the real account. Re-read server-owned identity
      // for current admin policy, including the legacy email fallback.
      const mcpUser = yield* Effect.promise(() =>
        env.DB.prepare('SELECT id, email FROM "user" WHERE id = ?')
          .bind(token.userId)
          .first<{ id: string; email: string }>(),
      );
      // MCP (agent access) is a paid capability (#152/#170). Resolve the plan
      // from the token's `userId`, the Better Auth id the subscription table is
      // keyed on (never the resolved DO id, which collapses the owner to
      // 'default'). A free token gets a clean in-protocol error on tool calls
      // (handleMcp), not a 500. An operator comps themselves with a manual
      // subscription row (getPlan treats it as paid).
      const mcpCan = permissionsFor(
        yield* Effect.promise(() =>
          getPrincipal(
            token.userId,
            env,
            apiKey?.permission === "read" ? "read" : "write",
            mcpUser ? { user: mcpUser } : null,
          ),
        ),
      );
      const outlineId = resolveUserId(token.userId, env);
      const classicStub = env.USER_OUTLINE.get(
        env.USER_OUTLINE.idFromName(outlineId),
      );
      if (apiKey)
        executionCtx.waitUntil(
          env.DB.prepare("UPDATE capture_key SET lastUsedAt = ? WHERE id = ?")
            .bind(Date.now(), apiKey.id)
            .run()
            .catch(() => console.warn("API key last-used update failed")),
        );
      return yield* handleMcp(
        request,
        classicStub,
        mcpCan,
        agentTextWrites(classicStub, outlineId, env, executionCtx),
        {
          env,
          session: mcpUser ? { user: mcpUser } : null,
          executionCtx,
          // Same key the signed-in /api/images route reads.
          readImage: (name) =>
            env.IMAGES.get(`${classicStub.id.toString()}/${name}`),
          ...(!apiKey &&
            authorization && {
              issueTicket: () =>
                issueTicket(env.DB, authorization, mcpCan("outline.write")),
            }),
        },
      );
    }

    // Identity = the validated session's stable user id. No session → 401.
    // Capture-only and read/write keys may append here, never on browser APIs.
    if (url.pathname === "/api/capture") {
      return yield* handleCaptureRequest(request, env, executionCtx);
    }

    if (url.pathname.startsWith("/api/integrations/sandbar-stream/")) {
      return yield* handleWebhookCapture(request, env, executionCtx, {
        source: "sandbar-stream",
        id: url.pathname.slice("/api/integrations/sandbar-stream/".length),
      });
    }
    if (url.pathname === "/api/integrations/voicenotes") {
      return yield* handleWebhookCapture(request, env, executionCtx, {
        source: "voicenotes",
        token: url.searchParams.get("token"),
      });
    }

    const session = yield* Effect.promise(() =>
      auth.api.getSession({ headers: request.headers }),
    );
    if (historyPaths.includes(url.pathname)) {
      return yield* handleVersionHistory(request, url, env, session?.user.id);
    }
    if (
      url.pathname === "/api/admin/pro-rewards" ||
      url.pathname === "/api/admin/pro-codes" ||
      url.pathname === "/api/membership/redeem"
    ) {
      return yield* handleRewards(
        request,
        env,
        session,
        url.pathname !== "/api/membership/redeem",
      );
    }
    if (url.pathname === "/api/admin/feedback") {
      return yield* handleFeedbackInboxRequest(
        request,
        env,
        session,
        executionCtx,
      );
    }
    if (!session) return json({ error: "unauthorized" }, 401);

    if (url.pathname === "/api/mcp-connections") {
      return yield* handleMcpConnections(request, env.DB, session.user.id);
    }
    if (url.pathname === "/api/mcp-consent" && request.method === "GET") {
      const consent = yield* Effect.promise(() =>
        readMcpConsent(
          env.DB,
          session.user.id,
          url.searchParams.get("code") ?? "",
        ),
      );
      return consent
        ? json(
            {
              name: consent.name,
              redirectHost: new URL(consent.redirectURI).host,
              scopes: consent.scope,
              email: session.user.email,
              admin: !!sessionRole(session, env)?.("admin.access"),
            },
            200,
            { "cache-control": "private, no-store" },
          )
        : json(
            {
              error:
                "Invalid or expired connection request. Reconnect from your app.",
            },
            400,
            { "cache-control": "private, no-store" },
          );
    }

    const userId = resolveUserId(session.user.id, env);
    if (
      url.pathname === "/api/images" ||
      url.pathname.startsWith("/api/images/")
    ) {
      const managing =
        request.method !== "GET" ||
        url.pathname === "/api/images" ||
        url.pathname === "/api/images/";
      // Only raster <img> requests can omit the initiating tab's account.
      const expectedAccount =
        !managing && url.pathname === "/api/images/export.zip"
          ? url.searchParams.get("expectedAccount")
          : request.headers.get("x-dotflowy-expected-account");
      if (
        (managing || !rasterPath.test(url.pathname)) &&
        expectedAccount !== session.user.id
      )
        return json(
          { error: "Account changed. Reload before managing files." },
          412,
          { "cache-control": "private, no-store" },
        );
      const stub = env.USER_OUTLINE.get(env.USER_OUTLINE.idFromName(userId));
      const plan = managing
        ? yield* Effect.promise(() => getPlan(session.user.id, env))
        : "free";
      return yield* handleImages(
        request,
        url,
        stub,
        env.IMAGES,
        plan === "free" ? FREE_STORAGE_BYTES : PRO_STORAGE_BYTES,
        plan === "free" ? FREE_FILE_BYTES : PRO_FILE_BYTES,
        nodeLimitForPlan(plan),
      );
    }
    if (url.pathname === "/api/webmcp") {
      const headers = { "cache-control": "private, no-store" };
      if (request.method !== "POST")
        return json({ error: "method not allowed" }, 405, {
          ...headers,
          Allow: "POST",
        });
      if (request.headers.get("origin") !== url.origin)
        return json({ error: "invalid origin" }, 403, headers);
      if (
        request.headers.get("content-type")?.split(";")[0]?.trim() !==
        "application/json"
      )
        return json({ error: "expected JSON" }, 415, headers);
      // A tool registered in a stale signed-in tab must never act on the new
      // account after a cookie switch. This header is a binding, not identity.
      if (request.headers.get("x-dotflowy-account") !== session.user.id)
        return json(
          { error: "account changed; reopen Dotflowy" },
          409,
          headers,
        );
      const can = permissionsFor(
        yield* Effect.promise(() =>
          getPrincipal(session.user.id, env, "session", session),
        ),
      );
      const stub = env.USER_OUTLINE.get(env.USER_OUTLINE.idFromName(userId));
      const response = yield* handleMcp(
        request,
        stub,
        can,
        agentTextWrites(stub, userId, env, executionCtx),
        { env, session, executionCtx },
        true,
      );
      for (const name of Object.keys(Object.fromEntries(response.headers)))
        if (name.startsWith("access-control-")) response.headers.delete(name);
      return response;
    }
    if (url.pathname === "/api/feedback") {
      if (
        request.headers.has("origin") &&
        request.headers.get("origin") !== url.origin
      ) {
        return json({ error: "invalid origin" }, 403);
      }
      return yield* handleFeedbackRequest(request, env, session, executionCtx);
    }

    // What this session may see in the app chrome. A display hint
    // only: every admin route checks admin.access itself.
    if (url.pathname === "/api/account-capabilities") {
      if (request.method !== "GET")
        return json({ error: "method not allowed" }, 405, { Allow: "GET" });
      const can = sessionRole(session, env);
      return json({ admin: !!can?.("admin.access") }, 200, {
        "cache-control": "private, no-store",
      });
    }

    if (url.pathname === "/api/membership/trial") {
      return yield* trialCheckout(request, env.DB, session.user.id, auth);
    }

    if (url.pathname === "/api/membership/billing") {
      if (request.method !== "GET")
        return json({ error: "method not allowed" }, 405, { Allow: "GET" });
      return yield* readBillingSummary(env, session.user.id).pipe(
        Effect.map((summary) =>
          json(summary, 200, { "cache-control": "private, no-store" }),
        ),
        Effect.catchTag("BillingReadError", () =>
          Effect.succeed(
            json({ state: "unavailable" }, 503, {
              "cache-control": "private, no-store",
            }),
          ),
        ),
      );
    }

    if (url.pathname === "/api/membership") {
      if (request.method === "GET") {
        return yield* readMembership(env.DB, session.user.id).pipe(
          Effect.map((membership) =>
            json(membership, 200, { "cache-control": "private, no-store" }),
          ),
          Effect.catchTag(
            ["MembershipStorageError", "RewardStorageError"],
            () =>
              Effect.succeed(
                json(
                  {
                    error:
                      "Membership storage is unavailable. Retry in a moment.",
                  },
                  503,
                  { "cache-control": "private, no-store" },
                ),
              ),
          ),
        );
      }
      if (request.method === "POST") {
        if (
          !request.headers
            .get("content-type")
            ?.startsWith("application/json") ||
          (request.headers.has("origin") &&
            request.headers.get("origin") !== url.origin)
        ) {
          return json({ error: "invalid origin or content type" }, 403);
        }
        const { id } = yield* decodeBody(
          request,
          Schema.Struct({ id: Schema.String.check(Schema.isMaxLength(255)) }),
        );
        yield* Effect.promise(() =>
          acknowledgeWelcome(env.DB, session.user.id, id),
        );
        return json({ ok: true }, 200, {
          "cache-control": "private, no-store",
        });
      }
      return json({ error: "method not allowed" }, 405);
    }

    // The share target's Add to Today: session-only, separate from
    // the key-only /api/capture so neither credential authorizes the other.
    if (url.pathname === "/api/share") {
      return yield* handleShareCapture(request, env, executionCtx, {
        userId: session.user.id,
        stillAuthorized: async () =>
          !!(await auth.api.getSession({ headers: request.headers })),
      });
    }

    if (url.pathname === "/api/keys" || url.pathname === "/api/capture-keys") {
      return yield* handleCaptureKeys(
        request,
        env,
        session.user.id,
        session.session.createdAt,
      );
    }

    // DO-independent, so it runs before the per-user stub is resolved.
    if (url.pathname === "/api/unfurl")
      return yield* handleUnfurl(url, env, userId);

    const stub = env.USER_OUTLINE.get(env.USER_OUTLINE.idFromName(userId));

    // Only the owner's DO ('default') has legacy D1 rows to import; new users
    // start empty, so skip the import (and its D1 query) for them.
    const maybeSeed =
      request.method === "GET" && userId === OWNER_DO_ID
        ? ensureSeededE(stub, env)
        : Effect.sync(() => {});

    if (url.pathname === "/api/embeds") {
      yield* maybeSeed;
      return yield* handleEmbedLookup(request, url, stub, env, userId);
    }

    // Real-time sync: a WebSocket upgrade, forwarded to the caller's DO, which
    // hibernation-accepts it and streams outline changes. The session is
    // already validated above, so the socket only ever opens for an authed
    // user. Seed first (owner only) so the DO's initial snapshot includes any
    // imported legacy rows — the live client no longer GETs /api/nodes.
    if (url.pathname === "/api/sync") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return yield* Effect.fail(new UpgradeRequired());
      }
      const expected = url.searchParams.get("expectedAccount");
      if (expected !== null && expected !== session.user.id)
        return json({ error: "account changed" }, 412);
      yield* maybeSeed;
      return yield* Effect.promise(() => stub.fetch(request));
    }

    if (url.pathname === "/api/nodes") {
      yield* maybeSeed;
      // `stub` routes on the resolved `userId` (owner → 'default'); the plan
      // lookup takes the raw billing id (`session.user.id`) — see handleNodes.
      return yield* handleNodes(
        request,
        stub,
        env,
        session.user.id,
        scopePermissionsFor("session"),
        recoveryMode(env, session.user.id) !== "off"
          ? session.session.id
          : undefined,
      );
    }

    if (url.pathname === "/api/daily/week-start") {
      yield* maybeSeed;
      return yield* handleWeekStart(request, stub, env, session.user.id);
    }

    if (url.pathname === "/api/kv") {
      const collection = url.searchParams.get("collection");
      if (!collection || !KV_COLLECTIONS.has(collection)) {
        return yield* Effect.fail(new UnknownCollection({ collection }));
      }
      yield* maybeSeed;
      return yield* handleKv(request, stub, collection, env, session.user.id);
    }

    return yield* Effect.fail(new RouteNotFound({ path: url.pathname }));
  });
}

// --- Off-site backup sweep (#221) -------------------------------------------

/**
 * Export every user's outline to R2, one JSON snapshot per Durable Object per
 * UTC day (a same-day re-run overwrites — idempotent). Driven by the D1 `user`
 * table (the authoritative id set — deliberately not the eventually-consistent
 * DO enumeration API, per the #155 research), with the owner mapped to the
 * 'default' DO via `backupTargets`. Per-user failures are contained: one
 * broken DO must not starve every user after it of their daily backup, so
 * each export is try/caught, reported to Sentry, and the sweep moves on.
 */
async function runBackupSweep(env: Env, now: number): Promise<void> {
  const { results } = await env.DB.prepare('SELECT id FROM "user"').all<{
    id: string;
  }>();
  const targets = backupTargets(
    results.map((r) => r.id),
    (id) => resolveUserId(id, env),
  );
  let exported = 0;
  for (const doName of targets) {
    try {
      const stub = env.USER_OUTLINE.get(env.USER_OUTLINE.idFromName(doName));
      if (await stub.writeBackup(doName, now)) exported++;
    } catch (err) {
      console.error(`backup sweep: export failed for DO ${doName}`, err);
      Sentry.captureException(err);
    }
  }
  console.log(`backup sweep: ${exported}/${targets.length} DOs exported`);
}

const handler = {
  // Daily off-site backup sweep (#221) — the cron trigger in wrangler.jsonc.
  // AWAITED, not waitUntil: cron handlers get 15 min of wall clock (ample for
  // a per-user export loop at beta scale), and a detached waitUntil promise
  // would put a sweep-level failure (e.g. the D1 user query) outside Sentry's
  // withSentry catch/flush window — the nightly backup could silently stop.
  // Awaiting keeps a total failure loud; per-user failures are contained
  // inside runBackupSweep.
  async scheduled(
    event: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runApiKeyReminderSweep(env, event.scheduledTime).catch((error) => {
        console.error("API key reminder sweep failed", error);
        Sentry.captureException(error);
      }),
    );
    await runBackupSweep(env, event.scheduledTime);
  },

  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    // OAuth discovery for MCP clients (RFC 8414 / RFC 9728). These MUST live at
    // the site root — clients resolve them from the resource origin, not from
    // Better Auth's /api/auth base path — and they're public by spec. The
    // helpers proxy to the mcp plugin's metadata endpoints.
    // Keep the root discovery URL for existing connectors, plus path-aware
    // documents whose resource exactly matches the canonical endpoint or alias.
    if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
      const response = await oauthProviderAuthServerMetadata(
        createAuth(env, url.origin),
      )(request);
      const metadata = await response.json<AuthServerMetadata>();
      const origin = new URL(env.BETTER_AUTH_URL ?? url.origin).origin;
      return Response.json(
        {
          ...metadata,
          authorization_endpoint: `${origin}/api/auth/mcp/authorize`,
          token_endpoint: `${origin}/api/auth/mcp/token`,
          registration_endpoint: `${origin}/api/auth/mcp/register`,
        },
        { headers: response.headers },
      );
    }
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      const suffix = url.pathname.slice(
        "/.well-known/oauth-protected-resource".length,
      );
      if (suffix !== "" && !mcpPaths.includes(suffix))
        return new Response(null, { status: 404 });
      if (!["GET", "HEAD"].includes(request.method))
        return new Response(null, {
          status: 405,
          headers: { allow: "GET, HEAD" },
        });
      const response = await createAuth(env, url.origin).handler(
        new Request(new URL("/.well-known/oauth-protected-resource", url), {
          method: "GET",
          headers: request.headers,
        }),
      );
      const metadata = await response.json<ResourceServerMetadata>();
      return Response.json(
        {
          ...metadata,
          resource: `${new URL(env.BETTER_AUTH_URL ?? url.origin).origin}${suffix || "/mcp"}`,
        },
        {
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "POST, OPTIONS",
            "access-control-allow-headers": "Content-Type, Authorization",
            "access-control-max-age": "86400",
          },
        },
      );
    }

    // The static shell + assets are PUBLIC so the login screen can load. Serve
    // them without instantiating auth — only the data API (and the token-gated
    // `/mcp`, handled in the pipeline below) is gated.
    // Only the landing demo and the embedded outline allow framing.
    // The manifest's share_target action posts here. It never
    // saves; it hands the shared fields to the /share page in its fragment.
    if (url.pathname === "/share" && request.method === "POST") {
      return withFramePolicy(await handleShareLaunch(request, env));
    }

    if (url.pathname !== "/mcp" && !url.pathname.startsWith("/api/")) {
      const response = withFramePolicy(
        await env.ASSETS.fetch(request),
        url.pathname,
      );
      // Reserve this naming pattern for Vite output; never hand-place files
      // with matching names under public/assets, where their bytes could change.
      const extension = /^\/assets\/[^/]+-[\w-]{8}\.(js|css|woff2)$/.exec(
        url.pathname,
      )?.[1];
      const contentType = response.headers.get("Content-Type")?.split(";")[0];
      const expectedType =
        extension === "js"
          ? "text/javascript"
          : extension === "css"
            ? "text/css"
            : "font/woff2";
      // A missing chunk can resolve to the HTML shell even with a 200 or 304.
      // Only a matching asset can update the cache, including on revalidation.
      if (
        extension &&
        contentType === expectedType &&
        (response.status === 200 || response.status === 304) &&
        !request.headers.has("Authorization") &&
        !request.headers.has("Range")
      ) {
        response.headers.set(
          "Cache-Control",
          "public, max-age=31536000, immutable",
        );
      }
      return response;
    }

    // Run the typed pipeline. Typed errors (validation) are caught here and
    // mapped to exact HTTP status codes. Defects (unexpected DO/D1 failures)
    // fall through to the Promise rejection handler, keeping the status code
    // mapping exhaustive and the 500 path reserved for genuine surprises.
    return Effect.runPromise(
      handleApiRequest(request, url, env, ctx).pipe(
        Effect.catchTag("BadRequest", (e) =>
          Effect.succeed(json({ error: e.message }, 400)),
        ),
        Effect.catchTag("UnknownCollection", (e) =>
          Effect.succeed(json({ error: e.message }, 400)),
        ),
        Effect.catchTag("UpgradeRequired", () =>
          Effect.succeed(json({ error: "expected a websocket upgrade" }, 426)),
        ),
        Effect.catchTag("RouteNotFound", () =>
          Effect.succeed(json({ error: "not found" }, 404)),
        ),
        // 403 with a machine-readable body the client keys on to show an upgrade
        // prompt (src/data/nodes-client-effect.ts NodesLimitError).
        Effect.catchTag("NodeLimitExceeded", () =>
          Effect.succeed(
            json({ error: "node_limit", limit: FREE_NODE_LIMIT }, 403),
          ),
        ),
        Effect.catchTag("NodeLocked", () =>
          Effect.succeed(json({ error: "node_locked" }, 423)),
        ),
        Effect.catchTag("StaleOutlineWrite", () =>
          Effect.succeed(json({ error: "stale_outline" }, 409)),
        ),
        Effect.catchTag("ClientUpgradeRequired", () =>
          Effect.succeed(
            json(
              {
                error: "client_upgrade_required",
                message: "Reload to edit numbered lists.",
              },
              409,
            ),
          ),
        ),
      ),
    )
      .catch((err) => {
        // Reachable unauthenticated (public routes), so the body must NOT echo
        // the internal error string (audit #159, finding 1) — it goes to Workers
        // Logs + Sentry (#227) instead, and the client gets a constant. Sentry's
        // `withSentry` never sees this rejection on its own: the `.catch`
        // swallows it before it escapes the handler, so capture it here.
        console.error(err);
        Sentry.captureException(err, {
          tags: {
            operation: "api.request",
            // Fixed categories only: never copy account-specific paths or
            // query strings into tags. This boundary cannot infer which
            // authentication/storage step failed inside the request.
            route: mcpPaths.includes(url.pathname) ? "mcp" : "api",
          },
        });
        return json({ error: "internal error" }, 500);
      })
      .then((response) => {
        if (
          url.pathname === "/api/nodes" &&
          request.headers.has("x-dotflowy-account") &&
          !response.ok
        ) {
          console.warn({
            event: "sync.refused",
            operation: request.method === "GET" ? "read" : "delivery",
            status: response.status,
          });
        }
        if (
          url.pathname === "/api/feedback-widget" ||
          historyPaths.includes(url.pathname)
        ) {
          response.headers.set("cache-control", "private, no-store");
        }
        return response;
      });
  },
} satisfies ExportedHandler<Env>;

// Errors-only Sentry around the whole Worker (#227). Dormant when SENTRY_DSN is
// unset (local dev, tests), so nothing phones home there. The callback is typed
// to the full `Env` so `withSentry` keeps the handler's env type (it otherwise
// infers the narrower `SentryEnv` from `workerSentryOptions`).
export default Sentry.withSentry(
  (env: Env) => workerSentryOptions(env),
  handler,
);
