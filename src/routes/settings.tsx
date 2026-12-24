import {
  createFileRoute,
  Link,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { Effect } from "effect";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import {
  ArrowLeftIcon,
  AttachmentIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  FileUploadIcon,
  LinkIcon,
  LoaderIcon,
  LogoutIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PlugIcon,
  PuzzleIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  SunIcon,
  TerminalIcon,
  TrashIcon,
  UserIcon,
} from "@/lib/icons";

import { openAppleShortcut } from "../components/apple-shortcut-opener";
import { BillingDetails } from "../components/billing-details";
import {
  ApiKeysSettings,
  type CaptureKeyEntry,
} from "../components/capture-keys-dialog";
import { CliSetupDialog } from "../components/cli-setup-dialog";
import {
  COLOR_THEMES,
  colorThemeLabel,
  isCustomTheme,
  customThemeToReopen,
  setColorTheme,
  useColorTheme,
  endColorThemePreview,
  useColorThemePreview,
  type ColorThemeId,
} from "../components/color-theme";
import { CustomThemePicker } from "../components/custom-theme-picker";
import { DeleteAccountDialog } from "../components/delete-account-dialog";
import { McpConnectDialog } from "../components/mcp-connect-dialog";
import { McpConnections } from "../components/mcp-connections";
import { UpgradePlans } from "../components/membership-dialog";
import { openMembership } from "../components/membership-opener";
import { openOpmlImport } from "../components/opml-import-opener";
import { ProTrialOffer } from "../components/pro-trial-offer";
import {
  SettingsOptionRow,
  SettingsSwitchTarget,
} from "../components/settings-option-row";
import { useTextSize, type TextSize } from "../components/text-size-provider";
import { useTheme } from "../components/theme-provider";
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
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuRadioGroup,
  ResponsiveMenuRadioItem,
  ResponsiveMenuSeparator,
  ResponsiveMenuTrigger,
} from "../components/ui/responsive-menu";
import { Switch } from "../components/ui/switch";
import { UpdateNotifications } from "../components/update-notifications";
import { VoicenotesPreview } from "../components/voicenotes-preview";
import { WebhookSetupDialog } from "../components/webhook-setup-dialog";
import { formatBillingDate } from "../data/billing";
import { parseCustomTheme, seedColor } from "../data/custom-theme";
import {
  resetTips,
  retryEditorFeatures,
  setAppearanceToggle,
  setDailyToggle,
  setEditorFeature,
  setEmptyDaysMode,
  setExternalEmbeds,
  setWeekStart,
  useEditorFeatures,
  type AppearanceToggle,
  type EditorFeature,
  type EmptyDaysMode,
} from "../data/editor-features";
import { changeOfflineTrust } from "../data/editor-recovery";
import {
  checkoutError,
  startCheckout,
  useMembership,
} from "../data/membership";
import { useNodeCount } from "../data/node-count";
import {
  isOfflineTrusted,
  isRecoverySession,
  preparingOffline,
  subscribeOfflineProfile,
} from "../data/offline-shell";
import {
  copyOutlineAsMarkdown,
  exportOutlineAsOpml,
} from "../data/outline-actions";
import { firstUserId } from "../data/outline-api";
import { membershipPermissions } from "../data/permissions";
import { FREE_NODE_LIMIT, PLAN_LABELS, type PlanName } from "../data/plans";
import { childrenOf } from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import { isDemoBoot } from "../demo/backend";
import {
  connectGoogle,
  signOutAndReload,
  subscription,
  useSession,
} from "../lib/auth-client";
import { cn } from "../lib/utils";
import { FocusSettings } from "../plugins/focus/settings";
import { ImageStorage } from "../plugins/images/settings";

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});

async function copyWholeOutlineMarkdown() {
  if (childrenOf(getTreeIndex(), null).length === 0) {
    toast("Nothing to copy yet. Add a bullet first.");
    return;
  }
  await copyOutlineAsMarkdown(null);
}

