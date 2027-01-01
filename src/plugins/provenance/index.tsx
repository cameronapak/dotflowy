// Provenance plugin: mark nodes an agent created (via the MCP server) so the
// user can tell them apart from what they typed themselves. Built entirely on
// existing seams — one Seam F node slot in BOTH render paths (list bullet +
// zoomed title), like the daily date badge.
//
// Data model: the write-once `origin` field on the Node (null = the user typed
// it, which is every client-side create and every pre-provenance row; an app
// name like "Claude" = an agent made it over MCP, from the write tool's required
// `sourceApp`, stamped server-side at the one write choke point in
// worker/outline-ops.ts). Provenance is set at creation and only ever READ here
// for the source mark and Find. `origin` never changes after
// birth. Private conversation links sync separately from editable fields.
//
// Visual: the source app's own logo just before the text, so a reader
// sees WHICH app wrote a node, not only that an agent did. Muted and the same
// 20px slot for every app, so marked text aligns; OpenAI's and xAI's marks take
// the text color their brand rules require. An unlisted app gets a bot, not the
// old sparkle, which reads as Gemini's star at this size. Turning off AI app
// icons replaces every mark with a muted multi-sparkle. Static, no animation.
// The app name + creation time show on hover in either style.

import { useRef, useState } from "react";

import { openNodeSwitcher } from "@/components/node-switcher-opener";
import { NativeView } from "@/host/native";
import { ExternalLinkIcon, SearchIcon } from "@/lib/icons";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  Button,
  buttonVariants,
  Popover,
  PopoverTrigger,
  PopoverTitle,
  PopoverContent,
} from "@/plugins/kit";

import type { Node } from "../../data/tree";
import type { SourceLink } from "../../data/wire-schema";

import { useEditorFeatures } from "../../data/editor-features";
import { sourceValue } from "../../data/source-apps";
import { useSourceLink } from "../../data/source-links";
import { definePlugin } from "../types";
import { PROVENANCE_FILTER_OPERATORS } from "./filter-operators";
import { markFor, provenanceLabel, SourceAppGlyph } from "./marks";

declare module "@/host/native" {
  interface NativeViews {
    provenance: {
      open: boolean;
      origin: string;
      createdAt: number;
      source: SourceLink | undefined;
      findCreator: () => void;
      /** Set when the note came through a service other than its creator. */
      findService: (() => void) | null;
      close: () => void;
    };
  }
}

