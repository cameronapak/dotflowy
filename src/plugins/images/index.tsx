import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { CloseIcon, ImageIcon, MoreIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

import { IMAGE_PATTERN, imageMarkdown } from "../../data/images";
import { embedded, firstUserId } from "../../data/outline-api";
import { isNodeLocked } from "../../data/tree";
import { getTreeIndex, useIsLocked } from "../../data/tree-store";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
} from "../kit";
import { inlineTokenMatches } from "../registry";
import { definePlugin, type SlotSpec } from "../types";
import { attachImages, imageAccept, imageTarget, ImageUploads } from "./upload";

const expansion =
  "motion-safe:duration-[220ms] motion-safe:ease-[cubic-bezier(0.77,0,0.175,1)]";

function ImagePreview({
  match,
  nodeId,
  onEdit,
}: {
  match: RegExpMatchArray;
  nodeId: string;
  onEdit: (replacement: string) => void;
}) {
  const edit = useIsLocked(nodeId) ? undefined : onEdit;
  const [, alt = "", name = "", display = "60%", w, h] = match;
  const thumbnail = display === "thumbnail";
  const width = thumbnail ? "60" : display.slice(0, -1);
  const src = `/api/images/${name}`;
  const container = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const row = container.current;
    if (!expanded || !row) return;
    // Follow the growing edge only during expansion. Later resizes and user
    // scrolling must not pull the reader back to this image.
    const reveal = () => {
      row.scrollIntoView({ block: "nearest", behavior: "instant" });
      if (
        row
          .getAnimations({ subtree: true })
          .some(
            (animation) =>
              animation instanceof CSSTransition &&
              (animation.transitionProperty === "width" ||
                animation.transitionProperty === "grid-template-rows"),
          )
      )
        frame = requestAnimationFrame(reveal);
    };
    let frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [expanded]);
  const [editor, setEditor] = useState<"alt" | "resize" | null>(null);
  const [dragWidth, setDragWidth] = useState<number>();
  const [state, setState] = useState<
    "loading" | "ready" | "offline" | "unavailable"
  >("loading");
  const failed = state === "offline" || state === "unavailable";
  useEffect(() => {
    if (!failed) return;
    const retry = () => setState("loading");
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);
  const [description, setDescription] = useState(alt);
  const [size, setSize] = useState(width);
  function startEdit(mode: "alt" | "resize") {
    setDescription(alt);
    setSize(width);
    setEditor(mode);
  }
  function collapse() {
    setExpanded(false);
    preview.current?.focus({ preventScroll: true });
  }
  function save(text: string, mode: string) {
    edit?.(imageMarkdown(name, text, mode, w, h));
  }
  return (
    <div
      ref={container}
      data-image-expanded={expanded}
      className="group/image relative my-2 scroll-mb-4"
      onKeyDown={(e) => {
        if (
          expanded &&
          e.key === "Escape" &&
          !editor &&
          e.target instanceof Node &&
          e.currentTarget.contains(e.target)
        ) {
          e.stopPropagation();
          collapse();
        }
      }}
    >
      <div
        className={cn(
          "@container relative max-w-full",
          dragWidth === undefined &&
            !failed && ["motion-safe:transition-[width]", expansion],
        )}
        style={{
          width:
            expanded || failed
              ? "100%"
              : dragWidth !== undefined
                ? `${dragWidth}%`
                : thumbnail
                  ? "96px"
                  : display,
        }}
      >
        <Button
          ref={preview}
          variant="ghost"
          className="block h-auto w-full cursor-zoom-in overflow-hidden rounded-[min(5cqi,var(--radius-xl))] border-0 p-0 text-start whitespace-normal aria-busy:bg-muted aria-expanded:cursor-zoom-out"
          aria-busy={state === "loading"}
          aria-expanded={expanded}
          aria-label={`${failed ? "Retry image" : expanded ? "Collapse image" : "View image"}${alt ? `: ${alt}` : ""}`}
          onClick={() => {
            if (failed) {
              setState("loading");
              return;
            }
            setExpanded(!expanded);
          }}
        >
          {failed ? (
            <span className="block min-h-11 rounded-xl bg-muted p-3 pe-12 text-sm wrap-anywhere text-muted-foreground">
              {state === "offline"
                ? "Offline. Reconnect to load this image."
                : "Image unavailable."}{" "}
              {alt} <span className="underline">Retry</span>
            </span>
          ) : (
            <img
              src={src}
              loading="lazy"
              decoding="async"
              draggable={false}
              alt={alt}
              width={w}
              height={h}
              className="max-h-[75dvh] w-full object-contain"
              style={{
                minHeight: !w && state === "loading" ? 64 : undefined,
                opacity: state === "loading" ? 0 : 1,
              }}
              onLoad={() => setState("ready")}
              onError={() =>
                setState(navigator.onLine ? "unavailable" : "offline")
              }
            />
          )}
        </Button>
        {edit && !expanded && !failed && (
          <div
            aria-hidden="true"
            className="absolute -inset-e-2 top-1/2 grid h-3/4 max-h-24 w-5 -translate-y-1/2 cursor-ew-resize touch-none place-items-center opacity-0 transition-opacity duration-100 group-hover/image:opacity-100 active:opacity-100 pointer-coarse:hidden"
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const row = container.current;
              if (!row) return;
              const bounds = row.getBoundingClientRect();
              const pixels = row.matches(":dir(rtl)")
                ? bounds.right - e.clientX
                : e.clientX - bounds.left;
              const percent = Math.round((pixels / bounds.width) * 20) * 5;
              setDragWidth(Math.max(10, Math.min(100, percent)));
            }}
            onPointerUp={(e) => {
              if (
                e.currentTarget.hasPointerCapture(e.pointerId) &&
                dragWidth !== undefined
              )
                save(alt, `${dragWidth}%`);
            }}
            onLostPointerCapture={() => setDragWidth(undefined)}
          >
            <span className="h-2/3 max-h-10 w-1.5 rounded-full bg-white shadow ring-1 ring-black/20" />
          </div>
        )}
        {dragWidth !== undefined && (
          <output className="pointer-events-none absolute inset-s-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary px-2 py-1 text-xs text-primary-foreground">
            {dragWidth}%
          </output>
        )}
        {edit && !expanded && dragWidth === undefined && (
          <div
            className={
              failed
                ? "absolute inset-e-1 top-1"
                : "absolute inset-e-3 top-1 hidden opacity-0 transition-opacity duration-100 group-focus-within/image:opacity-100 group-hover/image:opacity-100 has-aria-expanded:opacity-100 pointer-fine:block"
            }
          >
            {options()}
          </div>
        )}
      </div>
      <div
        inert={!expanded}
        className={cn(
          "grid motion-safe:transition-[grid-template-rows]",
          expansion,
          expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div
          className={cn(
            "flex min-h-0 flex-wrap items-center justify-end overflow-hidden text-sm transition-[opacity,visibility] duration-[120ms]",
            expanded
              ? "opacity-100 motion-safe:delay-100"
              : "invisible opacity-0",
          )}
        >
          <span className="me-auto text-xs text-muted-foreground">
            Expanded
          </span>
          <a
            className="inline-flex min-h-11 items-center px-2 hover:underline"
            href={`${src}?download`}
            download
          >
            Download original
          </a>
          {edit && options()}
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="Close image"
            onClick={collapse}
          >
            <CloseIcon />
          </Button>
        </div>
      </div>
      {editor && edit && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(null);
          }}
        >
          <DialogContent appearance="spacious" finalFocus={preview}>
            <DialogTitle>
              {editor === "alt" ? "Edit alt text" : "Resize image"}
            </DialogTitle>
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                save(description, editor === "alt" ? display : `${size}%`);
                setEditor(null);
                if (editor === "resize") collapse();
              }}
            >
              {editor === "alt" ? (
                <label className="grid gap-2 text-sm font-medium">
                  Alt text
                  <Input
                    maxLength={300}
                    placeholder="Describe this image"
                    value={description}
                    onChange={(e) =>
                      setDescription(e.target.value.replace(/[[\]]/g, ""))
                    }
                  />
                </label>
              ) : (
                <label className="grid gap-2 text-sm font-medium">
                  Outline width · {size}%
                  <input
                    className="h-9 accent-primary"
                    type="range"
                    min="10"
                    max="100"
                    step="5"
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                  />
                </label>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setEditor(null)}
                >
                  Cancel
                </Button>
                <Button type="submit">Done</Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
  function options() {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Image options"
          render={
            <Button
              variant={expanded ? "ghost" : "outline"}
              size="icon"
              className={expanded ? "size-11" : "size-8 shadow-sm"}
            />
          }
        >
          <MoreIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent appearance="touch" align="end" className="w-44">
          <DropdownMenuItem
            onClick={() => {
              save(alt, thumbnail ? "60%" : "thumbnail");
              collapse();
            }}
          >
            {thumbnail ? "Show inline" : "Show thumbnail"}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => startEdit("alt")}>
            Edit alt text
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => startEdit("resize")}>
            Resize
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => edit?.("")}>
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
}

