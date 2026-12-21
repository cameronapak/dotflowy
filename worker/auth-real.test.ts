import { symmetricDecrypt } from "better-auth/crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Schema } from "effect";
import { build } from "esbuild";
import {
  Headers as ProviderHeaders,
  Miniflare,
  Request as ProviderRequest,
  Response as ProviderResponse,
} from "miniflare";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mf: Miniflare;
let directory: string;
const fixtureSecret = "disposable-google-auth-test-secret";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "dotflowy-google-auth-"));
  const bundle = await build({
    stdin: {
      contents: `import { createAuth } from "./worker/auth";
        export { UserOutlineDO } from "./worker/outline-do";
        const mail = new Map();
        const sent = [];
        const failOnce = new Set();
        let welcomeSince;
        const EMAIL = { async send(message) {
          if (failOnce.delete(message.to)) throw new Error("fixture provider failure");
          mail.set(message.to, message.text); sent.push({ to: message.to, from: message.from, subject: message.subject, text: message.text }); return { messageId: "fixture-only" }; } };
        export default { async fetch(request, env, ctx) {
          const url = new URL(request.url);
          if (url.pathname === "/__fixture/preferences") {
            const outline = env.USER_OUTLINE.getByName(url.searchParams.get("id"));
            if (request.method === "POST") await outline.upsertKv("account-prefs", await request.json());
            if (request.method === "DELETE") await outline.deleteKv("account-prefs", ["daily:start-on-today", "tips:enabled"]);
            return Response.json(await outline.getKv("account-prefs"));
          }
          if (url.pathname === "/__fixture/email")
            return Response.json(mail.get(url.searchParams.get("to")) ?? null);
          if (url.pathname === "/__fixture/sent")
            return Response.json(sent.filter((m) => m.to === url.searchParams.get("to")));
          if (url.pathname === "/__fixture/welcome-since") {
            welcomeSince = url.searchParams.get("value") ?? undefined;
            return new Response(null, { status: 204 });
          }
          if (url.pathname === "/__fixture/fail-next-send") {
            failOnce.add(url.searchParams.get("to"));
            return new Response(null, { status: 204 });
          }
          // Redelivers Better Auth's verification hook and awaits its send.
          if (url.pathname === "/__fixture/repeat-welcome-hook") {
            const user = await env.DB.prepare('SELECT * FROM "user" WHERE email = ?')
              .bind(url.searchParams.get("to")).first();
            await createAuth({ ...env, EMAIL, WELCOME_EMAIL_SINCE: welcomeSince }, "http://localhost")
              .options.emailVerification.afterEmailVerification(user);
            return new Response(null, { status: 204 });
          }
          if (url.pathname === "/__fixture/unpinned-auth") {
            try {
              return createAuth({ ...env, BETTER_AUTH_URL: undefined }, request.headers.get("x-fixture-upstream") ?? url.origin, ctx)
                .handler(new Request(new URL("/api/auth/get-session", url), request));
            } catch (error) {
              return Response.json({ error: error.message }, { status: 400 });
            }
          }
          const mode = request.headers.get("x-fixture-signup-mode");
          return createAuth({ ...env,
            EMAIL,
            WELCOME_EMAIL_SINCE: welcomeSince,
            SIGNUP_OPEN: mode === "open" ? "true" : mode === "malformed" ? "TRUE" : undefined }, "http://localhost", ctx).handler(request);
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
  mf = new Miniflare({
    workers: [
      {
        config: {
          type: "worker" as const,
          name: "auth-test",
          compatibilityDate: "2026-06-23",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "worker.mjs",
            modulesRoot: directory,
            modules: {
              "worker.mjs": {
                type: "esm" as const,
                contents: bundle.outputFiles[0]!.text,
              },
            },
          },
          exports: {
            UserOutlineDO: { type: "durable-object", storage: "sqlite" },
          },
          env: {
            USER_OUTLINE: {
              type: "durable-object",
              worker: "auth-test",
              exportName: "UserOutlineDO",
            },
            DB: { type: "d1" as const, id: "google-auth-db" },
            BETTER_AUTH_SECRET: {
              type: "text" as const,
              value: fixtureSecret,
            },
            BETTER_AUTH_URL: {
              type: "text" as const,
              value: "http://localhost",
            },
            GOOGLE_CLIENT_ID: {
              type: "text" as const,
              value: "fixture-client",
            },
            GOOGLE_CLIENT_SECRET: {
              type: "text" as const,
              value: "fixture-secret",
            },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher" as const,
            async handler(request: ProviderRequest) {
              const url = new URL(request.url);
              if (
                url.origin !== "https://oauth2.googleapis.com" ||
                url.pathname !== "/token"
              )
                throw new Error(`Unexpected outbound request: ${request.url}`);
              const email = new URLSearchParams(await request.text()).get(
                "code",
              )!;
              // Only Google's code-exchange transport is replaced. Better Auth
              // owns state/PKCE, provider profile decoding, linking, D1 and sessions.
              const payload = Buffer.from(
                JSON.stringify({
                  sub: `google:${email}`,
                  email,
                  email_verified: true,
                  name: "Google Fixture",
                  aud: "fixture-client",
                  iss: "https://accounts.google.com",
                  iat: Math.floor(Date.now() / 1000),
                  exp: Math.floor(Date.now() / 1000) + 3600,
                }),
              ).toString("base64url");
              return new ProviderResponse(
                JSON.stringify({
                  access_token: "fixture-access-token",
                  refresh_token: "fixture-refresh-token",
                  token_type: "Bearer",
                  expires_in: 3600,
                  id_token: `${Buffer.from('{"alg":"RS256"}').toString("base64url")}.${payload}.fixture-signature`,
                }),
                { headers: { "content-type": "application/json" } },
              );
            },
          },
        },
      },
    ],
  });
  const db = await mf.getD1Database("DB");
  for (const file of [
    "0003_create_auth.sql",
    "0004_create_oauth.sql",
    "0023_better_auth_1_7.sql",
    "0005_create_waitlist.sql",
    "0006_create_stripe.sql",
    "0007_create_invites.sql",
    "0014_capture_keys.sql",
    "0025_welcome_email.sql",
  ]) {
    const sql = await readFile(`migrations/${file}`, "utf8");
    await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
  }
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("unpinned auth accepts local upstream and HTTPS deployments, not HTTP custom domains", async () => {
  for (const origin of ["http://localhost:8787", "https://app.dotflowy.com"]) {
    const response = await mf.dispatchFetch(
      "http://localhost/__fixture/unpinned-auth",
      { headers: { "x-fixture-upstream": origin } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  }
  const insecure = await mf.dispatchFetch(
    "http://localhost/__fixture/unpinned-auth",
    { headers: { "x-fixture-upstream": "http://app.dotflowy.com" } },
  );
  expect(insecure.status).toBe(400);
  expect(await insecure.json()).toEqual({
    error:
      "MCP resource URL must use HTTPS, except for localhost or loopback IP development URLs",
  });
});

async function request(
  mode: string,
  path: string,
  body?: Record<string, string | boolean>,
  cookie?: string,
) {
  const headers = new ProviderHeaders({
    origin: "http://localhost",
    "content-type": "application/json",
    "x-fixture-signup-mode": mode,
  });
  if (cookie) headers.set("cookie", cookie);
  return mf.dispatchFetch(`http://localhost/api/auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
}

function cookies(response: Pick<ProviderResponse, "headers">) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function google(mode: string, email: string, requestSignUp = false) {
  const start = await request(mode, "/sign-in/social", {
    provider: "google",
    callbackURL: "http://localhost/",
    errorCallbackURL: "http://localhost/",
    requestSignUp,
  });
  expect(start.status, await start.clone().text()).toBe(200);
  // SAFETY: The successful Better Auth social-start response supplies its authorization URL.
  const body = (await start.json()) as { url: string };
  const state = new URL(body.url).searchParams.get("state")!;
  return request(
    mode,
    `/callback/google?${new URLSearchParams({ state, code: email })}`,
    undefined,
    cookies(start),
  );
}

async function session(
  mode: string,
  response: Awaited<ReturnType<typeof google>>,
) {
  const result = await request(
    mode,
    "/get-session",
    undefined,
    cookies(response),
  );
  // SAFETY: Better Auth get-session returns the authenticated user or null; assertions below verify identity.
  return result.json() as Promise<{
    user: { id: string; email: string; emailVerified: boolean };
  } | null>;
}

test("gift verification returns to redemption without signing in or allowing an external redirect", async () => {
  const email = "gift-recipient@auth.test";
  const credentials = {
    name: "Gift Recipient",
    email,
    password: "fixture-password",
    callbackURL: "/redeem",
  };
  const signup = await request("open", "/sign-up/email", credentials);
  expect(signup.status).toBe(200);
  expect(await session("open", signup)).toBeNull();
  const mail = await mf.dispatchFetch(
    `http://localhost/__fixture/email?to=${encodeURIComponent(email)}`,
  );
  const text = Schema.decodeUnknownSync(Schema.String)(await mail.json());
  const link = text.match(
    /http:\/\/localhost\/api\/auth\/verify-email\?[^\s]+/,
  )?.[0];
  expect(link).toBeDefined();
  expect(new URL(link!).searchParams.get("callbackURL")).toBe("/redeem");
  const verified = await mf.dispatchFetch(link!, { redirect: "manual" });
  expect(verified.status).toBe(302);
  expect(verified.headers.get("location")).toBe("/redeem");
  expect(await session("open", verified)).toBeNull();
  const login = await request("open", "/sign-in/email", credentials);
  expect(login.status).toBe(200);
  const signedIn = await session("open", login);
  expect(signedIn?.user).toMatchObject({
    email,
    emailVerified: true,
  });
  const preferences = await mf.dispatchFetch(
    `http://localhost/__fixture/preferences?id=${signedIn!.user.id}`,
  );
  const defaults = await preferences.json();
  expect(defaults).toContainEqual({ key: "tips:enabled", enabled: true });
  expect(defaults).toContainEqual({
    key: "daily:start-on-today",
    enabled: true,
  });
  const unsafe = await request("open", "/sign-in/email", {
    ...credentials,
    callbackURL: "https://untrusted.test/redeem",
  });
  expect(unsafe.status).toBe(403);
  expect(unsafe.headers.get("location")).toBeNull();
});

test("two tabs merge tip progress without counting retries or undoing a reset", async () => {
  const url = "http://localhost/__fixture/preferences?id=tip-merge";
  const key = "tips:progress";
  async function write(
    generation: number,
    retired: string[],
    commands: string[],
  ) {
    const value = { key, generation, retired, commands };
    const result = await mf.dispatchFetch(url, {
      method: "POST",
      body: JSON.stringify([{ key, value }]),
    });
    return result.json();
  }
  await write(0, ["home"], ["a"]);
  await write(0, ["zoom"], ["b"]);
  expect(await write(0, ["home"], ["a", "c", "d"])).toContainEqual({
    key,
    generation: 0,
    retired: ["home", "zoom"],
    commands: ["a", "b", "c"],
  });
  await write(1, [], []);
  await write(1, ["fold"], []);
  expect(await write(0, ["nest"], ["e"])).toContainEqual({
    key,
    generation: 1,
    retired: ["fold"],
    commands: [],
  });
});

test("open Google signup creates a verified account and later sign-ins reuse it even with signup closed", async () => {
  const email = "new-google@auth.test";
  const created = await google("open", email);
  expect(created.status).toBe(302);
  expect(created.headers.get("location")).toBe("http://localhost/");
  const first = await session("open", created);
  expect(first?.user).toMatchObject({ email, emailVerified: true });
  expect(first?.user.id).toBeTruthy();

  const prefs = `http://localhost/__fixture/preferences?id=${first!.user.id}`;
  const key = "daily:start-on-today";
  const tips = "tips:enabled";
  expect(await (await mf.dispatchFetch(prefs)).json()).toContainEqual({
    key: tips,
    enabled: true,
  });
  expect(await (await mf.dispatchFetch(prefs)).json()).toContainEqual({
    key,
    enabled: true,
  });
  await mf.dispatchFetch(prefs, {
    method: "POST",
    body: JSON.stringify(
      [key, tips].map((key) => ({ key, value: { key, enabled: false } })),
    ),
  });
  const again = await google("closed", email);
  expect(again.headers.get("location")).toBe("http://localhost/");
  expect((await session("closed", again))?.user.id).toBe(first!.user.id);
  expect(await (await mf.dispatchFetch(prefs)).json()).toContainEqual({
    key: tips,
    enabled: false,
  });
  expect(await (await mf.dispatchFetch(prefs)).json()).toContainEqual({
    key,
    enabled: false,
  });
  const db = await mf.getD1Database("DB");
  expect(
    await db
      .prepare('SELECT count(*) AS count FROM "user" WHERE email = ?')
      .bind(email)
      .first<number>("count"),
  ).toBe(1);

  // Google-only accounts can acquire a password through the existing mailbox
  // proof, without creating a second user or losing Google access.
  expect(
    (await request("closed", "/request-password-reset", { email })).status,
  ).toBe(200);
  const reset = await db
    .prepare(
      "SELECT identifier FROM verification WHERE value = ? AND identifier LIKE 'reset-password:%'",
    )
    .bind(first!.user.id)
    .first<{ identifier: string }>();
  expect(reset).not.toBeNull();
  expect(
    (
      await request("closed", "/reset-password", {
        token: reset!.identifier.slice("reset-password:".length),
        newPassword: "new-fixture-password",
      })
    ).status,
  ).toBe(200);
  const passwordLogin = await request("closed", "/sign-in/email", {
    email,
    password: "new-fixture-password",
  });
  expect(passwordLogin.status).toBe(200);
  expect((await session("closed", passwordLogin))?.user.id).toBe(
    first!.user.id,
  );
  expect(
    (await session("closed", await google("closed", email)))?.user.id,
  ).toBe(first!.user.id);
});

test("Google tokens are encrypted, ID tokens are not stored, and legacy cleanup preserves sign-in", async () => {
  const email = "google-token-storage@auth.test";
  const first = await session("open", await google("open", email));
  expect(first?.user.email).toBe(email);
  const db = await mf.getD1Database("DB");
  const readAccount = () =>
    db
      .prepare(
        "SELECT accessToken, refreshToken, idToken, accountId, accessTokenExpiresAt, refreshTokenExpiresAt FROM account WHERE providerId = 'google' AND userId = ?",
      )
      .bind(first!.user.id)
      .first<{
        accessToken: string | null;
        refreshToken: string | null;
        idToken: string | null;
        accountId: string;
        accessTokenExpiresAt: string | null;
        refreshTokenExpiresAt: string | null;
      }>();
  const expectEncryptedTokens = async () => {
    const account = await readAccount();
    expect(account).toMatchObject({
      accountId: `google:${email}`,
      idToken: null,
    });
    expect(
      await symmetricDecrypt({
        key: fixtureSecret,
        data: account!.accessToken!,
      }),
    ).toBe("fixture-access-token");
    expect(
      await symmetricDecrypt({
        key: fixtureSecret,
        data: account!.refreshToken!,
      }),
    ).toBe("fixture-refresh-token");
  };
  await expectEncryptedTokens();

  await db
    .prepare(
      "UPDATE account SET accessToken = ?, refreshToken = ?, idToken = ?, accessTokenExpiresAt = ?, refreshTokenExpiresAt = ? WHERE providerId = 'google' AND userId = ?",
    )
    .bind(
      "legacy-access",
      "legacy-refresh",
      "legacy-id",
      "2026-01-01",
      "2026-01-01",
      first!.user.id,
    )
    .run();
  const migration = await readFile(
    "migrations/0026_clear_legacy_google_tokens.sql",
    "utf8",
  );
  await db.exec(migration.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
  expect(await readAccount()).toEqual({
    accountId: `google:${email}`,
    accessToken: null,
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
  });

  const again = await session("closed", await google("closed", email));
  expect(again?.user.id).toBe(first!.user.id);
  await expectEncryptedTokens();
});

test.each(["closed", "malformed"])(
  "%s signup refuses new Google and email users, and no invite code reopens it",
  async (mode) => {
    const email = `${mode}@auth.test`;
    const refused = await google(mode, email, true);
    expect(
      new URL(refused.headers.get("location")!).searchParams.get("error"),
    ).toBe("signup_disabled");
    expect(await session(mode, refused)).toBeNull();
    const db = await mf.getD1Database("DB");
    expect(
      await db
        .prepare('SELECT count(*) AS count FROM "user" WHERE email = ?')
        .bind(email)
        .first<number>("count"),
    ).toBe(0);

    const signup = {
      email,
      name: "Closed Fixture",
      password: "fixture-password",
    };
    expect((await request(mode, "/sign-up/email", signup)).status).toBe(403);
    // The retired invite backdoor stays shut: the old local code is ignored.
    expect(
      (
        await request(mode, "/sign-up/email", {
          ...signup,
          inviteCode: "dev-invite",
        })
      ).status,
    ).toBe(403);
    const opened = await request("open", "/sign-up/email", signup);
    expect(opened.status).toBe(200);
    // SAFETY: Successful email signup includes token, which is null while verification is required.
    expect(
      ((await opened.json()) as { token: string | null }).token,
    ).toBeNull();
  },
);

test("Google links only verified matching password accounts, preserving their identity and password access", async () => {
  for (const verified of [false, true]) {
    const email = `password-${verified}@auth.test`;
    const signup = await request("open", "/sign-up/email", {
      email,
      name: "Password Fixture",
      password: "fixture-password",
    });
    expect(signup.status).toBe(200);
    // SAFETY: The successful Better Auth signup response includes the created user's id.
    const { user } = (await signup.json()) as { user: { id: string } };
    // Model an account that predates Start on Today.
    const prefs = `http://localhost/__fixture/preferences?id=${user.id}`;
    await mf.dispatchFetch(prefs, { method: "DELETE" });
    const db = await mf.getD1Database("DB");
    if (verified)
      await db
        .prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?')
        .bind(user.id)
        .run();

    const result = await google("closed", email);
    if (verified) {
      expect(result.headers.get("location")).toBe("http://localhost/");
      expect((await session("closed", result))?.user.id).toBe(user.id);
      const passwordLogin = await request("closed", "/sign-in/email", {
        email,
        password: "fixture-password",
      });
      expect(passwordLogin.status).toBe(200);
      expect((await session("closed", passwordLogin))?.user.id).toBe(user.id);
      expect(await (await mf.dispatchFetch(prefs)).json()).toEqual([]);
    } else {
      expect(
        new URL(result.headers.get("location")!).searchParams.get("error"),
      ).toBe("account_not_linked");
      expect(await session("closed", result)).toBeNull();
      expect(
        await db
          .prepare(
            "SELECT count(*) AS count FROM account WHERE userId = ? AND providerId = 'google'",
          )
          .bind(user.id)
          .first<number>("count"),
      ).toBe(0);
    }
    expect(
      await db
        .prepare('SELECT count(*) AS count FROM "user" WHERE email = ?')
        .bind(email)
        .first<number>("count"),
    ).toBe(1);
  }
});

test("only accounts created after launch get one welcome from Cam, after email verification or verified Google signup", async () => {
  const sentTo = async (email: string) =>
    // SAFETY: The fixture endpoint returns the recorded messages for one recipient.
    (await (
      await mf.dispatchFetch(
        `http://localhost/__fixture/sent?to=${encodeURIComponent(email)}`,
      )
    ).json()) as { from: string; subject: string; text: string }[];
  const welcomes = async (email: string) =>
    (await sentTo(email)).filter(
      (m) => m.subject === "Thanks for trying Dotflowy",
    );
  const launch = (value: string) =>
    mf.dispatchFetch(
      `http://localhost/__fixture/welcome-since?value=${encodeURIComponent(value)}`,
    );

  // Launch set in the future: a new verified Google account is pre-launch.
  await launch("2999-01-01T00:00:00Z");
  const early = "pre-launch-google@auth.test";
  expect(
    (await session("open", await google("open", early)))?.user,
  ).toMatchObject({ email: early });
  // Created pre-launch so no hook has claimed it; the launch below enrolls it.
  const failed = "welcome-retry@auth.test";
  await google("open", failed);

  await launch("2000-01-01T00:00:00Z");
  const email = "welcome-email@auth.test";
  const signup = await request("open", "/sign-up/email", {
    name: "Ada  Lovelace",
    email,
    password: "fixture-password",
  });
  expect(signup.status).toBe(200);
  expect(await welcomes(email)).toEqual([]);
  const text = Schema.decodeUnknownSync(Schema.String)(
    await (
      await mf.dispatchFetch(
        `http://localhost/__fixture/email?to=${encodeURIComponent(email)}`,
      )
    ).json(),
  );
  const link = text.match(
    /http:\/\/localhost\/api\/auth\/verify-email\?[^\s]+/,
  )![0];
  // A double-clicked link races two verifications; still one welcome.
  await Promise.all([
    mf.dispatchFetch(link, { redirect: "manual" }),
    mf.dispatchFetch(link, { redirect: "manual" }),
  ]);
  await expect
    .poll(() => welcomes(email), { timeout: 2000 })
    .toMatchObject([
      {
        from: "Cam <cam@dotflowy.com>",
        text: expect.stringMatching(/^Hi Ada,.*http:\/\/localhost\//s),
      },
    ]);

  const googleEmail = "welcome-google@auth.test";
  await google("open", googleEmail);
  await google("open", googleEmail);
  await expect
    .poll(() => welcomes(googleEmail), { timeout: 2000 })
    .toMatchObject([{ text: expect.stringMatching(/^Hi Google,/) }]);

  // A failed send stays unsent: later hook deliveries never retry it.
  await mf.dispatchFetch(
    `http://localhost/__fixture/fail-next-send?to=${encodeURIComponent(failed)}`,
  );
  for (let i = 0; i < 2; i++)
    expect(
      (
        await mf.dispatchFetch(
          `http://localhost/__fixture/repeat-welcome-hook?to=${encodeURIComponent(failed)}`,
        )
      ).status,
    ).toBe(204);
  expect(await sentTo(failed)).toEqual([]);

  await launch("");
  expect(await welcomes(early)).toEqual([]);
  const db = await mf.getD1Database("DB");
  expect(
    (
      await db
        .prepare(
          'SELECT u.email, w.messageId FROM welcome_email w JOIN "user" u ON u.id = w.userId ORDER BY u.email',
        )
        .all()
    ).results,
  ).toEqual([
    { email, messageId: "fixture-only" },
    { email: googleEmail, messageId: "fixture-only" },
    { email: failed, messageId: null },
  ]);
});
