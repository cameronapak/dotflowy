import {
  createFileRoute,
  Link,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import {
  ArrowLeftIcon,
  CheckIcon,
  DownloadIcon,
  LinkIcon,
  LoaderIcon,
  LogoutIcon,
  MonitorIcon,
  PaletteIcon,
  PlugIcon,
  PuzzleIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  TerminalIcon,
  TrashIcon,
  UserIcon,
} from "@/lib/icons";

import sandbarMask from "../../public/integrations/sandbar.svg?url";
import { openAppleShortcut } from "../components/apple-shortcut-opener";
import { BillingDetails } from "../components/billing-details";
import {
  ApiKeysSettings,
  type CaptureKeyEntry,
} from "../components/capture-keys-dialog";
import { CliSetupDialog } from "../components/cli-setup-dialog";
import { DeleteAccountDialog } from "../components/delete-account-dialog";
import { McpConnectDialog } from "../components/mcp-connect-dialog";
import { McpConnections } from "../components/mcp-connections";
import { UpgradePlans } from "../components/membership-dialog";
import { openMembership } from "../components/membership-opener";
import { ProTrialOffer } from "../components/pro-trial-offer";
import {
  SettingsOptionRow,
  SettingsSwitchTarget,
} from "../components/settings-option-row";
import {
  AppearanceSection,
  CollapsibleSettingRow,
  DataSection,
  EditorSettings,
  PluginsSection,
  RowGroup,
  Section,
  Segmented,
  SettingRow,
  useDailyOptions,
} from "../components/settings-sections";
import { useTypeface } from "../components/typeface";
import { TypefacePicker } from "../components/typeface-picker";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../components/ui/accordion";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { Switch } from "../components/ui/switch";
import { UpdateNotifications } from "../components/update-notifications";
import { VoicenotesPreview } from "../components/voicenotes-preview";
import { WebhookSetupDialog } from "../components/webhook-setup-dialog";
import { formatBillingDate } from "../data/billing";
import {
  setAppearanceToggle,
  setDailyToggle,
  setEmptyDaysMode,
  type EmptyDaysMode,
} from "../data/editor-features";
import { changeOfflineTrust } from "../data/editor-recovery";
import {
  checkoutError,
  startCheckout,
  useMembership,
} from "../data/membership";
import {
  isOfflineTrusted,
  isRecoverySession,
  preparingOffline,
  subscribeOfflineProfile,
} from "../data/offline-shell";
import { membershipPermissions } from "../data/permissions";
import { FREE_NODE_LIMIT, PLAN_LABELS, type PlanName } from "../data/plans";
import { useNodeCount, useSyncReady } from "../data/tree-store";
import {
  connectGoogle,
  signOutAndReload,
  subscription,
  useSession,
} from "../lib/auth-client";
import { cn } from "../lib/utils";

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});

// --- Plan & billing ----------------------------------------------------------

interface SubRow {
  plan: string;
  status: string;
  cancelAtPeriodEnd?: boolean;
  periodEnd?: string | Date | null;
  cancelAt?: string | null;
  billingInterval?: string | null;
  rewarded?: boolean;
  stripeSubscriptionId?: string | null;
  trialEnd?: string | null;
}

function activeSub(subs: readonly SubRow[]): SubRow | null {
  return (
    subs.find(
      (s) =>
        (s.status === "active" || s.status === "trialing") &&
        (s.plan === "unlimited" || s.plan === "founding"),
    ) ?? null
  );
}

type SubState = "loading" | "error" | "ready";

interface Subscriptions {
  plan: PlanName | null;
  state: SubState;
  subs: readonly SubRow[];
  reload: () => void;
}

function UsageMeter() {
  const count = useNodeCount();
  const ready = useSyncReady();
  const pct = Math.min(100, Math.round((count / FREE_NODE_LIMIT) * 100));
  const near = pct >= 80;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span className="text-muted-foreground">Bullets used</span>
        <span
          className={cn(
            "font-medium tabular-nums",
            ready ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {ready ? count.toLocaleString() : "—"} of{" "}
          {FREE_NODE_LIMIT.toLocaleString()}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none",
            near ? "bg-amber-500" : "bg-primary",
          )}
          style={{ width: ready ? `${pct}%` : "0%" }}
        />
      </div>
    </div>
  );
}

