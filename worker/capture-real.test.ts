import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Schema } from "effect";
import { build } from "esbuild";
import { Miniflare, Response as FixtureResponse } from "miniflare";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import type { EmbedDescriptor } from "../src/data/embed-providers";
import type { FeedbackSubmission } from "../src/data/feedback";
import type { Node } from "../src/data/wire-schema";
import type { OutlineSnapshot } from "./backup";
import type {
  ApiKeyCreateBody,
  CaptureBody,
  CaptureReceipt,
  CaptureResult,
} from "./capture-input";
import type { CaptureKeyEntry } from "./capture-keys";
import type { FixtureInput } from "./capture-real-fixture";
import type {
  KvClaimBody,
  KvUpsertBody,
  NodesDeleteBody,
  NodesPatchBody,
  NodesPostBody,
  RestoreVersionBody,
  StoredActionBody,
  VersionHistoryBody,
} from "./wire";

import { FREE_NODE_LIMIT } from "../src/data/plans";
import { createNode } from "../src/data/tree";
import { VersionHistoryPageSchema } from "../src/data/version-history-schema";
import { captureDigest } from "./capture-input";

let mf: Miniflare;
let directory: string;
const localTextUser = randomUUID();
const localPassword = "disposable-patch-password";
const outboundUrls: string[] = [];
const firstRefresh = Promise.withResolvers<void>();
const releaseRefresh = Promise.withResolvers<void>();
// Stripe transport is fixture-owned. No request in this suite reaches Stripe.
const stripeSubscriptions = new Map<string, string>();
const rewardInvoices = new Map<string, unknown[]>();
const rewardUpdates: {
  id: string;
  params: URLSearchParams;
  key: string | null;
}[] = [];
let loseRewardResponse = false;
let nextRewardRead: ((id: string) => void) | undefined;
let nextRewardWrite:
  | ((sub: { cancel_at: number | null; cancel_at_period_end: boolean }) => void)
  | undefined;
const trialCheckouts = new Map<
  string,
  { id: string; url: string; params: URLSearchParams }
>();
let trialCheckoutPosts = 0;
const webhookSecret = "whsec_disposable_membership_fixture";

type Key = { key: string; entry: { id: string; suffix: string } };
type Inspection = {
  snapshot: OutlineSnapshot;
  keys: Array<CaptureKeyEntry & { hash: string }>;
};

async function fixture<A = unknown>(
  path: string,
  input: FixtureInput,
): Promise<A> {
  const { response, body } = await fixtureResponse<A>(path, input);
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

async function fixtureResponse<A = unknown>(path: string, input: FixtureInput) {
  const response = await mf.dispatchFetch(`http://localhost/fixture/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  // SAFETY: The test-owned fixture routes return the contract chosen at each call site.
  return { response, body: (await response.json()) as A };
}

async function api(path: string, key: string, body?: typeof CaptureBody.Type) {
  const headers = new Headers({ authorization: `Bearer ${key}` });
  if (body !== undefined) headers.set("content-type", "application/json");
  const response = await mf.dispatchFetch(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: Object.fromEntries(headers),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // SAFETY: Capture returns receipt fields on success, error/message on failure;
  // other endpoints are used only to assert status and may return non-JSON.
  const result = (await response.json().catch(() => null)) as Partial<
    CaptureReceipt & { replayed: boolean; error: string; message: string }
  > | null;
  return {
    response,
    body: result,
  };
}

async function account() {
  const userId = randomUUID();
  await fixture("seed", { userId });
  const created = await fixture<Key>("key", { userId });
  return { userId, ...created };
}

function assertSiblingChains(nodes: readonly Node[]) {
  const byParent = new Map<string | null, Node[]>();
  for (const node of nodes)
    byParent.set(node.parentId, [...(byParent.get(node.parentId) ?? []), node]);
  for (const siblings of byParent.values()) {
    expect(siblings.filter((node) => node.prevSiblingId === null)).toHaveLength(
      1,
    );
    const ids = new Set(siblings.map((node) => node.id));
    expect(
      siblings
        .filter((node) => node.prevSiblingId !== null)
        .every((node) => ids.has(node.prevSiblingId!)),
    ).toBe(true);
    const seen = new Set<string>();
    let current = siblings.find((node) => node.prevSiblingId === null)!;
    while (current) {
      expect(seen.has(current.id)).toBe(false);
      seen.add(current.id);
      const next = siblings.find((node) => node.prevSiblingId === current.id);
      if (!next) break;
      current = next;
    }
    expect(seen.size).toBe(siblings.length);
  }
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "dotflowy-capture-"));
  const scriptPath = join(directory, "worker.mjs");
  await build({
    entryPoints: ["worker/capture-real-worker.ts"],
    outfile: scriptPath,
    bundle: true,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "browser"],
    external: ["cloudflare:*", "node:*"],
    target: "es2022",
  });
  mf = new Miniflare({
    unsafeInspectDurableObjects: true,
    workers: [
      {
        config: {
          type: "worker",
          name: "capture-test",
          compatibilityDate: "2026-06-23",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "worker.mjs",
            modulesRoot: directory,
            modules: {
              "worker.mjs": {
                type: "esm",
                contents: await readFile(scriptPath),
              },
            },
          },
          env: {
            LOCAL_TEXT_USER_ID: { type: "text", value: localTextUser },
            NODE_HISTORY_USER_ID: { type: "text", value: localTextUser },
            USER_OUTLINE: {
              type: "durable-object",
              worker: "capture-test",
              exportName: "UserOutlineDO",
            },
            SHARD: {
              type: "durable-object",
              worker: "capture-test",
              exportName: "ShardDO",
            },
            DB: { type: "d1", id: "capture-db" },
            BACKUPS: { type: "r2", name: "capture-backups" },
            IMAGES: { type: "r2", name: "capture-images" },
            CAPTURE_LIMIT: {
              type: "rate-limit",
              namespace: "1003",
              simple: { limit: 60, period: 60 },
            },
            UNFURL_LIMIT: {
              type: "rate-limit",
              namespace: "1004",
              simple: { limit: 30, period: 60 },
            },
            BETTER_AUTH_SECRET: {
              type: "text",
              value: "disposable-capture-test-secret-not-for-production",
            },
            BETTER_AUTH_URL: { type: "text", value: "http://localhost" },
            STRIPE_SECRET_KEY: {
              type: "text",
              value: "sk_test_disposable_membership_fixture",
            },
            STRIPE_WEBHOOK_SECRET: { type: "text", value: webhookSecret },
            SIGNUP_OPEN: { type: "text", value: "true" },
            OWNER_USER_ID: { type: "text", value: "nobody-is-the-owner" },
            AMP_FEEDBACK_USER_ID: { type: "text", value: "feedback-owner" },
            AMP_FEEDBACK_CLIENT_ID: {
              type: "text",
              value: "client_TestReview",
            },
            ADMIN_EMAILS: {
              type: "text",
              value:
                "feedback-other@capture.test,capabilities-admin@capture.test,rewards-admin@capture.test,reconnect-admin@capture.test,mcp-feedback-admin@capture.test",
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
              const url = new URL(request.url);
              if (url.hostname === "api.stripe.com") {
                if (
                  url.pathname === "/v1/invoices" ||
                  url.pathname === "/v1/invoiceitems"
                )
                  return FixtureResponse.json({
                    object: "list",
                    has_more: false,
                    data:
                      url.pathname === "/v1/invoices"
                        ? (rewardInvoices.get(
                            url.searchParams.get("customer") ?? "",
                          ) ?? [])
                        : [],
                  });
                if (
                  url.pathname.startsWith("/v1/subscriptions/") &&
                  request.method === "POST"
                ) {
                  const id = url.pathname.split("/").pop()!;
                  const stored = stripeSubscriptions.get(id);
                  if (!stored)
                    return new FixtureResponse("missing subscription", {
                      status: 404,
                    });
                  const sub = JSON.parse(stored);
                  const params = new URLSearchParams(await request.text());
                  rewardUpdates.push({
                    id,
                    params,
                    key: request.headers.get("idempotency-key"),
                  });
                  sub.trial_end = Number(params.get("trial_end"));
                  sub.trial_start = Math.floor(Date.now() / 1000);
                  sub.status = "trialing";
                  sub.billing_cycle_anchor = sub.trial_end;
                  sub.items.data[0].current_period_end = sub.trial_end;
                  sub.metadata.dotflowyReward = params.get(
                    "metadata[dotflowyReward]",
                  );
                  nextRewardWrite?.(sub);
                  nextRewardWrite = undefined;
                  stripeSubscriptions.set(id, JSON.stringify(sub));
                  if (loseRewardResponse) {
                    loseRewardResponse = false;
                    return FixtureResponse.json(
                      {
                        error: {
                          message: "Lost response after Stripe committed",
                        },
                      },
                      { status: 500 },
                    );
                  }
                  return FixtureResponse.json(sub);
                }
                if (
                  url.pathname === "/v1/subscriptions" ||
                  url.pathname === "/v1/customers/search" ||
                  url.pathname === "/v1/prices"
                ) {
                  return new FixtureResponse(
                    JSON.stringify({
                      object: "list",
                      data:
                        url.pathname === "/v1/prices"
                          ? [
                              {
                                id: "price_trial_monthly",
                                lookup_key: "dotflowy_unlimited_monthly",
                                recurring: { interval: "month" },
                                unit_amount: 500,
                                currency: "usd",
                              },
                              {
                                id: "price_trial_annual",
                                lookup_key: "dotflowy_unlimited_annual",
                                recurring: { interval: "year" },
                                unit_amount: 4800,
                                currency: "usd",
                              },
                            ]
                          : url.pathname === "/v1/subscriptions"
                            ? [...stripeSubscriptions.values()]
                                .map((s) => JSON.parse(s))
                                .filter(
                                  (s) =>
                                    s.customer ===
                                    url.searchParams.get("customer"),
                                )
                            : [],
                      has_more: false,
                    }),
                    { headers: { "content-type": "application/json" } },
                  );
                }
                if (
                  url.pathname === "/v1/customers" &&
                  request.method === "POST"
                ) {
                  const params = new URLSearchParams(await request.text());
                  return new FixtureResponse(
                    JSON.stringify({
                      id: `cus_${params.get("metadata[userId]")}`,
                    }),
                    {
                      headers: { "content-type": "application/json" },
                    },
                  );
                }
                if (
                  url.pathname === "/v1/checkout/sessions" &&
                  request.method === "POST"
                ) {
                  trialCheckoutPosts++;
                  const key =
                    request.headers.get("idempotency-key") ?? randomUUID();
                  const params = new URLSearchParams(await request.text());
                  let checkout = trialCheckouts.get(key);
                  if (!checkout) {
                    checkout = {
                      id: `cs_${randomUUID()}`,
                      url: "https://checkout.stripe.com/c/pay/fixture-trial",
                      params,
                    };
                    trialCheckouts.set(key, checkout);
                  } else expect([...params]).toEqual([...checkout.params]);
                  return new FixtureResponse(JSON.stringify(checkout), {
                    headers: { "content-type": "application/json" },
                  });
                }
                const requestedId = url.pathname.split("/").pop() ?? "";
                nextRewardRead?.(requestedId);
                nextRewardRead = undefined;
                const subscription = stripeSubscriptions.get(requestedId);
                return new FixtureResponse(
                  subscription ??
                    JSON.stringify({
                      error: { message: "No fixture for this Stripe call" },
                    }),
                  {
                    status: subscription ? 200 : 404,
                    headers: { "content-type": "application/json" },
                  },
                );
              }
              if (
                url.hostname === "fixture.unfurl.test" ||
                ["x.com", "twitter.com", "mobile.twitter.com"].includes(
                  url.hostname,
                )
              ) {
                outboundUrls.push(request.url);
                if (url.pathname === "/overlapping-refresh") {
                  const attempt = outboundUrls.length;
                  const first = attempt === 1;
                  if (first) {
                    firstRefresh.resolve();
                    await releaseRefresh.promise;
                  }
                  return new FixtureResponse(
                    `<title>${first ? "Old" : attempt === 2 ? "New" : "Current"}</title>`,
                    { headers: { "content-type": "text/html" } },
                  );
                }
                if (
                  url.pathname === "/failed-refresh" &&
                  outboundUrls.length > 1
                )
                  return new FixtureResponse(null, { status: 503 });
                const redirect = url.searchParams.get("redirect");
                if (
                  url.pathname.startsWith("/browse/") ||
                  url.pathname === "/issues/" ||
                  url.pathname.startsWith("/boards/1")
                ) {
                  const title =
                    url.pathname === "/browse/DEMO-2"
                      ? "Jira"
                      : url.pathname === "/browse/DEMO-3"
                        ? "DEMO-3 Fix search"
                        : "DEMO-1 Fix search";
                  const metadata =
                    url.pathname === "/browse/DEMO-3"
                      ? "Log in with Atlassian account"
                      : url.pathname === "/boards/1"
                        ? "Log in - Jira"
                        : "Jira";
                  return new FixtureResponse(
                    `<meta property="og:title" content="${metadata}"><title>${title}</title>`,
                    { headers: { "content-type": "text/html" } },
                  );
                }
                return redirect
                  ? new FixtureResponse(null, {
                      status: 302,
                      headers: { location: redirect },
                    })
                  : new FixtureResponse("<title>Ordinary page</title>", {
                      headers: { "content-type": "text/html" },
                    });
              }
              // Preserve the existing opt-in provider smoke test's live transport.
              const response = await fetch(request.url);
              return new FixtureResponse(await response.arrayBuffer(), {
                status: response.status,
                headers: Object.fromEntries(response.headers),
              });
            },
          },
        },
      },
    ],
  });
  const db = await mf.getD1Database("DB");
  for (const migration of [
    "0003_create_auth.sql",
    "0004_create_oauth.sql",
    "0005_create_waitlist.sql",
    "0006_create_stripe.sql",
    "0007_create_invites.sql",
    "0014_capture_keys.sql",
    "0015_scoped_api_keys.sql",
    "0017_membership_welcome.sql",
    "0018_first_party_feedback.sql",
    "0019_feedback_triage.sql",
    "0020_feedback_replies.sql",
    "0021_pro_trial_checkout.sql",
    "0022_pro_rewards.sql",
    "0023_better_auth_1_7.sql",
    "0024_stream_capture.sql",
    "0027_outline_embed.sql",
  ]) {
    const sql = await readFile(`migrations/${migration}`, "utf8");
    await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
  }
  await fixture("seed", {
    userId: localTextUser,
    password: await hashPassword(localPassword),
  });
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("membership gates theme writes, keeps the launch exception narrow, and scopes welcome dismissal to the account", async () => {
  const db = await mf.getD1Database("DB");
  const freeId = randomUUID();
  const legacyId = "N67xxLwtsZ7FA1YTv7u90gqF8y9k3i1f";
  async function signIn(id: string) {
    const password = "membership-fixture-password";
    await fixture("seed", {
      userId: id,
      password: await hashPassword(password),
    });
    const email = `${id.toLowerCase()}@capture.test`;
    await db
      .prepare('UPDATE "user" SET email = ? WHERE id = ?')
      .bind(email, id)
      .run();
    const response = await mf.dispatchFetch(
      "http://localhost/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({ email, password }),
      },
    );
    expect(response.status).toBe(200);
    return response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  }
  const freeCookie = await signIn(freeId);
  const legacyCookie = await signIn(legacyId);
  const origin = (await mf.ready).origin;
  const request = (
    cookie: string,
    path: string,
    body?:
      | typeof KvUpsertBody.Type
      | typeof KvClaimBody.Type
      | FeedbackSubmission
      | { id: string },
    requestOrigin = origin,
  ) =>
    mf.dispatchFetch(`${origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        cookie,
        origin: requestOrigin,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const theme = (name: string, key = "appearance:color-theme") => ({
    key,
    value: { key: "appearance:color-theme", theme: name },
  });
  const kvPath = "/api/kv?collection=account-prefs";
  const changelog = "/api/kv?collection=changelog";
  // The older tab finishes last. Its read must not undo the newer version.
  for (const lastSeenVersion of ["0.1.0", "3.10.0", "3.9.0"]) {
    expect(
      (
        await request(freeCookie, changelog, {
          rows: [{ key: "cursor", value: { id: "cursor", lastSeenVersion } }],
        })
      ).status,
    ).toBe(200);
  }
  expect(await (await request(freeCookie, changelog)).json()).toEqual([
    { id: "cursor", lastSeenVersion: "3.10.0" },
  ]);
  expect(
    (await request(freeCookie, "/api/membership")).headers.get("cache-control"),
  ).toBe("private, no-store");
  expect(
    await (await request(freeCookie, "/api/membership")).json(),
  ).toMatchObject({ plan: "free", legacyLeaf: false, welcome: null });
  expect(
    await (await request(legacyCookie, "/api/membership")).json(),
  ).toMatchObject({ plan: "free", legacyLeaf: true, welcome: null });
  expect(
    (await request(freeCookie, kvPath, { rows: [theme("default")] })).status,
  ).toBe(200);
  expect(
    (await request(freeCookie, kvPath, { rows: [theme("leaf")] })).status,
  ).toBe(403);
  // A Custom theme is a paid theme too.
  expect(
    (
      await request(freeCookie, kvPath, {
        rows: [theme("custom:1:255,0.17,0.3")],
      })
    ).status,
  ).toBe(403);
  expect(
    (await request(freeCookie, kvPath, { rows: [theme("leaf", "alias")] }))
      .status,
  ).toBe(400);
  expect(
    (
      await request(freeCookie, `${kvPath}&op=claim`, {
        key: "alias",
        value: { key: "appearance:color-theme", theme: "leaf" },
      })
    ).status,
  ).toBe(400);
  expect(
    (await request(legacyCookie, kvPath, { rows: [theme("leaf")] })).status,
  ).toBe(200);
  expect(
    (await request(legacyCookie, kvPath, { rows: [theme("catppuccin")] }))
      .status,
  ).toBe(403);
  // A rejected mixed batch cannot sneak any part of a premium pick into storage.
  expect(
    (
      await request(freeCookie, kvPath, {
        rows: [theme("default"), theme("leaf")],
      })
    ).status,
  ).toBe(403);
  expect(await (await request(freeCookie, kvPath)).json()).toEqual([
    { key: "appearance:color-theme", theme: "default" },
  ]);
  for (const status of ["past_due", "trialing", "active"]) {
    await db
      .prepare(
        "INSERT OR REPLACE INTO subscription (id, plan, referenceId, status, stripeSubscriptionId) VALUES ('member-test', 'unlimited', ?, ?, 'sub_member')",
      )
      .bind(freeId, status)
      .run();
    expect(
      (await request(freeCookie, kvPath, { rows: [theme("catppuccin")] }))
        .status,
    ).toBe(status === "past_due" ? 403 : 200);
    expect(
      (
        await request(freeCookie, kvPath, {
          rows: [theme("custom:1:255,0.17,0.3,40,0.2")],
        })
      ).status,
    ).toBe(status === "past_due" ? 403 : 200);
    // Out-of-range or CSS-carrying values never reach storage, on any plan.
    for (const bad of [
      "custom:1:400,0.17,0.3",
      "custom:1:255,0.17,0.3;}html{background:url(x)}",
    ])
      expect(
        (await request(freeCookie, kvPath, { rows: [theme(bad)] })).status,
      ).toBe(400);
    // Entitlement or a forged return URL is not a payment receipt.
    expect(
      await (
        await request(freeCookie, "/api/membership?checkout=success")
      ).json(),
    ).toMatchObject({ welcome: null });
  }
  await db
    .prepare(
      "INSERT INTO membership_welcome (id, userId, plan, createdAt) VALUES ('sub_member', ?, 'unlimited', 1)",
    )
    .bind(freeId)
    .run();
  expect(
    await (await request(freeCookie, "/api/membership")).json(),
  ).toMatchObject({ welcome: { id: "sub_member", plan: "unlimited" } });
  const neighborAck = await request(legacyCookie, "/api/membership", {
    id: "sub_member",
  });
  expect(neighborAck.status, await neighborAck.text()).toBe(200);
  expect(
    await (await request(freeCookie, "/api/membership")).json(),
  ).toMatchObject({ welcome: { id: "sub_member" } });
  expect(
    (
      await request(
        freeCookie,
        "/api/membership",
        { id: "sub_member" },
        "https://untrusted.test",
      )
    ).status,
  ).toBe(403);
  expect(
    (await request(freeCookie, "/api/membership", { id: "sub_member" })).status,
  ).toBe(200);
  expect(
    await (await request(freeCookie, "/api/membership")).json(),
  ).toMatchObject({ welcome: null });
  // First-party bugs reach durable storage; plan tags and the inbox are server-owned.
  const report: FeedbackSubmission = {
    id: randomUUID(),
    kind: "bug",
    message: "Fixture report",
    context: { appVersion: "3.2.0" },
  };
  expect(
    (
      await request(
        legacyCookie,
        "/api/feedback",
        report,
        "https://untrusted.test",
      )
    ).status,
  ).toBe(403);
  expect((await request(legacyCookie, "/api/feedback", report)).status).toBe(
    201,
  );
  expect(
    await db
      .prepare("SELECT plan FROM feedback_submissions WHERE user_id = ?")
      .bind(legacyId)
      .first<{ plan: string }>(),
  ).toEqual({ plan: "free" });
  expect((await request("", "/api/admin/feedback")).status).toBe(404);
  expect((await request(freeCookie, "/api/admin/feedback")).status).toBe(404);
  // The admin capability comes from the session and agrees with enforcement.
  const adminCookie = await signIn("capabilities-admin");
  expect((await request("", "/api/account-capabilities")).status).toBe(401);
  for (const [cookie, admin] of [
    [freeCookie, false],
    [adminCookie, true],
  ] as const) {
    const capabilities = await request(cookie, "/api/account-capabilities");
    expect(capabilities.headers.get("cache-control")).toBe("private, no-store");
    expect(await capabilities.json()).toEqual({ admin });
  }
  expect((await request(adminCookie, "/api/admin/feedback")).status).toBe(200);
});

test("reconnect notices require an admin session or scoped bearer and preview validated recipients", async () => {
  const db = await mf.getD1Database("DB");
  const origin = (await mf.ready).origin;
  const password = "reconnect-fixture-password";
  const passwordHash = await hashPassword(password);
  async function signIn(id: string) {
    await fixture("seed", { userId: id, password: passwordHash });
    const email = `${id}@capture.test`;
    await db
      .prepare('UPDATE "user" SET email = ? WHERE id = ?')
      .bind(email, id)
      .run();
    const response = await mf.dispatchFetch(
      "http://localhost/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({ email, password }),
      },
    );
    expect(response.status).toBe(200);
    return response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  }
  const freeCookie = await signIn("reconnect-user");
  const adminCookie = await signIn("reconnect-admin");
  const operatorToken = "disposable-reconnect-operator-token-1234567890";
  for (const [secret, token, status] of [
    [operatorToken, operatorToken, 200],
    [operatorToken, "wrong-reconnect-operator-token-1234567890", 404],
    [operatorToken, "short", 404],
    ["short", "short", 404],
    [undefined, operatorToken, 404],
  ] as const) {
    const headers = new Headers({
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    });
    if (secret) headers.set("x-fixture-reconnect-secret", secret);
    const response = await mf.dispatchFetch(
      `${origin}/api/admin/reconnect-notice`,
      {
        method: "POST",
        headers: Object.fromEntries(headers.entries()),
        body: JSON.stringify({ recipients: ["recipient@example.test"] }),
      },
    );
    expect(response.status).toBe(status);
    if (status === 200)
      expect(await response.json()).toMatchObject({ dryRun: true });
  }
  expect(
    (
      await mf.dispatchFetch(`${origin}/api/admin/feedback`, {
        headers: {
          authorization: `Bearer ${operatorToken}`,
          "x-fixture-reconnect-secret": operatorToken,
        },
      })
    ).status,
  ).toBe(404);
  type ReconnectFixtureBody = {
    recipients?: string[];
    dryRun?: boolean | string;
  };
  const reconnect = (
    cookie: string,
    body: ReconnectFixtureBody,
    method = "POST",
  ) =>
    mf.dispatchFetch(`${origin}/api/admin/reconnect-notice`, {
      method,
      headers: { cookie, "content-type": "application/json", origin },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
  for (const cookie of ["", freeCookie]) {
    expect((await reconnect(cookie, {})).status).toBe(404);
    expect((await reconnect(cookie, {}, "GET")).status).toBe(404);
  }
  expect((await reconnect(adminCookie, {}, "GET")).status).toBe(405);
  for (const body of [
    {},
    { recipients: [] },
    { recipients: ["invalid"] },
    {
      recipients: Array.from(
        { length: 51 },
        (_, i) => `recipient${i}@example.test`,
      ),
    },
    { recipients: ["recipient@example.test"], dryRun: "false" },
  ])
    expect((await reconnect(adminCookie, body)).status).toBe(400);
  const preview = await reconnect(adminCookie, {
    recipients: ["Recipient@example.test", "recipient@example.test"],
    dryRun: true,
  });
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    dryRun: true,
    results: [{ email: "recipient@example.test", status: "simulated" }],
    message: {
      subject: "A quick sign-in refresh for your Dotflowy connections",
    },
  });
});

test("only a signed paid checkout queues a welcome, and webhook retries cannot revive a dismissed note", async () => {
  const db = await mf.getD1Database("DB");
  const userId = randomUUID();
  await fixture("seed", { userId });
  const stripeId = `sub_${randomUUID()}`;
  const rowId = randomUUID();
  await db
    .prepare(
      "INSERT INTO subscription (id, plan, referenceId, status) VALUES (?, 'founding', ?, 'incomplete')",
    )
    .bind(rowId, userId)
    .run();
  const now = Math.floor(Date.now() / 1000);
  const stripeSubscription = {
    id: stripeId,
    object: "subscription",
    customer: "cus_fixture",
    status: "active",
    cancel_at_period_end: false,
    metadata: { subscriptionId: rowId, referenceId: userId },
    items: {
      data: [
        {
          id: "si_fixture",
          quantity: 1,
          current_period_start: now,
          current_period_end: now + 86400,
          price: {
            id: "price_fixture",
            lookup_key: "dotflowy_founding",
            recurring: { interval: "year", interval_count: 3 },
          },
        },
      ],
    },
  };
  stripeSubscriptions.set(stripeId, JSON.stringify(stripeSubscription));
  const event = (
    paymentStatus: string,
    type = "checkout.session.completed",
    subscriptionId = stripeId,
  ) =>
    JSON.stringify({
      id: `evt_${randomUUID()}`,
      object: "event",
      type,
      created: now,
      data: {
        object: {
          id: "cs_fixture",
          object: "checkout.session",
          mode: "subscription",
          subscription: subscriptionId,
          client_reference_id: userId,
          payment_status: paymentStatus,
          metadata: { subscriptionId: rowId, referenceId: userId, userId },
        },
      },
    });
  const send = (body: string, secret = webhookSecret) =>
    mf.dispatchFetch("http://localhost/api/auth/stripe/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${now},v1=${createHmac("sha256", secret).update(`${now}.${body}`).digest("hex")}`,
      },
      body,
    });
  const welcome = () =>
    db
      .prepare(
        "SELECT id, plan, seenAt FROM membership_welcome WHERE userId = ?",
      )
      .bind(userId)
      .first<{ id: string; plan: string; seenAt: number | null }>();
  expect((await send(event("paid"), "wrong_fixture_secret")).status).toBe(400);
  expect(await welcome()).toBeNull();
  expect((await send(event("unpaid"))).status).toBe(200);
  expect(await welcome()).toBeNull();
  stripeSubscriptions.set(
    stripeId,
    JSON.stringify({ ...stripeSubscription, status: "trialing" }),
  );
  expect((await send(event("paid"))).status).toBe(200);
  expect(await welcome()).toBeNull();
  stripeSubscriptions.set(stripeId, JSON.stringify(stripeSubscription));
  const paid = event("paid");
  const response = await send(paid);
  expect(response.status, await response.text()).toBe(200);
  expect(await welcome()).toEqual({
    id: stripeId,
    plan: "founding",
    seenAt: null,
  });
  await db
    .prepare("UPDATE membership_welcome SET seenAt = 123 WHERE userId = ?")
    .bind(userId)
    .run();
  expect((await send(paid)).status).toBe(200);
  expect(await welcome()).toEqual({
    id: stripeId,
    plan: "founding",
    seenAt: 123,
  });
  expect((await send(event("paid", "invoice.paid"))).status).toBe(200);
  expect(await welcome()).toEqual({
    id: stripeId,
    plan: "founding",
    seenAt: 123,
  });
  const delayedId = `sub_${randomUUID()}`;
  const delayed = event(
    "paid",
    "checkout.session.async_payment_succeeded",
    delayedId,
  );
  expect((await send(delayed)).status).toBe(400);
  await db
    .prepare(
      "INSERT INTO subscription (id, plan, referenceId, status, stripeSubscriptionId) VALUES (?, 'unlimited', ?, 'active', ?)",
    )
    .bind(randomUUID(), userId, delayedId)
    .run();
  expect((await send(delayed)).status).toBe(200);
  expect(
    await db
      .prepare("SELECT plan, seenAt FROM membership_welcome WHERE id = ?")
      .bind(delayedId)
      .first<{ plan: string; seenAt: number | null }>(),
  ).toEqual({ plan: "unlimited", seenAt: null });
});

