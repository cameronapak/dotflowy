// Node links plugin. A `[[nodeId]]` token in `node.text` renders as
// a chip showing the TARGET's live text; click zooms to it. Seam A (widget
// token -- the live label needs a subscribing component, see chip.tsx) + Seam B
// (delegated click -> zoom) + Seam H (the `[[` picker). The pure grammar +
// parsing live in src/data/node-links.ts (core-known format, like #tags); the
// backlinks chrome under the zoomed title is CORE (components/backlinks.tsx) --
// this plugin owns only the authoring/reading experience.
//
// Deliberately NOT the `links` plugin: an external `[label](url)` shares almost
// no logic with a node link (no fold/reveal, no unfurl, no bracket editing --
// the chip is a BibleChip-class atom, backspace deletes it whole).

import { CalendarIcon, LinkIcon } from "@/lib/icons";

import type { Node } from "../../data/tree";

import { formatDateFull, localDateKey } from "../../data/date-links";
import { getEditorFeatures } from "../../data/editor-features";
import {
  linkTargetId,
  linkedNodeLabel,
  NODE_LINK_PATTERN,
} from "../../data/node-links";
import { pickerDateSuggestions } from "../../data/parse-go-to-date";
// Bounded exemption: suppress the mapped day uuid row when a
// date suggestion wins. Identity lookup only — not get-or-create; not a seam.
import { getMappedId } from "../daily/daily-index";
import {
  definePlugin,
  type MenuEntry,
  type MenuTrigger,
  type PluginContext,
  type WidgetEl,
} from "../types";
import { NodeLinkChip } from "./chip";
import { openDatePick } from "./date-pick";

// The atom: `source` is the verbatim `[[id]]` token (what the caret math counts
// and copy reads back); `data-node-link` carries the target id for the Seam-B
// click handler. The core adds `data-src`/`contenteditable`.
function linkWidget(tok: string): WidgetEl {
  return {
    kind: "widget",
    source: tok,
    attrs: { "data-node-link": linkTargetId(tok) },
  };
}

// The `[[` picker's trigger detector (Seam H). The engine assumes a ONE-char
// trigger when it splices (`end = triggerIndex + 1 + query.length`), so this
// match points triggerIndex at the FIRST `[` and folds the second into the
// query -- the replaced span is then exactly `[[<typed>`. Entries strip that
// leading `[` before searching. Unlike tags, the typed query MAY contain
// spaces (node text is multi-word); the menu still dies naturally when nothing
// matches (openWhenEmpty stays false: no create-on-no-match), when
// a `]` lands (the token closed or was abandoned), or past a sane length.
function linkMenuMatch(before: string): MenuTrigger | null {
  const triggerIndex = before.lastIndexOf("[[");
  if (triggerIndex === -1) return null;
  const typed = before.slice(triggerIndex + 2);
  if (typed.includes("]") || typed.includes("[")) return null;
  if (typed.length > 60) return null;
  return { query: "[" + typed, triggerIndex };
}

// The `@` picker's trigger detector: the same picker as `[[` behind a key
// people already know from other apps. Unlike `[[`, `@` is common in prose, so
// it must start a word (`me@example.com` never opens it) and the query must
// not start with whitespace (`@ noon` stays text). Inner spaces are allowed for
// multi-word node text and dates like `@next friday`; with no match the menu
// stays closed, so `@sam` stays plain text.
function atMenuMatch(before: string): MenuTrigger | null {
  const triggerIndex = before.lastIndexOf("@");
  if (triggerIndex === -1) return null;
  if (triggerIndex > 0 && !/\s/.test(before[triggerIndex - 1] ?? "")) {
    return null;
  }
  const typed = before.slice(triggerIndex + 1);
  if (/^\s/.test(typed)) return null;
  if (typed.includes("]") || typed.includes("[")) return null;
  if (typed.length > 60) return null;
  return { query: typed, triggerIndex };
}

const PICKER_LIMIT = 8;