function PlanBilling({ state, subs, reload, plan }: Subscriptions) {
  const [busy, setBusy] = useState(false);
  const { giftEndsAt, rewardMessage } = useMembership();

  async function upgrade(plan: "unlimited" | "founding", annual: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      // On success the client REDIRECTS to Stripe Checkout, so the page unloads
      // and `busy` never needs resetting on the happy path. Only a returned
      // error (e.g. the founding 50-seat 403) lands back here.
      await startCheckout(plan, annual);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : checkoutError);
      setBusy(false);
    }
  }

  async function manageBilling() {
    if (busy) return;
    setBusy(true);
    try {
      const { error } = await subscription.billingPortal({
        returnUrl: "/settings#billing",
      });
      if (error) {
        toast.error("Couldn’t open Stripe. Try again.");
        setBusy(false);
      }
    } catch {
      toast.error("Couldn’t open Stripe. Try again.");
      setBusy(false);
    }
  }

  async function cancel() {
    if (busy) return;
    setBusy(true);
    try {
      const { error } = await subscription.cancel({
        returnUrl: "/settings#billing",
        subscriptionId: activeSub(subs)?.stripeSubscriptionId ?? undefined,
      });
      if (error) {
        toast.error("Couldn’t start cancellation. Try again.");
        setBusy(false);
      }
    } catch {
      toast.error("Couldn’t start cancellation. Try again.");
      setBusy(false);
    }
  }

  if (state === "loading") {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-card px-4 py-6 text-sm text-muted-foreground ring-1 ring-foreground/10">
        <LoaderIcon className="size-4 animate-spin" />
        <span>Loading your plan…</span>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl bg-card px-4 py-5 text-sm ring-1 ring-foreground/10">
        <p className="text-muted-foreground">Couldn’t load your plan.</p>
        <Button variant="outline" size="sm" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }

  if (plan === null) return null;
  const paid = plan !== "free";
  const sub = activeSub(subs);
  const trialing = sub?.status === "trialing";

  return (
    <div className="flex flex-col gap-4">
      {/* Current plan card */}
      <div className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">
              Current plan
            </span>
            <div className="flex items-center gap-2">
              <span className="text-lg font-semibold text-foreground">
                {PLAN_LABELS[plan]}
              </span>
              {paid && (
                <Badge variant="secondary">
                  <CheckIcon data-icon="inline-start" />
                  {giftEndsAt && !sub
                    ? "Thank-you gift"
                    : trialing
                      ? sub.rewarded
                        ? "Thank-you reward"
                        : "Pro trial"
                      : "Active"}
                </Badge>
              )}
            </div>
            {plan === "founding" && (
              <span className="text-sm text-muted-foreground">
                3-year founding term
              </span>
            )}
            {giftEndsAt && !sub && (
              <p className="text-sm text-muted-foreground">
                Enjoy Pro until {formatBillingDate(giftEndsAt)}. No card,
                subscription, or automatic renewal. You’ll return to Free and
                keep your outline.
              </p>
            )}
            {rewardMessage && (
              <p className="text-sm text-muted-foreground">{rewardMessage}</p>
            )}
            {trialing && !sub.rewarded && sub.trialEnd && (
              <p className="text-sm text-muted-foreground">
                Without a payment method, you’ll return to Free when the trial
                ends. Choose Continue Pro to add or update a payment method in
                Stripe. Pro then renews at $5/month unless you cancel.
              </p>
            )}
            {trialing && sub.rewarded && sub.trialEnd && (
              <p className="text-sm text-muted-foreground">
                Thanks for helping fix Dotflowy. We’ve added 30 days to your
                plan.{" "}
                {sub.cancelAt || sub.cancelAtPeriodEnd
                  ? "Your cancellation still stands."
                  : "Your existing plan hasn’t changed. Stripe may call the extra time a trial. If you started a trial without a card, it won’t renew unless you add a payment method."}
              </p>
            )}
            {paid && (sub?.cancelAtPeriodEnd || sub?.cancelAt) && (
              <span className="text-sm text-amber-600 dark:text-amber-500">
                Cancellation scheduled
              </span>
            )}
          </div>
          {paid && sub?.stripeSubscriptionId && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void manageBilling()}
              disabled={busy}
            >
              {busy && <LoaderIcon className="animate-spin" />}
              {trialing && !sub.rewarded ? "Continue Pro" : "Manage billing"}
            </Button>
          )}
        </div>

        <BillingDetails />

        {plan === "free" && <UsageMeter />}

        {paid &&
          sub?.stripeSubscriptionId &&
          !sub.cancelAt &&
          !sub.cancelAtPeriodEnd && (
            <ActionButton
              onClick={() => void cancel()}
              disabled={busy}
              className="self-start text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50"
            >
              Cancel subscription
            </ActionButton>
          )}
      </div>

      {plan === "free" && <ProTrialOffer />}
      {giftEndsAt && !sub && (
        <p className="text-sm text-muted-foreground">
          Subscribing is optional. If you subscribe, you’ll keep your remaining
          gift time. Your plan renews after that unless you cancel.
        </p>
      )}

      {/* A gift is not a subscription. Deliberate Pro checkout preserves its time. */}
      {(plan === "free" || (giftEndsAt && !sub)) && (
        <UpgradePlans busy={busy} onUpgrade={upgrade} />
      )}
    </div>
  );
}

