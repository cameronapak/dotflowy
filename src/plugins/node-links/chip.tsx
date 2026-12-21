// The node-link chip, as REAL TSX (Seam A's React mode), mounted
// inside a `<dotflowy-widget>` atom. This is WHY the token is a widget and not
// an `El`: the source string `[[id]]` never changes when the TARGET
// is renamed, so the decorate cache would freeze a plain-El label -- but a
// mounted component subscribes via useNode(targetId) and re-renders the live
// text on its own. The atom is `contenteditable="false"`; the caret jumps over
// it and copy reads back `data-src` (the raw token).
//
// A missing target (the node was deleted)
// renders a ghosted "missing link" chip; undoing the delete restores the target
// and this heals automatically (the id-pointer model paying off).

import { CheckIcon, LinkIcon, UnlinkIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/plugins/kit";

import type { WidgetProps } from "../types";

import { flattenInline } from "../../data/inline-text";
import { linkTargetId, linkedNodeLabel } from "../../data/node-links";
import { buildTrail } from "../../data/tree";
import { getTreeIndex, useNode } from "../../data/tree-store";

/** The label clamp: node text can be a paragraph; the chip shows a
 *  readable head, the hover breadcrumb carries the rest. */
const MAX_LABEL = 40;
const graphemes = new Intl.Segmenter();

function clamp(label: string): string {
  if (label.length <= MAX_LABEL) return label;
  const end = graphemes.segment(label).containing(MAX_LABEL)!;
  return label.slice(0, end.index).trimEnd() + "…";
}

export function NodeLinkChip({
  source,
  snapshotLabel,
}: WidgetProps & { snapshotLabel?: string | null }) {
  if (snapshotLabel !== undefined) return <Chip label={snapshotLabel} />;
  return <LiveChip source={source} />;
}

function LiveChip({ source }: { source: string }) {
  const targetId = linkTargetId(source);
  const target = useNode(targetId);
  if (!target) return <Chip label={null} />;
  const crumbs = buildTrail(getTreeIndex(), targetId)
    .slice(0, -1)
    .map((n) => flattenInline(n.text).trim() || "Untitled");
  return (
    <Chip
      label={linkedNodeLabel(target.text).trim() || "Untitled"}
      title={crumbs.length ? crumbs.join(" › ") : "Home"}
      checked={
        target.kind === null && target.isTask ? target.completed : undefined
      }
    />
  );
}

function Chip({
  label,
  title,
  checked,
}: {
  label: string | null;
  title?: string;
  checked?: boolean;
}) {
  if (label === null) {
    return (
      <span
        className="inline-flex max-w-full items-center gap-1 align-baseline text-[0.95em] text-muted-foreground line-through decoration-muted-foreground/50 select-none"
        title="This node no longer exists"
      >
        <UnlinkIcon className="size-[0.85em] shrink-0" aria-hidden="true" />
        missing link
      </span>
    );
  }

  return (
    <span
      className="inline-flex max-w-full items-start gap-1 align-baseline font-medium text-primary-ink select-none"
      title={title}
    >
      {/* Only the outline delegates clicks to NodeCommands. Keep the button
          out of Quick-add and previews, and form inputs out of the atom. */}
      {checked !== undefined && (
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={label}
          title={checked ? "Reopen task" : "Complete task"}
          className="hidden h-lh w-[1.4em] cursor-pointer touch-manipulation text-[length:inherit] leading-[inherit] transition-none [-webkit-tap-highlight-color:transparent] active:bg-muted active:not-aria-[haspopup]:translate-y-0 in-[.outline-scroll]:inline-flex pointer-coarse:min-w-8"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span
            className={cn(
              "grid size-[0.94em] place-items-center rounded-check border",
              checked
                ? "border-primary bg-primary text-primary-foreground"
                : "border-muted-foreground pointer-fine:group-hover/button:border-current",
            )}
          >
            {checked && (
              <CheckIcon className="size-[0.85em]" aria-hidden="true" />
            )}
          </span>
        </Button>
      )}
      <LinkIcon
        className={cn(
          "mt-[calc(0.5lh-0.425em)] size-[0.85em] shrink-0 cursor-pointer opacity-80",
          checked !== undefined && "in-[.outline-scroll]:hidden",
        )}
        aria-hidden="true"
      />
      {/* The label supplies the baseline even when the checkmark appears.
          A focusable label keeps Chromium from redirecting taps on its first
          letter to the checkbox. Don't add a tab stop inside the atom. */}
      <span
        tabIndex={checked !== undefined ? -1 : undefined}
        className="min-w-0 cursor-pointer touch-manipulation self-baseline wrap-anywhere underline decoration-primary-ink/35 underline-offset-2 pointer-fine:hover:decoration-primary-ink"
      >
        {clamp(label)}
      </span>
    </span>
  );
}
