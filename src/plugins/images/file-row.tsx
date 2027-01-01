import Pdf01Icon from "@hugeicons/core-free-icons/Pdf01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useLayoutEffect, useRef, useState } from "react";

import { hasNativeHost, NativeView } from "@/host/native";
import {
  CheckIcon,
  CloseIcon,
  DownloadIcon,
  FileIcon,
  MoreIcon,
  PencilIcon,
  TrashIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import { cleanFileName, fileMarkdown } from "../../data/images";
import {
  ActionButton,
  Button,
  Input,
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuSeparator,
  ResponsiveMenuTrigger,
} from "../kit";
import { DownloadError, FileViewer, useDownload } from "./file-viewer";
import { amount } from "./settings";

// Only the active editor is shared. Each mounted reference keeps its own draft,
// including when the same storage object occurs twice in the outline.
let suspendEditor: (() => void) | undefined;

declare module "@/host/native" {
  interface NativeViews {
    fileRowMenu: {
      filename: string;
      locked: boolean;
      download: {
        progress: string | null;
        start: () => void;
        cancel: () => void;
      };
      showTrigger: boolean;
      setMenuButton: (button: HTMLButtonElement | null) => void;
      startRename: () => void;
      remove: () => void;
    };
    fileRowRename: {
      editing: boolean;
      locked: boolean;
      value: string;
      detail: string;
      error: string | undefined;
      change: (value: string) => void;
      save: () => void;
      close: () => void;
    };
  }
}

function FileName({ label }: { label: string }) {
  const target = useRef<HTMLSpanElement>(null);
  const native = hasNativeHost();
  useLayoutEffect(() => {
    const el = target.current;
    if (!el || native) return;
    const chars = Array.from(label);
    // A line clamp alone hides the distinguishing suffix on narrow bullets.
    function fit(node: HTMLElement) {
      node.textContent = label;
      if (node.scrollHeight <= node.clientHeight) return;
      let low = 0;
      let high = chars.length;
      const shortened = (count: number) => {
        const tail = Math.min(count, Math.max(12, Math.ceil(count / 2)));
        return (
          chars.slice(0, count - tail).join("") +
          "…" +
          chars.slice(chars.length - tail).join("")
        );
      };
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        node.textContent = shortened(mid);
        if (node.scrollHeight > node.clientHeight) high = mid;
        else low = mid;
      }
      node.textContent = shortened(low);
    }
    fit(el);
    let width = el.clientWidth;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width && el.clientHeight === height) return;
      width = el.clientWidth;
      fit(el);
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [label, native]);
  return (
    <span
      ref={target}
      dir="auto"
      className={cn(
        "block min-w-0 text-(length:--reading-font-size) leading-(--reading-line-box) wrap-anywhere whitespace-normal @sm:flex-1",
        !native && "max-h-[2lh] overflow-hidden",
      )}
    >
      {native ? label : null}
    </span>
  );
}

const iconSize = "max-md:size-11 pointer-coarse:size-11";

