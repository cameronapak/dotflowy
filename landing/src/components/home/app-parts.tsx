import type { ReactNode } from "react";

import {
  Check as CheckIcon,
  ChevronRight,
  House,
  Search,
  Sparkle,
} from "lucide-react";

import { cn } from "@/lib/utils";

/* HTML replicas of the app's editor parts, measured against the running app
 * (`bun run cf:dev`) at its default reading size: 17px text on a 1.5 line,
 * a 16px bullet box holding a 7px dot, 24px per indent level, 16px checkbox.
 * Everything is in `em` of the row text so a replica scales as one object.
 * Sources: src/styles.css (.outline-row, .bullet, .bullet-dot, .collapse-toggle,
 * .md-spoiler, [data-faded]), plugins/tags/tag-classes.ts, plugins/provenance,
 * components/ui/tooltip.tsx, src/data/tag-colors.ts. */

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

export function ProvenanceTip({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "relative inline-flex items-center rounded-[0.4em] bg-foreground px-[0.85em] py-[0.4em] text-[0.72em] whitespace-nowrap text-background",
        className,
      )}
    >
      Created by ChatGPT · 2m ago
    </span>
  );
}

export function AgentMark() {
  return (
    <Sparkle
      className="mt-[0.3em] size-[0.94em] shrink-0 text-muted-foreground"
      strokeWidth={2}
      aria-hidden
    />
  );
}

export function Check({
  done,
  className,
}: {
  done?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "mt-[0.25em] inline-flex size-[0.94em] shrink-0 items-center justify-center rounded-[0.24em] border",
        done
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground",
        className,
      )}
    >
      {done && (
        <CheckIcon className="size-[0.82em]" strokeWidth={2} aria-hidden />
      )}
    </span>
  );
}

export function Spoiler({ children }: { children: string }) {
  return (
    <span className="rounded-[0.25em] bg-muted-foreground text-transparent">
      {children}
    </span>
  );
}

export function Bullet({ accent }: { accent?: boolean }) {
  return (
    <span className="mt-[0.32em] flex size-[0.94em] shrink-0 items-center justify-center">
      <span
        className={cn(
          "size-[0.41em] rounded-full",
          accent ? "bg-brand-blue" : "bg-foreground/70",
        )}
      />
    </span>
  );
}

export function Row({
  depth = 0,
  children,
  accent,
  task,
  agent,
  className,
}: {
  depth?: number;
  children: ReactNode;
  accent?: boolean;
  task?: "open" | "done";
  agent?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex items-start gap-[0.35em] leading-[1.5]",
        task === "done" && "opacity-40",
        className,
      )}
      style={{ paddingLeft: `${depth * 1.41}em` }}
    >
      <Bullet accent={accent} />
      {task && <Check done={task === "done"} />}
      {agent && <AgentMark />}
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-[0.3em]",
          task === "done" && "line-through",
        )}
      >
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
      <div className="px-[1.3em] pt-[1em] pb-[1.2em]">
        {title && (
          <div className="mb-[0.35em] flex flex-wrap items-center gap-[0.4em] text-[1.4em] leading-tight font-semibold">
            {title}
          </div>
        )}
        <div className="space-y-[0.32em]">{children}</div>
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
          <span className="ml-px inline-block h-[1em] w-[0.07em] translate-y-[0.15em] bg-foreground" />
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