function exportWholeOutlineOpml() {
  const index = getTreeIndex();
  if (childrenOf(index, null).length === 0) {
    toast("Nothing to export yet. Add a bullet first.");
    return;
  }
  exportOutlineAsOpml(null);
}

// --- Small presentational primitives -----------------------------------------

/** A titled section: a quiet uppercase-ish label, optional caption, then body. */
function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 tabIndex={-1} className="text-xl font-semibold tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

/** A bordered container that stacks {@link SettingRow}s with divider lines. */
function RowGroup({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-2xl shadow-xs ring-1 ring-foreground/10">
      {children}
    </div>
  );
}

/** A switch row whose options open in place under a chevron, as plugins and
 *  experiments do. `expandable` says when there are options to show. Use
 *  inside an Accordion. */
function CollapsibleSettingRow({
  id,
  icon,
  title,
  description,
  switchLabel,
  optionsLabel,
  checked,
  expandable,
  disabled,
  onCheckedChange,
  children,
}: {
  id: string;
  icon?: ReactNode;
  title: ReactNode;
  description: ReactNode;
  switchLabel: string;
  optionsLabel: string;
  checked: boolean;
  expandable: boolean;
  disabled: boolean;
  onCheckedChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  const summary = (
    <span className="flex min-w-0 items-start gap-3 text-start">
      {icon && (
        <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
      )}
      <span id={`${id}-description`} className="flex min-w-0 flex-col">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <span className="mt-0.5 text-sm font-normal text-muted-foreground">
          {description}
        </span>
      </span>
    </span>
  );
  return (
    <AccordionItem value={id} id={id} className="scroll-mt-20">
      <div className="flex items-center gap-1 bg-card pe-4 [&>h3]:min-w-0 [&>h3]:flex-1">
        {expandable ? (
          <AccordionTrigger aria-label={optionsLabel} appearance="section">
            {summary}
          </AccordionTrigger>
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 ps-4">
            {summary}
            {/* Keeps the switch aligned with the open state's chevron. */}
            <span aria-hidden="true" className="size-4 shrink-0" />
          </div>
        )}
        <SettingsSwitchTarget>
          <Switch
            aria-label={switchLabel}
            aria-describedby={`${id}-description`}
            checked={checked}
            disabled={disabled}
            onCheckedChange={onCheckedChange}
          />
        </SettingsSwitchTarget>
      </div>
      {expandable && (
        <AccordionContent appearance="flush">
          <div className="divide-y divide-border border-t bg-muted/30">
            {children}
          </div>
        </AccordionContent>
      )}
    </AccordionItem>
  );
}

/** One label/description on the left, an action control on the right. */
function SettingRow({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 bg-card px-4 py-3 has-[[data-slot=switch]]:flex-nowrap sm:flex-nowrap">
      <div className="flex min-w-0 items-start gap-3">
        {icon && (
          <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">{title}</div>
          {description && (
            <div className="mt-0.5 text-sm text-muted-foreground">
              {description}
            </div>
          )}
        </div>
      </div>
      <div className="ms-auto shrink-0">{action}</div>
    </div>
  );
}

/** A radio-style segmented control (theme, text size, plugin options). */
function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled = false,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  label: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex items-center gap-0.5 rounded-full bg-muted p-1"
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <ActionButton
            key={o.value}

            role="radio"
            aria-checked={active}
            disabled={disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-(length:--text-compact) font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11 max-md:min-w-11",
              active
                ? "bg-background text-foreground shadow-sm ring-1 ring-foreground/10"
                : "text-muted-foreground hover:text-foreground",
              disabled && "cursor-not-allowed opacity-60",
            )}
          >
            {o.label}
          </ActionButton>
        );
      })}
    </div>
  );
}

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
  const { count, ready } = useNodeCount();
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

