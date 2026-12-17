import { useSearch } from "@tanstack/react-router";
import { useRef } from "react";
import { createPortal } from "react-dom";

import { BanIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/plugins/kit";

import { useDismissable } from "../../components/use-dismissable";
import { parseFilterQuery } from "../../data/filter-query";
import {
  TAG_COLORS,
  clearTagColor,
  setTagColor,
  tagColorsCss,
  useTagColor,
  useTagColorRows,
} from "../../data/tag-colors";

/**
 * Per-tag color overrides, mounted once in __root__. The generated `[data-tag]`
 * rules live here so the tags plugin owns which tag gets which color. The
 * `--tag-*` palette itself is in styles.css, blended toward the active color
 * theme (ADR 0082); surfaces use Tailwind for the neutral default.
 */
export function TagColorStyles() {
  const rows = useTagColorRows();
  const overrides = tagColorsCss(rows);
  const query = useSearch({ strict: false, select: (search) => search.q });
  // CSS attribute matching with `i` only folds ASCII. Use the same lowercase
  // key as the query parser so non-Latin tags light up across spellings too.
  const active = parseFilterQuery(query).groups.flatMap(({ terms }) =>
    terms.flatMap((term) =>
      term.type === "tag" && !term.negated
        ? [`[data-tag-key="${CSS.escape(term.tag.slice(1))}"]`]
        : [],
    ),
  );
  const ring = active.length
    ? `${active.join(",")}{outline: 1.5px solid currentColor;outline-offset:-1px;box-shadow:inset 0 0 0 2em color-mix(in oklab,currentColor 12%,transparent)}`
    : "";
  return <style data-tag-colors>{overrides + ring}</style>;
}

/**
 * The tag color picker: a "clear" (Auto) swatch then the named palette. Opened
 * by right-clicking an inline tag chip (the tags plugin's Seam-B
 * interaction routes it through ctx.openOverlay); picking applies to every
 * instance of the tag. Anchored at the pointer, dismissed on outside click or
 * Escape. See docs/adr/0007-custom-tag-colors.md.
 */
export function TagColorMenu({
  tag,
  x,
  y,
  onClose,
}: {
  tag: string;
  x: number;
  y: number;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const current = useTagColor(tag);
  useDismissable(ref, onClose);

  // Keep the popover on screen (it's ~248px wide, ~44px tall).
  const left = Math.min(x, window.innerWidth - 256);
  const top = Math.min(y, window.innerHeight - 56);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={`Color for #${tag}`}
      className="fixed z-50 flex items-center gap-1 rounded-lg border bg-popover p-1.5 shadow-md"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
    >
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        role="menuitemradio"
        aria-checked={current === null}
        aria-label="No color"
        title="No color"
        className={cn(
          "text-muted-foreground",
          current === null &&
            "ring-2 ring-ring ring-offset-1 ring-offset-popover",
        )}
        onClick={() => {
          clearTagColor(tag);
          onClose();
        }}
      >
        <BanIcon />
      </Button>
      {TAG_COLORS.map((color) => (
        <Button
          key={color}
          type="button"
          variant="outline"
          size="icon-xs"
          role="menuitemradio"
          aria-checked={current === color}
          aria-label={color}
          title={color}
          className={cn(
            current === color &&
              "ring-2 ring-ring ring-offset-1 ring-offset-popover",
          )}
          style={{
            background: `var(--tag-${color})`,
          }}
          onClick={() => {
            setTagColor(tag, color);
            onClose();
          }}
        >
          <span style={{ color: `var(--tag-${color}-fg)` }}>#</span>
        </Button>
      ))}
    </div>,
    document.body,
  );
}