export function FileRow({
  name,
  label,
  size,
  locked,
  onEdit,
  onRemove,
}: {
  name: string;
  label: string;
  size: number;
  locked: boolean;
  onEdit: (replacement: string, onRollback?: () => void) => boolean;
  onRemove: (row: HTMLElement) => boolean;
}) {
  // A manually edited Markdown label must not change the downloaded file type.
  const suffix = name.slice(name.lastIndexOf("."));
  const pdf = suffix === ".pdf";
  const clean = cleanFileName(label);
  const filename = clean.toLowerCase().endsWith(suffix)
    ? clean
    : cleanFileName(`${clean}${suffix}`);
  const base = filename.slice(0, -suffix.length);
  const extension = filename.slice(-suffix.length);
  // Avoid hidden files and Windows device names, including names with extra suffixes.
  const unsafe =
    /^(?:\.|(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\.)/i.test(filename);
  const download = useDownload(name, unsafe ? `_${filename}` : filename);
  const [viewing, setViewing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const row = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);

  useLayoutEffect(() => {
    if (!editing || locked) return;
    revision.current++;
    suspendEditor?.();
    const suspend = () => setEditing(false);
    suspendEditor = suspend;
    if (!hasNativeHost()) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
    return () => {
      if (suspendEditor === suspend) suspendEditor = undefined;
    };
  }, [editing, locked]);

  function changeDraft(value: string) {
    setDraft(value);
    setError(undefined);
  }

  function finish() {
    setEditing(false);
    setDraft(undefined);
    setError(undefined);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        menu.current?.focus({ preventScroll: true });
    });
  }

  function save() {
    const text = (draft ?? base).trim();
    const next = text + extension;
    const saved = revision.current;
    function restoreDraft() {
      if (saved !== revision.current) return;
      setDraft(text);
      setError("Couldn’t save name.");
    }
    if (!text) setError("Enter a file name.");
    else if (cleanFileName(next) !== next)
      setError("Choose a shorter name without special characters.");
    else if (
      next !== filename &&
      !onEdit(fileMarkdown(name, next, size), restoreDraft)
    )
      setError("Couldn’t save name.");
    else return finish();
    if (!hasNativeHost()) input.current?.focus();
  }

  function remove() {
    if (row.current && !onRemove(row.current))
      setError("Couldn’t remove file.");
  }

  const icon = (
    <span className="grid h-(--reading-line-box) w-4 shrink-0 place-items-center text-muted-foreground">
      {pdf ? (
        <HugeiconsIcon icon={Pdf01Icon} size={16} aria-hidden />
      ) : (
        <>
          <FileIcon className="size-4 group-focus-within/file:hidden group-hover/file:hidden pointer-coarse:hidden" />
          <DownloadIcon className="hidden size-4 group-focus-within/file:block group-hover/file:block pointer-coarse:block" />
        </>
      )}
    </span>
  );
  return (
    <div
      ref={row}
      data-file-row={name}
      className="@container w-full min-w-0 text-sm font-normal text-foreground"
    >
      <NativeView
        name="fileRowRename"
        model={{
          editing,
          locked,
          value: draft ?? base,
          detail: extension,
          error,
          change: changeDraft,
          save,
          close: finish,
        }}
      />
      {editing && !locked ? (
        <div className="flex min-h-9 flex-wrap items-center justify-end rounded-xl bg-muted/60">
          <div className="flex min-w-0 basis-full items-center @min-[18rem]:flex-1">
            <span className="me-2 hidden @sm:block">{icon}</span>
            <Input
              ref={input}
              aria-label="File name"
              aria-invalid={!!error}
              enterKeyHint="done"
              className="flex-1 bg-background max-md:h-11 pointer-coarse:h-11 pointer-coarse:text-base"
              value={draft ?? base}
              onChange={(event) => changeDraft(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  if (event.key === "Enter") save();
                  else finish();
                }
              }}
            />
            <span className="ps-1 text-xs text-muted-foreground">
              {extension}
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon-lg"
            className={iconSize}
            aria-label="Save name"
            onClick={save}
          >
            <CheckIcon className="text-primary-ink" />
          </Button>
          <Button
            variant="ghost"
            size="icon-lg"
            className={iconSize}
            aria-label="Cancel rename"
            onClick={finish}
          >
            <CloseIcon />
          </Button>
        </div>
      ) : (
        <div
          data-lab-file={hasNativeHost() ? "" : undefined}
          className="group/file flex min-h-9 items-center rounded-xl focus-within:bg-muted/60 hover:bg-muted/60"
        >
          <ActionButton
            ref={open}
            aria-label={`${pdf ? "Preview" : "Download"} ${filename}`}
            title={filename}
            className="grid min-h-11 min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] content-center items-start gap-2 rounded-lg py-1 text-start outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring md:min-h-9 pointer-coarse:min-h-11"
            onClick={() => (pdf ? setViewing(true) : download.start())}
          >
            {icon}
            <span className="flex min-w-0 flex-1 flex-col @sm:flex-row @sm:items-center @sm:gap-2">
              <FileName label={filename} />
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums @sm:min-w-16 @sm:text-end">
                {download.progress ?? amount(size)}
              </span>
            </span>
          </ActionButton>
          {locked && download.progress && (
            <Button
              variant="ghost"
              size="icon-lg"
              className={iconSize}
              aria-label="Cancel download"
              onClick={download.cancel}
            >
              <CloseIcon />
            </Button>
          )}
          <NativeView
            name="fileRowMenu"
            model={{
              filename,
              locked,
              download,
              showTrigger: !(locked && download.progress),
              setMenuButton: (button) => {
                menu.current = button;
              },
              startRename: () => setEditing(true),
              remove,
            }}
          />
          {!hasNativeHost() && !(locked && download.progress) && (
            <ResponsiveMenu title={filename}>
              <ResponsiveMenuTrigger
                ref={menu}
                aria-label={`File actions for ${filename}`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    appearance="muted"
                    className={cn(
                      iconSize,
                      "group-focus-within/file:opacity-100 group-hover/file:opacity-100 aria-expanded:opacity-100 md:pointer-fine:[@media(hover:hover)]:opacity-0",
                    )}
                  />
                }
              >
                <MoreIcon />
              </ResponsiveMenuTrigger>
              <ResponsiveMenuContent
                align="end"
                appearance="touch"
                className="w-72"
              >
                <div className="px-3 py-2 text-xs wrap-anywhere text-muted-foreground">
                  {filename}
                </div>
                <ResponsiveMenuSeparator />
                <ResponsiveMenuItem
                  onClick={download.progress ? download.cancel : download.start}
                >
                  {download.progress ? <CloseIcon /> : <DownloadIcon />}
                  {download.progress ? "Cancel download" : "Download"}
                </ResponsiveMenuItem>
                {!locked && (
                  <ResponsiveMenuItem onAfterClose={() => setEditing(true)}>
                    <PencilIcon />
                    Rename
                  </ResponsiveMenuItem>
                )}
                {!locked && (
                  <ResponsiveMenuItem
                    variant="destructive"
                    onAfterClose={remove}
                  >
                    <TrashIcon />
                    Remove
                  </ResponsiveMenuItem>
                )}
              </ResponsiveMenuContent>
            </ResponsiveMenu>
          )}
        </div>
      )}
      {!locked && !editing && draft !== undefined && draft !== base && (
        <div className="flex items-center justify-between ps-6 text-xs text-muted-foreground">
          Unsaved name
          <Button
            variant="ghost"
            size="sm"
            className="max-md:min-h-11 pointer-coarse:min-h-11"
            onClick={() => setEditing(true)}
          >
            Resume rename
          </Button>
        </div>
      )}
      {error && !locked && (
        <div role="alert" className="ps-6 text-xs text-muted-foreground">
          {error}
        </div>
      )}
      {download.failed && !viewing && (
        <div className="ps-6">
          <DownloadError
            download={download}
            focusTarget={editing && !locked ? input : open}
          />
        </div>
      )}
      {viewing && (
        <FileViewer
          name={name}
          label={filename}
          download={download}
          invoker={open}
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}