function DataSection() {
  const { data: session } = useSession();
  const showStorage = useLocation({
    select: (location) => location.hash === "attachment-storage",
  });
  // On a direct settings load AuthGate pins this session in its layout effect.
  const account = firstUserId ?? session?.user.id;
  return (
    <Section
      title="Data"
      description="Bring notes into Dotflowy or take a copy of your outline with you."
    >
      <RowGroup>
        <SettingRow
          icon={<FileUploadIcon />}
          title="Import OPML"
          description="Import an OPML file from Workflowy or another app. We’ll add it under a new bullet at the bottom of your outline and leave your existing notes alone."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => openOpmlImport()}
            >
              Choose OPML file…
            </Button>
          }
        />
        {!isDemoBoot() && (
          <>
            <SettingRow
              icon={<DownloadIcon />}
              title="Export with attachments"
              description="Download your synced outline as Markdown in a ZIP file with original files and images as saved in Dotflowy. Images may be smaller than the originals."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  nativeButton={false}
                  render={
                    <a
                      href={
                        account
                          ? `/api/images/export.zip?expectedAccount=${encodeURIComponent(account)}`
                          : undefined
                      }
                      download
                    />
                  }
                >
                  Download ZIP
                </Button>
              }
            />
            <SettingRow
              icon={<AttachmentIcon />}
              title="Attachment storage"
              description="Check your usage, restore removed files and images or delete them permanently."
              action={<ImageStorage showStorage={showStorage} />}
            />
          </>
        )}
        <SettingRow
          icon={<DownloadIcon />}
          title="Export OPML"
          description="Download your entire outline as an OPML file."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={exportWholeOutlineOpml}
            >
              Export OPML
            </Button>
          }
        />
        <SettingRow
          icon={<CopyIcon />}
          title="Copy as Markdown"
          description="Copy your entire outline as a Markdown list to paste into another app."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyWholeOutlineMarkdown()}
            >
              Copy as Markdown
            </Button>
          }
        />
      </RowGroup>
    </Section>
  );
}

/** Daily notes options. Week start stays available while Daily notes
 *  is off; the presentation options are disabled until it is on.
 *  Account-wide and optimistic; a failed save rolls back and says so. */
function useDailyOptions() {
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState(false);
  const disabled = !preferences.ready || !preferences.daily || saving;
  const save = (run: () => Promise<void>, label: string) => {
    setSaving(true);
    void run()
      .catch(() =>
        toast.error(`Couldn’t save ${label}. Your previous setting is back.`),
      )
      .finally(() => setSaving(false));
  };
  return { preferences, disabled, save };
}

function DailyNotesOptions() {
  const { preferences, disabled, save } = useDailyOptions();
  return (
    <>
      <SettingsOptionRow
        title="Week starts on"
        description="Changing this regroups the days in your Daily calendar into new weeks."
      >
        <span aria-live="polite" className="contents">
          {preferences.weekStartSaving ? (
            <LoaderIcon
              className="size-4 animate-spin text-muted-foreground"
              aria-label="Updating your Daily calendar…"
            />
          ) : null}
        </span>
        <Segmented
          label="Week starts on"
          value={preferences.weekStart}
          disabled={!preferences.ready || preferences.weekStartSaving}
          onChange={(weekStart) => {
            void setWeekStart(weekStart)
              .then(() =>
                toast.success(
                  `Weeks now start on ${weekStart === "sunday" ? "Sunday" : "Monday"}.`,
                ),
              )
              .catch(() =>
                toast.error(
                  "Couldn’t confirm the first day of the week. Check your calendar and try again.",
                ),
              );
          }}
          options={[
            { value: "sunday", label: "Sunday" },
            { value: "monday", label: "Monday" },
          ]}
        />
      </SettingsOptionRow>
      <SettingsOptionRow
        title="Start on Today"
        description="Open today’s note when you launch Dotflowy. If it doesn’t exist, create it."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Start on Today"
            checked={preferences.startOnToday}
            disabled={disabled}
            onCheckedChange={(on) =>
              save(() => setDailyToggle("startOnToday", on), "Start on Today")
            }
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
      <SettingsOptionRow
        title="Show week strip"
        description="Show the days of the week above each daily note."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Show week strip"
            checked={preferences.weekStrip}
            disabled={disabled}
            onCheckedChange={(on) =>
              save(() => setDailyToggle("weekStrip", on), "the week strip")
            }
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
    </>
  );
}

