/// <reference types="@cloudflare/workers-types" />

import { Effect, Schema } from "effect";

import { formatVoicenote } from "../src/data/voicenotes";
import {
  decodeBody,
  fail,
  json,
  rateLimit,
  requireCaptureConnectionPlan,
  respond,
  saveCapture,
  type CaptureEnv,
} from "./capture";
import { CaptureBody, captureDigest } from "./capture-input";
import { authenticateCaptureKey } from "./capture-keys";

const StreamBody = Schema.Struct({
  text: CaptureBody.fields.text,
  interaction_id: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1024),
  ),
});

const VoicenotesBody = Schema.Struct({
  event: Schema.Literals(["creation.summary", "creation.points"]),
  transcript: Schema.optionalKey(Schema.Never),
  transcription: Schema.optionalKey(Schema.Never),
  data: Schema.Struct({
    id: Schema.Union([
      StreamBody.fields.interaction_id,
      Schema.Int.check(Schema.isGreaterThan(0)),
    ]),
    type: Schema.Literals(["summary", "points"]),
    title: Schema.optionalKey(
      Schema.NullOr(Schema.String.check(Schema.isMaxLength(300))),
    ),
    content: Schema.Union([
      CaptureBody.fields.text,
      Schema.Array(Schema.String).check(
        Schema.makeFilter((points) => points.join("").length <= 10_000),
      ),
    ]),
    transcript: Schema.optionalKey(Schema.Never),
    transcription: Schema.optionalKey(Schema.Never),
  }),
});

type Webhook =
  | { source: "sandbar-stream"; id: string }
  | { source: "voicenotes"; token: string | null };

const readDelivery = Effect.fn("Capture.readDelivery")(function* (
  request: Request,
  source: Webhook["source"],
) {
  if (source === "voicenotes") {
    const body = yield* decodeBody(request, VoicenotesBody, false);
    const summary = formatVoicenote(body);
    const id = String(body.data.id);
    if (!summary || !id.trim())
      return yield* fail(
        400,
        "invalid_input",
        "Send a summary or Main Points with a creation ID.",
      );
    return {
      id,
      text: summary.text,
      summary,
      payload: [body.data.title ?? null, body.data.content],
    };
  }
  const input = yield* decodeBody(request, StreamBody, false);
  if (!input.interaction_id.trim())
    return yield* fail(400, "invalid_input", "Send an interaction ID.");
  return {
    id: input.interaction_id,
    text: input.text,
    summary: undefined,
    payload: input.text,
  };
});

export const handleWebhookCapture = Effect.fn("Capture.webhook")(
  (request: Request, env: CaptureEnv, ctx: ExecutionContext, hook: Webhook) =>
    respond(
      Effect.gen(function* () {
        if (request.method !== "POST")
          return json({ error: "method_not_allowed" }, 405);
        const receivedAt = Date.now();
        const authorization =
          hook.source === "voicenotes"
            ? `Bearer ${hook.token ?? ""}`
            : request.headers.get("authorization");
        const key = yield* Effect.promise(() =>
          authenticateCaptureKey(env.DB, authorization, receivedAt),
        );
        if (
          !key ||
          (hook.source === "sandbar-stream" && key.id !== hook.id) ||
          key.permission !== "capture" ||
          key.captureSource !== hook.source ||
          !key.captureTimeZone
        )
          return yield* fail(
            401,
            "invalid_key",
            "Check your connection in Dotflowy Settings → Experiments.",
          );
        yield* rateLimit(env, `capture:${key.userId}`);
        yield* requireCaptureConnectionPlan(env, key.userId, "capture");
        const input = yield* readDelivery(request, hook.source);
        const [digest, fingerprint] = yield* Effect.all(
          [
            Effect.promise(() =>
              captureDigest(JSON.stringify([hook.source, key.id, input.id])),
            ),
            // Replays after midnight must return the
            // original receipt, while a changed body must conflict, not overwrite.
            Effect.promise(() => captureDigest(JSON.stringify(input.payload))),
          ],
          { concurrency: "unbounded" },
        );
        const attemptId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat("en", {
            timeZone: key.captureTimeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          })
            .formatToParts(receivedAt)
            .map(({ type, value }) => [type, value]),
        );
        const response = yield* saveCapture(
          {
            attemptId,
            date: `${parts.year}-${parts.month}-${parts.day}`,
            text: input.text,
          },
          env,
          ctx,
          {
            userId: key.userId,
            origin:
              hook.source === "voicenotes" ? "Voicenotes" : "Sandbar Stream",
            summary: input.summary,
            stillAuthorized: async () =>
              !!(await authenticateCaptureKey(
                env.DB,
                authorization,
                Date.now(),
              )),
          },
          fingerprint,
        );
        // Status is metadata, not a delivery guarantee. No capture contents,
        // bearer, or incoming IDs belong in logs or this shared auth database.
        if (response.ok)
          ctx.waitUntil(
            env.DB.prepare(
              `UPDATE capture_key SET lastUsedAt = MAX(COALESCE(lastUsedAt, 0), ?),
               lastCaptureAt = MAX(COALESCE(lastCaptureAt, 0), ?) WHERE id = ?`,
            )
              .bind(receivedAt, receivedAt, key.id)
              .run()
              .catch(() => {
                console.warn("Capture receipt metadata update failed");
              }),
          );
        return hook.source === "voicenotes"
          ? new Response(null, { status: 204 })
          : response;
      }),
    ),
);
