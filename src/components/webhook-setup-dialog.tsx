import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  AudioWaveIcon,
  CheckIcon,
  CopyIcon,
  LockIcon,
  WarningIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import type { PlanName } from "../data/plans";
import type { CaptureKeyEntry } from "./capture-keys-dialog";

import sandbarMask from "../../public/integrations/sandbar.svg?url";
import { isPaidPlan } from "../data/permissions";
import { useSession } from "../lib/auth-client";
import { openMembership } from "./membership-opener";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Field, FieldLabel } from "./ui/field";
import { Input } from "./ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./ui/input-group";
import { Label } from "./ui/label";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

const GUIDE =
  "https://support.sandbar.com/hc/en-us/articles/55372315664404-Set-up-Stream-Webhook";
const WEEK = 7 * 86_400_000;

function dateTime(value: number) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(value);
}

function day(value: number) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
    value,
  );
}

const ABOUT =
  "Requires Stream with Upstream. Independent integration by Dotflowy. Not affiliated with, sponsored by, or endorsed by Sandbar.";

function Status({
  tone,
  children,
}: {
  tone: "ok" | "warn" | "idle";
  children: ReactNode;
}) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm font-medium">
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full",
          tone === "ok" && "bg-emerald-600",
          tone === "warn" && "bg-amber-500",
          tone === "idle" && "bg-muted-foreground/50",
        )}
      />
      {children}
    </p>
  );
}

function Disclosure({
  summary,
  children,
}: {
  summary: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="group text-sm">
      <summary className="cursor-pointer text-muted-foreground marker:text-muted-foreground hover:text-foreground">
        {summary}
      </summary>
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </details>
  );
}

