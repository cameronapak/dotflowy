import { Schema } from "effect";
import { useState } from "react";

import { useMembership } from "../data/membership";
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
      if (decoded._tag === "None")
        throw new Error("Couldn't open trial checkout.");
      const body = decoded.value;
      if (!response.ok || "error" in body)
        throw new Error(
          "error" in body ? body.error : "Couldn't open trial checkout.",
        );
      window.location.assign(body.url);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Couldn't open trial checkout.",
      );
      setBusy(false);
    }
  }
  return (
    <Card className="gap-2 rounded-2xl">
      <CardContent className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold tracking-tight">
            Try Pro for free
          </h3>
          <p className="text-muted-foreground">No card required.</p>
        </div>
        <Button
          size="lg"
          className="min-h-11 rounded-full hover:bg-primary hover:shadow-md max-sm:w-full"
          disabled={busy}
          onClick={() => void start()}
        >
          {busy ? "Opening trial checkout…" : "Start 14-day Pro trial"}
          <ChevronRightIcon data-icon="inline-end" />
        </Button>
      </CardContent>
      <CardContent className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          Complete setup in Stripe. Without a payment method, you return to Free
          after 14 days. With a saved or added card, Pro renews at $5/month
          after the trial unless you cancel.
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