// --- Sections ----------------------------------------------------------------

function OfflineAccess({ userId }: { userId: string }) {
  const profile = useSyncExternalStore(
    subscribeOfflineProfile,
    () => (preparingOffline ? "enabling" : isOfflineTrusted(userId)),
    () => false,
  );
  const enabled = profile === true;
  const [manual, setStatus] = useState<
    "ready" | "enabling" | "removing" | "cleanupFailed" | "temporaryDraft"
  >("ready");
  const status = profile === "enabling" ? profile : manual;
  async function change(on: boolean) {
    setStatus(on ? "enabling" : "removing");
    const ok = await changeOfflineTrust(userId, on).catch(() => false);
    if (ok === "temporaryDraft") {
      setStatus(ok);
      return;
    }
    setStatus(!ok && !on ? "cleanupFailed" : "ready");
    if (!ok && on)
      toast.error(
        "Couldn’t set up offline access. Check your connection and browser storage, then try again.",
      );
  }
  const title = "Available offline";
  const busy = status === "enabling" || status === "removing";
  // Setup can take up to 30 seconds. Name it once a spinner alone has had
  // a moment; a quick change keeps the explanation in place.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), 2000);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [busy]);
  const progress =
    status === "removing"
      ? "Removing the offline copy…"
      : status === "enabling"
        ? "Preparing your offline copy…"
        : null;
  const notice =
    (busy && slow) ||
    status === "cleanupFailed" ||
    (status === "temporaryDraft" && enabled);
  return (
    <SettingRow
      title={title}
      description={
        <span
          id="offline-access-description"
          role="status"
          className="grid grid-cols-1 wrap-anywhere"
        >
          {/* Size the row from both explanations. Keep the current one in
              view while the spinner shows a quick setup or removal. */}
          <span
            className={cn(
              "col-start-1 row-start-1",
              (notice || enabled) && "invisible",
            )}
          >
            Save a copy of your outline so you can reopen it without internet.
            Anyone using this browser profile can read it without signing in.
          </span>
          <span
            className={cn(
              "col-start-1 row-start-1",
              (notice || !enabled) && "invisible",
            )}
          >
            Anyone using this browser profile can read your outline without
            signing in. Turning this off removes the copy and keeps unsynced
            edits.
          </span>
          <span className="sr-only">{progress}</span>
          <span className="col-start-1 row-start-1 empty:hidden">
            {busy && slow ? (
              <span aria-hidden>{progress}</span>
            ) : status === "temporaryDraft" && enabled ? (
              "A draft only exists in an open tab. Resolve that draft before turning off offline access."
            ) : status === "cleanupFailed" ? (
              <>
                Couldn’t remove the offline copy.{" "}
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => void change(false)}
                >
                  Try again
                </Button>
              </>
            ) : null}
          </span>
        </span>
      }
      action={
        <div className="flex items-center">
          {/* Reserve the slot so progress never rewraps the explanation. */}
          <LoaderIcon
            aria-hidden
            className={cn(
              "size-4 text-muted-foreground",
              busy ? "motion-safe:animate-spin" : "invisible",
            )}
          />
          <SettingsSwitchTarget>
            <Switch
              aria-label={title}
              aria-describedby="offline-access-description"
              checked={enabled}
              disabled={status !== "ready" && status !== "temporaryDraft"}
              onCheckedChange={(on) => void change(on)}
            />
          </SettingsSwitchTarget>
        </div>
      }
    />
  );
}

