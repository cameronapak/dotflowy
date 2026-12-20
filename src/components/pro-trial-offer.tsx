import { Schema } from "effect";
import { useState } from "react";

import { checkoutError, useMembership } from "../data/membership";
import { ChevronRightIcon } from "../lib/icons";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";

/** Shared by Settings and the feature offer. Nothing starts before the user
 * deliberately continues, then completes the hosted Checkout. */
export function ProTrialOffer() {
  const { trialEligible } = useMembership();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!trialEligible) return null;
  async function start() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/membership/trial", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ consent: true }),
      });
      const decoded = Schema.decodeUnknownOption(
        Schema.Union([
          Schema.Struct({ url: Schema.String }),
          Schema.Struct({ error: Schema.String }),
        ]),
      )(await response.json());
      if (decoded._tag === "Some" && response.ok && "url" in decoded.value) {
        window.location.assign(decoded.value.url);
        return;
      }
      setError(
        decoded._tag === "Some" && "error" in decoded.value
          ? decoded.value.error
          : checkoutError,
      );
    } catch {
      setError(checkoutError);
    }
    setBusy(false);
  }
  return (
    <Card appearance="soft" className="gap-2">
      <CardContent className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold tracking-tight">
            Try Pro free for 14 days
          </h3>
          <p className="text-muted-foreground">No card required.</p>
        </div>
        <Button
          size="lg"
          appearance="prominent"
          className="min-h-11 max-sm:w-full"
          disabled={busy}
          onClick={() => void start()}
        >
          {busy ? "Opening Stripe checkout…" : "Start 14-day Pro trial"}
          <ChevronRightIcon data-icon="inline-end" />
        </Button>
      </CardContent>
      <CardContent className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          Finish setup in Stripe. After 14 days, you’ll return to Free if you
          don’t have a payment method on file. With a saved or added card, Pro
          renews at $5/month unless you cancel.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
