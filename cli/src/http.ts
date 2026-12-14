import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { CliError, fail } from "./core.js";

export const requestJson = Effect.fn("CLI.requestJson")(
  function* (
    url: string,
    options: {
      body?: string;
      headers?: Record<string, string>;
      uncertainWrite?: boolean | "feedback";
    } = {},
  ) {
    const retryAdvice =
      options.uncertainWrite === "feedback"
        ? "retry feedback with the same id, kind, and message."
        : "inspect the outline before retrying.";
    const request = (
      options.body === undefined
        ? HttpClientRequest.get(url)
        : HttpClientRequest.post(url).pipe(
            HttpClientRequest.bodyText(
              options.body,
              options.headers?.["content-type"] ?? "application/json",
            ),
          )
    ).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/json",
        ...options.headers,
      }),
    );
    const result = yield* Effect.gen(function* () {
      const response = yield* HttpClient.execute(request);
      if (response.status < 200 || response.status >= 300) {
        if (response.status === 401)
          return yield* fail(
            "Authentication expired or invalid. If using DOTFLOWY_TOKEN, replace it with a new API key from Dotflowy Settings → Connections → API keys or a valid OAuth token. Otherwise run dotflowy login.",
            3,
          );
        const message = `Server returned HTTP ${response.status}.`;
        if (!options.uncertainWrite) return yield* fail(message);
        return yield* new CliError({
          message: `${message} Write outcome may be unknown; ${retryAdvice}`,
          exitCode: 1,
          writeOutcomeUnknown: true,
        });
      }
      return yield* response.json;
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError((error) =>
        error._tag === "CliError"
          ? error
          : options.uncertainWrite
            ? new CliError({
                message: `Request failed. Write outcome is unknown; ${retryAdvice} Nothing was retried.`,
                exitCode: 1,
                writeOutcomeUnknown: true,
              })
            : fail(
                "Request failed or response was invalid. Check your connection and server URL.",
              ),
      ),
    );
    return result;
  },
  (effect) =>
    effect.pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    ),
);
