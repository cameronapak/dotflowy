import { type ComponentProps, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import { hasNativeHost, nativeHost, NativeView } from "@/host/native";
import {
  AttachmentIcon,
  CloseIcon,
  ImageIcon,
  MoreIcon,
  TrashIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import { runHistoryRestoreE } from "../../components/history-restore";
import { visibleAttachments } from "../../data/attachment-references";
import { textUndoGuard } from "../../data/history";
import { FILE_PATTERN, IMAGE_PATTERN, imageMarkdown } from "../../data/images";
import { firstUserId } from "../../data/outline-api";
import { isNodeLocked } from "../../data/tree";
import { getTreeIndex, useIsLocked } from "../../data/tree-store";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuTrigger,
} from "../kit";
import { definePlugin, type SlotSpec, type PluginContext } from "../types";
import { FileRow } from "./file-row";
import { pickFiles, UploadRow, useUploads } from "./upload";

const expansion =
  "motion-safe:duration-[220ms] motion-safe:ease-[cubic-bezier(0.77,0,0.175,1)]";

declare module "@/host/native" {
  interface NativeViews {
    imagePreview: {
      name: string;
      alt: string;
      thumbnail: boolean;
      expanded: boolean;
      editable: boolean;
      editor: "alt" | "resize" | null;
      description: string;
      size: string;
      share: () => void;
      toggleThumbnail: () => void;
      remove: () => void;
      startEdit: (mode: "alt" | "resize") => void;
      setDescription: (value: string) => void;
      setSize: (value: string) => void;
      submit: () => void;
      closeEditor: () => void;
      collapse: () => void;
    };
  }
}

function AttachmentImage(props: ComponentProps<"img">) {
  const host = nativeHost();
  return host ? <host.Image {...props} /> : <img {...props} />;
}

function ImageOptions({
  label,
  overlay,
  onRemove,
  children,
}: {
  label: string;
  overlay?: boolean;
  onRemove: () => void;
  children?: React.ReactNode;
}) {
  return (
    <ResponsiveMenu title={label}>
      <ResponsiveMenuTrigger
        aria-label={`Options for ${label}`}
        render={
          <Button
            variant={overlay ? "outline" : "ghost"}
            size="icon"
            className={
              overlay ? "size-8 shadow-sm pointer-coarse:size-11" : "size-11"
            }
          />
        }
      >
        <MoreIcon />
      </ResponsiveMenuTrigger>
      <ResponsiveMenuContent appearance="touch" align="end" className="w-44">
        {children}
        <ResponsiveMenuItem variant="destructive" onAfterClose={onRemove}>
          <TrashIcon />
          Remove
        </ResponsiveMenuItem>
      </ResponsiveMenuContent>
    </ResponsiveMenu>
  );
}

function DraftImage({
  name,
  label,
  onRemove,
}: {
  name: string;
  label: string;
  onRemove: (row: HTMLElement) => boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  return (
    <div ref={row} className="mt-2 flex items-center gap-2">
      {failed ? (
        <span className="rounded-lg bg-muted p-3 text-sm wrap-anywhere text-muted-foreground">
          {label} · Preview unavailable
        </span>
      ) : (
        <AttachmentImage
          src={`/api/images/${name}`}
          loading="lazy"
          alt={label}
          className="size-14 rounded-lg object-cover"
          onError={() => setFailed(true)}
        />
      )}
      <ImageOptions
        label={label}
        onRemove={() => row.current && onRemove(row.current)}
      />
    </div>
  );
}

function ImagePreview({
  match,
  label,
  nodeId,
  onEdit,
  onRemove,
}: {
  match: RegExpMatchArray;
  label: string;
  nodeId: string;
  onEdit: (replacement: string) => void;
  onRemove: (row: HTMLElement) => boolean;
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
    if (!expanded || !row || hasNativeHost()) return;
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
  function toggleThumbnail() {
    save(alt, thumbnail ? "60%" : "thumbnail");
    collapse();
  }
  function removeImage() {
    if (container.current) onRemove(container.current);
  }
  function share() {
    const host = nativeHost();
    if (!host) return;
    void (async () => {
      try {
        const response = await fetch(`${src}?download`);
        if (!response.ok) throw new Error("Could not share image.");
        const href = URL.createObjectURL(await response.blob());
        try {
          await host.saveFile({ href, name });
        } finally {
          URL.revokeObjectURL(href);
        }
      } catch {
        toast.error("Could not share image.");
      }
    })();
  }
  function submitEditor() {
    save(description, editor === "alt" ? display : `${size}%`);
    setEditor(null);
    if (editor === "resize") collapse();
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
      <NativeView
        name="imagePreview"
        model={{
          name,
          alt,
          thumbnail,
          expanded,
          editable: !!edit,
          editor,
          description,
          size,
          share,
          toggleThumbnail,
          remove: removeImage,
          startEdit,
          setDescription,
          setSize,
          submit: submitEditor,
          closeEditor: () => setEditor(null),
          collapse,
        }}
      />
      <div
        className={cn(
          "@container relative max-w-full",
          dragWidth === undefined &&
            !failed && ["motion-safe:transition-[width]", expansion],
        )}
        style={{
          width:
            (expanded && !hasNativeHost()) || failed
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
          aria-label={`${failed ? "Retry" : expanded ? "Collapse" : "View"} ${alt ? `image: ${alt}` : label.toLowerCase()}`}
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
              {label} <span className="underline">Retry</span>
            </span>
          ) : (
            <AttachmentImage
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
        data-native-image-controls={hasNativeHost() ? "" : undefined}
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
            Download image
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
      {hasNativeHost()
        ? expanded &&
          createPortal(
            <div
              aria-hidden="true"
              className="fixed inset-0 touch-none bg-background"
              style={{ zIndex: 100 }}
            >
              <AttachmentImage
                src={src}
                alt={alt || label}
                draggable={false}
                className="size-full object-contain"
                style={{
                  transform:
                    editor === "resize"
                      ? `scale(${Number(size) / 100})`
                      : undefined,
                }}
              />
            </div>,
            document.body,
          )
        : editor &&
          edit && (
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
                    submitEditor();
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
      <ImageOptions label={label} overlay={!expanded} onRemove={removeImage}>
        <ResponsiveMenuItem onAfterClose={toggleThumbnail}>
          {thumbnail ? "Show inline" : "Show thumbnail"}
        </ResponsiveMenuItem>
        <ResponsiveMenuItem onAfterClose={() => startEdit("alt")}>
          Edit alt text
        </ResponsiveMenuItem>
        <ResponsiveMenuItem onAfterClose={() => startEdit("resize")}>
          Resize
        </ResponsiveMenuItem>
      </ImageOptions>
    );
  }
}

export function imagePreviewText(text: string) {
  const parts: string[] = [];
  let cursor = 0;
  for (const { match, start } of visibleAttachments(text)) {
    parts.push(text.slice(cursor, start).trim(), match[1] || "Image");
    cursor = start + match[0].length;
  }
  parts.push(text.slice(cursor).trim());
  return parts.filter(Boolean).join(" · ");
}

export function ImageThumbnails({
  text,
  compact = false,
}: {
  text: string;
  compact?: boolean;
}) {
  const matches = visibleAttachments(text).filter(({ match }) =>
    match[0].startsWith("!"),
  );
  if (!matches.length) return null;
  return (
    <div className={compact ? "shrink-0" : "mt-2 flex flex-wrap gap-2"}>
      {matches.slice(0, compact ? 1 : undefined).map(({ match, key }) => (
        <AttachmentImage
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

function removalTarget(row: HTMLElement, draft: boolean) {
  const parent = row.parentElement;
  if (draft) return parent?.querySelector<HTMLElement>("[data-history-key]");
  const rows = Array.from(
    parent?.querySelectorAll<HTMLElement>(
      ":scope > :is([data-file-row], [data-image-expanded])",
    ) ?? [],
  );
  const index = rows.indexOf(row);
  const neighbor = rows[index + 1] ?? rows[index - 1];
  return (
    neighbor?.querySelector<HTMLElement>("button, input") ??
    parent
      ?.closest(".row-body")
      ?.querySelector<HTMLElement>("[data-history-key]") ??
    parent
      ?.closest("[data-title-body]")
      ?.previousElementSibling?.querySelector<HTMLElement>("[data-history-key]")
  );
}

export function Attachments({
  node,
  getCtx,
  draftScope,
}: {
  node: Parameters<SlotSpec["render"]>[0];
  getCtx: () => PluginContext;
  draftScope?: string;
}) {
  const images = visibleAttachments(node.text);
  const uploads = useUploads(draftScope ?? node.id, images);
  const locked = useIsLocked(node.id);
  const pending = uploads?.slice() ?? [];
  function waiting(before?: string) {
    const rows = [];
    while (pending.length && (!before || pending[0]?.before === before)) {
      const upload = pending.shift()!;
      rows.push(<UploadRow key={upload.item.uploadId} {...upload} />);
    }
    return rows;
  }
  function write(ctx: PluginContext, next: string, onRollback?: () => void) {
    if (ctx.draftScope !== draftScope || next === node.text) return false;
    if (ctx.editDraft) {
      let applied = false;
      return (
        ctx.editDraft((text) => {
          applied = text === node.text;
          return applied ? next : text;
        }, onRollback) && applied
      );
    }
    const tree = getTreeIndex();
    const live = tree.byId.get(node.id);
    if (
      !live ||
      live.createdAt !== node.createdAt ||
      live.mirrorOf ||
      live.text !== node.text ||
      isNodeLocked(tree, node.id)
    )
      return false;
    ctx.mutations.onTextChange(node.id, next, onRollback);
    return true;
  }
  let imageNumber = 0;
  return (
    <>
      {images.flatMap(({ match, start, key }) => {
        const name = match[2]!;
        const rows = waiting(name);
        const image = match[0].startsWith("!");
        const label = image
          ? `Image ${++imageNumber}${match[1] ? `: ${match[1]}` : ""}`
          : match[1]!;
        const replace = (replacement: string) =>
          node.text.slice(0, start) +
          replacement +
          node.text.slice(start + match[0].length);
        function edit(replacement: string, onRollback?: () => void) {
          return write(getCtx(), replace(replacement), onRollback);
        }
        function remove(row: HTMLElement) {
          const ctx = getCtx();
          const next = replace("");
          const target = removalTarget(row, !!draftScope);
          if (!write(ctx, next)) return false;
          requestAnimationFrame(() => {
            if (document.activeElement === document.body)
              target?.focus({ preventScroll: true });
          });
          const guard = textUndoGuard(node.id, node.text, next, draftScope);
          const id = "attachment-removed";
          const recent = toast.getToasts().some((item) => item.id === id);
          const subject = recent ? label : image ? "Image" : "File";
          const message =
            image && !draftScope
              ? "Image removed. Recover it in Settings → Data for 30 days."
              : `${subject} removed.`;
          toast(message, {
            id,
            action: {
              label: "Undo",
              onClick: () => {
                if (draftScope) {
                  if (getCtx().draftScope !== draftScope) return;
                  ctx.undoDraft?.(guard);
                  target?.focus({ preventScroll: true });
                } else {
                  ctx.run(
                    runHistoryRestoreE(
                      "undo",
                      node.id,
                      () => {},
                      undefined,
                      guard,
                    ),
                  );
                }
              },
            },
          });
          return true;
        }
        if (!image)
          return [
            ...rows,
            <FileRow
              key={key}
              name={name}
              label={label}
              size={Number(match[3])}
              locked={locked}
              onEdit={edit}
              onRemove={remove}
            />,
          ];
        if (draftScope)
          return [
            ...rows,
            <DraftImage
              key={key}
              name={name}
              label={label}
              onRemove={remove}
            />,
          ];
        return [
          ...rows,
          <ImagePreview
            key={key}
            match={match}
            label={label}
            nodeId={node.id}
            onEdit={edit}
            onRemove={remove}
          />,
        ];
      })}
      {waiting()}
    </>
  );
}
const render: SlotSpec["render"] = (node, getCtx) => (
  <Attachments node={node} getCtx={getCtx} />
);

export default definePlugin({
  id: "images",
  tokens: [
    {
      id: "file",
      pattern: FILE_PATTERN,
      precedence: -1,
      folds: false,
      render: (token) => token,
    },
    {
      id: "image",
      pattern: IMAGE_PATTERN,
      precedence: 0,
      folds: false,
      render: (token) => token,
    },
  ],
  commands: [
    {
      id: "file",
      label: "Attach file",
      description: "Choose documents, media or images",
      keywords: ["file", "attachment", "pdf", "document", "upload"],
      icon: AttachmentIcon,
      available: (node, ctx) =>
        !!firstUserId &&
        !node.locked &&
        node.kind !== "embed" &&
        !isNodeLocked(ctx?.tree ?? getTreeIndex(), node.id),
      run: (id, ctx, rowKey) => pickFiles(id, ctx, rowKey),
    },
    {
      id: "image",
      label: "Image",
      description: "Add a JPEG, PNG, WebP or GIF",
      keywords: ["image", "photo", "upload", "picture"],
      icon: ImageIcon,
      available: (node, ctx) =>
        !!firstUserId &&
        !node.locked &&
        node.kind !== "embed" &&
        !isNodeLocked(ctx?.tree ?? getTreeIndex(), node.id),
      run: (id, ctx, rowKey) => pickFiles(id, ctx, rowKey, true),
    },
  ],
  slots: [
    { id: "images:row", position: "row:body", render },
    { id: "images:title", position: "title:body", render },
  ],
});
