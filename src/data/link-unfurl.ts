import { CODE_RUN_PATTERN } from "./code";
import {
  encodeUrlForMarkdown,
  LINK_PARTS,
  LINK_PATTERN,
  sanitizeLinkLabel,
} from "./links";
import { SPOILER_PATTERN } from "./spoiler";

export interface UnfurlLink {
  token: string;
  url: string;
  start: number;
  end: number;
}

/** Code, spoilers, and links come first so URLs inside them are never split
 * out; a bare URL is the last alternative. */
const TOKEN_PATTERN = `${CODE_RUN_PATTERN}|${SPOILER_PATTERN}|${LINK_PATTERN}|https?:\\/\\/[^\\s<>\\x60|\\[\\]]+`;

/** Only unlabeled HTTP links outside code, spoilers, and existing link labels.
 * The same scan serves browser input and external writes, never keystrokes.
 * `labeled` also returns custom-labeled links, for an explicit refresh. */
export function unfurlLinks(text: string, labeled = false): UnfurlLink[] {
  const pattern = new RegExp(TOKEN_PATTERN, "gi");
  const links: UnfurlLink[] = [];
  for (const match of text.matchAll(pattern)) {
    let token = match[0];
    let url: string;
    if (token.startsWith("[")) {
      const parts = LINK_PARTS.exec(token);
      if (!parts || (!labeled && encodeUrlForMarkdown(parts[1]!) !== parts[2]))
        continue;
      url = parts[2]!;
    } else if (/^https?:\/\//i.test(token)) {
      // Sentence punctuation and unmatched closing parentheses aren't URL data.
      token = token.replace(/[.,;:!?]+$/, "");
      while (
        token.endsWith(")") &&
        (token.match(/\)/g)?.length ?? 0) > (token.match(/\(/g)?.length ?? 0)
      )
        token = token.slice(0, -1);
      url = encodeUrlForMarkdown(token);
    } else continue;
    try {
      const parsed = new URL(url);
      if (
        !/^https?:$/.test(parsed.protocol) ||
        parsed.username ||
        parsed.password
      )
        continue;
    } catch {
      continue;
    }
    links.push({
      token,
      url,
      start: match.index,
      end: match.index + token.length,
    });
  }
  return links;
}

/** Only treat a repaint as a title swap when destinations and prose match. */
export function titleChanges(before: string, after: string) {
  if (!before || before === after || !after.includes("](")) return [];
  const previous = unfurlLinks(before, true);
  const current = unfurlLinks(after, true);
  if (previous.length !== current.length) return [];
  const changes: { old: UnfurlLink; link: UnfurlLink }[] = [];
  let oldEnd = 0;
  let newEnd = 0;
  for (const [i, link] of current.entries()) {
    const old = previous[i]!;
    if (
      old.url !== link.url ||
      before.slice(oldEnd, old.start) !== after.slice(newEnd, link.start)
    )
      return [];
    if (old.token !== link.token) changes.push({ old, link });
    oldEnd = old.end;
    newEnd = link.end;
  }
  return before.slice(oldEnd) === after.slice(newEnd) ? changes : [];
}

export function selectionAfterTitleChange(
  changes: ReturnType<typeof titleChanges>,
  range: { start: number; end: number; backward: boolean },
) {
  const mapped = { ...range };
  for (const { old, link } of changes) {
    for (const edge of ["start", "end"] as const) {
      if (range[edge] >= old.end)
        mapped[edge] = range[edge] + link.end - old.end;
      else if (range[edge] > old.start)
        mapped[edge] = Math.min(link.start + range[edge] - old.start, link.end);
    }
  }
  return mapped;
}

/** Conservative on updates: a URL already present in the old source is never
 * backfilled, even if it is also pasted a second time. */
export function newUnfurlLinks(before: string, text: string): UnfurlLink[] {
  return unfurlLinks(text).filter(
    ({ url, token }) =>
      !before.includes(url) &&
      !before.includes(token) &&
      !before.includes(url.replace(/%28/g, "(").replace(/%29/g, ")")),
  );
}

/** Re-pasting a URL the node already links is a refresh request: every link
 * to it outside code and spoilers, custom labels included, gets the fresh title
 * instead of a duplicate copy. Empty when the pasted text is not one URL on one
 * line, or when the caret sits inside code, a spoiler, a link, or a URL, where
 * the paste keeps its ordinary meaning. */
export function refreshLinks(
  source: string,
  pasted: string,
  caret?: number,
): UnfurlLink[] {
  if (pasted.includes("\n")) return [];
  const [link] = unfurlLinks(pasted.trim());
  if (!link || link.token !== pasted.trim()) return [];
  if (caret !== undefined) {
    const pattern = new RegExp(TOKEN_PATTERN, "gi");
    for (const match of source.matchAll(pattern))
      if (match.index < caret && caret < match.index + match[0].length)
        return [];
  }
  return unfurlLinks(source, true).filter(({ url }) => url === link.url);
}

/** Rescan live source so a late result only replaces the exact tokens it was
 * requested for: later label edits and code/spoiler wrapping drop it. */
export function applyUnfurlTitle(
  text: string,
  link: UnfurlLink,
  title: string,
): string {
  const label = sanitizeLinkLabel(title);
  if (!label) return text;
  const matches = unfurlLinks(text, true).filter(
    (candidate) => candidate.token === link.token,
  );
  for (const match of matches.reverse()) {
    text =
      text.slice(0, match.start) +
      `[${label}](${link.url})` +
      text.slice(match.end);
  }
  return text;
}
