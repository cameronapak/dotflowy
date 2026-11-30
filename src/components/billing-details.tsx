import { Effect, Fiber } from "effect";
import { useEffect, useState } from "react";

import {
  type BillingSummary,
  formatBillingAmount,
  formatBillingDate,
  loadBillingSummary,
} from "../data/billing";
import { useMembership } from "../data/membership";

/** A separate read keeps Stripe latency/failure out of plan access and leaves
 * the existing portal controls usable while the estimate is loading. */
export function BillingDetails() {
  const { subs, giftEndsAt } = useMembership();
  const [result, setResult] = useState<{
    subs: typeof subs;
    giftEndsAt: typeof giftEndsAt;
    summary: BillingSummary;
  } | null>(null);
  const summary =
    result?.subs === subs && result.giftEndsAt === giftEndsAt
      ? result.summary
      : null;
  useEffect(() => {
    let active = true;
    const fiber = Effect.runFork(
      loadBillingSummary().pipe(
        Effect.timeout("12 seconds"),
        Effect.match({
          onSuccess: (data) => {
            if (active) setResult({ subs, giftEndsAt, summary: data });
          },
          onFailure: () => {
            if (active)
              setResult({
                subs,
                giftEndsAt,
                summary: { state: "unavailable" },
              });
          },
        }),
      ),
    );
    return () => {
      active = false;
      Effect.runFork(Fiber.interrupt(fiber));
    };
    // Membership refreshes on focus/return from Stripe and trial/gift expiry.
  }, [subs, giftEndsAt]);

  return (
    <section
      aria-label="Billing details"
      className="flex min-w-0 flex-col gap-2 text-sm"
    >
      {!summary ? (
        <p role="status" className="text-muted-foreground">
          Checking your next payment…
        </p>
      ) : summary.state === "unavailable" ? (
        <p className="text-muted-foreground">
          Next payment details are unavailable. Check Stripe for current billing
          details and any outstanding invoices.
        </p>
      ) : summary.state === "none" ? (
        <div className="flex flex-col gap-1 text-muted-foreground">
          <p>No automatic renewal scheduled.</p>
          {summary.endsAt !== null && (
            <p>
              {summary.reason === "cardless_trial"
                ? "Trial or bonus time ends"
                : "Subscription ends"}{" "}
              <time dateTime={new Date(summary.endsAt).toISOString()}>
                {formatBillingDate(summary.endsAt)}
              </time>
              .
            </p>
          )}
          {summary.reason === "cardless_trial" && (
            <p>
              No payment method is set for renewal. Adding one can enable
              automatic payments.
            </p>
          )}
        </div>
      ) : (
        <>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">
                Next renewal date (estimated)
              </dt>
              <dd className="mt-1 font-medium">
                <time dateTime={new Date(summary.at).toISOString()}>
                  {formatBillingDate(summary.at)}
                </time>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Estimated amount due</dt>
              <dd className="mt-1 font-medium tabular-nums">
                {summary.amountDue !== null && summary.currency
                  ? formatBillingAmount(summary.amountDue, summary.currency)
                  : "Unavailable"}
              </dd>
            </div>
          </dl>
          <p className="text-muted-foreground">
            {summary.amountDue === null
              ? "Stripe’s invoice estimate is unavailable. The plan price alone may not reflect your next payment."
              : summary.amountDue === 0
                ? "No payment is currently expected at this renewal."
                : "Automatic payment is expected at renewal unless you cancel."}{" "}
            Estimates can change with taxes, credits, usage or plan changes.
          </p>
        </>
      )}
    </section>
  );
}
