import { useRef, useState } from "react";

import { CloseIcon, ImageIcon, MoreIcon } from "@/lib/icons";

import { IMAGE_PATTERN } from "../../data/images";
import { firstUserId } from "../../data/outline-api";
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
import { attachImages } from "./upload";

function ImagePreview({
  match,
  edit,
}: {
  match: RegExpMatchArray;
  edit?: (replacement: string) => void;
}) {
  const [, alt = "", name, width = "60"] = match;
  const src = `/api/images/${name}`;
  const container = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [editor, setEditor] = useState<"alt" | "resize" | null>(null);
  const [dragWidth, setDragWidth] = useState<number>();
  const [failed, setFailed] = useState(false);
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
  function save(text: string, percent: string) {
    edit?.(
      `![${text}](images/${name}${percent === "60" ? "" : ` "${percent}%"`})`,
    );
  }
  return (
    <div
      ref={container}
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
        className="relative"
        style={{ width: `${expanded || failed ? 100 : (dragWidth ?? width)}%` }}
      >
        <Button
          ref={preview}
          variant="ghost"
          className="block h-auto w-full cursor-zoom-in overflow-hidden rounded-xl border-0 p-0 text-start aria-expanded:cursor-zoom-out"
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse image" : "View image"}${alt ? `: ${alt}` : ""}`}
          onClick={() => {
            if (failed) setFailed(false);
            setExpanded(!expanded);
            if (!expanded)
              requestAnimationFrame(() =>
                container.current?.scrollIntoView({ block: "nearest" }),
              );
          }}
        >
          {failed ? (
            <span className="text-sm text-muted-foreground">
              Image unavailable{alt && `: ${alt}`}
            </span>
          ) : (
            <img
              src={src}
              loading="lazy"
              decoding="async"
              draggable={false}
              alt={alt}
              className="w-full object-contain"
              onError={() => setFailed(true)}
            />
          )}
        </Button>
        {edit && !expanded && !failed && (
          <div
            aria-hidden="true"
            className="absolute -inset-e-2 top-1/2 grid h-3/4 max-h-24 w-5 -translate-y-1/2 cursor-ew-resize touch-none place-items-center opacity-0 group-hover/image:opacity-100 active:opacity-100 pointer-coarse:hidden"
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
                save(alt, String(dragWidth));
            }}
            onLostPointerCapture={() => setDragWidth(undefined)}
          >
            <span className="h-2/3 max-h-10 w-1.5 rounded-full bg-white shadow ring-1 ring-black/20" />
          </div>
        )}
        {edit && !expanded && (
          <div className="absolute inset-e-3 top-1 hidden opacity-0 group-focus-within/image:opacity-100 group-hover/image:opacity-100 has-aria-expanded:opacity-100 pointer-fine:block">
            {options()}
          </div>
        )}
      </div>
      {expanded && (
        <div className="flex flex-wrap items-center justify-end text-sm">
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
      )}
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
                save(description, size);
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
const render: SlotSpec["render"] = (node, getCtx) => {
  if (!node.text.includes("](images/")) return null;
  // The editor's token precedence shields examples in code and hidden spoilers.
  return Array.from(inlineTokenMatches(node.text), (token) => {
    const match = image.exec(token[0]);
    if (!match) return null;
    const start = token.index!;
    return (
      <ImagePreview
        key={`${start}-${match[2]}`}
        match={match}
        edit={
          node.locked
            ? undefined
            : (replacement) => {
                const ctx = getCtx();
                const text = ctx.tree.byId.get(node.id)?.text;
                if (
                  text?.startsWith(match[0], start) &&
                  replacement !== match[0]
                )
                  ctx.mutations.onTextChange(
                    node.id,
                    text.slice(0, start) +
                      replacement +
                      text.slice(start + match[0].length),
                  );
              }
        }
      />
    );
  });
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
      available: (node) =>
        !!firstUserId && !node.locked && node.kind !== "embed",
      run: (id, ctx) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/jpeg,image/png,image/webp,image/gif";
        input.multiple = true;
        input.onchange = () =>
          attachImages(id, ctx, Array.from(input.files ?? []));
        input.click();
      },
    },
  ],
  slots: [
    { id: "images:row", position: "row:body", render },
    { id: "images:title", position: "title:body", render },
  ],
});
