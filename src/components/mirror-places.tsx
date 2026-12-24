import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import { ChevronRightIcon, CopyPlusIcon } from "@/lib/icons";

import { waitForPendingWritesE } from "../data/api";
import { getAppliedSeq, resyncNodes, waitForSeqE } from "../data/collection";
import { capture } from "../data/history";
import { PASTE_MAX_NODES } from "../data/markdown-import";
import { unlinkMirrors } from "../data/mutations";
import { flattenNodeText } from "../data/node-links";
import { appRuntime } from "../data/runtime";
import { notifySaveFailed } from "../data/save-failure";
import { runStructuralTracked } from "../data/structural";
import {
  buildTrail,
  countSubtreeNodes,
  isNodeLocked,
  trueSourceOf,
  type Node,
  type TreeIndex,
} from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import { useTree } from "../data/useTree";
import { requestFlashAfterNav } from "./flash-node";
import { setMirrorPlacesOpener } from "./mirror-places-opener";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";

/**
 * The "appears in N places" jump list. Opened from a
 * mirror-count badge ({@link MirrorBadge}), it lists every occurrence of a
 * mirrored node -- the SOURCE plus each mirror INSTANCE -- and jumps to the one
 * you pick.
 *
 * Jump semantics, mirroring `/move`'s "Go": the SOURCE zooms to itself (you land
 * on the original, with its subtree). A MIRROR zooms to its parent's view and
 * flashes the instance row, so you see the copy highlighted in its surroundings
 * -- a mirror can't be a sane zoom ROOT (its children come from windowing the
 * source, so `childrenOf(instance)` is empty), which is why we zoom the parent.
 *
 * Self-contained and mounted once in `__root.tsx`, like the quick-switcher and
 * the move dialog; the badge reaches it via {@link openMirrorPlaces}. The data
 * view ({@link MirrorPlacesInner}, which calls `useTree`) is client-only so its
 * `useLiveQuery` can't hard-fail the `/` prerender (SPA mode).
 */

interface Place {
  /** The source node, or one of its mirror instances. */
  node: Node;
  isSource: boolean;
}

export function MirrorPlaces() {
  const [instanceId, setInstanceId] = useState<string | null>(null);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  useEffect(() => {
    setMirrorPlacesOpener(setInstanceId);
    return () => {
      setMirrorPlacesOpener(null);
    };
  }, []);

  if (!mounted) return null;

  return (
    <MirrorPlacesInner
      instanceId={instanceId}
      onClose={() => setInstanceId(null)}
    />
  );
}

