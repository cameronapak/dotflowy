import { Effect, Schema } from "effect";

const BillingInstant = Schema.Int.check(
  Schema.makeFilter((ms) => Number.isFinite(new Date(ms).getTime())),
);

export const BillingSummary = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("upcoming"),
    at: BillingInstant,
    amountDue: Schema.NullOr(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ),
    currency: Schema.NullOr(
      Schema.String.check(Schema.isPattern(/^[A-Za-z]{3}$/)),
    ),
  }).check(
    Schema.makeFilter(
      ({ amountDue, currency }) => (amountDue === null) === (currency === null),
    ),
  ),
  Schema.Struct({
    state: Schema.Literal("none"),
    reason: Schema.Literals(["no_subscription", "canceled", "cardless_trial"]),
    endsAt: Schema.NullOr(BillingInstant),
  }),
  Schema.Struct({ state: Schema.Literal("unavailable") }),
]);
export type BillingSummary = typeof BillingSummary.Type;

export const loadBillingSummary = Effect.fn("Billing.load")(function* () {
  const body = yield* Effect.tryPromise(async (signal) => {
    const response = await fetch("/api/membership/billing", {
      signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Billing unavailable");
    return response.json();
  });
  return yield* Schema.decodeUnknownEffect(BillingSummary)(body);
});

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
