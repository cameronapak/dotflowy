import { setFilterTerm, tokenizeQuery } from "@/data/filter-query";

import type { Item, Surface } from "./surface";

export type FindChild = { menu: string } | { id: string; draft: string } | null;

// The web module supplies the actual shortcut definitions, matching rules and
// text-mode rewrites. Only the presentation and menu selection live here.
export type Shortcuts = {
  current: string | null;
  modes: { mode: string; label: string; hint: string; apply: () => string }[];
  shortcuts: {
    term: string;
    label: string;
    prefix?: boolean;
    include?: string;
    exclude?: string;
    matches: (token: string) => boolean;
  }[];
  filterTermLabel: (term: string) => string;
};

export function filterTokens(
  query: string,
  { current, modes, shortcuts, filterTermLabel }: Shortcuts,
  insert: (query: string) => void,
): Item[] {
  const tokens = tokenizeQuery(query);
  const rows: Item[] = [];
  const plain = modes.find((m) => m.mode === "plain");
  if (current && current !== "plain" && plain) {
    const label = modes.find((m) => m.mode === current)?.label ?? "Mixed match";
    // OR operands and literal syntax may still need quotes in plain mode.
    const next = plain.apply();
    rows.push(
      next === tokens.join(" ")
        ? { label, note: true, disabled: true }
        : { label: `${label} ×`, group: "tokens", run: () => insert(next) },
    );
  }
  for (const token of tokens) {
    if (!shortcuts.some((shortcut) => shortcut.matches(token))) continue;
    rows.push({
      label: `${filterTermLabel(token)} ×`,
      group: "tokens",
      run: () => insert(setFilterTerm(tokens, token.replace(/^-/, ""), "")),
    });
  }
  return rows;
}

export function filterRows(
  query: string,
  { current, modes, shortcuts, filterTermLabel }: Shortcuts,
  child: FindChild,
  setChild: (child: FindChild) => void,
  insert: (query: string) => void,
) {
  const rows: Item[] = [];
  let sheet: Surface | null = null;
  const close = () => setChild(null);
  function change(next: string) {
    close();
    insert(next);
  }
  function menu(key: string, title: string, options: Item[]) {
    rows.push({
      label: title,
      disclosure: true,
      run: () => setChild({ menu: key }),
    });
    if (child && "menu" in child && child.menu === key)
      sheet = { title, rows: options, back: true, close };
  }
  if (current) {
    const title =
      current === "plain"
        ? "Match text"
        : (modes.find((m) => m.mode === current)?.label ?? "Match: mixed");
    menu(
      "match",
      title,
      modes.map(({ mode, label, hint, apply }) => ({
        label,
        detail: hint,
        radio: true,
        checked: current === mode,
        run: () => change(apply()),
      })),
    );
  }
  const tokens = tokenizeQuery(query);
  for (const shortcut of shortcuts) {
    const { term, prefix, include, exclude } = shortcut;
    const label = term === "is:" ? "Bullet type" : shortcut.label;
    const active = tokens.filter(shortcut.matches);
    const selected = active[0];
    const choose = (value: string, next: string) => () =>
      change(setFilterTerm(tokens, value, next));
    if (!prefix) {
      for (const yes of [true, false]) {
        const value = yes ? term : `-${term}`;
        const checked = selected?.toLowerCase() === value;
        rows.push({
          label: `${label}: ${yes ? "Yes" : "No"}`,
          checked,
          run: choose(term, checked ? "" : value),
        });
      }
      continue;
    }
    if (!selected && !include) {
      rows.push({ label, disclosure: true, run: choose(term, term) });
      continue;
    }
    const title = !selected
      ? label
      : active.length > 1
        ? `${label} (${active.length})`
        : `${selected.startsWith("-") ? "Not " : ""}${filterTermLabel(selected.replace(/^-/, ""))}`;
    const terms = selected
      ? new Set(active.map((token) => token.replace(/^-/, "")))
      : [term];
    const options: Item[] = [];
    for (const value of terms) {
      if (selected)
        options.push({
          header: value,
          label: "Remove filter",
          run: choose(value, ""),
        });
      options.push(
        {
          label: (!selected && include) || `Include ${value}`,
          radio: true,
          checked: tokens.includes(value),
          run: choose(value, value),
        },
        {
          label: (!selected && exclude) || `Exclude ${value}`,
          radio: true,
          checked: tokens.includes(`-${value}`),
          run: choose(value, `-${value}`),
        },
      );
    }
    if (selected && term === "#")
      options.push({ label: "Add tag…", run: choose(term, term) });
    if (term === "highlight:")
      options.push({ label: "Choose color…", run: choose(term, term) });
    menu(term, title, options);
    if (selected && active.length === 1)
      rows.push({
        label: `Remove ${title} filter`,
        run: choose(selected.replace(/^-/, ""), ""),
      });
  }
  rows.push({
    label: "Use OR between alternatives. Start a term with - to exclude it.",
    note: true,
    disabled: true,
  });
  return { rows, sheet };
}