/** Embeds' one option: account-wide consent to contact providers.
 *  It stays switchable while Embeds is off so a
 *  revocation is always reachable. */
function ExternalEmbedsOption() {
  const preferences = useEditorFeatures();
  const [revokeFailed, setRevokeFailed] = useState(false);
  const saveConsent = (enabled: boolean) => {
    setRevokeFailed(false);
    void setExternalEmbeds(enabled).catch(() => {
      setRevokeFailed(!enabled);
      toast.error(
        enabled
          ? "Couldn’t turn on external embeds. They’re still off in this tab."
          : "Couldn’t turn off external embeds for your account. Try again.",
      );
    });
  };
  return (
    <>
      <SettingsOptionRow
        title="Load external embeds automatically"
        description="When Embeds is on, load content from other sites on all your signed-in devices. Those sites may use cookies or track your activity."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Load external embeds automatically"
            checked={preferences.externalEmbeds}
            disabled={!preferences.ready || preferences.externalEmbedsSaving}
            onCheckedChange={saveConsent}
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
      {revokeFailed && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 py-2 ps-8 pe-4 text-sm text-muted-foreground"
        >
          Embeds are off in this tab. Other devices may still load them.
          <Button
            variant="ghost"
            size="sm"
            disabled={preferences.externalEmbedsSaving}
            onClick={() => saveConsent(false)}
          >
            Try again
          </Button>
        </div>
      )}
    </>
  );
}

const PLUGINS: {
  id: EditorFeature;
  /** The `/settings#…` anchor that opens this plugin's options. */
  anchor: string;
  name: string;
  description: string;
  off: string;
  Options?: () => ReactNode;
}[] = [
  {
    id: "bible",
    anchor: "bible",
    name: "Bible references",
    description:
      "Turn references like John 3:16 into links to the passage on route.bible.",
    off: "References stay as plain text.",
  },
  {
    id: "daily",
    anchor: "daily",
    name: "Daily notes",
    description:
      "Open Today to write about your day, or pick another date on the calendar.",
    off: "Your daily notes stay in your outline.",
    Options: DailyNotesOptions,
  },
  {
    id: "embeds",
    anchor: "embeds",
    name: "Embeds",
    description:
      "View supported videos, posts, and other content right in your outline.",
    off: "Your embeds still work as links.",
    Options: ExternalEmbedsOption,
  },
  {
    id: "focusSessions",
    anchor: "focus",
    name: "Focus sessions",
    description:
      "Set a timer for one bullet at a time, with Pomodoro breaks between rounds.",
    off: "The timer and its commands are hidden.",
    Options: FocusSettings,
  },
];

/** The plugin opened by `/settings#<anchor>`, if any. */
function anchoredPlugin(anchor: string): string[] {
  return PLUGINS.some((p) => p.Options && p.anchor === anchor) ? [anchor] : [];
}

/** Every optional plugin as one row: name, description, and an account-wide
 *  switch. A plugin with options opens them in place; only one opens at a
 *  time, and all start closed unless the URL names one. */
