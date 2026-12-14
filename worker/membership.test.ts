import type Stripe from "stripe";

import { afterAll, beforeAll, expect, test } from "bun:test";
import { Schema } from "effect";
import { build } from "esbuild";
import { Miniflare, Response as FixtureResponse } from "miniflare";

import { BillingSummary } from "../src/data/billing";

type BillingSubscription = Pick<
  Stripe.Subscription,
  | "id"
  | "customer"
  | "status"
  | "cancel_at_period_end"
  | "cancel_at"
  | "trial_end"
  | "collection_method"
  | "default_payment_method"
  | "default_source"
  | "trial_settings"
> & {
  items: {
    has_more: boolean;
    data: {
      current_period_end: number;
      price: Pick<Stripe.Price, "lookup_key">;
    }[];
  };
};

let mf: Miniflare;
let db: D1Database;
let billingSubscriptions: BillingSubscription[] = [];
let billingCustomerHasCard = false;
let billingAmount = 327;
let billingCurrency = "usd";
let billingFailure = "";

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { Effect } from "effect";
        import worker from "./worker/index";
        import { readMembership } from "./worker/membership";
        export default { async fetch(request, env, ctx) {
          const query = request.headers.get("x-fail-query");
          const prepare = env.DB.prepare.bind(env.DB);
          const DB = query ? {
            prepare(sql) {
              if (sql.includes(query)) {
                if (request.headers.get("x-fail-mode") === "reject")
                  return prepare("SELECT * FROM private_storage_outage");
                throw new Error("private D1 outage details");
              }
              return prepare(sql);
            },
            batch: env.DB.batch.bind(env.DB),
            exec: env.DB.exec.bind(env.DB),
          } : env.DB;
          if (new URL(request.url).pathname === "/__membership-result")
            return Response.json(await Effect.runPromise(
              Effect.result(readMembership(DB, "member"))));
          return worker.fetch(request, { ...env, DB }, ctx);
        } };
      `,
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
  const output = bundle.outputFiles[0];
  if (!output) throw new Error("Missing membership test bundle");
  mf = new Miniflare({
    workers: [
      {
        config: {
          type: "worker",
          name: "membership-test",
          compatibilityDate: "2026-06-23",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "worker.mjs",
            modules: {
              "worker.mjs": { type: "esm", contents: output.text },
            },
          },
          env: {
            DB: { type: "d1", id: "membership-db" },
            BETTER_AUTH_SECRET: {
              type: "text",
              value: "disposable-membership-test-secret",
            },
            BETTER_AUTH_URL: { type: "text", value: "http://localhost" },
            SIGNUP_OPEN: { type: "text", value: "true" },
            STRIPE_SECRET_KEY: {
              type: "text",
              value: "sk_test_billing_fixture",
            },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            async handler(request) {
              const url = new URL(request.url);
              if (url.hostname !== "api.stripe.com")
                return new FixtureResponse("Network forbidden", {
                  status: 502,
                });
              if (
                billingFailure === "provider" ||
                (billingFailure === "preview" &&
                  url.pathname === "/v1/invoices/create_preview")
              )
                return FixtureResponse.json(
                  { error: { message: "private Stripe failure" } },
                  { status: 503 },
                );
              if (
                request.method === "GET" &&
                url.pathname === "/v1/subscriptions"
              )
                return FixtureResponse.json({
                  object: "list",
                  has_more: false,
                  data:
                    url.searchParams.get("customer") === "cus_billing_member"
                      ? billingSubscriptions
                      : [],
                });
              if (
                request.method === "GET" &&
                url.pathname === "/v1/customers/cus_billing_member"
              )
                return FixtureResponse.json({
                  id: "cus_billing_member",
                  object: "customer",
                  default_source: null,
                  invoice_settings: {
                    default_payment_method: billingCustomerHasCard
                      ? "pm_saved"
                      : null,
                  },
                });
              if (
                request.method === "POST" &&
                url.pathname === "/v1/invoices/create_preview"
              )
                return FixtureResponse.json({
                  object: "invoice",
                  amount_due: billingAmount,
                  currency: billingCurrency,
                });
              // No billing mutations or real outbound traffic in these tests.
              return new FixtureResponse("Unexpected billing request", {
                status: 502,
              });
            },
          },
        },
      },
    ],
  });
  db = await mf.getD1Database("DB");
  for (const migration of [
    "0003_create_auth.sql",
    "0004_create_oauth.sql",
    "0023_better_auth_1_7.sql",
    "0006_create_stripe.sql",
    "0017_membership_welcome.sql",
    "0021_pro_trial_checkout.sql",
    "0022_pro_rewards.sql",
  ]) {
    const sql = await Bun.file(
      new URL(`../migrations/${migration}`, import.meta.url),
    ).text();
    await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
  }
});

afterAll(async () => {
  await mf?.dispose();
});

test("membership reads retain typed storage failures, GET sanitizes them to 503, and projection defects remain 500", async () => {
  const authRequest = (action: string) =>
    mf.dispatchFetch(`http://localhost/api/auth/${action}/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({
        name: "Member",
        email: "member@example.test",
        password: "disposable-password-123",
      }),
    });
  const signup = await authRequest("sign-up");
  expect(signup.status).toBe(200);
  await db.exec("UPDATE user SET emailVerified=1");
  const signin = await authRequest("sign-in");
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  expect(cookie).not.toBe("");
  const membership = (query?: string, mode = "throw") =>
    mf.dispatchFetch("http://localhost/api/membership", {
      headers: query
        ? { cookie, "x-fail-query": query, "x-fail-mode": mode }
        : { cookie },
    });

  const healthy = await membership();
  expect(healthy.status).toBe(200);
  expect(await healthy.json()).toMatchObject({
    plan: "free",
    giftEndsAt: null,
    rewardMessage: null,
    trialEligible: true,
    subs: [],
    welcome: null,
  });

  // Each projection read must remain recoverable, including the legacy reads.
  for (const [query, tag] of [
    ["SELECT plan, status", "MembershipStorageError"],
    ["SELECT plan FROM subscription", "MembershipStorageError"],
    ["SELECT MIN(startsAt)", "RewardStorageError"],
    ["SELECT message FROM pro_reward", "MembershipStorageError"],
    ["SELECT w.id, w.plan", "MembershipStorageError"],
    ["SELECT id FROM user WHERE", "MembershipStorageError"],
  ]) {
    for (const mode of ["throw", "reject"]) {
      const typed = await mf.dispatchFetch(
        "http://localhost/__membership-result",
        {
          headers: { "x-fail-query": query, "x-fail-mode": mode },
        },
      );
      expect(typed.status).toBe(200);
      expect(await typed.json()).toMatchObject({
        _tag: "Failure",
        failure: { _tag: tag },
      });
      const response = await membership(query, mode);
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = await response.json();
      expect(body).toEqual({
        error: "Membership storage is unavailable. Retry in a moment.",
      });
      expect(JSON.stringify(body)).not.toContain("private D1 outage details");
    }
  }

  // A bad stored date throws during projection, outside the D1 error adapter.
  await db
    .prepare(`INSERT INTO subscription (id,plan,referenceId,status,trialEnd)
      SELECT 'broken-date','unlimited',id,'active','not-a-date' FROM user`)
    .run();
  const defect = await membership();
  expect(defect.status).toBe(500);
  expect(await defect.json()).toEqual({ error: "internal error" });
  await db.exec("DELETE FROM subscription WHERE id='broken-date'");
  expect((await membership()).status).toBe(200);
});

