import type { FindScope } from "@/components/node-switcher-opener";
import type { CommandCenterAction } from "@/data/command-center";
import type { FilterSuggestion } from "@/data/filter-query";
import type { SavedQueryRow } from "@/data/saved-queries-core";
import type { Node, TreeIndex } from "@/data/tree";
import type { SearchAction } from "@/plugins/types";

import { CODE_RUN_PATTERN } from "@/data/code";
import { FILE_PATTERN, IMAGE_PATTERN } from "@/data/images";
import { flattenNodeText } from "@/data/node-links";
import { buildTrail } from "@/data/tree";
import { instanceIdForKey } from "@/data/visible-order";
import { searchAnnotation } from "@/plugins/registry";

import type { FindChild, Shortcuts } from "./search-filters";
import type { Item, Surface } from "./surface";

import { filterRows, filterTokens } from "./search-filters";
import { symbolFor } from "./symbols";

const hint = (label: string): Item => ({ label, disabled: true, note: true });

// Translate command copy only, never user text or searchable command data.
const commandCopy = (text: string) => text.replace(/\bnode(s?)\b/g, "bullet$1");

const attachments = new RegExp(
  `${CODE_RUN_PATTERN}|${IMAGE_PATTERN}|${FILE_PATTERN}`,
  "gu",
);

function actionLabel(index: TreeIndex, id: string | null, fallback: string) {
  const text = id && index.byId.get(instanceIdForKey(id))?.text;
  if (!text || !text.includes("](")) return fallback;
  // A focused bullet can differ from the zoom root. Never relabel its actions.
  if (flattenNodeText(index, text).trim() !== fallback) return fallback;
  const title = text.replace(attachments, (token) =>
    token.startsWith("`") ? token : " ",
  );
  return flattenNodeText(index, title).trim() || fallback;
}

function field(
  placeholder: string,
  value: string,
  change: (value: string) => void,
  submit?: () => void,
  autofocus = true,
): Item {
  return {
    label: placeholder,
    input: { placeholder, value, change, submit, autofocus },
  };
}

function nodeLabel(index: TreeIndex, node: Node, flatten: boolean) {
  const name = (n: Node) =>
    (flatten ? flattenNodeText(index, n.text) : n.text).trim() || "Untitled";
  const annotation = searchAnnotation(node);
  return {
    label: name(node) + (annotation ? ` (${annotation})` : ""),
    detail: buildTrail(index, node.id).slice(0, -1).map(name).join(" › "),
  };
}

export function browseSheet(
  index: TreeIndex,
  bookmarks: Node[],
  recent: Node[],
  close: () => void,
  navigate: (id: string | null) => void,
  search: () => void,
): Surface {
  const rows: Item[] = [
    {
      label: "Home",
      run: () => {
        close();
        navigate(null);
      },
    },
    {
      label: "Search",
      run: () => {
        close();
        search();
      },
    },
  ];
  for (const [header, nodes] of [
    ["Bookmarks", bookmarks],
    ["Recent", recent],
  ] as const)
    for (const node of nodes)
      rows.push({
        header: node === nodes[0] ? header : undefined,
        ...nodeLabel(index, node, true),
        run: () => {
          close();
          navigate(node.id);
        },
      });
  return { title: "Browse", rows, close };
}

type Picker = {
  query: string;
  setQuery: (text: string) => void;
  showHome: boolean;
  close: () => void;
} & (
  | {
      copy: { title: string; placeholder: string; heading: string };
      index: TreeIndex;
      results: { node: Node }[] | null;
      bookmarks: Node[];
      commit: (id: string | null) => void;
      focusSearch: boolean;
    }
  | {
      results: Node[];
      current?: string;
      label: (node: Node) => string;
      onPick: (target: { parentId: string | null; label: string }) => void;
    }
);

export function destination(p: Picker): Surface {
  const rows: Item[] = [];
  if ("current" in p && p.current && !p.query.trim())
    rows.push({
      label: p.current === "Top level" ? "Home" : p.current,
      checked: true,
      radio: true,
      run: p.close,
    });
  if (
    p.showHome &&
    !("current" in p && p.current === "Top level" && !p.query.trim())
  )
    rows.push(
      "commit" in p
        ? { label: "Home", run: () => p.commit(null) }
        : {
            label: "Home",
            run: () => p.onPick({ parentId: null, label: "Top level" }),
          },
    );
  if ("commit" in p) {
    const nodes = p.results?.map((r) => r.node) ?? p.bookmarks;
    if (!nodes.length && !p.results)
      rows.push(hint("Type to search your bullets."));
    else if (!nodes.length && !p.showHome) rows.push(hint("No matches."));
    for (const node of nodes)
      rows.push({
        header:
          node === nodes[0]
            ? p.results
              ? p.copy.heading
              : "Bookmarks"
            : undefined,
        ...nodeLabel(p.index, node, false),
        run: () => p.commit(node.id),
      });
  } else {
    for (const node of p.results) {
      const label = p.label(node);
      rows.push({
        header:
          !p.query.trim() && node === p.results[0] ? "Capture into" : undefined,
        label,
        run: () => p.onPick({ parentId: node.id, label }),
      });
    }
  }
  const copy =
    "copy" in p
      ? p.copy
      : { title: "Capture destination", placeholder: "Search" };
  rows.unshift(
    field(
      copy.placeholder,
      p.query,
      p.setQuery,
      rows.find((row) => row.run)?.run,
      "focusSearch" in p ? p.focusSearch : true,
    ),
  );
  return { title: copy.title, rows, close: p.close };
}

