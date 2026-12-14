import {
  createFileRoute,
  Link,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  ArrowLeftIcon,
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
import { StreamSetupDialog } from "../components/stream-setup-dialog";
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
import { formatBillingDate } from "../data/billing";
import { saveCadence, useChangelog } from "../data/changelog-cursor";
import { parseCustomTheme, seedColor } from "../data/custom-theme";
import {
  retryEditorFeatures,
  setAppearanceToggle,
  setDailyToggle,
  setEditorFeature,
  setEmptyDaysMode,
  setExternalEmbeds,
  setWeekStart,
  useEditorFeatures,
  type AppearanceToggle,
  type DailyToggle,
  type EditorFeature,
  type EmptyDaysMode,
} from "../data/editor-features";
import { startCheckout, useMembership } from "../data/membership";
import { useNodeCount } from "../data/node-count";
import {
  copyOutlineAsMarkdown,
  exportOutlineAsOpml,
} from "../data/outline-actions";
import { membershipPermissions } from "../data/permissions";
import { FREE_NODE_LIMIT, PLAN_LABELS, type PlanName } from "../data/plans";
import { childrenOf } from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import {
  connectGoogle,
  signOutAndReload,
  subscription,
  useSession,
} from "../lib/auth-client";
import { cn } from "../lib/utils";
import { FocusSettings } from "../plugins/focus/settings";

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});

async function copyWholeOutlineMarkdown() {
  if (childrenOf(getTreeIndex(), null).length === 0) {
    toast("Nothing to copy yet");
    return;
  }
  await copyOutlineAsMarkdown(null);
}

