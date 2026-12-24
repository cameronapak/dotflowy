import { CODE_RUN_PATTERN } from "./code";
import { emphasisAt } from "./emphasis";
import { fileTokens, imageTokens } from "./images";
import { embedded } from "./outline-api";
import { SPOILER_PATTERN } from "./spoiler";

const shield = new RegExp(`${CODE_RUN_PATTERN}|${SPOILER_PATTERN}`, "gu");
export function visibleAttachments(text: string) {
  if ((!text.includes("](images/") && !text.includes("](files/")) || embedded)
    return [];
  // A URL can consume an image's ! and a half-typed link can consume a
  // file's [. Reserve exact references before interpreting surrounding text.
  const matches = [...imageTokens(text), ...fileTokens(text)].sort(
    (a, b) => a.index! - b.index!,
  );
  // Code and spoilers stay literal. Mask references at their original offsets
  // so a backtick in a filename cannot close a code run in the bullet.
  let literal = "";
  let cursor = 0;
  if (text.includes("`") || text.includes("||")) {
    for (const match of matches) {
      literal += text.slice(cursor, match.index) + " ".repeat(match[0].length);
      cursor = match.index! + match[0].length;
    }
    literal += text.slice(cursor);
  }
  const spans = literal.matchAll(shield);
  let span = spans.next().value;
  // Typing shifts token offsets. Only repeated references need a tie-breaker.
  const occurrences = new Map<string, number>();
  return matches.flatMap((match) => {
    const start = match.index!;
    while (span && span.index + span[0].length <= start)
      span = spans.next().value;
    if (span && span.index <= start) return [];
    const name = match[2]!;
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    return [{ match, start, key: `${name}-${occurrence}` }];
  });
}

// Keep legacy interleaved references in display order, outside the editable
// range. The next edit writes the same Markdown references after the text.
export function splitAttachments(source: string) {
  let text = "";
  let attachments = "";
  let cursor = 0;
  for (const { match, start } of visibleAttachments(source)) {
    text += source.slice(cursor, start);
    attachments += match[0];
    cursor = start + match[0].length;
    // Moving a trailing file out of **word [file]** leaves **word **,
    // which no longer closes. Keep the separator outside the emphasis.
    const marker = source
      .slice(cursor, cursor + 2)
      .match(/^(\*\*?|__?|~~?)/)?.[0];
    if (marker && /\s$/.test(text)) {
      const opening = source.lastIndexOf(marker, start - 1);
      if (
        opening >= 0 &&
        emphasisAt(source, opening)?.end === cursor + marker.length
      ) {
        const trimmed = text.trimEnd();
        text = trimmed + marker + text.slice(trimmed.length);
        cursor += marker.length;
      }
    }
  }
  return { text: text + source.slice(cursor), attachments };
}
