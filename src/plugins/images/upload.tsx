import type { DragEvent } from "react";

import { Effect, Schema } from "effect";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { hasNativeHost, nativeHost, NativeView } from "@/host/native";
import { CloseIcon, FileIcon, ImageIcon } from "@/lib/icons";

import type { PluginContext } from "../types";

import { openMembership } from "../../components/membership-opener";
import { openSettings } from "../../components/settings-nav";
import { visibleAttachments } from "../../data/attachment-references";
import {
  FILE_ACCEPT,
  FREE_FILE_BYTES,
  PRO_FILE_BYTES,
  IMAGE_BYTES,
  IMAGE_NAME,
  FILE_NAME,
  cleanFileName,
  fileMarkdown,
  imageMarkdown,
  isSupportedFile,
} from "../../data/images";
import { peekMembership } from "../../data/membership";
import { embedded, firstUserId } from "../../data/outline-api";
import { isNodeLocked, trueSourceOf } from "../../data/tree";
import { getTreeIndex, subscribeTree } from "../../data/tree-store";
import { instanceIdForKey } from "../../data/visible-order";
import { Button, MenuSheetContent } from "../kit";
import { compressImage } from "./compress";
import { ImageStorage, amount } from "./settings";

const Upload = Schema.Struct({
  name: Schema.String.check(
    Schema.isPattern(new RegExp(`^(?:${IMAGE_NAME}|${FILE_NAME})$`)),
  ),
  warning: Schema.Boolean,
  width: Schema.optionalKey(Schema.Int),
  height: Schema.optionalKey(Schema.Int),
});
const Refusal = Schema.Struct({
  error: Schema.String,
  storageFull: Schema.optionalKey(Schema.Boolean),
});
const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const isImage = (file: File) => imageTypes.includes(file.type);
export type ImageContext = PluginContext & { canUploadDraft?: () => boolean };
type Target = { scope: string; current: () => boolean };

declare module "@/host/native" {
  interface NativeViews {
    attachmentSheet: {
      pick: (imageOnly: boolean) => void;
      close: () => void;
    };
  }
}

// Capture both the occurrence and its source before opening a picker.
export function imageTarget(
  id: string,
  ctx: ImageContext,
  rowKey?: string,
): Target {
  if (ctx.draftScope)
    return {
      scope: ctx.draftScope,
      current: ctx.canUploadDraft ?? (() => false),
    };
  const instance = rowKey ? instanceIdForKey(rowKey) : id;
  const tree = getTreeIndex();
  const scope = trueSourceOf(tree, id);
  const createdAt = tree.byId.get(scope)?.createdAt;
  return {
    scope,
    current: () => {
      const live = getTreeIndex();
      const node = live.byId.get(scope);
      return (
        !!node &&
        node.createdAt === createdAt &&
        !node.mirrorOf &&
        node.kind !== "embed" &&
        live.byId.has(instance) &&
        trueSourceOf(live, instance) === scope &&
        !isNodeLocked(live, scope)
      );
    },
  };
}

type Failure = {
  error: string;
  kind: "replace" | "retry" | "check" | "auth" | "storage" | "target";
};
type Pending = Target & {
  file: File;
  ctx: PluginContext;
  uploadId: string;
  payload?: Blob;
  successors: Set<string>;
  failure?: Failure;
  progress?: number;
  request?: XMLHttpRequest;
  checking?: boolean;
  attempts: number;
  waiting?: boolean;
  imageOnly: boolean;
  /** Staged by a shared draft: shown in the draft but not uploaded until Done. */
  held?: boolean;
};
// Keep files local. A completed sibling's immutable storage name anchors an
// earlier retry even when text, filenames or the visible row order change.
const queues = new Map<string, Pending[]>();
const listeners = new Map<string, Set<() => void>>();
function subscribe(scope: string, listener: () => void) {
  const group = listeners.get(scope) ?? new Set<() => void>();
  listeners.set(scope, group);
  group.add(listener);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(scope);
  };
}
// A collapsed or virtualized bullet has no mounted row to resume its queue.
function connectionChanged(event?: Event) {
  if (event?.type === "focus" && !pause) return;
  if (navigator.onLine) pause = undefined;
  for (const scope of queues.keys()) {
    publish(scope);
    runUploads(scope);
  }
}
function publish(scope: string, items = queues.get(scope) ?? []) {
  const wasEmpty = !queues.size;
  if (items.length) queues.set(scope, [...items]);
  else queues.delete(scope);
  if (wasEmpty && queues.size) {
    window.addEventListener("focus", connectionChanged);
    window.addEventListener("online", connectionChanged);
    window.addEventListener("offline", connectionChanged);
  } else if (!queues.size) {
    pause = undefined;
    window.removeEventListener("focus", connectionChanged);
    window.removeEventListener("online", connectionChanged);
    window.removeEventListener("offline", connectionChanged);
  }
  listeners.get(scope)?.forEach((notify) => notify());
}
export function hasBlockingUploads(scope: string) {
  return (
    queues.get(scope)?.some((item) => item.failure?.kind !== "replace") ?? false
  );
}

