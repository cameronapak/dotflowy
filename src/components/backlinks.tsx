// Backlinks chrome -- CORE, not a plugin seam: it joins
// the mirror "appears in N places" family (one grammar for "this node's edges"),
// and core chrome may depend on the core-known `[[id]]` / date-token formats
// but never on the node-links plugin. Day-key lookup reads daily-index
// (`useScaffoldKey`) the same way `/today` and OutlineEditor already do --
// daily is a bundled first-party plugin, not a Lane-B peer. On a zoomed day,
// node-link referrers and date-token mentions share ONE list (index-by-key;
// mentions never mint). No `title:below` seam is invented for it.
// A seam is extracted when a second consumer proves it.
//
// Shape is Notion's, not Roam's: a quiet "{n} backlinks" line under the zoomed
// title, rendering NOTHING at zero, opening a mirror-places-style jump list on
// click. Zoom-only on purpose -- no per-row backlink chrome in the list (it
// would fight the node-decoration budget for information rarely needed
// mid-list).

import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionButton } from "@/components/ui/action-button";
import { hasNativeHost, useNativeSurface } from "@/host/native";
import { ChevronRightIcon, LinkIcon } from "@/lib/icons";

import type { Node } from "../data/tree";

import { collectBacklinkReferrerIds } from "../data/backlinks";
import { isValidDateKey } from "../data/date-links";
import { flattenNodeText } from "../data/node-links";
import { useBacklinkCount, useTreeIndex } from "../data/tree-store";
import { useScaffoldKey } from "../plugins/daily/daily-index";
import { requestFlashAfterNav } from "./flash-node";
import { Crumbs, crumbsFor } from "./mirror-places";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

/** Day key for unified date-mention backlinks, or null on non-day zoom roots. */
function useDayBacklinkKey(nodeId: string): string | null {
  const key = useScaffoldKey(nodeId);
  return key && isValidDateKey(key) ? key : null;
}

/**
 * The "{n} backlinks" affordance for the zoomed node. Mounted by OutlineEditor
 * directly under the ZoomedTitle; subscribes to a primitive count (the reverse
 * index bucket's length), so it re-renders only when the count changes and
 * renders null -- zero chrome, zero dialog -- while nothing links here.
 */
export function Backlinks({ nodeId }: { nodeId: string }) {
  const dayKey = useDayBacklinkKey(nodeId);
  const count = useBacklinkCount(nodeId, dayKey);
  const [open, setOpen] = useState(false);

  if (count === 0) return null;

  return (
    <>
      <ActionButton
        onClick={() => setOpen(true)}
        className="mt-1 mb-3 inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <LinkIcon className="size-3.5" aria-hidden="true" />
        {count} backlink{count === 1 ? "" : "s"}
      </ActionButton>
      {open && (
        <BacklinksDialog
          nodeId={nodeId}
          dayKey={dayKey}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * The jump list: one entry per REFERRING node (deduped by the reverse index),
 * its flattened text + disambiguating breadcrumb. Jump semantics mirror a
 * mirror instance's: zoom the referrer's PARENT and flash the referring row, so
 * you see the link in its surroundings (zooming the referrer itself would show
 * its text as a page title -- the link would be easy to miss).
 *
 * Mounted only while open, so its whole-index subscription (live text while the
 * list is up) never rides the editor's render path.
 */
function BacklinksDialog({
  nodeId,
  dayKey,
  onClose,
}: {
  nodeId: string;
  dayKey: string | null;
  onClose: () => void;
}) {
  const index = useTreeIndex();
  const navigate = useNavigate();

  const referrers: Node[] = collectBacklinkReferrerIds(index, nodeId, dayKey)
    .map((id) => index.byId.get(id))
    .filter((n): n is Node => n != null);

  function goTo(referrer: Node) {
    onClose();
    // Show the referring bullet in context: zoom its parent (Home when
    // top-level) and flash the row once that view mounts -- the mirror-places
    // jump grammar (scrollRowIntoView brings a windowed row on screen).
    requestFlashAfterNav(referrer.id);
    const parent = referrer.parentId;
    if (parent == null) navigate({ to: "/" });
    else navigate({ to: "/$nodeId", params: { nodeId: parent } });
  }

  useNativeSurface(
    hasNativeHost()
      ? {
          title:
            referrers.length +
            (referrers.length === 1 ? " backlink" : " backlinks"),
          close: onClose,
          rows: [
            {
              label: "Nodes whose text links here or mentions this date.",
              disabled: true,
              note: true,
            },
            ...referrers.map((referrer) => ({
              label: flattenNodeText(index, referrer.text).trim() || "Untitled",
              detail: crumbsFor(index, referrer.id).join(" › ") || "Home",
              disclosure: true,
              run: () => goTo(referrer),
            })),
          ],
        }
      : null,
    60,
  );

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent appearance="flush" className="gap-0 sm:max-w-md">
        <DialogHeader appearance="list">
          <DialogTitle className="flex items-center gap-1.5">
            <LinkIcon className="size-4 shrink-0 text-muted-foreground" />
            {referrers.length} backlink{referrers.length === 1 ? "" : "s"}
          </DialogTitle>
          <DialogDescription>
            Nodes whose text links here or mentions this date.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-[60vh] min-w-0 scroll-fade overflow-y-auto overscroll-contain px-2 pb-2">
          {referrers.map((referrer) => (
            <li key={referrer.id}>
              <ActionButton
                onClick={() => goTo(referrer)}
                className="grid w-full grid-cols-[1fr_auto] items-center gap-2.5 rounded-md px-2 py-2 text-start outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-sm">
                    {flattenNodeText(index, referrer.text).trim() || "Untitled"}
                  </span>
                  <Crumbs crumbs={crumbsFor(index, referrer.id)} />
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </ActionButton>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