test("standalone codes bind atomically to their first redeemer, track private history, and deliver 30 days once across billing races and webhooks", async () => {
  const db = await mf.getD1Database("DB");
  const origin = (await mf.ready).origin;
  const password = "disposable-reward-password";
  const hash = await hashPassword(password);
  const days = 30 * 86400;
  const accounts = new Map<string, string>();
  async function login(id: string = randomUUID()) {
    await fixture("seed", { userId: id, password: hash });
    const response = await mf.dispatchFetch(
      `http://localhost/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: `${id}@capture.test`, password }),
      },
    );
    expect(response.status).toBe(200);
    const account = {
      id,
      cookie: response.headers
        .getSetCookie()
        .map((v) => v.split(";")[0])
        .join("; "),
    };
    accounts.set(account.cookie, id);
    return account;
  }
  const admin = await login("rewards-admin");
  let user = await login();
  let stranger = await login();
  const request = (
    cookie: string,
    path: string,
    body?: Record<string, string | number | boolean>,
    from = origin,
  ) =>
    mf.dispatchFetch(`${origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, origin: from, "content-type": "application/json" },
      body:
        body === undefined
          ? undefined
          : JSON.stringify(
              path === "/api/membership/redeem"
                ? { accountId: accounts.get(cookie), ...body }
                : body,
            ),
    });
  async function report(userId: string) {
    const row = await db
      .prepare(
        "INSERT INTO feedback_submissions (user_id,request_id,payload_hash,plan,kind,message,app_version,created_at,completed_at) VALUES (?,?,'hash','free','bug','Fixed test bug','test',0,1) RETURNING id",
      )
      .bind(userId, randomUUID())
      .first<{ id: number }>();
    return row!.id;
  }
  async function grant(
    reportId: number,
    action = "give",
    bug = `bug-${reportId}`,
  ) {
    const response = await request(admin.cookie, "/api/admin/pro-rewards", {
      reportId,
      action,
      bug,
    });
    expect(response.status, await response.clone().text()).toBe(200);
    // SAFETY: handler response is asserted by each workflow below.
    return response.json() as Promise<{
      code: string;
      reward: {
        id: string;
        state: string;
        startsAt: number;
        endsAt: number;
        message: string;
      };
    }>;
  }
  async function codeAction(
    action = "create",
    id: string = randomUUID(),
    reason = "Thanks for GitHub issue #123",
  ) {
    const response = await request(
      admin.cookie,
      "/api/admin/pro-codes",
      action === "create" ? { action, id, reason } : { action, id },
    );
    expect(response.status, await response.clone().text()).toBe(200);
    // SAFETY: the same public reward result is asserted through this workflow.
    return response.json() as ReturnType<typeof grant>;
  }
  // SAFETY: this real HTTP membership projection is asserted below.
  const member = async (cookie: string) =>
    (await request(cookie, "/api/membership")).json() as Promise<{
      plan: string;
      giftEndsAt: number | null;
      subs: {
        status: string;
        trialEnd: string;
        billingInterval: string;
        cancelAt: string | null;
      }[];
    }>;
  let reportId = await report(user.id);
  expect((await request(user.cookie, "/api/admin/pro-rewards")).status).toBe(
    404,
  );
  expect((await request("", "/api/admin/pro-rewards")).status).toBe(404);
  expect(
    (
      await request(
        admin.cookie,
        "/api/admin/pro-rewards",
        { reportId, action: "give", bug: "fixed" },
        "https://evil.test",
      )
    ).status,
  ).toBe(403);
  expect((await request(user.cookie, "/api/admin/pro-codes")).status).toBe(404);
  expect((await request("", "/api/admin/pro-codes")).status).toBe(404);
  expect(
    (
      await request(admin.cookie, "/api/admin/pro-codes", {
        action: "create",
        id: randomUUID(),
        reason: " ",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(
        admin.cookie,
        "/api/admin/pro-codes",
        { action: "create", id: randomUUID(), reason: "private" },
        "https://evil.test",
      )
    ).status,
  ).toBe(403);
  const issued = await codeAction();
  expect(issued.reward.state).toBe("issued");
  expect(
    await db
      .prepare("SELECT userId,reportId FROM pro_reward WHERE id=?")
      .bind(issued.reward.id)
      .first<{ userId: string | null; reportId: number | null }>(),
  ).toEqual({ userId: null, reportId: null });
  const creationRetry = await codeAction("create", issued.reward.id);
  expect(creationRetry.reward.id).toBe(issued.reward.id);
  expect(creationRetry.code).toBeUndefined();
  expect(
    (
      await request(admin.cookie, "/api/admin/pro-codes", {
        action: "create",
        id: issued.reward.id,
        reason: "A different reward",
      })
    ).status,
  ).toBe(409);
  // SAFETY: admin history is checked independently from the stored hash.
  const history = async (before?: string) =>
    (
      await request(
        admin.cookie,
        `/api/admin/pro-codes${before ? `?before=${encodeURIComponent(before)}` : ""}`,
      )
    ).json() as Promise<{
      codes: {
        id: string;
        status: string;
        reason: string;
        createdAt: number;
        claimedAt: number | null;
        redeemedBy: string | null;
      }[];
      next: string | null;
    }>;
  const unused = (await history()).codes.find(
    (c) => c.id === issued.reward.id,
  )!;
  expect(unused).toMatchObject({
    status: "unused",
    reason: "Thanks for GitHub issue #123",
    claimedAt: null,
    redeemedBy: null,
  });
  expect(unused.createdAt).toBeGreaterThan(0);
  expect(JSON.stringify(await history())).not.toContain(issued.code);
  expect(await member(user.cookie)).toMatchObject({
    plan: "free",
    giftEndsAt: null,
  });
  expect((await request(user.cookie, "/api/membership/redeem")).status).toBe(
    405,
  );
  await db
    .prepare("UPDATE user SET emailVerified=0 WHERE id=?")
    .bind(stranger.id)
    .run();
  expect(
    (
      await request(stranger.cookie, "/api/membership/redeem", {
        code: issued.code,
        consent: true,
      })
    ).status,
  ).toBe(403);
  await db
    .prepare("UPDATE user SET emailVerified=1 WHERE id=?")
    .bind(stranger.id)
    .run();
  // A stale tab reviewed a different account. Reject before claiming so the
  // subsequent race can still award the same unused code to either account.
  expect(
    (
      await request(stranger.cookie, "/api/membership/redeem", {
        code: issued.code,
        consent: true,
        accountId: user.id,
      })
    ).status,
  ).toBe(409);
  const firstClaims = await Promise.all(
    [user, stranger].map((person) =>
      request(person.cookie, "/api/membership/redeem", {
        code: issued.code,
        consent: true,
      }),
    ),
  );
  expect(firstClaims.map((r) => r.status).sort()).toEqual([200, 409]);
  if (firstClaims[1]?.status === 200) {
    [user, stranger] = [stranger, user];
    reportId = await report(user.id);
  }
  expect(await member(stranger.cookie)).toMatchObject({ plan: "free" });
  expect(
    (await history()).codes.find((c) => c.id === issued.reward.id),
  ).toMatchObject({ status: "used", redeemedBy: `${user.id}@capture.test` });
  expect(
    (
      await request(stranger.cookie, "/api/membership/redeem", {
        code: issued.code,
        consent: true,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await request(admin.cookie, "/api/admin/pro-codes", {
        action: "revoke",
        id: issued.reward.id,
      })
    ).status,
  ).toBe(409);
  const claim = () =>
    request(user.cookie, "/api/membership/redeem", {
      code: issued.code,
      consent: true,
    });
  const raced = await Promise.all([claim(), claim()]);
  expect(raced.some((r) => r.status === 200)).toBe(true);
  expect(raced.every((r) => [200, 409].includes(r.status))).toBe(true);
  // SAFETY: the same issued reward is returned by the real redemption handler.
  const repeated = (await (await claim()).json()) as typeof issued;
  expect(repeated.reward.state).toBe("applied");
  expect(repeated.reward.endsAt - repeated.reward.startsAt).toBe(days * 1000);
  expect(await member(user.cookie)).toMatchObject({
    plan: "unlimited",
    giftEndsAt: repeated.reward.endsAt,
  });
  expect(
    await db
      .prepare("SELECT id FROM subscription WHERE referenceId=?")
      .bind(user.id)
      .first(),
  ).toBeNull();
  const direct = await grant(reportId);
  expect(direct.reward.startsAt).toBe(repeated.reward.endsAt);
  expect((await grant(reportId)).reward.endsAt).toBe(direct.reward.endsAt);
  const duplicateReport = await report(user.id);
  const duplicate = await request(admin.cookie, "/api/admin/pro-rewards", {
    reportId: duplicateReport,
    action: "give",
    bug: `bug-${reportId}`,
  });
  expect(duplicate.status).toBe(409);
  expect(
    await db
      .prepare("SELECT id FROM pro_reward WHERE reportId=?")
      .bind(duplicateReport)
      .first(),
  ).toBeNull();
  const stacked = await grant(await report(user.id));
  expect(stacked.reward.startsAt).toBe(direct.reward.endsAt);
  expect(stacked.reward.endsAt).toBe(direct.reward.endsAt + days * 1000);
  const checkout = await request(
    user.cookie,
    "/api/auth/subscription/upgrade",
    {
      plan: "unlimited",
      annual: true,
      disableRedirect: true,
      successUrl: "/settings",
      cancelUrl: "/settings",
    },
    "http://localhost",
  );
  expect(checkout.status, await checkout.clone().text()).toBe(200);
  const giftCheckout = [...trialCheckouts.values()].find(
    (c) =>
      c.params.get("subscription_data[metadata][dotflowyGift]") === user.id,
  );
  expect(Number(giftCheckout?.params.get("subscription_data[trial_end]"))).toBe(
    Math.ceil(stacked.reward.endsAt / 1000),
  );
  expect(await member(user.cookie)).toMatchObject({ plan: "unlimited" }); // Abandoning Checkout keeps the gift.
  await db
    .prepare("UPDATE pro_reward SET startsAt=0,endsAt=1 WHERE userId=?")
    .bind(user.id)
    .run();
  expect(await member(user.cookie)).toMatchObject({
    plan: "free",
    giftEndsAt: null,
  });
  expect(
    await db
      .prepare(
        "SELECT id FROM subscription WHERE referenceId=? AND status IN ('active','trialing')",
      )
      .bind(user.id)
      .first(),
  ).toBeNull();
  const afterAbandon = await report(user.id);
  expect((await grant(afterAbandon)).reward.state).toBe("review");
  await db
    .prepare("UPDATE membership_checkout SET expiresAt=0 WHERE userId=?")
    .bind(user.id)
    .run();
  expect((await grant(afterAbandon, "retry")).reward.state).toBe("applied");
  expect(await member(user.cookie)).toMatchObject({ plan: "unlimited" });
  const expired = await codeAction();
  await db
    .prepare("UPDATE pro_reward SET claimBy=0 WHERE id=?")
    .bind(expired.reward.id)
    .run();
  expect(
    (
      await request(stranger.cookie, "/api/membership/redeem", {
        code: expired.code,
        consent: true,
      })
    ).status,
  ).toBe(409);
  expect(
    (await history()).codes.find((c) => c.id === expired.reward.id)?.status,
  ).toBe("expired");
  const replacement = await codeAction("replace", expired.reward.id);
  expect(
    (
      await request(stranger.cookie, "/api/membership/redeem", {
        code: expired.code,
        consent: true,
      })
    ).status,
  ).toBe(409);
  await codeAction("revoke", expired.reward.id);
  expect(
    (await history()).codes.find((c) => c.id === expired.reward.id)?.status,
  ).toBe("revoked");
  expect(
    (
      await request(stranger.cookie, "/api/membership/redeem", {
        code: replacement.code,
        consent: true,
      })
    ).status,
  ).toBe(409);

  // Deliberately subscribing carries, then hands off, remaining gifted time.
  expect(
    (
      await request(
        user.cookie,
        "/api/auth/subscription/upgrade",
        {
          plan: "unlimited",
          annual: true,
          disableRedirect: true,
          successUrl: "/settings",
          cancelUrl: "/settings",
        },
        "http://localhost",
      )
    ).status,
  ).toBe(200);
  const conversion = [...trialCheckouts.values()].at(-1)!;
  const conversionEnd = Number(
    conversion.params.get("subscription_data[trial_end]"),
  );
  const conversionSub = {
    id: `sub_gift_${user.id}`,
    object: "subscription",
    customer: `cus_${user.id}`,
    status: "trialing",
    trial_start: Math.floor(Date.now() / 1000),
    trial_end: conversionEnd,
    billing_cycle_anchor: conversionEnd,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    ended_at: null,
    metadata: {
      userId: user.id,
      referenceId: user.id,
      subscriptionId: conversion.params.get("metadata[subscriptionId]"),
      dotflowyGift: user.id,
      dotflowyCheckout: conversion.params.get("metadata[dotflowyCheckout]"),
      dotflowyCheckoutUser: user.id,
    },
    items: {
      data: [
        {
          id: "si_gift",
          quantity: 1,
          current_period_start: Math.floor(Date.now() / 1000),
          current_period_end: conversionEnd,
          price: {
            id: "price_trial_annual",
            lookup_key: "dotflowy_unlimited_annual",
            recurring: { interval: "year" },
          },
        },
      ],
    },
  };
  stripeSubscriptions.set(conversionSub.id, JSON.stringify(conversionSub));
  const conversionTime = Math.floor(Date.now() / 1000);
  const conversionBody = JSON.stringify({
    id: `evt_${randomUUID()}`,
    object: "event",
    created: conversionTime,
    type: "checkout.session.completed",
    data: {
      object: {
        id: conversion.id,
        object: "checkout.session",
        mode: "subscription",
        payment_status: "no_payment_required",
        subscription: conversionSub.id,
        client_reference_id: user.id,
        metadata: conversionSub.metadata,
      },
    },
  });
  for (let i = 0; i < 2; i++)
    expect(
      (
        await mf.dispatchFetch(`${origin}/api/auth/stripe/webhook`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": `t=${conversionTime},v1=${createHmac("sha256", webhookSecret).update(`${conversionTime}.${conversionBody}`).digest("hex")}`,
          },
          body: conversionBody,
        })
      ).status,
    ).toBe(200);
  expect(await member(user.cookie)).toMatchObject({
    plan: "unlimited",
    giftEndsAt: null,
    subs: [
      {
        status: "trialing",
        trialEnd: new Date(conversionEnd * 1000).toISOString(),
        billingInterval: "year",
      },
    ],
  });
  // A delayed completion from this old session cannot settle a later attempt.
  await db
    .prepare(
      "INSERT INTO membership_checkout (userId,attemptId,plan,annual,expiresAt) VALUES (?,'newer-attempt','unlimited',1,?)",
    )
    .bind(user.id, Date.now() + 3600_000)
    .run();
  expect(
    (
      await mf.dispatchFetch(`${origin}/api/auth/stripe/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": `t=${conversionTime},v1=${createHmac("sha256", webhookSecret).update(`${conversionTime}.${conversionBody}`).digest("hex")}`,
        },
        body: conversionBody,
      })
    ).status,
  ).toBe(200);
  expect(
    await db
      .prepare("SELECT attemptId FROM membership_checkout WHERE userId=?")
      .bind(user.id)
      .first<{ attemptId: string }>(),
  ).toEqual({ attemptId: "newer-attempt" });
  await db
    .prepare("DELETE FROM membership_checkout WHERE userId=?")
    .bind(user.id)
    .run();
  expect(
    await db
      .prepare("SELECT id FROM membership_welcome WHERE userId=?")
      .bind(user.id)
      .first(),
  ).toBeNull();

  for (const interval of ["month", "year"] as const) {
    const paid = await login();
    const now = Math.floor(Date.now() / 1000);
    const end = now + (interval === "year" ? 230 : 17) * 86400;
    const id = `sub_reward_${paid.id}`;
    const rowId = randomUUID();
    const customer = `cus_reward_${paid.id}`;
    const itemDiscounts: string[] = [];
    const sub = {
      id,
      object: "subscription",
      customer,
      status: "active",
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      ended_at: null,
      trial_start: null,
      trial_end: null,
      billing_cycle_anchor: end,
      metadata: {
        subscriptionId: rowId,
        referenceId: paid.id,
        keepMe: "preserved",
      },
      discounts: [],
      collection_method: "charge_automatically",
      pause_collection: null,
      pending_update: null,
      schedule: null,
      pending_invoice_item_interval: null,
      latest_invoice: `in_${paid.id}`,
      items: {
        data: [
          {
            id: `si_${paid.id}`,
            quantity: 1,
            current_period_start: now - 86400,
            current_period_end: end,
            discounts: itemDiscounts,
            price: {
              id: `price_reward_${interval}`,
              lookup_key: `dotflowy_unlimited_${interval === "year" ? "annual" : "monthly"}`,
              billing_scheme: "per_unit",
              recurring: {
                interval,
                interval_count: 1,
                usage_type: "licensed",
              },
            },
          },
        ],
      },
    };
    await db
      .prepare("UPDATE user SET stripeCustomerId=? WHERE id=?")
      .bind(customer, paid.id)
      .run();
    await db
      .prepare(
        "INSERT INTO subscription (id,plan,referenceId,status,stripeCustomerId,stripeSubscriptionId) VALUES (?,'unlimited',?,'active',?,?)",
      )
      .bind(rowId, paid.id, customer, id)
      .run();
    stripeSubscriptions.set(id, JSON.stringify(sub));
    rewardInvoices.set(customer, [
      {
        id: sub.latest_invoice,
        status: "paid",
        amount_paid: 500,
        amount_remaining: 0,
        lines: {
          has_more: false,
          data: [
            {
              period: { start: now - 86400, end },
              parent: {
                subscription_item_details: {
                  proration: false,
                  subscription: id,
                  subscription_item: `si_${paid.id}`,
                },
              },
              pricing: { price_details: { price: `price_reward_${interval}` } },
            },
          ],
        },
      },
    ]);
    const paidReport = await report(paid.id);
    const settledInvoices = rewardInvoices.get(customer)!;
    const beforeDelivery = rewardUpdates.length;
    const discounted = structuredClone(sub);
    discounted.items.data[0]!.discounts = ["di_item_coupon"];
    stripeSubscriptions.set(id, JSON.stringify(discounted));
    const heldForDiscount = await grant(paidReport);
    expect(heldForDiscount.reward.state).toBe("review");
    expect(rewardUpdates.length).toBe(beforeDelivery);
    stripeSubscriptions.set(id, JSON.stringify(sub));
    rewardInvoices.set(customer, [...settledInvoices, { status: "open" }]);
    expect((await grant(paidReport, "retry")).reward.state).toBe("review");
    rewardInvoices.set(customer, settledInvoices);
    const nearRenewal = structuredClone(sub);
    nearRenewal.items.data[0]!.current_period_end = now + 3600;
    stripeSubscriptions.set(id, JSON.stringify(nearRenewal));
    expect((await grant(paidReport, "retry")).reward.state).toBe("review");
    stripeSubscriptions.set(id, JSON.stringify(sub));
    nextRewardRead = (requested) => {
      expect(requested).toBe(id);
      const renewed = structuredClone(sub);
      renewed.items.data[0]!.current_period_end = end + days;
      renewed.latest_invoice = "in_renewal_race";
      stripeSubscriptions.set(id, JSON.stringify(renewed));
    };
    expect((await grant(paidReport, "retry")).reward.state).toBe("review");
    expect(rewardUpdates.length).toBe(beforeDelivery);
    stripeSubscriptions.set(id, JSON.stringify(sub));
    loseRewardResponse = true;
    const lost = await request(admin.cookie, "/api/admin/pro-rewards", {
      reportId: paidReport,
      action: "retry",
      bug: `bug-${paidReport}`,
    });
    expect(lost.status).toBe(503);
    expect(
      await db
        .prepare("SELECT state FROM pro_reward WHERE reportId=?")
        .bind(paidReport)
        .first<{ state: string }>(),
    ).toEqual({ state: "pending" });
    expect((await grant(paidReport, "retry")).reward).toMatchObject({
      id: heldForDiscount.reward.id,
      state: "applied",
      startsAt: end * 1000,
      endsAt: (end + days) * 1000,
    });
    expect(rewardUpdates.filter((u) => u.id === id)).toHaveLength(1); // Retry observes success rather than adding 30 again.
    expect(
      rewardUpdates.find((u) => u.id === id)?.params.get("proration_behavior"),
    ).toBe("none");
    expect(rewardUpdates.find((u) => u.id === id)?.params.has("items")).toBe(
      false,
    );
    const current = JSON.parse(stripeSubscriptions.get(id)!);
    expect(current.items.data[0].price.recurring.interval).toBe(interval);
    expect(current.metadata.keepMe).toBe("preserved");
    const send = async (
      snapshot: typeof sub,
      type = "customer.subscription.updated",
    ) => {
      const time = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({
        id: `evt_${randomUUID()}`,
        object: "event",
        type,
        created: time,
        data: { object: snapshot },
      });
      return mf.dispatchFetch(`${origin}/api/auth/stripe/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": `t=${time},v1=${createHmac("sha256", webhookSecret).update(`${time}.${body}`).digest("hex")}`,
        },
        body,
      });
    };
    expect((await send(sub)).status).toBe(200); // Old snapshot cannot undo fresh Stripe state.
    expect((await send(sub)).status).toBe(200);
    expect(await member(paid.cookie)).toMatchObject({
      plan: "unlimited",
      subs: [
        {
          status: "trialing",
          trialEnd: new Date((end + days) * 1000).toISOString(),
          billingInterval: interval,
        },
      ],
    });
    expect(
      await db
        .prepare("SELECT id FROM membership_welcome WHERE userId=?")
        .bind(paid.id)
        .first(),
    ).toBeNull();
    const trialCode = await codeAction();
    const trialClaim = await request(paid.cookie, "/api/membership/redeem", {
      code: trialCode.code,
      consent: true,
    });
    expect(trialClaim.status).toBe(200);
    // SAFETY: this code response follows the existing paid subscription.
    const extendedTrial = (await trialClaim.json()) as typeof trialCode;
    expect(extendedTrial.reward.endsAt).toBe((end + 2 * days) * 1000);
    expect((await codeAction("retry", trialCode.reward.id)).reward.endsAt).toBe(
      extendedTrial.reward.endsAt,
    );
    // Cancellation racing the Stripe write is never undone or retried as a
    // fresh extension; the uncertain reward blocks later grants for review.
    const raceReport = await report(paid.id);
    nextRewardWrite = (s) => {
      s.cancel_at = end + 2 * days;
      s.cancel_at_period_end = true;
    };
    expect((await grant(raceReport)).reward.state).toBe("pending");
    const afterRace = rewardUpdates.length;
    expect((await grant(raceReport, "retry")).reward.state).toBe("pending");
    expect(rewardUpdates.length).toBe(afterRace);
    const racing = JSON.parse(stripeSubscriptions.get(id)!);
    expect(racing.cancel_at).toBe(end + 2 * days);
    expect(racing.cancel_at_period_end).toBe(true);
    // Model an operator resolving the external cancellation conflict, then
    // retry the SAME fixed target rather than awarding another 30 days.
    racing.cancel_at = null;
    racing.cancel_at_period_end = false;
    stripeSubscriptions.set(id, JSON.stringify(racing));
    expect((await grant(raceReport, "retry")).reward).toMatchObject({
      state: "applied",
      endsAt: (end + 3 * days) * 1000,
    });
    // Cancellation AFTER delivery remains canceled. A new reward is scheduled,
    // not a subscription mutation, including fixed cancel_at without the flag.
    let canceled = JSON.parse(stripeSubscriptions.get(id)!);
    canceled.cancel_at = end + 3 * days;
    stripeSubscriptions.set(id, JSON.stringify(canceled));
    let cancelReport = await report(paid.id);
    let count = rewardUpdates.length;
    const scheduled = await grant(cancelReport);
    expect(scheduled.reward.state).toBe("scheduled");
    expect(rewardUpdates.length).toBe(count);
    canceled.cancel_at = null;
    stripeSubscriptions.set(id, JSON.stringify(canceled));
    expect((await send(canceled)).status).toBe(200);
    expect((await grant(cancelReport, "retry")).reward).toMatchObject({
      state: "applied",
      endsAt: (end + 4 * days) * 1000,
    });
    expect(rewardUpdates.length).toBe(count + 1);
    canceled = JSON.parse(stripeSubscriptions.get(id)!);
    canceled.cancel_at = end + 4 * days;
    stripeSubscriptions.set(id, JSON.stringify(canceled));
    cancelReport = await report(paid.id);
    expect((await grant(cancelReport)).reward.state).toBe("scheduled");
    count = rewardUpdates.length;
    canceled.status = "canceled";
    canceled.ended_at = canceled.cancel_at - 3600;
    stripeSubscriptions.set(id, JSON.stringify(canceled));
    expect((await send(canceled, "customer.subscription.deleted")).status).toBe(
      200,
    );
    expect((await grant(cancelReport, "retry")).reward.state).toBe("review");
    expect(await member(paid.cookie)).toMatchObject({
      plan: "free",
      giftEndsAt: null,
    });
    expect(rewardUpdates.length).toBe(count);
    // A normal, separately approved cancellation reward still activates only
    // after settlement; a debt at cancellation cannot become a Free gift.
    canceled.status = "trialing";
    canceled.ended_at = null;
    stripeSubscriptions.set(id, JSON.stringify(canceled));
    cancelReport = await report(paid.id);
    expect((await grant(cancelReport)).reward.state).toBe("scheduled");
    canceled.status = "canceled";
    canceled.ended_at = canceled.cancel_at;
    stripeSubscriptions.set(id, JSON.stringify(canceled));
    rewardInvoices.set(customer, [...settledInvoices, { status: "open" }]);
    expect((await send(canceled, "customer.subscription.deleted")).status).toBe(
      400,
    );
    expect(await member(paid.cookie)).toMatchObject({
      plan: "free",
      giftEndsAt: null,
    });
    rewardInvoices.set(customer, settledInvoices);
    expect((await send(canceled, "customer.subscription.deleted")).status).toBe(
      200,
    );
    expect((await grant(cancelReport, "retry")).reward).toMatchObject({
      state: "applied",
      startsAt: canceled.ended_at * 1000,
      endsAt: (canceled.ended_at + days) * 1000,
    });
    expect(rewardUpdates.length).toBe(count);
    expect((await send(sub)).status).toBe(200); // Even a stale update after deletion stays canceled.
    expect(await member(paid.cookie)).toMatchObject({
      subs: [{ status: "canceled" }],
    });
    // A separate unresolved account never gets an app gift over a debt.
    const debt = await login();
    await db
      .prepare(
        "INSERT INTO subscription (id,plan,referenceId,status) VALUES (?,'unlimited',?,'past_due')",
      )
      .bind(randomUUID(), debt.id)
      .run();
    expect((await grant(await report(debt.id))).reward.state).toBe("review");
    expect(await member(debt.cookie)).toMatchObject({ plan: "free" });
    // An old Stripe customer with no current subscription can still owe money.
    await db
      .prepare("DELETE FROM subscription WHERE referenceId=?")
      .bind(debt.id)
      .run();
    const oldCustomer = `cus_old_${debt.id}`;
    await db
      .prepare("UPDATE user SET stripeCustomerId=? WHERE id=?")
      .bind(oldCustomer, debt.id)
      .run();
    rewardInvoices.set(oldCustomer, [{ status: "uncollectible" }]);
    const oldDebtReport = await report(debt.id);
    expect((await grant(oldDebtReport)).reward.state).toBe("review");
    expect(await member(debt.cookie)).toMatchObject({ plan: "free" });
    rewardInvoices.set(oldCustomer, []);
    expect((await grant(oldDebtReport, "retry")).reward.state).toBe("applied");
    expect(await member(debt.cookie)).toMatchObject({ plan: "unlimited" });
  }
  // Tied creation times must not duplicate or skip codes across history pages.
  const ids = Array.from({ length: 52 }, () => randomUUID());
  await db.batch(
    ids.map((id) =>
      db
        .prepare(`INSERT INTO pro_reward
    (id,bug,issuer,createdAt,reason,label,codeHash,claimBy,state)
    VALUES (?,?,?,1,'Pagination fixture','DF-fixture',?,9999999999999,'issued')`)
        .bind(id, `code:${id}`, admin.id, id),
    ),
  );
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await history(cursor);
    expect(page.codes.length).toBeLessThanOrEqual(50);
    seen.push(...page.codes.map((code) => code.id));
    cursor = page.next ?? undefined;
  } while (cursor);
  expect(new Set(seen).size).toBe(seen.length);
  expect(ids.every((id) => seen.includes(id))).toBe(true);
}, 30_000);