type Hit = { item: { node: Node } };
type Find = {
  query: string;
  changeQuery: (text: string) => void;
  insertQuery: (text: string) => void;
  selection: string;
  close: () => void;
  scope: FindScope;
  scopeOptions: { value: FindScope; label: string; count?: number }[];
  chooseScope: (scope: FindScope) => void;
  canShowInOutline: boolean;
  filterInPlace: (home?: boolean) => void;
  filters: string[];
  filtersOpen: boolean;
  setFiltersOpen: (open: boolean) => void;
  shortcuts: () => Shortcuts;
  child: FindChild;
  setChild: (child: FindChild) => void;
  actionNodeId: string | null;
  subLabel: string;
  backToList: () => void;
  shownSub: CommandCenterAction[];
  runAction: (action: CommandCenterAction) => void;
  suggestionGroups: { heading: string; items: FilterSuggestion[] }[];
  token: { start: number; end: number };
  sourceName: (suggestion: FilterSuggestion) => string | undefined;
  showCommands: boolean;
  ambientTargetId?: string | null;
  ambientLabel: string;
  shownAmbient: CommandCenterAction[];
  browsing: boolean;
  shownActions: SearchAction[];
  shownGlobals: CommandCenterAction[];
  commandCount?: number;
  index: TreeIndex;
  go: (id: string) => void;
  openActions: (id: string) => void;
  shownHere: Hit[];
  shownAway: Hit[];
  shownClose: Hit[];
  hereCount?: number;
  awayCount: number;
  rootId: string | null;
  recent: Node[];
  bookmarks: Node[];
  results: Hit[] | null;
  limit: number;
  saved: readonly SavedQueryRow[];
  savedMatches: readonly SavedQueryRow[];
  runSavedFilter: (query: string) => void;
  renameSavedQuery: (id: string, name: string) => void;
  deleteSavedQuery: (id: string) => void;
};