function exportWholeOutlineOpml() {
  const index = getTreeIndex();
  if (childrenOf(index, null).length === 0) {
    toast("Nothing to export yet");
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
    <span className="flex min-w-0 items-start gap-3 text-left">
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
      <div className="flex items-center gap-1 bg-card pr-4 [&>h3]:min-w-0 [&>h3]:flex-1">
        {expandable ? (
          <AccordionTrigger
            aria-label={optionsLabel}
            className="items-center gap-3 rounded-none border-0 py-3 pl-4 hover:no-underline focus-visible:ring-inset"
          >
            {summary}
          </AccordionTrigger>
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 pl-4">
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
        <AccordionContent className="pb-0">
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
      <div className="ml-auto shrink-0">{action}</div>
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
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-[0.8rem] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11 max-md:min-w-11 [&_svg]:size-4",
              active
                ? "bg-background text-foreground shadow-sm ring-1 ring-foreground/10"
                : "text-muted-foreground hover:text-foreground",
              disabled && "cursor-not-allowed opacity-60",
            )}
          >
            {o.label}
          </button>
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
        <span className="text-muted-foreground">Nodes used</span>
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
      toast.error(
        error instanceof Error
          ? error.message
          : "Couldn't start checkout. Please try again.",
      );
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
        toast.error("Couldn't open the billing portal. Please try again.");
        setBusy(false);
      }
    } catch {
      toast.error("Couldn't open the billing portal. Please try again.");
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
        toast.error("Couldn't start cancellation. Please try again.");
        setBusy(false);
      }
    } catch {
      toast.error("Couldn't start cancellation. Please try again.");
      setBusy(false);
    }
  }

  if (state === "loading") {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-card px-4 py-6 text-sm text-muted-foreground ring-1 ring-foreground/10">
        <LoaderIcon className="size-4 animate-spin" />
        Loading your plan…
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl bg-card px-4 py-5 text-sm ring-1 ring-foreground/10">
        <p className="text-muted-foreground">
          We couldn't load your plan right now.
        </p>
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
                Pro is a gift until {formatBillingDate(giftEndsAt)}. No card,
                subscription or automatic renewal. Afterward you return to Free;
                your outline stays saved.
              </p>
            )}
            {rewardMessage && (
              <p className="text-sm text-muted-foreground">{rewardMessage}</p>
            )}
            {trialing && !sub.rewarded && sub.trialEnd && (
              <p className="text-sm text-muted-foreground">
                Without a payment method, you return to Free when your trial
                ends. Choose Continue Pro to add or update your payment method
                in Stripe; Pro then continues at $5/month.
              </p>
            )}
            {trialing && sub.rewarded && sub.trialEnd && (
              <p className="text-sm text-muted-foreground">
                Thank you for helping fix Dotflowy. Your 30 extra days are
                included.{" "}
                {sub.cancelAt || sub.cancelAtPeriodEnd
                  ? "Billing stays canceled."
                  : "Your existing plan is unchanged. A cardless trial still ends without renewal if you do not add a payment method. Stripe may label this extra time as a trial."}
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
            <button
              type="button"
              onClick={() => void cancel()}
              disabled={busy}
              className="self-start text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50"
            >
              Cancel subscription
            </button>
          )}
      </div>

      {plan === "free" && <ProTrialOffer />}
      {giftEndsAt && !sub && (
        <p className="text-sm text-muted-foreground">
          Subscribing to Pro is optional. Checkout carries your remaining gift
          time forward, then your chosen plan renews unless you cancel.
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

function AccountSection() {
  const { data: session } = useSession();
  const { ready, cadence } = useChangelog();
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  return (
    <Section title="Account">
      <RowGroup>
        <SettingRow
          title="Signed in"
          description={session?.user.email ?? "…"}
          action={null}
        />
        <SettingRow
          title={<label htmlFor="changelog-cadence">What's new dot</label>}
          description="Daily highlights new features the next day. Every update includes fixes. Changes that need your attention always show a dot, even when Off."
          action={
            <NativeSelect
              id="changelog-cadence"
              disabled={!ready || saving}
              value={cadence}
              onChange={async (event) => {
                setSaving(true);
                try {
                  await saveCadence(event.target.value);
                } catch {
                  toast.error(
                    "Couldn't save your update preference. Please try again.",
                  );
                } finally {
                  setSaving(false);
                }
              }}
            >
              <NativeSelectOption value="daily">Daily</NativeSelectOption>
              <NativeSelectOption value="every">
                Every update
              </NativeSelectOption>
              <NativeSelectOption value="off">Off</NativeSelectOption>
            </NativeSelect>
          }
        />
        <SettingRow
          title="Connect Google"
          description="Add Google sign-in to this account."
          action={
            <Button variant="outline" size="sm" onClick={() => connectGoogle()}>
              <LinkIcon />
              Connect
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
          description="Permanently delete your outline and account."
          action={
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setDeleteOpen(true)}
            >
              <TrashIcon />
              Delete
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
      description="Use your outline from other apps, your terminal, or scripts."
    >
      <Accordion
        multiple
        value={open}
        onValueChange={(value) => setOpen(value.map(String))}
        className="gap-4"
      >
        <AccordionItem
          value="setup"
          className="overflow-hidden rounded-xl border-0 ring-1 ring-foreground/10"
        >
          <AccordionTrigger
            aria-label="Set up connections"
            className="group items-center gap-3 rounded-none bg-card px-4 py-3 hover:no-underline focus-visible:ring-inset"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span>Set up</span>
              <span className="text-sm font-normal text-muted-foreground">
                Connect a new app, terminal, or shortcut.
              </span>
            </span>
            <span
              aria-hidden="true"
              className="text-xs font-normal text-muted-foreground"
            >
              {open.includes("setup") ? "Collapse" : "Expand"}
            </span>
          </AccordionTrigger>
          <AccordionContent className="divide-y divide-border border-t pb-0">
            <SettingRow
              icon={<PlugIcon />}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  Connect apps (MCP)
                  <Badge variant="secondary">
                    {plan && !free
                      ? "Included with your subscription"
                      : "Included with Pro"}
                  </Badge>
                </span>
              }
              description="Let Claude, Cursor, VS Code, ChatGPT, and more work with your outline."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={plan === null}
                  onClick={() =>
                    free ? openMembership("connections") : setConnectOpen(true)
                  }
                >
                  {free ? "Unlock app connections" : "Set up"}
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
                      ? "Included with your subscription"
                      : "Feedback on every plan"}
                  </Badge>
                </span>
              }
              description="Use Dotflowy from your terminal or scripts."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Set up command line (CLI)"
                  disabled={plan === null}
                  onClick={() => setCliOpen(true)}
                >
                  Set up
                </Button>
              }
            />
            <SettingRow
              icon={<SmartphoneIcon />}
              title="Apple Shortcut"
              description="Send text and links from other apps to today's note with the share sheet on iPhone or Mac. Available on every plan."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Set up Apple Shortcut"
                  onClick={openAppleShortcut}
                >
                  Set up
                </Button>
              }
            />
            {free && (
              <p className="bg-card px-4 py-3 text-sm text-muted-foreground">
                Outline access through connected apps and the CLI is included
                with Pro and Founding. Try asking your AI app to organize
                meeting notes, find an idea, or add a task to today.
              </p>
            )}
          </AccordionContent>
        </AccordionItem>
        <AccordionItem
          value="access"
          className="overflow-hidden rounded-xl border-0 ring-1 ring-foreground/10"
        >
          <AccordionTrigger
            aria-label="Connection access"
            className="items-center gap-3 rounded-none bg-card px-4 py-3 hover:no-underline focus-visible:ring-inset"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span>Access</span>
              <span className="text-sm font-normal text-muted-foreground">
                Review authorized apps and personal API keys.
              </span>
            </span>
            <span
              aria-hidden="true"
              className="text-xs font-normal text-muted-foreground"
            >
              {open.includes("access") ? "Collapse" : "Expand"}
            </span>
          </AccordionTrigger>
          <AccordionContent
            keepMounted
            className="divide-y divide-border border-t bg-card pb-0 [&_p:not(:last-child)]:mb-0"
          >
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
  return (
    <Section title="Data" description="Import or export your entire outline.">
      <RowGroup>
        <SettingRow
          icon={<FileUploadIcon />}
          title="Import OPML"
          description="Bring in a Workflowy (or other) OPML export."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => openOpmlImport()}
            >
              Import…
            </Button>
          }
        />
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
              Export
            </Button>
          }
        />
        <SettingRow
          icon={<CopyIcon />}
          title="Copy as Markdown"
          description="Copy your entire outline as a markdown list."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyWholeOutlineMarkdown()}
            >
              Copy
            </Button>
          }
        />
      </RowGroup>
    </Section>
  );
}