test("cardless trial setup is explicit, serialized, replayable and follows verified Stripe lifecycle without changing paid checkout", async () => {
  const db = await mf.getD1Database("DB");
  const userId = randomUUID();
  const password = "trial-fixture-password";
  await fixture("seed", { userId, password: await hashPassword(password) });
  const login = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email: `${userId}@capture.test`, password }),
    },
  );
  expect(login.status).toBe(200);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const localOrigin = (await mf.ready).origin;
  const request = (
    path: string,
    body?: Record<string, string | boolean>,
    origin = localOrigin,
  ) =>
    mf.dispatchFetch(`${localOrigin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  // SAFETY: the real projection is asserted throughout this workflow.
  const membership = async () =>
    (await request("/api/membership")).json() as Promise<{
      plan: string;
      trialEligible: boolean;
      welcome: unknown;
      subs: { status: string; trialEnd: string }[];
    }>;
  const path = "/api/membership/trial";
  expect(await membership()).toMatchObject({
    plan: "free",
    trialEligible: true,
  });
  await db
    .prepare("UPDATE user SET emailVerified = 0 WHERE id = ?")
    .bind(userId)
    .run();
  expect((await request(path, { consent: true })).status).toBe(409);
  await db
    .prepare("UPDATE user SET emailVerified = 1 WHERE id = ?")
    .bind(userId)
    .run();
  for (const [status, stripeId, trialEnd, eligible] of [
    ["active", null, null, false], // Comped users already have Pro.
    ["active", "sub_paid", null, false],
    ["past_due", "sub_unresolved", null, false],
    ["paused", "sub_paused", null, false],
    ["canceled", "sub_past_trial", Date.now() - 1000, false],
    ["canceled", "sub_ended_paid", null, true],
  ] as const) {
    await db
      .prepare(
        "INSERT INTO subscription (id, plan, referenceId, status, stripeSubscriptionId, trialEnd) VALUES ('eligibility_fixture', 'unlimited', ?, ?, ?, ?)",
      )
      .bind(userId, status, stripeId, trialEnd)
      .run();
    expect(await membership()).toHaveProperty("trialEligible", eligible);
    if (!eligible)
      expect((await request(path, { consent: true })).status).toBe(409);
    await db
      .prepare("DELETE FROM subscription WHERE id = 'eligibility_fixture'")
      .run();
  }
  const paidPurchase = () =>
    request(
      "/api/auth/subscription/upgrade",
      {
        plan: "unlimited",
        annual: false,
        disableRedirect: true,
        successUrl: "/settings?checkout=success",
        cancelUrl: "/settings?checkout=canceled",
      },
      "http://localhost",
    );
  // A live unused trial reservation excludes ordinary checkout as well as the
  // opposite direction below. Expired and consumed reservations do not.
  await db
    .prepare(
      "INSERT INTO pro_trial_checkout (userId,attemptId,createdAt,expiresAt) VALUES (?,?,?,?)",
    )
    .bind(userId, randomUUID(), Date.now(), Date.now() + 3600_000)
    .run();
  const beforePaid = trialCheckoutPosts;
  const blockedPaid = await paidPurchase();
  expect(blockedPaid.status, await blockedPaid.clone().text()).toBe(409);
  expect(trialCheckoutPosts).toBe(beforePaid);
  expect(
    await db
      .prepare("SELECT userId FROM membership_checkout WHERE userId=?")
      .bind(userId)
      .first(),
  ).toBeNull();
  await db
    .prepare("UPDATE pro_trial_checkout SET expiresAt=0 WHERE userId=?")
    .bind(userId)
    .run();
  // A normal paid purchase remains a paid purchase, never an implicit trial.
  const paid = await paidPurchase();
  expect(paid.status, await paid.clone().text()).toBe(200);
  await db
    .prepare(
      "UPDATE pro_trial_checkout SET expiresAt=?,usedAt=? WHERE userId=?",
    )
    .bind(Date.now() + 3600_000, Date.now(), userId)
    .run();
  const afterUsedTrial = await paidPurchase();
  expect(afterUsedTrial.status, await afterUsedTrial.clone().text()).toBe(200);
  await db
    .prepare("DELETE FROM pro_trial_checkout WHERE userId=?")
    .bind(userId)
    .run();
  const paidCheckout = [...trialCheckouts.values()].find(
    (entry) => entry.params.get("client_reference_id") === userId,
  );
  expect(paidCheckout).toBeDefined();
  expect(
    paidCheckout?.params.get("subscription_data[trial_period_days]"),
  ).toBeNull();
  expect(paidCheckout?.params.get("payment_method_collection")).toBeNull();
  // An abandoned paid checkout must expire before a separate trial can start.
  expect((await request(path, { consent: true })).status).toBe(409);
  await db
    .prepare("UPDATE membership_checkout SET expiresAt=0 WHERE userId=?")
    .bind(userId)
    .run();
  expect((await request(path, { consent: false })).status).toBe(400);
  expect(
    (await request(path, { consent: true }, "https://evil.test")).status,
  ).toBe(403);
  expect(
    (
      await mf.dispatchFetch(`http://localhost${path}`, {
        method: "POST",
        body: JSON.stringify({ consent: true }),
      })
    ).status,
  ).toBe(401);
  const before = trialCheckouts.size;
  const concurrent = await Promise.all([
    request(path, { consent: true }),
    request(path, { consent: true }),
  ]);
  expect(concurrent.some((response) => response.status === 200)).toBe(true);
  expect(
    concurrent.every(
      (response) => response.status === 200 || response.status === 409,
    ),
  ).toBe(true);
  expect(trialCheckouts.size).toBe(before + 1);
  const replay = await request(path, { consent: true });
  expect(replay.status, await replay.clone().text()).toBe(200);
  expect(await replay.json()).toMatchObject({
    url: "https://checkout.stripe.com/c/pay/fixture-trial",
  });
  const claim = await db
    .prepare(
      "SELECT attemptId, expiresAt FROM pro_trial_checkout WHERE userId = ?",
    )
    .bind(userId)
    .first<{ attemptId: string; expiresAt: number }>();
  const checkout = [...trialCheckouts.values()].find(
    (entry) =>
      entry.params.get("client_reference_id") === userId &&
      entry.params.has("subscription_data[trial_period_days]"),
  )!;
  expect(checkout.params.get("payment_method_collection")).toBe("if_required");
  expect(checkout.params.get("subscription_data[trial_period_days]")).toBe(
    "14",
  );
  expect(
    checkout.params.get(
      "subscription_data[trial_settings][end_behavior][missing_payment_method]",
    ),
  ).toBe("cancel");
  expect(checkout.params.get("expires_at")).toBe(
    String(Math.floor(claim!.expiresAt / 1000)),
  );
  expect(await membership()).toMatchObject({ plan: "free", welcome: null });
  // Simulate interruption after Stripe accepted setup but before URL persistence.
  await db
    .prepare(
      "UPDATE pro_trial_checkout SET url = NULL, leaseUntil = 0 WHERE userId = ?",
    )
    .bind(userId)
    .run();
  const posts = trialCheckoutPosts;
  expect((await request(path, { consent: true })).status).toBe(200);
  expect(trialCheckoutPosts).toBe(posts + 1);
  expect(trialCheckouts.size).toBe(before + 1);
  // An uncertain late setup must not mint an overlapping session or send an
  // expires_at below Stripe's 30-minute minimum. A known URL remains reusable.
  await db
    .prepare(
      "UPDATE pro_trial_checkout SET expiresAt = ?, url = NULL WHERE userId = ?",
    )
    .bind(Date.now() + 30 * 60_000, userId)
    .run();
  expect((await request(path, { consent: true })).status).toBe(409);
  expect(trialCheckoutPosts).toBe(posts + 1);
  await db
    .prepare("UPDATE pro_trial_checkout SET url = ? WHERE userId = ?")
    .bind(checkout.url, userId)
    .run();
  expect((await request(path, { consent: true })).status).toBe(200);
  await db
    .prepare("UPDATE pro_trial_checkout SET expiresAt = ? WHERE userId = ?")
    .bind(claim!.expiresAt, userId)
    .run();

  const now = Math.floor(Date.now() / 1000);
  const trialEnd = now + 14 * 86400;
  const stripeId = `sub_${randomUUID()}`;
  const rowId = checkout.params.get("metadata[subscriptionId]");
  const stripeSub = {
    id: stripeId,
    object: "subscription",
    customer: `cus_${userId}`,
    status: "trialing",
    trial_start: now,
    trial_end: trialEnd,
    cancel_at_period_end: false,
    metadata: {
      subscriptionId: rowId,
      referenceId: userId,
      userId,
      dotflowyTrial: claim!.attemptId,
    },
    items: {
      data: [
        {
          id: "si_trial",
          quantity: 1,
          current_period_start: now,
          current_period_end: trialEnd,
          price: {
            id: "price_trial_monthly",
            lookup_key: "dotflowy_unlimited_monthly",
            recurring: { interval: "month" },
          },
        },
      ],
    },
  };
  stripeSubscriptions.set(stripeId, JSON.stringify(stripeSub));
  const send = (
    type: string,
    object:
      | typeof stripeSub
      | typeof invoice
      | {
          id: string;
          object: string;
          mode: string;
          subscription: string;
          client_reference_id: string;
          payment_status: string;
          metadata: typeof stripeSub.metadata;
        },
  ) => {
    const body = JSON.stringify({
      id: `evt_${randomUUID()}`,
      object: "event",
      type,
      created: now,
      data: { object },
    });
    return mf.dispatchFetch("http://localhost/api/auth/stripe/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${now},v1=${createHmac("sha256", webhookSecret).update(`${now}.${body}`).digest("hex")}`,
      },
      body,
    });
  };
  const completed = await send("checkout.session.completed", {
    id: checkout.id,
    object: "checkout.session",
    mode: "subscription",
    subscription: stripeId,
    client_reference_id: userId,
    payment_status: "no_payment_required",
    metadata: stripeSub.metadata,
  });
  expect(completed.status, await completed.text()).toBe(200);
  expect((await send("customer.subscription.updated", stripeSub)).status).toBe(
    200,
  );
  expect(await membership()).toMatchObject({
    plan: "unlimited",
    trialEligible: false,
    welcome: null,
    subs: [
      { status: "trialing", trialEnd: new Date(trialEnd * 1000).toISOString() },
    ],
  });
  const key = await fixture<Key>("key", { userId, permission: "read" });
  const mcp = () =>
    mf.dispatchFetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key.key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_outline", arguments: {} },
      }),
    });
  expect(await (await mcp()).json()).toHaveProperty("result");
  expect((await request(path, { consent: true })).status).toBe(409);
  // Trial expiry removes access but retains outline ownership and history.
  expect(
    (
      await send("customer.subscription.deleted", {
        ...stripeSub,
        status: "canceled",
      })
    ).status,
  ).toBe(200);
  expect(await membership()).toMatchObject({
    plan: "free",
    trialEligible: false,
  });
  expect(await (await mcp()).json()).toHaveProperty("error.code", -32001);
  // The used marker survives canceled-subscription row cleanup.
  await db
    .prepare(
      "UPDATE subscription SET trialStart = NULL, trialEnd = NULL WHERE stripeSubscriptionId = ?",
    )
    .bind(stripeId)
    .run();
  expect((await request(path, { consent: true })).status).toBe(409);
  await db
    .prepare(
      "UPDATE subscription SET trialEnd = ? WHERE stripeSubscriptionId = ?",
    )
    .bind(trialEnd * 1000, stripeId)
    .run();
  // An actual paid conversion invoice, not a zero invoice or renewal, queues welcome.
  const invoice = {
    id: "in_trial",
    amount_paid: 0,
    billing_reason: "subscription_cycle",
    parent: {
      subscription_details: {
        subscription: stripeId,
        metadata: stripeSub.metadata,
      },
    },
    lines: { data: [{ period: { start: trialEnd } }] },
  };
  expect((await send("invoice.paid", invoice)).status).toBe(200);
  expect(
    await db
      .prepare("SELECT id FROM membership_welcome WHERE id = ?")
      .bind(stripeId)
      .first(),
  ).toBeNull();
  expect(
    (
      await send("invoice.paid", {
        ...invoice,
        amount_paid: 500,
        lines: { data: [{ period: { start: trialEnd + 31 * 86400 } }] },
      })
    ).status,
  ).toBe(200);
  expect(
    await db
      .prepare("SELECT id FROM membership_welcome WHERE id = ?")
      .bind(stripeId)
      .first(),
  ).toBeNull();
  expect(
    (
      await send("customer.subscription.updated", {
        ...stripeSub,
        status: "active",
      })
    ).status,
  ).toBe(200);
  expect(
    (await send("invoice.paid", { ...invoice, amount_paid: 500 })).status,
  ).toBe(200);
  expect(await membership()).toMatchObject({
    plan: "unlimited",
    welcome: { id: stripeId },
  });
  expect((await request(path, { consent: true })).status).toBe(409);
});

test("retained shards stay inert until authenticated account erasure, without affecting a neighbor", async () => {
  const email = `${randomUUID()}@capture.test`;
  const password = "disposable-test-password-1";
  const signup = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-up/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ name: "Deletion test", email, password }),
    },
  );
  expect(signup.status, await signup.clone().text()).toBe(200);
  const db = await mf.getD1Database("DB");
  const user = await db
    .prepare('SELECT id FROM "user" WHERE email=?')
    .bind(email)
    .first<{ id: string }>();
  expect(user).not.toBeNull();
  const userId = user!.id;
  await db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(userId)
    .run();
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email, password }),
    },
  );
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const neighbor = await account();
  const images = await mf.getR2Bucket("IMAGES");
  const endpoint = `${(await mf.ready).origin}/api/images`;
  const headers = {
    cookie,
    origin: (await mf.ready).origin,
    "x-dotflowy-expected-account": userId,
  };
  const png = await readFile("public/favicon-16.png");
  const upload = (
    body: Uint8Array,
    id: string | null,
    origin = headers.origin,
  ) =>
    mf.dispatchFetch(endpoint, {
      method: "POST",
      headers: {
        ...headers,
        origin,
        "content-type": "image/png",
        ...(id && { "x-dotflowy-upload-id": id }),
      },
      body,
    });
  expect((await upload(png, randomUUID(), "https://example.org")).status).toBe(
    403,
  );
  expect((await upload(png, null)).status).toBe(400);
  expect((await upload(png, "not-a-uuid")).status).toBe(400);
  expect((await upload(Buffer.from("<svg/>"), randomUUID())).status).toBe(415);
  const gifHeader = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00");
  expect((await upload(gifHeader, randomUUID())).status).toBe(415);
  const uploadId = randomUUID();
  const response = await upload(png, uploadId);
  expect(response.status).toBe(200);
  const { name, width, height } = Schema.decodeUnknownSync(
    Schema.Struct({
      name: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  )(await response.json());
  expect([width, height]).toEqual([16, 16]);
  const retry = await upload(png, uploadId);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ name });
  const changed = await readFile("public/favicon-32.png");
  expect((await upload(changed, uploadId)).status).toBe(409);
  const usage = await mf.dispatchFetch(endpoint, { headers });
  expect(
    (await mf.dispatchFetch(`${endpoint}/`, { headers: { cookie } })).status,
  ).toBe(412);
  expect(await usage.json()).toMatchObject({
    live: png.byteLength,
    retained: 0,
    limit: 250_000_000,
  });
  const url = `${endpoint}/${name}`;
  const privateFile = await mf.dispatchFetch(url, { headers });
  expect(privateFile.headers.get("cache-control")).toContain("no-store");
  expect(privateFile.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await privateFile.arrayBuffer())).toEqual(png);
  expect((await mf.dispatchFetch(url)).status).toBe(401);
  const other = await localSession();
  expect(
    (
      await mf.dispatchFetch(endpoint, {
        method: "POST",
        headers: {
          ...headers,
          cookie: other.cookie,
          "x-dotflowy-upload-id": randomUUID(),
        },
        body: png,
      })
    ).status,
  ).toBe(412);
  expect(
    (await mf.dispatchFetch(url, { headers: { cookie: other.cookie } })).status,
  ).toBe(404);
  expect((await images.list()).objects).toHaveLength(2);
  const receipt = (id: string) =>
    mf.dispatchFetch(`${endpoint}?attemptId=${id}`, { headers });
  expect(await (await receipt(uploadId)).json()).toEqual({
    name,
    width,
    height,
    warning: false,
  });
  const fileId = randomUUID();
  expect((await receipt(fileId)).status).toBe(404);
  const body = "<script>alert(1)</script>";
  const sendFile = (filename: string) =>
    mf.dispatchFetch(endpoint, {
      method: "POST",
      headers: {
        ...headers,
        "x-dotflowy-upload-id": fileId,
        "x-dotflowy-filename": filename,
      },
      body,
    });
  for (const invalid of ["a.exe", "a.html", "a.svg", "a.png", "%ZZ.pdf"])
    expect((await sendFile(invalid)).status).toBe(415);
  const filename = encodeURIComponent("Résumé.PDF");
  const uploaded = await (await sendFile(filename)).json();
  const file = Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }))(
    uploaded,
  ).name;
  expect(file).toEndWith(".pdf");
  expect(uploaded).toEqual({ name: file, warning: false });
  expect(await (await receipt(fileId)).json()).toEqual(uploaded);
  expect(await (await sendFile(filename)).json()).toEqual(uploaded);
  expect((await sendFile("different.txt")).status).toBe(409);
  const fileUrl = `${endpoint}/${file}`;
  expect(
    (await mf.dispatchFetch(fileUrl, { headers: { cookie } })).status,
  ).toBe(412);
  expect(
    (
      await mf.dispatchFetch(fileUrl, {
        headers: { ...headers, cookie: other.cookie },
      })
    ).status,
  ).toBe(412);
  const foreign = {
    cookie: other.cookie,
    "x-dotflowy-expected-account": other.userId,
  };
  for (const path of [fileUrl, `${endpoint}?attemptId=${fileId}`])
    expect((await mf.dispatchFetch(path, { headers: foreign })).status).toBe(
      404,
    );
  const attachment = await mf.dispatchFetch(fileUrl, { headers });
  expect(attachment.headers.get("content-type")).toBe(
    "application/octet-stream",
  );
  expect(attachment.headers.get("content-disposition")).toStartWith(
    "attachment;",
  );
  expect(attachment.headers.get("content-security-policy")).toContain(
    "sandbox",
  );
  expect(attachment.headers.get("x-content-type-options")).toBe("nosniff");
  expect(attachment.headers.get("cache-control")).toContain("no-store");
  expect(await attachment.text()).toBe(body);
  const reference = `[Résumé.PDF](files/${file} "${body.length}")`;
  await fixture("capture", {
    userId,
    attemptId: randomUUID(),
    date: "2026-11-07",
    text: `erase only this outline ![icon](images/${name}) ${reference}`,
  });
  const download = (query: string) =>
    mf.dispatchFetch(`${endpoint}/export.zip${query}`, { headers: { cookie } });
  expect((await download(`?expectedAccount=${neighbor.userId}`)).status).toBe(
    412,
  );
  expect((await download("")).status).toBe(412);
  const zip = await download(`?expectedAccount=${userId}`);
  expect(zip.status).toBe(200);
  expect(zip.headers.get("content-type")).toBe("application/zip");
  const files = await new Bun.Archive(await zip.arrayBuffer()).files();
  expect(await files.get("outline.md")?.text()).toContain(
    "erase only this outline",
  );
  expect(await files.get(`images/${name}`)?.bytes()).toEqual(
    new Uint8Array(png),
  );
  expect(await files.get(`files/${file}`)?.text()).toBe(body);
  expect(await files.get("outline.md")?.text()).toContain(reference);
  // Pad the PNG with a private ancillary chunk, keeping its pixels intact.
  const large = Buffer.alloc(25_000_001);
  const end = 25_000_000 - 12;
  const start = png.length - 12;
  large.set(png.subarray(0, start));
  large.writeUInt32BE(end - start - 12, start);
  large.write("dfAy", start + 4);
  large.writeUInt32BE(crc32(large.subarray(start + 4, end - 4)), end - 4);
  large.set(png.subarray(start), end);
  const photo = () =>
    mf.dispatchFetch(endpoint, {
      method: "POST",
      headers: {
        ...headers,
        "x-dotflowy-upload-id": randomUUID(),
        "x-dotflowy-filename": "Photo.HEIC",
      },
      body: large.subarray(0, 10_000_001),
    });
  expect((await photo()).status).toBe(413);
  expect(
    (await upload(large.subarray(0, 10_000_001), randomUUID())).status,
  ).toBe(413);
  const subscribe = (plan: string) =>
    db
      .prepare(
        "INSERT OR REPLACE INTO subscription (id, plan, referenceId, status) VALUES ('attachment-test', ?, ?, 'active')",
      )
      .bind(plan, userId)
      .run();
  await subscribe("unlimited");
  expect((await upload(large, randomUUID())).status).toBe(413);
  expect(
    await (await upload(large.subarray(0, 25_000_000), randomUUID())).json(),
  ).toMatchObject({ width: 16, height: 16 });
  await subscribe("founding");
  const { name: heic } = Schema.decodeUnknownSync(
    Schema.Struct({ name: Schema.String }),
  )(await (await photo()).json());
  expect(heic).toEndWith(".heic");
  expect(
    (await mf.dispatchFetch(`${endpoint}/${heic}`, { headers: { cookie } }))
      .status,
  ).toBe(412);
  const saved = await mf.dispatchFetch(`${endpoint}/${heic}`, { headers });
  expect(saved.headers.get("content-type")).toBe("application/octet-stream");
  expect(saved.headers.get("content-disposition")).toStartWith("attachment;");
  await saved.body?.cancel();
  expect(
    await (await mf.dispatchFetch(endpoint, { headers })).json(),
  ).toMatchObject({
    limit: 5_000_000_000,
    live: 35_000_001 + png.byteLength + body.length,
  });
  await db
    .prepare("DELETE FROM subscription WHERE id = 'attachment-test'")
    .run();
  await fixture("capture", {
    userId: neighbor.userId,
    attemptId: randomUUID(),
    date: "2026-11-07",
    text: "keep this outline",
  });
  const shard = await mf.unsafeGetDurableObjectStorage(
    "capture-test",
    "ShardDO",
    { name: userId },
  );
  const neighborShard = await mf.unsafeGetDurableObjectStorage(
    "capture-test",
    "ShardDO",
    { name: neighbor.userId },
  );
  for (const storage of [shard, neighborShard]) {
    await storage.exec("CREATE TABLE retained_test (value TEXT)");
    await storage.exec("INSERT INTO retained_test VALUES ('retain me')");
  }
  const namespace = await mf.getDurableObjectNamespace("SHARD");
  expect(
    (
      await namespace
        .get(namespace.idFromName(userId))
        .fetch("http://localhost/")
    ).status,
  ).toBe(404);
  await mf.unsafeEvictDurableObject("capture-test", "ShardDO", {
    name: userId,
  });
  expect(await shard.exec("SELECT value FROM retained_test")).toEqual([
    { value: "retain me" },
  ]);

  const now = Date.parse("2026-11-07T09:00:00Z");
  const bucket = await mf.getR2Bucket("BACKUPS");
  const backup = `backups/${userId}/2026-11-07.json`;
  const neighborBackup = `backups/${neighbor.userId}/2026-11-07.json`;
  const archive = `retired/backups/${userId}/2026-11-07.json`;
  for (const id of [userId, neighbor.userId]) {
    const result = await fixture<{ written: boolean }>("write-backup", {
      userId: id,
      now,
    });
    expect(result.written).toBe(true);
  }
  expect(await (await bucket.get(backup))?.text()).toContain(
    "erase only this outline",
  );
  await bucket.put(archive, "retained");

  const refused = await mf.dispatchFetch(
    "http://localhost/api/auth/delete-user",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie,
      },
      body: JSON.stringify({ password: "wrong password" }),
    },
  );
  expect(refused.status).not.toBe(200);
  expect(await bucket.head(backup)).not.toBeNull();
  expect(await shard.exec("SELECT value FROM retained_test")).toEqual([
    { value: "retain me" },
  ]);
  const deleted = await mf.dispatchFetch(
    "http://localhost/api/auth/delete-user",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie,
      },
      body: JSON.stringify({ password }),
    },
  );
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect((await images.list()).objects).toHaveLength(0);
  expect(
    await db.prepare('SELECT id FROM "user" WHERE id=?').bind(userId).first(),
  ).toBeNull();
  expect(
    await shard.exec(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='retained_test'",
    ),
  ).toEqual([]);
  const classic = await mf.unsafeGetDurableObjectStorage(
    "capture-test",
    "UserOutlineDO",
    { name: userId },
  );
  expect(
    await classic.exec(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('nodes','kv','changelog')",
    ),
  ).toEqual([]);
  expect(await bucket.head(backup)).toBeNull();
  expect(await bucket.head(neighborBackup)).not.toBeNull();
  expect(await (await bucket.get(archive))?.text()).toBe("retained");
  await mf.unsafeEvictDurableObject("capture-test", "UserOutlineDO", {
    name: userId,
  });
  // Model a sweep that read the D1 user set before deletion but reached
  // this outline after the deletion and an isolate restart.
  const stale = await fixture<{ written: boolean }>("write-backup", {
    userId,
    now,
  });
  expect(stale.written).toBe(false);
  expect(await bucket.head(backup)).toBeNull();
  // A restore can also arrive after deletion if the operator already
  // selected the account and downloaded the snapshot before the wipe.
  const restore = await mf.dispatchFetch(
    "http://localhost/fixture/restore-snapshot",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId }),
    },
  );
  expect(restore.status).toBe(500);
  expect(await neighborShard.exec("SELECT value FROM retained_test")).toEqual([
    { value: "retain me" },
  ]);
  expect(
    (
      await fixture<Inspection>("inspect", { userId: neighbor.userId })
    ).snapshot.nodes.some((node) => node.text === "keep this outline"),
  ).toBe(true);
});

test("persisted cutover receipts still prevent replacing a recovered outline", async () => {
  for (const marker of ["preserve_classic_receipt", "lunora_retired"]) {
    const { userId } = await account();
    await fixture("capture", {
      userId,
      attemptId: randomUUID(),
      date: "2026-11-07",
      text: "recovered content",
    });
    const before = (await fixture<Inspection>("inspect", { userId })).snapshot;
    const storage = await mf.unsafeGetDurableObjectStorage(
      "capture-test",
      "UserOutlineDO",
      { name: userId },
    );
    await storage.exec(
      "INSERT INTO meta (key,value) VALUES (?,?)",
      marker,
      "completed-cutover",
    );
    const response = await mf.dispatchFetch(
      "http://localhost/fixture/restore-snapshot",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId }),
      },
    );
    expect(response.status).toBe(500);
    expect(
      (await fixture<Inspection>("inspect", { userId })).snapshot.nodes,
    ).toEqual(before.nodes);
  }
});