function AccountSection() {
  const { data: session } = useSession();
  const [deleteOpen, setDeleteOpen] = useState(false);
  return (
    <Section title="Account">
      <RowGroup>
        <SettingRow
          title="Signed in as"
          description={session?.user.email ?? "…"}
          action={null}
        />
        {import.meta.env.DOTFLOWY_OFFLINE_SHELL &&
          session &&
          isRecoverySession(session) && (
            <OfflineAccess userId={session.user.id} />
          )}
        <UpdateNotifications />
        <SettingRow
          title="Google sign-in"
          description="Use Google to sign in to this account."
          action={
            <Button variant="outline" size="sm" onClick={() => connectGoogle()}>
              <LinkIcon />
              Connect Google
            </Button>
          }
        />
        <SettingRow
          title="Sign out"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => signOutAndReload()}
            >
              <LogoutIcon />
              Sign out
            </Button>
          }
        />
        <SettingRow
          title="Delete account"
          description="Permanently delete your account and outline, and cancel any active subscription."
          action={
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setDeleteOpen(true)}
            >
              <TrashIcon />
              Delete account…
            </Button>
          }
        />
      </RowGroup>
      <DeleteAccountDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
    </Section>
  );
}

/** `plan` is null until the shared subscription fetch resolves (or if it failed);
 *  the free-tier nudge only shows once we KNOW the account is free. */
function ConnectionsSection() {
  const membership = useMembership();
  const { plan } = membership;
  const [connectOpen, setConnectOpen] = useState(false);
  const [cliOpen, setCliOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const free = plan === "free";
  const canReadOutline = !!membershipPermissions(membership)?.("agent.use");
  const hash = useLocation({ select: (location) => location.hash });
  const [open, setOpen] = useState<string[]>(() =>
    hash === "authorized-apps" || hash === "capture-keys" ? ["access"] : [],
  );
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        if (
          toLocation.pathname === "/settings" &&
          (toLocation.hash === "authorized-apps" ||
            toLocation.hash === "capture-keys")
        ) {
          setOpen((current) => [...new Set([...current, "access"])]);
        }
      }),
    [router],
  );

  return (
    <Section
      title="Connections"
      description="Use Dotflowy with other apps, shortcuts, and scripts."
    >
      <Accordion
        multiple
        value={open}
        onValueChange={(value) => setOpen(value.map(String))}
        className="gap-4"
      >
        <AccordionItem value="setup" appearance="panel">
          <AccordionTrigger
            aria-label="Set up connections"
            appearance="panel"
            className="group"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span>Set up</span>
              <span className="text-sm font-normal text-muted-foreground">
                Connect an app, use the command line, or add an Apple Shortcut.
              </span>
            </span>
            <span
              aria-hidden="true"
              className="text-xs font-normal text-muted-foreground"
            >
              {open.includes("setup") ? "Collapse" : "Expand"}
            </span>
          </AccordionTrigger>
          <AccordionContent appearance="divided">
            <SettingRow
              icon={<PlugIcon />}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  Connect apps (MCP)
                  <Badge variant="secondary">
                    {plan && !free
                      ? "Included in your plan"
                      : "Pro and Founding"}
                  </Badge>
                </span>
              }
              description="Let apps like ChatGPT, Claude, Cursor, and VS Code search and edit your outline."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={plan === null}
                  onClick={() =>
                    free ? openMembership("connections") : setConnectOpen(true)
                  }
                >
                  {free ? "See plans" : "Set up apps"}
                </Button>
              }
            />
            <SettingRow
              icon={<TerminalIcon />}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  Command line (CLI)
                  <Badge variant="secondary">
                    {canReadOutline
                      ? "Included in your plan"
                      : "Feedback on every plan"}
                  </Badge>
                </span>
              }
              description="Send feedback from your terminal on any plan. With Pro or Founding, you can also work with your outline from the terminal or a script."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={plan === null}
                  onClick={() => setCliOpen(true)}
                >
                  Set up CLI
                </Button>
              }
            />
            <SettingRow
              icon={<SmartphoneIcon />}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  Apple Shortcut <Badge variant="secondary">All plans</Badge>
                </span>
              }
              description="Use the Share menu on your iPhone or Mac to send text and links to today’s note."
              action={
                <Button variant="outline" size="sm" onClick={openAppleShortcut}>
                  Set up shortcut
                </Button>
              }
            />
            {free && (
              <p className="bg-card px-4 py-3 text-sm text-muted-foreground">
                With Pro or Founding, try asking a connected app to find an
                idea, organize meeting notes, or add a task to today’s note.
              </p>
            )}
          </AccordionContent>
        </AccordionItem>
        <AccordionItem value="access" appearance="panel">
          <AccordionTrigger aria-label="Connection access" appearance="panel">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span>Access</span>
              <span className="text-sm font-normal text-muted-foreground">
                See which apps and API keys have access to your outline.
              </span>
            </span>
            <span
              aria-hidden="true"
              className="text-xs font-normal text-muted-foreground"
            >
              {open.includes("access") ? "Collapse" : "Expand"}
            </span>
          </AccordionTrigger>
          <AccordionContent keepMounted appearance="card">
            <McpConnections />
            <div id="capture-keys" className="scroll-mt-20 p-4">
              <ApiKeysSettings open={keysOpen} onOpenChange={setKeysOpen} />
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <McpConnectDialog open={connectOpen} onOpenChange={setConnectOpen} />
      <CliSetupDialog
        open={cliOpen}
        onOpenChange={setCliOpen}
        canReadOutline={canReadOutline}
      />
    </Section>
  );
}

