import { Effect, Schema } from "effect";

export const BillingSummary = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("upcoming"),
    at: Schema.Number,
    amountDue: Schema.NullOr(Schema.Number),
    currency: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("none"),
    reason: Schema.Literals(["no_subscription", "canceled", "cardless_trial"]),
    endsAt: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ state: Schema.Literal("unavailable") }),
]);
export type BillingSummary = typeof BillingSummary.Type;

export const loadBillingSummary = Effect.fn("Billing.load")(function* () {
  const controller = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (controller) => Effect.sync(() => controller.abort()),
  );
  const response = yield* Effect.tryPromise((signal) =>
    fetch("/api/membership/billing", {
      signal: AbortSignal.any([signal, controller.signal]),
      cache: "no-store",
    }),
  );
  if (!response.ok) return yield* Effect.fail(new Error("Billing unavailable"));
  const body = yield* Effect.tryPromise(() => response.json());
  return yield* Schema.decodeUnknownEffect(BillingSummary)(body);
}, Effect.scoped);

export function formatBillingAmount(amount: number, currency: string) {
  const formatter = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    currencyDisplay: "code",
  });
  // Stripe retains two-decimal API amounts for ISK/UGX, despite their ISO
  // zero-decimal display. Other currencies use their standard minor units.
  const digits = ["isk", "ugx"].includes(currency.toLowerCase())
    ? 2
    : (formatter.resolvedOptions().maximumFractionDigits ?? 2);
  return formatter.format(amount / 10 ** digits);
}

// Format an existing billing instant, not a wall-clock date to be scheduled.
// Native Intl works in Safari too; no Temporal/polyfill dependency is needed.
export function formatBillingDate(at: number | string) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "longOffset",
  }).format(new Date(at));
}