function PluginsSection() {
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState<EditorFeature | null>(null);
  // Follow the router's hash, so a link to `#embeds` opens Embeds even when
  // Settings is already showing.
  const hash = useLocation({ select: (location) => location.hash });
  const [open, setOpen] = useState<string[]>(() => anchoredPlugin(hash));
  const [openedHash, setOpenedHash] = useState(hash);
  if (hash !== openedHash) {
    setOpenedHash(hash);
    setOpen(anchoredPlugin(hash));
  }

  const toggle = (feature: EditorFeature, name: string, enabled: boolean) => {
    setSaving(feature);
    void Effect.runPromise(
      Effect.tryPromise(() => setEditorFeature(feature, enabled)).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error(
              `Couldn’t save ${name}. Your previous setting is back.`,
            ),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSaving(null))),
      ),
    );
  };

  return (
    <Section
      title="Plugins"
      description="Choose which tools appear on all your devices. Turning one off keeps your notes."
    >
      <Accordion
        value={open}
        onValueChange={(value) => setOpen(value.map(String))}
        appearance="raised"
      >
        {PLUGINS.map(({ id, anchor, name, description, off, Options }) => {
          const enabled = preferences[id];
          return (
            <CollapsibleSettingRow
              key={id}
              id={anchor}
              title={name}
              description={
                <>
                  {description}
                  {!enabled && (
                    <span className="mt-1 block text-xs">Off. {off}</span>
                  )}
                </>
              }
              switchLabel={name}
              optionsLabel={`${name} options`}
              checked={enabled}
              expandable={!!Options}
              disabled={!preferences.ready || saving !== null}
              onCheckedChange={(next) => toggle(id, name, next)}
            >
              {Options && <Options />}
            </CollapsibleSettingRow>
          );
        })}
      </Accordion>
      {!preferences.ready && (
        <p role="status" className="text-sm text-muted-foreground">
          {preferences.error ? (
            <>
              Couldn’t load your plugin settings.{" "}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void Effect.runPromise(
                    Effect.tryPromise(() => retryEditorFeatures()).pipe(
                      Effect.catch(() =>
                        Effect.sync(() =>
                          toast.error("Couldn’t load your plugin settings."),
                        ),
                      ),
                    ),
                  );
                }}
              >
                Retry
              </Button>
            </>
          ) : (
            "Loading your plugin settings…"
          )}
        </p>
      )}
    </Section>
  );
}

/** A theme's swatch: a preset's page and primary, or a custom theme's first
 *  and second colors. */
function ThemeSwatch({ id }: { id: ColorThemeId }) {
  const seed = parseCustomTheme(id);
  let background: string;
  if (seed) {
    const dark = document.documentElement.classList.contains("dark");
    const first = seedColor(seed.h, seed.c, dark);
    const second = seed.second
      ? seedColor(seed.second.h, seed.second.c, dark)
      : first;
    background = `linear-gradient(135deg, ${second} 50%, ${first} 50%)`;
  } else {
    const swatch = COLOR_THEMES.find((t) => t.id === id)?.swatch;
    background = swatch
      ? `linear-gradient(135deg, ${swatch[0]} 50%, ${swatch[1]} 50%)`
      : "transparent";
  }
  return (
    <span
      aria-hidden="true"
      className="size-3 shrink-0 rounded-full ring-1 ring-foreground/15"
      style={{ background }}
    />
  );
}

