import { expect, test } from "bun:test";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";

import { scrubSentryEvent } from "./data/sentry-scrub";

interface ClientFixture {
  window?: { location: { origin: string } };
  options?: {
    dsn: string;
    sendDefaultPii: boolean;
    beforeSend: typeof scrubSentryEvent;
  };
}

test("client monitoring isolates the official DSN by origin and keeps privacy scrubbing", async () => {
  // Read the committed default, not the process environment used by local dev.
  const committedDsn = (await Bun.file(".env.production").text())
    .split("\n")
    .find((line) => line.startsWith("VITE_SENTRY_DSN="))!
    .slice("VITE_SENTRY_DSN=".length);
  expect(committedDsn).toContain("4511720305917952");
  const alternateDsn = "https://fixture@telemetry.example/42";
  for (const [origin, dsn, prod, enabled] of [
    ["https://app.dotflowy.com", committedDsn, true, true],
    ["https://other.example", committedDsn, true, false],
    ["https://app.dotflowy.com.evil.example", committedDsn, true, false],
    ["http://app.dotflowy.com", committedDsn, true, false],
    ["https://app.dotflowy.com:8443", committedDsn, true, false],
    ["http://localhost:8787", committedDsn, true, false],
    ["https://other.example", alternateDsn, true, true],
    ["https://app.dotflowy.com", "", true, false],
    ["https://app.dotflowy.com", committedDsn, false, false],
    [undefined, committedDsn, true, false],
  ] as const) {
    const bundle = await build({
      entryPoints: ["src/instrument.client.ts"],
      bundle: true,
      write: false,
      format: "iife",
      define: {
        "import.meta.env.PROD": JSON.stringify(prod),
        "import.meta.env.VITE_SENTRY_DSN": JSON.stringify(dsn),
      },
      plugins: [
        {
          name: "local-sentry-collector",
          setup(builder) {
            builder.onResolve({ filter: /^@sentry\/react$/ }, () => ({
              path: "collector",
              namespace: "collector",
            }));
            builder.onLoad({ filter: /.*/, namespace: "collector" }, () => ({
              contents:
                "export const init = options => { globalThis.options = options; };",
            }));
          },
        },
      ],
    });
    const context: ClientFixture = {};
    if (origin) context.window = { location: { origin } };
    runInNewContext(bundle.outputFiles[0]!.text, context);
    expect(Boolean(context.options), `${origin} / ${dsn} / ${prod}`).toBe(
      enabled,
    );
    if (context.options) {
      expect(context.options.dsn).toBe(dsn);
      expect(context.options.sendDefaultPii).toBe(false);
      const event = context.options.beforeSend({
        request: {
          url: `${origin}/?q=private-note`,
          data: { text: "private-note" },
          headers: {
            authorization: "Bearer private-token",
            cookie: "private-cookie",
          },
        },
      });
      expect(event.request.url).toBe(`${origin}/`);
      expect(Object.keys(event.request.headers)).toHaveLength(0);
      expect(event.request).not.toHaveProperty("data");
    }
  }
});