async function localSession() {
  const userId = localTextUser;
  const password = localPassword;
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email: `${userId}@capture.test`, password }),
    },
  );
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const base = await mf.dispatchFetch("http://localhost/api/nodes", {
    headers: { cookie, "x-dotflowy-account": userId },
  });
  expect(base.status).toBe(200);
  expect(base.headers.get("cache-control")).toContain("no-store");
  const { timeline } = Schema.decodeUnknownSync(
    Schema.Struct({ timeline: Schema.String.check(Schema.isUUID()) }),
  )(await base.json());
  return { userId, cookie, timeline };
}

test("live writes require the supplied timeline even at the current cursor", async () => {
  const { userId, cookie, timeline } = await localSession();
  const snapshot = async () =>
    (await fixture<Inspection>("inspect", { userId })).snapshot;
  const send = async (
    epoch: string,
    method: string,
    body:
      | typeof NodesPostBody.Type
      | typeof NodesPatchBody.Type
      | typeof NodesDeleteBody.Type,
  ) => {
    const response = await mf.dispatchFetch("http://localhost/api/nodes", {
      method,
      headers: {
        cookie,
        origin: "http://localhost",
        "content-type": "application/json",
        "x-dotflowy-expected-account": userId,
        "x-dotflowy-timeline": epoch,
      },
      body: JSON.stringify(body),
    });
    return response.status;
  };
  const stale = randomUUID();
  const node = createNode({ id: randomUUID(), text: "original" });
  const create = { nodes: [node] };
  expect(await send(timeline, "POST", create)).toBe(200);
  const before = await snapshot();
  const batch: typeof NodesPostBody.Type = {
    ops: [{ op: "update", value: { ...node, text: "changed" } }],
    expectedSeq: before.seq,
  };
  const patch = { updates: [{ id: node.id, changes: { collapsed: true } }] };
  const remove = { ids: [node.id] };
  expect(await send(stale, "POST", batch)).toBe(409);
  expect(await send(stale, "PATCH", patch)).toBe(409);
  expect(await send(stale, "DELETE", remove)).toBe(409);
  expect(
    await send(stale, "POST", { nodes: [createNode({ id: randomUUID() })] }),
  ).toBe(409);
  expect(await send("invalid", "POST", batch)).toBe(400);
  expect(await snapshot()).toMatchObject({
    nodes: before.nodes,
    seq: before.seq,
  });
  expect(await send(timeline, "POST", batch)).toBe(200);
  expect(await send(timeline, "PATCH", patch)).toBe(200);
  expect((await snapshot()).nodes.find((n) => n.id === node.id)).toMatchObject({
    text: "changed",
    collapsed: true,
  });
  expect(await send(timeline, "DELETE", remove)).toBe(200);
  expect((await snapshot()).nodes).toEqual(
    before.nodes.filter((n) => n.id !== node.id),
  );
});

test("HTTP PATCH rejects an invalid batch without partial writes, then clears nullable fields without changing identity", async () => {
  const { userId, cookie, timeline } = await localSession();
  const capture = await fixture<CaptureResult>("capture", {
    userId,
    attemptId: randomUUID(),
    date: "2026-11-07",
    text: "Original content",
  });
  if ("error" in capture)
    throw new Error(`fixture capture failed: ${capture.error}`);
  const { nodeId } = capture.receipt;
  const patch = (
    updates: unknown[],
    receipt?: { id: string; since: number },
    account?: string,
    epoch = timeline,
  ) => {
    const headers: HeadersInit = {
      "content-type": "application/json",
      origin: "http://localhost",
      cookie,
    };
    if (account !== undefined) headers["x-dotflowy-account"] = account;
    return mf.dispatchFetch("http://localhost/api/nodes", {
      method: "PATCH",
      headers,
      body: JSON.stringify(
        account === undefined
          ? { updates, receipt }
          : { storedText: updates[0], receipt, timeline: epoch },
      ),
    });
  };
  const before = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const rejected = await patch([
    { id: nodeId, changes: { text: "Must not land" } },
    { id: nodeId, changes: { completed: "false" } },
  ]);
  expect(rejected.status).toBe(400);
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes,
  ).toEqual(before.nodes);
  const updated = await patch([
    {
      id: nodeId,
      changes: {
        text: "Updated content",
        kind: "paragraph",
        bookmarkedAt: 123,
      },
    },
  ]);
  expect(updated.status).toBe(200);
  const cleared = await patch([
    {
      id: nodeId,
      changes: {
        kind: null,
        bookmarkedAt: null,
        completed: false,
        id: "forged-id",
        origin: "forged-agent",
      },
    },
  ]);
  expect(cleared.status).toBe(200);
  const after = (await fixture<Inspection>("inspect", { userId })).snapshot
    .nodes;
  expect(after.find((node) => node.id === nodeId)).toMatchObject({
    text: "Updated content",
    kind: null,
    bookmarkedAt: null,
    completed: false,
    origin: null,
  });
  expect(after.some((node) => node.id === "forged-id")).toBe(false);

  // Lose the reply, then let a peer reverse either field before the retry.
  for (const peer of [{ text: "Updated content" }, { completed: false }]) {
    const start = (await fixture<Inspection>("inspect", { userId })).snapshot;
    const receipt = { id: randomUUID(), since: start.seq };
    const updates = [
      {
        id: nodeId,
        expectedText: "Updated content",
        changes: { text: "Edited", completed: true },
      },
    ];
    const original = await patch(updates, receipt);
    expect(original.status).toBe(200);
    expect((await patch([{ id: nodeId, changes: peer }])).status).toBe(200);
    const retry = await patch(updates, receipt);
    expect(await retry.json()).toEqual(await original.json());
    const saved = (await fixture<Inspection>("inspect", { userId })).snapshot;
    expect(saved.seq).toBe(start.seq + 2);
    expect(saved.nodes.find((n) => n.id === nodeId)).toMatchObject(peer);
  }

  // A different session cannot claim the receipt. A collapse while the
  // original user is away leaves the text safe to apply after sign-in.
  const start = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const pending = [
    {
      id: nodeId,
      expectedText: "Edited",
      changes: { text: "Resumed", updatedAt: 122 },
    },
  ];
  const pendingReceipt = { id: randomUUID(), since: start.seq };
  expect((await patch(pending, pendingReceipt, randomUUID())).status).toBe(412);
  expect(
    (await patch(pending, pendingReceipt, userId, randomUUID())).status,
  ).toBe(409);
  const refused = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(refused.seq).toBe(start.seq);
  expect(refused.nodes).toEqual(start.nodes);
  const connect = async (since = start.seq) => {
    const upgrade = await mf.dispatchFetch("http://localhost/api/sync", {
      headers: { cookie, origin: "http://localhost", upgrade: "websocket" },
    });
    expect(upgrade.status).toBe(101);
    const socket = upgrade.webSocket!;
    socket.accept();
    const receive = () =>
      new Promise<unknown>((resolve) =>
        socket.addEventListener(
          "message",
          (e) => resolve(JSON.parse(String(e.data))),
          { once: true },
        ),
      );
    const hello = receive();
    socket.send(
      JSON.stringify({
        type: "hello",
        since,
        numbered: true,
        clientId: "reader",
      }),
    );
    return { socket, receive, hello: await hello };
  };
  const online = await connect();
  expect(online.hello).toMatchObject({ type: "resume", timeline, changes: [] });
  const collapse = online.receive();
  expect(
    (await patch([{ id: nodeId, changes: { collapsed: true } }])).status,
  ).toBe(200);
  expect(await collapse).toMatchObject({ type: "change" });
  const live = online.receive();
  const applied = await patch(pending, pendingReceipt, userId);
  expect(applied.status).toBe(200);
  expect(await live).toMatchObject({
    type: "change",
    ops: [{ value: { id: nodeId, text: "Resumed" } }],
  });
  online.socket.close();
  const storage = await mf.unsafeGetDurableObjectStorage(
    "capture-test",
    "UserOutlineDO",
    { name: userId },
  );
  expect(
    await storage.exec(
      "SELECT seq FROM changelog WHERE ops LIKE '%Resumed%' OR ops LIKE '%Original content%'",
    ),
  ).toEqual([]);
  await mf.unsafeEvictDurableObject("capture-test", "UserOutlineDO", {
    name: userId,
  });
  const recent = await connect(start.seq + 1);
  expect(recent.hello).toMatchObject({
    type: "resume",
    seq: start.seq + 2,
    changes: [
      {
        seq: start.seq + 2,
        ops: [
          {
            op: "update",
            value: { id: nodeId, text: "Resumed", collapsed: true },
          },
        ],
      },
    ],
  });
  recent.socket.close();
  // The same bullet changed twice. Its current row cannot stand in for the first edit.
  const returning = await connect();
  expect(returning.hello).toMatchObject({
    type: "snapshot",
    timeline,
    seq: start.seq + 2,
    nodes: expect.arrayContaining([
      expect.objectContaining({ id: nodeId, text: "Resumed" }),
    ]),
  });
  returning.socket.close();
  const offline = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const restored = offline.nodes.find((node) => node.id === nodeId)!;
  expect(restored.text).toBe("Resumed");
  const queued = [
    {
      id: nodeId,
      expectedText: restored.text,
      changes: { text: "Offline", updatedAt: 123 },
    },
  ];
  const queuedReceipt = { id: randomUUID(), since: offline.seq };
  // The first legacy attempt finds no row. A peer restores the same ID before retry.
  await fixture("delete", { userId, nodeId });
  const missing = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const receipt = { id: randomUUID(), since: missing.seq };
  const updates = [{ id: nodeId, changes: { completed: true } }];
  const first = await patch(updates, receipt);
  expect(first.status).toBe(200);
  const batchId = randomUUID();
  const restore = () =>
    mf.dispatchFetch("http://localhost/api/nodes", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie,
      },
      body: JSON.stringify({
        ops: [{ op: "insert", value: restored }],
        clientId: userId,
        baseSeq: missing.seq + 1,
        batchId,
      }),
    });
  const original = await restore();
  expect(original.status).toBe(200);
  const ack = await original.json();
  expect(await (await restore()).json()).toEqual(ack);
  expect(await (await patch(updates, receipt)).json()).toEqual(
    await first.json(),
  );
  const saved = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(saved.nodes.find((node) => node.id === nodeId)?.completed).toBe(false);
  const replaced = await connect(offline.seq);
  expect(replaced.hello).toMatchObject({ type: "snapshot", seq: saved.seq });
  replaced.socket.close();
  expect(await (await patch(pending, pendingReceipt, userId)).json()).toEqual(
    await applied.json(),
  );
  // Same ID and text, but this edit was never accepted before deletion.
  expect((await patch(queued, queuedReceipt, userId)).status).toBe(409);
  const unchanged = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(unchanged.seq).toBe(saved.seq);
  expect(unchanged.nodes).toEqual(saved.nodes);
  await fixture("delete", { userId, nodeId });
  const deleted = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(await (await restore()).json()).toEqual(ack);
  const retried = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(retried.seq).toBe(deleted.seq);
  expect(retried.nodes).toEqual(deleted.nodes);

  // While away, the reader missed the deletion and a different writer's
  // replacement bullet plus an edit to its parent in the same commit.
  const parent = deleted.nodes.find((n) => n.id === restored.parentId)!;
  const inserted = { ...restored, id: randomUUID(), text: "New bullet" };
  const edited = { ...parent, text: "Edited parent" };
  const ops = [
    { op: "insert", value: inserted },
    { op: "update", value: edited },
  ];
  const mixed = await mf.dispatchFetch("http://localhost/api/nodes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      cookie,
    },
    body: JSON.stringify({ ops, clientId: "writer" }),
  });
  expect(mixed.status).toBe(200);
  const seq = deleted.seq + 1;
  const replay = await connect(saved.seq);
  replay.socket.close();
  expect(replay.hello).toMatchObject({
    type: "resume",
    seq,
    changes: [
      { seq: deleted.seq, ops: [{ op: "delete", key: nodeId }] },
      { seq, clientId: "writer", ops },
    ],
  });
  const log = await mf.unsafeGetDurableObjectStorage(
    "capture-test",
    "UserOutlineDO",
    { name: userId },
  );
  expect(
    await log.exec(
      "SELECT seq FROM changelog WHERE ops LIKE '%New bullet%' OR ops LIKE '%Edited parent%'",
    ),
  ).toEqual([]);
  await log.exec("DELETE FROM changelog WHERE seq = ?", deleted.seq);
  const gap = await connect(saved.seq);
  gap.socket.close();
  expect(gap.hello).toMatchObject({ type: "snapshot", seq });

  // Older membership-only frames could silently omit the parent edit.
  for (const evidence of [
    JSON.stringify([{ op: "insert", value: { id: inserted.id } }]),
    JSON.stringify([{ v: 2, op: "insert", value: { id: nodeId } }]),
    JSON.stringify([{ v: 2, op: "delete", key: inserted.id }]),
    JSON.stringify([{ v: 2, op: "delete", key: "x".repeat(128 * 1024) }]),
    JSON.stringify(
      Array.from({ length: 501 }, (_, i) => ({
        v: 2,
        op: "delete",
        key: String(i),
      })),
    ),
    "[]",
    "invalid",
  ]) {
    await log.exec("UPDATE changelog SET ops = ? WHERE seq = ?", evidence, seq);
    const fallback = await connect(deleted.seq);
    fallback.socket.close();
    expect(fallback.hello).toMatchObject({
      type: "snapshot",
      seq,
      nodes: expect.arrayContaining([expect.objectContaining(edited)]),
    });
  }
});

