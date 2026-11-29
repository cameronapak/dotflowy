import { expect, test } from "bun:test";

import { formatBillingAmount } from "./billing";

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
