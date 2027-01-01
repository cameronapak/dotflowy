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

import { NativeView } from "@/host/native";
import { ChevronRightIcon, CopyPlusIcon, UnlinkIcon } from "@/lib/icons";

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

declare module "@/host/native" {
  interface NativeViews {
    mirrorPlaces: {
      open: boolean;
      title: string;
      index: TreeIndex;
      /** The source first, then its mirrors. */
      places: readonly Place[];
      /** The place the list was opened from. */
      instanceId: string | null;
      editable: boolean;
      goTo: (place: Place) => void;
      unsync: (ids: string[]) => void;
      close: () => void;
    };
  }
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

  const mirrors = places.slice(1);
  const open = mirrors.length > 0;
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
    <>
      <NativeView
        name="mirrorPlaces"
        model={{
          open,
          title,
          index,
          places,
          instanceId,
          editable: !!editable,
          goTo: goToPlace,
          unsync,
          close: onClose,
        }}
      />
      <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
        {/* DialogContent is a grid; its items need min-w-0 or their nowrap
          (truncate) text sets the track's min width and blows the dialog open
          past its max-w. sm:max-w-md (not max-w-md) keeps the base
          max-w-[calc(100%-2rem)] mobile guard out of tailwind-merge's way. */}
        <DialogContent
          appearance="flush"
          className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 data-nested-dialog-open:invisible sm:max-w-md"
        >
          <DialogHeader appearance="list" className="me-8 min-w-0">
            <DialogTitle className="line-clamp-2 break-words">
              {title}
            </DialogTitle>
            <DialogDescription className="flex items-center gap-1.5">
              <CopyPlusIcon className="size-4 shrink-0" />
              Appears in {places.length} places
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-[60vh] min-w-0 scroll-fade overflow-y-auto overscroll-contain px-2 pb-2">
            {places.map((place) => {
              const { node, isSource } = place;
              const crumbs = crumbsFor(index, node.id);
              const path = crumbs.join(" / ") || "Home";
              const current = node.id === instanceId;
              return (
                <li
                  key={node.id}
                  className="flex min-h-14 items-center gap-2 ps-2"
                >
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="truncate font-medium" title={path}>
                      {crumbs.at(-1) ?? "Home"}
                    </div>
                    <div className="truncate text-muted-foreground">
                      {isSource ? "Source" : current ? "This mirror" : "Mirror"}
                      {crumbs.length > 1 &&
                        ` · ${crumbs.slice(0, -1).join(" › ")}`}
                    </div>
                  </div>
                  {editable && !isSource && (
                    <Button
                      variant="outline"
                      className="pointer-coarse:touch-hitbox"
                      aria-label={
                        current
                          ? "Unsync this mirror"
                          : `Unsync mirror in ${path}`
                      }
                      onClick={() => unsync([node.id])}
                    >
                      Unsync
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className="pointer-coarse:min-h-11"
                    aria-label={`Go to ${isSource ? "source" : "mirror"} in ${path}`}
                    onClick={() => goToPlace(place)}
                  >
                    Go to{" "}
                    <ChevronRightIcon
                      data-icon="inline-end"
                      className="text-muted-foreground"
                    />
                  </Button>
                </li>
              );
            })}
          </ul>
          {editable && (
            <div className="flex items-center justify-between gap-2 border-t p-3 ps-4">
              <p className="text-sm text-muted-foreground">
                Unsynced copies keep their content.
              </p>
              {mirrors.length > 1 && (
                <UnsyncAll
                  key={JSON.stringify(mirrors.map((p) => p.node.id))}
                  count={mirrors.length}
                  onConfirm={() => unsync(mirrors.map((p) => p.node.id))}
                />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function UnsyncAll({
  count,
  onConfirm,
}: {
  count: number;
  onConfirm: () => void;
}) {
  return (
    <Dialog>
      <DialogTrigger
        render={<Button variant="ghost" className="pointer-coarse:min-h-11" />}
      >
        <UnlinkIcon data-icon="inline-start" /> Unsync all…
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Unsync {count} mirrors?</DialogTitle>
          <DialogDescription>
            Every copy stays in place, but edits will no longer sync between
            them. Mirrors inside these copies stay linked.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose
            render={
              <Button variant="outline" className="pointer-coarse:min-h-11" />
            }
          >
            Cancel
          </DialogClose>
          <Button className="pointer-coarse:min-h-11" onClick={onConfirm}>
            Unsync all
          </Button>
        </DialogFooter>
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