function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const colorTheme = useColorTheme();
  const preview = useColorThemePreview();
  const membership = useMembership();
  const customTheme = isCustomTheme(colorTheme)
    ? colorTheme
    : customThemeToReopen();
  const can = membershipPermissions(membership);
  const locked = (id: ColorThemeId) =>
    !!can && !can("theme.save", { theme: id });
  const { textSize, setTextSize } = useTextSize();
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState<
    Partial<Record<AppearanceToggle, boolean>>
  >({});
  const toggle = (name: AppearanceToggle, label: string, enabled: boolean) => {
    setSaving((s) => ({ ...s, [name]: true }));
    void Effect.runPromise(
      Effect.tryPromise(() => setAppearanceToggle(name, enabled)).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error(
              `Couldn’t save ${label}. Your previous setting is back.`,
            ),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => setSaving((s) => ({ ...s, [name]: false }))),
        ),
      ),
    );
  };
  return (
    <div id="appearance">
      <Section title="Appearance">
        <RowGroup>
          {/* The color theme: one row like Mode, with the choices
            in a menu (a sheet on narrow screens). */}
          <div className="flex flex-col gap-3 bg-card px-4 py-3">
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                Theme
                <Badge variant="secondary">
                  {membership.state === "ready" && membership.plan !== "free"
                    ? "All themes included"
                    : "More themes with Pro"}
                </Badge>
              </div>
              <ResponsiveMenu title="Theme">
                <ResponsiveMenuTrigger
                  aria-label={`Theme, ${colorThemeLabel(colorTheme)}`}
                  disabled={membership.state !== "ready"}
                  render={<Button variant="secondary" />}
                  className="h-10 max-w-48 gap-2 max-md:min-h-11 max-md:max-w-[55%]"
                >
                  <ThemeSwatch id={colorTheme} />
                  <span className="truncate">
                    {colorThemeLabel(colorTheme)}
                  </span>
                  <ChevronDownIcon className="text-muted-foreground" />
                </ResponsiveMenuTrigger>
                <ResponsiveMenuContent align="end" className="w-56">
                  <ResponsiveMenuRadioGroup
                    value={colorTheme}
                    // SAFETY: every item's value is a preset id or customTheme.
                    onValueChange={(id) => setColorTheme(id as ColorThemeId)}
                  >
                    {COLOR_THEMES.map((t) => (
                      <ResponsiveMenuRadioItem
                        key={t.id}
                        value={t.id}
                        aria-label={
                          locked(t.id)
                            ? `${t.label}, preview with Pro or Founding`
                            : t.label
                        }
                      >
                        <ThemeSwatch id={t.id} />
                        {t.label}
                      </ResponsiveMenuRadioItem>
                    ))}
                    <ResponsiveMenuSeparator />
                    {/* One custom slot that reopens this device's last custom
                      theme. */}
                    <ResponsiveMenuRadioItem
                      value={customTheme}
                      aria-label={`Custom, ${colorThemeLabel(customTheme)}${
                        locked(customTheme)
                          ? ", preview with Pro or Founding"
                          : ""
                      }`}
                    >
                      <ThemeSwatch id={customTheme} />
                      Custom
                      <span className="truncate text-muted-foreground">
                        {colorThemeLabel(customTheme)}
                      </span>
                    </ResponsiveMenuRadioItem>
                  </ResponsiveMenuRadioGroup>
                </ResponsiveMenuContent>
              </ResponsiveMenu>
            </div>
            {isCustomTheme(colorTheme) && (
              <CustomThemePicker
                value={colorTheme}
                disabled={membership.state !== "ready"}
              />
            )}
            {preview ? (
              <div
                className="flex flex-col gap-3 rounded-3xl bg-muted p-3"
                role="status"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="ps-1 text-sm font-medium">
                    Previewing {colorThemeLabel(preview)}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="max-md:min-h-11"
                    onClick={endColorThemePreview}
                  >
                    End preview
                  </Button>
                </div>
                <div className="theme-preview min-h-56 rounded-2xl bg-background p-5 text-(length:--text-reading-default) leading-relaxed text-foreground">
                  <p className="mb-3 text-xl font-semibold tracking-tight">
                    Weekend at the lake
                  </p>
                  <ul className="list-disc ps-5 marker:text-muted-foreground">
                    <li>
                      Plan the hike
                      <ul className="my-1 list-disc border-s ps-6">
                        <li>Pick a trail</li>
                        <li>Pack binoculars</li>
                      </ul>
                    </li>
                    <li>Watch the sunset</li>
                  </ul>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                  <p className="text-sm text-muted-foreground">
                    Your saved theme won’t change.
                  </p>
                  <Button
                    size="sm"
                    className="max-md:min-h-11"
                    onClick={() => openMembership("themes")}
                  >
                    See plans
                  </Button>
                </div>
              </div>
            ) : membership.plan === "free" ? (
              <p className="text-sm text-muted-foreground">
                Dotflowy is the free theme. Preview any other theme before you
                subscribe.
              </p>
            ) : null}
            {membership.state === "error" && (
              <p role="alert" className="text-sm text-muted-foreground">
                Couldn’t load your plan.{" "}
                <ActionButton className="underline" onClick={membership.reload}>
                  Try again
                </ActionButton>
              </p>
            )}
          </div>
          <SettingRow
            title="Mode"
            action={
              <Segmented
                label="Mode"
                value={theme}
                onChange={(v) => setTheme(v)}
                options={[
                  {
                    value: "light",
                    label: <SunIcon className="size-4" />,
                    title: "Light",
                  },
                  {
                    value: "dark",
                    label: <MoonIcon className="size-4" />,
                    title: "Dark",
                  },
                  {
                    value: "system",
                    label: <MonitorIcon className="size-4" />,
                    title: "Match system",
                  },
                ]}
              />
            }
          />
          <SettingRow
            title="Show AI app icons"
            description={
              <span id="ai-app-icons-description">
                See which AI app created a bullet. Turn this off to show a
                sparkle instead.
              </span>
            }
            action={
              <SettingsSwitchTarget>
                <Switch
                  aria-label="Show AI app icons"
                  aria-describedby="ai-app-icons-description"
                  checked={preferences.aiAppIcons}
                  disabled={!preferences.ready || saving.aiAppIcons}
                  onCheckedChange={(on) =>
                    toggle("aiAppIcons", "AI app icons", on)
                  }
                />
              </SettingsSwitchTarget>
            }
          />
          <SettingRow
            title="Show indent guides"
            description={
              <span id="indent-guides-description">
                Follow the faint lines to see which bullets belong together.
              </span>
            }
            action={
              <SettingsSwitchTarget>
                <Switch
                  aria-label="Show indent guides"
                  aria-describedby="indent-guides-description"
                  checked={preferences.indentGuides}
                  disabled={!preferences.ready || saving.indentGuides}
                  onCheckedChange={(on) =>
                    toggle("indentGuides", "indent guides", on)
                  }
                />
              </SettingsSwitchTarget>
            }
          />
          <SettingRow
            title="Text size"
            action={
              <Segmented
                label="Text size"
                value={textSize}
                onChange={(v: TextSize) => setTextSize(v)}
                options={[
                  { value: "small", label: "Small" },
                  { value: "default", label: "Default" },
                  { value: "large", label: "Large" },
                ]}
              />
            }
          />
        </RowGroup>
      </Section>
    </div>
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
                  mask: "url('/integrations/sandbar.svg') center / contain no-repeat",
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

function EditorSettings() {
  const { tips, ready, error } = useEditorFeatures();
  const [saving, setSaving] = useState(false);
  function save(enabled?: boolean) {
    setSaving(true);
    void Effect.runPromise(
      Effect.tryPromise(() =>
        enabled === undefined ? resetTips() : setEditorFeature("tips", enabled),
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (enabled === undefined) toast.success("Tips reset.");
          }),
        ),
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error("Couldn’t save contextual tips. Try again."),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSaving(false))),
      ),
    );
  }
  return (
    <div id="editor">
      <Section title="Editor">
        <RowGroup>
          <SettingRow
            title="Show contextual tips"
            description="See occasional hints as you write. Tips disappear as you learn."
            action={
              <SettingsSwitchTarget>
                <Switch
                  aria-label="Show contextual tips"
                  checked={tips}
                  disabled={!ready || error || saving}
                  onCheckedChange={save}
                />
              </SettingsSwitchTarget>
            }
          />
          <SettingRow
            title="Reset tips"
            description="Forget which tips you’ve seen without changing your preference."
            action={
              <Button
                variant="outline"
                disabled={!ready || error || saving}
                onClick={() => save()}
              >
                Reset tips
              </Button>
            }
          />
        </RowGroup>
      </Section>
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