const storageAction = {
  label: "Open storage",
  onClick: () => openSettings("attachment-storage"),
};

function unavailable(scope: string) {
  const tree = getTreeIndex();
  return tree.byId.has(scope) && isNodeLocked(tree, scope)
    ? "This bullet is locked. Unlock it to attach the file."
    : "The destination changed. Choose a bullet and attach the file again.";
}

export function discardUploads(scope: string) {
  const items = queues.get(scope);
  if (!items) return;
  publish(scope, []);
  for (const item of items) item.request?.abort();
}
const contains = (item: Pending) => queues.get(item.scope)?.includes(item);
let pause: Failure | undefined;

// XMLHttpRequest exposes upload progress; fetch only reports response bytes.
const transfer = Effect.fn("Attachments.transfer")(function* (item: Pending) {
  const check = item.checking;
  const result = yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        item.request = xhr;
        xhr.open(
          check ? "GET" : "POST",
          check ? `/api/images?attemptId=${item.uploadId}` : "/api/images",
        );
        xhr.timeout = 60000;
        xhr.responseType = "json";
        xhr.setRequestHeader("x-dotflowy-expected-account", firstUserId ?? "");
        if (!check) {
          xhr.setRequestHeader("x-dotflowy-upload-id", item.uploadId);
          if (!isImage(item.file))
            xhr.setRequestHeader(
              "x-dotflowy-filename",
              encodeURIComponent(cleanFileName(item.file.name)),
            );
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && contains(item)) {
              item.progress = Math.floor((e.loaded / e.total) * 100);
              publish(item.scope);
            }
          };
        }
        xhr.onload = () => resolve({ status: xhr.status, body: xhr.response });
        xhr.onerror =
          xhr.onabort =
          xhr.ontimeout =
            () => reject(new Error("Upload interrupted"));
        signal.addEventListener("abort", () => xhr.abort(), { once: true });
        xhr.send(check ? null : item.payload);
      }),
    catch: () => ({ status: 0, body: null }),
  }).pipe(Effect.catch((e) => Effect.succeed(e)));
  item.request = undefined;
  const { status, body } = result;
  if (status === 200) {
    const parsed = Schema.decodeUnknownResult(Upload)(body);
    if (parsed._tag === "Success") return parsed.success;
  }
  const refusal = Schema.decodeUnknownResult(Refusal)(body);
  const error =
    refusal._tag === "Success"
      ? refusal.success.error
      : "Couldn’t upload file.";
  let failure: Failure;
  if (status === 401 || status === 403 || status === 412)
    failure = {
      kind: "auth",
      error: "Sign in to the original account to resume.",
    };
  else if (refusal._tag === "Success" && refusal.success.storageFull)
    failure = { kind: "storage", error };
  else if (check && status === 404)
    failure = { kind: "retry", error: "Couldn’t upload file." };
  else if (status === 413 || status === 415 || status === 400)
    failure = { kind: "replace", error };
  else if (check || status === 0 || status === 200 || status >= 500)
    failure = { kind: "check", error: "We can’t tell if this uploaded." };
  else failure = { kind: "retry", error };
  return yield* Effect.fail(failure);
});