const image = new RegExp(`^${IMAGE_PATTERN}$`, "u");
function visibleImages(text: string) {
  if (!text.includes("](images/") || embedded) return [];
  // Typing shifts token offsets. Only repeated references to the same file need a tie-breaker.
  const occurrences = new Map<string, number>();
  // The editor's token precedence shields examples in code and hidden spoilers.
  return Array.from(inlineTokenMatches(text)).flatMap((token) => {
    const match = image.exec(token[0]);
    if (!match) return [];
    const name = match[2]!;
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    return [{ match, start: token.index!, key: `${name}-${occurrence}` }];
  });
}

export function imagePreviewText(text: string) {
  for (const { match, start } of visibleImages(text).reverse()) {
    text =
      text.slice(0, start) +
      (match[1] || "Image") +
      text.slice(start + match[0].length);
  }
  return text;
}

export function ImageThumbnails({
  text,
  compact = false,
}: {
  text: string;
  compact?: boolean;
}) {
  const matches = visibleImages(text);
  if (!matches.length) return null;
  return (
    <div className={compact ? "shrink-0" : "mt-2 flex flex-wrap gap-2"}>
      {matches.slice(0, compact ? 1 : undefined).map(({ match, key }) => (
        <img
          key={key}
          src={`/api/images/${match[2]}`}
          loading="lazy"
          alt={compact ? "" : match[1]}
          className={
            compact
              ? "size-8 rounded-md object-cover"
              : "size-14 rounded-lg object-cover"
          }
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
      ))}
    </div>
  );
}

