// Pure link layer for rich links (ADR 0005). A link is `[label](url)` living
// literally in `node.text` -- never a stored field, exactly like a `code` run
// or a `#tag`. The links plugin (src/plugins/links, ADR 0001) reuses
// LINK_PATTERN to decorate the same runs as a token; while a bullet is focused
// they show as raw markdown, while blurred they fold to a clean <a>.
//
// This module is DOM-free and side-effect-free. The DOM half (folding,
// caret remap on reveal) lives in inline-code.ts; the link-aware paste cases in
// the links plugin, over the core paste handler in paste.ts.

import { spliceToken } from "../plugins/token-splice";

// A link token: `[label](url)`. The label is "anything but `]`", the url is
// "anything but `)`". Kept deliberately simple -- URLs that would break it (a
// literal `)`, `(`, or space) are percent-encoded by encodeUrlForMarkdown when
// WE insert a link, so every machine-made link parses. A hand-typed URL with a
// raw `)` is the accepted rough edge (ADR 0005).
export const LINK_PATTERN = "\\[[^\\]]*\\]\\([^)]*\\)";

const LINK_RE = () => new RegExp(`\\[([^\\]]*)\\]\\(([^)]*)\\)`, "g");

export interface LinkAtOffset {
  label: string;
  url: string;
  start: number;
  end: number;
}

/** True iff the text contains at least one complete link token. */
export function hasLink(text: string): boolean {
  return new RegExp(LINK_PATTERN).test(text);
}

/** Flatten links to their label text -- the projection used for fuzzy search
 *  and for clean display in result rows (ADR 0005). Bails before building the
 *  regex when `text` can't contain a link (no `[`) -- `flattenInline` chains
 *  this on every node text in the `[[` node-link picker's scan while it's
 *  open, so a link-free node should cost one `includes` check. */
export function stripLinks(text: string): string {
  if (!text.includes("[")) return text;
  return text.replace(LINK_RE(), (_full, label: string) => label);
}

/** The lowercase hosts of every http(s) URL in `text`, without a leading
 *  `www.`: link targets, bare URLs, and embeds alike. Search matches plain
 *  words and `site:` against these, since a folded link hides its URL
 *  (ADR 0103). */
export function linkHosts(text: string): string[] {
  if (!text.includes("://")) return [];
  const hosts: string[] = [];
  for (const [url] of text.matchAll(/https?:\/\/[^\s)\]]+/gi)) {
    try {
      hosts.push(new URL(url).hostname.toLowerCase().replace(/^www\./, ""));
    } catch {
      // Not a parseable URL, so it has no host to match.
    }
  }
  return hosts;
}

/** Return the markdown link whose source token contains or touches `offset`.
 *  The offset is in SOURCE space, matching contentEditable caret helpers. */
export function linkAtOffset(
  text: string,
  offset: number,
): LinkAtOffset | null {
  for (const m of text.matchAll(LINK_RE())) {
    const start = m.index ?? 0;
    const token = m[0] ?? "";
    const label = m[1] ?? "";
    const url = m[2] ?? "";
    const end = start + token.length;
    if (offset >= start && offset <= end) return { label, url, start, end };
  }
  return null;
}

export function linkUrlAtOffset(text: string, offset: number): string | null {
  return linkAtOffset(text, offset)?.url ?? null;
}

/** http(s) only -- the single URL shape v1 auto-detects (ADR 0005). */
export function isHttpUrl(s: string): boolean {
  return /^https?:\/\//i.test(s.trim());
}

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
// Relative urls resolve against the page's own http(s) origin, so parse them
// against a placeholder https base; only the scheme of the result matters.
const RELATIVE_LINK_BASE = "https://dotflowy.invalid/";

/** The url when it is safe to use as an `href` or to open, else null. Parses
 *  with the WHATWG URL parser (the same one the browser applies to `href`), so
 *  mixed case, leading whitespace, and embedded tabs/newlines can't sneak a
 *  `javascript:` or `data:` scheme past the http/https/mailto allowlist. */
export function safeLinkHref(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const { protocol } = new URL(trimmed, RELATIVE_LINK_BASE);
    return SAFE_LINK_PROTOCOLS.has(protocol) ? trimmed : null;
  } catch {
    return null;
  }
}

/** If `s` is exactly one bare http(s) URL (no surrounding whitespace/words),
 *  return it trimmed; otherwise null. Used by paste (wrap a selection, or
 *  auto-link a pasted URL). */
export function bareHttpUrl(s: string): string | null {
  const t = s.trim();
  if (!t || /\s/.test(t)) return null;
  return isHttpUrl(t) ? t : null;
}

/** Percent-encode the characters that would break the `(url)` half of the
 *  simple parser. The label keeps its pretty parens; only the url is encoded. */
export function encodeUrlForMarkdown(url: string): string {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

// --- Title unfurl (ADR 0016) -----------------------------------------------
// A pasted bare URL inserts the placeholder `[url](url)`; a Worker fetches the
// page title and the label is swapped in async. These two pure helpers own the
// client half: make a fetched title safe to live in a `[label](url)` label, and
// perform the verbatim-match-or-drop swap. DOM-free, side-effect-free, tested.

/** Make a fetched page title safe to use as a link LABEL. The label grammar is
 *  `[^\]]*`, so a literal `]` is fatal -- it would close the label early and
 *  corrupt every token after it on the line. Strip `]`, collapse whitespace
 *  (titles arrive multi-line), and trim. May return "" -- the caller keeps the
 *  url placeholder when it does. */
export function sanitizeLinkLabel(title: string): string {
  return title.replace(/]/g, "").replace(/\s+/g, " ").trim();
}

/** Verbatim-match-or-drop label swap (ADR 0016): replace the FIRST occurrence
 *  of the placeholder `[oldLabel](encodedUrl)` with `[newLabel](encodedUrl)`,
 *  or null when the placeholder is gone. */
export function swapLinkLabel(
  text: string,
  encodedUrl: string,
  oldLabel: string,
  newLabel: string,
): string | null {
  return spliceToken(
    text,
    `[${oldLabel}](${encodedUrl})`,
    `[${newLabel}](${encodedUrl})`,
  );
}