function MirrorPlacesInner({
  instanceId,
  onClose,
}: {
  instanceId: string | null;
  onClose: () => void;
}) {
  const { index } = useTree();
  const navigate = useNavigate();

  // Normalize whatever id we were handed (a content id is already the source,
  // but a raw mirror id flattens to it) and read the live source node.
  const source = instanceId
    ? index.byId.get(trueSourceOf(index, instanceId))
    : null;

  const places = useMemo<Place[]>(() => {
    if (!source) return [];
    const list: Place[] = [{ node: source, isSource: true }];
    for (const id of index.mirrorsBySource.get(source.id) ?? []) {
      const n = index.byId.get(id);
      if (n) list.push({ node: n, isSource: false });
    }
    return list;
  }, [index, source]);

  const open = places.length > 1;
  const editable = source && !isNodeLocked(index, source.id);
  const title = source
    ? flattenNodeText(index, source.text).trim() || "Untitled"
    : "";

  function unsync(ids: string[]) {
    if (!source) return;
    const sourceId = source.id;
    const all = ids.length > 1;
    onClose();
    appRuntime.runFork(
      Effect.gen(function* () {
        // Drain edits first, then refuse a concurrent unlink rather than
        // inserting two independent sets of children under the same row.
        yield* waitForSeqE(yield* waitForPendingWritesE);
        const current = getTreeIndex();
        if (
          all &&
          current.mirrorsBySource.get(sourceId)?.length !== ids.length
        ) {
          toast.error(
            "The list of mirrors changed. Open it again to review the new list.",
          );
          return;
        }
        // A small subtree repeated across many places can multiply into a
        // much larger write. Bound it before allocating any copies.
        if (
          all &&
          countSubtreeNodes(current, [sourceId]) * ids.length > PASTE_MAX_NODES
        ) {
          toast.error(
            "Too many bullets to unsync at once. Unsync one mirror at a time.",
          );
          return;
        }
        const drop = capture(current, all ? instanceId : ids[0], null, {
          label: "mirror",
        });
        const { result, persisted } = runStructuralTracked(
          () => unlinkMirrors(current, ids, sourceId),
          getAppliedSeq(),
        );
        if (!result) {
          drop();
          toast.error("The mirror changed or is locked. Nothing was unsynced.");
          return;
        }
        persisted.then(
          () =>
            toast.success(
              all ? `${ids.length} mirrors unsynced` : "Mirror unsynced",
            ),
          (error) => {
            drop();
            notifySaveFailed(error);
            resyncNodes();
          },
        );
      }),
    );
  }

  function goToPlace(place: Place) {
    onClose();
    if (place.isSource) {
      // The original: zoom it directly so you land inside its subtree.
      navigate({ to: "/$nodeId", params: { nodeId: place.node.id } });
      return;
    }
    // A mirror: zoom its parent and flash the instance once that view mounts
    // (scrollRowIntoView brings it on screen if windowed). Home for a top-level
    // mirror. See flash-node.ts / OutlineEditor's consumeFlashAfterNav.
    requestFlashAfterNav(place.node.id);
    const parent = place.node.parentId;
    if (parent == null) navigate({ to: "/" });
    else navigate({ to: "/$nodeId", params: { nodeId: parent } });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {/* DialogContent is a grid; its items need min-w-0 or their nowrap
          (truncate) text sets the track's min width and blows the dialog open
          past its max-w. sm:max-w-md (not max-w-md) keeps the base
          max-w-[calc(100%-2rem)] mobile guard out of tailwind-merge's way. */}
      <DialogContent
        appearance="flush"
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 data-nested-dialog-open:invisible sm:max-w-md"
      >
        <DialogHeader appearance="list">
          <DialogTitle className="flex items-center gap-1.5">
            <CopyPlusIcon className="size-4 shrink-0 text-muted-foreground" />
            Appears in {places.length} places
          </DialogTitle>
          <DialogDescription className="line-clamp-4">
            {title}
          </DialogDescription>
        </DialogHeader>
        <ul className="grid max-h-[60vh] min-w-0 scroll-fade grid-cols-[minmax(0,1fr)_auto] gap-x-1 overflow-y-auto overscroll-contain px-2 pb-2">
          {places.map((place) => (
            <PlaceRow
              key={place.node.id}
              place={place}
              crumbs={crumbsFor(index, place.node.id)}
              onSelect={() => goToPlace(place)}
              current={place.node.id === instanceId}
              onUnlink={
                place.isSource || !editable
                  ? undefined
                  : () => unsync([place.node.id])
              }
            />
          ))}
        </ul>
        {editable && places.length > 2 && (
          <DialogFooter className="m-0 flex-row items-center justify-between gap-3 sm:justify-between">
            <span className="text-sm text-muted-foreground">
              Unsynced copies keep their content.
            </span>
            <Dialog key={JSON.stringify(places.map((p) => p.node.id))}>
              <DialogTrigger
                render={
                  <Button
                    variant="outline"
                    className="pointer-coarse:min-h-11"
                  />
                }
              >
                Unsync all
              </DialogTrigger>
              <DialogContent showCloseButton={false}>
                <DialogHeader>
                  <DialogTitle>Unsync {places.length - 1} mirrors?</DialogTitle>
                  <DialogDescription>
                    Every copy stays in place. Edits will no longer sync between
                    these {places.length} places. Nested mirrors stay linked.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose
                    render={
                      <Button
                        variant="outline"
                        className="pointer-coarse:min-h-11"
                      />
                    }
                  >
                    Cancel
                  </DialogClose>
                  <Button
                    className="pointer-coarse:min-h-11"
                    onClick={() =>
                      unsync(places.slice(1).map((p) => p.node.id))
                    }
                  >
                    Unsync all
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Ancestor texts top-down, excluding the node itself -- the disambiguating
 *  breadcrumb. Empty = the occurrence sits at the top level. Shared with the
 *  backlinks list -- same jump-list grammar. */
export function crumbsFor(index: TreeIndex, id: string): string[] {
  return buildTrail(index, id)
    .slice(0, -1)
    .map((n) => flattenNodeText(index, n.text).trim() || "Untitled");
}

function PlaceRow({
  place,
  crumbs,
  onSelect,
  current,
  onUnlink,
}: {
  place: Place;
  crumbs: string[];
  onSelect: () => void;
  current: boolean;
  onUnlink?: () => void;
}) {
  return (
    <li className="col-span-2 grid grid-cols-subgrid items-center">
      <ActionButton
        onClick={onSelect}
        className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-md px-2 py-2 text-start outline-none hover:bg-accent focus-visible:bg-accent"
      >
        <Badge
          variant={place.isSource ? "outline" : "secondary"}
          className="w-20 justify-center"
        >
          {place.isSource ? "Source" : current ? "This mirror" : "Mirror"}
        </Badge>
        <Crumbs crumbs={crumbs} />
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </ActionButton>
      {onUnlink && (
        <Button
          variant="ghost"
          size="sm"
          className="pointer-coarse:min-h-11"
          aria-label={
            current
              ? "Unsync this mirror"
              : `Unsync mirror in ${crumbs.join(" / ") || "Home"}`
          }
          onClick={onUnlink}
        >
          Unsync
        </Button>
      )}
    </li>
  );
}

/**
 * One-line breadcrumb that truncates from the HEAD, not the tail. Deep trails
 * collapse to "first › … › parent" (the immediate parent disambiguates best,
 * so the tail is what must survive; the full trail rides the title tooltip).
 * The parent crumb is rigid (shrink-0, capped at 60% so a giant name can't
 * evict the trail entirely); ancestors shrink first, down to a min-w-6 sliver.
 * End-truncating the joined string would hide exactly the crumb that tells
 * the places apart. Shared with the backlinks list.
 */
export function Crumbs({ crumbs }: { crumbs: string[] }) {
  if (crumbs.length === 0) {
    return <span className="truncate text-sm text-muted-foreground">Home</span>;
  }
  const shown =
    crumbs.length <= 2
      ? crumbs
      : [...crumbs.slice(0, 1), "…", ...crumbs.slice(-1)];
  const last = shown.length - 1;
  return (
    <span
      title={crumbs.join(" › ")}
      className="flex min-w-0 items-center text-sm text-muted-foreground"
    >
      {shown.map((crumb, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <span
              aria-hidden="true"
              className="shrink-0 px-1 text-muted-foreground/50"
            >
              ›
            </span>
          )}
          <span
            className={
              i < last
                ? "min-w-6 shrink-[999] truncate"
                : shown.length === 1
                  ? "min-w-0 truncate"
                  : "max-w-3/5 min-w-0 shrink-0 truncate"
            }
          >
            {crumb}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