function successor(item: Pending, rows: ReturnType<typeof visibleAttachments>) {
  return rows.find(({ match }) => item.successors.has(match[2]!));
}

function attach(item: Pending, result: typeof Upload.Type) {
  const { scope, ctx, file } = item;
  if (!item.current()) return false;
  const { name, width, height } = result;
  const token = isImage(file)
    ? imageMarkdown(name, "", "60%", width?.toString(), height?.toString())
    : fileMarkdown(name, cleanFileName(file.name), file.size);
  const insert = (text: string) => {
    if (!item.successors.size) return text + token;
    const at = successor(item, visibleAttachments(text))?.start ?? text.length;
    return text.slice(0, at) + token + text.slice(at);
  };
  const onRollback = () =>
    toast.error(`${file.name} uploaded, but the bullet didn’t save.`, {
      action: storageAction,
    });
  if (ctx.editDraft) return ctx.editDraft(insert, onRollback);
  const node = getTreeIndex().byId.get(scope);
  if (!node) return false;
  ctx.mutations.onTextChange(scope, insert(node.text), onRollback);
  return true;
}

const running = new Set<string>();
function runUploads(scope: string) {
  const queue = queues.get(scope);
  if (!queue || running.has(scope) || pause || !navigator.onLine) return;
  const next = queue.find((x) => !x.held && !x.failure && !x.waiting);
  if (!next) return;
  running.add(scope);
  next.ctx.run(
    Effect.gen(function* () {
      const item = next;
      const { file } = item;
      if (!item.payload && item.current())
        item.payload = isImage(file)
          ? yield* Effect.tryPromise(() => compressImage(file)).pipe(
              Effect.orElseSucceed(() => file),
            )
          : file;
      if (!contains(item)) return;
      if (!item.current()) {
        item.failure = {
          kind: "target",
          error: unavailable(scope),
        };
        return;
      }
      item.progress = 0;
      publish(scope);
      const result = yield* Effect.result(transfer(item));
      if (!contains(item)) {
        if (result._tag === "Success")
          toast(`${file.name} finished uploading after cancellation.`, {
            action: storageAction,
          });
        return;
      }
      if (!item.ctx.draftScope && !getTreeIndex().byId.has(scope)) {
        discardUploads(scope);
        toast.error(
          result._tag === "Success"
            ? `${file.name} uploaded, but its bullet was deleted.`
            : `Bullet deleted. Check storage for ${file.name}.`,
          { action: storageAction },
        );
        return;
      }
      if (result._tag === "Failure") {
        const failure = result.failure;
        item.progress = undefined;
        if (failure.kind === "storage" || failure.kind === "auth") {
          pause = failure;
          for (const key of queues.keys()) publish(key);
          return;
        }
        item.checking = failure.kind === "check";
        if (
          (failure.kind === "check" || failure.kind === "retry") &&
          item.attempts < 2
        ) {
          item.waiting = true;
          item.attempts++;
          item.ctx.run(
            Effect.sleep(500 * 2 ** item.attempts).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (!contains(item)) return;
                  item.waiting = false;
                  publish(scope);
                  runUploads(scope);
                }),
              ),
            ),
          );
          return;
        }
        item.failure = failure;
        return;
      }
      const items = queues.get(scope)!;
      if (!attach(item, result.success)) {
        toast.error(`${file.name} uploaded, but its destination changed.`, {
          action: storageAction,
        });
      } else {
        for (const earlier of items.slice(0, items.indexOf(item)))
          earlier.successors.add(result.success.name);
        item.ctx.onCommandApplied?.();
        if (result.success.warning)
          toast("Storage is at least 80% full.", { action: storageAction });
      }
      publish(
        scope,
        items.filter((x) => x !== item),
      );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          running.delete(scope);
          publish(scope);
          runUploads(scope);
        }),
      ),
    ),
  );
}

