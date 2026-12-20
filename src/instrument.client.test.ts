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

test("client monitoring defaults off, scopes deploy telemetry and scrubs opt-in reports", async () => {
  const officialDsn = "https://fixture@telemetry.example/1";
  const alternateDsn = "https://fixture@telemetry.example/42";
  for (const [origin, dsn, prod, enabled] of [
    ["https://app.dotflowy.com", officialDsn, true, true],
    ["https://other.example", officialDsn, true, false],
    ["https://app.dotflowy.com.evil.example", officialDsn, true, false],
    ["http://app.dotflowy.com", officialDsn, true, false],
    ["https://app.dotflowy.com:8443", officialDsn, true, false],
    ["http://localhost:8787", officialDsn, true, false],
    ["https://other.example", alternateDsn, true, true],
    ["https://other.example", undefined, true, false],
    ["https://app.dotflowy.com", "", true, false],
    ["https://app.dotflowy.com", officialDsn, false, false],
    [undefined, officialDsn, true, false],
  ] as const) {
    const bundle = await build({
      entryPoints: ["src/instrument.client.ts"],
      bundle: true,
      write: false,
      format: "iife",
      define: {
        "import.meta.env.PROD": JSON.stringify(prod),
        "import.meta.env.VITE_DOTFLOWY_SENTRY_DSN":
          dsn === officialDsn ? JSON.stringify(dsn) : "undefined",
        "import.meta.env.VITE_SENTRY_DSN":
          dsn === officialDsn
            ? "undefined"
            : (JSON.stringify(dsn) ?? "undefined"),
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
    if (enabled && context.options) {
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
