import { CODE_RUN_PATTERN } from "./code";
import { isValidDateKey } from "./date-links";
import { EMPHASIS_PATTERN, emphasisAt } from "./emphasis";
import { HIGHLIGHT_PATTERN, parseHighlight } from "./highlight";
import { LINK_PATTERN } from "./links";
import { SPOILER_PATTERN, spoilerInterior } from "./spoiler";
import { type TreeIndex } from "./tree";

const TAG_CHAR = String.raw`[\p{L}\p{N}_-]`;
// Only exclude whole RGB/RGBA names containing a digit. Keep #abcdef and #ff5733-plan.
const HEX_COLOR = String.raw`(?=[a-fA-F]{0,7}\d)[a-fA-F0-9]{6}(?:[a-fA-F0-9]{2})?(?!${TAG_CHAR})`;

/**
 * Tags are parsed out of `node.text` at read time -- never a stored field.
 * `#important` lives literally in the text, the same way an inline `code` run
 * does (see inline-code.ts). Parsing here keeps the data layer the source of
 * truth; the renderer (inline-code.ts) reuses {@link TAG_PATTERN} to decorate
 * the same runs as clickable chips. See ADR 0015.
 *
 * A tag is `#` preceded by start-of-text or whitespace, then one or more
 * letters / numbers / underscore / hyphen. Require a letter so `#123`,
 * `#---` and `#2026-01-01` stay text while `#3D` remains a tag.
 * Complete formatting containers parse their interiors with the same
 * boundary rule, including tags immediately after a fence. Code and link
 * labels are opaque. `@`-mentions are deferred (v1 is `#` only).
 */
export const TAG_PATTERN = String.raw`(?<=^|\s)#(?!${HEX_COLOR})[\p{N}_-]*\p{L}${TAG_CHAR}*`;

// Match containers before their contents, as the editor does. A tag at an
// interior boundary is a real tag even without whitespace after the fence.
// Parsing containers also prevents closing underscores becoming part of a tag.
const TAG_RE = new RegExp(
  [
    LINK_PATTERN,
    CODE_RUN_PATTERN,
    EMPHASIS_PATTERN,
    HIGHLIGHT_PATTERN,
    SPOILER_PATTERN,
    TAG_PATTERN,
  ].join("|"),
  "gu",
);

const EMPTY_TAGS: string[] = [];

/**
 * The distinct tags in a string, with their leading `#`, in first-seen order.
 * Bails before any regex work when `text` can't contain a `#` (the tree-store's
 * incremental corpus maintenance runs this on every text-changing keystroke, not
 * just tag-bearing ones -- same early-out discipline as `parseNodeLinks`).
 */
export function parseTags(text: string): string[] {
  if (!text.includes("#")) return EMPTY_TAGS;
  const out: string[] = [];
  const seen = new Set<string>();
  function collect(source: string) {
    const re = new RegExp(TAG_RE.source, TAG_RE.flags);
    for (let m = re.exec(source); m; m = re.exec(source)) {
      const token = m[0];
      if (token.startsWith("#")) {
        if (!seen.has(token)) {
          seen.add(token);
          out.push(token);
        }
      } else if (/^[*_~]/.test(token)) {
        const run = emphasisAt(source, m.index);
        if (!run) continue;
        collect(
          source.slice(
            run.start + run.marker.length,
            run.end - run.marker.length,
          ),
        );
        re.lastIndex = run.end;
      } else if (token.startsWith("==")) {
        collect(parseHighlight(token).interior);
      } else if (token.startsWith("||")) {
        // Human tag filters may find your own concealed text, like Find.
        collect(spoilerInterior(token));
      }
      // Code and link labels stay opaque, just like their renderers.
    }
  }
  collect(text);
  return out;
}

/** The bare tag name (no leading `#`, lowercased) -- the key tag colors and
 *  case-folded comparisons use. See [[tag-colors]] (src/data/tag-colors.ts). */
export function normalizeTag(tag: string): string {
  return tag.replace(/^#/, "").toLowerCase();
}

/** Every distinct tag used anywhere in the outline, sorted -- the autocomplete
 *  corpus. Case-folded dedupe keeps the first-seen casing. */
/**
 * Every distinct tag in the outline, sorted. `excludeId` drops one node's
 * contribution -- the `#` autocomplete passes the node being edited so it offers
 * tags from OTHER nodes and never the brand-new tag you're mid-typing (which is
 * already in the live tree). Without this the menu would match a tag to itself.
 */
export function collectAllTags(index: TreeIndex, excludeId?: string): string[] {
  const seen = new Map<string, string>();
  for (const node of index.byId.values()) {
    if (node.id === excludeId) continue;
    for (const tag of parseTags(node.text)) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/**
 * One entry in `TreeIndex.tagCorpus` (tree.ts): `tag` is the display casing
 * (first registered, same first-seen-wins rule `collectAllTags` uses within a
 * single build), `count` is how many nodes currently carry it -- so removing a
 * node's occurrence is a decrement, not a rescan. Built once in `buildTreeIndex`
 * and maintained incrementally in tree-store.ts's `applyChanges`, so the `#`
 * picker's `entries` call is O(distinct tags) instead of O(all nodes) per
 * keystroke while the menu is open.
 */
export interface TagEntry {
  tag: string;
  count: number;
}

/** The maintained corpus's sorted distinct tag list -- the `#` picker's
 *  autocomplete source. O(distinct tags), never O(all nodes). */
export function collectTagCorpus(corpus: Map<string, TagEntry>): string[] {
  const out: string[] = [];
  for (const entry of corpus.values()) out.push(entry.tag);
  return out.sort((a, b) => a.localeCompare(b));
}

/** Typed search params, shared by the home and zoom routes. `focus=last` lands
 *  the caret on the last visible child on load (the daily `/today` redirect). */
export interface OutlineSearch {
  q?: string;
  focus?: "last";
  /** The day stream's in-view day (ADR 0070), so a reload or shared link
   *  returns to it. Written with a replace while scrolling; never navigates. */
  day?: string;
}

/** Search params as the router hands them over: unvalidated query-string values. */
interface RawSearch {
  q?: unknown;
  focus?: unknown;
  day?: unknown;
}

/** Type-guard predicate: search params carry unknown values. */
const isString = (v: RawSearch["q"]): v is string => typeof v === "string";

export function validateOutlineSearch(search: RawSearch): OutlineSearch {
  const q = isString(search.q) ? search.q.trim() : "";
  const out: OutlineSearch = {};
  if (q) out.q = q;
  // Pass `focus=last` through: the router validates the DESTINATION route's
  // search, so any key not returned here is dropped before it reaches the
  // editor (which is why the redirect's ?focus=last was silently a no-op).
  if (search.focus === "last") out.focus = "last";
  if (isString(search.day) && isValidDateKey(search.day)) out.day = search.day;
  return out;
}
