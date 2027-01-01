import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import { openNodeSwitcher } from "@/components/node-switcher-opener";
import { filterShortcuts } from "@/components/query-filter-chips";
import { walkQueryNodes } from "@/data/filter-query";
import { isMirrorsEnabled } from "@/data/flags";

import type { FindChild } from "../search-filters";

import { useChrome, useSurface } from "../panels";
import { browseSheet, destination, findSheets } from "../search";

let closeOpenSheets = () => {};
/** Browse and Find sit above Quick Add, so a draft opened from outside the
 *  app (a share) would wait unseen behind them. Close them first. Neither
 *  holds anything a person would lose. */
export function closeFindSheets() {
  closeOpenSheets();
}

function Find(p: NativeViews["find"]) {
  const navigate = useNavigate();
  const [browseOpen, setBrowseOpen] = useState(false);
  useLayoutEffect(() => {
    closeOpenSheets = () => {
      setBrowseOpen(false);
      if (p.open) p.close();
    };
    return () => {
      closeOpenSheets = () => {};
    };
  });
  const [child, setChild] = useState<FindChild>(null);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [wasOpen, setWasOpen] = useState(p.open);
  if (wasOpen !== p.open) {
    setWasOpen(p.open);
    if (!p.open) setChild(null);
  }
  useEffect(() => {
    const rootId = p.rootId;
    if (rootId)
      setRecentIds((ids) =>
        [rootId, ...ids.filter((id) => id !== rootId)].slice(0, 6),
      );
  }, [p.rootId]);
  const browseNodes = useMemo(
    () =>
      browseOpen && !p.open
        ? Array.from(
            walkQueryNodes(p.index, null, {
              deduplicate: true,
              mirrorsEnabled: isMirrorsEnabled(),
            }),
            ({ node }) => node,
          )
        : [],
    [browseOpen, p.open, p.index],
  );
  const nodes = p.open ? p.nodes : browseNodes;
  const recent = useMemo(() => {
    if (!recentIds.length) return [];
    return nodes
      .filter(
        (n) =>
          n.id !== p.rootId &&
          n.bookmarkedAt == null &&
          recentIds.includes(n.id),
      )
      .sort((a, b) => recentIds.indexOf(a.id) - recentIds.indexOf(b.id))
      .slice(0, 5);
  }, [p.rootId, nodes, recentIds]);
  const bookmarks = useMemo(
    () =>
      browseOpen
        ? p.open
          ? p.bookmarks
          : browseNodes
              .filter((n) => n.bookmarkedAt != null)
              .sort((a, b) => (b.bookmarkedAt ?? 0) - (a.bookmarkedAt ?? 0))
        : [],
    [browseOpen, p.open, p.bookmarks, browseNodes],
  );
  useChrome({
    header: { browse: { label: "Browse", run: () => setBrowseOpen(true) } },
  });
  useSurface(
    browseOpen
      ? browseSheet(
          p.index,
          bookmarks,
          recent,
          () => setBrowseOpen(false),
          (id) => {
            if (id === p.rootId) return;
            if (id === null) void navigate({ to: "/", search: {} });
            else
              void navigate({
                to: "/$nodeId",
                params: { nodeId: id },
                search: {},
              });
          },
          openNodeSwitcher,
        )
      : null,
    40,
  );
  const sheets = p.open
    ? findSheets({
        ...p,
        shortcuts: () => filterShortcuts(p.query),
        child,
        setChild,
        recent,
      })
    : null;
  useSurface(sheets?.main ?? null, 40);
  useSurface(sheets?.nested ?? null, 50);
  return null;
}

function MoveDestination(p: NativeViews["moveDestination"]) {
  useSurface(
    p.open
      ? destination({
          query: p.query,
          setQuery: p.setQuery,
          showHome: p.showHome,
          copy: p.copy,
          index: p.index,
          results: p.results,
          bookmarks: p.bookmarks,
          commit: p.commit,
          focusSearch: p.focusSearch,
          close: p.close,
        })
      : null,
    50,
  );
  return null;
}

export const findViews = {
  find: Find,
  moveDestination: MoveDestination,
} satisfies Partial<NativeViewComponents>;