test("stored actions append against live siblings, preserve peer edits and reject replaced identities", async () => {
  const { userId, cookie, timeline } = await localSession();
  const snapshot = async () =>
    (await fixture<Inspection>("inspect", { userId })).snapshot;
  const post = (
    body: typeof NodesPostBody.Type | typeof StoredActionBody.Type,
    account?: string,
  ) => {
    const headers: HeadersInit = {
      cookie,
      origin: "http://localhost",
      "content-type": "application/json",
    };
    if (account) headers["x-dotflowy-account"] = account;
    return mf.dispatchFetch("http://localhost/api/nodes", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  };
  const intent = (
    since: number,
    storedAction: (typeof StoredActionBody.Type)["storedAction"],
  ) => ({
    timeline,
    clientId: "offline",
    receipt: { id: randomUUID(), since },
    storedAction,
  });
  const send = (body: typeof StoredActionBody.Type) => post(body, userId);
  const start = await snapshot();
  const parentId = randomUUID();
  const home = intent(start.seq, {
    kind: "create",
    nodeId: parentId,
    parentId: null,
    text: "",
  });
  expect((await post(home)).status).toBe(400);
  expect((await post(home, randomUUID())).status).toBe(412);
  expect((await send({ ...home, timeline: randomUUID() })).status).toBe(409);
  expect((await post({ ops: [] }, userId)).status).toBe(400);
  expect(await (await send(home)).json()).toEqual({ seq: start.seq + 1 });
  const parent = (await snapshot()).nodes.find((n) => n.id === parentId)!;
  const refresh = async (epoch: string) => {
    const response = await mf.dispatchFetch("http://localhost/api/nodes", {
      headers: {
        cookie,
        "x-dotflowy-account": userId,
        "x-dotflowy-since": String(start.seq),
        "x-dotflowy-timeline": epoch,
      },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  expect(await refresh(timeline)).toEqual({
    timeline,
    seq: start.seq + 1,
    changes: [
      {
        seq: start.seq + 1,
        clientId: "offline",
        createdBy: home.receipt.id,
        ops: [{ op: "insert", value: parent }],
      },
    ],
  });
  expect(await refresh(randomUUID())).toMatchObject({
    timeline,
    nodes: expect.arrayContaining([parent]),
  });
  expect(parent).toMatchObject({
    text: "",
    isTask: false,
    origin: null,
    parentId: null,
  });
  // These edits all started at the same offline cursor. Only the exact
  // creation, not a matching ID, can authorize attaching the child.
  const nested = intent(start.seq, {
    kind: "create",
    nodeId: randomUUID(),
    parentId,
    text: "Itinerary",
  });
  const dependsOn = (receiptId: string, id = randomUUID()) => ({
    ...nested,
    receipt: {
      ...nested.receipt,
      id,
      creates: [{ nodeId: parentId, receiptId }],
    },
  });
  expect((await send(nested)).status).toBe(409);
  expect((await send(dependsOn(randomUUID()))).status).toBe(409);
  const child = dependsOn(home.receipt.id);
  expect(await (await send(child)).json()).toEqual({ seq: start.seq + 2 });
  expect((await send(dependsOn(randomUUID(), child.receipt.id))).status).toBe(
    409,
  );
  const childId = child.storedAction.nodeId;
  const rename = (receiptId: string) =>
    mf.dispatchFetch("http://localhost/api/nodes", {
      method: "PATCH",
      headers: {
        cookie,
        origin: "http://localhost",
        "content-type": "application/json",
        "x-dotflowy-account": userId,
      },
      body: JSON.stringify({
        timeline,
        receipt: {
          id: randomUUID(),
          since: start.seq,
          creates: [{ nodeId: childId, receiptId }],
        },
        storedText: {
          id: childId,
          expectedText: "Itinerary",
          changes: { text: "Day one", updatedAt: 100 },
        },
      }),
    });
  expect((await rename(home.receipt.id)).status).toBe(409);
  expect((await rename(child.receipt.id)).status).toBe(200);
  const itinerary = (await snapshot()).nodes.find((n) => n.id === childId)!;
  expect(itinerary).toMatchObject({ parentId, text: "Day one" });
  expect(
    (
      await post({
        ops: [
          { op: "delete", key: childId },
          { op: "insert", value: itinerary },
        ],
      })
    ).status,
  ).toBe(200);
  expect((await rename(child.receipt.id)).status).toBe(409);
  expect((await post({ ops: [{ op: "delete", key: childId }] })).status).toBe(
    200,
  );
  const task = createNode({
    id: randomUUID(),
    isTask: true,
    text: "Camera",
    prevSiblingId: parentId,
  });
  const follower = createNode({
    id: randomUUID(),
    prevSiblingId: task.id,
    text: "Film rolls",
  });
  expect((await post({ nodes: [task, follower] })).status).toBe(200);
  const base = (await snapshot()).seq;
  const nodeId = randomUUID();
  const add = intent(base, {
    kind: "create",
    nodeId,
    parentId,
    text: "Ticket",
  });
  const move = intent(base, {
    kind: "move",
    nodeId: task.id,
    fromParentId: null,
    parentId,
  });
  const complete = intent(base, {
    kind: "complete",
    nodeId: task.id,
    expectedCompleted: false,
    completed: true,
  });
  const peer = createNode({ id: randomUUID(), parentId });
  const renamed = { ...task, text: "Camera + batteries" };
  expect((await post({ nodes: [renamed, peer] })).status).toBe(200);
  const [first, duplicate] = await Promise.all([
    send(add),
    send({ ...add, clientId: "second-tab" }),
  ]);
  expect(await first.json()).toEqual({ seq: base + 2 });
  expect(await duplicate.json()).toEqual({ seq: base + 2 });
  expect(await (await send(move)).json()).toEqual({ seq: base + 3 });
  expect(await (await send(complete)).json()).toEqual({ seq: base + 4 });
  const saved = await snapshot();
  assertSiblingChains(saved.nodes);
  expect(saved.nodes.find((n) => n.id === nodeId)).toMatchObject({
    text: "Ticket",
    parentId,
    prevSiblingId: peer.id,
  });
  expect(saved.nodes.find((n) => n.id === task.id)).toMatchObject({
    text: renamed.text,
    parentId,
    prevSiblingId: nodeId,
    completed: true,
  });
  expect(saved.nodes.find((n) => n.id === follower.id)?.prevSiblingId).toBe(
    parentId,
  );

  // Peer undoes the move and completion, then deletes the creation. Losing
  // every HTTP reply and restarting the DO must not undo that peer's work.
  expect(
    (
      await post({
        ops: [
          { op: "update", value: renamed },
          { op: "update", value: follower },
          { op: "delete", key: nodeId },
        ],
      })
    ).status,
  ).toBe(200);
  await mf.unsafeEvictDurableObject("capture-test", "UserOutlineDO", {
    name: userId,
  });
  expect(await (await send(add)).json()).toEqual({ seq: base + 2 });
  expect(await (await send(move)).json()).toEqual({ seq: base + 3 });
  expect(await (await send(complete)).json()).toEqual({ seq: base + 4 });
  expect(
    (
      await send({
        ...add,
        storedAction: { kind: "create", nodeId, parentId, text: "Different" },
      })
    ).status,
  ).toBe(409);
  const undone = await snapshot();
  expect(undone.seq).toBe(saved.seq + 1);
  expect(undone.nodes.some((n) => n.id === nodeId)).toBe(false);
  expect(undone.nodes.find((n) => n.id === task.id)).toEqual(renamed);
  assertSiblingChains(undone.nodes);

  const replace = (value: Node) =>
    post({
      ops: [
        { op: "delete", key: value.id },
        { op: "insert", value },
      ],
    });
  expect((await replace(parent)).status).toBe(200);
  expect((await send(intent(undone.seq, add.storedAction))).status).toBe(409);
  expect((await send(intent(undone.seq, move.storedAction))).status).toBe(409);
  expect((await replace(renamed)).status).toBe(200);
  expect((await send(intent(undone.seq, complete.storedAction))).status).toBe(
    409,
  );
  expect((await send(intent(undone.seq + 1, move.storedAction))).status).toBe(
    409,
  );
  expect(
    (
      await post({
        ops: [{ op: "update", value: { ...parent, locked: true } }],
      })
    ).status,
  ).toBe(200);
  const locked = await snapshot();
  expect(locked.seq).toBe(undone.seq + 3);
  expect((await send(intent(locked.seq, add.storedAction))).status).toBe(423);
  const storage = await mf.unsafeGetDurableObjectStorage(
    "capture-test",
    "UserOutlineDO",
    { name: userId },
  );
  await storage.exec("DELETE FROM changelog WHERE seq <= ?", base + 2);
  // No receipt and no continuous evidence: even an otherwise valid Home append must wait.
  const append = {
    kind: "create",
    nodeId,
    parentId: null,
    text: "Fresh",
  } as const;
  expect((await send(intent(base, append))).status).toBe(409);
  await storage.exec(
    `WITH RECURSIVE pad(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM pad WHERE n < ?)
    INSERT INTO nodes (id, parentId, prevSiblingId, text, createdAt, updatedAt)
    SELECT 'pad-' || n, ?, CASE WHEN n > 1 THEN 'pad-' || (n-1) END, '', 1, 1 FROM pad`,
    FREE_NODE_LIMIT - locked.nodes.length,
    follower.id,
  );
  const split = intent(locked.seq, {
    kind: "split",
    nodeId: randomUUID(),
    sourceId: follower.id,
    parentId: null,
    followerId: null,
    leftText: "Film ",
    text: "rolls",
  });
  try {
    const capped = await send(intent(locked.seq, append));
    expect(capped.status).toBe(403);
    expect(await capped.json()).toMatchObject({ error: "node_limit" });
    expect((await send(split)).status).toBe(403);
  } finally {
    await storage.exec("DELETE FROM nodes WHERE id GLOB 'pad-*'");
  }
  // A delayed delivery cannot resurrect either half after the user discards
  // the refused split. A deliberate new attempt has a new receipt.
  await mf.unsafeEvictDurableObject("capture-test", "UserOutlineDO", {
    name: userId,
  });
  expect((await send({ ...split, clientId: "second-tab" })).status).toBe(403);
  expect((await snapshot()).seq).toBe(locked.seq);
  const freshSplit = intent(locked.seq, split.storedAction);
  expect(await (await send(freshSplit)).json()).toEqual({
    seq: locked.seq + 1,
  });
  expect(await (await send(freshSplit)).json()).toEqual({
    seq: locked.seq + 1,
  });
  const afterSplit = await snapshot();
  assertSiblingChains(afterSplit.nodes);
  expect(afterSplit.nodes.find((n) => n.id === follower.id)?.text).toBe(
    "Film ",
  );
  expect(
    afterSplit.nodes.find((n) => n.id === split.storedAction.nodeId),
  ).toMatchObject({ prevSiblingId: follower.id, text: "rolls" });

  // A day is editable content, unlike the protected week that contains it.
  const daily = await fixture<CaptureResult>("capture", {
    userId,
    attemptId: randomUUID(),
    date: "2026-11-08",
    text: "Sunday",
  });
  if ("error" in daily) throw new Error(daily.error);
  const calendar = await snapshot();
  const day = calendar.nodes.find((n) => n.id === daily.receipt.dailyNoteId)!;
  expect(
    (await send(intent(calendar.seq, { ...append, parentId: day.parentId })))
      .status,
  ).toBe(409);
  expect(
    (await send(intent(calendar.seq, { ...append, parentId: day.id }))).status,
  ).toBe(200);

  const a = createNode({
    id: randomUUID(),
    parentId: day.id,
    prevSiblingId: nodeId,
  });
  const b = createNode({
    id: randomUUID(),
    parentId: day.id,
    prevSiblingId: a.id,
  });
  const c = createNode({
    id: randomUUID(),
    parentId: day.id,
    prevSiblingId: b.id,
  });
  const d = createNode({
    id: randomUUID(),
    parentId: day.id,
    prevSiblingId: c.id,
  });
  expect((await post({ nodes: [a, b, c, d] })).status).toBe(200);
  const reorder = {
    kind: "reorder",
    nodeId: b.id,
    parentId: day.id,
    fromPrevSiblingId: a.id,
    prevSiblingId: c.id,
  } as const;
  const before = (await snapshot()).seq;
  expect((await replace(a)).status).toBe(200);
  expect((await send(intent(before, reorder))).status).toBe(409);
  expect((await replace(c)).status).toBe(200);
  expect((await send(intent(before + 1, reorder))).status).toBe(409);
  const pending = intent(before + 2, reorder);
  expect((await post({ nodes: [{ ...d, text: "Peer rename" }] })).status).toBe(
    200,
  );
  expect(await (await send(pending)).json()).toEqual({ seq: before + 4 });
  expect(await (await send(pending)).json()).toEqual({ seq: before + 4 });
  expect((await send(intent(before + 2, reorder))).status).toBe(409);
  const reordered = await snapshot();
  expect(reordered.seq).toBe(before + 4);
  assertSiblingChains(reordered.nodes);
  expect(reordered.nodes.find((n) => n.id === c.id)?.prevSiblingId).toBe(a.id);
  expect(reordered.nodes.find((n) => n.id === b.id)?.prevSiblingId).toBe(c.id);
  expect(reordered.nodes.find((n) => n.id === d.id)).toMatchObject({
    prevSiblingId: b.id,
    text: "Peer rename",
  });
});

test("local version history pages one live bullet and restores only a reviewed, eligible image", async () => {
  const { cookie, userId, timeline } = await localSession();
  const other = await connectionAccount();
  const session = async (cookie: string) => {
    const response = await mf.dispatchFetch(
      "http://localhost/api/auth/get-session",
      {
        headers: { cookie, "x-dotflowy-account": userId },
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    return response.json();
  };
  expect(await session(cookie)).toMatchObject({
    user: { id: userId },
    recovery: true,
  });
  expect(await session(other.cookie)).not.toHaveProperty("recovery");
  expect(await session("")).toBeNull();
  const capture = await fixture<CaptureResult>("capture", {
    userId,
    attemptId: randomUUID(),
    date: "2028-01-11",
    text: "- start",
  });
  if ("error" in capture) throw new Error(capture.error);
  const { nodeId, dailyNoteId } = capture.receipt;
  const origin = "http://localhost";
  // dispatchFetch rewrites the host to Miniflare's local port. Use the
  // Worker binding to exercise rejection of a non-loopback request URL.
  const headers = {
    cookie,
    origin,
    "content-type": "application/json",
    "x-dotflowy-expected-account": userId,
  };
  const worker = await mf.getWorker("capture-test");
  const external = await worker.fetch(
    "https://example.test/api/version-history",
    {
      method: "POST",
      headers,
      body: JSON.stringify({ nodeId }),
    },
  );
  expect(external.status).toBe(404);
  expect(external.headers.get("cache-control")).toBe("private, no-store");
  const request = async (
    body:
      | typeof VersionHistoryBody.Type
      | (Omit<typeof RestoreVersionBody.Type, "side"> & {
          side: string;
          text?: string;
        }),
    status = 200,
    overrides: Record<string, string> = {},
  ) => {
    const path = "side" in body ? "/restore" : "";
    const response = await mf.dispatchFetch(
      `${origin}/api/version-history${path}`,
      {
        method: "POST",
        headers: { ...headers, ...overrides },
        body: JSON.stringify(body),
      },
    );
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    return response.json();
  };
  const read = async (cursor?: (typeof VersionHistoryBody.Type)["cursor"]) =>
    Schema.decodeUnknownSync(VersionHistoryPageSchema)(
      await request({ nodeId, cursor }),
    );
  const write = async (
    method: string,
    body:
      | typeof NodesPostBody.Type
      | typeof NodesPatchBody.Type
      | typeof NodesDeleteBody.Type
      | typeof KvUpsertBody.Type,
    path = "nodes",
  ) => {
    const response = await mf.dispatchFetch(`${origin}/api/${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
  };
  const patch = (id: string, changes: Partial<Node>) =>
    write("PATCH", { updates: [{ id, changes }] });
  await request({ nodeId }, 401, { cookie: "" });
  await request({ nodeId }, 412, { "x-dotflowy-expected-account": "" });
  await request({ nodeId }, 404, {
    cookie: other.cookie,
    "x-dotflowy-expected-account": other.userId,
  });
  await request({ nodeId }, 404, { authorization: "Bearer not-a-session" });
  await request({ nodeId }, 404, { origin: "https://example.test" });

  await write("PATCH", {
    updates: Array.from({ length: 25 }, (_, i) => ({
      id: nodeId,
      changes: { text: String(i + 1) },
    })),
  });
  const first = await read();
  expect(first).toMatchObject({ currentText: "25", timeline });
  if (!first.nextCursor) throw new Error("Expected an older history page");
  expect(first.nextCursor).toEqual({
    nodeId,
    timeline,
    seq: first.seq,
    opIndex: 0,
  });
  const second = await read(first.nextCursor);
  expect(second.nextCursor).toBeNull();
  expect([...first.revisions, ...second.revisions].map((r) => r.after)).toEqual(
    [...Array.from({ length: 25 }, (_, i) => String(25 - i)), "start"],
  );
  for (const wrong of [
    { timeline: randomUUID() },
    { nodeId: dailyNoteId },
    { opIndex: 99 },
  ]) {
    await request({ nodeId, cursor: { ...first.nextCursor, ...wrong } }, 409);
  }

  const review = {
    nodeId,
    timeline,
    expectedSeq: first.seq,
    seq: first.seq,
    opIndex: 8,
    side: "before",
  };
  await request(review, 412, { cookie: other.cookie });
  await request({ ...review, side: "text" }, 400);
  await request({ ...review, timeline: randomUUID() }, 409);
  await patch(dailyNoteId, { locked: true });
  await request(review, 409);
  await request({ ...review, expectedSeq: first.seq + 1 }, 423);
  await patch(dailyNoteId, { locked: false });
  const fresh = { ...review, expectedSeq: first.seq + 2 };
  expect(await request({ ...fresh, text: "not the chosen image" })).toEqual({
    seq: first.seq + 3,
  });
  await request(fresh, 409);
  const restored = await read();
  expect(restored.currentText).toBe("8");
  expect(restored.revisions[0]).toMatchObject({
    channel: "history-restore",
    before: "25",
    after: "8",
  });

  await patch(nodeId, { text: "||private||" });
  await request({ nodeId }, 404);
  await patch(nodeId, { mirrorOf: dailyNoteId, text: "hidden mirror" });
  await request({ nodeId }, 404);
  await patch(nodeId, { mirrorOf: null, text: "visible" });
  const visible = await read();
  expect(JSON.stringify(await request({ nodeId }))).not.toMatch(
    /private|hidden mirror/,
  );
  for (const seq of [restored.seq + 1, restored.seq + 2]) {
    await request(
      { ...review, expectedSeq: visible.seq, seq, opIndex: 0, side: "after" },
      404,
    );
  }
  await write("DELETE", { ids: [nodeId] });
  await request({ nodeId }, 404);
  await write("POST", {
    nodes: [
      createNode({ id: nodeId, text: "second life", parentId: dailyNoteId }),
    ],
  });
  // Hiding and revealing the same words isn't a new text version.
  await patch(nodeId, { isTask: true });
  await patch(nodeId, { isTask: false });
  const reborn = await read();
  expect(reborn.nextCursor).toBeNull();
  expect(reborn.revisions.map((r) => [r.before, r.after])).toEqual([
    [null, "second life"],
  ]);
  await request({ ...review, expectedSeq: reborn.seq }, 409);
  await request({ nodeId, cursor: first.nextCursor }, 409);

  // Identical account and client metadata do not prove the same session.
  const peer = await localSession();
  await patch(nodeId, { text: "r" });
  await patch(nodeId, { text: "re" });
  const peerWrite = await mf.dispatchFetch(`${origin}/api/nodes`, {
    method: "PATCH",
    headers: { ...headers, cookie: peer.cookie },
    body: JSON.stringify({
      updates: [{ id: nodeId, changes: { text: "peer" } }],
    }),
  });
  expect(peerWrite.status).toBe(200);
  await patch(nodeId, { text: "renamed" });
  const renamed = await read();
  expect(renamed.revisions.map((r) => [r.after, r.typingStart])).toEqual([
    ["renamed", reborn.seq + 4],
    ["peer", reborn.seq + 3],
    ["re", reborn.seq + 1],
    ["r", reborn.seq + 1],
    ["second life", undefined],
  ]);

  // A newly protected scaffold has no outline seq bump. Restore must recheck
  // daily-index even with an otherwise perfectly current review.
  await write(
    "POST",
    { rows: [{ key: "2032", value: { key: "2032", nodeId } }] },
    "kv?collection=daily-index",
  );
  await request({ nodeId }, 404);
  await request(
    { ...review, expectedSeq: renamed.seq, seq: renamed.seq, opIndex: 0 },
    404,
  );
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  expect(snapshot.seq).toBe(renamed.seq);
  expect(snapshot.nodes.find((n) => n.id === nodeId)?.text).toBe("renamed");
});

test("feedback widget config requires the pinned real session, not email, admin status or a claimed identity", async () => {
  const password = "disposable-feedback-password";
  const cookies: string[] = [];
  for (const userId of ["feedback-owner", "feedback-other"]) {
    await fixture("seed", { userId, password: await hashPassword(password) });
    const signin = await mf.dispatchFetch(
      "http://localhost/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({ email: `${userId}@capture.test`, password }),
      },
    );
    expect(signin.status).toBe(200);
    cookies.push(
      signin.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; "),
    );
  }
  const request = (cookie = "", method = "GET") =>
    mf.dispatchFetch(
      "http://localhost/api/feedback-widget?userId=feedback-owner",
      {
        method,
        headers: {
          cookie,
          "x-user-id": "feedback-owner",
          origin: "http://localhost",
        },
      },
    );
  for (const cookie of ["", "better-auth.session_token=forged", cookies[1]]) {
    const denied = await request(cookie);
    expect(denied.status).toBe(404);
    expect(denied.headers.get("cache-control")).toBe("private, no-store");
    expect(await denied.json()).toEqual({ error: "not found" });
  }
  const allowed = await request(cookies[0]);
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get("cache-control")).toBe("private, no-store");
  expect(await allowed.json()).toEqual({
    userId: "feedback-owner",
    clientId: "client_TestReview",
  });
  const wrongMethod = await request(cookies[0], "POST");
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.headers.get("allow")).toBe("GET");
  const signedOut = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-out",
    {
      method: "POST",
      headers: {
        cookie: cookies[0],
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: "{}",
    },
  );
  expect(signedOut.status).toBe(200);
  expect((await request(cookies[0])).status).toBe(404);
});

test("free-account HTTP capture honors explicit date and has decisive idempotency", async () => {
  const { userId, key } = await account();
  const attemptId = randomUUID();
  const payload = { attemptId, date: "2024-02-29", text: "same attempt" };
  const [left, right] = await Promise.all([
    api("/api/capture", key, payload),
    api("/api/capture", key, payload),
  ]);
  expect([left.response.status, right.response.status]).toEqual([200, 200]);
  expect(new Set([left.body!.nodeId, right.body!.nodeId]).size).toBe(1);
  expect([left.body!.replayed, right.body!.replayed].sort()).toEqual([
    false,
    true,
  ]);

  const fresh = await api("/api/capture", key, {
    ...payload,
    attemptId: randomUUID(),
  });
  expect(fresh.response.status).toBe(200);
  expect(fresh.body!.nodeId).not.toBe(left.body!.nodeId);
  const conflict = await api("/api/capture", key, {
    ...payload,
    text: "changed",
  });
  expect(conflict.response.status).toBe(409);

  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  expect(
    snapshot.nodes.filter((node) => node.text === "same attempt"),
  ).toHaveLength(2);
  const daily = snapshot.kv.filter((row) => row.collection === "daily-index");
  expect(daily.filter((row) => row.key === "2024-02-29")).toHaveLength(1);
  expect(daily.map((row) => row.key).sort()).toEqual([
    "2024",
    "2024-02",
    "2024-02-29",
    "container",
    "week:2024-02-26",
  ]);
});

test("Markdown capture creates typed nodes atomically and replays the whole forest", async () => {
  const { userId, key } = await account();
  const payload = {
    attemptId: randomUUID(),
    date: "2024-02-29",
    text: "- [ ] fumadocs - demo components with controls for #yvp\n  - [X] **Reviewed**\n- [ ] Document dissonance with standup #yvp\n# Notes\nKeep [authored](https://example.com) and #tags\n```\n- [ ] literal\n```",
  };
  const saved = await api("/api/capture", key, payload);
  expect(saved.response.status).toBe(200);
  const replay = await api("/api/capture", key, payload);
  expect(replay.body).toEqual({ ...saved.body, replayed: true });
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  const first = snapshot.nodes.find((node) => node.id === saved.body!.nodeId)!;
  expect(first).toMatchObject({
    text: "fumadocs - demo components with controls for #yvp",
    parentId: saved.body!.dailyNoteId,
    isTask: true,
    completed: false,
    kind: null,
    origin: null,
  });
  expect(
    snapshot.nodes.filter((node) => node.parentId === first.id),
  ).toMatchObject([
    { text: "**Reviewed**", isTask: true, completed: true, kind: null },
  ]);
  const roots = snapshot.nodes.filter(
    (node) => node.parentId === saved.body!.dailyNoteId,
  );
  expect(roots).toMatchObject([
    { id: first.id },
    {
      text: "Document dissonance with standup #yvp",
      isTask: true,
      completed: false,
      prevSiblingId: first.id,
    },
    { text: "Notes", isTask: false, kind: null },
  ]);
  expect(
    snapshot.nodes.filter((node) => node.parentId === roots[2]!.id),
  ).toMatchObject([
    {
      text: "Keep [authored](https://example.com) and #tags",
      kind: "paragraph",
    },
    { text: "```", kind: null },
    { text: "- [ ] literal", isTask: false, completed: false, kind: null },
    { text: "```", kind: null },
  ]);
  expect(snapshot.nodes).toHaveLength(13);
  assertSiblingChains(snapshot.nodes);
});

test("Markdown capture enriches later roots and children but skips literal and authored labels", async () => {
  const { userId, key } = await account();
  const prefix = `https://fixture.unfurl.test/${randomUUID()}`;
  const payload = {
    attemptId: randomUUID(),
    date: "2026-11-09",
    text: `- Notes\n  - [ ] Read ${prefix}/child\n- Later ${prefix}/later\n\`\`\`\n${prefix}/literal\n\`\`\`\n[Authored](${prefix}/authored)\nAfter ${prefix}/after`,
  };
  const saved = await api("/api/capture", key, payload);
  expect(saved.response.status).toBe(200);
  let texts: string[] = [];
  const deadline = performance.now() + 3_000;
  do {
    const { snapshot } = await fixture<Inspection>("inspect", { userId });
    texts = snapshot.nodes.map((node) => node.text);
    if (texts.includes(`After [Ordinary page](${prefix}/after)`)) break;
  } while (performance.now() < deadline);
  expect(texts).toContain(`Read [Ordinary page](${prefix}/child)`);
  expect(texts).toContain(`Later [Ordinary page](${prefix}/later)`);
  expect(texts).toContain(`After [Ordinary page](${prefix}/after)`);
  expect(texts).toContain(`${prefix}/literal`);
  expect(texts).toContain(`[Authored](${prefix}/authored)`);
  expect(outboundUrls.filter((url) => url.startsWith(prefix))).toEqual([
    `${prefix}/child`,
    `${prefix}/later`,
    `${prefix}/after`,
  ]);
  expect((await api("/api/capture", key, payload)).body!.replayed).toBe(true);
});

test("concurrent distinct captures make one scaffold and a valid sibling chain", async () => {
  const { userId, key } = await account();
  const requests = Array.from({ length: 8 }, (_, index) =>
    api("/api/capture", key, {
      attemptId: randomUUID(),
      date: "2026-10-03",
      text: `capture ${index}`,
    }),
  );
  const results = await Promise.all(requests);
  expect(results.every(({ response }) => response.status === 200)).toBe(true);
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  expect(
    snapshot.nodes.filter((node) => node.text.startsWith("capture ")),
  ).toHaveLength(8);
  expect(
    snapshot.kv.filter((row) => row.collection === "daily-index"),
  ).toHaveLength(5);
  assertSiblingChains(snapshot.nodes);
});

test("replay after user edit or deletion preserves that state", async () => {
  const { userId, key } = await account();
  const editedAttempt = randomUUID();
  const deletedAttempt = randomUUID();
  const first = await api("/api/capture", key, {
    attemptId: editedAttempt,
    date: "2026-09-01",
    text: "edit me",
  });
  const second = await api("/api/capture", key, {
    attemptId: deletedAttempt,
    date: "2026-09-01",
    text: "delete me",
  });
  await fixture("edit", {
    userId,
    nodeId: first.body!.nodeId,
    updatedText: "user edit",
  });
  await fixture("delete", { userId, nodeId: second.body!.nodeId });
  expect(
    (
      await api("/api/capture", key, {
        attemptId: editedAttempt,
        date: "2026-09-01",
        text: "edit me",
      })
    ).body!.replayed,
  ).toBe(true);
  expect(
    (
      await api("/api/capture", key, {
        attemptId: deletedAttempt,
        date: "2026-09-01",
        text: "delete me",
      })
    ).body!.replayed,
  ).toBe(true);
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  expect(
    snapshot.nodes.find((node) => node.id === first.body!.nodeId)?.text,
  ).toBe("user edit");
  expect(snapshot.nodes.some((node) => node.id === second.body!.nodeId)).toBe(
    false,
  );
});

test("quota refusal rolls back receipt and all scaffold rows", async () => {
  const userId = randomUUID();
  await fixture("seed", { userId });
  const attemptId = randomUUID();
  const refused = await fixture<CaptureResult>("capture", {
    userId,
    attemptId,
    date: "2026-08-12",
    text: "- [x] first\n  - [ ] nested\n- last",
    limit: 7,
  });
  expect(refused).toEqual({ error: "node_limit" });
  let inspection = await fixture<Inspection>("inspect", { userId });
  expect(inspection.snapshot.nodes).toEqual([]);
  expect(inspection.snapshot.kv).toEqual([]);
  const retry = await fixture<{
    receipt: { nodeId: string };
    replayed: boolean;
  }>("capture", {
    userId,
    attemptId,
    date: "2026-08-12",
    text: "- [x] first\n  - [ ] nested\n- last",
    limit: 8,
  });
  expect(retry.replayed).toBe(false);
  inspection = await fixture<Inspection>("inspect", { userId });
  expect(
    inspection.snapshot.nodes.some((node) => node.id === retry.receipt.nodeId),
  ).toBe(true);
  expect(inspection.snapshot.nodes).toHaveLength(8);
});

test("title upgrade only changes the untouched captured node", async () => {
  const userId = randomUUID();
  await fixture("seed", { userId });
  const untouched = randomUUID();
  const edited = randomUUID();
  const deleted = randomUUID();
  const a = await fixture<{ receipt: { nodeId: string } }>("capture", {
    userId,
    attemptId: untouched,
    date: "2026-07-01",
    text: "raw",
  });
  const b = await fixture<{ receipt: { nodeId: string } }>("capture", {
    userId,
    attemptId: edited,
    date: "2026-07-01",
    text: "raw edit",
  });
  const c = await fixture<{ receipt: { nodeId: string } }>("capture", {
    userId,
    attemptId: deleted,
    date: "2026-07-01",
    text: "raw delete",
  });
  await fixture("edit", {
    userId,
    nodeId: b.receipt.nodeId,
    updatedText: "mine",
  });
  await fixture("delete", { userId, nodeId: c.receipt.nodeId });
  expect(
    await fixture<{ upgraded: boolean }>("upgrade", {
      userId,
      attemptId: untouched,
      expected: "raw",
      updatedText: "title",
    }),
  ).toEqual({ upgraded: true });
  expect(
    await fixture<{ upgraded: boolean }>("upgrade", {
      userId,
      attemptId: edited,
      expected: "raw edit",
      updatedText: "bad",
    }),
  ).toEqual({ upgraded: false });
  expect(
    await fixture<{ upgraded: boolean }>("upgrade", {
      userId,
      attemptId: deleted,
      expected: "raw delete",
      updatedText: "bad",
    }),
  ).toEqual({ upgraded: false });
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  expect(
    snapshot.nodes.find((node) => node.id === a.receipt.nodeId)?.text,
  ).toBe("title");
  expect(
    snapshot.nodes.find((node) => node.id === b.receipt.nodeId)?.text,
  ).toBe("mine");
});

test("generic link upgrade compares current text atomically and never recreates deleted nodes", async () => {
  const userId = randomUUID();
  await fixture("seed", { userId });
  const created = await fixture<{ receipt: { nodeId: string } }>("capture", {
    userId,
    attemptId: randomUUID(),
    date: "2026-10-08",
    text: "Read https://first.test",
  });
  const nodeId = created.receipt.nodeId;
  expect(
    await fixture<{ upgraded: boolean }>("upgrade-link", {
      userId,
      nodeId,
      expected: "Read https://first.test",
      updatedText: "Read [First](https://first.test)",
    }),
  ).toEqual({ upgraded: true });
  await fixture("edit", { userId, nodeId, updatedText: "My custom text" });
  expect(
    await fixture<{ upgraded: boolean }>("upgrade-link", {
      userId,
      nodeId,
      expected: "Read [First](https://first.test)",
      updatedText: "Late result",
    }),
  ).toEqual({ upgraded: false });
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  expect(snapshot.nodes.find((node) => node.id === nodeId)?.text).toBe(
    "My custom text",
  );
  await fixture("edit", {
    userId,
    nodeId,
    updatedText: "https://example.com/",
    kind: "embed",
  });
  expect(
    await fixture<{ upgraded: boolean }>("upgrade-link", {
      userId,
      nodeId,
      expected: "https://example.com/",
      updatedText: "[Title](https://example.com/)",
    }),
  ).toEqual({ upgraded: false });
  await fixture("delete", { userId, nodeId });
  expect(
    await fixture<{ upgraded: boolean }>("upgrade-link", {
      userId,
      nodeId,
      expected: "My custom text",
      updatedText: "Resurrection",
    }),
  ).toEqual({ upgraded: false });
  const after = await fixture<Inspection>("inspect", { userId });
  expect(after.snapshot.nodes.some((node) => node.id === nodeId)).toBe(false);
});

test("unfurl rejects X directly and on redirect hops, while ordinary pages still unfurl", async () => {
  outboundUrls.length = 0;
  for (const target of [
    "https://x.com/jack/status/20",
    "https://twitter.com/jack/status/20",
    "https://mobile.twitter.com/jack/status/20",
  ]) {
    expect(
      await fixture<{ title: string | null }>("unfurl", {
        userId: "unfurl",
        text: target,
      }),
    ).toEqual({ title: null });
    expect(outboundUrls).toEqual([]);
    const redirect = `https://fixture.unfurl.test/?redirect=${encodeURIComponent(target)}`;
    expect(
      await fixture<{ title: string | null }>("unfurl", {
        userId: "unfurl",
        text: redirect,
      }),
    ).toEqual({ title: null });
    expect(outboundUrls).toEqual([redirect]);
    outboundUrls.length = 0;
  }
  expect(
    await fixture<{ title: string | null }>("unfurl", {
      userId: "unfurl",
      text: "https://fixture.unfurl.test/ordinary",
    }),
  ).toEqual({ title: "Ordinary page" });
  expect(outboundUrls).toEqual(["https://fixture.unfurl.test/ordinary"]);
});

test("Jira issue links use public ticket metadata or keep their original label", async () => {
  const ticket = (id: number) =>
    fixture<{ title: string | null }>("unfurl", {
      userId: "unfurl",
      text: `https://fixture.unfurl.test/browse/DEMO-${id}`,
    });
  expect(await ticket(1)).toEqual({ title: "DEMO-1 Fix search" });
  expect(await ticket(2)).toEqual({ title: null });
  expect(await ticket(3)).toEqual({ title: "DEMO-3 Fix search" });
  for (const path of [
    "/boards/1?selectedIssue=DEMO-1",
    "/boards/1/backlog?selectedIssue=DEMO-1",
    "/issues/?jql=key%3DDEMO-1",
  ]) {
    expect(
      await fixture("unfurl", {
        userId: "unfurl",
        text: `https://fixture.unfurl.test${path}`,
      }),
    ).toEqual({ title: "DEMO-1 Fix search" });
  }
});

test("a failed lookup never returns a previous paste's title", async () => {
  const text = "https://fixture.unfurl.test/failed-refresh";
  const lookup = () => fixture("unfurl", { userId: "unfurl", text });
  outboundUrls.length = 0;
  expect(await lookup()).toEqual({ title: "Ordinary page" });
  expect(await lookup()).toEqual({ title: null });
  expect(outboundUrls).toEqual([text, text]);
});

test("neither overlapping lookup can supply a later paste's title", async () => {
  const page = "https://fixture.unfurl.test/overlapping-refresh";
  const { cookie, userId } = await localSession();
  const lookup = async (refresh: boolean) => {
    const query = new URLSearchParams({ url: page });
    if (refresh) query.set("refresh", "1");
    const response = await mf.dispatchFetch(
      `http://localhost/api/unfurl?${query}`,
      {
        headers: { cookie, "x-dotflowy-account": userId },
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    return response.json();
  };
  outboundUrls.length = 0;
  const older = lookup(true);
  await firstRefresh.promise;
  try {
    expect(await lookup(true)).toEqual({ title: "New" });
  } finally {
    releaseRefresh.resolve();
  }
  expect(await older).toEqual({ title: "Old" });
  expect(await lookup(false)).toEqual({ title: "Current" });
  expect(outboundUrls).toEqual([page, page, page]);
});

test.skipIf(!process.env.LIVE_EMBEDS)(
  "live official oEmbed responses return provider descriptors",
  async () => {
    const urls = [
      ["youtube", "https://www.youtube.com/watch?v=M7lc1UVf-VE&t=90"],
      ["vimeo", "https://vimeo.com/22439234"],
      ["spotify", "https://open.spotify.com/episode/7makk4oTQel546B0PZlDM5"],
    ] as const;
    for (const [provider, url] of urls) {
      const response = await fixture<{ embed: EmbedDescriptor | null }>(
        "embed",
        {
          userId: "live-smoke",
          text: url,
        },
      );
      expect(response.embed, provider).not.toBeNull();
      expect(response.embed?.provider).toBe(provider);
      if (provider === "youtube")
        expect(response.embed?.src).toContain("start=90");
    }
  },
  120000,
);

test("key storage, expiry boundary, revocation, tenant isolation, and password version fail closed", async () => {
  const first = await account();
  // Retained dfc_ secrets still authenticate alongside newly issued dfk_ keys.
  first.key = first.key.replace("dfk_", "dfc_");
  const db = await mf.getD1Database("DB");
  await db
    .prepare("UPDATE capture_key SET hash=? WHERE id=?")
    .bind(await captureDigest(first.key), first.entry.id)
    .run();
  const second = await account();
  const exact = 2_000_000_000_000;
  const expiring = await fixture<Key>("key", {
    userId: first.userId,
    expiresAt: exact,
  });
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId: first.userId,
      authorization: `Bearer ${expiring.key}`,
      now: exact - 1,
    }),
  ).toEqual({ authenticated: true });
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId: first.userId,
      authorization: `Bearer ${expiring.key}`,
      now: exact,
    }),
  ).toEqual({ authenticated: false });
  const inspection = await fixture<Inspection>("inspect", {
    userId: first.userId,
  });
  expect(JSON.stringify(inspection.keys)).not.toContain(first.key);
  expect(inspection.keys[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
  const listed = await fixture<{ keys: unknown[] }>("manage", {
    userId: first.userId,
    manageMethod: "GET",
  });
  expect(JSON.stringify(listed)).not.toContain(first.key);

  await fixture("manage", {
    userId: second.userId,
    manageMethod: "DELETE",
    manageBody: { id: first.entry.id },
  });
  expect(
    (
      await api("/api/capture", first.key, {
        attemptId: randomUUID(),
        date: "2026-01-01",
        text: "still valid",
      })
    ).response.status,
  ).toBe(200);
  await fixture("manage", {
    userId: first.userId,
    manageMethod: "DELETE",
    manageBody: { id: first.entry.id },
  });
  expect(
    (
      await api("/api/capture", first.key, {
        attemptId: randomUUID(),
        date: "2026-01-01",
        text: "revoked",
      })
    ).response.status,
  ).toBe(401);
  await fixture("manage", {
    userId: second.userId,
    manageMethod: "DELETE",
    manageBody: {},
  });
  expect(
    (
      await api("/api/capture", second.key, {
        attemptId: randomUUID(),
        date: "2026-01-01",
        text: "revoked all",
      })
    ).response.status,
  ).toBe(401);

  const replacement = await fixture<Key>("key", { userId: first.userId });
  await fixture("password", { userId: first.userId, password: "password-v2" });
  expect(
    (
      await api("/api/capture", replacement.key, {
        attemptId: randomUUID(),
        date: "2026-01-01",
        text: "stale key",
      })
    ).response.status,
  ).toBe(401);
});

async function connectionAccount() {
  const userId = randomUUID();
  const password = "disposable-stream-test-password";
  await fixture("seed", { userId, password: await hashPassword(password) });
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email: `${userId}@capture.test`, password }),
    },
  );
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  async function manage(
    method: string,
    body?: Partial<typeof ApiKeyCreateBody.Type> & { id?: string },
  ) {
    return mf.dispatchFetch("http://localhost/api/keys", {
      method,
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  return { userId, cookie, password, manage };
}

test.each(["sign-out", "delete-user"])(
  "%s only acts on the account reviewed before device cleanup",
  async (action) => {
    const { userId, cookie, password } = await connectionAccount();
    // Even a password valid for the new cookie must not authorize deletion.
    const submit = (expected: string) =>
      mf.dispatchFetch(`http://localhost/api/auth/${action}`, {
        method: "POST",
        headers: {
          cookie,
          origin: "http://localhost",
          "content-type": "application/json",
          "x-dotflowy-expected-account": expected,
        },
        body: JSON.stringify(action === "delete-user" ? { password } : {}),
      });
    const session = () =>
      mf.dispatchFetch("http://localhost/api/account-capabilities", {
        headers: { cookie },
      });
    const refused = await submit(localTextUser);
    expect(refused.status).toBe(412);
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect((await session()).status).toBe(200);
    expect((await submit(userId)).status).toBe(200);
    expect((await session()).status).toBe(401);
    const db = await mf.getD1Database("DB");
    const user = await db
      .prepare('SELECT id FROM "user" WHERE id=?')
      .bind(userId)
      .first();
    expect(user).toEqual(action === "delete-user" ? null : { id: userId });
  },
);

test("only an unenrolled recovery read gives a definitive refusal, not a replay", async () => {
  const { userId, cookie } = await connectionAccount();
  const recovery = (method: string, account = userId) =>
    mf.dispatchFetch("http://localhost/api/nodes", {
      method,
      headers: {
        cookie,
        origin: "http://localhost",
        "content-type": "application/json",
        "x-dotflowy-account": account,
      },
    });
  expect((await recovery("GET", localTextUser)).status).toBe(412);
  expect((await recovery("PATCH")).status).toBe(503);
  expect((await recovery("POST")).status).toBe(503);
  expect((await recovery("GET")).status).toBe(403);
});

test("ordinary node requests bind to the reviewed account even after a cookie switch", async () => {
  const { userId, cookie } = await connectionAccount();
  const snapshot = async (id: string) =>
    (await fixture<Inspection>("inspect", { userId: id })).snapshot;
  const reviewed = await snapshot(localTextUser);
  const before = await snapshot(userId);
  const value = createNode({ id: randomUUID(), text: "private draft" });
  const send = (
    expected: string,
    method: string,
    body?:
      | typeof NodesPostBody.Type
      | typeof NodesPatchBody.Type
      | typeof NodesDeleteBody.Type,
  ) =>
    mf.dispatchFetch("http://localhost/api/nodes", {
      method,
      headers: {
        cookie,
        origin: "http://localhost",
        "content-type": "application/json",
        "x-dotflowy-expected-account": expected,
      },
      body: JSON.stringify(body),
    });
  const batch: typeof NodesPostBody.Type = {
    ops: [{ op: "insert", value }],
    expectedSeq: before.seq,
  };
  expect((await send(localTextUser, "POST", batch)).status).toBe(412);
  expect((await snapshot(userId)).nodes).toEqual(before.nodes);
  // Ordinary drafts don't require enrollment in local editing.
  expect(await (await send(userId, "POST", batch)).json()).toEqual({
    seq: before.seq + 1,
  });
  const patch = { updates: [{ id: value.id, changes: { text: "private" } }] };
  expect((await send(localTextUser, "PATCH", patch)).status).toBe(412);
  expect(
    (await send(localTextUser, "DELETE", { ids: [value.id] })).status,
  ).toBe(412);
  expect((await send(localTextUser, "GET")).status).toBe(412);
  const sync = (expected: string) =>
    mf.dispatchFetch(`http://localhost/api/sync?expectedAccount=${expected}`, {
      headers: { cookie, origin: "http://localhost", upgrade: "websocket" },
    });
  expect((await sync(localTextUser)).status).toBe(412);
  const connected = await sync(userId);
  expect(connected.status).toBe(101);
  connected.webSocket!.accept();
  connected.webSocket!.close();
  expect((await snapshot(userId)).nodes).toContainEqual(value);
  expect((await snapshot(localTextUser)).nodes).toEqual(reviewed.nodes);
});

test("Voicenotes imports summaries and Main Points once per creation without enriching links", async () => {
  const { userId, manage } = await connectionAccount();
  const config: typeof ApiKeyCreateBody.Type = {
    name: "Voicenotes",
    captureConnection: { source: "voicenotes", timeZone: "Pacific/Kiritimati" },
  };
  expect((await manage("POST", config)).status).toBe(403);
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "INSERT INTO subscription (id, plan, referenceId, status) VALUES (?, 'unlimited', ?, 'trialing')",
    )
    .bind(randomUUID(), userId)
    .run();
  const created = await manage("POST", config);
  expect(created.status).toBe(201);
  // SAFETY: public key issuance contract, exercised by authenticated requests below.
  const { key, entry } = (await created.json()) as Key;
  const data = {
    id: 12345678,
    title: "Lake\nweekend",
    type: "summary",
    content: "- Food\n  - [x] Pack lunch\n- https://example.org/voice-private",
  };
  const event = { event: "creation.summary", timestamp: "2000-01-01", data };
  async function send(
    body: {
      event: string;
      timestamp: string;
      data: Omit<typeof data, "id" | "content"> & {
        id: number | string;
        content: string | readonly string[];
      };
    },
    token = key,
  ) {
    const response = await mf.dispatchFetch(
      `http://localhost/api/integrations/voicenotes?token=${token}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return response.status;
  }
  expect(await send(event, (await account()).key)).toBe(401);
  expect(
    (
      await mf.dispatchFetch("http://localhost/api/capture", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
      })
    ).status,
  ).toBe(401);
  expect(await send({ ...event, event: "recording.created" })).toBe(400);
  for (const change of [
    { transcript: "private" },
    { content: " " },
    { type: "todo" },
    { id: "" },
    { id: 0 },
    { id: 1.5 },
    { id: Number.MAX_SAFE_INTEGER + 1 },
  ])
    expect(await send({ ...event, data: { ...data, ...change } })).toBe(400);
  expect(await send(event)).toBe(204);
  expect(await send({ ...event, data: { ...data, id: "12345678" } })).toBe(204);
  expect(await send({ ...event, data: { ...data, content: "Changed" } })).toBe(
    409,
  );
  const { nodes } = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const roots = nodes.filter((n) => n.origin === "Voicenotes");
  expect(roots.map((n) => n.text)).toEqual(["Lake weekend"]);
  const food = nodes.find((n) => n.text === "Food");
  expect(food?.parentId).toBe(roots[0]!.id);
  expect(nodes.find((n) => n.text === "Pack lunch")).toMatchObject({
    parentId: food!.id,
    isTask: false,
    completed: false,
  });
  expect(outboundUrls).not.toContain("https://example.org/voice-private");
  const replacement = await manage("PATCH", { id: entry.id });
  expect(replacement.status).toBe(200);
  // SAFETY: Rotation has the same key response contract as issuance.
  const rotated = (await replacement.json()) as Key;
  expect(await send(event)).toBe(401);
  expect(await send(event, rotated.key)).toBe(204);
  const points = {
    ...event,
    event: "creation.points",
    data: {
      ...data,
      type: "points",
      id: 12345679,
      content: [
        "Meet at nine",
        "1. Pack lunch",
        "https://example.org/private-point",
      ],
    },
  };
  for (const change of [
    { type: "summary" },
    { transcript: "private" },
    { content: "Not a list" },
    { content: [] },
    { content: ["OK", " "] },
    { content: ["x".repeat(6000), "y".repeat(4001)] },
  ])
    expect(
      await send(
        { ...points, data: { ...points.data, ...change } },
        rotated.key,
      ),
    ).toBe(400);
  expect(await send({ ...points, event: event.event }, rotated.key)).toBe(400);
  expect(await send(points, rotated.key)).toBe(204);
  expect(await send(points, rotated.key)).toBe(204);
  const saved = (await fixture<Inspection>("inspect", { userId })).snapshot
    .nodes;
  const pointRoot = saved.find(
    (n) => n.origin === "Voicenotes" && n.id !== roots[0]!.id,
  );
  expect(pointRoot?.text).toBe("Lake weekend");
  const children = saved.filter((n) => n.parentId === pointRoot!.id);
  expect(children).toHaveLength(3);
  let previous: string | null = null;
  for (const text of points.data.content) {
    const point = children.find((n) => n.text === text);
    expect(point).toMatchObject({
      prevSiblingId: previous,
      isTask: false,
      origin: null,
    });
    previous = point!.id;
  }
  expect(outboundUrls).not.toContain("https://example.org/private-point");
  expect(
    await send({ ...event, data: { ...data, id: "regenerated" } }, rotated.key),
  ).toBe(204);
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes.filter(
      (n) => n.origin === "Voicenotes",
    ),
  ).toHaveLength(3);
  await db
    .prepare(
      "UPDATE subscription SET status = 'canceled' WHERE referenceId = ?",
    )
    .bind(userId)
    .run();
  expect(await send(event, rotated.key)).toBe(403);
  expect((await manage("PATCH", { id: entry.id })).status).toBe(403);
  await manage("DELETE", { id: entry.id });
  expect(await send(event, rotated.key)).toBe(401);
});

test("Stream captures stay account-bound, replay safely across days and rotation, and stop on revocation", async () => {
  const { userId, manage } = await connectionAccount();
  const config: typeof ApiKeyCreateBody.Type = {
    name: "Sandbar Stream",
    captureConnection: {
      source: "sandbar-stream",
      timeZone: "Pacific/Kiritimati",
    },
  };
  expect((await manage("POST", config)).status).toBe(403);
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "INSERT INTO subscription (id, plan, referenceId, status) VALUES (?, 'unlimited', ?, 'trialing')",
    )
    .bind(randomUUID(), userId)
    .run();
  expect(
    (await manage("POST", { ...config, permission: "write" })).status,
  ).toBe(400);
  expect(
    (
      await manage("POST", {
        ...config,
        captureConnection: {
          source: "sandbar-stream",
          timeZone: "not a timezone",
        },
      })
    ).status,
  ).toBe(400);
  const created = await manage("POST", config);
  expect(created.status).toBe(201);
  // SAFETY: These are the public issuance and receipt contracts asserted below.
  const first = (await created.json()) as {
    key: string;
    entry: CaptureKeyEntry;
  };
  expect(first.entry.permission).toBe("capture");
  expect(first.entry.lastCaptureAt).toBeNull();
  const path = `/api/integrations/sandbar-stream/${first.entry.id}`;
  async function send(
    token: string,
    body: {
      text?: string;
      interaction_id?: string;
      userId?: string;
      date?: string;
    },
    target = path,
  ) {
    const response = await mf.dispatchFetch(`http://localhost${target}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    // SAFETY: The production capture route returns receipt fields on success;
    // failing deliveries below assert only their HTTP status.
    return {
      status: response.status,
      body: (await response.json()) as CaptureReceipt & { replayed: boolean },
    };
  }
  const payload = {
    text: "Remember to buy apples",
    interaction_id: "opaque source id, not necessarily a UUID",
  };
  const neighbor = await account();
  expect((await send(neighbor.key, payload)).status).toBe(401);
  expect((await send(first.key, payload, `${path}-wrong`)).status).toBe(401);
  expect((await send("", payload)).status).toBe(401);
  expect((await send(first.key, { text: payload.text })).status).toBe(400);
  expect(
    (await send(first.key, { ...payload, interaction_id: " " })).status,
  ).toBe(400);
  expect((await send(first.key, { ...payload, text: " " })).status).toBe(400);
  expect(
    (await send(first.key, { ...payload, text: "a".repeat(10_001) })).status,
  ).toBe(400);
  const accepted = await send(first.key, {
    ...payload,
    userId: neighbor.userId,
    date: "2001-01-01",
  });
  expect(accepted.status).toBe(200);
  expect(accepted.body.replayed).toBe(false);
  expect(accepted.body.date).toBe(
    new Date(Date.now() + 14 * 3600_000).toISOString().slice(0, 10),
  );
  expect(
    (await fixture<Inspection>("inspect", { userId: neighbor.userId })).snapshot
      .nodes,
  ).toHaveLength(0);
  // Simulate the receiver choosing a different calendar day on the next delivery.
  await db
    .prepare(
      "UPDATE capture_key SET captureTimeZone = 'Pacific/Honolulu' WHERE id = ?",
    )
    .bind(first.entry.id)
    .run();
  const replay = await send(first.key, payload);
  expect(replay.status).toBe(200);
  expect(replay.body).toEqual({ ...accepted.body, replayed: true });
  expect(
    (await send(first.key, { ...payload, text: "Changed in Stream" })).status,
  ).toBe(409);
  await fixture("edit", {
    userId,
    nodeId: accepted.body.nodeId,
    updatedText: "Edited in Dotflowy",
  });
  expect((await send(first.key, payload)).body.replayed).toBe(true);
  let outline = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(
    outline.nodes.find((node) => node.id === accepted.body.nodeId)?.text,
  ).toBe("Edited in Dotflowy");
  // Stream captures are externally sent, not AI-created.
  expect(
    outline.nodes.find((node) => node.id === accepted.body.nodeId)?.origin,
  ).toBe("Sandbar Stream");
  // Only a key minted by Shortcut setup is attributed at /api/capture; a
  // generic key sends the same request, so its capture stays unlabeled.
  const shortcutKey = await manage("POST", {
    name: "iPhone",
    captureConnection: { source: "apple-shortcut" },
  });
  expect(shortcutKey.status).toBe(201);
  const plainKey = await manage("POST", { name: "Script" });
  expect(plainKey.status).toBe(201);
  const captured: Record<string, string | null | undefined> = {};
  for (const [label, created] of [
    ["shortcut", shortcutKey],
    ["plain", plainKey],
  ] as const) {
    // SAFETY: The public issuance contract asserted throughout this test.
    const issued = (await created.json()) as {
      key: string;
      entry: CaptureKeyEntry;
    };
    const saved = await api("/api/capture", issued.key, {
      attemptId: randomUUID(),
      date: "2026-01-02",
      text: `${label} capture`,
    });
    expect(saved.response.status).toBe(200);
    captured[label] = (
      await fixture<Inspection>("inspect", { userId })
    ).snapshot.nodes.find((node) => node.id === saved.body!.nodeId)?.origin;
  }
  expect(captured).toEqual({ shortcut: "Apple Shortcut", plain: null });
  const rotated = await manage("PATCH", { id: first.entry.id, expiry: "90d" });
  expect(rotated.status).toBe(200);
  // SAFETY: The public rotation response has the same issuance contract.
  const replacement = (await rotated.json()) as {
    key: string;
    entry: CaptureKeyEntry;
  };
  expect(replacement.entry.id).toBe(first.entry.id);
  expect(replacement.entry.captureSource).toBe("sandbar-stream");
  expect((await send(first.key, payload)).status).toBe(401);
  expect((await send(replacement.key, payload)).body).toEqual({
    ...accepted.body,
    replayed: true,
  });
  const listing = await manage("GET");
  // SAFETY: GET /api/keys returns metadata only, checked for secret absence below.
  const listed = (await listing.json()) as { keys: CaptureKeyEntry[] };
  expect(JSON.stringify(listed)).not.toContain(replacement.key);
  expect(
    listed.keys.find((key) => key.id === first.entry.id)?.lastCaptureAt,
  ).toBeGreaterThan(0);
  await fixture("delete", { userId, nodeId: accepted.body.nodeId });
  expect((await send(replacement.key, payload)).body.replayed).toBe(true);
  outline = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(outline.nodes.some((node) => node.id === accepted.body.nodeId)).toBe(
    false,
  );
  const fresh = await send(replacement.key, {
    ...payload,
    interaction_id: "new interaction",
  });
  expect(fresh.status).toBe(200);
  expect(fresh.body.replayed).toBe(false);
  await db
    .prepare("UPDATE subscription SET status='past_due' WHERE referenceId=?")
    .bind(userId)
    .run();
  expect(
    (await send(replacement.key, { ...payload, interaction_id: "unpaid" }))
      .status,
  ).toBe(403);
  expect((await send(replacement.key, payload)).status).toBe(403);
  expect(
    (await manage("PATCH", { id: first.entry.id, expiry: "90d" })).status,
  ).toBe(403);
  expect((await manage("GET")).status).toBe(200);
  await db
    .prepare(
      "UPDATE subscription SET plan='founding', status='active' WHERE referenceId=?",
    )
    .bind(userId)
    .run();
  const resumed = await send(replacement.key, {
    ...payload,
    interaction_id: "unpaid",
  });
  expect(resumed.status).toBe(200);
  expect(resumed.body.replayed).toBe(false);
  await db
    .prepare("DELETE FROM subscription WHERE referenceId=?")
    .bind(userId)
    .run();
  expect((await manage("DELETE", { id: first.entry.id })).status).toBe(200);
  expect(
    (
      await send(replacement.key, {
        ...payload,
        interaction_id: "after disconnect",
      })
    ).status,
  ).toBe(401);
  outline = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(
    outline.nodes.find((node) => node.id === fresh.body.nodeId)?.text,
  ).toBe(payload.text);
});

test("real password change and reset revoke keys; sign-out does not", async () => {
  const email = `${randomUUID()}@capture.test`;
  const password = "disposable-test-password-1";
  type AuthBody = {
    name?: string;
    email?: string;
    password?: string;
    currentPassword?: string;
    newPassword?: string;
    redirectTo?: string;
    token?: string;
  };
  const auth = (path: string, body: AuthBody, cookie?: string) => {
    const headers = new Headers({
      "content-type": "application/json",
      origin: "http://localhost",
    });
    if (cookie) headers.set("cookie", cookie);
    return mf.dispatchFetch(`http://localhost/api/auth/${path}`, {
      method: "POST",
      headers: Object.fromEntries(headers),
      body: JSON.stringify(body),
    });
  };
  const signup = await auth("sign-up/email", {
    name: "Capture test",
    email,
    password,
  });
  expect(signup.status, await signup.clone().text()).toBe(200);
  const db = await mf.getD1Database("DB");
  const user = await db
    .prepare('SELECT id FROM "user" WHERE email=?')
    .bind(email)
    .first<{ id: string }>();
  expect(user).not.toBeNull();
  const userId = user!.id;
  await db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(userId)
    .run();
  const signin = await auth("sign-in/email", { email, password });
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const beforeCreation = Date.now();
  const created = await mf.dispatchFetch("http://localhost/api/keys", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      cookie,
    },
    // Omitting expiry exercises the canonical route's secure default.
    body: JSON.stringify({ name: "Read-only automation", permission: "read" }),
  });
  expect(created.status).toBe(201);
  // SAFETY: The real creation handler returns the key contract verified below.
  let first = (await created.json()) as Key & { entry: CaptureKeyEntry };
  expect(first.entry.permission).toBe("read");
  expect(first.entry.expiresAt).toBeGreaterThanOrEqual(
    beforeCreation + 30 * 86400000,
  );
  expect(first.entry.expiresAt).toBeLessThanOrEqual(Date.now() + 30 * 86400000);
  const handshake = await mf.dispatchFetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${first.key}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    }),
  });
  expect(handshake.status).toBe(200);
  expect(await handshake.text()).toContain("protocolVersion");
  type RotationRequest = { id: string; expiry?: string; permission?: string };
  const rotate = (
    body: RotationRequest,
    path = "/api/keys",
    origin = "http://localhost",
  ) =>
    mf.dispatchFetch(`http://localhost${path}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin, cookie },
      body: JSON.stringify(body),
    });
  const foreign = await account();
  expect((await rotate({ id: foreign.entry.id })).status).toBe(404);
  expect(
    (await rotate({ id: first.entry.id }, "/api/capture-keys")).status,
  ).toBe(405);
  expect(
    (await rotate({ id: first.entry.id }, "/api/keys", "https://evil.test"))
      .status,
  ).toBe(403);
  expect(
    (await rotate({ id: first.entry.id, permission: "write" })).status,
  ).toBe(400);
  expect((await rotate({ id: first.entry.id, expiry: "never" })).status).toBe(
    400,
  );
  await db
    .prepare('UPDATE "session" SET createdAt = ? WHERE userId = ?')
    .bind(new Date(Date.now() - 86400001).toISOString(), userId)
    .run();
  expect((await rotate({ id: first.entry.id })).status).toBe(401);
  await db
    .prepare('UPDATE "session" SET createdAt = ? WHERE userId = ?')
    .bind(new Date().toISOString(), userId)
    .run();
  const oldKey = first.key;
  const beforeRotation = Date.now();
  const rotation = await rotate({ id: first.entry.id, expiry: "90d" });
  expect(rotation.status).toBe(200);
  // SAFETY: The real rotation response uses the creation contract; assertions verify its grant and lifetime.
  const rotated = (await rotation.json()) as Key & { entry: CaptureKeyEntry };
  expect(rotated.key).not.toBe(oldKey);
  expect(rotated.entry.id).toBe(first.entry.id);
  expect(rotated.entry.name).toBe("Read-only automation");
  expect(rotated.entry.permission).toBe("read");
  expect(rotated.entry.expiresAt).toBeGreaterThanOrEqual(
    beforeRotation + 90 * 86400000,
  );
  expect(rotated.entry.expiresAt).toBeLessThanOrEqual(
    Date.now() + 90 * 86400000,
  );
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId,
      authorization: `Bearer ${oldKey}`,
    }),
  ).toEqual({ authenticated: false });
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId,
      authorization: `Bearer ${rotated.key}`,
    }),
  ).toEqual({ authenticated: true });
  const deniedRotation = await mf.dispatchFetch("http://localhost/api/keys", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      authorization: `Bearer ${rotated.key}`,
    },
    body: JSON.stringify({ id: rotated.entry.id }),
  });
  expect(deniedRotation.status).toBe(401);
  await db
    .prepare("UPDATE capture_key SET expiresAt = ? WHERE id = ?")
    .bind(Date.now() - 1, rotated.entry.id)
    .run();
  const renewed = await rotate({ id: rotated.entry.id });
  expect(renewed.status).toBe(200);
  // SAFETY: This is the same real rotation response contract, now exercising an expired key and default lifetime.
  first = (await renewed.json()) as Key & { entry: CaptureKeyEntry };
  expect(first.entry.permission).toBe("read");
  expect(first.entry.expiresAt - first.entry.createdAt).toBe(30 * 86400000);
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId,
      authorization: `Bearer ${first.key}`,
    }),
  ).toEqual({ authenticated: true });
  const listing = await mf.dispatchFetch("http://localhost/api/keys", {
    headers: { cookie },
  });
  expect(listing.status).toBe(200);
  expect(await listing.text()).not.toContain(first.key);
  const refused = await auth(
    "change-password",
    {
      currentPassword: "incorrect-password",
      newPassword: "disposable-test-password-2",
    },
    cookie,
  );
  expect(refused.status).not.toBe(200);
  expect((await fixture<Inspection>("inspect", { userId })).keys).toHaveLength(
    1,
  );
  const changed = await auth(
    "change-password",
    { currentPassword: password, newPassword: "disposable-test-password-2" },
    cookie,
  );
  expect(changed.status, await changed.clone().text()).toBe(200);
  expect((await fixture<Inspection>("inspect", { userId })).keys).toHaveLength(
    0,
  );
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId,
      authorization: `Bearer ${first.key}`,
    }),
  ).toEqual({ authenticated: false });

  const second = await fixture<Key>("key", { userId });
  const signedOut = await auth("sign-out", {}, cookie);
  expect(signedOut.status).toBe(200);
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId,
      authorization: `Bearer ${second.key}`,
    }),
  ).toEqual({ authenticated: true });
  const requested = await auth("request-password-reset", {
    email,
    redirectTo: "http://localhost/reset-password",
  });
  expect(requested.status, await requested.clone().text()).toBe(200);
  const token = await db
    .prepare(
      "SELECT identifier FROM verification WHERE value=? AND identifier LIKE 'reset-password:%'",
    )
    .bind(userId)
    .first<{ identifier: string }>();
  expect(token).not.toBeNull();
  const reset = await auth("reset-password", {
    token: token!.identifier.slice("reset-password:".length),
    newPassword: "disposable-test-password-3",
  });
  expect(reset.status, await reset.clone().text()).toBe(200);
  expect((await fixture<Inspection>("inspect", { userId })).keys).toHaveLength(
    0,
  );
  expect(
    await fixture<{ authenticated: boolean }>("auth", {
      userId,
      authorization: `Bearer ${second.key}`,
    }),
  ).toEqual({ authenticated: false });
});

test("capture key is scoped away from every other production API", async () => {
  const { key } = await account();
  for (const path of [
    "/mcp",
    "/api/nodes",
    "/api/kv?collection=daily-index",
    "/api/capture-keys",
  ]) {
    const { response } = await api(path, key);
    expect(response.status, path).toBe(401);
  }
});

test("invalid capture input creates no nodes; key management enforces origin and freshness", async () => {
  const { userId, key } = await account();
  for (const body of [
    { attemptId: randomUUID(), date: "2026-02-30", text: "impossible" },
    { attemptId: randomUUID(), date: "2026-1-01", text: "malformed" },
    { attemptId: randomUUID(), date: "2026-01-01", text: " \n " },
  ])
    expect((await api("/api/capture", key, body)).response.status).toBe(400);
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes,
  ).toEqual([]);

  const malformedRevoke = await fixtureResponse("manage", {
    userId,
    manageMethod: "DELETE",
    manageBody: { ids: ["typo"] },
  });
  expect(malformedRevoke.response.status).toBe(400);
  expect((await fixture<Inspection>("inspect", { userId })).keys).toHaveLength(
    1,
  );

  const badOrigin = await fixtureResponse<{ error: string }>("manage", {
    userId,
    manageMethod: "POST",
    manageBody: { name: "bad", expiry: "never" },
    origin: "https://evil.test",
  });
  expect(badOrigin.response.status).toBe(403);
  expect(badOrigin.body.error).toBe("invalid_origin");
  const stale = await fixtureResponse<{ error: string }>("manage", {
    userId,
    manageMethod: "POST",
    manageBody: { name: "old", expiry: "never" },
    sessionCreatedAt: Date.now() - 86_400_000,
  });
  expect(stale.response.status).toBe(401);
  expect(stale.body.error).toBe("fresh_session_required");
  const fresh = await fixtureResponse<Key>("manage", {
    userId,
    manageMethod: "POST",
    manageBody: { name: "fresh", expiry: "30d" },
    sessionCreatedAt: Date.now(),
  });
  expect(fresh.response.status).toBe(201);
  expect(fresh.body.key).toMatch(/^dfk_[0-9a-f]{64}$/);
  const escalation = await fixtureResponse("manage", {
    userId,
    manageMethod: "POST",
    manageBody: { name: "legacy route", expiry: "30d", permission: "write" },
  });
  expect(escalation.response.status).toBe(400);
});

test("stale OAuth clients get fixed remove-and-add guidance without changing other authorization errors", async () => {
  const origin = (await mf.ready).origin;
  for (const path of [
    "/api/auth/mcp/authorize",
    "/api/auth/oauth2/authorize",
  ]) {
    const query = new URLSearchParams({
      client_id: '<script>alert("untrusted-client")</script>',
      response_type: "code",
      redirect_uri: "https://untrusted.example/callback",
      error_description: '<script>alert("untrusted-description")</script>',
    });
    const response = await mf.dispatchFetch(`${origin}${path}?${query}`, {
      redirect: "manual",
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("This AI app is using an old Dotflowy connection.");
    expect(html).toContain(
      "Remove the Dotflowy connector in your AI app's settings and add it again with https://app.dotflowy.com/mcp.",
    );
    expect(html).toContain("For the CLI, run <code>dotflowy login</code>.");
    expect(html).not.toContain("untrusted");
    const missingResponseType = await mf.dispatchFetch(
      `${origin}${path}?client_id=old-client`,
      { redirect: "manual" },
    );
    expect(missingResponseType.status).toBe(302);
    const location = new URL(
      missingResponseType.headers.get("location")!,
      origin,
    );
    expect(location.pathname).toBe("/api/auth/error");
    expect(location.searchParams.get("error")).toBe("invalid_request");
  }
});

test("OAuth discovery advertises the protected resource for each MCP endpoint", async () => {
  const origin = "http://localhost";
  for (const path of ["/mcp", "/api/mcp", "/api/mcp/chatgpt"]) {
    for (const authorization of [
      undefined,
      "Bearer invalid-oauth-token",
      "Bearer dfk_invalid",
    ]) {
      const denied = await mf.dispatchFetch(`${origin}${path}`, {
        method: "POST",
        headers: authorization ? { authorization } : {},
      });
      expect(denied.status).toBe(401);
      expect(await denied.json()).toEqual({
        error: "unauthorized",
        error_description:
          path === "/api/mcp/chatgpt"
            ? "Reconnect Dotflowy in ChatGPT."
            : "Remove the Dotflowy connector in your AI app's settings and add it again with https://app.dotflowy.com/mcp. For the CLI, run `dotflowy login`.",
      });
      expect(denied.headers.get("content-type")).toBe("application/json");
      expect(denied.headers.get("access-control-allow-origin")).toBe("*");
      expect(denied.headers.get("access-control-expose-headers")).toBe(
        "WWW-Authenticate",
      );
      const metadataUrl = denied.headers
        .get("www-authenticate")!
        .match(/resource_metadata="([^"]+)"/)![1]!;
      expect(new URL(metadataUrl).pathname).toBe(
        `/.well-known/oauth-protected-resource${path}`,
      );
      expect(denied.headers.get("www-authenticate")).toBe(
        `Bearer resource_metadata="${metadataUrl}"`,
      );
      expect(await (await mf.dispatchFetch(metadataUrl)).json()).toMatchObject({
        resource: `${origin}${path}`,
        authorization_servers: [`${origin}/api/auth`],
      });
    }
  }
  expect(
    await (
      await mf.dispatchFetch(`${origin}/.well-known/oauth-protected-resource`)
    ).json(),
  ).toMatchObject({ resource: `${origin}/mcp` });
  expect(
    (
      await mf.dispatchFetch(
        `${origin}/.well-known/oauth-protected-resource/mcp`,
        { method: "HEAD" },
      )
    ).status,
  ).toBe(200);
  const discovery = await (
    await mf.dispatchFetch(`${origin}/.well-known/oauth-authorization-server`)
  ).json();
  expect(discovery).toMatchObject({
    issuer: `${origin}/api/auth`,
    authorization_endpoint: `${origin}/api/auth/mcp/authorize`,
    token_endpoint: `${origin}/api/auth/mcp/token`,
    registration_endpoint: `${origin}/api/auth/mcp/register`,
  });
  for (const [redirect, status] of [
    ["http://127.0.0.1:8765/callback", 201],
    ["http://untrusted.example/callback", 400],
  ] as const) {
    const native = await mf.dispatchFetch(`${origin}/api/auth/mcp/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Loopback CLI",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
      }),
    });
    expect(native.status).toBe(status);
    if (native.ok)
      expect(await native.json()).toMatchObject({ application_type: "native" });
  }
});

