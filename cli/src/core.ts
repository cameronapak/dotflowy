import { Config, Effect, Option, Predicate, Redacted, Schema } from "effect";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const VERSION =
  // SAFETY: npm validates this repository-owned manifest's version before publishing.
  (
    JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      version: string;
    }
  ).version;
export const DEFAULT_SERVER = "https://app.dotflowy.com";

export class CliError extends Schema.TaggedError<CliError>()("CliError", {
  message: Schema.String,
  exitCode: Schema.Number,
  // Set once the message tells the user a write may have landed, so callers
  // add that guidance exactly once without parsing server-controlled prose.
  writeOutcomeUnknown: Schema.optionalKey(Schema.Literal(true)),
}) {}

export const fail = (message: string, exitCode = 1) =>
  new CliError({ message, exitCode });

const NativeErrorCode = Schema.Struct({
  code: Schema.Union([Schema.String, Schema.Number]),
});
const safeErrorCode = (cause: unknown) => {
  if (!Schema.is(NativeErrorCode)(cause)) return undefined;
  if (Predicate.isNumber(cause.code) && Number.isSafeInteger(cause.code))
    return String(cause.code);
  if (Predicate.isString(cause.code) && /^[A-Z][A-Z0-9_]+$/.test(cause.code))
    return cause.code;
  return undefined;
};

// Never include native exception messages: they can contain tokens, URLs, or bodies.
// Callers may name a safe operation, and Node-style error codes are safe to expose.
export const ioFailure = (
  message: string,
  cause: unknown,
  operation?: string,
) => {
  const details = [operation, safeErrorCode(cause)]
    .filter((value) => value !== undefined)
    .join(": ");
  return fail(details ? `${message} [${details}]` : message);
};

export const io = <A>(
  message: string,
  run: (signal: AbortSignal) => Promise<A>,
  operation?: string,
) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => ioFailure(message, error, operation),
  });

export const decode = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S,
  // The decoder is the untrusted-input boundary, not a caller of unparsed data.
  // eslint-disable-next-line anti-slop/no-unknown-parameters
  value: unknown,
  label: string,
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => fail(`Invalid ${label}.`)),
  );

export const JsonObject = Schema.Record(Schema.String, Schema.Json);
export type JsonObject = {
  -readonly [K in keyof typeof JsonObject.Type]: (typeof JsonObject.Type)[K];
};

export const parseJson = (text: string) =>
  Effect.try({
    // Keep JSON.parse untrusted until the caller's schema decodes it.
    // eslint-disable-next-line anti-slop/no-unknown-returns
    try: (): unknown => JSON.parse(text),
    catch: () => fail("Invalid JSON input.", 2),
  });

export function serverUrl(raw: string): string {
  const url = new URL(raw);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw fail(
      "Server must be an HTTPS origin (HTTP is allowed only on loopback).",
      2,
    );
  }
  return url.origin;
}

export const normalizeServer = (raw: string) =>
  Effect.try({
    try: () => serverUrl(raw),
    catch: () =>
      fail(
        "Server must be an HTTPS origin (HTTP is allowed only on loopback).",
        2,
      ),
  });

export const configuration = Effect.gen(function* () {
  const server = yield* Config.String("DOTFLOWY_SERVER").pipe(
    Config.withDefault(DEFAULT_SERVER),
  );
  const token = yield* Config.option(Config.Redacted("DOTFLOWY_TOKEN"));
  const appData = yield* Config.String("APPDATA").pipe(
    Config.withDefault(join(homedir(), "AppData", "Roaming")),
  );
  const xdg = yield* Config.String("XDG_CONFIG_HOME").pipe(
    Config.withDefault(join(homedir(), ".config")),
  );
  const directory = yield* Config.String("DOTFLOWY_CONFIG_DIR").pipe(
    Config.withDefault(
      join(process.platform === "win32" ? appData : xdg, "dotflowy"),
    ),
  );
  return {
    server,
    token: Option.isSome(token) ? Redacted.value(token.value) : undefined,
    directory,
  };
}).pipe(
  Effect.mapError(() => fail("Invalid CLI environment configuration.", 2)),
);

// Server-controlled text must not execute terminal escape sequences.
export const terminalText = (text: string) =>
  // eslint-disable-next-line no-control-regex -- Removing terminal control characters is intentional.
  text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
