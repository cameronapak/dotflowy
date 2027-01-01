import { Effect, Fiber } from "effect";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { NativeView } from "@/host/native";
import { relativeTime } from "@/lib/relative-time";

import type { PluginContext } from "../plugins/types";

import { getAppliedSeq } from "../data/collection";
import { getNodeActionBridge } from "../data/command-bridge";
import {
  type NodesError,
  NodesResponseError,
} from "../data/nodes-client-effect";
import { subscribeOfflineProfile } from "../data/offline-shell";
import { useOfflineStatus } from "../data/save-failure";
import { isNodeLocked } from "../data/tree";
import { useTreeIndex } from "../data/tree-store";
import { versionHistoryAccount } from "../data/version-history-access";
import {
  readVersions,
  restoreVersion,
  type VersionReview,
} from "../data/version-history-client";
import { useIsProtected } from "../plugins/registry";
import { RecoveryDialog } from "./recovery-drafts";
import { Button } from "./ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "./ui/native-select";

type Version = {
  seq: number;
  opIndex: number;
  side: "before" | "after";
  recordedAt: number;
  channel: string;
  typingStart?: number;
  text: string;
};
type Comparison = VersionReview & { versions: Version[] };
type View =
  | { kind: "loading"; previous?: Comparison }
  | { kind: "ready"; review: Comparison; selected: number }
  | { kind: "error"; message: string };

declare module "@/host/native" {
  interface NativeViews {
    versionHistory: {
      review: Comparison | undefined;
      selected: number;
      problem: string | undefined;
      restoring: boolean;
      /** Why restoring is refused, when it is. */
      locked: string | undefined;
      select: (i: number) => void;
      older: () => void;
      refresh: () => void;
      restore: () => void;
      close: () => void;
    };
  }
}

const graphemes = new Intl.Segmenter();
export function excerpt(text: string) {
  if (!text) return "Empty bullet";
  if (text.length <= 48) return text;
  const last = graphemes.segment(text).containing(47);
  if (!last) return text;
  const end = last.index + last.segment.length;
  return end < text.length ? `${text.slice(0, end)}…` : text;
}

// A before image is a fallback until we load the edit that produced it.
// Prefer that edit's source, time and exact restore key, even across pages.
function compare(review: VersionReview, previous?: Comparison): View {
  const versions = [...(previous?.versions ?? [])];
  const firstNew = versions.length;
  for (const revision of review.page.revisions) {
    // A move or other structural edit didn't produce the words it carries.
    if (revision.before === revision.after) continue;
    const last = versions.at(-1);
    if (last?.side === "before" && last.text === revision.after) versions.pop();

    const { seq, opIndex, recordedAt, channel, typingStart } = revision;
    for (const side of ["after", "before"] as const) {
      const text = revision[side];
      // Null is unavailable; an empty string is a restorable version.
      if (
        text === null ||
        text.includes("||") ||
        text === review.page.currentText
      )
        continue;
      versions.push({
        seq,
        opIndex,
        recordedAt,
        channel,
        typingStart,
        side,
        text,
      });
    }
  }
  return {
    kind: "ready",
    review: { ...review, versions },
    selected: Math.min(firstNew, Math.max(0, versions.length - 1)),
  };
}

// A before image predates this change. Don't credit its words to the tool
// that replaced them, or treat an editor session as proof of a person's name.
export function changeLabel({ channel, side }: Version) {
  const before = side === "before";
  switch (channel) {
    case "mcp":
      return before ? "Before tool edit" : "Connected tool";
    case "history-restore":
      return before ? "Before restore" : "Restored";
    case "enrichment":
      return before ? "Before automatic update" : "Automatic update";
    case "capture":
      return before ? "Before capture" : "Captured";
    case "calendar":
      return before ? "Before calendar change" : "Calendar change";
    default:
      return before ? "Before edit" : "Saved";
  }
}

function VersionOptions({ versions }: { versions: Version[] }) {
  const groups: { first: number; choices: Version[] }[] = [];
  for (const [i, choice] of versions.entries()) {
    const last = groups.at(-1);
    if (
      last &&
      choice.typingStart &&
      choice.typingStart === last.choices[0]?.typingStart
    )
      last.choices.push(choice);
    else groups.push({ first: i, choices: [choice] });
  }
  return groups.map(({ first, choices }) => {
    const options = choices.map((choice, i) => (
      <NativeSelectOption key={first + i} value={first + i}>
        {changeLabel(choice)} · {relativeTime(choice.recordedAt)} ·{" "}
        {excerpt(choice.text)}
      </NativeSelectOption>
    ));
    return choices.length === 1 ? (
      options[0]
    ) : (
      <NativeSelectOptGroup
        key={first}
        label={`Typing · ${choices.length} versions`}
      >
        {options}
      </NativeSelectOptGroup>
    );
  });
}

const stale =
  "Your outline changed. Refresh history to compare the latest text.";
const locked = "This bullet is locked. Unlock it before restoring text.";
function failure(error: NodesError, restoring = false): View {
  const status = error instanceof NodesResponseError ? error.status : undefined;
  let message: string;
  switch (status) {
    case 409:
      message = stale;
      break;
    case 423:
      message = locked;
      break;
    case 404:
      message = "Version history isn’t available for this bullet.";
      break;
    case 401:
    case 412:
      message = "Your session changed. Reload Dotflowy to check your account.";
      break;
    default:
      message = restoring
        ? "Couldn’t confirm the restore. Refresh history to check the current text."
        : "Couldn’t load version history. Check your connection and try again.";
  }
  return { kind: "error", message };
}

