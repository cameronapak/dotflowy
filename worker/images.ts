import { makeZip } from "client-zip";
import { Effect, Schema } from "effect";

import type { UserOutlineDO } from "./outline-do";

import {
  IMAGE_BYTES,
  IMAGE_NAME,
  imageTokens,
  type ImageUsage,
} from "../src/data/images";
import { outlineToMarkdown } from "../src/data/markdown";
import { buildTreeIndex, childrenOf } from "../src/data/tree";
import { rasterMetadata } from "./raster";

const DAY = 86_400_000;
const namePattern = new RegExp(`^${IMAGE_NAME}$`);
const Ledger = Schema.Struct({
  removed: Schema.Record(Schema.String, Schema.Number),
  renewed: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  recent: Schema.Array(
    Schema.Struct({ at: Schema.Number, size: Schema.Number }),
  ),
});

export type ImageAction =
  | { kind: "upload"; bytes: ArrayBuffer; extension: string; attemptId: string }
  | { kind: "restore"; name: string; nodeLimit: number | null }
  | { kind: "purge"; name: string }
  | { kind: "usage" }
  | { kind: "sweep" };

export function uploadRefusal(
  usage: ImageUsage,
  size: number,
  recent: (typeof Ledger.Type)["recent"],
) {
  if (
    recent.length >= 15 ||
    recent.reduce((sum, item) => sum + item.size, size) > 50_000_000
  )
    return {
      error: "Too many uploads. Try again in a minute.",
      storageFull: false,
    };
  if (usage.live + size > usage.limit)
    return {
      error: "Image storage is full. Remove an image before uploading another.",
      storageFull: true,
    };
  if (usage.live + usage.retained + size > 2 * usage.limit)
    return {
      error:
        "Recovery storage is full. Permanently delete removed images in Settings or wait for them to expire.",
      storageFull: true,
    };
  return null;
}

// Serialized with account wipe and backup by the outline's queue. R2 is the
// inventory: even a crash between put and acknowledgement cannot hide bytes.
// Keep the deletion clock outside SQLite so a rewind cannot rewind it too.
export async function manageImages(
  bucket: R2Bucket,
  scope: string,
  references: () => {
    liveNames: Set<string>;
    seen: Set<string>;
    deleting: Set<string>;
    acknowledge: () => void;
  },
  action: Exclude<ImageAction, { kind: "restore" }>,
  limit: number,
  now: number,
) {
  const prefix = `${scope}/`;
  const stateKey = `state/${scope}`;
  const object = await bucket.get(stateKey);
  if (!object && action.kind === "sweep") return;
  const state = object
    ? Schema.decodeUnknownSync(Ledger)(await object.json())
    : { recent: [], removed: {} };
  const recent = state.recent.filter((item) => item.at > now - 60_000);
  const files = [];
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({
      prefix,
      cursor,
      include: action.kind === "upload" ? ["customMetadata"] : [],
    });
    files.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  // The receipt travels with the original, even if its HTTP reply never arrives.
  const prior =
    action.kind === "upload"
      ? files.find((file) => file.customMetadata?.attempt === action.attemptId)
      : undefined;
  const { liveNames, seen, deleting, acknowledge } = references();
  const renewed: Record<string, number> = {};
  const removed: Record<string, number> = {};
  const expired: string[] = [];
  let live = 0,
    retained = 0;
  const trash = [];
  for (const file of files) {
    const name = file.key.slice(prefix.length);
    // Reserve space while the browser commits the ordinary text edit.
    const retryAt = state.renewed?.[name];
    if (retryAt !== undefined && retryAt > now - 60_000)
      renewed[name] = retryAt;
    if (liveNames.has(name) || now - file.uploaded.getTime() < 60_000) {
      live += file.size;
      continue;
    }
    const since = seen.has(name) ? now : (state.removed[name] ?? now);
    // A retry reserves the file, but only an actual attachment resets its age.
    if (renewed[name] !== undefined) {
      removed[name] = since;
      live += file.size;
      continue;
    }
    if (
      (action.kind === "purge" && action.name === name) ||
      (action.kind === "sweep" && now - since >= 30 * DAY)
    ) {
      expired.push(file.key);
      continue;
    }
    removed[name] = since;
    retained += file.size;
    trash.push({ name, size: file.size, since });
  }
  if (action.kind === "purge" && !expired.length)
    return { error: "This image is in use or already deleted.", status: 409 };
  if (expired.length) {
    for (const key of expired) deleting.add(key.slice(prefix.length));
    try {
      for (let i = 0; i < expired.length; i += 1000)
        await bucket.delete(expired.slice(i, i + 1000));
    } finally {
      deleting.clear();
    }
  }
  const result = { limit, live, retained, removed: trash };
  let metadata;
  if (action.kind === "upload") {
    const size = action.bytes.byteLength;
    const digest = await crypto.subtle.digest("SHA-256", action.bytes);
    const fingerprint = btoa(String.fromCharCode(...new Uint8Array(digest)));
    if (prior) {
      if (prior.customMetadata?.fingerprint !== fingerprint)
        return {
          error: "This upload ID was already used for a different image.",
          status: 409,
        };
      const name = prior.key.slice(prefix.length);
      if (removed[name] !== undefined && renewed[name] === undefined)
        live += prior.size;
      renewed[name] = now;
      await bucket.put(stateKey, JSON.stringify({ recent, removed, renewed }));
      acknowledge();
      return { name, warning: live >= limit * 0.8 };
    }
    metadata = { attempt: action.attemptId, fingerprint };
    const refusal = uploadRefusal(result, size, recent);
    if (refusal) return { ...refusal, status: 429 };
    recent.push({ at: now, size });
  }
  if (object || action.kind === "upload") {
    await bucket.put(stateKey, JSON.stringify({ recent, removed, renewed }));
    acknowledge();
  }
  if (action.kind !== "upload") return result;
  const name = `${crypto.randomUUID()}.${action.extension}`;
  await bucket.put(prefix + name, action.bytes, { customMetadata: metadata });
  return { name, warning: live + action.bytes.byteLength >= limit * 0.8 };
}