const experimentIds = [
  "sandbar-stream",
  "voicenotes",
  "allo-font",
  "day-stream",
];

/** Opt-in features that are still being tested. The switch is a synced
 *  discovery gate, not authorization: the server still checks the plan, and an
 *  existing connection keeps working until it is disconnected. */
function ExperimentsSection({ plan }: { plan: PlanName | null }) {
  const hash = useLocation({ select: (location) => location.hash });
  const { preferences, disabled, save } = useDailyOptions();
  const [saving, setSaving] = useState(false);
  const [streamOpen, setStreamOpen] = useState(hash === "sandbar-stream");
  const [stream, setStream] = useState<
    (CaptureKeyEntry & { expired: boolean }) | null
  >(null);
  const free = plan === "free";
  const enabled = preferences.sandbarStream;
  const typeface = useTypeface();
  const [savingFont, setSavingFont] = useState(false);
  // Which experiment rows show their options. A link to one opens it.
  const [open, setOpen] = useState<string[]>(
    experimentIds.includes(hash) ? [hash] : [],
  );
  useEffect(() => {
    // On a cold start the browser looks for the anchor before Settings mounts.
    if (hash === "voicenotes") document.getElementById(hash)?.scrollIntoView();
  }, [hash]);
  const setRowOpen = (id: string, on: boolean) =>
    setOpen((current) =>
      on ? [...new Set([...current, id])] : current.filter((v) => v !== id),
    );
  const toggleFont = (on: boolean) => {
    setSavingFont(true);
    // Turning Allo on opens its options, so the knobs are one step away. The
    // save is optimistic, and TypefaceSync paints the account's switch.
    setRowOpen("allo-font", on);
    void Effect.runPromise(
      Effect.tryPromise(() => setAppearanceToggle("alloFont", on)).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error(
              "Couldn’t save the Allo font. Your previous setting is back.",
            ),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSavingFont(false))),
      ),
    );
  };
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        if (toLocation.pathname !== "/settings") return;
        const { hash } = toLocation;
        if (hash === "sandbar-stream") setStreamOpen(true);
        if (experimentIds.includes(hash)) setRowOpen(hash, true);
      }),
    [router],
  );
  useEffect(() => {
    if (plan === null || !enabled) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/keys", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        // SAFETY: This is the metadata-only GET /api/keys contract.
        const body = (await response.json()) as { keys: CaptureKeyEntry[] };
        const entry = body.keys.find(
          (key) => key.captureSource === "sandbar-stream",
        );
        setStream(
          entry ? { ...entry, expired: entry.expiresAt <= Date.now() } : null,
        );
      } catch {
        // The row falls back to its setup copy; the dialog reports errors.
      }
    }
    void load();
    window.addEventListener("dotflowy:api-keys-changed", load);
    return () => {
      controller.abort();
      window.removeEventListener("dotflowy:api-keys-changed", load);
    };
  }, [plan, enabled]);

  const toggle = (on: boolean) => {
    setSaving(true);
    setRowOpen("sandbar-stream", on);
    void Effect.runPromise(
      Effect.tryPromise(() => setAppearanceToggle("sandbarStream", on)).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error(
              "Couldn’t save Sandbar Stream. Your previous setting is back.",
            ),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSaving(false))),
      ),
    );
  };

  return (
    <div id="experiments">
      <Section
        title="Experiments"
        description="Try features we’re still working on. Your choices apply across your devices."
      >
        <Accordion
          multiple
          value={open}
          onValueChange={(value) => setOpen(value.map(String))}
          appearance="panel"
        >
          <CollapsibleSettingRow
            id="sandbar-stream"
            icon={
              <span
                aria-hidden="true"
                className="inline-block size-7 bg-current"
                style={{
                  mask: `url("${sandbarMask}") center / contain no-repeat`,
                }}
              />
            }
            title={
              <span className="flex flex-wrap items-center gap-2">
                Sandbar Stream
                <Badge variant="secondary">Pro and Founding</Badge>
              </span>
            }
            description={
              <>
                Send what you save in Stream to today’s daily note.
                <span className="mt-1 block text-xs">
                  Turning this off only hides setup. To stop captures, choose
                  Manage connection → Disconnect or revoke the key under
                  Connections → Access.
                </span>
              </>
            }
            switchLabel="Try Sandbar Stream"
            optionsLabel="Sandbar Stream options"
            checked={enabled}
            expandable={enabled}
            disabled={!preferences.ready || saving}
            onCheckedChange={toggle}
          >
            <SettingRow
              title="Connection"
              description={
                !stream
                  ? free
                    ? "Connect Stream with Pro or Founding."
                    : "Stream isn’t connected yet."
                  : free
                    ? "Captures are paused. You’ll need Pro or Founding to resume."
                    : stream.expired
                      ? "Your key expired. Replace it to receive new captures."
                      : stream.lastCaptureAt
                        ? `Last capture: ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(stream.lastCaptureAt)}`
                        : "Waiting for your first capture."
              }
              action={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={
                    stream
                      ? "Manage connection for Sandbar Stream"
                      : free
                        ? "See plans for Sandbar Stream"
                        : "Set up Stream"
                  }
                  disabled={plan === null}
                  onClick={() =>
                    free && !stream
                      ? openMembership("connections")
                      : setStreamOpen(true)
                  }
                >
                  {stream
                    ? "Manage connection"
                    : free
                      ? "See plans"
                      : "Set up Stream"}
                </Button>
              }
            />
          </CollapsibleSettingRow>
          <VoicenotesPreview plan={plan} />
          <CollapsibleSettingRow
            id="allo-font"
            title="Allo font"
            description="Try Allo instead of Geist. Adjust the weight, roundness, and letter shapes. The first download is about 200 KB."
            switchLabel="Try the Allo font"
            optionsLabel="Allo font options"
            checked={preferences.alloFont}
            expandable={preferences.alloFont}
            disabled={!preferences.ready || savingFont}
            onCheckedChange={toggleFont}
          >
            <div className="p-4">
              <TypefacePicker value={typeface} />
            </div>
          </CollapsibleSettingRow>
          <CollapsibleSettingRow
            id="day-stream"
            title="Day Stream"
            description={
              preferences.daily
                ? "Scroll from one daily note to the next. Looking at an empty day won’t create a note."
                : "Turn on Daily notes under Plugins to use Day Stream."
            }
            switchLabel="Try Day Stream"
            optionsLabel="Day Stream options"
            checked={preferences.dayStream}
            expandable={preferences.dayStream}
            disabled={disabled}
            onCheckedChange={(on) => {
              setRowOpen("day-stream", on);
              save(() => setDailyToggle("dayStream", on), "Day Stream");
            }}
          >
            <SettingsOptionRow
              title="Empty days"
              description="Show each empty day, group empty days in a row, or skip them."
            >
              <Segmented<EmptyDaysMode>
                label="Empty days"
                value={preferences.emptyDays}
                disabled={disabled || !preferences.dayStream}
                onChange={(mode) =>
                  save(() => setEmptyDaysMode(mode), "how empty days show")
                }
                options={[
                  { value: "show", label: "Show" },
                  { value: "fold", label: "Group" },
                  { value: "skip", label: "Skip" },
                ]}
              />
            </SettingsOptionRow>
          </CollapsibleSettingRow>
        </Accordion>
      </Section>
      <WebhookSetupDialog
        source="sandbar-stream"
        open={streamOpen}
        onOpenChange={setStreamOpen}
        plan={plan}
      />
    </div>
  );
}