function optionLabel(node: Node): string {
  const label = linkedNodeLabel(node.text).trim();
  // By code point, so the cut never splits an emoji's surrogate pair.
  const chars = Array.from(label);
  return chars.length > 60
    ? chars.slice(0, 60).join("").trimEnd() + "…"
    : label;
}

// The `[[` and `@` pickers share these entries: date rows first, then
// "Pick a date…", then the most recently edited nodes whose reading text
// contains `raw`. An empty query starts with Today and Tomorrow, so `[[` or
// `@` + Enter inserts today.
function linkPickerEntries(
  raw: string,
  node: Node,
  ctx: PluginContext,
): MenuEntry[] {
  const q = raw.toLowerCase();
  // Date entries fold INTO this picker -- the menu engine's
  // dispatch is first-match-wins on the trigger, so a second `[[` menu
  // would shadow. Relatives + ISO + gated NL chrono live in
  // `pickerDateSuggestions` (client-only; date-links stays Worker-safe).
  // Inserts `[[YYYY-MM-DD]]` tokens — never uuid links, never navigate.
  const features = getEditorFeatures();
  const now = new Date();
  const datesOn = features.ready && features.daily;
  const dateHits = datesOn
    ? raw
      ? pickerDateSuggestions(raw, now, features.weekStart)
      : [
          ...pickerDateSuggestions("today", now, features.weekStart),
          ...pickerDateSuggestions("tomorrow", now, features.weekStart),
        ]
    : [];
  const dates = dateHits.map((s) => ({
    key: `date:${s.key}`,
    render: () => (
      <span className="flex min-w-0 items-center gap-1.5">
        <CalendarIcon
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="truncate" data-date-key={s.key}>
          {s.label}
        </span>
        {/* A full date label already says the date; the key only adds
            information beside short labels like Today or Next week. */}
        {s.label !== formatDateFull(s.key) && (
          <span className="shrink-0 text-muted-foreground">{s.key}</span>
        )}
      </span>
    ),
    // Trailing space so the caret lands past the atom (same as below).
    replacement: `[[${s.key}]] `,
  }));
  // When a date row resolves, hide the mapped day node's uuid row
  // (daily-index identity — not title match). Other node matches stay.
  const suppressIds = new Set<string>();
  for (const s of dateHits) {
    const mapped = getMappedId(s.key);
    if (mapped) suppressIds.add(mapped);
  }
  const matches: Node[] = [];
  for (const n of ctx.tree.byId.values()) {
    if (n.id === node.id) continue;
    if (n.mirrorOf != null) continue;
    if (suppressIds.has(n.id)) continue;
    const label = linkedNodeLabel(n.text).trim();
    if (!label) continue;
    if (q && !label.toLowerCase().includes(q)) continue;
    matches.push(n);
  }
  matches.sort((a, b) => b.updatedAt - a.updatedAt);
  const nodeEntries = matches.slice(0, PICKER_LIMIT).map((n) => ({
    key: n.id,
    render: () => (
      <span className="flex min-w-0 items-center gap-1.5">
        <LinkIcon
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="truncate">{optionLabel(n)}</span>
      </span>
    ),
    // Trailing space so the caret lands past the atom and typing
    // continues naturally (the tags-menu convention).
    replacement: `[[${n.id}]] `,
  }));
  // The calendar row rides with the date rows: on an empty query, or when the
  // query already reads as a date (it opens on that date's month). It never
  // opens the picker on its own, so `@sam` with no match stays plain text.
  const calendar: MenuEntry[] =
    datesOn && (!raw || dateHits.length > 0)
      ? [
          {
            key: "date:pick",
            render: () => (
              <span className="flex min-w-0 items-center gap-1.5">
                <CalendarIcon
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="truncate">Pick a date…</span>
              </span>
            ),
            // Drop the typed trigger; the calendar inserts the token on pick.
            replacement: "",
            after: () =>
              openDatePick(
                ctx,
                raw
                  ? (dateHits[0]?.key ?? localDateKey(now))
                  : localDateKey(now),
                features.weekStart,
              ),
          },
        ]
      : [];
  return [...dates, ...calendar, ...nodeEntries];
}