export async function purgeAccountImages(bucket: R2Bucket, scope: string) {
  for (;;) {
    const page = await bucket.list({ prefix: `${scope}/` });
    if (page.objects.length)
      await bucket.delete(page.objects.map((file) => file.key));
    if (!page.truncated) break;
  }
  await bucket.delete(`state/${scope}`);
}

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

export const handleImages = Effect.fn("Images.request")(function* (
  request: Request,
  url: URL,
  stub: DurableObjectStub<UserOutlineDO>,
  bucket: R2Bucket,
  limit: number,
  nodeLimit: number | null,
) {
  const name = url.pathname.slice("/api/images/".length);
  const key = `${stub.id.toString()}/`;
  if (request.method === "GET" && namePattern.test(name)) {
    const file = yield* Effect.promise(() => bucket.get(key + name));
    if (!file)
      return new Response(null, { status: 404, headers: privateHeaders });
    const ext = name.split(".")[1];
    return new Response(file.body, {
      headers: {
        ...privateHeaders,
        "Content-Type": `image/${ext === "jpg" ? "jpeg" : ext}`,
        "Content-Disposition": `${url.searchParams.has("download") ? "attachment" : "inline"}; filename="${name}"`,
      },
    });
  }
  if (request.method === "GET" && name === "export.zip") {
    const nodes = yield* Effect.promise(() => stub.getNodes());
    const index = buildTreeIndex(nodes);
    const markdown = outlineToMarkdown(
      index,
      childrenOf(index, null).map((node) => node.id),
    );
    async function* entries() {
      const missing = [];
      for (const file of new Set(
        nodes.flatMap((node) =>
          imageTokens(node.text).map((match) => match[2]),
        ),
      )) {
        const value = await bucket.get(key + file);
        if (value)
          yield { name: `images/${file}`, input: value.body, size: value.size };
        else missing.push(file);
      }
      yield { name: "outline.md", input: markdown };
      if (missing.length)
        yield { name: "unavailable-images.txt", input: missing.join("\n") };
    }
    return new Response(makeZip(entries()), {
      headers: {
        ...privateHeaders,
        "Content-Type": "application/zip",
        "Content-Disposition": "attachment; filename=dotflowy.zip",
      },
    });
  }
  let action: ImageAction;
  let dimensions: { width: number; height: number } | undefined;
  if (request.method === "GET" && !name) action = { kind: "usage" };
  else if (request.headers.get("origin") !== url.origin)
    return new Response(null, { status: 403 });
  else if (request.method === "DELETE" && namePattern.test(name))
    action = { kind: "purge", name };
  else if (request.method === "POST" && namePattern.test(name))
    action = { kind: "restore", name, nodeLimit };
  else if (request.method === "POST" && !name) {
    const attemptId = request.headers.get("x-dotflowy-upload-id");
    if (
      !attemptId ||
      !Schema.is(Schema.String.check(Schema.isUUID()))(attemptId)
    )
      return Response.json({ error: "Invalid upload ID." }, { status: 400 });
    const size = Number(request.headers.get("content-length"));
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > IMAGE_BYTES ||
      request.headers.has("content-encoding")
    )
      return Response.json(
        { error: "Choose an image up to 10 MB." },
        { status: 413 },
      );
    const bytes = yield* Effect.promise(() => request.arrayBuffer());
    const metadata = bytes.byteLength === size && rasterMetadata(bytes);
    if (!metadata)
      return Response.json(
        { error: "Choose a JPEG, PNG, WebP or GIF up to 40 megapixels." },
        { status: 415 },
      );
    dimensions = { width: metadata.width, height: metadata.height };
    action = {
      kind: "upload",
      bytes,
      extension: metadata.extension,
      attemptId,
    };
  } else return new Response(null, { status: 404 });
  const result = yield* Effect.promise(
    async () => await stub.images(action, limit),
  );
  return Response.json(
    dimensions && result && "name" in result
      ? { ...result, ...dimensions }
      : result,
    {
      headers: privateHeaders,
      status: result && "error" in result ? result.status : 200,
    },
  );
});