export function findSheets(f: Find) {
  const rows: Item[] = [];
  const tools: Item[] = [];
  let nested: Surface | null = null;
  // Only command entries participate in Return, not the scope, filter or
  // disclosure buttons. Respect a reopened result and cmdk's literal default.
  const commands = new Map<string, () => void>();
  function command(id: string, item: Item) {
    rows.push(item);
    if (!item.disabled && item.run) commands.set(id, item.run);
  }
  function action(a: CommandCenterAction, header?: string) {
    command(a.id, {
      header,
      label: commandCopy(a.label),
      symbol: symbolFor(a.icon),
      detail: commandCopy(a.description),
      disabled: a.disabled,
      run: () => f.runAction(a),
    });
  }
  function nodes(heading: string, list: Node[]) {
    for (const node of list) {
      const info = nodeLabel(f.index, node, true);
      command(node.id, {
        ...info,
        header: node === list[0] ? heading : undefined,
        run: () => f.go(node.id),
      });
      rows.push({
        label: `Actions on: ${info.label}`,
        accessory: true,
        run: () => f.openActions(node.id),
      });
    }
  }
  const { query, scope, child, setChild } = f;
  const placeholder = f.actionNodeId
    ? "Filter actions…"
    : scope === "here"
      ? "Search this bullet…"
      : scope === "commands"
        ? "Search commands…"
        : "Search";
  if (f.actionNodeId) {
    const heading = `Actions on: ${actionLabel(f.index, f.actionNodeId, f.subLabel)}`;
    if (!f.shownSub.length)
      rows.push({ ...hint("No matching actions."), header: heading });
    f.shownSub.forEach((a, i) => action(a, i === 0 ? heading : undefined));
  } else {
    for (const option of f.scopeOptions)
      rows.push({
        label: option.value === "here" ? "This bullet" : option.label,
        scope: true,
        detail: option.count?.toString(),
        checked: scope === option.value,
        run: () => f.chooseScope(option.value),
      });
    if (f.canShowInOutline)
      tools.push({ label: "Show in outline", run: () => f.filterInPlace() });
    if (scope !== "commands") {
      tools.push({
        label: f.filters.length ? `Filters (${f.filters.length})` : "Filters",
        run: () => f.setFiltersOpen(!f.filtersOpen),
      });
      if (f.filtersOpen) {
        const filters = filterRows(
          query,
          f.shortcuts(),
          child,
          setChild,
          (next) => {
            f.setFiltersOpen(false);
            f.insertQuery(next);
          },
        );
        rows.push(...filters.rows);
        nested = filters.sheet;
      } else if (f.filters.length)
        rows.push(...filterTokens(query, f.shortcuts(), f.insertQuery));
    }
    for (const group of f.suggestionGroups) {
      for (const s of group.items) {
        const source = f.sourceName(s);
        command(`suggest:${s.id}`, {
          header: s === group.items[0] ? group.heading : undefined,
          label: source ?? s.label,
          detail: source ? s.label : undefined,
          run: () =>
            f.insertQuery(
              query.slice(0, f.token.start) +
                s.insert +
                query.slice(f.token.end),
            ),
        });
      }
    }
    if (!f.results && scope === "all") {
      nodes("Recent", f.recent);
      nodes("Bookmarks", f.bookmarks);
      if (!f.recent.length && !f.bookmarks.length && !f.savedMatches.length)
        rows.push(hint("Search your outline."));
    }
    nodes(
      `In this bullet · ${f.hereCount}`,
      f.shownHere.map((r) => r.item.node),
    );
    nodes(
      `${f.rootId === null ? "Bullets" : "Everywhere else"} · ${f.awayCount}`,
      f.shownAway.map((r) => r.item.node),
    );
    if (scope === "all" && !f.shownAway.length && f.awayCount)
      rows.push(
        hint(
          `Everywhere else · ${f.awayCount} more. Narrow the search to see them.`,
        ),
      );
    if (f.showCommands && (scope === "commands" || query.trim())) {
      f.shownAmbient.forEach((a, i) =>
        action(
          a,
          i === 0
            ? `Acting on: ${actionLabel(f.index, f.ambientTargetId ?? f.rootId, f.ambientLabel)}`
            : undefined,
        ),
      );
      const heading = f.browsing ? "Quick actions" : "Commands";
      for (const a of f.shownActions)
        command(a.key, {
          header: a === f.shownActions[0] ? heading : undefined,
          label: a.label,
          symbol: symbolFor(a.icon),
          detail: a.hint,
          run: () => a.run(),
        });
      f.shownGlobals.forEach((a, i) =>
        action(a, !f.shownActions.length && i === 0 ? heading : undefined),
      );
    }
    for (const row of f.savedMatches)
      command(`saved:${row.id}`, {
        header: row === f.savedMatches[0] ? "Saved filters" : undefined,
        label: row.name,
        detail: row.query,
        run: () => f.runSavedFilter(row.query),
      });
    if (!f.results) {
      if (scope === "here") rows.push(hint("Type to search this bullet."));
    } else if (scope === "commands") {
      if (f.commandCount === 0) rows.push(hint("No matching commands."));
    } else {
      nodes(
        `Close matches · ${f.shownClose.length}`,
        f.shownClose.map((r) => r.item.node),
      );
      if (!commands.size && (scope === "here" || !f.saved.length))
        rows.push(
          hint(scope === "here" ? "No matches in this bullet." : "No matches."),
        );
      if (scope === "all" && f.results.length > f.limit) {
        rows.push(hint(`Showing ${f.limit} of ${f.results.length} matches`));
        command("filter-home", {
          label: `Filter Home for ${query.trim()}`,
          run: () => f.filterInPlace(true),
        });
      }
    }
    for (const row of f.saved) {
      rows.push(
        {
          header: row === f.saved[0] ? "Saved filters" : undefined,
          label: row.name,
          detail: row.query,
          run: () => f.runSavedFilter(row.query),
        },
        {
          label: `Rename ${row.name}`,
          run: () => setChild({ id: row.id, draft: row.name }),
        },
        {
          label: `Delete ${row.name}`,
          destructive: true,
          run: () => f.deleteSavedQuery(row.id),
        },
      );
      if (child && "id" in child && child.id === row.id) {
        const close = () => setChild(null);
        const save = () => {
          f.renameSavedQuery(row.id, child.draft);
          close();
        };
        const title = "Rename saved filter";
        nested = {
          title,
          close,
          rows: [
            field(
              title,
              child.draft,
              (draft) => setChild({ id: row.id, draft }),
              save,
            ),
          ],
          tools: [{ label: "Save", run: save }],
        };
      }
    }
  }
  const preferred =
    f.actionNodeId || f.suggestionGroups.some((group) => group.items.length)
      ? undefined
      : (f.shownHere[0] ?? f.shownAway[0])?.item.node.id;
  const submit =
    commands.get(f.selection || preferred || "") ??
    commands.values().next().value;
  rows.unshift(
    field(placeholder, query, f.changeQuery, submit, scope !== "commands"),
  );
  return {
    main: {
      title: "Find",
      rows,
      tools,
      back: !!f.actionNodeId,
      close: f.actionNodeId ? f.backToList : f.close,
    },
    nested,
  };
}
