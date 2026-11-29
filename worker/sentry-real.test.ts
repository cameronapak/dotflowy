import { expect, test } from "bun:test";
import { Schema } from "effect";
import { build } from "esbuild";
import { Miniflare, Response as FixtureResponse } from "miniflare";

test("Worker failures retain release, fixed route tags, and scrubbed request context", async () => {
  const config = Schema.decodeUnknownSync(
    Schema.Struct({
      version_metadata: Schema.Struct({ binding: Schema.String }),
    }),
  )(Bun.JSON5.parse(await Bun.file("wrangler.jsonc").text()));
  const bundle = await build({
    stdin: {
      contents: `import worker from "./worker/index";
        export { UserOutlineDO, ShardDO } from "./worker/index";
        export default { fetch(request, env, ctx) {
          if (new URL(request.url).pathname === "/__version")
            return Response.json(env.CF_VERSION_METADATA);
          return worker.fetch(request, { ...env,
            DB: { prepare() { throw new Error("fixture D1 unavailable"); } }
          }, ctx);
        } };`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "browser"],
    external: ["cloudflare:*", "node:*"],
    target: "es2022",
  });
  const envelopes: string[] = [];
  let received = Promise.withResolvers<void>();
  const mf = new Miniflare({
    workers: [
      {
        config: {
          type: "worker",
          name: "sentry-test",
          compatibilityDate: "2026-06-23",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "sentry-fixture.mjs",
            modulesRoot: process.cwd(),
            modules: {
              "sentry-fixture.mjs": {
                type: "esm",
                contents: bundle.outputFiles[0]!.text,
              },
            },
          },
          env: {
            [config.version_metadata.binding]: { type: "version-metadata" },
            SENTRY_DSN: {
              type: "text",
              value: "https://fixture@telemetry.example/42",
            },
            BETTER_AUTH_SECRET: {
              type: "text",
              value: "disposable-sentry-fixture-secret-only",
            },
            BETTER_AUTH_URL: { type: "text", value: "http://localhost" },
            WAITLIST_LIMIT: {
              type: "rate-limit",
              namespace: "sentry-waitlist",
              simple: { limit: 60, period: 60 },
            },
          },
          exports: {
            UserOutlineDO: { type: "durable-object", storage: "sqlite" },
            ShardDO: { type: "durable-object", storage: "sqlite" },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            async handler(request) {
              expect(new URL(request.url).hostname).toBe("telemetry.example");
              envelopes.push(await request.text());
              received.resolve();
              return new FixtureResponse("{}", { status: 200 });
            },
          },
        },
      },
    ],
  });
  let versionId: string;
  try {
    // SAFETY: the test-only /__version route returns the platform metadata
    // binding directly; its id is asserted below before use.
    const version = (await (
      await mf.dispatchFetch("http://localhost/__version")
    ).json()) as { id: string };
    expect(version.id).toBeString();
    expect(version.id.length).toBeGreaterThan(0);
    versionId = version.id;
    for (const path of ["/mcp", "/api/mcp"]) {
      const response = await mf.dispatchFetch(
        `http://localhost${path}?q=private-note`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer dfk_${"a".repeat(64)}`,
            cookie: "session=private-cookie",
            referer: "http://localhost/?q=private-referer",
            "content-type": "application/json",
          },
          body: JSON.stringify({ text: "private-body" }),
        },
      );
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "internal error" });
      await received.promise;
      received = Promise.withResolvers<void>();
    }
    // Also exercise a non-MCP request so the category cannot leak from a
    // previous request's isolation scope. D1 is reached by the public waitlist.
    const response = await mf.dispatchFetch("http://localhost/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fixture@example.test" }),
    });
    expect(response.status).toBe(500);
    await received.promise;
  } finally {
    await mf.dispose();
  }
  const events = envelopes.flatMap((envelope) => {
    const lines = envelope.split("\n");
    return lines.flatMap((line, i) => {
      if (!line.startsWith("{")) return [];
      const item = JSON.parse(line);
      return item.type === "event" ? [JSON.parse(lines[i + 1]!)] : [];
    });
  });
  expect(events).toHaveLength(3);
  expect(events.map((event) => event.tags.route).sort()).toEqual([
    "api",
    "mcp",
    "mcp",
  ]);
  for (const event of events) {
    expect(event.release).toBe(versionId);
    expect(event.tags.operation).toBe("api.request");
    expect(
      event.exception.values.some((value: { value: string }) =>
        value.value.includes("fixture D1 unavailable"),
      ),
    ).toBe(true);
    const serialized = JSON.stringify(event);
    for (const secret of [
      "private-note",
      "private-cookie",
      "private-referer",
      "private-body",
      "fixture@example.test",
      `dfk_${"a".repeat(64)}`,
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(event.request.data).toBeUndefined();
    expect(event.request.cookies).toBeUndefined();
    expect(event.request.query_string).toBeUndefined();
  }
}, 60_000);