export default function VersionHistory({
  id,
  account,
  ctx,
  rowKey,
}: {
  id: string;
  account: string;
  ctx: PluginContext;
  rowKey?: string;
}) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [restoring, setRestoring] = useState(false);
  const index = useTreeIndex();
  const protectedNode = useIsProtected(id);
  const offline = useOfflineStatus();
  const review = view.kind === "ready" ? view.review : undefined;
  const selected = view.kind === "ready" ? view.selected : 0;
  const version = review?.versions[selected];
  const changed =
    review &&
    (review.index !== index ||
      review.page.seq !== getAppliedSeq() ||
      protectedNode);
  const problem =
    view.kind === "error" ? view.message : changed ? stale : undefined;
  const readOnly = isNodeLocked(index, id);

  useEffect(() => {
    if (view.kind !== "loading") return;
    const fiber = Effect.runFork(
      readVersions(account, id, view.previous).pipe(
        Effect.match({
          onSuccess: (page) => setView(compare(page, view.previous)),
          onFailure: (error) => setView(failure(error)),
        }),
      ),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [view, account, id]);

  useEffect(() => {
    if (restoring) return;
    const check = () => {
      if (
        (offline && offline !== "synced") ||
        versionHistoryAccount() !== account
      )
        ctx.openOverlay(null);
    };
    check();
    window.addEventListener("offline", check);
    const unsubscribe = subscribeOfflineProfile(check);
    return () => {
      window.removeEventListener("offline", check);
      unsubscribe();
    };
  }, [account, ctx, offline, restoring]);

  function close() {
    ctx.openOverlay(null);
    getNodeActionBridge()?.focusNode(rowKey ?? id);
  }

  function restore() {
    if (!review || !version || problem || readOnly || restoring) return;
    setRestoring(true);
    ctx.run(
      restoreVersion(account, id, review, version).pipe(
        Effect.match({
          onSuccess: (synced) => {
            ctx.onCommandApplied?.();
            close();
            toast.success(
              synced
                ? "Text restored as a new edit"
                : "Text restored. Refreshing your outline…",
            );
          },
          onFailure: (error) => {
            setRestoring(false);
            setView(failure(error, true));
          },
        }),
      ),
    );
  }

  return (
    <>
      <NativeView
        name="versionHistory"
        model={{
          review,
          selected,
          problem,
          restoring,
          restore,
          close,
          locked: readOnly ? locked : undefined,
          select: (i) =>
            review && setView({ kind: "ready", review, selected: i }),
          older: () => setView({ kind: "loading", previous: review }),
          refresh: () => setView({ kind: "loading" }),
        }}
      />
      <RecoveryDialog
        close={close}
        busy={restoring}
        className="flex h-112 flex-col sm:h-88 sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle className="me-10">Version history</DialogTitle>
          <DialogDescription>
            Restoring replaces only this bullet’s text and saves it as a new
            edit.
          </DialogDescription>
        </DialogHeader>
        {restoring ? (
          <p role="status">Restoring text…</p>
        ) : problem ? (
          <p role="alert">{problem}</p>
        ) : !review ? (
          <p role="status">Loading versions…</p>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {version ? (
                <NativeSelect
                  aria-label="Earlier version"
                  className="min-w-0 flex-1 basis-48"
                  size="lg"
                  title={new Date(version.recordedAt).toLocaleString()}
                  value={selected}
                  onChange={(event) =>
                    setView({
                      kind: "ready",
                      review,
                      selected: Number(event.target.value),
                    })
                  }
                >
                  <VersionOptions versions={review.versions} />
                </NativeSelect>
              ) : (
                <p role="status">
                  {review.page.nextCursor
                    ? "No earlier text in these edits."
                    : "No earlier text to restore."}
                </p>
              )}
              {review.page.nextCursor && (
                <Button
                  variant="outline"
                  onClick={() => setView({ kind: "loading", previous: review })}
                >
                  Older versions
                </Button>
              )}
            </div>
            <div className="grid min-w-0 grow gap-4 sm:grid-cols-2">
              {version && (
                <TextPreview label="Earlier text" text={version.text} />
              )}
              <TextPreview
                label="Current text"
                text={review.page.currentText}
              />
            </div>
            {readOnly && <p role="status">{locked}</p>}
          </>
        )}
        {!restoring && (problem || version) && (
          <DialogFooter className="mt-auto flex-wrap">
            {problem && (
              <Button
                variant="outline"
                onClick={() => setView({ kind: "loading" })}
              >
                Refresh history
              </Button>
            )}
            <Button disabled={!!problem || readOnly} onClick={restore}>
              Restore this version
            </Button>
          </DialogFooter>
        )}
      </RecoveryDialog>
    </>
  );
}

function TextPreview({ label, text }: { label: string; text: string }) {
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-2">
      <h3 className="font-medium">{label}</h3>
      <p
        dir="auto"
        className="flex-1 rounded-xl bg-muted p-3 text-base whitespace-pre-wrap select-text"
      >
        {text || <span className="text-muted-foreground">Empty bullet</span>}
      </p>
    </section>
  );
}