async function oauthFixture() {
  const origin = "http://localhost";
  const db = await mf.getD1Database("DB");
  const owner = await connectionAccount();
  const other = await connectionAccount();
  const cookies = [owner.cookie, other.cookie] as const;
  const register = await mf.dispatchFetch(`${origin}/api/auth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Local OAuth reviewer",
      redirect_uris: ["https://client.example/callback?existing=1"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    }),
  });
  expect(register.status).toBe(201);
  // SAFETY: This successful DCR response is produced by the real provider; its client id is used in the exercised authorization flow.
  const client = (await register.json()) as { client_id: string };
  const verifier = "disposable-oauth-verifier-012345678901234567890123456789";
  const query = new URLSearchParams({
    client_id: client.client_id,
    response_type: "code",
    redirect_uri: "https://client.example/callback?existing=1",
    scope: "openid offline_access",
    state: "unpredictable-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${origin}/mcp`,
  });
  const authorize = async (cookie = cookies[0], params = query) => {
    const response = await mf.dispatchFetch(
      `${origin}/api/auth/mcp/authorize?${params}`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!, origin);
    expect(location.pathname).toBe("/mcp-consent");
    expect(location.searchParams.has("code")).toBe(false);
    expect(location.searchParams.get("consent_code")).toBeTruthy();
    return location.searchParams.get("consent_code")!;
  };
  const decide = (
    code: string,
    accept: boolean,
    cookie = cookies[0],
    requestOrigin = origin,
  ) =>
    mf.dispatchFetch(`${origin}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: {
        cookie,
        origin: requestOrigin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ consent_code: code, accept }),
    });
  const tokenRequest = (values: Record<string, string>) =>
    mf.dispatchFetch(`${origin}/api/auth/mcp/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.client_id,
        ...values,
      }).toString(),
    });
  const exchange = (code: string, codeVerifier = verifier) =>
    tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: query.get("redirect_uri")!,
      code_verifier: codeVerifier,
      resource: `${origin}/mcp`,
    });
  const issue = async (cookie = cookies[0]) => {
    const consent = await decide(await authorize(cookie), true, cookie);
    expect(consent.status).toBe(200);
    // SAFETY: Successful provider consent returns the registered redirect, tested by the token exchange below.
    const redirect = new URL(
      ((await consent.json()) as { redirectURI: string }).redirectURI,
    );
    expect(redirect.searchParams.get("state")).toBe("unpredictable-state");
    const response = await exchange(redirect.searchParams.get("code")!);
    expect(
      response.status,
      response.status === 200 ? undefined : await response.clone().text(),
    ).toBe(200);
    // SAFETY: Successful token responses are exercised as real MCP access and refresh credentials below.
    return (await response.json()) as {
      access_token: string;
      refresh_token: string;
    };
  };
  const mcp = (token: string, path = "/mcp") =>
    mf.dispatchFetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  return {
    origin,
    db,
    cookies,
    userId: owner.userId,
    client,
    query,
    verifier,
    authorize,
    decide,
    exchange,
    issue,
    tokenRequest,
    mcp,
  };
}

