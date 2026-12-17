/// <reference types="@cloudflare/workers-types" />

import { Effect, Schema } from "effect";

import type { PlanName } from "../src/data/plans";

import {
  FeedbackSubmission,
  type FeedbackHistory,
  type FeedbackHistoryQuery,
} from "../src/data/feedback";
import {
  FeedbackAdminAction,
  type FeedbackInbox,
  FeedbackListQuery,
  type FeedbackStatus,
  FEEDBACK_REPLY_SUBJECT,
  feedbackReplyText,
  type FeedbackReply,
  type FeedbackReplyMode,
} from "../src/data/feedback-admin";
import { isPaidPlan, permissionsFor } from "../src/data/permissions";
import { PLAN_LABELS } from "../src/data/plans";
import { sendEmail, type EmailEnv } from "./email";
import { getPrincipal, sessionRole } from "./plan";

export interface FeedbackEnv extends EmailEnv {
  DB: D1Database;
  ADMIN_USER_IDS?: string;
  ADMIN_EMAILS?: string;
  /** Notification destination only. Never used to authorize inbox access. */
  FEEDBACK_NOTIFICATION_EMAIL?: string;
  /** Fail closed until the support sender and receiving mailbox are verified. */
  FEEDBACK_REPLY_MODE?: string;
}

function replyMode(env: FeedbackEnv): FeedbackReplyMode {
  if (env.FEEDBACK_REPLY_MODE === "simulate") return "simulate";
  return env.FEEDBACK_REPLY_MODE === "send" && env.EMAIL ? "send" : "disabled";
}

const html = (text: string) =>
  `<div style="font-family:system-ui,sans-serif;max-width:32rem;line-height:1.6">${text
    .split("\n\n")
    .map(
      (paragraph) =>
        `<p>${paragraph.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", "<br>")}</p>`,
    )
    .join("")}</div>`;

/** Send only for a newly inserted report, never a replay. Like invitations and
 * announcements, delivery is best-effort through the shared email seam. The D1
 * inbox is the durable receipt; a provider failure must not reject saved feedback.
 * Deliberately omit report text and diagnostics, including from local email logs.
 */
async function sendFeedbackEmails(
  env: FeedbackEnv,
  email: string,
  requestId: string,
  kind: FeedbackSubmission["kind"],
  plan: PlanName,
) {
  const text = `Thanks for taking the time to send ${kind === "idea" ? "an idea" : kind === "bug" ? "a bug report" : "a question"}. Your feedback is saved in Dotflowy's private inbox.

${plan === "free" ? "" : "Thank you for supporting Dotflowy.\n\n"}Ideas help shape Dotflowy, but aren't a promise of delivery. Urgent bugs come first on every plan.

Reference: ${requestId}

For privacy, your feedback text and technical details aren't included in this email. This is an automatic receipt, not a personal reply. If you need to follow up, email support@dotflowy.com with your reference.

Thank you,
Cam`;
  const sends = [
    sendEmail(env, {
      to: email,
      subject: "We received your Dotflowy feedback",
      text,
      html: html(text),
    }),
  ];
  if (env.FEEDBACK_NOTIFICATION_EMAIL) {
    const text = `New ${kind} feedback from a ${PLAN_LABELS[plan]} account.

Account email: ${email}

Reference: ${requestId}

Read the report in the private inbox: https://app.dotflowy.com/admin/feedback