export function WebhookSetupDialog({
  source,
  open,
  onOpenChange,
  plan,
}: {
  source: "voicenotes" | "sandbar-stream";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plan: PlanName | null;
}) {
  const { data: session } = useSession();
  const voice = source === "voicenotes";
  const name = voice ? "Voicenotes" : "Sandbar Stream";
  const about = voice
    ? "Independent integration by Dotflowy. Not affiliated with Voicenotes."
    : ABOUT;
  const subscribed = plan !== null && isPaidPlan(plan);
  const [keys, setKeys] = useState<CaptureKeyEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [timeZone, setTimeZone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [expiry, setExpiry] = useState<"30d" | "90d">("30d");
  const [secret, setSecret] = useState<string | null>(null);
  // The connection's last capture when this header was issued; a different
  // value later means a capture arrived through the new key's setup.
  const [issuedCapture, setIssuedCapture] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"replace" | "disconnect" | null>(null);
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState<{
    target: "url" | "header";
    ok: boolean;
  } | null>(null);
  const [headerCopied, setHeaderCopied] = useState(false);
  const [nudge, setNudge] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  const primary = useRef<HTMLButtonElement>(null);
  const connections = keys?.filter((key) => key.captureSource === source) ?? [];
  const connection =
    connections.find((key) => key.id === selected) ?? connections[0];
  const webhookUrl = connection
    ? `${window.location.origin}/api/integrations/sandbar-stream/${connection.id}`
    : "";

  useEffect(() => {
    if (!open || busy) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/api/keys", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("load failed");
        // SAFETY: This is the metadata-only GET /api/keys contract.
        const body = (await response.json()) as { keys: CaptureKeyEntry[] };
        if (!controller.signal.aborted) {
          setKeys(body.keys);
          setNow(Date.now());
        }
      } catch {
        if (!controller.signal.aborted)
          setError("Couldn't load your connection. Try again.");
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("dotflowy:api-keys-changed", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("dotflowy:api-keys-changed", refresh);
    };
  }, [open, busy, revision]);

  useEffect(() => {
    if (!open)
      queueMicrotask(() => {
        setSecret(null);
        setConfirm(null);
        setError(null);
        setKeys(null);
        setSelected(null);
        setExpiry("30d");
        setCopied(null);
        setHeaderCopied(false);
        setNudge(false);
      });
  }, [open]);

  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  // The dialog opens before the connection loads, and creating or replacing
  // swaps the focused control out, so move focus to the step's main control
  // once it renders unless the person is already using another control.
  const loaded = keys !== null;
  const showingSecret = secret !== null;
  useEffect(() => {
    if (!open || !loaded) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !active.matches(
        '[data-slot="dialog-close"], [data-slot="dialog-content"]',
      )
    )
      return;
    primary.current?.focus();
  }, [open, loaded, showingSecret]);

  async function manage(action: "create" | "replace" | "disconnect") {
    if (
      busy ||
      secret ||
      (action !== "disconnect" && !subscribed) ||
      (action !== "create" && !connection)
    )
      return;
    setBusy(true);
    setError(null);
    let response: Response | undefined;
    try {
      response = await fetch("/api/keys", {
        method:
          action === "create"
            ? "POST"
            : action === "replace"
              ? "PATCH"
              : "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          action === "create"
            ? {
                name,
                permission: "capture",
                expiry,
                captureConnection: {
                  source,
                  timeZone: timeZone.trim(),
                },
              }
            : action === "replace"
              ? { id: connection?.id, expiry }
              : { id: connection?.id },
        ),
      });
      if (!response.ok) {
        // SAFETY: The API's errors contain an optional human-readable message.
        const body = (await response.json()) as { message?: string };
        throw new Error(
          body.message ?? "Couldn't update your connection. Try again.",
        );
      }
      if (action === "disconnect") {
        setKeys(
          (current) =>
            current?.filter((key) => key.id !== connection?.id) ?? null,
        );
        toast.success(
          voice
            ? "Disconnected. Remove the webhook in Voicenotes too."
            : "Disconnected. Turn off Send interactions in Stream too.",
        );
      } else {
        // SAFETY: POST/PATCH /api/keys returns this one-time secret contract.
        const body = (await response.json()) as {
          key: string;
          entry: CaptureKeyEntry;
        };
        setKeys((current) => [
          body.entry,
          ...(current ?? []).filter((key) => key.id !== body.entry.id),
        ]);
        setSelected(body.entry.id);
        setSecret(
          voice
            ? `${window.location.origin}/api/integrations/voicenotes?token=${encodeURIComponent(body.key)}`
            : `Authorization: Bearer ${body.key}`,
        );
        setIssuedCapture(body.entry.lastCaptureAt);
        setHeaderCopied(false);
        setNudge(false);
        setCopied(null);
      }
      setConfirm(null);
      window.dispatchEvent(new Event("dotflowy:api-keys-changed"));
    } catch (cause) {
      setError(
        !response || response.ok
          ? "Couldn't confirm the result. It may have worked. Refresh before trying again. If you lost the secret, replace the key."
          : cause instanceof Error
            ? cause.message
            : "Couldn't update your connection.",
      );
    } finally {
      setBusy(false);
      setRevision((value) => value + 1);
    }
  }

  async function copy(target: "url" | "header", value: string) {
    window.clearTimeout(copiedTimer.current);
    try {
      await navigator.clipboard.writeText(value);
      setCopied({ target, ok: true });
      if (target === "header") {
        setHeaderCopied(true);
        setNudge(false);
      }
    } catch {
      setCopied({ target, ok: false });
    }
    copiedTimer.current = window.setTimeout(() => setCopied(null), 2500);
  }

  // A one-time header that was never copied is lost on close, so the first
  // close attempt explains why the dialog stayed open instead of closing.
  function requestClose() {
    if (busy) return;
    if (secret && !headerCopied && !nudge) {
      setNudge(true);
      return;
    }
    onOpenChange(false);
  }

  function copyFeedback(target: "url" | "header") {
    return (
      <span role="status" className="text-xs text-muted-foreground">
        {copied?.target === target
          ? copied.ok
            ? "Copied"
            : "Couldn’t copy. Select the field and copy it."
          : ""}
      </span>
    );
  }

  const lifetime = (
    <Field>
      <FieldLabel id="stream-expiry-label">Key lasts</FieldLabel>
      <ToggleGroup
        aria-labelledby="stream-expiry-label"
        variant="selection"
        value={[expiry]}
        disabled={busy}
        onValueChange={(values) => {
          const value = values[0];
          if (value === "30d" || value === "90d") setExpiry(value);
        }}
      >
        <ToggleGroupItem value="30d">30 days</ToggleGroupItem>
        <ToggleGroupItem value="90d">90 days</ToggleGroupItem>
      </ToggleGroup>
      <p className="text-xs text-muted-foreground">
        No automatic renewal. We email your verified address 7 days before it
        expires.
      </p>
    </Field>
  );

  const zone = connection?.captureTimeZone ?? timeZone;
  const summaryFacts = (
    <>
      <li>
        Choose Main Points for one bullet per point or Summary for a recap.
        Every new result goes to Daily, even without a tag.
      </li>
      <li>
        Selecting both events or regenerating a result can add a second bullet.
        Your edits stay intact.
      </li>
      <li>
        Keep the URL private. Anyone with it can add notes, but can’t read or
        edit your notes.
      </li>
    </>
  );
  const howItWorks = voice ? (
    <Disclosure summary="How it works">
      <ul className="flex list-disc flex-col gap-1.5 ps-5 text-muted-foreground">
        {summaryFacts}
        <li>
          Delivery day uses {zone}. No backfill or edit sync. Up to 10,000
          characters per delivery.
        </li>
      </ul>
    </Disclosure>
  ) : (
    <Disclosure summary="How it works">
      <ul className="flex list-disc flex-col gap-1.5 ps-5 text-muted-foreground">
        <li>Stream sends everything you save, including questions.</li>
        <li>
          Each capture is sent once, with no retries. Captures sent while you’re
          offline, or after the key expires, are missed and don’t come back.
        </li>
        <li>The day is set when Dotflowy receives a capture, in {zone}.</li>
        <li>
          The header can only add to your Daily notes. It can’t read, edit, or
          delete anything. Keep it private.
        </li>
        <li>
          The header is shown once. If you lose it, replace the key. Your URL
          stays the same.
        </li>
        <li>
          Edits and deletions in Stream don’t sync. Up to 10,000 characters per
          capture.
        </li>
      </ul>
      <a
        href={GUIDE}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-4"
      >
        Stream’s webhook guide
      </a>
    </Disclosure>
  );

  const urlField = (
    <InputGroup>
      <InputGroupInput
        id="stream-url"
        aria-label="Webhook URL"
        value={webhookUrl}
        readOnly
        onFocus={(event) => event.target.select()}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          ref={secret ? primary : undefined}
          aria-label="Copy webhook URL"
          onClick={() => void copy("url", webhookUrl)}
        >
          {copied?.target === "url" && copied.ok ? <CheckIcon /> : <CopyIcon />}
          Copy
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );

  let body: ReactNode = null;
  let footer: ReactNode = null;

  if (keys === null) {
    body = (
      <p role="status" className="text-sm text-muted-foreground">
        {error ? "Connection unavailable." : "Loading connection…"}
      </p>
    );
  } else if (secret && connection) {
    body = (
      <>
        <ol className="flex flex-col gap-5">
          {!voice && (
            <li className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="stream-url">
                  <span
                    aria-hidden="true"
                    className="flex size-5 items-center justify-center rounded-full text-xs ring-1 ring-border"
                  >
                    1
                  </span>
                  Webhook URL
                </Label>
                {copyFeedback("url")}
              </div>
              {urlField}
              <p className="text-xs text-muted-foreground">
                In Stream, open Settings → Other Tools → Developer (Webhook) and
                paste it as the URL.
              </p>
            </li>
          )}
          <li className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="stream-header">
                {voice ? (
                  "Private webhook URL"
                ) : (
                  <>
                    <span
                      aria-hidden="true"
                      className="flex size-5 items-center justify-center rounded-full text-xs ring-1 ring-border"
                    >
                      2
                    </span>
                    Authorization header
                  </>
                )}
              </Label>
              {copyFeedback("header")}
            </div>
            <InputGroup>
              <InputGroupInput
                id="stream-header"
                type="password"
                value={secret}
                readOnly
                autoComplete="off"
                spellCheck={false}
                onFocus={(event) => event.target.select()}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  ref={voice ? primary : undefined}
                  aria-label={
                    voice ? "Copy webhook URL" : "Copy authorization header"
                  }
                  onClick={() => void copy("header", secret)}
                >
                  {headerCopied ? <CheckIcon /> : <CopyIcon />}
                  Copy
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <LockIcon className="size-4 shrink-0" aria-hidden="true" />
              Shown once. Copy it before you close.
            </p>
            <p className="text-xs text-muted-foreground">
              {voice ? (
                <>
                  In Voicenotes, open Settings → Integrations → Webhooks. Paste
                  this URL and select one event:{" "}
                  <strong>Main Points Creation</strong> or{" "}
                  <strong>Summary Creation</strong>. Leave recording events off
                  so Voicenotes doesn’t send transcripts.
                </>
              ) : (
                "Turn on Send extra headers and paste it. Then turn on Send interactions."
              )}
            </p>
          </li>
        </ol>
        {connection.lastCaptureAt !== null &&
        connection.lastCaptureAt !== issuedCapture ? (
          <Status tone="ok">
            Delivery received {dateTime(connection.lastCaptureAt)}.
          </Status>
        ) : (
          <Status tone="idle">Waiting for your first capture</Status>
        )}
        {nudge && (
          <p role="alert" className="flex items-start gap-1.5 text-sm">
            <WarningIcon
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            You haven’t copied the {voice ? "URL" : "header"}. It won’t be shown
            again.
          </p>
        )}
      </>
    );
    footer = (
      <Button onClick={requestClose}>{nudge ? "Close anyway" : "Done"}</Button>
    );
  } else if (connection) {
    const expired = connection.expiresAt <= now;
    body = (
      <>
        {connections.length > 1 && (
          <Field>
            <FieldLabel id="stream-connection-label">Connection</FieldLabel>
            <ToggleGroup
              aria-labelledby="stream-connection-label"
              value={[connection.id]}
              disabled={busy}
              onValueChange={(values) => {
                if (values[0]) setSelected(values[0]);
              }}
            >
              {connections.map((key) => (
                <ToggleGroupItem key={key.id} value={key.id}>
                  ••••{key.suffix}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        )}
        <div className="flex flex-col gap-1">
          {plan === "free" ? (
            <Status tone="warn">Captures paused. Subscription required.</Status>
          ) : expired ? (
            <Status tone="warn">
              Key expired. Captures are missed until you replace it.
            </Status>
          ) : connection.expiresAt - now <= WEEK ? (
            <Status tone="warn">
              Key expires {day(connection.expiresAt)}. Replace it to keep
              captures coming.
            </Status>
          ) : connection.lastCaptureAt ? (
            <Status tone="ok">
              Last capture {dateTime(connection.lastCaptureAt)}
            </Status>
          ) : (
            <Status tone="idle">Waiting for your first capture</Status>
          )}
          <p className="text-xs text-muted-foreground">
            Today’s Daily note · {connection.captureTimeZone} ·{" "}
            {expired ? "Expired" : "Expires"} {day(connection.expiresAt)}
          </p>
        </div>
        {voice ? (
          <p className="text-sm text-muted-foreground">
            Lost the private URL? Replace the key to get a new one.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {urlField}
            {copyFeedback("url")}
          </div>
        )}
        {plan === "free" && (
          <Button
            onClick={() => {
              onOpenChange(false);
              openMembership("connections");
            }}
          >
            See plans
          </Button>
        )}
        {confirm && (
          <section
            aria-label="Confirm connection change"
            className="flex flex-col gap-3 rounded-lg p-3 ring-1 ring-border"
          >
            {confirm === "replace" && lifetime}
            <p>
              {voice
                ? confirm === "replace"
                  ? "The old URL stops working immediately. Paste the new URL into Voicenotes."
                  : "Imports stop now. Remove the webhook in Voicenotes too. Saved notes stay."
                : confirm === "replace"
                  ? "The old header stops working now. Paste the new one into Stream. Your URL stays the same."
                  : "Captures stop now. Turn off Send interactions in Stream too. Notes already saved stay."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy || (confirm === "replace" && !subscribed)}
                variant={confirm === "disconnect" ? "destructive" : "default"}
                onClick={() => void manage(confirm)}
              >
                {busy
                  ? "Saving…"
                  : confirm === "replace"
                    ? "Confirm replacement"
                    : "Confirm disconnect"}
              </Button>
              <Button
                autoFocus
                disabled={busy}
                variant="ghost"
                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
            </div>
          </section>
        )}
        {howItWorks}
        <p className="text-xs text-muted-foreground">{about}</p>
      </>
    );
    footer = confirm ? null : (
      <>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => setConfirm("disconnect")}
        >
          Disconnect
        </Button>
        <Button
          ref={expired && subscribed ? primary : undefined}
          variant={expired ? "default" : "outline"}
          disabled={busy || !subscribed}
          onClick={() => {
            setConfirm("replace");
            setExpiry("30d");
          }}
        >
          Replace key
        </Button>
      </>
    );
  } else if (subscribed) {
    body = (
      <>
        <ul className="flex list-disc flex-col gap-1 ps-5">
          {voice ? (
            summaryFacts
          ) : (
            <>
              <li>Stream sends everything you save, including questions.</li>
              <li>Each capture is sent once. Missed sends don’t come back.</li>
            </>
          )}
        </ul>
        <Disclosure
          summary={`Today's Daily note · ${timeZone.trim() || "Set timezone"} · key lasts ${expiry === "30d" ? "30" : "90"} days`}
        >
          <Field>
            <FieldLabel htmlFor="stream-timezone">
              Daily note timezone
            </FieldLabel>
            <Input
              id="stream-timezone"
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value)}
              disabled={busy}
              autoComplete="off"
              placeholder="America/Chicago"
              maxLength={100}
            />
            <p className="text-xs text-muted-foreground">
              Stays the same when you travel.
            </p>
          </Field>
          {lifetime}
          {session?.user.email && (
            <p className="text-xs break-words text-muted-foreground">
              Account: {session.user.email}
            </p>
          )}
        </Disclosure>
        {!voice && (
          <p className="hidden text-xs text-muted-foreground pointer-fine:block">
            Easiest on your iPhone: open Dotflowy Settings there, so you can
            paste straight into Stream.
          </p>
        )}
        <p className="text-xs text-muted-foreground">{about}</p>
      </>
    );
    footer = (
      <Button
        ref={primary}
        disabled={busy || !timeZone.trim()}
        onClick={() => void manage("create")}
      >
        {busy ? "Creating…" : "Create connection"}
      </Button>
    );
  } else if (plan === "free") {
    body = <p className="text-xs text-muted-foreground">{about}</p>;
    footer = (
      <Button
        ref={primary}
        onClick={() => {
          onOpenChange(false);
          openMembership("connections");
        }}
      >
        See plans
      </Button>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else requestClose();
      }}
    >
      <DialogContent
        initialFocus={primary}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            {voice ? (
              <AudioWaveIcon aria-hidden="true" />
            ) : (
              <span
                aria-hidden="true"
                className="inline-block h-4 w-8 shrink-0 bg-current"
                style={{
                  mask: `url("${sandbarMask}") center / contain no-repeat`,
                }}
              />
            )}
            {name}
          </DialogTitle>
          <DialogDescription>
            {voice
              ? secret
                ? "Copy your URL into Voicenotes."
                : "Send Main Points or a Summary to today’s Daily note. Included with Pro and Founding."
              : secret
                ? "Copy each one, then paste it into Stream."
                : plan === "free" && !connection
                  ? "Send what you save in Stream to today’s Daily note. Included with Pro and Founding."
                  : "Send what you save in Stream to today’s Daily note."}
          </DialogDescription>
        </DialogHeader>
        {body}
        {error && (
          <div className="flex flex-col gap-2">
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setError(null);
                setRevision((value) => value + 1);
              }}
            >
              Refresh status
            </Button>
          </div>
        )}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}