test("session-owned billing uses current Stripe dates and invoice estimates without inventing charges", async () => {
  const signup = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-up/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({
        name: "Billing member",
        email: "billing@example.test",
        password: "disposable-password-123",
      }),
    },
  );
  expect(signup.status).toBe(200);
  await db.exec(
    "UPDATE user SET emailVerified=1 WHERE email='billing@example.test'",
  );
  const signin = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({
        email: "billing@example.test",
        password: "disposable-password-123",
      }),
    },
  );
  expect(signin.status).toBe(200);
  const cookie = signin.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const get = async (query = "") => {
    const response = await mf.dispatchFetch(
      "http://localhost/api/membership/billing" + query,
      {
        headers: { cookie },
      },
    );
    // Even partial estimates must decode in Settings. Keep the raw response
    // for independent assertions on amounts, dates and HTTP status below.
    expect(Schema.is(BillingSummary)(await response.clone().json())).toBe(true);
    return response;
  };
  expect(
    (await mf.dispatchFetch("http://localhost/api/membership/billing")).status,
  ).toBe(401);
  expect(
    (
      await mf.dispatchFetch("http://localhost/api/membership/billing", {
        method: "POST",
        headers: { cookie },
      })
    ).status,
  ).toBe(405);
  expect(await (await get()).json()).toEqual({
    state: "none",
    reason: "no_subscription",
    endsAt: null,
  });
  await db.exec(
    "UPDATE user SET stripeCustomerId='cus_billing_member' WHERE email='billing@example.test'",
  );
  // A stale local date must never beat the current provider's reward extension.
  await db
    .prepare(`INSERT INTO subscription (id,plan,referenceId,status,stripeSubscriptionId,periodEnd)
    SELECT 'billing-mirror','unlimited',id,'active','sub_billing_member',1893542400000 FROM user WHERE email='billing@example.test'`)
    .run();
  const sub: BillingSubscription = {
    id: "sub_billing_member",
    customer: "cus_billing_member",
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    trial_end: null,
    collection_method: "charge_automatically",
    default_payment_method: null,
    default_source: null,
    trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
    items: {
      has_more: false,
      data: [
        {
          current_period_end: 1896220800,
          price: { lookup_key: "dotflowy_unlimited_monthly" },
        },
      ],
    },
  };
  billingSubscriptions = [sub];
  let response = await get(
    "?customer=cus_someone_else&subscription=sub_someone_else",
  );
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    state: "upcoming",
    at: 1896220800000,
    amountDue: 327,
    currency: "usd",
  });
  // Annual/Founding estimates come from the invoice too, not the retail card.
  for (const [key, amount, currency] of [
    ["dotflowy_unlimited_annual", 4199, "eur"],
    ["dotflowy_founding", 9900, "usd"],
  ] as const) {
    sub.items.data[0]!.price.lookup_key = key;
    billingAmount = amount;
    billingCurrency = currency;
    expect(await (await get()).json()).toMatchObject({
      state: "upcoming",
      amountDue: amount,
      currency,
    });
  }
  billingAmount = 0;
  expect(await (await get()).json()).toMatchObject({
    state: "upcoming",
    amountDue: 0,
  });
  billingFailure = "preview";
  expect(await (await get()).json()).toMatchObject({
    state: "upcoming",
    at: 1896220800000,
    amountDue: null,
    currency: null,
  });
  billingFailure = "";
  sub.status = "trialing";
  sub.trial_end = 1898899200;
  expect(await (await get()).json()).toEqual({
    state: "none",
    reason: "cardless_trial",
    endsAt: 1898899200000,
  });
  billingCustomerHasCard = true;
  expect(await (await get()).json()).toMatchObject({
    state: "upcoming",
    at: 1898899200000,
  });
  billingCustomerHasCard = false;
  sub.default_payment_method = "pm_subscription";
  expect(await (await get()).json()).toMatchObject({
    state: "upcoming",
    at: 1898899200000,
  });
  sub.cancel_at_period_end = true;
  sub.cancel_at = 1898899200;
  expect(await (await get()).json()).toEqual({
    state: "none",
    reason: "canceled",
    endsAt: 1898899200000,
  });
  sub.cancel_at_period_end = false;
  sub.cancel_at = null;
  sub.trial_end = 1901491200;
  expect(await (await get()).json()).toMatchObject({
    state: "upcoming",
    at: 1901491200000,
  });
  sub.status = "past_due";
  expect(await (await get()).json()).toEqual({ state: "unavailable" });
  sub.status = "active";
  billingSubscriptions = [sub, { ...sub, id: "sub_second" }];
  expect(await (await get()).json()).toEqual({ state: "unavailable" });
  billingSubscriptions = [sub];
  billingFailure = "provider";
  response = await get();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ state: "unavailable" });
  billingFailure = "";
  sub.status = "canceled";
  expect(await (await get()).json()).toEqual({
    state: "none",
    reason: "no_subscription",
    endsAt: null,
  });
  // A separate signed-in account cannot select this customer's billing by URL.
  await mf.dispatchFetch("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify({
      name: "Other",
      email: "other-billing@example.test",
      password: "disposable-password-123",
    }),
  });
  await db.exec(
    "UPDATE user SET emailVerified=1 WHERE email='other-billing@example.test'",
  );
  const other = await mf.dispatchFetch(
    "http://localhost/api/auth/sign-in/email",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
      body: JSON.stringify({
        email: "other-billing@example.test",
        password: "disposable-password-123",
      }),
    },
  );
  const otherCookie = other.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  expect(
    await (
      await mf.dispatchFetch(
        "http://localhost/api/membership/billing?customer=cus_billing_member",
        { headers: { cookie: otherCookie } },
      )
    ).json(),
  ).toEqual({ state: "none", reason: "no_subscription", endsAt: null });
});