function pending(
  target: Target,
  ctx: PluginContext,
  file: File,
  imageOnly: boolean,
): Pending {
  const limit =
    peekMembership().plan === "free" ? FREE_FILE_BYTES : PRO_FILE_BYTES;
  const extension = /\.[a-z0-9]{1,12}$/i.exec(file.name)?.[0].toLowerCase();
  const error = !file.size
    ? "This file is empty."
    : !isImage(file) && (imageOnly || !isSupportedFile(file.name))
      ? imageOnly
        ? "Choose a JPEG, PNG, WebP or GIF."
        : extension
          ? `Dotflowy can’t attach ${extension} files.`
          : "Dotflowy can’t attach this file type."
      : file.size > limit
        ? `${limit === FREE_FILE_BYTES ? "Free" : "Your plan"} allows up to ${amount(limit)} per file.`
        : undefined;
  return {
    ...target,
    ctx,
    file,
    imageOnly,
    successors: new Set(),
    uploadId: crypto.randomUUID(),
    attempts: 0,
    failure: error ? { kind: "replace", error } : undefined,
  };
}
export function attachFiles(
  target: Target,
  ctx: PluginContext,
  files: File[],
  imageOnly = false,
) {
  if (embedded || !files.length) return;
  if (!firstUserId) {
    toast.error("Sign in to attach files.");
    return;
  }
  if (!target.current()) {
    toast.error(unavailable(target.scope));
    return;
  }
  const { scope } = target;
  publish(scope, [
    ...(queues.get(scope) ?? []),
    ...files.map((file) => pending(target, ctx, file, imageOnly)),
  ]);
  runUploads(scope);
}

/** Put shared files on a draft without uploading yet. Quick Add releases them
 *  when Done is pressed; a second share can replace an untouched draft. */
export function stageFiles(
  target: Target,
  ctx: PluginContext,
  files: { file: File; imageOnly: boolean; error?: string }[],
) {
  if (embedded || !files.length) return;
  if (!firstUserId) {
    toast.error("Sign in to attach files.");
    return;
  }
  if (!target.current()) {
    toast.error(unavailable(target.scope));
    return;
  }
  const { scope } = target;
  publish(scope, [
    ...(queues.get(scope) ?? []),
    ...files.map(({ file, imageOnly, error }) => {
      const item = pending(target, ctx, file, imageOnly);
      if (error) item.failure = { kind: "replace", error };
      item.held = true;
      return item;
    }),
  ]);
}

export function hasHeldUploads(scope: string) {
  return queues.get(scope)?.some((item) => item.held) ?? false;
}