const render: SlotSpec["render"] = (node, getCtx) => {
  const images = visibleImages(node.text);
  return (
    <>
      {images.map(({ match, start, key }) => {
        return (
          <ImagePreview
            key={key}
            match={match}
            nodeId={node.id}
            onEdit={(replacement) => {
              const ctx = getCtx();
              const text = ctx.tree.byId.get(node.id)?.text;
              if (
                !text?.startsWith(match[0], start) ||
                replacement === match[0] ||
                isNodeLocked(ctx.tree, node.id)
              )
                return;
              const next =
                text.slice(0, start) +
                replacement +
                text.slice(start + match[0].length);
              ctx.mutations.onTextChange(node.id, next);
              if (!replacement)
                toast(
                  "Image removed. Recover it in Settings → Data for 30 days.",
                  {
                    action: {
                      label: "Undo",
                      onClick: () => {
                        const tree = getTreeIndex();
                        if (
                          tree.byId.get(node.id)?.text !== next ||
                          isNodeLocked(tree, node.id)
                        ) {
                          toast(
                            "The bullet changed. Restore the image in Settings → Data.",
                          );
                          return;
                        }
                        ctx.mutations.onTextChange(node.id, text);
                      },
                    },
                  },
                );
            }}
          />
        );
      })}
      <ImageUploads scope={node.id} getCtx={getCtx} />
    </>
  );
};

export default definePlugin({
  id: "images",
  tokens: [
    {
      id: "image",
      pattern: IMAGE_PATTERN,
      precedence: 0,
      folds: true,
      render: (token) => ({
        tag: "span",
        attrs: {
          class:
            "image-token mx-1 rounded bg-muted px-1.5 text-sm text-muted-foreground",
          contenteditable: "false",
          "data-src": token,
          "data-src-len": token.length,
        },
        children: ["Image"],
      }),
    },
  ],
  commands: [
    {
      id: "image",
      label: "Image",
      description: "Add an image up to 10 MB",
      keywords: ["image", "photo", "upload", "picture"],
      icon: ImageIcon,
      available: (node, ctx) =>
        !!firstUserId &&
        !node.locked &&
        node.kind !== "embed" &&
        !isNodeLocked(ctx?.tree ?? getTreeIndex(), node.id),
      run: (id, ctx, rowKey) => {
        const target = imageTarget(id, ctx, rowKey);
        if (!target.current()) return;
        const input = document.createElement("input");
        input.type = "file";
        input.accept = imageAccept;
        input.multiple = true;
        input.onchange = () =>
          attachImages(target, ctx, Array.from(input.files ?? []));
        input.click();
      },
    },
  ],
  slots: [
    { id: "images:row", position: "row:body", render },
    { id: "images:title", position: "title:body", render },
  ],
});
