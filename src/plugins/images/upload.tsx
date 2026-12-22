import type { DragEvent } from "react";

import { Effect, Schema } from "effect";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";

import type { PluginContext } from "../types";

import { IMAGE_BYTES, IMAGE_NAME, imageMarkdown } from "../../data/images";
import { embedded, firstUserId } from "../../data/outline-api";
import { isNodeLocked, trueSourceOf } from "../../data/tree";
import { getTreeIndex, subscribeTree } from "../../data/tree-store";
import { instanceIdForKey } from "../../data/visible-order";
import { Button } from "../kit";
import { compressImage } from "./compress";
import { ImageStorage } from "./settings";

const Upload = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(new RegExp(`^${IMAGE_NAME}$`))),
  warning: Schema.Boolean,
  width: Schema.Int,
  height: Schema.Int,
});
const Refusal = Schema.Struct({
  error: Schema.String,
  storageFull: Schema.optionalKey(Schema.Boolean),
});

const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const imageAccept = imageTypes.join(",");
export const isImage = (file: File) => imageTypes.includes(file.type);

const upload = Effect.fn("Images.upload")(function* ({
  file,
  payload,
  uploadId,
}: Pending) {
  if (file.size > IMAGE_BYTES)
    return yield* Effect.fail({ error: "Choose an image up to 10 MB." });
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch("/api/images", {
        method: "POST",
        body: payload ?? file,
        signal,
        headers: {
          "x-dotflowy-expected-account": firstUserId ?? "",
          "x-dotflowy-upload-id": uploadId,
        },
      }),
    catch: () => ({
      error: navigator.onLine
        ? "Upload interrupted. Check your connection."
        : "Offline. Reconnect to upload.",
    }),
  });
  const body = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: () => ({ error: "Couldn’t add this image. Try again." }),
  });
  if (!response.ok) {
    const refusal = Schema.decodeUnknownResult(Refusal)(body);
    return yield* Effect.fail(
      refusal._tag === "Success"
        ? refusal.success
        : { error: "Couldn’t upload this image. Sign in and try again." },
    );
  }
  return yield* Schema.decodeUnknownEffect(Upload)(body).pipe(
    Effect.mapError(() => ({
      error: "Couldn’t confirm this upload. Check Settings → Data.",
    })),
  );
});

// File objects stay in this tab, never in a bullet, sync payload or backup.
// A draft keeps its scope even when its placeholder becomes a real node.
export type ImageContext = PluginContext & { canUploadDraft?: () => boolean };
type Target = { scope: string; current: () => boolean };

// Capture both the occurrence and its source before opening a picker. A mirror's
// own text is only a snapshot; re-read the source text at append time.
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

type Pending = {
  file: File;
  payload?: Blob;
  uploadId: string;
  current: () => boolean;
  failure?: typeof Refusal.Type;
};
const queues = new Map<string, Pending[]>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(scope: string, items: Pending[]) {
  if (items.length) queues.set(scope, items);
  else queues.delete(scope);
  for (const notify of listeners) notify();
}
export function hasUploads(scope: string) {
  return queues.has(scope);
}
export function discardUploads(scope: string) {
  if (hasUploads(scope)) publish(scope, []);
}

function LocalPreview({ file }: { file: File }) {
  if (file.size > IMAGE_BYTES || !isImage(file)) return null;
  return (
    <img
      alt=""
      className="size-16 shrink-0 rounded-lg object-cover"
      ref={(img) => {
        if (!img) return;
        const url = URL.createObjectURL(file);
        img.src = url;
        return () => URL.revokeObjectURL(url);
      }}
      onError={(e) => {
        e.currentTarget.hidden = true;
      }}
    />
  );
}

export function ImageUploads({
  scope,
  getCtx,
}: {
  scope: string;
  getCtx: () => PluginContext;
}) {
  const items = useSyncExternalStore(
    subscribe,
    () => queues.get(scope),
    () => undefined,
  );
  if (!items?.length) return null;
  return <UploadQueue scope={scope} items={items} getCtx={getCtx} />;
}

