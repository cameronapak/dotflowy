// A date route (`/YYYY-MM-DD`, issue #608) stands in for a day with no note.
// Once the day has one, the route is an alias for it. Ordinary zoom features,
// like a `?q=` filter, need a real node root, so the alias resolves to the
// note's address. It stays put on a page where the note was just written, so
// the first keystroke's caret survives; a filter there still resolves it.

import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getTreeIndex, subscribeTree } from "../../data/tree-store";
import {
  dailyIndexCollection,
  getMappedId,
  subscribeDailyIndex,
} from "./daily-index";
import { isDayRoute } from "./day-stream";

function subscribe(cb: () => void): () => void {
  const offIndex = subscribeDailyIndex(cb);
  const offTree = subscribeTree(cb);
  return () => {
    offIndex();
    offTree();
  };
}

export function useDateRouteAlias(): void {
  const params = useParams({ strict: false });
  // SAFETY: `/$nodeId` validates its search through validateOutlineSearch, so
  // `q` is a string or absent; other routes have no `nodeId` and never alias.
  const search = useSearch({ strict: false }) as { q?: string };
  const navigate = useNavigate();
  const rootId = params.nodeId ?? null;
  const dateRoute = isDayRoute(rootId) ? rootId : null;
  // The day's note, once its mapping and its node are both here.
  const noteId = useSyncExternalStore(
    subscribe,
    () => {
      if (!dateRoute) return null;
      const id = getMappedId(dateRoute);
      return id && getTreeIndex().byId.has(id) ? id : null;
    },
    () => null,
  );
  // Whether the day had no note when the loaded index first answered for this
  // route. Keyed by route, so a stale answer never applies to another date.
  const [answer, setAnswer] = useState<{
    route: string;
    empty: boolean;
  } | null>(null);
  const startedEmpty = answer?.route === dateRoute ? answer.empty : null;
  useEffect(() => {
    if (!dateRoute) return;
    let live = true;
    void dailyIndexCollection
      .toArrayWhenReady()
      .then(() => {
        if (live)
          setAnswer({
            route: dateRoute,
            empty: getMappedId(dateRoute) === null,
          });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [dateRoute]);

  useEffect(() => {
    if (!dateRoute || !noteId || startedEmpty === null) return;
    if (startedEmpty && !search.q) return;
    void navigate({
      to: "/$nodeId",
      params: { nodeId: noteId },
      search: (prev) => prev,
      replace: true,
    });
  }, [dateRoute, noteId, startedEmpty, search.q, navigate]);
}
