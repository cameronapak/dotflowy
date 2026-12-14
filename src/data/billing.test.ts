import { expect, test } from "bun:test";
import { Schema } from "effect";

import { BillingSummary, formatBillingAmount } from "./billing";

test("billing rejects unrenderable dates and incomplete or invalid payment estimates", () => {
  const valid = Schema.is(BillingSummary);
  const renewal = {
    state: "upcoming",
    at: 1896220800000,
    amountDue: 0,
    currency: "usd",
  };
  expect(valid(renewal)).toBe(true);
  expect(valid({ ...renewal, amountDue: null, currency: null })).toBe(true);
  for (const change of [
    { at: 9e15 },
    { currency: "usd!" },
    { currency: null },
    { amountDue: null },
    { amountDue: -1 },
    { amountDue: 0.5 },
  ])
    expect(valid({ ...renewal, ...change })).toBe(false);
  expect(valid({ state: "none", reason: "canceled", endsAt: 9e15 })).toBe(
    false,
  );
});

test("billing amounts use currency codes and provider minor units, including zero and three-decimal currencies", () => {
  for (const [amount, currency, expected] of [
    [327, "usd", "USD3.27"],
    [0, "eur", "EUR0.00"],
    [1234, "jpy", "JPY1,234"],
    [12345, "kwd", "KWD12.345"],
    [12300, "isk", "ISK123"],
    [12300, "ugx", "UGX123"],
  ] as const)
    expect(formatBillingAmount(amount, currency).replace(/\s/g, "")).toBe(
      expected,
    );
});