function UploadQueue({
  scope,
  items,
  getCtx,
}: {
  scope: string;
  items: Pending[];
  getCtx: () => PluginContext;
}) {
  const [item, ...rest] = items;
  const editable = useSyncExternalStore(
    subscribeTree,
    () => item?.current() ?? false,
  );
  if (!item) return null;
  const { file, failure, uploadId, current, payload } = item;
  function advance(retry: boolean) {
    if (queues.get(scope) !== items || (retry && !current())) return;
    const next = retry ? [{ file, uploadId, current, payload }, ...rest] : rest;
    publish(scope, next);
    if (next.length) runUploads(scope, getCtx());
  }
  return (
    <div className="my-2 flex flex-wrap items-center gap-3 text-sm">
      <LocalPreview key={file.name} file={file} />
      <div className="min-w-0 flex-1 basis-36">
        <div className="truncate font-medium">
          {file.name || "Pasted image"}
        </div>
        {failure ? (
          <div role="alert" className="text-muted-foreground">
            {failure.error}
          </div>
        ) : (
          <div role="status" className="text-muted-foreground">
            Uploading…{" "}
            <progress
              aria-label="Uploading image"
              className="block h-1.5 w-full max-w-48 accent-primary"
            />
          </div>
        )}
        {!!rest.length && (
          <div className="text-xs text-muted-foreground">
            {rest.length} waiting
          </div>
        )}
        {failure && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {failure.storageFull && <ImageStorage />}
            <Button
              variant="outline"
              size="sm"
              disabled={!editable}
              onClick={() => advance(true)}
            >
              Retry
            </Button>
            <Button variant="ghost" size="sm" onClick={() => advance(false)}>
              Remove
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function attachImages(
  { scope, current }: Target,
  ctx: PluginContext,
  files: File[],
) {
  if (embedded || !files.length) return;
  const images = files.filter(isImage);
  if (images.length !== files.length)
    toast.error("Choose a JPEG, PNG, WebP or GIF image.");
  if (!images.length) return;
  if (!firstUserId) {
    toast.error("Sign in to add images.");
    return;
  }
  if (!current()) {
    toast.error("The bullet changed or is locked. Image not uploaded.");
    return;
  }
  const existing = queues.get(scope);
  publish(scope, [
    ...(existing ?? []),
    ...images.map((file) => ({ file, current, uploadId: crypto.randomUUID() })),
  ]);
  if (!existing) runUploads(scope, ctx);
}

function runUploads(scope: string, ctx: PluginContext) {
  ctx.run(
    Effect.gen(function* () {
      while (hasUploads(scope)) {
        const item = queues.get(scope)?.[0];
        if (!item) return;
        // A retry must send the exact bytes fingerprinted for this upload ID.
        if (!item.payload && item.current()) {
          item.payload = yield* Effect.tryPromise(() =>
            compressImage(item.file),
          ).pipe(Effect.orElseSucceed(() => item.file));
          if (queues.get(scope)?.[0] !== item) return;
        }
        if (!item.current())
          return yield* Effect.fail(
            "The bullet changed or is locked. Upload stopped.",
          );
        const result = yield* Effect.result(upload(item));
        const queue = queues.get(scope);
        if (!queue || queue[0] !== item) {
          if (result._tag === "Success")
            toast("Quick add closed. Recover the image in Settings → Data.");
          return;
        }
        if (!ctx.draftScope && !getTreeIndex().byId.has(scope)) {
          discardUploads(scope);
          toast.error(
            "Bullet deleted. Uploads stopped. Check Settings → Data for uploaded images.",
          );
          return;
        }
        if (result._tag === "Failure") {
          publish(scope, [
            { ...item, failure: result.failure },
            ...queue.slice(1),
          ]);
          return;
        }
        const { name, width, height, warning } = result.success;
        const token = imageMarkdown(
          name,
          "",
          "60%",
          String(width),
          String(height),
        );
        if (!item.current())
          return yield* Effect.fail(
            "The bullet changed. Recover this image in Settings → Data.",
          );
        if (ctx.appendToDraft) {
          if (!ctx.appendToDraft(token))
            return yield* Effect.fail(
              "Quick add closed. Recover this image in Settings → Data.",
            );
        } else {
          const node = getTreeIndex().byId.get(scope)!;
          ctx.mutations.onTextChange(scope, node.text + token);
        }
        publish(scope, queue.slice(1));
        ctx.onCommandApplied?.();
        if (warning)
          toast(
            "Image storage is at least 80% full. Manage it in Settings → Data.",
          );
      }
    }).pipe(
      Effect.catch((message) =>
        Effect.sync(() => {
          // A mirror can disappear while its source still has waiting files.
          const [item, ...waiting] = queues.get(scope) ?? [];
          if (item)
            publish(scope, [
              { ...item, failure: { error: message } },
              ...waiting,
            ]);
          else toast.error(message);
        }),
      ),
    ),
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
  attachImages(
    imageTarget(id, ctx, rowKey),
    ctx,
    Array.from(e.dataTransfer.files),
  );
}