// Two homes (Seam F): the list bullet (`placement="row"`) and the zoomed page
// title (`placement="title"`). The only difference is the vertical nudge onto
// the text baseline — the row top-aligns its children (so the small mark needs a
// push down), the flex-centered title needs a touch more. Renders nothing for a
// user-authored node (`origin` null), which is the overwhelming majority.
function ProvenanceMark({
  node,
  placement,
}: {
  node: Node;
  placement: "row" | "title";
}) {
  const { aiAppIcons } = useEditorFeatures();
  const source = useSourceLink(node.id);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { origin } = node;
  if (!origin) return null;
  const service = source?.service;
  const native = service === "Obsidian" || service === "Slack";
  const dual = service && service.toLowerCase() !== origin.toLowerCase();
  const creatorQuery = `from:${sourceValue(origin)}`;
  const findLabel = `Find all notes from ${origin}`;
  const find = (query: string) => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    openNodeSwitcher({ query });
  };
  const label = `${provenanceLabel(origin)} · ${relativeTime(node.createdAt)}`;
  const mark = markFor(origin, aiAppIcons);
  return (
    <>
      <NativeView
        name="provenance"
        model={{
          open,
          origin,
          createdAt: node.createdAt,
          source,
          findCreator: () => find(creatorQuery),
          findService:
            dual && service
              ? () => find(`source:${service.toLowerCase()}`)
              : null,
          close: () => setOpen(false),
        }}
      />
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          if (!source?.url && !dual && details.reason === "trigger-press") {
            details.cancel();
            find(creatorQuery);
            return;
          }
          setOpen(next);
        }}
      >
        {/* Avoid an inline baseline adding height to this floated trigger:
          only the first text line should wrap around the source mark. */}
        <PopoverTrigger
          openOnHover
          delay={350}
          closeDelay={150}
          className="touch-hitbox flex cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-ring pointer-fine:before:min-h-6"
          ref={trigger}
          aria-label={
            source?.url || dual ? `${origin} source actions` : findLabel
          }
          aria-description={
            source?.url ? `${label} · Source link available` : label
          }
          onClick={(event) => event.stopPropagation()}
        >
          <span
            role="img"
            className={cn([
              "relative inline-flex shrink-0 items-center justify-center",
              mark.fullTone ? "text-foreground" : "text-muted-foreground",
              // Row vertical alignment is the shared `.outline-row [data-origin]`
              // rule (scales with reading size); only fix the box size.
              // A fixed-width slot keeps marked rows' text on one vertical line.
              // The title mark is sized in styles.css (`.zoomed-title [data-origin]`).
              placement === "row" && "h-4.5 w-5",
            ])}
            aria-label={label}
            data-origin={node.origin}
          >
            <SourceAppGlyph mark={mark} placement={placement} />
            {source?.url && (
              <span
                aria-hidden="true"
                className="absolute -bottom-0.75 h-0.5 w-3 origin-bottom scale-y-75 rounded-full bg-muted-foreground"
              />
            )}
          </span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-fit max-w-[calc(100vw-1rem)] gap-0 rounded-2xl p-1.5"
          onClick={(event) => event.stopPropagation()}
        >
          <PopoverTitle className="px-3 py-2 text-xs wrap-anywhere text-muted-foreground">
            {label}
          </PopoverTitle>
          {source?.url && (
            <a
              className={cn(
                buttonVariants({ variant: "ghost" }),
                "h-auto min-h-9 max-w-full justify-start rounded-xl wrap-anywhere whitespace-normal pointer-coarse:min-h-11",
              )}
              href={source.url}
              target={native ? undefined : "_blank"}
              rel="noopener noreferrer"
              onClick={() => setOpen(false)}
            >
              <ExternalLinkIcon aria-hidden="true" />
              {native
                ? `Open in ${service}`
                : service === "Gmail"
                  ? "Open email in Gmail"
                  : service === "Web"
                    ? `Open ${new URL(source.url).host}`
                    : "Open original conversation"}
            </a>
          )}
          {dual ? (
            <div
              role="group"
              aria-label="Find"
              className={cn(
                "flex flex-wrap items-center gap-1.5 px-2.5 py-2",
                source?.url && "mt-1 border-t border-border",
              )}
            >
              <span className="me-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                <SearchIcon className="size-4" aria-hidden="true" />
                Find
              </span>
              <Button
                variant="secondary"
                size="sm"
                className="h-auto min-h-8 max-w-full wrap-anywhere whitespace-normal pointer-coarse:min-h-11"
                onClick={() => find(creatorQuery)}
              >
                By {origin}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="min-h-8 pointer-coarse:min-h-11"
                onClick={() => find(`source:${service.toLowerCase()}`)}
              >
                From {service}
              </Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              className="h-auto min-h-9 justify-start rounded-xl text-start wrap-anywhere whitespace-normal pointer-coarse:min-h-11"
              onClick={() => find(creatorQuery)}
            >
              <SearchIcon aria-hidden="true" />
              {findLabel}
            </Button>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

export default definePlugin({
  id: "provenance",

  // Seam F (row + title): the origin marker, between the bullet dot and the text
  // in both render paths. Skip user-authored nodes before mounting the mark,
  // so they do not subscribe to appearance preferences.
  slots: [
    {
      id: "provenance-mark-row",
      position: "row:before-text",
      render: (node) =>
        node.origin ? <ProvenanceMark node={node} placement="row" /> : null,
    },
    {
      id: "provenance-mark-title",
      position: "title:before-text",
      render: (node) =>
        node.origin ? <ProvenanceMark node={node} placement="title" /> : null,
    },
  ],

  // `from:` names a source; `is:agent` independently checks authorship.
  filterOperators: PROVENANCE_FILTER_OPERATORS,
});