Give subscriber ideas extra weight. Security, data loss, and urgent bugs come first on every plan. Report text and diagnostics stay in the inbox, not this email.`;
    sends.push(
      sendEmail(env, {
        to: env.FEEDBACK_NOTIFICATION_EMAIL,
        subject: `Dotflowy feedback: ${kind} (${PLAN_LABELS[plan]})`,
        text,
        html: `${html(text)}<p><a href="https://app.dotflowy.com/admin/feedback">Open private inbox</a></p>`,
      }),
    );
  } else {
    console.warn(
      "Feedback owner notification skipped: destination not configured",
    );
  }
  await Promise.all(sends);
}

export type FeedbackSession = { user: { id: string; email: string } } | null;

class FeedbackHttpError extends Schema.TaggedError<FeedbackHttpError>()(
  "FeedbackHttpError",
  {
    status: Schema.Number,
    error: Schema.String,
    message: Schema.String,
    retryAfter: Schema.optionalKey(Schema.String),
  },
) {}

const fail = (status: number, error: string, message: string) =>
  new FeedbackHttpError({ status, error, message });

function json<T>(value: T, status = 200) {
  return Response.json(value, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
}

/** Do not preserve a D1 error/cause: bound SQL values can contain private text. */
const database = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: () =>
      fail(
        503,
        "feedback_unavailable",
        "Feedback is temporarily unavailable. Retry this draft safely.",
      ),
  });

const respond = (program: Effect.Effect<Response, FeedbackHttpError>) =>
  program.pipe(
    Effect.catchTag("FeedbackHttpError", (error) => {
      const response = json(
        { error: error.error, message: error.message },
        error.status,
      );
      if (error.retryAfter)
        response.headers.set("Retry-After", error.retryAfter);
      return Effect.succeed(response);
    }),
  );

const decodeBody = Effect.fn("Feedback.decode")(function* <A>(
  request: Request,
  schema: Schema.Decoder<A>,
) {
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    return yield* Effect.fail(fail(415, "invalid_content_type", "Send JSON."));
  // Bound actual streamed bytes, including chunked requests and unknown fields.
  const text = yield* Effect.tryPromise({
    try: async () => {
      const reader = request.body?.getReader();
      if (!reader) return "";
      const decoder = new TextDecoder();
      let length = 0;
      let text = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 32768)
            throw fail(413, "input_too_large", "Feedback input is too large.");
          text += decoder.decode(value, { stream: true });
        }
        return text + decoder.decode();
      } finally {
        await reader.cancel();
      }
    },
    catch: (error) =>
      error instanceof FeedbackHttpError
        ? error
        : fail(400, "invalid_body", "Couldn't read the request."),
  });
  const raw = yield* Effect.try({
    try: () => JSON.parse(text),
    catch: () => fail(400, "invalid_body", "Send valid JSON."),
  });
  return yield* Schema.decodeUnknownEffect(schema, {
    onExcessProperty: "error",
  })(raw).pipe(
    Effect.mapError(() =>
      fail(400, "invalid_input", "Check the feedback fields and try again."),
    ),
  );
});

/** Shared persistence, quota, membership and email path. Inputs are decoded at
 * ingress; identity is the real authenticated account, never its outline alias. */
export const saveFeedback = Effect.fn("Feedback.save")(
  (
    input: FeedbackSubmission,
    env: FeedbackEnv,
    session: FeedbackSession,
    executionCtx: Pick<ExecutionContext, "waitUntil">,
    source?: "agent",
  ) =>
    Effect.gen(function* () {
      if (!session)
        return yield* Effect.fail(
          fail(401, "unauthorized", "Sign in to send feedback."),
        );
      const userId = session.user.id;
      // Canonical key order means JSON whitespace/key order does not affect retries.
      const canonical = JSON.stringify({
        kind: input.kind,
        message: input.message,
        // Agent metadata is server-owned. A deploy between retries must not
        // turn the same user-approved report into an idempotency conflict.
        appVersion: source === "agent" ? "agent" : input.context.appVersion,
        browser: input.context.browser ?? null,
        routeCategory: input.context.routeCategory ?? null,
      });
      const digest = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)),
      );
      const hash = Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      const existing = () =>
        database(() =>
          env.DB.prepare(
            "SELECT payload_hash FROM feedback_submissions WHERE user_id = ? AND request_id = ?",
          )
            .bind(userId, input.id)
            .first<{ payload_hash: string }>(),
        );
      const replay = (stored: { payload_hash: string }) =>
        stored.payload_hash === hash
          ? Effect.succeed({ id: input.id, replayed: true })
          : Effect.fail(
              fail(
                409,
                "idempotency_conflict",
                "This attempt was already used for different feedback.",
              ),
            );
      const prior = yield* existing();
      // Confirm already-sent paid feedback even after a downgrade, without re-tagging it.
      if (prior) return yield* replay(prior);
      const principal = yield* database(() =>
        getPrincipal(
          userId,
          env,
          source === "agent" ? "write" : "session",
          session,
        ),
      );
      const { plan } = principal;
      const can = permissionsFor(principal);
      if (!can("feedback.submit", { kind: input.kind }))
        return yield* Effect.fail(
          fail(
            403,
            "membership_required",
            "Ideas and questions require Pro or Founding.",
          ),
        );
      const limit = principal.admin ? 100 : isPaidPlan(plan) ? 50 : 10;
      const windowMs = 86400000;
      // One SQLite statement makes count+insert atomic under concurrent requests.
      const now = Date.now();
      const result = yield* database(() =>
        env.DB.prepare(`
        INSERT INTO feedback_submissions
          (user_id, request_id, payload_hash, plan, kind, message, app_version, browser, route_category, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
        WHERE (SELECT COUNT(*) FROM feedback_submissions WHERE user_id = ?1 AND created_at > ?11) < ?12
        ON CONFLICT(user_id, request_id) DO NOTHING
      `)
          .bind(
            userId,
            input.id,
            hash,
            plan,
            input.kind,
            input.message,
            input.context.appVersion,
            input.context.browser ?? null,
            input.context.routeCategory ?? null,
            now,
            now - windowMs,
            limit,
          )
          .run(),
      );
      if (result.meta.changes > 0) {
        executionCtx.waitUntil(
          sendFeedbackEmails(
            env,
            session.user.email,
            input.id,
            input.kind,
            plan,
          ),
        );
        return { id: input.id, replayed: false };
      }
      // A concurrent duplicate (even at quota) must return its original receipt.
      const concurrent = yield* existing();
      if (concurrent) return yield* replay(concurrent);
      // A downgrade can leave more than `limit` reports in the window.
      const boundary = yield* database(() =>
        env.DB.prepare(`SELECT created_at FROM feedback_submissions WHERE user_id = ?
          ORDER BY created_at DESC LIMIT 1 OFFSET ?`)
          .bind(userId, limit - 1)
          .first<number>("created_at"),
      );
      if (boundary === null)
        return yield* fail(
          429,
          "rate_limited",
          "Feedback limit reached. Retry shortly.",
        );
      // HTTP dates have second precision. Never suggest a time before expiry.
      const retryAfter = new Date(
        Math.ceil((boundary + windowMs) / 1000) * 1000,
      ).toUTCString();
      return yield* new FeedbackHttpError({
        status: 429,
        error: "rate_limited",
        message: `Feedback limit reached. Retry at ${retryAfter}.`,
        retryAfter,
      });
    }),
);

export const handleFeedbackRequest = Effect.fn("Feedback.request")(
  (
    request: Request,
    env: FeedbackEnv,
    session: FeedbackSession,
    executionCtx: Pick<ExecutionContext, "waitUntil">,
  ) =>
    respond(
      Effect.gen(function* () {
        if (!session) return json({ error: "unauthorized" }, 401);
        if (request.method !== "POST")
          return json({ error: "method_not_allowed" }, 405);
        const input = yield* decodeBody(request, FeedbackSubmission);
        const receipt = yield* saveFeedback(input, env, session, executionCtx);
        return json(receipt, receipt.replayed ? 200 : 201);
      }),
    ),
);

/** Ownership is fixed by authentication, including exact-reference lookups. */
export const readMyFeedback = Effect.fn("Feedback.history")(function* (
  query: FeedbackHistoryQuery,
  env: FeedbackEnv,
  session: FeedbackSession,
) {
  if (!session)
    return yield* Effect.fail(
      fail(401, "unauthorized", "Sign in to view your feedback."),
    );
  const limit = query.limit ?? 50;
  const rows = yield* database(() =>
    env.DB.prepare(`
      SELECT request_id AS id, kind, message, created_at AS createdAt
      FROM feedback_submissions
      WHERE user_id = ?1 AND (?2 IS NULL OR request_id = ?2)
        AND (?3 IS NULL OR kind = ?3)
      ORDER BY created_at DESC, id DESC LIMIT ?4
    `)
      .bind(session.user.id, query.id ?? null, query.kind ?? null, limit + 1)
      .all<FeedbackHistory["submissions"][number]>(),
  );
  return {
    submissions: rows.results.slice(0, limit),
    hasMore: rows.results.length > limit,
  };
});

/** Both browser review and MCP use the same bounded, server-authorized query. */
export const readFeedbackSubmissions = Effect.fn("Feedback.read")(function* (
  query: FeedbackListQuery,
  env: FeedbackEnv,
  session: FeedbackSession,
) {
  // A second line behind MCP's own check, which uses the caller's real scope.
  if (!sessionRole(session, env)?.("admin.readFeedback"))
    return yield* Effect.fail(fail(404, "not_found", "Unknown tool."));
  const rows = yield* database(() =>
    env.DB.prepare(`
      SELECT f.id, f.user_id AS userId, f.request_id AS requestId, f.plan, f.kind, f.message,
        f.app_version AS appVersion, f.browser, f.route_category AS routeCategory, f.created_at AS createdAt,
        f.completed_at AS completedAt, u.email, u.emailVerified
      FROM feedback_submissions f JOIN "user" u ON u.id = f.user_id
      WHERE (?1 IS NULL OR f.kind = ?1) AND (?2 IS NULL OR f.plan = ?2)
        AND (?3 IS NULL OR (?3 = 'open' AND f.completed_at IS NULL) OR (?3 = 'complete' AND f.completed_at IS NOT NULL))
      ORDER BY f.created_at DESC, f.id DESC LIMIT ?4
    `)
      .bind(
        query.kind ?? null,
        query.plan ?? null,
        query.status ?? null,
        query.limit ?? 50,
      )
      .all<
        Omit<
          FeedbackInbox["submissions"][number],
          "comments" | "replies" | "emailVerified"
        > & { emailVerified: number }
      >(),
  );
  return rows.results;
});

// One query for all visible reports, rather than a D1 query per card.
const readComments = (db: D1Database, ids: readonly number[]) =>
  database(() =>
    db
      .prepare(`
      SELECT id, submission_id AS submissionId, message, created_at AS createdAt
      FROM feedback_comments WHERE submission_id IN (SELECT value FROM json_each(?))
      ORDER BY created_at, id
    `)
      .bind(JSON.stringify(ids))
      .all<{
        id: string;
        submissionId: number;
        message: string;
        createdAt: number;
      }>(),
  );

const readReplies = (db: D1Database, ids: readonly number[]) =>
  database(() =>
    db
      .prepare(`
    SELECT id, submission_id AS submissionId, recipient_email AS recipientEmail,
      message, created_at AS createdAt,
      CASE WHEN status = 'sending' AND created_at < ?2 THEN 'unknown' ELSE status END AS status
    FROM feedback_replies WHERE submission_id IN (SELECT value FROM json_each(?1))
    ORDER BY created_at, id
  `)
      .bind(JSON.stringify(ids), Date.now() - 120_000)
      .all<FeedbackReply & { submissionId: number }>(),
  );

const replyToFeedback = Effect.fn("Feedback.reply")(function* (
  input: Extract<FeedbackAdminAction, { action: "reply" }>,
  env: FeedbackEnv,
  authorId: string,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
) {
  const prior = () =>
    database(() =>
      env.DB.prepare(
        "SELECT submission_id, author_id, recipient_email, message FROM feedback_replies WHERE id = ?",
      )
        .bind(input.replyId)
        .first<{
          submission_id: number;
          author_id: string;
          recipient_email: string;
          message: string;
        }>(),
    );
  // The SELECT/INSERT race is resolved by the unique send ID, not an in-memory lock.
  let existing = yield* prior();
  if (!existing) {
    const mode = replyMode(env);
    if (mode === "disabled")
      return yield* Effect.fail(
        fail(503, "email_disabled", "Reply email is not enabled."),
      );
    const now = Date.now();
    const claim = yield* database(() =>
      env.DB.prepare(`
        INSERT INTO feedback_replies
          (id, submission_id, author_id, recipient_email, message, status, created_at, updated_at)
        SELECT ?1, f.id, ?2, u.email, ?3, ?4, ?5, ?5
        FROM feedback_submissions f JOIN "user" u ON u.id = f.user_id
        WHERE f.id = ?6 AND u.email = ?7 AND u.emailVerified = 1
        ON CONFLICT(id) DO NOTHING
      `)
        .bind(
          input.replyId,
          authorId,
          input.message,
          mode === "simulate" ? "simulated" : "sending",
          now,
          input.id,
          input.recipientEmail,
        )
        .run(),
    );
    if (claim.meta.changes > 0) {
      if (mode === "simulate") return;
      const report = yield* database(() =>
        env.DB.prepare(
          "SELECT request_id FROM feedback_submissions WHERE id = ?",
        )
          .bind(input.id)
          .first<{ request_id: string }>(),
      );
      if (!report) return;
      const text = feedbackReplyText(input.message, report.request_id);
      const delivery = Effect.runPromise(
        Effect.gen(function* () {
          const outcome = yield* Effect.promise(() =>
            sendEmail(env, {
              sender: "support",
              to: input.recipientEmail,
              subject: FEEDBACK_REPLY_SUBJECT,
              text,
              html: html(text),
            }),
          );
          yield* database(() =>
            env.DB.prepare(
              "UPDATE feedback_replies SET status = ?, provider_message_id = ?, updated_at = ? WHERE id = ?",
            )
              .bind(
                outcome.status === "accepted" ? "accepted" : "unknown",
                outcome.status === "accepted" ? outcome.messageId : null,
                Date.now(),
                input.replyId,
              )
              .run(),
          );
        }).pipe(
          Effect.catchTag("FeedbackHttpError", () =>
            Effect.sync(() => {
              console.error(
                "Feedback reply status could not be saved; this send will not be repeated.",
              );
            }),
          ),
        ),
      );
      executionCtx.waitUntil(delivery);
      yield* Effect.promise(() => delivery);
      return;
    }
    existing = yield* prior();
  }
  if (
    !existing ||
    existing.submission_id !== input.id ||
    existing.author_id !== authorId ||
    existing.recipient_email !== input.recipientEmail ||
    existing.message !== input.message
  )
    return yield* Effect.fail(
      fail(
        409,
        "reply_conflict",
        "Refresh the report: the recipient changed, isn't verified, or this send ID was already used.",
      ),
    );
  // Never resend an existing attempt, including unknown provider outcomes.
});

export const setFeedbackStatus = Effect.fn("Feedback.setStatus")(function* (
  id: number,
  action: "complete" | "reopen",
  env: FeedbackEnv,
  session: FeedbackSession,
) {
  if (!sessionRole(session, env)?.("admin.readFeedback"))
    return yield* fail(404, "not_found", "Unknown tool.");
  const updated = yield* database(() =>
    env.DB.prepare(`
      UPDATE feedback_submissions
      SET completed_at = CASE WHEN ?1 IS NULL THEN NULL ELSE COALESCE(completed_at, ?1) END
      WHERE id = ?2 RETURNING id, completed_at AS completedAt
    `)
      .bind(action === "complete" ? Date.now() : null, id)
      .first<FeedbackStatus>(),
  );
  if (!updated)
    return yield* fail(404, "not_found", "Feedback report not found.");
  return updated;
});

/** GET/POST /api/admin/feedback. All triage stays behind the existing admin
 * policy, including comments. Hidden with 404 before validating any input.
 * GET is newest first, default 50, maximum 100. No customer read endpoint.
 * Internal comments never send email; only the explicit reply action does.
 */
export const handleFeedbackInboxRequest = Effect.fn("Feedback.inbox")(
  (
    request: Request,
    env: FeedbackEnv,
    session: FeedbackSession,
    executionCtx: Pick<ExecutionContext, "waitUntil">,
  ) =>
    respond(
      Effect.gen(function* () {
        if (!session || !sessionRole(session, env)?.("admin.access"))
          return json({ error: "not_found" }, 404);
        if (request.method === "POST") {
          if (
            request.headers.has("origin") &&
            request.headers.get("origin") !== new URL(request.url).origin
          )
            return json({ error: "invalid_origin" }, 403);
          const input = yield* decodeBody(request, FeedbackAdminAction);
          const report = yield* database(() =>
            env.DB.prepare("SELECT id FROM feedback_submissions WHERE id = ?")
              .bind(input.id)
              .first<{ id: number }>(),
          );
          if (!report) return json({ error: "not_found" }, 404);
          if (input.action === "reply") {
            yield* replyToFeedback(input, env, session.user.id, executionCtx);
          } else if (input.action === "comment") {
            // Stable comment IDs make an uncertain HTTP response safe to retry.
            yield* database(() =>
              env.DB.prepare(`
                INSERT INTO feedback_comments (id, submission_id, author_id, message, created_at)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
              `)
                .bind(
                  input.commentId,
                  input.id,
                  session.user.id,
                  input.message,
                  Date.now(),
                )
                .run(),
            );
            const saved = yield* database(() =>
              env.DB.prepare(
                "SELECT submission_id, author_id, message FROM feedback_comments WHERE id = ?",
              )
                .bind(input.commentId)
                .first<{
                  submission_id: number;
                  author_id: string;
                  message: string;
                }>(),
            );
            if (
              saved?.submission_id !== input.id ||
              saved.author_id !== session.user.id ||
              saved.message !== input.message
            )
              return yield* Effect.fail(
                fail(
                  409,
                  "idempotency_conflict",
                  "This attempt already saved a different comment.",
                ),
              );
          }
          const updated =
            input.action === "complete" || input.action === "reopen"
              ? yield* setFeedbackStatus(input.id, input.action, env, session)
              : yield* database(() =>
                  env.DB.prepare(
                    "SELECT id, completed_at AS completedAt FROM feedback_submissions WHERE id = ?",
                  )
                    .bind(input.id)
                    .first<FeedbackStatus>(),
                );
          if (!updated) return json({ error: "not_found" }, 404);
          const comments = yield* readComments(env.DB, [input.id]);
          const replies = yield* readReplies(env.DB, [input.id]);
          return json({
            ...updated,
            replies: replies.results.map(
              ({ submissionId: _submissionId, ...reply }) => reply,
            ),
            comments: comments.results.map(({ id, message, createdAt }) => ({
              id,
              message,
              createdAt,
            })),
          });
        }
        if (request.method !== "GET")
          return json({ error: "method_not_allowed" }, 405);
        const params = new URL(request.url).searchParams;
        const filters = Object.fromEntries(
          ["kind", "plan", "status"].flatMap((key) => {
            const value = params.get(key);
            return value === null ? [] : [[key, value]];
          }),
        );
        const query = yield* Schema.decodeUnknownEffect(FeedbackListQuery)({
          ...filters,
          limit: Number(params.get("limit") ?? 50),
        }).pipe(
          Effect.mapError(() =>
            fail(
              400,
              "invalid_query",
              "Use a valid kind, plan, status and limit (1–100).",
            ),
          ),
        );
        const rows = yield* readFeedbackSubmissions(query, env, session);
        const comments = yield* readComments(
          env.DB,
          rows.map((row) => row.id),
        );
        const replies = yield* readReplies(
          env.DB,
          rows.map((row) => row.id),
        );
        return json({
          replyMode: replyMode(env),
          submissions: rows.map((row) => ({
            ...row,
            emailVerified: row.emailVerified === 1,
            replies: replies.results
              .filter((reply) => reply.submissionId === row.id)
              .map(({ submissionId: _submissionId, ...reply }) => reply),
            comments: comments.results
              .filter((comment) => comment.submissionId === row.id)
              .map(({ id, message, createdAt }) => ({
                id,
                message,
                createdAt,
              })),
          })),
        });
      }),
    ),
);
