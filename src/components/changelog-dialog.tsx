import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { ExternalLinkIcon } from "@/lib/icons";

import type { Bump, Release } from "../data/changelog-data";

import { markChangelogSeen, useChangelog } from "../data/changelog-cursor";
import { hasBreaking, RELEASES_URL, releases } from "../data/changelog-data";
import { parseInlineMarkdown } from "../data/changelog-markdown";
import { setChangelogOpener } from "./changelog-opener";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

/**
 * "What's new" — the in-app changelog (ADR 0046).
 *
 * A dialog, mounted once in `__root.tsx` beside the other module-singleton
 * dialogs, reached from three surfaces through `openChangelog()`: the header
 * badge, the More menu, and Cmd+K.
 *
 * Not a route: SPA mode prerenders only the shell, so an in-app `/changelog`
 * would be neither crawlable nor shareable, and everything under `AuthGate` is
 * authed-only anyway. The branded public page is `dotflowy.com/changelog`;
 * GitHub Releases stay the feed, linked at the bottom. Not the Tier-3 panel
 * either: `openPanel` is ADR 0031's containment boundary for untrusted Lane-B
 * code, and core chrome must not squat in the room built to hold it.
 *
 * Opening it marks everything read. That is the only write, and it is why the
 * badge can be trusted: the badge and the dialog cannot disagree about what
 * "seen" means.
 */

/** The reader's axis, straight off the bump type — there is no `category` field
 *  to keep honest, because MAJOR/MINOR/PATCH already say this (ADR 0046). */
const BUMP_LABEL = {
  major: "Changed",
  minor: "Added",
  patch: "Fixed",
} satisfies Record<Bump, string>;

const BUMP_VARIANT = {
  major: "default",
  minor: "secondary",
  patch: "outline",
} satisfies Record<Bump, "default" | "secondary" | "outline">;

function formatDate(date: string): string {
  // `date` is a local calendar day (`YYYY-MM-DD`). Parsed bare it would be read
  // as UTC midnight and render as the previous day west of Greenwich, so build
  // the Date from its parts (the daily-notes rule).
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * A fragment's inline markdown, read rather than printed.
 *
 * React nodes, never `dangerouslySetInnerHTML`: the archive is first-party, but
 * a summary is still text flowing from a file into the DOM, and the segment
 * shape means it can never be anything but text. Bold lands on the foreground
 * colour so it actually reads as emphasis against the muted paragraph.
 */
function InlineMarkdown({ source }: { source: string }) {
  return (
    <>
      {parseInlineMarkdown(source).map((segment, i) => {
        if (segment.kind === "strong") {
          return (
            <strong key={i} className="font-medium text-foreground">
              {segment.value}
            </strong>
          );
        }
        if (segment.kind === "code") {
          return (
            <code
              key={i}
              // No vertical padding: a chip on one line of a wrapped paragraph
              // would otherwise make that line taller than its neighbours.
              className="rounded bg-muted px-1 font-mono text-[0.9em] text-foreground"
            >
              {segment.value}
            </code>
          );
        }
        return <span key={i}>{segment.value}</span>;
      })}
    </>
  );
}

const days = new Map<string, Release[]>();
for (const release of releases) {
  const group = days.get(release.date);
  if (group) group.push(release);
  else days.set(release.date, [release]);
}

function ReleaseSection({ release }: { release: Release }) {
  return (
    <section
      className="flex min-w-0 shrink-0 flex-col gap-3"
      data-testid="changelog-release"
    >
      <h4 className="text-xs text-muted-foreground">v{release.version}</h4>
      {/* Stack badges above full-width summaries on phones. Desktop keeps a
          shared badge column so different label widths do not stagger text. */}
      <ul className="grid grid-cols-1 gap-x-2 gap-y-4 sm:grid-cols-[76px_minmax(0,1fr)] sm:gap-y-2">
        {release.entries.map((entry, i) => (
          <li
            key={i}
            className="grid min-w-0 grid-cols-1 items-start gap-y-1 text-sm sm:col-span-2 sm:grid-cols-subgrid"
          >
            <Badge
              variant={BUMP_VARIANT[entry.bump]}
              className="mt-0.5 justify-center justify-self-start sm:justify-self-stretch"
            >
              {BUMP_LABEL[entry.bump]}
            </Badge>
            <span className="min-w-0 wrap-anywhere whitespace-pre-line text-muted-foreground">
              <InlineMarkdown source={entry.summary} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ChangelogDialog() {
  const [open, setOpen] = useState(false);
  const { today } = useChangelog();
  const [breaking, setBreaking] = useState(false);

  useEffect(() => {
    setChangelogOpener(() => {
      markChangelogSeen((unread) => setBreaking(hasBreaking(unread)));
      setOpen(true);
    });
    return () => setChangelogOpener(null);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
        data-testid="changelog-dialog"
      >
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>What's new</DialogTitle>
          <DialogDescription>
            Every change to Dotflowy, newest first.
          </DialogDescription>
        </DialogHeader>

        {breaking && (
          <aside
            aria-label="About these updates"
            className="flex shrink-0 flex-col gap-1 rounded-lg bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground"
          >
            <p className="font-medium text-foreground">
              Updates to how things work
            </p>
            <p>
              Entries marked{" "}
              <strong className="font-medium text-foreground">Changed</strong>{" "}
              explain what’s different and any steps you need to take.
            </p>
          </aside>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 scroll-fade-y flex-col gap-6 overflow-y-auto overscroll-contain sm:max-h-[50vh] sm:pr-1">
          {Array.from(days, ([date, group]) => (
            <section key={date} className="flex shrink-0 flex-col gap-3">
              <h3 className="text-sm font-semibold">
                <time dateTime={date}>
                  {date === today ? "Today" : formatDate(date)}
                </time>
              </h3>
              {group.map((release) => (
                <ReleaseSection key={release.version} release={release} />
              ))}
            </section>
          ))}
        </div>

        <DialogFooter className="shrink-0 flex-col sm:flex-col">
          <Link
            to="/settings"
            hash="account"
            onClick={() => setOpen(false)}
            className="self-start text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Change how often you hear about updates
          </Link>
          <div className="flex items-center justify-between">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                window.open(RELEASES_URL, "_blank", "noopener,noreferrer")
              }
            >
              <ExternalLinkIcon />
              All releases
            </Button>
            <Button onClick={() => setOpen(false)}>Done</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
