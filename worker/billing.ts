/// <reference types="@cloudflare/workers-types" />
import { Effect, Schema } from "effect";
import Stripe from "stripe";

import type { BillingSummary } from "../src/data/billing";

import { STRIPE_LOOKUP_KEYS } from "./auth";

class BillingReadError extends Schema.TaggedError<BillingReadError>()(
  "BillingReadError",
  { cause: Schema.Unknown },
) {}
const read = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve(run()),
    catch: (cause) => new BillingReadError({ cause }),
  });

/** Settings-only provider read. Entitlements remain D1-only. Never accepts a
 * customer/subscription ID from the browser or changes billing state. */
export const readBillingSummary = Effect.fn("Billing.read")(function* (
  env: { DB: D1Database; STRIPE_SECRET_KEY?: string },
  userId: string,
): Effect.fn.Return<BillingSummary, BillingReadError> {
  const account = yield* read(() =>
    env.DB.prepare(
      `SELECT stripeCustomerId,
        EXISTS(SELECT 1 FROM subscription WHERE referenceId=user.id AND stripeSubscriptionId IS NOT NULL) AS hasSubscription
       FROM user WHERE id=?`,
    )
      .bind(userId)
      .first<{ stripeCustomerId: string | null; hasSubscription: number }>(),
  );
  if (!account) return { state: "unavailable" };
  if (!account.stripeCustomerId)
    return account.hasSubscription
      ? { state: "unavailable" }
      : { state: "none", reason: "no_subscription", endsAt: null };
  const customerId = account.stripeCustomerId;
  if (!env.STRIPE_SECRET_KEY) return { state: "unavailable" };
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, {
    timeout: 8000,
    maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(),
  });
  // Use current provider state, not a possibly superseded webhook/reward date.
  // Multiple subscriptions or a truncated list are ambiguous: never pick one.
  const subscriptions = yield* read(() =>
    stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
    }),
  );
  const current = subscriptions.data.filter(
    (s) => s.status !== "canceled" && s.status !== "incomplete_expired",
  );
  if (subscriptions.has_more || current.length > 1)
    return { state: "unavailable" };
  const sub = current[0];
  if (!sub) return { state: "none", reason: "no_subscription", endsAt: null };
  if (
    !["active", "trialing"].includes(sub.status) ||
    sub.pause_collection ||
    sub.schedule ||
    sub.collection_method !== "charge_automatically" ||
    sub.items.has_more ||
    sub.items.data.some(
      (item) =>
        !Object.values(STRIPE_LOOKUP_KEYS).some(
          (key) => key === item.price.lookup_key,
        ),
    )
  )
    return { state: "unavailable" };
  const ends = new Set(sub.items.data.map((item) => item.current_period_end));
  const at = sub.status === "trialing" ? sub.trial_end : [...ends][0];
  if (!at || ends.size !== 1 || at * 1000 <= Date.now())
    return { state: "unavailable" };
  if (sub.cancel_at || sub.cancel_at_period_end) {
    // A later custom cancellation can still have intervening renewals. Do not
    // assert that renewal is off unless it ends by the next renewal boundary.
    if (sub.cancel_at && sub.cancel_at > at) return { state: "unavailable" };
    return {
      state: "none",
      reason: "canceled",
      endsAt: (sub.cancel_at ?? at) * 1000,
    };
  }
  if (sub.status === "trialing") {
    const customer = yield* read(() => stripe.customers.retrieve(customerId));
    if (customer.deleted) return { state: "unavailable" };
    if (
      !sub.default_payment_method &&
      !sub.default_source &&
      !customer.invoice_settings.default_payment_method &&
      !customer.default_source
    ) {
      if (
        ["cancel", "pause"].includes(
          sub.trial_settings?.end_behavior.missing_payment_method ?? "",
        )
      )
        return { state: "none", reason: "cardless_trial", endsAt: at * 1000 };
      return { state: "unavailable" };
    }
  }
  // Preview includes current discounts, credits, tax and pending invoice items;
  // this POST is a read-only calculation, not an invoice or subscription write.
  const preview = yield* read(() =>
    stripe.invoices.createPreview({
      customer: customerId,
      subscription: sub.id,
    }),
  ).pipe(Effect.catchTag("BillingReadError", () => Effect.succeed(null)));
  return {
    state: "upcoming",
    at: at * 1000,
    amountDue: preview?.amount_due ?? null,
    currency: preview?.currency ?? null,
  };
});
