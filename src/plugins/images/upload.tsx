import type { DragEvent } from "react";

import { Effect, Schema } from "effect";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";

import type { PluginContext } from "../types";

import { IMAGE_BYTES, IMAGE_NAME, imageMarkdown } from "../../data/images";
import { embedded, firstUserId } from "../../data/outline-api";
import { isNodeLocked } from "../../data/tree";
import { getTreeIndex } from "../../data/tree-store";
import { Button } from "../kit";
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

const upload = Effect.fn("Images.upload")(function* (file: File) {
  if (file.size > IMAGE_BYTES)
    return yield* Effect.fail({ error: "Choose an image up to 10 MB." });
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch("/api/images", {
        method: "POST",
        body: file,
        signal,
        headers: { "x-dotflowy-expected-account": firstUserId ?? "" },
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
type Pending = { file: File; failure?: typeof Refusal.Type };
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
  if (
    file.size > IMAGE_BYTES ||
    !/^image\/(jpeg|png|webp|gif)$/.test(file.type)
  )
    return null;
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
  const [item, ...rest] = items;
  if (!item) return null;
  const { file, failure } = item;
  function advance(retry: boolean) {
    if (queues.get(scope) !== items) return;
    const next = retry ? [{ file }, ...rest] : rest;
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
            <Button variant="outline" size="sm" onClick={() => advance(true)}>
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

export function attachImages(id: string, ctx: PluginContext, files: File[]) {
  if (embedded || !files.length) return;
  if (!firstUserId) {
    toast.error("Sign in to add images.");
    return;
  }
  const scope = ctx.draftScope ?? id;
  const existing = queues.get(scope);
  publish(scope, [...(existing ?? []), ...files.map((file) => ({ file }))]);
  if (!existing) runUploads(scope, ctx);
}

function runUploads(scope: string, ctx: PluginContext) {
  ctx.run(
    Effect.gen(function* () {
      while (hasUploads(scope)) {
        const item = queues.get(scope)?.[0];
        if (!item) return;
        const result = yield* Effect.result(upload(item.file));
        const queue = queues.get(scope);
        if (!queue || queue[0] !== item) {
          if (result._tag === "Success")
            toast("Quick add closed. Recover the image in Settings → Data.");
          return;
        }
        if (result._tag === "Failure") {
          publish(scope, [
            { file: item.file, failure: result.failure },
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
        if (ctx.appendToDraft) {
          if (!ctx.appendToDraft(token))
            return yield* Effect.fail(
              "Quick add closed. Recover this image in Settings → Data.",
            );
        } else {
          const tree = getTreeIndex();
          const node = tree.byId.get(scope);
          if (!node || isNodeLocked(tree, scope))
            return yield* Effect.fail(
              "The bullet changed. Recover this image in Settings → Data.",
            );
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
          discardUploads(scope);
          toast.error(message);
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
  if (!locked) attachImages(id, getCtx(), Array.from(e.dataTransfer.files));
}
