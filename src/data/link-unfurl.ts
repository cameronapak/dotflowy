import { CODE_RUN_PATTERN } from "./code";
import {
  decodeLinkLabel,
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
      if (
        !parts ||
        (!labeled &&
          encodeUrlForMarkdown(decodeLinkLabel(parts[1]!)) !== parts[2])
      )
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
    // URL replaces lone surrogates, but the browser encodes the original text.
    if (/[\uD800-\uDFFF]/u.test(url)) continue;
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
  const links = unfurlLinks(text);
  if (!before || !links.length) return links;
  // Include protected source in the exclusion set: removing spoiler or code
  // fences must never trigger a request for the previously hidden URL.
  const old = new Set<string>();
  const protectedParts: string[] = [];
  let end = 0;
  for (const link of unfurlLinks(before, true)) {
    old.add(link.url);
    protectedParts.push(before.slice(end, link.start));
    const label = LINK_PARTS.exec(link.token)?.[1];
    if (label && encodeUrlForMarkdown(decodeLinkLabel(label)) !== link.url)
      protectedParts.push(label);
    end = link.end;
  }
  protectedParts.push(before.slice(end));
  const protectedText = protectedParts.join("\n");
  return links.filter(
    ({ url }) =>
      !old.has(url) &&
      !protectedText.includes(url) &&
      !protectedText.includes(url.replace(/%28/g, "(").replace(/%29/g, ")")),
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

/** Track the original occurrence through a contiguous insertion or deletion.
 * Once an edit touches the token, even identical text pasted later is new. */
export function trackUnfurlLink(
  before: string,
  after: string,
  link: UnfurlLink,
): UnfurlLink | null {
  const shift = after.length - before.length;
  // Inserting or removing an identical copy can leave two equally valid
  // alignments. Without an edit range, neither occurrence is safe to rename.
  if (before.slice(0, link.end) === after.slice(0, link.end)) {
    if (shift > 0 && after.endsWith(before.slice(link.start))) return null;
    if (shift < 0 && before.endsWith(after.slice(link.start))) return null;
    return link;
  }
  if (
    link.start + shift < 0 ||
    before.slice(link.start) !== after.slice(link.start + shift)
  )
    return null;
  if (shift < 0 && before.startsWith(after.slice(0, link.end + shift)))
    return null;
  return { ...link, start: link.start + shift, end: link.end + shift };
}

export interface TitleLookup {
  link: UnfurlLink;
  title?: string | null;
}

/** Scan once in source order. Rebase unfinished lookups through the known
 * replacements before publishing the combined edit to the live collection. */
export function applyUnfurlTitles(
  text: string,
  lookups: Iterable<TitleLookup>,
): string {
  const byStart = new Map<number, TitleLookup>();
  for (const lookup of lookups) byStart.set(lookup.link.start, lookup);
  let result = "";
  let end = 0;
  for (const link of unfurlLinks(text, true)) {
    const lookup = byStart.get(link.start);
    if (!lookup || lookup.link.token !== link.token) continue;
    if (!lookup.title) {
      const shift = result.length - end;
      if (shift)
        lookup.link = {
          ...link,
          start: link.start + shift,
          end: link.end + shift,
        };
      continue;
    }
    const label = sanitizeLinkLabel(lookup.title);
    if (!label) continue;
    result += text.slice(end, link.start) + `[${label}](${link.url})`;
    end = link.end;
  }
  return result + text.slice(end);
}
