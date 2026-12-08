/// <reference types="@cloudflare/workers-types" />

import { Effect, Schema } from "effect";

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

/** Stream's adapter owns its payload and identity mapping, not key lifecycle
 * or outline writes. The URL identifies a connection; its bearer authorizes it. */
export const handleStreamCapture = Effect.fn("Stream.capture")(
  (request: Request, env: CaptureEnv, ctx: ExecutionContext, id: string) =>
    respond(
      Effect.gen(function* () {
        if (request.method !== "POST")
          return json({ error: "method_not_allowed" }, 405);
        const receivedAt = Date.now();
        const authorization = request.headers.get("authorization");
        const key = yield* Effect.promise(() =>
          authenticateCaptureKey(env.DB, authorization, receivedAt),
        );
        if (
          !key ||
          key.id !== id ||
          key.permission !== "capture" ||
          key.captureSource !== "sandbar-stream" ||
          !key.captureTimeZone
        )
          return yield* fail(
            401,
            "invalid_key",
            "Open Dotflowy Settings → Connections → Sandbar Stream to replace your authorization header and check your webhook URL.",
          );
        yield* rateLimit(env, `capture:${key.userId}`);
        yield* requireCaptureConnectionPlan(env, key.userId, "capture");
        const input = yield* decodeBody(request, StreamBody, false);
        if (!input.interaction_id.trim())
          return yield* fail(400, "invalid_input", "Send an interaction ID.");
        const [digest, fingerprint] = yield* Effect.all(
          [
            Effect.promise(() =>
              captureDigest(
                JSON.stringify([
                  "sandbar-stream",
                  key.id,
                  input.interaction_id,
                ]),
              ),
            ),
            // Stream has no source date. Replays after midnight must return the
            // original receipt, while a changed body must conflict, not overwrite.
            Effect.promise(() => captureDigest(JSON.stringify(input.text))),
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
            origin: "Sandbar Stream",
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
        return response;
      }),
    ),
);
