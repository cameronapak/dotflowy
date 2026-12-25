import type { FuseResultMatch } from "fuse.js";
import type { ReactNode } from "react";

/** Fuse ranges are inclusive. Alias matches have no offsets in the title. */
export function highlightSearchText(
  text: string,
  matches?: readonly FuseResultMatch[],
): ReactNode {
  const ranges = matches?.find((m) => m.key === "text")?.indices;
  if (!ranges?.length) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const [start, end] of ranges) {
    if (start > last) parts.push(text.slice(last, start));
    parts.push(
      <mark
        key={`${start}-${end}`}
        className="rounded-mark bg-primary/20 px-px text-foreground"
      >
        {text.slice(start, end + 1)}
      </mark>,
    );
    last = end + 1;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
