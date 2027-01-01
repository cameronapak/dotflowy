import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import { FREE_STORAGE_BYTES } from "@/data/images";
import { nativeHost } from "@/host/native";
import { MoreIcon } from "@/lib/icons";
import { relativeTime } from "@/lib/relative-time";
import { amount } from "@/plugins/images/settings";
import { Button } from "@/plugins/kit";

import type { Item } from "../surface";

import * as dataPanel from "../data-panels";
import { useChrome, useSurface } from "../panels";
import * as plugin from "../plugin-panels";

function ImagePreview(p: NativeViews["imagePreview"]) {
  const host = nativeHost();
  const tools: Item[] = [
    {
      label: "Share",
      detail: p.alt || (/^[a-f0-9-]{36}[.]/i.test(p.name) ? "" : p.name),
      run: () =>
        void host
          ?.saveFile({ href: `${p.src}?download`, name: p.name })
          .catch(() => toast.error("Could not share image.")),
    },
    ...(p.editable
      ? [
          {
            group: "menu",
            label: p.thumbnail ? "Show inline" : "Show thumbnail",
            run: p.toggleThumbnail,
          },
          {
            group: "menu",
            label: "Edit alt text",
            run: () => p.startEdit("alt"),
          },
          {
            group: "menu",
            label: "Resize",
            run: () => p.startEdit("resize"),
          },
          {
            group: "menu",
            label: "Remove",
            destructive: true,
            run: p.remove,
          },
        ]
      : []),
  ];
  useSurface(
    p.expanded
      ? {
          title: "Image viewer",
          rows: [],
          close: p.collapse,
          tools,
        }
      : null,
    55,
  );
  useSurface(
    p.editor && p.editable
      ? plugin.imageEditor(
          p.editor,
          p.description,
          p.setDescription,
          p.size,
          p.setSize,
          p.submit,
          p.closeEditor,
        )
      : null,
    70,
  );
  // The viewer sheet sits over the whole image, and Resize scales it live.
  return host && p.expanded
    ? createPortal(
        <div
          aria-hidden="true"
          className="fixed inset-0 touch-none bg-background"
          style={{ zIndex: 100 }}
        >
          <host.Image
            src={p.src}
            alt={p.alt || p.label}
            draggable={false}
            className="size-full object-contain"
            style={{
              transform:
                p.editor === "resize"
                  ? `scale(${Number(p.size) / 100})`
                  : undefined,
            }}
          />
        </div>,
        document.body,
      )
    : null;
}

function FileRowMenu({
  filename,
  locked,
  download,
  showTrigger,
  setMenuButton,
  startRename,
  remove,
}: NativeViews["fileRowMenu"]) {
  const [open, setOpen] = useState(false);
  useSurface(
    open
      ? dataPanel.fileMenu(
          filename,
          download,
          locked,
          () => setOpen(false),
          startRename,
          remove,
        )
      : null,
    70,
  );
  if (!showTrigger) return null;
  return (
    <Button
      ref={setMenuButton}
      variant="ghost"
      size="icon-lg"
      appearance="muted"
      className="max-md:size-11 pointer-coarse:size-11"
      aria-label={"File actions for " + filename}
      aria-expanded={open}
      onClick={() => setOpen(true)}
    >
      <MoreIcon />
    </Button>
  );
}

function FileRowRename(p: NativeViews["fileRowRename"]) {
  useSurface(
    p.editing && !p.locked
      ? dataPanel.rename(p.value, p.detail, p.error, p.change, p.save, p.close)
      : null,
    70,
  );
  return null;
}

function FileViewer(p: NativeViews["fileViewer"]) {
  useSurface(
    {
      title: p.label,
      rows: [],
      close: p.close,
      tools: p.download.failed ? [] : [dataPanel.downloadAction(p.download)],
    },
    70,
  );
  return null;
}

function PdfPreview(p: NativeViews["pdfPreview"]) {
  useChrome(p.url ? { preview: { url: p.url, failed: p.failed } } : null);
  return null;
}

function ImageStorage(p: NativeViews["imageStorage"]) {
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [selected, select] = useState<string>();
  useEffect(() => {
    if (!p.open) setPreviews({});
  }, [p.open]);
  useEffect(() => {
    if (
      selected &&
      (!p.open ||
        p.actions[selected] === "done" ||
        !p.usage?.removed.some((file) => file.name === selected))
    )
      select(undefined);
  }, [p.open, selected, p.actions, p.usage]);
  useSurface(
    p.open
      ? dataPanel.storage({
          usage: p.usage,
          notice: p.notice,
          load: p.load,
          actions: p.actions,
          previews,
          selected,
          select,
          warn: p.warn,
          full: p.full,
          free: p.usage?.limit === FREE_STORAGE_BYTES,
          amount,
          relativeTime,
          download: (name: string, filename?: string) =>
            void nativeHost()
              ?.saveFile({
                href: `/api/images/${name}?download`,
                name: filename,
              })
              .catch(() => window.alert("Could not save attachment.")),
          recover: p.recover,
          purge: p.purge,
          refresh: p.refresh,
          close: p.close,
        })
      : null,
    60,
  );
  const Image = nativeHost()?.Image;
  if (!Image || !p.open) return null;
  return (
    <>
      {p.usage?.removed
        .filter((file) => !file.filename)
        .map((file) => (
          <Image
            key={file.name}
            hidden
            alt=""
            crossOrigin="anonymous"
            src={`/api/images/${file.name}`}
            onLoad={(event) => {
              const preview = dataPanel.thumbnail(event.currentTarget);
              if (preview)
                setPreviews((previous) => ({
                  ...previous,
                  [file.name]: preview,
                }));
            }}
          />
        ))}
    </>
  );
}

function AttachmentSheet(p: NativeViews["attachmentSheet"]) {
  useSurface(
    {
      title: "Attach file",
      close: p.close,
      rows: [
        { label: "Image", run: () => p.pick(true) },
        { label: "Choose files", run: () => p.pick(false) },
      ],
    },
    80,
  );
  return null;
}

export const imagesViews = {
  imagePreview: ImagePreview,
  fileRowMenu: FileRowMenu,
  fileRowRename: FileRowRename,
  fileViewer: FileViewer,
  pdfPreview: PdfPreview,
  imageStorage: ImageStorage,
  attachmentSheet: AttachmentSheet,
} satisfies Partial<NativeViewComponents>;
