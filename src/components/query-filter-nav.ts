import type { useNavigate } from "@tanstack/react-router";

import { routeSearch } from "@/host/native";

import { setFilterTerm, tokenizeQuery } from "../data/filter-query";
import { openNodeSwitcher } from "./node-switcher-opener";

// The `?q=` filter is CORE chrome now (the query grammar). This
// module holds the route writers so surfaces OUTSIDE the React tree (a
// tags-plugin chip click, the Cmd+F hotkey, Find's Show in outline) can drive
// the filter without a hook. The React half (the hook + the applied-filter
// pill) lives in `query-filter.tsx`, which binds these on mount.

type NavigateFn = ReturnType<typeof useNavigate>;

let navigateRef: NavigateFn | null = null;
let rootIdRef: string | null = null;

/** Bind live route writers for handlers that run outside React hooks. Called by
 *  `useQueryFilter` in an effect. */
export function bindQueryFilterNav(
  navigate: NavigateFn,
  rootId: string | null,
) {
  navigateRef = navigate;
  rootIdRef = rootId;
}

/** Write a raw `?q=` string (empty = drop the param), zoom-scoped to the current
 *  root. `replace` avoids spamming history on live-as-you-type edits. */
export function writeQuery(q: string, opts?: { replace?: boolean }) {
  if (!navigateRef) return;
  document.querySelector("[data-tag-flight]")?.remove();
  const trimmed = q.trim();
  const nextSearch = trimmed ? { q: trimmed } : {};
  const replace = opts?.replace ?? false;
  const root = rootIdRef;
  if (root === null)
    return navigateRef({ to: "/", search: nextSearch, replace });
  else
    return navigateRef({
      to: "/$nodeId",
      params: { nodeId: root },
      search: nextSearch,
      replace,
    });
}

export async function toggleTagFilter(name: string, chip: HTMLElement) {
  const current = tokenizeQuery(
    new URLSearchParams(routeSearch()).get("q") ?? undefined,
  );
  const tag = "#" + name;
  const active = current.some(
    (token) => token.toLowerCase() === tag.toLowerCase(),
  );
  const query = setFilterTerm(current, tag, active ? "" : tag);
  if (active || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    return writeQuery(query);

  // Filtering can move or unmount the source row. Measure before navigating,
  // then aim at the pill once the new route has rendered it.
  const from = chip.getBoundingClientRect();
  const { color, font } = getComputedStyle(chip);
  await writeQuery(query);
  requestAnimationFrame(() => {
    const to = document
      .querySelector("[data-filter-pill]")
      ?.getBoundingClientRect();
    if (!to?.width || new URLSearchParams(routeSearch()).get("q") !== query)
      return;
    const copy = document.createElement("span");
    copy.textContent = tag;
    copy.inert = true;
    copy.dataset.tagFlight = "";
    copy.className =
      "pointer-events-none fixed z-50 flex items-center justify-center rounded-4xl border border-current bg-background px-2 wrap-anywhere";
    Object.assign(copy.style, {
      color,
      font,
      left: `${from.left}px`,
      top: `${from.top}px`,
      width: `${from.width}px`,
      height: `${from.height}px`,
    });
    document.body.append(copy);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const flight = copy.animate(
      [
        { transform: "none", opacity: 1 },
        { opacity: 0.95, offset: 0.6 },
        { transform: `translate(${dx}px,${dy}px) scale(0.7)`, opacity: 0 },
      ],
      { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    );
    flight.onfinish = flight.oncancel = () => copy.remove();
  });
}

/** Cmd+F, the More menu, and the filter pill all open the one search box,
 *  scoped to the current node and prefilled with the active filter. */
export function openFilterInput() {
  openNodeSwitcher({
    query: new URLSearchParams(routeSearch()).get("q") ?? "",
    scope: "here",
  });
}
