import type { DragEvent } from "react";

import { Effect, Schema } from "effect";
import { toast } from "sonner";

import type { PluginContext } from "../types";

import { IMAGE_BYTES, IMAGE_NAME } from "../../data/images";
import { embedded, firstUserId } from "../../data/outline-api";
import { getTreeIndex } from "../../data/tree-store";

const Upload = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(new RegExp(`^${IMAGE_NAME}$`))),
  warning: Schema.Boolean,
});
const Refusal = Schema.Struct({ error: Schema.String });

const upload = Effect.fn("Images.upload")(function* (file: File) {
  if (file.size > IMAGE_BYTES)
    return yield* Effect.fail("Choose an image up to 10 MB.");
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch("/api/images", {
        method: "POST",
        body: file,
        signal,
        headers: { "x-dotflowy-expected-account": firstUserId ?? "" },
      }),
    catch: () =>
      "Image upload interrupted. Check your connection and try again.",
  });
  const body = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: () => "Couldn’t add this image. Try again.",
  });
  if (!response.ok) {
    const refusal = Schema.decodeUnknownResult(Refusal)(body);
    return yield* Effect.fail(
      refusal._tag === "Success"
        ? refusal.success.error
        : "Couldn’t upload this image. Sign in and try again.",
    );
  }
  return yield* Schema.decodeUnknownEffect(Upload)(body).pipe(
    Effect.mapError(
      () => "Couldn’t confirm this upload. Check Settings → Data.",
    ),
  );
});

export function attachImages(id: string, ctx: PluginContext, files: File[]) {
  if (embedded || !files.length) return;
  if (!firstUserId) {
    toast.error("Sign in to add images.");
    return;
  }
  const notice = toast.loading(
    files.length === 1 ? "Adding image…" : "Adding images…",
  );
  ctx.run(
    Effect.gen(function* () {
      for (const file of files) {
        const result = yield* upload(file);
        const token = `![](images/${result.name})`;
        if (ctx.appendToDraft) {
          if (!ctx.appendToDraft(token))
            return yield* Effect.fail(
              "Quick add closed. Recover this image in Settings → Data.",
            );
        } else {
          const node = getTreeIndex().byId.get(id);
          if (!node || node.locked)
            return yield* Effect.fail(
              "The bullet changed. Recover this image in Settings → Data.",
            );
          ctx.mutations.onTextChange(id, node.text + token);
        }
        ctx.onCommandApplied?.();
        if (result.warning)
          toast(
            "Image storage is at least 80% full. Manage it in Settings → Data.",
          );
      }
    }).pipe(
      Effect.catch((message) => Effect.sync(() => toast.error(message))),
      Effect.ensuring(Effect.sync(() => toast.dismiss(notice))),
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