export default definePlugin({
  id: "node-links",
  tokens: [
    {
      id: "node-link",
      pattern: NODE_LINK_PATTERN,
      // After links (0): a `[[id]]` inside a `[label](url)` stays the external
      // link's. Before code (10) so a link pasted into a bullet wins over a
      // stray backtick span. An atom (data-src) but NOT folding -- it never
      // reveals raw source on caret proximity (the interior is an opaque id;
      // revealing it is noise, not editing power). Backspace
      // deletes the whole token; that's the unlink story.
      precedence: 5,
      component: NodeLinkChip,
      render: (tok) => linkWidget(tok),
    },
  ],

  // Seam B: click zooms to the target -- a real URL navigation (the `$nodeId`
  // route), so the zoom morph rides for free. A missing target no-ops (the chip
  // already reads "missing link"). Mousedown blocks the editing caret.
  interactions: [
    // First match wins. Only an outline task checkbox should complete or
    // reopen its target through the guarded, undoable command. The label
    // still zooms, and Quick-add and presentation keep ordinary links.
    {
      selector: '[data-node-link] [role="checkbox"]',
      blockCaretOnMouseDown: true,
      onClick: (el, ctx, e) => {
        e.preventDefault();
        e.stopPropagation();
        const id =
          el.closest<HTMLElement>("[data-node-link]")?.dataset.nodeLink;
        const target = id && ctx.tree.byId.get(id);
        if (!target || target.kind !== null || !target.isTask) return;
        ctx.mutations.onToggleCompleted(target.id, !target.completed);
      },
    },
    {
      selector: "[data-node-link]",
      blockCaretOnMouseDown: true,
      onClick: (el, ctx, e) => {
        const id = el.dataset.nodeLink;
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        if (!ctx.tree.byId.has(id)) return;
        ctx.nav.zoom(id);
      },
    },
  ],

  // Seam H: the `[[` picker. Matches on each node's flattened reading text
  // (case-insensitive substring, like the `#` menu -- Fuse stays in Cmd+K);
  // recent-first so an empty `[[` offers what you touched last. Excludes the
  // node being edited (no self-link from the picker), mirror instances (link
  // the source -- instances share its content), and blank nodes. No create row:
  // link creation requires an existing target. `@` opens the same
  // picker and inserts the same tokens; only its empty state differs.
  menus: [
    {
      id: "node-link",
      trigger: "[",
      match: linkMenuMatch,
      entries: (trigger, node, ctx) =>
        linkPickerEntries(trigger.query.slice(1).trim(), node, ctx),
    },
    {
      id: "node-link-at",
      trigger: "@",
      match: atMenuMatch,
      entries: (trigger, node, ctx) =>
        linkPickerEntries(trigger.query.trim(), node, ctx),
    },
  ],

  // Seam C: `/link to node` and `/date` type the picker's trigger for you, so
  // nobody has to learn `[[` or `@`. execCommand fires a native input event, so
  // the editor's own onInput path syncs the text and opens the picker (the
  // mobile bar's insertSlash precedent). Both open the same picker; `/date`
  // types `@` so the text reads as a date while you type.
  commands: [
    {
      id: "insert-node-link",
      label: "Link to node",
      description: "Link to another node",
      icon: LinkIcon,
      keywords: ["link", "node", "page", "reference", "wiki", "mention", "@"],
      available: () => true,
      caretScoped: true,
      run: () => {
        document.execCommand("insertText", false, "[[");
      },
    },
    {
      id: "insert-date",
      label: "Date",
      description: "Insert a date that opens its daily note",
      icon: CalendarIcon,
      keywords: ["date", "day", "calendar", "due", "when"],
      // Date chips are the daily plugin's; the picker offers no date rows
      // without it, so neither does the palette.
      available: () => {
        const features = getEditorFeatures();
        return features.ready && features.daily;
      },
      caretScoped: true,
      run: () => {
        document.execCommand("insertText", false, "@");
      },
    },
  ],
});