const sections = [
  { id: "appearance", title: "Appearance", icon: PaletteIcon },
  { id: "editor", title: "Editor", icon: MonitorIcon },
  { id: "plugins", title: "Plugins", icon: PuzzleIcon },
  { id: "connections", title: "Connections", icon: PlugIcon },
  { id: "experiments", title: "Experiments", icon: SparklesIcon },
  { id: "account", title: "Account", icon: UserIcon },
  { id: "billing", title: "Plan & billing", icon: ShieldCheckIcon },
  { id: "data", title: "Data", icon: DownloadIcon },
];

function SettingsPage() {
  const subscriptions = useMembership();
  const navigate = Route.useNavigate();
  const [current, setCurrent] = useState("appearance");

  function jumpToSection(id: string) {
    document
      .getElementById(id)
      ?.querySelector("h2")
      ?.focus({ preventScroll: true });
    void navigate({ hash: id });
  }

  useEffect(() => {
    if (
      !window.location.hash &&
      new URLSearchParams(window.location.search).has("checkout")
    ) {
      void navigate({ hash: "billing", search: true, replace: true });
    }
  }, [navigate]);

  useEffect(() => {
    const items = sections
      .map(({ id }) => document.getElementById(id)!)
      .reverse();
    function updateSection() {
      const atEnd =
        window.scrollY + window.innerHeight >=
        document.documentElement.scrollHeight - 1;
      const active = atEnd
        ? items[0]
        : items.find(
            (item) =>
              item.getBoundingClientRect().top <= window.innerHeight / 3,
          );
      setCurrent(active?.id ?? "appearance");
    }
    updateSection();
    window.addEventListener("scroll", updateSection);
    window.addEventListener("resize", updateSection);
    return () => {
      window.removeEventListener("scroll", updateSection);
      window.removeEventListener("resize", updateSection);
    };
  }, []);

  return (
    <main className="min-h-dvh bg-background">
      <header className="sticky top-[env(titlebar-area-height,0px)] z-10 bg-background">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-3 sm:px-6">
          <Button
            variant="outline"
            size="icon"
            appearance="raised"
            className="[@media(pointer:coarse)]:size-11"
            nativeButton={false}
            render={<Link to="/" />}
            aria-label="Back to outline"
          >
            <ArrowLeftIcon />
          </Button>
          <h1 className="text-base font-semibold">Settings</h1>
          <NativeSelect
            aria-label="Jump to section"
            value={current}
            onChange={(event) => jumpToSection(event.target.value)}
            size="lg"
            className="ms-auto md:hidden"
          >
            {sections.map(({ id, title }) => (
              <NativeSelectOption key={id} value={id}>
                {title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </header>

      <div className="mx-auto flex max-w-4xl items-start gap-10 px-4 pt-4 pb-20 sm:px-6 md:pt-6">
        <nav
          aria-label="Settings sections"
          className="sticky top-[calc(5rem+env(titlebar-area-height,0px))] hidden max-h-[calc(100dvh-6rem)] w-44 shrink-0 flex-col gap-1 overflow-y-auto md:flex"
        >
          {sections.map(({ id, title, icon: Icon }) => (
            <Button
              key={id}
              variant="ghost"
              onClick={() => jumpToSection(id)}
              aria-current={current === id ? "location" : undefined}
              appearance="navigation"
              className={cn(
                "h-10 justify-start gap-3 [@media(pointer:coarse)]:min-h-11",
                id === "account" && "mt-4",
              )}
            >
              <Icon />
              {title}
            </Button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-12 [&>div]:scroll-mt-[calc(5rem+env(titlebar-area-height,0px))]">
          <AppearanceSection />
          <EditorSettings />
          <div id="plugins">
            <PluginsSection />
          </div>
          <div id="connections">
            <ConnectionsSection />
          </div>
          <ExperimentsSection plan={subscriptions.plan} />
          <div id="account">
            <AccountSection />
          </div>
          <div id="billing">
            <Section title="Plan & billing">
              <PlanBilling {...subscriptions} />
            </Section>
          </div>
          <div id="data">
            <DataSection />
          </div>
        </div>
      </div>
    </main>
  );
}
