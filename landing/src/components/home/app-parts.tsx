import type { ReactNode } from "react";

import { Check, ChevronRight, CopyPlus, House, Search } from "lucide-react";

import { cn } from "@/lib/utils";

/* HTML replicas of the app's editor parts, measured against the running app
 * (`bun run cf:dev`) at its default reading size: 17px text on a 1.5 line,
 * a 16px bullet box holding a 7px dot, 24px per indent level, 16px checkbox.
 * Align marks with the first line of text, including in wrapped tasks.
 * Sources: src/styles.css (.outline-row, .bullet, .bullet-dot),
 * plugins/tags/tag-classes.ts, src/data/tag-colors.ts. */

export type TagColor =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "blue"
  | "indigo"
  | "purple"
  | "pink";

export function TagChip({
  color,
  children,
  className,
}: {
  color?: TagColor;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-[0.55em] py-[0.08em] text-[0.85em] leading-[1.35] font-medium whitespace-nowrap",
        color ? "border-transparent" : "border-border text-foreground",
        className,
      )}
      style={
        color
          ? {
              background: `var(--tag-${color})`,
              color: `var(--tag-${color}-fg)`,
            }
          : undefined
      }
    >
      #{children}
    </span>
  );
}

export function ExampleTask({
  children,
  checked = false,
  onChange,
  onEdit,
  mirror,
  selected,
}: {
  children: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  onEdit?: (text: string) => void;
  mirror?: { source: boolean; open: () => void };
  selected?: boolean;
}) {
  return (
    <div
      className={cn(
        "example-row",
        checked && "opacity-40 focus-within:opacity-100",
        onChange &&
          "rounded focus-within:bg-foreground/5 hover:bg-foreground/5",
        selected && "bg-primary/10",
      )}
      data-mirror={mirror && (mirror.source ? "source" : "instance")}
    >
      <Bullet />
      <span className="mt-example-glyph relative size-4 shrink-0">
        {onChange && (
          <input
            aria-label={children.trim() || "Untitled task"}
            type="checkbox"
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
            className="peer absolute -inset-s-1 -top-2 h-8 w-6 cursor-pointer opacity-0"
          />
        )}
        <span
          aria-hidden
          className={cn(
            "rounded-example-check pointer-events-none grid size-4 place-items-center border peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1",
            checked
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground dark:bg-input/30",
          )}
        >
          {checked && <Check size={14} strokeWidth={1.5} />}
        </span>
      </span>
      {mirror && (
        <button
          type="button"
          title="Appears in 2 places"
          aria-label="Appears in 2 places"
          aria-haspopup="dialog"
          onClick={mirror.open}
          className="mt-example-badge inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full border border-border/60 bg-muted/60 px-1.5 font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <CopyPlus size={11} aria-hidden />
          <span className="text-example-badge">2</span>
        </button>
      )}
      {onEdit ? (
        <textarea
          aria-label={`Edit ${children.trim() || "untitled task"}`}
          rows={1}
          value={children}
          placeholder="Task name"
          onChange={(event) => onEdit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          className={cn(
            "py-example-padding field-sizing-content min-w-0 flex-1 resize-none bg-transparent outline-none",
            checked && "line-through focus:no-underline",
          )}
        />
      ) : (
        <span className="py-example-padding">{children}</span>
      )}
      {selected !== undefined && (
        <span
          className={cn(
            "mt-example-ring size-example-selection ms-auto grid shrink-0 place-items-center rounded-full border-(length:--example-ring)",
            selected ? "border-primary" : "border-muted-foreground opacity-50",
          )}
        >
          {selected && <span className="size-2.5 rounded-full bg-primary" />}
        </span>
      )}
    </div>
  );
}

function Bullet() {
  return (
    <span
      aria-hidden
      className="mt-example-glyph pointer-coarse:mt-example-touch grid size-4 shrink-0 place-items-center pointer-coarse:size-6"
    >
      <span className="size-example-dot pointer-coarse:size-example-touch-dot rounded-full bg-primary/70" />
    </span>
  );
}

export function Row({
  depth = 0,
  children,
}: {
  depth?: number;
  children: ReactNode;
}) {
  return (
    <div className="example-row" style={{ marginLeft: depth * 24 }}>
      <Bullet />
      <div className="py-example-padding flex min-w-0 flex-wrap items-center gap-x-[0.3em]">
        {children}
      </div>
    </div>
  );
}

export function AppPage({
  crumbs,
  title,
  children,
  className,
}: {
  crumbs: string[];
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[0.9em] border border-border bg-background",
        className,
      )}
    >
      <div className="flex items-center gap-[0.45em] border-b border-border px-[1.1em] py-[0.7em] text-[0.82em] text-muted-foreground">
        <House
          className="size-[1.05em] shrink-0 text-foreground/70"
          strokeWidth={1.75}
          aria-hidden
        />
        {crumbs.map((c) => (
          <span key={c} className="flex min-w-0 items-center gap-[0.45em]">
            <ChevronRight
              className="size-[0.85em] shrink-0"
              strokeWidth={2}
              aria-hidden
            />
            <span className="truncate">{c}</span>
          </span>
        ))}
      </div>
      <div className="text-example px-2 pt-4 pb-5 sm:px-4">
        {title && (
          <div className="mb-2 ps-2 text-[1.4em] leading-[1.3] font-semibold">
            {title}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function NodeSwitcher({
  query,
  match,
  rest,
  path,
  className,
}: {
  query: string;
  match: string;
  rest: string;
  path: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-[0.9em] border border-border bg-card p-[0.55em] text-[0.95em]",
        className,
      )}
    >
      <div className="flex items-center gap-[0.5em] rounded-[0.55em] bg-muted px-[0.7em] py-[0.45em]">
        <Search
          className="size-[1em] text-muted-foreground"
          strokeWidth={2}
          aria-hidden
        />
        <span>
          {query}
          <span className="ms-px inline-block h-[1em] w-[0.07em] translate-y-[0.15em] bg-foreground" />
        </span>
      </div>
      <p className="px-[0.6em] pt-[0.6em] pb-[0.3em] text-[0.8em] text-muted-foreground">
        Nodes
      </p>
      <div className="rounded-[0.55em] bg-muted px-[0.6em] py-[0.4em]">
        <p className="whitespace-nowrap">
          <span className="rounded-[0.15em] bg-foreground/15">{match}</span>
          {rest}
        </p>
        <p className="text-[0.85em] text-muted-foreground">{path}</p>
      </div>
    </div>
  );
}
