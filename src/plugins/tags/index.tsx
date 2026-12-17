// Tags plugin (ADR 0001). `#tag` as a plugin. Seam A: the chip render. Seam B:
// the delegated chip click -> filter and right-click -> color picker. Seam H:
// `#` autocomplete. The `?q=` filter itself is CORE now (the query grammar +
// Find and the applied-filter pill, ADR 0047 §6 and 0089) -- this plugin only contributes
// `#tag` terms to it (chip click, `toggleTagFilter`) and the `#`-token
// predicate; the pure tag layer (parse/normalize/collect) stays in
// src/data/tags.ts and the color side-collection in src/data/tag-colors.ts
// (Seam E). This folder wires them.

import { TagIcon } from "@/lib/icons";
import { Badge } from "@/plugins/kit";

import { toggleTagFilter } from "../../components/query-filter-nav";
import { collectTagCorpus, TAG_PATTERN } from "../../data/tags";
import {
  definePlugin,
  type El,
  type InteractionEvent,
  type MenuTrigger,
  type PluginContext,
} from "../types";
import { TAG_CHIP_CLASS } from "./tag-classes";
import { TagColorMenu } from "./tag-color-menu";

// Inline chips use badgeVariants via TAG_CHIP_CLASS (innerHTML, not <Badge>).
// React surfaces (filter bar, `#` menu) use <Badge variant="outline"> directly.

function tagEl(tok: string): El {
  const name = tok.slice(1);
  return {
    tag: "span",
    attrs: {
      class: TAG_CHIP_CLASS,
      "data-tag": name,
      "data-tag-key": name.toLowerCase(),
    },
    children: [tok],
  };
}

// The `#` autocomplete menu (Seam H). Triggers only when the `#` is at the
// start or after whitespace AND the query so far is all tag chars (so `a#b` or a
// `#` mid-punctuation doesn't open) -- stricter than the engine's default match.
const TAG_CHARS = /^[\p{L}\p{N}_-]+$/u;

function tagMenuMatch(before: string): MenuTrigger | null {
  const triggerIndex = before.lastIndexOf("#");
  if (triggerIndex === -1) return null;
  const prev = before[triggerIndex - 1];
  // `\s` (not a space literal) so this also accepts the non-breaking space
  // (U+00A0) contentEditable inserts after existing content -- otherwise adding
  // a second `#tag` to an already-tagged bullet would never open the menu.
  if (triggerIndex > 0 && !/\s/.test(prev ?? "")) return null;
  const query = before.slice(triggerIndex + 1);
  if (query.length > 0 && !TAG_CHARS.test(query)) return null;
  return { query, triggerIndex };
}

// Each menu option is the tag's own colored chip (`data-tag` is painted by
// TagColorStyles, same as inline chips).
function tagOption(tag: string) {
  return (
    <Badge variant="outline" className="tag-option" data-tag={tag.slice(1)}>
      {tag}
    </Badge>
  );
}

// Open the color picker at the pointer, routed through the generic overlay host
// (ctx.openOverlay). Opened by right-clicking an inline tag chip.
function openColorMenu(
  el: HTMLElement,
  ctx: PluginContext,
  e: InteractionEvent,
) {
  const name = el.dataset.tag;
  if (!name) return;
  e.preventDefault();
  ctx.openOverlay(
    <TagColorMenu
      tag={name}
      x={e.clientX}
      y={e.clientY}
      onClose={() => ctx.openOverlay(null)}
    />,
  );
}

export default definePlugin({
  id: "tags",
  tokens: [
    {
      id: "tag",
      pattern: TAG_PATTERN,
      // Last: a `#tag` inside a link or code run is already consumed by those.
      precedence: 20,
      render: (tok) => tagEl(tok),
    },
  ],

  // Seam B: a chip click toggles the tag in the filter; a chip's mousedown
  // blocks the editing caret (it's inside contentEditable); right-click on a
  // chip opens the color picker. (The old filter-pill recolor died with the
  // pills, amended ADR 0047 §6 -- inline chip recolor stays.)
  interactions: [
    {
      selector: ".tag[data-tag]",
      blockCaretOnMouseDown: true,
      onClick: (el, _ctx, e) => {
        const name = el.dataset.tag;
        if (!name) return;
        e.preventDefault();
        e.stopPropagation();
        void toggleTagFilter(name, el);
      },
      onContextMenu: openColorMenu,
    },
  ],

  // The `?q=` filter is CORE (ADR 0047): the query grammar parses `#tag` terms,
  // the tag PREDICATE (exact `#tag` equality) is a native parser term, and the
  // applied-filter pill is core subheader chrome (`query-filter`).
  // This plugin no longer owns a Seam-G `buildFilter` or the subheader slot; it
  // only toggles the `#tag` term on chip click (Seam B, `toggleTagFilter`).

  // Seam H: `#` autocomplete over existing tags (read live from the tree). New
  // tags are made by just finishing typing -- no "create" row, so the menu only
  // opens when at least one existing tag matches (openWhenEmpty stays false).
  // Picking inserts the full tag + a trailing space (it's "finished").
  menus: [
    {
      id: "tag",
      trigger: "#",
      match: tagMenuMatch,
      entries: (trigger, node, ctx) => {
        const q = trigger.query.toLowerCase();
        // Exclude only the tag being typed at the caret -- NOT the whole node.
        // Its text (live tree) already holds the in-progress tag, so offering
        // `#<query>` as a match for itself is noise; but excluding the entire
        // node drops its OTHER, already-completed tags too, so a node that
        // already has a tag would never autocomplete a second one. Keep the
        // full corpus and filter out just the self-match token.
        const inProgress = ("#" + trigger.query).toLowerCase();
        // Read the maintained corpus (tree-store.ts) instead of rescanning
        // every node's text on each keystroke while the menu is open.
        const all = collectTagCorpus(ctx.tree.tagCorpus);
        const matches = (
          q ? all.filter((t) => t.slice(1).toLowerCase().includes(q)) : all
        ).filter((t) => t.toLowerCase() !== inProgress);
        return matches.map((tag) => ({
          key: tag,
          render: () => tagOption(tag),
          replacement: tag + " ",
        }));
      },
    },
  ],

  // Seam C: `/tag` types the `#` for you, so the menu above opens without
  // knowing the trigger. execCommand fires a native input event, so the
  // editor's own onInput path syncs the text and detects the trigger (the
  // mobile bar's insertSlash precedent).
  commands: [
    {
      id: "insert-tag",
      label: "Tag",
      description: "Pick an existing tag",
      icon: TagIcon,
      keywords: ["tag", "hashtag", "label", "#"],
      available: () => true,
      caretScoped: true,
      run: () => {
        document.execCommand("insertText", false, "#");
      },
    },
  ],
});
