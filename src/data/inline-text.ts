// Flatten inline markup to its plain reading text -- the projection used for
// fuzzy search and for display-only strings (switcher titles, breadcrumb
// crumbs, mirror-place labels) where raw markdown would read as noise.
//
// A single funnel so the consumers can't drift, composed to MIRROR the editor's
// own token precedence (links 0 < date 6 < code 10 < emphasis 30 < highlight 35
// < spoiler 40) -- search/display must read a run exactly as the
// editor draws it:
//
//   1. Code runs SHIELD their interior (`stripCodeShielded`): the emphasis,
//      highlight and spoiler strips run over the text with every code interior
//      masked out, so a code chip reading `` `**x**` `` flattens to `**x**`, NOT
//      `x`. An emphasis run WRAPPING code is still stripped (`` **`code`** `` ->
//      `code`) -- only interiors are masked, not the markers around them.
//      Spoilers drop their fences but KEEP their interior (your own search must
//      see inside your own spoilers; the MCP boundary REDACTS instead,
//      in the Worker).
//
// All halves are pure and side-effect-free (this module is imported by
// worker-reachable paths -- no DOM types).

import { CODE_RUN_PATTERN, stripCodeShielded } from "./code";
import { DATE_LINK_PATTERN, flattenDateLinks } from "./date-links";
import { stripEmphasis } from "./emphasis";
import { stripHighlights } from "./highlight";
import { FILE_PATTERN, IMAGE_PATTERN } from "./images";
import { decodeLinkLabel, LINK_PATTERN } from "./links";
import { stripQuoteMarker } from "./quote";
import { stripSpoilers } from "./spoiler";

/** The strips a code run shields: highlight fences + color emoji, emphasis
 *  markers, spoiler fences (interior kept). Run over the code-masked text. */
function stripMarkup(text: string): string {
  return stripSpoilers(stripEmphasis(stripHighlights(text)));
}

// Whichever starts first owns its contents. Decode a link before shielding
// code in its label, but leave Markdown inside a standalone code run literal.
const inlineTokens = new RegExp(
  `${CODE_RUN_PATTERN}|${FILE_PATTERN}|${LINK_PATTERN}|${IMAGE_PATTERN}|${DATE_LINK_PATTERN}`,
  "gu",
);

/** Plain reading text of `text`: a leading quote marker `> ` drops,
 *  `[[2026-07-08]]` -> its display label
 *  ("Today"/"Jul 8"), `[label](url)` -> `label`, `==🔴x==` -> `x`,
 *  `*x*`/`**x**`/`~~x~~`/`~x~` -> `x`, `` `x` `` -> `x`, `||x||` -> `x`
 *  (in-app: interior kept). A code run keeps its interior VERBATIM, so
 *  `` `**x**` `` -> `**x**` and `` `~~s~~` `` -> `~~s~~` (the code chip shields
 *  the markers -- see the module header). Markup-free text passes through
 *  untouched. */
export function flattenInline(text: string, today?: string): string {
  let readable = stripQuoteMarker(text);
  if (readable.includes("[")) {
    let hasAttachment = false;
    readable = readable.replace(
      inlineTokens,
      (token, file, _name, _size, label, _url, alt) => {
        if (label !== undefined) return decodeLinkLabel(label);
        if (alt !== undefined || file !== undefined) {
          hasAttachment = true;
          return ` ${file || alt || "Image"}`;
        }
        return token.startsWith("`") ? token : flattenDateLinks(token, today);
      },
    );
    if (hasAttachment) readable = readable.trimStart();
  }
  return stripCodeShielded(readable, stripMarkup);
}
