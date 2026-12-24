import { useEffect, useState } from "react";

import proGear from "../../landing/public/gear-1.webp";
import foundingGear from "../../landing/public/gear-2.webp";
import { checkoutError, startCheckout } from "../data/membership";
import { colorThemeLabel, useColorThemePreview } from "./color-theme";
import {
  setMembershipOpener,
  type MembershipReason,
} from "./membership-opener";
import { ProTrialOffer } from "./pro-trial-offer";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export function UpgradePlans({
  busy,
  onUpgrade,
}: {
  busy: boolean;
  onUpgrade: typeof startCheckout;
}) {
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-2">
      <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-primary/30 bg-primary/5 p-4">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-lg font-semibold tracking-tight text-primary-ink">
              Pro
            </h4>
            <p>
              <strong className="text-2xl font-semibold tracking-tight">
                $5
              </strong>
              /month or $48/year
            </p>
          </div>
          <img
            src={proGear}
            alt=""
            width={64}
            height={64}
            className="size-16 shrink-0 rounded-full bg-white object-contain p-1.5"
          />
        </div>
        <p className="flex-1 text-pretty">
          Get unlimited bullets, every theme and 5 GB of storage for files up to
          25 MB each. Work with your outline in ChatGPT, other MCP apps, and the
          CLI. Connect Sandbar Stream and send ideas or questions directly to
          Cam.
        </p>
        <p className="text-muted-foreground">
          Save $12 a year with annual billing. Your plan renews monthly or
          yearly until you cancel.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11 flex-1"
            variant="outline"
            disabled={busy}
            onClick={() => void onUpgrade("unlimited", false)}
          >
            Choose monthly
          </Button>
          <Button
            className="min-h-11 flex-1"
            variant="outline"
            disabled={busy}
            onClick={() => void onUpgrade("unlimited", true)}
          >
            Choose yearly
          </Button>
        </div>
      </section>
      <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-[var(--tag-yellow-fg)]/30 bg-[var(--tag-yellow)]/30 p-4">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-lg font-semibold tracking-tight text-[var(--tag-yellow-fg)]">
              Founding
            </h4>
            <p>
              <strong className="text-2xl font-semibold tracking-tight">
                $99
              </strong>{" "}
              for 3 years
            </p>
          </div>
          <img
            src={foundingGear}
            alt=""
            width={64}
            height={64}
            className="size-16 shrink-0 rounded-full bg-white object-contain p-1.5"
          />
        </div>
        <div className="flex flex-1 flex-col items-start gap-2">
          <span className="rounded-full bg-[var(--tag-yellow)] px-2.5 py-1 text-xs font-medium text-[var(--tag-yellow-fg)]">
            Limited to 50 members
          </span>
          <p>
            Support Dotflowy early and get everything in Pro. You’ll save $45
            compared with 3 years of annual Pro payments.
          </p>
        </div>
        <p className="text-muted-foreground">
          Renews after 3 years unless you cancel.
        </p>
        <Button
          className="min-h-11 whitespace-normal"
          variant="outline"
          disabled={busy}
          onClick={() => void onUpgrade("founding", false)}
        >
          Become a founding member
        </Button>
      </section>
    </div>
  );
}

export function MembershipDialog() {
  const [reason, setReason] = useState<MembershipReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useColorThemePreview();
  useEffect(() => {
    setMembershipOpener((value) => {
      setReason(value);
      setError(null);
    });
    return () => setMembershipOpener(null);
  }, []);
  const checkout: typeof startCheckout = async (plan, annual) => {
    setBusy(true);
    setError(null);
    try {
      await startCheckout(plan, annual);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : checkoutError);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={reason !== null}
      onOpenChange={(open) => {
        if (!open && !busy) setReason(null);
      }}
    >
      <DialogContent
        appearance="spacious"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader appearance="closable" className="gap-1">
          <DialogTitle appearance="large">
            {reason === "themes"
              ? `Make ${preview ? colorThemeLabel(preview) : "Dotflowy"} yours`
              : reason === "connections"
                ? "Connect your apps to Dotflowy"
                : "Dotflowy plans"}
          </DialogTitle>
          <DialogDescription>
            Free includes 10,000 bullets and 250 MB of storage for files up to
            10 MB each. You can always read, edit and export.
          </DialogDescription>
        </DialogHeader>
        <ProTrialOffer />
        <UpgradePlans busy={busy} onUpgrade={checkout} />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <p className="text-muted-foreground">
            Review your plan in Stripe. Cancel anytime in Settings.
          </p>
          <Button
            variant="ghost"

            disabled={busy}
            onClick={() => setReason(null)}
          >
            Not now
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