/** Daily notes options (ADR 0070). Week start stays available while Daily notes
 *  is off (ADR 0068); the presentation options are disabled until it is on.
 *  Account-wide and optimistic; a failed save rolls back and says so. */
function DailyNotesOptions() {
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState(false);
  const disabled = !preferences.ready || !preferences.daily || saving;
  const save = (run: () => Promise<void>, label: string) => {
    setSaving(true);
    void run()
      .catch(() =>
        toast.error(
          `Couldn't save ${label}. Your previous setting was restored.`,
        ),
      )
      .finally(() => setSaving(false));
  };
  const toggle = (option: DailyToggle, label: string) => (enabled: boolean) =>
    save(() => setDailyToggle(option, enabled), label);
  return (
    <>
      <SettingsOptionRow
        title="Week starts on"
        description="Changes your Daily calendar and reorganizes its weeks."
      >
        <span aria-live="polite" className="contents">
          {preferences.weekStartSaving ? (
            <LoaderIcon
              className="size-4 animate-spin text-muted-foreground"
              aria-label="Reorganizing Daily calendar"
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
                  `Weeks now start on ${weekStart === "sunday" ? "Sunday" : "Monday"}`,
                ),
              )
              .catch(() =>
                toast.error(
                  "Couldn't change when weeks start. Nothing was moved.",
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
        title="Day stream"
        description={
          <span id="day-stream-status">
            Temporarily unavailable because scrolling between days can jump or
            skip. We're working to bring it back. Daily notes still open one day
            at a time.
          </span>
        }
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Day stream"
            aria-describedby="day-stream-status"
            checked={preferences.dayStream}
            disabled
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
      <SettingsOptionRow
        title="Empty days"
        description="How the day stream shows days with nothing written."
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
            { value: "fold", label: "Fold" },
            { value: "skip", label: "Skip" },
          ]}
        />
      </SettingsOptionRow>
      <SettingsOptionRow
        title="Week strip"
        description="Show the week's days above a daily note."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Week strip"
            checked={preferences.weekStrip}
            disabled={disabled}
            onCheckedChange={toggle("weekStrip", "the week strip")}
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
    </>
  );
}