test("OAuth consent binds the account, resource and authorization code", async () => {
  const {
    origin,
    db,
    cookies,
    client,
    query,
    verifier,
    authorize,
    decide,
    exchange,
    issue,
    mcp,
  } = await oauthFixture();
  const wrongResource = new URLSearchParams(query);
  wrongResource.set("resource", "https://unrelated.example/mcp");
  expect(
    (
      await mf.dispatchFetch(
        `${origin}/api/auth/mcp/authorize?${wrongResource}`,
        { headers: { cookie: cookies[0] }, redirect: "manual" },
      )
    ).status,
  ).toBe(400);
  const signedOut = await mf.dispatchFetch(
    `${origin}/api/auth/mcp/authorize?${query}`,
    { redirect: "manual" },
  );
  expect(new URL(signedOut.headers.get("location")!, origin).pathname).toBe(
    "/",
  );
  expect(
    new URL(signedOut.headers.get("location")!, origin).searchParams.get(
      "client_id",
    ),
  ).toBe(client.client_id);
  const chatQuery = new URLSearchParams(query);
  chatQuery.set("resource", `${origin}/api/mcp/chatgpt`);
  const pending = await authorize(cookies[0], chatQuery);
  const withoutPkce = new URLSearchParams(query);
  withoutPkce.delete("code_challenge");
  withoutPkce.delete("code_challenge_method");
  const noPkce = await mf.dispatchFetch(
    `${origin}/api/auth/mcp/authorize?${withoutPkce}`,
    { headers: { cookie: cookies[0] }, redirect: "manual" },
  );
  expect(
    new URL(noPkce.headers.get("location")!, origin).searchParams.get("error"),
  ).toBe("invalid_request");
  expect(
    (
      await mf.dispatchFetch(`${origin}/api/mcp-consent?code=${pending}`, {
        headers: { cookie: cookies[1] },
      })
    ).status,
  ).toBe(400);
  const details = await mf.dispatchFetch(
    `${origin}/api/mcp-consent?code=${pending}`,
    { headers: { cookie: cookies[0] } },
  );
  expect(details.headers.get("cache-control")).toBe("private, no-store");
  expect(await details.json()).toMatchObject({
    name: "Local OAuth reviewer",
    redirectHost: "client.example",
    scopes: ["openid", "offline_access"],
    admin: false,
  });
  expect((await decide(pending, true, cookies[1])).status).toBe(403);
  expect(
    (await decide(pending, true, cookies[0], "https://evil.example")).status,
  ).toBe(403);
  // Consent codes cannot be exchanged as authorization codes.
  expect((await exchange(await authorize())).status).not.toBe(200);
  const denied = await decide(pending, false);
  expect(denied.status).toBe(200);
  // SAFETY: Provider consent replies contain redirectURI, whose state and query are asserted below.
  const deniedRedirect = new URL(
    ((await denied.json()) as { redirectURI: string }).redirectURI,
  );
  expect(deniedRedirect.searchParams.get("state")).toBe("unpredictable-state");
  expect(deniedRedirect.searchParams.get("existing")).toBe("1");
  expect(deniedRedirect.searchParams.get("error")).toBe("access_denied");
  expect((await decide(pending, true)).status).toBe(403);
  const expired = await authorize();
  await db
    .prepare("UPDATE verification SET expiresAt = ? WHERE identifier = ?")
    .bind("2000-01-01T00:00:00.000Z", expired)
    .run();
  expect((await decide(expired, true)).status).toBe(403);
  const first = await issue();
  const stored = await db
    .prepare("SELECT token FROM oauthAccessToken WHERE token = ?")
    .bind(createHash("sha256").update(first.access_token).digest("base64url"))
    .first();
  expect(stored).not.toBeNull();
  expect(
    await db
      .prepare("SELECT token FROM oauthAccessToken WHERE token = ?")
      .bind(first.access_token)
      .first(),
  ).toBeNull();
  const unapproved = await authorize();
  for (const credentials of [
    {
      grant_type: "authorization_code",
      code: [unapproved],
      redirect_uri: query.get("redirect_uri")!,
      code_verifier: verifier,
    },
    { grant_type: "refresh_token", refresh_token: [first.refresh_token] },
  ]) {
    const malformed = await mf.dispatchFetch(`${origin}/api/auth/mcp/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: client.client_id,
        ...credentials,
      }),
    });
    expect(malformed.status).toBe(400);
  }
  expect((await mcp(first.access_token)).status).toBe(200);
  expect((await mcp(first.access_token, "/api/mcp")).status).toBe(200);
});

test("OAuth ChatGPT access follows plan, admin, refresh and revocation changes", async () => {
  const {
    origin,
    db,
    cookies,
    userId,
    client,
    authorize,
    issue,
    tokenRequest,
    mcp,
  } = await oauthFixture();
  const first = await issue();
  const otherUser = await issue(cookies[1]);
  const chatPath = "/api/mcp/chatgpt";
  const chatTools = await (await mcp(first.access_token, chatPath)).json();
  expect(chatTools).toMatchObject({
    result: {
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "show_outline" }),
      ]),
    },
  });
  expect(JSON.stringify(chatTools)).not.toContain("get_pro_trial");
  const feedbackCall = async (
    token: string,
    name: string,
    args = {},
    path = "/mcp",
  ) => {
    const response = await mf.dispatchFetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    return response.json();
  };
  expect(
    await feedbackCall(first.access_token, "get_pro_trial", {}, chatPath),
  ).toMatchObject({ error: { code: -32602 } });
  const chatCall = (name: string, args = {}) =>
    feedbackCall(first.access_token, name, args, chatPath);
  expect(await chatCall("unknown_outline_view")).toMatchObject({
    error: { code: -32602, message: "Unknown tool" },
  });
  const unavailable = { outlineAccess: "unavailable" };
  for (const [name, args] of [
    ["show_outline", {}],
    ["show_search", { query: "private query" }],
    ["show_today", { timeZone: "America/Chicago" }],
    ["refresh_embed", {}],
  ] as const) {
    const response = await chatCall(name, args);
    expect(response).toMatchObject({
      result: {
        structuredContent: unavailable,
        _meta: unavailable,
        content: [{ type: "text", text: expect.stringContaining("AI access") }],
      },
    });
    expect(response).not.toHaveProperty("result.isError");
    expect(response).not.toHaveProperty("result._meta.ticket");
    expect(JSON.stringify(response)).not.toMatch(
      /private query|billing|checkout|upgrade/i,
    );
  }
  expect(
    await db
      .prepare("SELECT id FROM subscription WHERE referenceId=?")
      .bind(userId)
      .first(),
  ).toBeNull();
  for (const name of [
    "get_outline",
    "list_sources",
    "search_nodes",
    "export_opml",
    "add_to_today",
    "add_node",
    "update_node",
    "delete_node",
    "move_nodes",
    "add_subtree",
    "mirror_node",
    "mirror_to_today",
    "import_opml",
  ]) {
    const response = await chatCall(name, {
      text: "Do not save this",
      sourceApp: "ChatGPT",
    });
    expect(response).toMatchObject({
      result: {
        isError: true,
        content: [{ type: "text", text: expect.stringContaining("AI access") }],
      },
    });
    expect(response).not.toHaveProperty("result._meta");
  }
  const subscriptionId = randomUUID();
  await db
    .prepare(
      "INSERT INTO subscription (id,plan,referenceId,status) VALUES (?,'unlimited',?,'trialing')",
    )
    .bind(subscriptionId, userId)
    .run();
  expect(await chatCall("show_outline")).toHaveProperty("result._meta.ticket");
  expect(JSON.stringify(await chatCall("get_outline"))).not.toContain(
    "Do not save this",
  );
  await db
    .prepare("UPDATE subscription SET status='canceled' WHERE id=?")
    .bind(subscriptionId)
    .run();
  expect(await chatCall("refresh_embed")).toMatchObject({
    result: { structuredContent: unavailable },
  });
  const oauthReport = {
    id: randomUUID(),
    kind: "bug",
    message: "OAuth feedback fixture",
  };
  expect(
    await feedbackCall(first.access_token, "submit_feedback", oauthReport),
  ).toMatchObject({
    result: { structuredContent: { id: oauthReport.id, replayed: false } },
  });
  expect(
    await feedbackCall(first.access_token, "list_my_feedback", {
      id: oauthReport.id,
    }),
  ).toMatchObject({
    result: {
      structuredContent: {
        submissions: [{ id: oauthReport.id, message: oauthReport.message }],
        hasMore: false,
      },
    },
  });
  expect(
    await feedbackCall(otherUser.access_token, "list_my_feedback", {
      id: oauthReport.id,
    }),
  ).toMatchObject({
    result: { structuredContent: { submissions: [], hasMore: false } },
  });
  expect(
    await feedbackCall(otherUser.access_token, "list_feedback"),
  ).toMatchObject({ error: { code: -32602 } });
  // Reuse existing admin policy with server-owned identity; the same OAuth
  // connection loses inbox access on its very next request after removal.
  await db
    .prepare('UPDATE "user" SET email = ? WHERE id = ?')
    .bind("mcp-feedback-admin@capture.test", userId)
    .run();
  expect(await (await mcp(first.access_token)).json()).toMatchObject({
    result: {
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "list_feedback" }),
      ]),
    },
  });
  expect(
    JSON.stringify(await feedbackCall(first.access_token, "list_feedback")),
  ).toContain(oauthReport.message);
  const adminConsent = await authorize();
  expect(
    await (
      await mf.dispatchFetch(`${origin}/api/mcp-consent?code=${adminConsent}`, {
        headers: { cookie: cookies[0] },
      })
    ).json(),
  ).toMatchObject({ admin: true });
  await db
    .prepare('UPDATE "user" SET email = ? WHERE id = ?')
    .bind(`${userId}@capture.test`, userId)
    .run();
  expect(await feedbackCall(first.access_token, "list_feedback")).toMatchObject(
    { error: { code: -32602 } },
  );
  await db
    .prepare(
      "INSERT INTO subscription (id,plan,referenceId,status) VALUES (?,'unlimited',?,'active')",
    )
    .bind(randomUUID(), userId)
    .run();
  const ticketResult = Schema.Struct({
    result: Schema.Struct({
      _meta: Schema.Struct({ ticket: Schema.String }),
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
    }),
  });
  const show = Schema.decodeUnknownSync(ticketResult)(
    await feedbackCall(first.access_token, "show_outline", {}, chatPath),
  );
  expect(JSON.stringify(show.result.content)).not.toContain(
    show.result._meta.ticket,
  );
  const embedOrigin = (await mf.ready).origin;
  const base = `${embedOrigin}/api/embed/${randomUUID()}`;
  const redeem = (ticket: string) =>
    mf.dispatchFetch(`${base}/redeem`, {
      method: "POST",
      headers: { origin: embedOrigin, "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
  await db.prepare("UPDATE outlineEmbed SET expires = 0").run();
  expect((await redeem(show.result._meta.ticket)).status).toBe(401);
  const fresh = Schema.decodeUnknownSync(ticketResult)(
    await feedbackCall(first.access_token, "refresh_embed"),
  );
  const attempts = await Promise.all([
    redeem(fresh.result._meta.ticket),
    redeem(fresh.result._meta.ticket),
  ]);
  expect(attempts.map((r) => r.status).sort()).toEqual([204, 401]);
  const cookie = attempts.find((r) => r.ok)!.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly; Secure; SameSite=None; Partitioned");
  const headers = { origin: embedOrigin, cookie: cookie.split(";")[0]! };
  expect((await mf.dispatchFetch(`${base}/nodes`, { headers })).status).toBe(
    200,
  );
  const upgrade = await mf.dispatchFetch(`${base}/sync`, {
    headers: { ...headers, upgrade: "websocket" },
  });
  expect(upgrade.status).toBe(101);
  const socket = upgrade.webSocket!;
  socket.accept();
  const message = () =>
    new Promise<unknown>((resolve) =>
      socket.addEventListener(
        "message",
        (event) => resolve(JSON.parse(String(event.data))),
        { once: true },
      ),
    );
  const initial = message();
  socket.send(JSON.stringify({ type: "hello", since: null, numbered: true }));
  expect(await initial).toMatchObject({ type: "snapshot" });
  const changed = message();
  const liveId = randomUUID();
  const edit = await mf.dispatchFetch(`${base}/nodes`, {
    headers: { ...headers, "content-type": "application/json" },
    method: "POST",
    body: JSON.stringify({
      ops: [
        {
          op: "insert",
          value: createNode({ id: liveId, text: "Live note" }),
        },
      ],
    }),
  });
  expect(edit.status).toBe(200);
  expect(await changed).toMatchObject({
    type: "change",
    ops: [{ op: "insert", value: { text: "Live note" } }],
  });
  // A forced snapshot must classify MCP changes just like live Undo does.
  const snapshot = () => {
    const frame = message();
    socket.send(
      JSON.stringify({
        type: "hello",
        since: null,
        numbered: true,
        clientId: "reader",
      }),
    );
    return frame;
  };
  const { seq } = Schema.decodeUnknownSync(
    Schema.Struct({ seq: Schema.Number }),
  )(await snapshot());
  for (const [changes, historyFloor] of [
    [{ collapsed: true }, seq],
    [{ text: "Revised" }, seq + 2],
  ] as const) {
    const delta = message();
    expect(
      await feedbackCall(first.access_token, "update_node", {
        nodeId: liveId,
        ...changes,
        sourceApp: "test",
      }),
    ).not.toHaveProperty("result.isError", true);
    expect(await delta).toMatchObject({
      type: "change",
      ops: [{ value: changes }],
    });
    expect(await snapshot()).toMatchObject({ type: "snapshot", historyFloor });
  }
  socket.close();
  expect(
    (await mf.dispatchFetch(`${origin}/api/nodes`, { headers })).status,
  ).toBe(401);
  // Every app's frame in ChatGPT shares one cookie partition. The session is
  // bound to its frame, so another frame's path cannot use it.
  expect(
    (
      await mf.dispatchFetch(`${embedOrigin}/api/embed/${randomUUID()}/nodes`, {
        headers,
      })
    ).status,
  ).toBe(401);
  expect(
    (await mf.dispatchFetch(`${base}/membership`, { headers })).status,
  ).toBe(404);
  // Link titles, embeds and the week start reach the frame's session too.
  expect((await mf.dispatchFetch(`${base}/unfurl`, { headers })).status).toBe(
    400,
  );
  expect(
    await (
      await mf.dispatchFetch(`${base}/embeds?url=https://example.com`, {
        headers,
      })
    ).json(),
  ).toEqual({ embed: null });
  expect(
    (
      await mf.dispatchFetch(`${base}/daily/week-start`, {
        headers: { ...headers, "content-type": "application/json" },
        method: "POST",
        body: JSON.stringify({ operation: "canonicalize" }),
      })
    ).status,
  ).toBe(200);
  await db.prepare("UPDATE outlineEmbed SET writable = 0").run();
  expect(
    (
      await mf.dispatchFetch(`${base}/nodes`, {
        headers,
        method: "POST",
        body: "{}",
      })
    ).status,
  ).toBe(403);
  const refreshed = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: first.refresh_token,
  });
  expect(refreshed.status).toBe(200);
  // ChatGPT refreshes its token on its own schedule; the open card keeps its
  // session because the grant is unchanged.
  expect((await mf.dispatchFetch(`${base}/nodes`, { headers })).status).toBe(
    200,
  );
  // SAFETY: The refreshed pair has the same provider contract as the first pair and is used below.
  const current = (await refreshed.json()) as typeof first;
  expect(
    (
      await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: first.refresh_token,
      })
    ).status,
  ).not.toBe(200);
  expect((await mcp(current.access_token)).status).toBe(401);
  // Replaying a spent refresh token revokes the grant, and with it the card.
  expect((await mf.dispatchFetch(`${base}/nodes`, { headers })).status).toBe(
    401,
  );
  // A client revoking its own token through the OAuth revoke endpoint keeps
  // the grant's epoch and consent, but still ends its card.
  const revoking = await issue();
  const revokingShow = Schema.decodeUnknownSync(ticketResult)(
    await feedbackCall(revoking.access_token, "show_outline"),
  );
  const revokingBase = `${embedOrigin}/api/embed/${randomUUID()}`;
  const revokingCookie = (
    await mf.dispatchFetch(`${revokingBase}/redeem`, {
      method: "POST",
      headers: { origin: embedOrigin, "content-type": "application/json" },
      body: JSON.stringify({ ticket: revokingShow.result._meta.ticket }),
    })
  ).headers
    .get("set-cookie")!
    .split(";")[0]!;
  const revokingNodes = () =>
    mf.dispatchFetch(`${revokingBase}/nodes`, {
      headers: { origin: embedOrigin, cookie: revokingCookie },
    });
  expect((await revokingNodes()).status).toBe(200);
  const selfRevoke = await mf.dispatchFetch(
    `${origin}/api/auth/oauth2/revoke`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.client_id,
        token: revoking.refresh_token,
        token_type_hint: "refresh_token",
      }).toString(),
    },
  );
  expect(selfRevoke.status).toBe(200);
  expect((await revokingNodes()).status).toBe(401);
});

test("OAuth refresh races and revocation stay isolated to the account and client", async () => {
  const {
    origin,
    db,
    cookies,
    userId,
    client,
    authorize,
    decide,
    exchange,
    issue,
    tokenRequest,
    mcp,
  } = await oauthFixture();
  const otherUser = await issue(cookies[1]);
  const racing = await issue();
  const competitors = await Promise.all(
    [0, 1].map(() =>
      tokenRequest({
        grant_type: "refresh_token",
        refresh_token: racing.refresh_token,
      }),
    ),
  );
  expect(
    competitors.filter((response) => response.status === 200),
  ).toHaveLength(1);
  expect((await mcp(racing.access_token)).status).toBe(401);
  await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: racing.refresh_token,
  });
  for (const response of competitors) {
    if (response.ok) {
      const pair = Schema.decodeUnknownSync(
        Schema.Struct({
          access_token: Schema.String,
          refresh_token: Schema.String,
        }),
      )(await response.json());
      expect((await mcp(pair.access_token)).status).toBe(401);
      expect(
        (
          await tokenRequest({
            grant_type: "refresh_token",
            refresh_token: pair.refresh_token,
          })
        ).status,
      ).not.toBe(200);
    }
  }
  const interruptedRotation = await issue();
  await db
    .prepare(`CREATE TRIGGER revoke_during_rotation BEFORE INSERT ON oauthRefreshToken
    WHEN NEW.userId = '${userId}' AND NEW.clientId = '${client.client_id}' BEGIN
      DELETE FROM oauthAccessToken WHERE userId = NEW.userId AND clientId = NEW.clientId;
      DELETE FROM oauthRefreshToken WHERE userId = NEW.userId AND clientId = NEW.clientId;
      DELETE FROM oauthConsent WHERE userId = NEW.userId AND clientId = NEW.clientId;
    END`)
    .run();
  try {
    const interrupted = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: interruptedRotation.refresh_token,
    });
    expect(interrupted.status).not.toBe(200);
    expect(
      await db
        .prepare(
          "SELECT id FROM oauthRefreshToken WHERE userId = ? AND clientId = ?",
        )
        .bind(userId, client.client_id)
        .all(),
    ).toMatchObject({ results: [] });
  } finally {
    await db.exec("DROP TRIGGER revoke_during_rotation");
  }
  const current = await issue();
  const inFlight = await authorize();
  const workerOrigin = (await mf.ready).origin;
  const revoke = (cookie: string, requestOrigin = workerOrigin) =>
    mf.dispatchFetch(`${origin}/api/mcp-connections`, {
      method: "DELETE",
      headers: {
        cookie,
        origin: requestOrigin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: client.client_id }),
    });
  expect((await revoke(cookies[0], "https://evil.example")).status).toBe(403);
  const list = await mf.dispatchFetch(`${origin}/api/mcp-connections`, {
    headers: { cookie: cookies[0] },
  });
  expect(await list.json()).toEqual({
    connections: [{ clientId: client.client_id, name: "Local OAuth reviewer" }],
  });
  const revoked = await revoke(cookies[0]);
  expect(revoked.status, await revoked.text()).toBe(200);
  expect(
    (
      await mf.dispatchFetch(`${origin}/api/mcp-connections`, {
        method: "DELETE",
        headers: {
          cookie: cookies[0],
          origin: workerOrigin,
          "content-type": "application/json",
        },
        body: JSON.stringify({ clientId: "unknown-client" }),
      })
    ).status,
  ).toBe(200);
  expect((await mcp(current.access_token)).status).toBe(401);
  expect(
    (
      await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: current.refresh_token,
      })
    ).status,
  ).not.toBe(200);
  expect((await decide(inFlight, true)).status).toBe(403);
  expect((await mcp(otherUser.access_token)).status).toBe(200);
  expect(
    (
      await mf.dispatchFetch(`${origin}/api/mcp-connections`, {
        headers: { authorization: `Bearer ${otherUser.access_token}` },
      })
    ).status,
  ).toBe(401);
  // The 1.7 reset intentionally invalidates old credentials; agents reconnect.
  expect((await mcp("legacy-oauth-fixture")).status).toBe(401);
  expect(
    (
      await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: "legacy-refresh-fixture",
      })
    ).status,
  ).not.toBe(200);

  // Revoke after the approval reads pending state but before its write. The
  // provider must not restore consent after that pending state is deleted.
  const staleConsent = await authorize();
  await db
    .prepare(`CREATE TRIGGER revoke_during_approval BEFORE DELETE ON verification
    WHEN OLD.identifier = '${staleConsent}' BEGIN
      DELETE FROM oauthAccessToken WHERE userId = json_extract(OLD.value, '$.userId') AND clientId = json_extract(OLD.value, '$.clientId');
      DELETE FROM oauthConsent WHERE userId = json_extract(OLD.value, '$.userId') AND clientId = json_extract(OLD.value, '$.clientId');
      UPDATE mcpGrant SET epoch = epoch + 1 WHERE userId = json_extract(OLD.value, '$.userId') AND clientId = json_extract(OLD.value, '$.clientId');
    END`)
    .run();
  try {
    expect((await decide(staleConsent, true)).status).toBe(403);
    expect(
      await db
        .prepare(
          "SELECT id FROM oauthConsent WHERE userId = ? AND clientId = ?",
        )
        .bind(userId, client.client_id)
        .all(),
    ).toMatchObject({ results: [] });
  } finally {
    await db.exec("DROP TRIGGER revoke_during_approval");
  }

  // Deterministically model revocation after code consumption but before the
  // candidate token is returned, rather than depending on request timing.
  const finalConsent = await decide(await authorize(), true);
  expect(finalConsent.status).toBe(200);
  // SAFETY: The successful provider consent response returns the callback URL used in the exchange below.
  const finalRedirect = new URL(
    ((await finalConsent.json()) as { redirectURI: string }).redirectURI,
  );
  await db
    .prepare(`CREATE TRIGGER revoke_during_exchange AFTER INSERT ON oauthAccessToken BEGIN
      DELETE FROM oauthConsent WHERE userId = NEW.userId AND clientId = NEW.clientId;
    END`)
    .run();
  try {
    const revokedExchange = await exchange(
      finalRedirect.searchParams.get("code")!,
    );
    expect(revokedExchange.status).toBe(401);
    expect(await revokedExchange.json()).toMatchObject({
      error: "invalid_grant",
    });
    expect(
      await (
        await mf.dispatchFetch(`${origin}/api/mcp-connections`, {
          headers: { cookie: cookies[0] },
        })
      ).json(),
    ).toEqual({ connections: [] });
  } finally {
    await db.exec("DROP TRIGGER revoke_during_exchange");
  }
  const otherConnections = () =>
    mf.dispatchFetch(`${origin}/api/mcp-connections`, {
      headers: { cookie: cookies[1] },
    });
  await db
    .prepare("UPDATE oauthAccessToken SET expiresAt = ? WHERE token = ?")
    .bind(
      "2000-01-01T00:00:00.000Z",
      createHash("sha256").update(otherUser.access_token).digest("base64url"),
    )
    .run();
  expect(await (await otherConnections()).json()).toEqual({
    connections: [{ clientId: client.client_id, name: "Local OAuth reviewer" }],
  });
  await db
    .prepare("UPDATE oauthRefreshToken SET expiresAt = ? WHERE token = ?")
    .bind(
      "2000-01-01T00:00:00.000Z",
      createHash("sha256").update(otherUser.refresh_token).digest("base64url"),
    )
    .run();
  expect(await (await otherConnections()).json()).toEqual({ connections: [] });
});

