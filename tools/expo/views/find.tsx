import { useLayoutEffect, useMemo, useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import { filterShortcuts } from "@/components/query-filter-chips";

import type { FindChild } from "../search-filters";

import { useSurface } from "../panels";
import { destination, findSheets } from "../search";

let closeOpenSheets = () => {};
/** Close Find so an incoming Quick Add draft doesn't wait behind it. */
export function closeFindSheets() {
  closeOpenSheets();
}

function Find(p: NativeViews["find"]) {
  useLayoutEffect(() => {
    closeOpenSheets = () => {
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
  const rootId = p.rootId;
  if (rootId && recentIds[0] !== rootId)
    setRecentIds(
      [rootId, ...recentIds.filter((id) => id !== rootId)].slice(0, 6),
    );
  const nodes = p.nodes;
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