/** Embeds' one option: account-wide consent to contact providers (ADR 0064,
 *  October 8 amendment). It stays switchable while Embeds is off so a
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
          ? "Couldn't allow external embeds. External content remains off in this tab."
          : "Couldn't save the revocation. External embeds remain off in this tab; retry to update your account.",
      );
    });
  };
  return (
    <>
      <SettingsOptionRow
        title="Allow external embeds"
        description="Automatically load supported providers on all devices signed in to your account. This sends requests to those providers, which may use cookies or tracking."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Allow external embeds"
            checked={preferences.externalEmbeds}
            disabled={!preferences.ready || preferences.externalEmbedsSaving}
            onCheckedChange={saveConsent}
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
      {revokeFailed && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 py-2 pr-4 pl-8 text-sm text-muted-foreground"
        >
          Account permission could not be revoked. Other devices may still load
          embeds.
          <Button
            variant="ghost"
            size="sm"
            disabled={preferences.externalEmbedsSaving}
            onClick={() => saveConsent(false)}
          >
            Retry revocation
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
    description: "Turn Scripture references into interactive passage chips.",
    off: "References stay as plain text.",
  },
  {
    id: "daily",
    anchor: "daily",
    name: "Daily notes",
    description: "A place for each day, with Today and calendar navigation.",
    off: "Your existing notes stay in your outline.",
    Options: DailyNotesOptions,
  },
  {
    id: "embeds",
    anchor: "embeds",
    name: "Embeds",
    description: "Show supported external resources as embed nodes.",
    off: "Embed nodes stay as usable links.",
    Options: ExternalEmbedsOption,
  },
  {
    id: "focusSessions",
    anchor: "focus",
    name: "Focus sessions",
    description: "A timer for one node at a time, with Pomodoro breaks.",
    off: "The timer and its commands stop appearing.",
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
              `Couldn't save ${name.toLowerCase()}. Your previous setting was restored.`,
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
        className="overflow-hidden rounded-2xl shadow-xs ring-1 ring-foreground/10"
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
              Couldn't load your plugin settings.{" "}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void Effect.runPromise(
                    Effect.tryPromise(() => retryEditorFeatures()).pipe(
                      Effect.catch(() =>
                        Effect.sync(() =>
                          toast.error("Couldn't load your plugin settings."),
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
 *  and second colors (ADR 0088). */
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
              `Couldn't save ${label}. Your previous setting was restored.`,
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
          {/* The color theme (ADR 0082): one row like Mode, with the choices
            in a menu (a sheet on narrow screens). */}
          <div className="flex flex-col gap-3 bg-card px-4 py-3">
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                Theme
                <Badge variant="secondary">
                  {membership.state === "ready" && membership.plan !== "free"
                    ? "Included with your subscription"
                    : "Included with Pro"}
                </Badge>
              </div>
              <ResponsiveMenu title="Theme">
                <ResponsiveMenuTrigger
                  aria-label={`Theme, ${colorThemeLabel(colorTheme)}`}
                  disabled={membership.state !== "ready"}
                  className="inline-flex h-10 max-w-48 shrink-0 items-center gap-2 rounded-full bg-muted px-3 text-sm font-medium text-foreground transition outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 max-md:max-w-[55%] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                >
                  <ThemeSwatch id={colorTheme} />
                  <span className="truncate">
                    {colorThemeLabel(colorTheme)}
                  </span>
                  <ChevronDownIcon />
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
                      theme (ADR 0088). */}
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
                  <p className="pl-1 text-sm font-medium">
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
                <div className="theme-preview min-h-56 rounded-2xl bg-background p-5 text-[17px] leading-relaxed text-foreground">
                  <p className="mb-3 text-xl font-semibold tracking-tight">
                    Weekend at the lake
                  </p>
                  <ul className="list-disc pl-5 marker:text-muted-foreground">
                    <li>
                      Plan the hike
                      <ul className="my-1 list-disc border-l pl-6">
                        <li>Pick a trail</li>
                        <li>Pack binoculars</li>
                      </ul>
                    </li>
                    <li>Watch the sunset</li>
                  </ul>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                  <p className="text-sm text-muted-foreground">
                    This preview won’t change your saved theme.
                  </p>
                  <Button
                    size="sm"
                    className="max-md:min-h-11"
                    onClick={() => openMembership("themes")}
                  >
                    Unlock themes
                  </Button>
                </div>
              </div>
            ) : membership.plan === "free" ? (
              <p className="text-sm text-muted-foreground">
                The default Dotflowy theme is free. You can preview other themes
                before subscribing.
              </p>
            ) : null}
            {membership.state === "error" && (
              <p role="alert" className="text-sm text-muted-foreground">
                Couldn't load your plan.{" "}
                <button className="underline" onClick={membership.reload}>
                  Try again
                </button>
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
                  { value: "light", label: <SunIcon />, title: "Light" },
                  { value: "dark", label: <MoonIcon />, title: "Dark" },
                  { value: "system", label: <MonitorIcon />, title: "System" },
                ]}
              />
            }
          />
          <SettingRow
            title="Show AI app icons"
            description={
              <span id="ai-app-icons-description">
                Show which AI app created each node. Turn off to use a generic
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
                Draw a faint line beside nested items, so you can trace each one
                back to its parent.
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

/** Opt-in features that are still being tested. The switch is a synced
 *  discovery gate, not authorization: the server still checks the plan, and an
 *  existing connection keeps working until it is disconnected (ADR 0097). */
function ExperimentsSection({ plan }: { plan: PlanName | null }) {
  const hash = useLocation({ select: (location) => location.hash });
  const preferences = useEditorFeatures();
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
    hash === "sandbar-stream" || hash === "allo-font" ? [hash] : [],
  );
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
              "Couldn't save the Allo font. Your previous setting was restored.",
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
        if (hash === "sandbar-stream" || hash === "allo-font")
          setRowOpen(hash, true);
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
              "Couldn't save Sandbar Stream. Your previous setting was restored.",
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
        description="Try features in development across all your devices."
      >
        <Accordion
          multiple
          value={open}
          onValueChange={(value) => setOpen(value.map(String))}
          className="overflow-hidden rounded-xl ring-1 ring-foreground/10"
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
                <Badge variant="secondary">
                  {plan && !free
                    ? "Included with your subscription"
                    : "Included with Pro"}
                </Badge>
              </span>
            }
            description={
              <>
                Send what you save in Stream to today's Daily note.
                <span className="mt-1 block text-xs">
                  Turning this off hides setup. A connection keeps working until
                  you disconnect it here or revoke its key under Connections →
                  Access.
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
                    ? "Available with Pro and Founding."
                    : "Not set up yet."
                  : free
                    ? "Captures paused. Subscription required."
                    : stream.expired
                      ? "Key expired. Captures are missed until you replace it."
                      : stream.lastCaptureAt
                        ? `Last capture ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(stream.lastCaptureAt)}`
                        : "Waiting for your first capture"
              }
              action={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={
                    stream
                      ? "Manage Sandbar Stream"
                      : free
                        ? "Unlock Sandbar Stream"
                        : "Set up Sandbar Stream"
                  }
                  disabled={plan === null}
                  onClick={() =>
                    free && !stream
                      ? openMembership("connections")
                      : setStreamOpen(true)
                  }
                >
                  {stream ? "Manage" : free ? "See plans" : "Set up"}
                </Button>
              }
            />
          </CollapsibleSettingRow>
          <CollapsibleSettingRow
            id="allo-font"
            title="Allo font"
            description="Swap Geist for Allo, a friendly variable font, and tune its weight, roundness, and letter styles. Downloads about 200 KB on first load."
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
        </Accordion>
      </Section>
      <StreamSetupDialog
        open={streamOpen}
        onOpenChange={setStreamOpen}
        plan={plan}
      />
    </div>
  );
}

const sections = [
  { id: "appearance", title: "Appearance", icon: PaletteIcon },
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
            className="rounded-full shadow-xs [@media(pointer:coarse)]:size-11"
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
            className="ml-auto md:hidden [&_select]:h-11 [&_select]:rounded-full [&_select]:pl-4"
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
              className={cn(
                "h-10 justify-start gap-3 rounded-full px-3 [@media(pointer:coarse)]:min-h-11",
                current === id
                  ? "bg-(--chrome-selected)"
                  : "font-normal text-muted-foreground",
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