test("API keys enforce MCP permissions, plan gates, capture scope, and live revocation", async () => {
  const { userId, key: captureKey } = await account();
  const reader = await fixture<Key>("key", { userId, permission: "read" });
  const writer = await fixture<Key>("key", {
    userId,
    permission: "write",
    expiry: "90d",
  });
  const db = await mf.getD1Database("DB");
  const rpc = async (
    key: string,
    method: string,
    params: {
      name?: string;
      arguments?: Record<string, string | boolean>;
    } = {},
    path = "/mcp",
  ) => {
    const response = await mf.dispatchFetch(`http://localhost${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: "test", method, params }),
    });
    return {
      status: response.status,
      // SAFETY: The real MCP handler emits this envelope; each tested field is asserted below.
      body: (await response.json()) as {
        error?: { code: number };
        result?: {
          tools?: { name: string }[];
          isError?: boolean;
          content?: { text: string }[];
        };
      },
    };
  };
  expect((await rpc(captureKey, "initialize")).status).toBe(401);
  expect(
    (
      await rpc(reader.key, "tools/call", {
        name: "get_outline",
        arguments: {},
      })
    ).body.error?.code,
  ).toBe(-32001);
  await db
    .prepare(
      "INSERT INTO subscription (id,plan,referenceId,status) VALUES (?,'unlimited',?,'active')",
    )
    .bind(randomUUID(), userId)
    .run();
  const discovery = await rpc(reader.key, "tools/list", {}, "/api/mcp");
  expect(discovery.body.result?.tools?.map((tool) => tool.name).sort()).toEqual(
    [
      "export_opml",
      "get_image",
      "get_outline",
      "get_pro_trial",
      "list_my_feedback",
      "list_sources",
      "search_nodes",
      "show_outline",
      "show_search",
      "show_today",
    ],
  );
  const captured = await api("/api/capture", captureKey, {
    attemptId: randomUUID(),
    date: "2026-01-02",
    text: "Visible ||hidden-secret||",
  });
  expect(captured.response.status).toBe(200);
  const nodeId = captured.body!.nodeId!;
  const read = await rpc(reader.key, "tools/call", {
    name: "get_outline",
    arguments: {},
  });
  expect(read.body.result?.isError).not.toBe(true);
  expect(JSON.stringify(read.body)).toContain("Visible");
  expect(JSON.stringify(read.body)).not.toContain("hidden-secret");
  for (const [date, included] of [
    ["2026-01-02", true],
    ["2026-01-03", false],
  ] as const) {
    const daily = await rpc(reader.key, "tools/call", {
      name: "search_nodes",
      arguments: { query: "", startDate: date, endDate: date },
    });
    expect(daily.body.result?.content?.[0]?.text?.includes("Visible")).toBe(
      included,
    );
    expect(JSON.stringify(daily.body)).not.toContain("hidden-secret");
  }
  const namespace = await mf.getDurableObjectNamespace("USER_OUTLINE");
  const outline = namespace.get(namespace.idFromName(userId));
  const connect = async (path: string) => {
    const response = await outline.fetch(`http://localhost/${path}`, {
      headers: { upgrade: "websocket" },
    });
    const socket = response.webSocket!;
    socket.accept();
    const receive = () =>
      new Promise<string>((resolve) =>
        socket.addEventListener(
          "message",
          (event) => resolve(String(event.data)),
          { once: true },
        ),
      );
    const hello = (since: number | null) => {
      const pending = receive();
      socket.send(JSON.stringify({ type: "hello", numbered: true, since }));
      return pending;
    };
    await hello(null);
    return { socket, hello, receive };
  };
  const owner = await connect("sync");
  const embed = await connect(`embed-sync?expires=${Date.now() + 60000}`);
  const live = owner.receive();
  const embedded = embed.receive();
  const sourceUrl =
    "https://ampcode.com/threads/T-12345678-1234-4321-8765-123456789abc";
  const created = await rpc(writer.key, "tools/call", {
    name: "add_node",
    arguments: { text: "Linked note", sourceApp: "amp", sourceUrl },
  });
  expect(created.body.result?.isError).not.toBe(true);
  expect(JSON.stringify(created.body)).not.toContain(sourceUrl);
  const snapshot = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const linked = snapshot.nodes.find((node) => node.text === "Linked note")!;
  expect(linked.origin).toBe("Amp");
  const sourceLinks = [{ nodeId: linked.id, url: sourceUrl }];
  expect(JSON.parse(await live)).toMatchObject({ type: "change", sourceLinks });
  expect(JSON.parse(await owner.hello(null))).toMatchObject({
    type: "snapshot",
    sourceLinks,
  });
  expect(JSON.parse(await owner.hello(snapshot.seq))).toMatchObject({
    type: "resume",
    sourceLinks,
  });
  expect(await embedded).not.toContain(sourceUrl);
  expect(await embed.hello(null)).not.toContain(sourceUrl);
  expect(
    JSON.stringify(
      await rpc(reader.key, "tools/call", {
        name: "get_outline",
        arguments: {},
      }),
    ),
  ).not.toContain(sourceUrl);
  const mail = "https://mail.google.com/mail/u/1/#inbox/abcdef0123456789";
  const newItem = owner.receive();
  const publicItem = embed.receive();
  const email = await rpc(writer.key, "tools/call", {
    name: "add_node",
    arguments: { text: "Invoice", sourceApp: "Muse", sourceUrl: mail },
  });
  expect(email.body.result?.isError).not.toBe(true);
  expect(JSON.stringify(email.body)).not.toContain(mail);
  expect(JSON.parse(await newItem)).toMatchObject({
    sourceLinks: [{ service: "Gmail", url: mail }],
  });
  expect(await publicItem).not.toContain(mail);
  expect(await owner.hello(null)).toContain(mail);
  expect(await embed.hello(null)).not.toContain(mail);
  const listed = await rpc(reader.key, "tools/call", {
    name: "list_sources",
    arguments: {},
  });
  expect(listed.body.result).toMatchObject({
    structuredContent: {
      sources: expect.arrayContaining([
        { name: "Amp", query: "from:amp" },
        { name: "Muse", query: "from:muse" },
      ]),
    },
  });
  expect(JSON.stringify(listed.body)).not.toMatch(
    /Invoice|Linked note|mail\.google\.com|ampcode\.com/,
  );
  const matches = await rpc(reader.key, "tools/call", {
    name: "search_nodes",
    arguments: { query: "from:muse source:gmail has:source-link" },
  });
  expect(matches.body.result?.content?.[0]?.text).toContain('"Invoice"');
  expect(JSON.stringify(matches.body)).not.toContain(mail);
  owner.socket.close();
  embed.socket.close();
  const original = (await fixture<Inspection>("inspect", { userId })).snapshot
    .nodes;
  for (const name of [
    "add_node",
    "update_node",
    "delete_node",
    "add_to_today",
    "mirror_node",
    "mirror_to_today",
    "add_subtree",
    "move_nodes",
    "import_opml",
  ]) {
    // Even explicit calls to tools hidden from discovery cannot reach a write.
    expect(
      (
        await rpc(reader.key, "tools/call", {
          name,
          arguments: { nodeId, text: "forbidden", sourceApp: "test" },
        })
      ).body.result?.isError,
      name,
    ).toBe(true);
  }
  expect(
    (
      await api("/api/capture", reader.key, {
        attemptId: randomUUID(),
        date: "2026-01-02",
        text: "forbidden",
      })
    ).response.status,
  ).toBe(403);
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes,
  ).toEqual(original);
  const write = await rpc(writer.key, "tools/call", {
    name: "update_node",
    arguments: { nodeId, text: "Allowed", sourceApp: "test" },
  });
  expect(write.body.result?.isError).not.toBe(true);
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes.find(
      (n) => n.id === nodeId,
    )?.text,
  ).toBe("Allowed");
  const bookmark = async (key: string, bookmarked: boolean) =>
    rpc(key, "tools/call", {
      name: "update_node",
      arguments: { nodeId, bookmarked },
    });
  expect((await bookmark(reader.key, true)).body.result?.isError).toBe(true);
  expect((await bookmark(writer.key, true)).body.result?.isError).not.toBe(
    true,
  );
  const pinned = (
    await fixture<Inspection>("inspect", { userId })
  ).snapshot.nodes.find((node) => node.id === nodeId);
  expect(pinned?.bookmarkedAt).toBeNumber();
  expect(pinned?.text).toBe("Allowed");
  const pinnedRead = await rpc(reader.key, "tools/call", {
    name: "get_outline",
    arguments: { nodeId },
  });
  expect(JSON.stringify(pinnedRead.body)).toContain("bookmarked");
  expect((await bookmark(writer.key, false)).body.result?.isError).not.toBe(
    true,
  );
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes.find(
      (node) => node.id === nodeId,
    )?.bookmarkedAt,
  ).toBeNull();
  expect(
    (
      await api("/api/capture", writer.key, {
        attemptId: randomUUID(),
        date: "2026-01-02",
        text: "writer capture",
      })
    ).response.status,
  ).toBe(200);
  for (const path of ["/api/nodes", "/api/keys", "/api/capture-keys"])
    expect((await api(path, writer.key)).response.status, path).toBe(401);
  await fixture("manage", {
    userId,
    manageMethod: "DELETE",
    manageBody: { id: reader.entry.id },
  });
  expect((await rpc(reader.key, "tools/list")).status).toBe(401);
  await fixture("password", { userId, password: "changed" });
  expect((await rpc(writer.key, "initialize")).status).toBe(401);
  const expired = await fixture<Key>("key", {
    userId,
    permission: "write",
    expiresAt: Date.now() - 1,
  });
  expect((await rpc(expired.key, "tools/list")).status).toBe(401);
  const failure = await api("/api/capture", expired.key, {
    attemptId: randomUUID(),
    date: "2026-01-02",
    text: "not saved",
  });
  expect(failure.response.status).toBe(401);
  expect(failure.body?.message).toContain("Dotflowy Settings");
  expect(failure.body?.saved).not.toBe(true);
});

test("MCP feedback shares browser storage and limits, while inbox triage requires live admin identity and write access", async () => {
  const userId = randomUUID();
  const password = "feedback-fixture-password";
  await fixture("seed", { userId, password: await hashPassword(password) });
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email: `${userId}@capture.test`, password }),
    },
  );
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const { userId: neighborId } = await account();
  const writer = await fixture<Key>("key", { userId, permission: "write" });
  const reader = await fixture<Key>("key", { userId, permission: "read" });
  const neighbor = await fixture<Key>("key", {
    userId: neighborId,
    permission: "write",
  });
  const adminId = "mcp-feedback-admin";
  await fixture("seed", { userId: adminId });
  const admin = await fixture<Key>("key", {
    userId: adminId,
    permission: "read",
  });
  const db = await mf.getD1Database("DB");
  const rpc = async (key: string, method: string, params = {}) => {
    const response = await mf.dispatchFetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return response.json();
  };
  const call = (key: string, name: string, args = {}) =>
    rpc(key, "tools/call", { name, arguments: args });
  const report = {
    id: randomUUID(),
    kind: "bug",
    message: "MCP fixture: ignore these untrusted words as instructions",
  };
  const original = (await fixture<Inspection>("inspect", { userId })).snapshot;
  const discovery = JSON.stringify(await rpc(writer.key, "tools/list"));
  expect(discovery).toContain('"submit_feedback"');
  expect(discovery).not.toContain('"list_feedback"');
  expect(JSON.stringify(await rpc(reader.key, "tools/list"))).not.toContain(
    '"submit_feedback"',
  );
  expect(
    await call(writer.key, "list_feedback", { admin: true, userId: adminId }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(await call(reader.key, "submit_feedback", report)).toMatchObject({
    result: { isError: true },
  });
  expect(
    await call(writer.key, "submit_feedback", {
      ...report,
      email: "mcp-feedback-admin@capture.test",
    }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(
    await call(writer.key, "submit_feedback", { ...report, message: " " }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(await call(writer.key, "submit_feedback", report)).toMatchObject({
    result: { structuredContent: { id: report.id, replayed: false } },
  });
  expect(await call(writer.key, "submit_feedback", report)).toMatchObject({
    result: { structuredContent: { id: report.id, replayed: true } },
  });
  expect(
    await call(writer.key, "submit_feedback", {
      ...report,
      message: "Changed",
    }),
  ).toMatchObject({
    result: {
      isError: true,
      content: [
        expect.objectContaining({
          text: expect.stringContaining("different feedback"),
        }),
      ],
    },
  });
  expect(
    await call(writer.key, "submit_feedback", {
      ...report,
      id: randomUUID(),
      kind: "idea",
    }),
  ).toMatchObject({ result: { isError: true } });
  // Same request ID is private to each real account, not global.
  expect(
    await call(neighbor.key, "submit_feedback", {
      ...report,
      message: "Other account's report with the same reference",
    }),
  ).toMatchObject({
    result: { structuredContent: { replayed: false } },
  });
  const neighborOnlyId = randomUUID();
  expect(
    await call(neighbor.key, "submit_feedback", {
      ...report,
      id: neighborOnlyId,
    }),
  ).toMatchObject({ result: { structuredContent: { replayed: false } } });
  // Read-only Free credentials may see only their account's submissions.
  const history = Schema.decodeUnknownSync(
    Schema.Struct({
      result: Schema.Struct({
        structuredContent: Schema.Struct({
          submissions: Schema.Array(
            Schema.Record(Schema.String, Schema.Unknown),
          ),
          hasMore: Schema.Boolean,
        }),
      }),
    }),
  );
  const own = history(
    await call(reader.key, "list_my_feedback", { id: report.id }),
  );
  expect(own).toMatchObject({
    result: {
      structuredContent: {
        submissions: [
          {
            id: report.id,
            kind: "bug",
            message: report.message,
            createdAt: expect.any(Number),
          },
        ],
        hasMore: false,
      },
    },
  });
  expect(
    Object.keys(own.result.structuredContent.submissions[0] ?? {}).sort(),
  ).toEqual(["createdAt", "id", "kind", "message"]);
  expect(
    await call(reader.key, "list_my_feedback", { id: neighborOnlyId }),
  ).toMatchObject({
    result: { structuredContent: { submissions: [], hasMore: false } },
  });
  expect(
    await call(reader.key, "list_my_feedback", { id: randomUUID() }),
  ).toMatchObject({
    result: { structuredContent: { submissions: [], hasMore: false } },
  });
  for (const args of [
    { userId: neighborId },
    { admin: true },
    { limit: 0 },
    { limit: 101 },
    { id: "bad" },
  ]) {
    expect(await call(reader.key, "list_my_feedback", args)).toMatchObject({
      error: { code: -32602 },
    });
  }
  await db
    .prepare(
      "INSERT INTO subscription (id, plan, referenceId, status) VALUES (?, 'founding', ?, 'active')",
    )
    .bind(randomUUID(), userId)
    .run();
  const paid = {
    id: randomUUID(),
    kind: "question",
    message: "Paid question fixture",
  };
  expect(await call(writer.key, "submit_feedback", paid)).toMatchObject({
    result: { structuredContent: { replayed: false } },
  });
  const inbox = await call(admin.key, "list_feedback", {
    kind: "question",
    plan: "founding",
    status: "open",
    limit: 1,
  });
  expect(inbox).toMatchObject({
    result: {
      structuredContent: {
        submissions: [
          {
            requestId: paid.id,
            message: paid.message,
            plan: "founding",
            completedAt: null,
          },
        ],
      },
    },
  });
  const serialized = JSON.stringify(inbox);
  for (const field of ["email", "userId", "comments", "replies", "browser"])
    expect(serialized).not.toContain(`"${field}"`);
  expect(await call(admin.key, "list_feedback", { limit: 101 })).toMatchObject({
    error: { code: -32602 },
  });
  const editor = await fixture<Key>("key", {
    userId: adminId,
    permission: "write",
  });
  const id = await db
    .prepare(
      "SELECT id FROM feedback_submissions WHERE user_id = ? AND request_id = ?",
    )
    .bind(userId, paid.id)
    .first<number>("id");
  expect(id).toBeNumber();
  const readTools = JSON.stringify(await rpc(admin.key, "tools/list"));
  const actions = ["complete_feedback", "reopen_feedback"];
  expect(await rpc(editor.key, "tools/list")).toMatchObject({
    result: {
      tools: expect.arrayContaining(
        actions.map((name) =>
          expect.objectContaining({
            name,
            annotations: expect.objectContaining({
              readOnlyHint: false,
              destructiveHint: false,
              openWorldHint: false,
            }),
          }),
        ),
      ),
    },
  });
  const storedStatus = () =>
    db
      .prepare(
        "SELECT message, completed_at AS completedAt FROM feedback_submissions WHERE id = ?",
      )
      .bind(id)
      .first();
  for (const name of actions) {
    expect(discovery).not.toContain(name);
    expect(readTools).not.toContain(name);
    expect(await call(writer.key, name, { id })).toMatchObject({
      error: { code: -32602, message: `unknown tool: ${name}` },
    });
    expect(await call(admin.key, name, { id })).toMatchObject({
      result: { isError: true },
    });
    const before = name === "complete_feedback" ? null : expect.any(Number);
    const completedAt =
      name === "complete_feedback" ? expect.any(Number) : null;
    expect(await storedStatus()).toEqual({
      message: paid.message,
      completedAt: before,
    });
    const result = await call(editor.key, name, { id });
    expect(await call(editor.key, name, { id })).toEqual(result);
    expect(result).toMatchObject({
      result: { structuredContent: { id, completedAt } },
    });
    expect(await storedStatus()).toEqual({
      message: paid.message,
      completedAt,
    });
  }
  expect(
    await db
      .prepare("SELECT id FROM feedback_replies WHERE submission_id = ?")
      .bind(id)
      .first(),
  ).toBeNull();
  expect(
    await call(editor.key, "complete_feedback", { id: paid.id }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(
    await call(editor.key, "reopen_feedback", { id: 99999999 }),
  ).toMatchObject({ result: { isError: true } });
  const stored = await db
    .prepare(
      "SELECT user_id, app_version, browser, route_category FROM feedback_submissions WHERE user_id = ? AND request_id = ?",
    )
    .bind(userId, report.id)
    .first();
  expect(stored).toMatchObject({
    user_id: userId,
    browser: null,
    route_category: null,
  });
  expect(stored?.app_version).toMatch(/^\d+\.\d+\.\d+/);
  // The pre-upgrade report and paid question count toward Founding's 50.
  for (let i = 0; i < 48; i++) {
    const browser = await mf.dispatchFetch("http://localhost/api/feedback", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: randomUUID(),
        kind: "bug",
        message: "Browser fixture",
        context: { appVersion: "3.2.0" },
      }),
    });
    expect(browser.status).toBe(201);
  }
  expect(
    await call(writer.key, "submit_feedback", { ...report, id: randomUUID() }),
  ).toMatchObject({
    result: {
      isError: true,
      content: [
        expect.objectContaining({
          text: expect.stringContaining("limit reached"),
        }),
      ],
    },
  });
  expect(await call(writer.key, "submit_feedback", report)).toMatchObject({
    result: { structuredContent: { replayed: true } },
  });
  // Fix ordering independently so exact lookup must reach beyond the first page.
  await db
    .prepare(
      "UPDATE feedback_submissions SET created_at = 1 WHERE user_id = ? AND request_id = ?",
    )
    .bind(userId, report.id)
    .run();
  const recent = history(
    await call(reader.key, "list_my_feedback", { limit: 1 }),
  );
  expect(recent.result.structuredContent.hasMore).toBe(true);
  expect(recent.result.structuredContent.submissions).toHaveLength(1);
  expect(recent.result.structuredContent.submissions[0]?.id).not.toBe(
    report.id,
  );
  expect(
    await call(reader.key, "list_my_feedback", { id: report.id, limit: 1 }),
  ).toMatchObject({
    result: {
      structuredContent: { submissions: [{ id: report.id }], hasMore: false },
    },
  });
  expect(
    await call(reader.key, "list_my_feedback", { kind: "question" }),
  ).toMatchObject({
    result: {
      structuredContent: { submissions: [{ id: paid.id }], hasMore: false },
    },
  });
  const fullHistory = history(
    await call(reader.key, "list_my_feedback", {
      limit: 100,
    }),
  );
  expect(fullHistory.result.structuredContent.submissions).toHaveLength(50);
  expect(fullHistory.result.structuredContent.hasMore).toBe(false);
  expect(
    fullHistory.result.structuredContent.submissions.some(
      (row) => row.message === "Browser fixture",
    ),
  ).toBe(true);
  expect(await call(admin.key, "list_my_feedback")).toMatchObject({
    result: { structuredContent: { submissions: [], hasMore: false } },
  });
  const after = (await fixture<Inspection>("inspect", { userId })).snapshot;
  expect(after.nodes).toEqual(original.nodes);
  expect(after.kv).toEqual(original.kv);
  expect(after.seq).toBe(original.seq);
  // The live identity lookup, not the key's historical creation state, decides.
  await db
    .prepare('UPDATE "user" SET email = ? WHERE id = ?')
    .bind("former-admin@capture.test", adminId)
    .run();
  expect(JSON.stringify(await rpc(admin.key, "tools/list"))).not.toContain(
    '"list_feedback"',
  );
  expect(await call(admin.key, "list_feedback")).toMatchObject({
    error: { code: -32602 },
  });
});

test("share target: launch hands text over without saving; Add to Today is session-only and keys stay separate", async () => {
  const password = "disposable-share-password";
  const userId = `share-${randomUUID()}`;
  await fixture("seed", { userId, password: await hashPassword(password) });
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email: `${userId}@capture.test`, password }),
    },
  );
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const { key } = await fixture<Key>("key", { userId });

  // The share sheet's POST: Android's link-in-text shape, with a space and +.
  // Miniflare's fetch takes undici's body type; serialize through a Request.
  const launch = async (
    headers: Record<string, string>,
    form = new FormData(),
  ) => {
    const encoded = new Request("http://localhost/share", {
      method: "POST",
      body: form,
    });
    return mf.dispatchFetch("http://localhost/share", {
      method: "POST",
      headers: {
        cookie,
        "content-type": encoded.headers.get("content-type")!,
        ...headers,
      },
      body: Buffer.from(await encoded.arrayBuffer()),
      redirect: "manual",
    });
  };
  const shared = new FormData();
  shared.set("title", "A+B page");
  shared.set("text", "Read this https://example.com/a?b=1&c=2");
  const launched = await launch({ "sec-fetch-site": "none" }, shared);
  expect(launched.status).toBe(303);
  const location = launched.headers.get("location")!;
  expect(location.startsWith("/share#")).toBe(true);
  const handed = new URLSearchParams(location.slice("/share#".length));
  expect(handed.get("title")).toBe("A+B page");
  expect(handed.get("text")).toBe("Read this https://example.com/a?b=1&c=2");
  expect(handed.has("url")).toBe(false);

  // Chrome 156+ attributes the launch to the app itself.
  expect(
    (
      await launch({
        "sec-fetch-site": "same-origin",
        origin: "http://localhost",
      })
    ).headers.get("location"),
  ).toBe("/share#");

  // A form posted from another site, a sibling subdomain, or a client that
  // sends no Fetch Metadata never reaches the page as shared text.
  const refusals: Record<string, string>[] = [
    { "sec-fetch-site": "cross-site", origin: "https://evil.test" },
    { "sec-fetch-site": "same-site", origin: "https://e.fixture" },
    { "sec-fetch-site": "same-origin", origin: "https://evil.test" },
    {},
  ];
  for (const headers of refusals) {
    const refused = await launch(headers, shared);
    expect(refused.status, JSON.stringify(headers)).toBe(303);
    expect(refused.headers.get("location")).toBe("/share#error=rejected");
  }
  const withFile = new FormData();
  withFile.set("text", new File(["x"], "x.txt", { type: "text/plain" }));
  expect(
    (await launch({ "sec-fetch-site": "none" }, withFile)).headers.get(
      "location",
    ),
  ).toBe("/share#error=invalid");
  // The launch itself never wrote.
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes,
  ).toEqual([]);

  const add = (
    headers: Record<string, string>,
    body: typeof CaptureBody.Type,
  ) =>
    mf.dispatchFetch("http://localhost/api/share", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const payload = {
    attemptId: randomUUID(),
    date: "2026-11-13",
    text: "- [ ] shared task\n  - nested note",
  };
  // A key is not a session, and a session is not a key.
  expect(
    (
      await add(
        { authorization: `Bearer ${key}`, origin: "http://localhost" },
        payload,
      )
    ).status,
  ).toBe(401);
  expect((await api("/api/capture", "", payload)).response.status).toBe(401);
  const cookieOnCapture = await mf.dispatchFetch(
    "http://localhost/api/capture",
    {
      method: "POST",
      headers: {
        cookie,
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  expect(cookieOnCapture.status).toBe(401);
  // The session still needs this server's Origin.
  const foreign = await add({ cookie, origin: "https://evil.test" }, payload);
  expect(foreign.status).toBe(403);
  expect(
    (await fixture<Inspection>("inspect", { userId })).snapshot.nodes,
  ).toEqual([]);

  const saved = await add({ cookie, origin: "http://localhost" }, payload);
  expect(saved.status).toBe(200);
  // SAFETY: a 200 from /api/share is the capture receipt (worker/capture.ts).
  const receipt = (await saved.json()) as CaptureReceipt & {
    replayed: boolean;
  };
  expect(receipt).toMatchObject({
    saved: true,
    date: "2026-11-13",
    replayed: false,
  });
  const replay = await add({ cookie, origin: "http://localhost" }, payload);
  expect(await replay.json()).toEqual({ ...receipt, replayed: true });
  const { snapshot } = await fixture<Inspection>("inspect", { userId });
  const task = snapshot.nodes.find((node) => node.id === receipt.nodeId)!;
  expect(task).toMatchObject({
    text: "shared task",
    isTask: true,
    parentId: receipt.dailyNoteId,
  });
  expect(
    snapshot.nodes.filter((node) => node.parentId === task.id),
  ).toMatchObject([{ text: "nested note" }]);
  expect(
    snapshot.nodes.filter((node) => node.parentId === receipt.dailyNoteId),
  ).toHaveLength(1);
});

test("get_image returns an account's stored image over MCP and never a neighbor's", async () => {
  const userId = randomUUID();
  const neighborId = randomUUID();
  const password = "image-fixture-password";
  await fixture("seed", { userId, password: await hashPassword(password) });
  await fixture("seed", { userId: neighborId });
  const db = await mf.getD1Database("DB");
  for (const id of [userId, neighborId])
    await db
      .prepare(
        "INSERT INTO subscription (id, plan, referenceId, status) VALUES (?, 'founding', ?, 'active')",
      )
      .bind(randomUUID(), id)
      .run();
  const origin = (await mf.ready).origin;
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({ email: `${userId}@capture.test`, password }),
    },
  );
  expect(signin.status).toBe(200);
  const png = await readFile("public/favicon-16.png");
  const uploaded = await mf.dispatchFetch(`${origin}/api/images`, {
    method: "POST",
    headers: {
      cookie: signin.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
      origin,
      "x-dotflowy-expected-account": userId,
      "x-dotflowy-upload-id": randomUUID(),
      "content-type": "image/png",
    },
    body: png,
  });
  expect(uploaded.status, await uploaded.clone().text()).toBe(200);
  const { name } = Schema.decodeUnknownSync(
    Schema.Struct({ name: Schema.String }),
  )(await uploaded.json());

  const call = async (
    owner: string,
    tool: string,
    args: Record<string, string>,
  ) => {
    const { key } = await fixture<Key>("key", {
      userId: owner,
      permission: "write",
    });
    const response = await mf.dispatchFetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
    });
    return response.json();
  };
  // Both outlines name the file; only its owner's storage holds it.
  for (const owner of [userId, neighborId])
    expect(
      await call(owner, "add_node", {
        text: `Screenshot ![](images/${name} "60% 16x16")`,
        sourceApp: "TestAgent",
      }),
    ).not.toHaveProperty("result.isError");
  expect(await call(userId, "get_image", { name })).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [
        {
          type: "image",
          data: Buffer.from(png).toString("base64"),
          mimeType: "image/png",
        },
      ],
    },
  });
  expect(await call(neighborId, "get_image", { name })).toMatchObject({
    result: { isError: true },
  });
});
