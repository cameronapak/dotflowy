// Private Miniflare harness for the existing capture-real Worker entry.
import { hashPassword } from "better-auth/crypto";
import { isString } from "effect/Predicate";
import { build } from "esbuild";
import { Miniflare, Response as LocalResponse } from "miniflare";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const origin = "http://localhost";
const jsonHeaders = { origin, "content-type": "application/json" };

export async function start(directory: string) {
  const { outputFiles } = await build({
    entryPoints: ["worker/capture-real-worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "browser"],
    external: ["cloudflare:*", "node:*"],
    target: "es2022",
  });
  const bundle = outputFiles[0];
  assert(bundle);
  let outbound = 0;
  const mf = new Miniflare({
    host: "127.0.0.1",
    resourcePersistencePath: join(directory, "worker"),
    workers: [
      {
        config: {
          type: "worker",
          name: "sync-lab",
          compatibilityDate: "2026-06-23",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "worker.mjs",
            modulesRoot: directory,
            modules: { "worker.mjs": { type: "esm", contents: bundle.text } },
          },
          env: {
            USER_OUTLINE: {
              type: "durable-object",
              worker: "sync-lab",
              exportName: "UserOutlineDO",
            },
            SHARD: {
              type: "durable-object",
              worker: "sync-lab",
              exportName: "ShardDO",
            },
            DB: { type: "d1", id: "disposable-db" },
            BACKUPS: { type: "r2", name: "disposable-backups" },
            IMAGES: { type: "r2", name: "disposable-images" },
            BETTER_AUTH_SECRET: { type: "text", value: crypto.randomUUID() },
            BETTER_AUTH_URL: { type: "text", value: origin },
            OWNER_USER_ID: { type: "text", value: "no-owner-in-lab" },
            RECOVERY_MODE: { type: "text", value: "all" },
          },
          exports: {
            UserOutlineDO: { type: "durable-object", storage: "sqlite" },
            ShardDO: { type: "durable-object", storage: "sqlite" },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            handler() {
              outbound++;
              return new LocalResponse("External network disabled", {
                status: 502,
              });
            },
          },
        },
      },
    ],
  });
  try {
    const db = await mf.getD1Database("DB");
    for (const file of (await readdir("migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      const sql = await readFile(join("migrations", file), "utf8");
      await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
    }
    const account = crypto.randomUUID();
    const password = crypto.randomUUID();
    const seeded = await mf.dispatchFetch(`${origin}/fixture/seed`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        userId: account,
        password: await hashPassword(password),
      }),
    });
    assert.equal(seeded.status, 200);

    async function login() {
      const signedIn = await mf.dispatchFetch(
        `${origin}/api/auth/sign-in/email`,
        {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ email: `${account}@capture.test`, password }),
        },
      );
      assert.equal(signedIn.status, 200);
      const cookie = signedIn.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
      assert(cookie);
      return async (path: string, init: RequestInit) => {
        assert.equal(path, "/api/nodes");
        assert(init.body == null || isString(init.body));
        const response = await mf.dispatchFetch(`${origin}/api/nodes`, {
          method: init.method,
          headers: {
            ...jsonHeaders,
            ...Object.fromEntries(new Headers(init.headers)),
            cookie,
          },
          body: init.body,
          redirect: "manual",
        });
        return new Response(await response.arrayBuffer(), {
          status: response.status,
        });
      };
    }
    return {
      account,
      login,
      close: async () => {
        await mf.dispose();
        assert.equal(outbound, 0, "unexpected outbound request");
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