export function releaseUploads(scope: string) {
  const items = queues.get(scope);
  if (!items) return;
  let changed = false;
  for (const item of items) {
    if (!item.held) continue;
    item.held = false;
    changed = true;
  }
  if (changed) publish(scope);
  runUploads(scope);
}
function choose(
  imageOnly: boolean,
  onChoose: (files: File[]) => void,
  multiple = true,
) {
  const host = nativeHost();
  if (host) {
    void host
      .pickFiles(imageOnly, multiple)
      .then((files) => {
        if (files.length) onChoose(files);
      })
      .catch((cause: unknown) =>
        toast.error(
          cause instanceof Error && cause.message
            ? cause.message
            : "Could not open file.",
        ),
      );
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = imageOnly
    ? imageTypes.join(",")
    : [...imageTypes, FILE_ACCEPT].join(",");
  input.multiple = multiple;
  input.onchange = () => onChoose(Array.from(input.files ?? []));
  input.click();
}
export function pickFiles(
  id: string,
  ctx: PluginContext,
  rowKey?: string,
  imageOnly = false,
) {
  const target = imageTarget(id, ctx, rowKey);
  if (target.current())
    choose(imageOnly, (files) => attachFiles(target, ctx, files, imageOnly));
}
export function attachmentSheet(
  id: string,
  ctx: PluginContext,
  rowKey?: string,
) {
  const target = imageTarget(id, ctx, rowKey);
  if (!target.current()) return;
  function pick(imageOnly: boolean) {
    ctx.openOverlay(null);
    choose(imageOnly, (files) => attachFiles(target, ctx, files, imageOnly));
  }
  ctx.openOverlay(
    hasNativeHost() ? (
      <NativeView
        name="attachmentSheet"
        model={{ pick, close: () => ctx.openOverlay(null) }}
      />
    ) : (
      <MenuSheetContent
        title="Attach file"
        isOpen
        onOpenChange={(open) => {
          if (!open) ctx.openOverlay(null);
        }}
      >
        <Button
          variant="ghost"
          className="h-11 w-full justify-start"
          onClick={() => pick(true)}
        >
          <ImageIcon />
          Image
        </Button>
        <Button
          variant="ghost"
          className="h-11 w-full justify-start"
          onClick={() => pick(false)}
        >
          <FileIcon />
          Choose files
        </Button>
      </MenuSheetContent>
    ),
  );
}
export function useUploads(
  scope: string,
  rows: ReturnType<typeof visibleAttachments>,
) {
  const items = useSyncExternalStore(
    (notify) => subscribe(scope, notify),
    () => queues.get(scope),
    () => undefined,
  );
  const pausedIndex = items?.findIndex(
    (item) => !item.failure && item.progress === undefined,
  );
  // The queue owns mutable requests. Give React a fresh snapshot of each row.
  return items?.map((item, index) => ({
    item,
    held: !!item.held,
    before: successor(item, rows)?.match[2],
    progress: item.progress,
    checking: item.checking,
    first: index === pausedIndex,
    online: navigator.onLine,
    problem: item.failure ?? (index === pausedIndex ? pause : undefined),
  }));
}
function retryUpload(item: Pending) {
  const { scope } = item;
  if (!contains(item) || !item.current()) return;
  item.attempts = 0;
  item.failure = undefined;
  if (pause) {
    pause = undefined;
    connectionChanged();
  } else {
    publish(scope);
    runUploads(scope);
  }
}
export function UploadRow({
  item,
  held,
  first,
  problem,
  progress,
  checking,
  online,
}: NonNullable<ReturnType<typeof useUploads>>[number]) {
  const { file, scope } = item;
  const editable = useSyncExternalStore(subscribeTree, item.current);
  const size = amount(file.size);
  // A file one byte over the limit would otherwise appear to meet it.
  const over = [FREE_FILE_BYTES, PRO_FILE_BYTES].some(
    (limit) => file.size > limit && size === amount(limit),
  );
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShowProgress(true), 300);
    return () => clearTimeout(timer);
  }, []);
  function editor(button: HTMLElement) {
    const host = button.closest(".row-body, [data-title-body], [role=dialog]");
    return (
      host?.matches("[data-title-body]") ? host.previousElementSibling : host
    )?.querySelector<HTMLElement>("[contenteditable=true]");
  }
  function replace() {
    choose(
      item.imageOnly,
      ([fresh]) => {
        if (!fresh || !contains(item) || !item.current()) return;
        const next = pending(
          { scope, current: item.current },
          item.ctx,
          fresh,
          item.imageOnly,
        );
        next.successors = item.successors;
        publish(
          scope,
          queues.get(scope)!.map((x) => (x === item ? next : x)),
        );
        runUploads(scope);
      },
      false,
    );
  }
  return (
    <div
      className="flex min-h-9 min-w-0 items-start text-[length:var(--reading-font-size)] leading-[1.5] font-normal text-foreground max-md:min-h-11 pointer-coarse:min-h-11"
      data-upload={item.uploadId}
    >
      {isImage(file) && file.size <= IMAGE_BYTES ? (
        <img
          alt=""
          className="me-2 size-12 shrink-0 rounded-lg object-cover"
          ref={(el) => {
            if (!el) return;
            const url = URL.createObjectURL(file);
            el.src = url;
            return () => URL.revokeObjectURL(url);
          }}
        />
      ) : (
        <FileIcon className="me-2 mt-2.5 size-4 shrink-0 text-muted-foreground max-md:mt-3.5 pointer-coarse:mt-3.5" />
      )}
      <div className="min-w-0 flex-1 py-[calc((36px-1lh)/2)] max-md:py-[calc((44px-1lh)/2)] pointer-coarse:py-[calc((44px-1lh)/2)]">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 flex-1 basis-32 wrap-anywhere">
            {file.name || "Pasted image"}
          </span>
          <span
            className="text-xs text-muted-foreground tabular-nums"
            role="status"
          >
            {problem || !showProgress || !online
              ? over
                ? `>${size}`
                : size
              : held
                ? "Ready"
                : progress === undefined
                  ? item.waiting
                    ? "Retrying…"
                    : "Queued"
                  : progress === 100 || checking
                    ? checking
                      ? "Checking…"
                      : "Finishing…"
                    : hasNativeHost()
                      ? "Uploading…"
                      : `${progress}%`}
          </span>
        </div>
        {first && !online && !problem ? (
          <span role="status" className="text-sm text-muted-foreground">
            Waiting for connection…
          </span>
        ) : (
          problem && (
            <div className="flex flex-wrap items-center gap-x-1 text-sm">
              <span
                role="alert"
                className="wrap-anywhere text-muted-foreground"
              >
                {problem.kind === "target" && editable
                  ? "The bullet is available again."
                  : problem.error}
              </span>
              {problem.kind === "storage" && <ImageStorage storageRefused />}
              {problem.kind === "auth" && (
                <a
                  href="/"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center underline max-md:min-h-11 pointer-coarse:min-h-11"
                >
                  Sign in
                </a>
              )}
              <Button
                disabled={!editable}
                size="sm"
                variant="ghost"
                className="max-md:min-h-11 pointer-coarse:min-h-11"
                onClick={
                  problem.kind === "replace"
                    ? replace
                    : (e) => {
                        editor(e.currentTarget)?.focus({ preventScroll: true });
                        retryUpload(item);
                      }
                }
              >
                {problem.kind === "replace"
                  ? "Choose another"
                  : problem.kind === "check"
                    ? "Check again"
                    : "Retry"}
              </Button>
              {problem.kind === "replace" &&
                (isImage(file) ||
                  (!item.imageOnly && isSupportedFile(file.name))) &&
                file.size > FREE_FILE_BYTES &&
                file.size <= PRO_FILE_BYTES &&
                peekMembership().plan === "free" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    appearance="muted"
                    className="max-md:min-h-11 pointer-coarse:min-h-11"
                    onClick={() => openMembership()}
                  >
                    Get 25 MB with Pro
                  </Button>
                )}
            </div>
          )
        )}
      </div>
      {(progress !== 100 && !checking) || problem ? (
        <Button
          size="icon-lg"
          variant="ghost"
          appearance="muted"
          className="shrink-0 max-md:size-11 pointer-coarse:size-11"
          aria-label={`${problem || held ? "Remove" : "Cancel"} ${file.name}`}
          onClick={(e) => {
            const row = e.currentTarget.closest("[data-upload]");
            const focus =
              row?.nextElementSibling?.querySelector<HTMLElement>("button") ??
              row?.previousElementSibling?.querySelector<HTMLElement>(
                "button",
              ) ??
              editor(e.currentTarget);
            focus?.focus({ preventScroll: true });
            publish(
              scope,
              queues.get(scope)?.filter((x) => x !== item),
            );
            item.request?.abort();
            runUploads(scope);
          }}
        >
          <CloseIcon />
        </Button>
      ) : (
        <span className="w-9 shrink-0 max-md:w-11 pointer-coarse:w-11" />
      )}
    </div>
  );
}
export function dragImages(e: DragEvent) {
  if (e.dataTransfer.types.includes("Files")) e.preventDefault();
}
export function dropImages(
  e: DragEvent,
  id: string,
  getCtx: () => PluginContext,
  locked: boolean,
) {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  if (locked) return;
  const ctx = getCtx();
  const rowKey =
    e.currentTarget.querySelector<HTMLElement>("[data-history-key]")?.dataset
      .historyKey;
  attachFiles(
    imageTarget(id, ctx, rowKey),
    ctx,
    Array.from(e.dataTransfer.files),
  );
}
