// Pure link layer for rich links. A link is `[label](url)` living
// literally in `node.text` -- never a stored field, exactly like a `code` run
// or a `#tag`. The links plugin (src/plugins/links) reuses
// LINK_PATTERN to decorate the same runs as a token; while a bullet is focused
// they show as raw markdown, while blurred they fold to a clean <a>.
//
// This module is DOM-free and side-effect-free. The DOM half (folding,
// caret remap on reveal) lives in inline-code.ts; the link-aware paste cases in
// the links plugin, over the core paste handler in paste.ts.

import { spliceToken } from "../plugins/token-splice";

// Escapes consume a whole pair, so an escaped ]( never starts a destination.
const character = String.raw`(?:[^\\\[\]]|\\(?:[\\\[\]]|(?![\\\[\]])))`;
const pair = String.raw`\[${character}*\](?!\()`;
const pairedLabel = String.raw`(?:${character}|${pair})*`;
const validTitle = new RegExp(`^${pairedLabel}$`);
// Stop at the next `](` so incomplete links cannot swallow a later link
// or rescan the whole remaining line for each missing closing parenthesis.
const destination = String.raw`(?:[^)\]]|\](?!\())*`;
// A complete `[[id]](url)` or `[[date]](url)` is an external link, even
// for indexers that scan native references without the editor tokenizer.
export const NOT_LINK_DESTINATION = String.raw`(?!\(${destination}\))`;
// Allow an extra bracket typed at the end and old [[APP-1 fix](url)
// labels. Don't start a link at an unrelated earlier '[' in prose.
// A legacy backslash wins only if the permissive bracket rule would swallow
// an empty neighbor [](url) or a neighbor ending in an extra ] like [x]](url).
// Otherwise prefer the complete label, including raw edits around an escaped ](.
// Stop at another escaped delimiter rather than rescanning the same suffix
// for each possible legacy backslash. Bracketed prose is not a link boundary.
const betweenLinks = String.raw`(?:(?!\\\]\()${character}|${pair})*`;
const legacyNeighbor = String.raw`${pairedLabel}\\(?=\]\(${destination}\)${betweenLinks}\[(?:${character}*\])?\]\()`;
// Before escaping, a path like C:\[Archive]\report used literal backslashes.
// A literal pair must close unescaped: otherwise an earlier prose bracket
// could swallow a neighbor whose label ends in an escaped closing bracket.
const literalPairs = String.raw`(?:[^\[\]]|\[[^\[\]]*(?<!\\)\](?!\())*`;
const legacyPath = String.raw`(?=${pairedLabel}\\\[)${literalPairs}`;
const literalTitle = new RegExp(`^${legacyPath}$`);
const labelPattern = String.raw`(?:${legacyNeighbor}|${pairedLabel}[\[\]]?|\[[^\[\]\\]*|${pairedLabel}\\|${legacyPath})`;
export const LINK_PATTERN = String.raw`\[(${labelPattern})\]\((${destination})\)`;
export const LINK_PARTS = new RegExp(`^${LINK_PATTERN}$`);
/** The bare http(s) URL shape, shared with the links plugin's `plain-url`
 *  token so highlight scanning consumes exactly what the editor folds. */
export const PLAIN_URL_PATTERN =
  "[Hh][Tt][Tt][Pp][Ss]?:\\/\\/[^\\s<>\\x60|\\[\\]]+";
const LINK_RE = () => new RegExp(LINK_PATTERN, "g");

// Keep ordinary pairs readable in Markdown. When brackets would change the
// token boundary, use Markdown escapes. Old literal HTML entities stay literal.
export function encodeLinkLabel(title: string): string {
  const label = title.replace(/\\/g, "\\\\");
  return validTitle.test(label) ? label : label.replace(/[[\]]/g, "\\$&");
}

export function sanitizeLinkLabel(title: string): string {
  return encodeLinkLabel(title.replace(/\s+/g, " ").trim());
}

export function decodeLinkLabel(label: string): string {
  if (
    label.includes("\\") &&
    !validTitle.test(label) &&
    literalTitle.test(label)
  )
    return label;
  return label.replace(/\\([\\[\]])/g, "$1");
}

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
 *  and for clean display in result rows. Bails before building the
 *  regex when `text` can't contain a link (no `[`) -- `flattenInline` chains
 *  this on every node text in the `[[` node-link picker's scan while it's
 *  open, so a link-free node should cost one `includes` check. */
export function stripLinks(text: string): string {
  if (!text.includes("[")) return text;
  return text.replace(LINK_RE(), (_full, label: string) =>
    decodeLinkLabel(label),
  );
}

/** The lowercase hosts of every http(s) URL in `text`, without a leading
 *  `www.`: link targets, bare URLs, and embeds alike. Search matches plain
 *  words and `site:` against these, since a folded link hides its URL. */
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

/** http(s) only -- the single URL shape v1 auto-detects. */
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

/** Verbatim-match-or-drop label swap: replace the FIRST occurrence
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
