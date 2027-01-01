import { Effect, Schema } from "effect";
import {
  type ComponentProps,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import { hasNativeHost, nativeHost, NativeView } from "@/host/native";

import { openMembership } from "../../components/membership-opener";
import { isSyncReady, waitForSeqStrictE } from "../../data/collection";
import { FREE_STORAGE_BYTES, ImageUsage } from "../../data/images";
import { firstUserId } from "../../data/outline-api";
import { appRuntime } from "../../data/runtime";
import { relativeTime } from "../../lib/relative-time";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../kit";

export function amount(bytes: number) {
  if (bytes >= 1e9) return `${+(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6 || !bytes) return `${+(bytes / 1e6).toFixed(2)} MB`;
  return `${Math.ceil(bytes / 1000)} KB`;
}

function AttachmentImage(props: ComponentProps<"img">) {
  const host = nativeHost();
  return host ? <host.Image {...props} /> : <img {...props} />;
}

const readUsage = Effect.fn("Images.storage")(function* (purge?: string) {
  const response = yield* Effect.tryPromise((signal) =>
    fetch(purge ? `/api/images/${purge}` : "/api/images", {
      method: purge ? "DELETE" : "GET",
      headers: { "x-dotflowy-expected-account": firstUserId ?? "" },
      signal,
    }),
  );
  if (!response.ok) return yield* Effect.fail(response.status);
  return yield* Schema.decodeUnknownEffect(ImageUsage)(
    yield* Effect.tryPromise(() => response.json()),
  );
});

const restoreImage = Effect.fn("Images.restore")(function* (name: string) {
  const response = yield* Effect.tryPromise((signal) =>
    fetch(`/api/images/${name}`, {
      method: "POST",
      headers: { "x-dotflowy-expected-account": firstUserId ?? "" },
      signal,
    }),
  );
  if (!response.ok) return yield* Effect.fail(response.status);
  const { seq } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ restored: Schema.Literal(true), seq: Schema.Int }),
  )(yield* Effect.tryPromise(() => response.json()));
  yield* waitForSeqStrictE(seq);
});

type FileAction =
  | "restoring"
  | "deleting"
  | "unavailable"
  | "limit"
  | "uncertain"
  | "deleteFailed"
  | "done";

declare module "@/host/native" {
  interface NativeViews {
    imageStorage: {
      open: boolean;
      usage?: ImageUsage;
      notice: string;
      load: "loading" | "failed" | "ready";
      actions: Record<string, FileAction>;
      warn?: boolean;
      full?: boolean;
      recover: (name: string) => void;
      purge: (name: string, filename?: string) => void;
      refresh: () => void;
      download: (name: string, filename?: string) => void;
      close: () => void;
    };
  }
}

function RemovalTime({ since }: { since: number }) {
  const [now] = useState(Date.now);
  const day = 86_400_000;
  const expiry = since + 30 * day;
  const remaining = expiry - now;
  const days = Math.ceil(remaining / day);
  return (
    <>
      <time title={new Date(since).toLocaleString()}>
        Removed {relativeTime(since)}
      </time>
      {" · "}
      <time title={new Date(expiry).toLocaleString()}>
        {remaining <= 0
          ? "Due for deletion"
          : remaining < day
            ? "Expires in less than a day"
            : `Expires in ${days} ${days === 1 ? "day" : "days"}`}
      </time>
    </>
  );
}

export function ImageStorage({
  storageRefused = false,
  showStorage = false,
}: {
  storageRefused?: boolean;
  showStorage?: boolean;
}) {
  const [open, setOpen] = useState(showStorage);
  const [usage, setUsage] = useState<ImageUsage>();
  const [load, setLoad] = useState<"loading" | "failed" | "ready">("loading");
  const [actions, setActions] = useState<Record<string, FileAction>>({});
  const [notice, setNotice] = useState("");
  const latest = useRef(0);
  const removedHeading = useRef<HTMLHeadingElement>(null);
  const full =
    usage &&
    (usage.live >= usage.limit ||
      usage.live + usage.retained >= usage.limit * 2);
  const warn = usage && (full || usage.live >= usage.limit * 0.8);

  function show() {
    setNotice("");
    setLoad("loading");
    setOpen(true);
  }
  function mark(name: string, action: FileAction) {
    if (
      (action === "done" ||
        action === "deleteFailed" ||
        action === "unavailable") &&
      document.activeElement
        ?.closest("[data-removed-file]")
        ?.getAttribute("data-removed-file") === name
    )
      removedHeading.current?.focus();
    setActions((prev) => ({ ...prev, [name]: action }));
  }
  function refresh() {
    setLoad("loading");
    loadUsage();
  }
  function loadUsage() {
    const request = ++latest.current;
    appRuntime.runFork(
      readUsage().pipe(
        Effect.match({
          onSuccess: (data) => {
            if (request !== latest.current) return;
            setUsage(data);
            setLoad("ready");
            setActions((prev) =>
              Object.fromEntries(
                Object.entries(prev).filter(
                  ([name, action]) =>
                    action !== "done" &&
                    (action !== actions[name] ||
                      (action !== "deleteFailed" && action !== "unavailable")),
                ),
              ),
            );
          },
          onFailure: () => {
            if (request === latest.current) setLoad("failed");
          },
        }),
      ),
    );
  }
  const readOnOpen = useEffectEvent(loadUsage);
  useEffect(() => {
    if (open) readOnOpen();
  }, [open]);

  async function purge(name: string, filename?: string) {
    const host = nativeHost();
    if (host) {
      if (!(await host.confirmDelete(filename ?? "this image"))) return;
    } else if (
      !window.confirm(
        `Permanently delete ${filename ?? "this image"}? Undo and restoring an older outline will no longer bring it back.`,
      )
    )
      return;
    mark(name, "deleting");
    const request = latest.current;
    appRuntime.runFork(
      readUsage(name).pipe(
        Effect.match({
          onSuccess: (data) => {
            mark(name, "done");
            // Another file changed while this delete was in flight. Don't replay an older list.
            if (request !== latest.current || load !== "ready") refresh();
            else {
              latest.current++;
              setUsage(data);
            }
          },
          onFailure: () => mark(name, "deleteFailed"),
        }),
      ),
    );
  }
  async function downloadAttachment(name: string, filename?: string) {
    const host = nativeHost();
    if (!host) return;
    try {
      const response = await fetch(`/api/images/${name}?download`);
      if (!response.ok) throw new Error("Could not save attachment.");
      const href = URL.createObjectURL(await response.blob());
      try {
        await host.saveFile({ href, name: filename ?? name });
      } finally {
        URL.revokeObjectURL(href);
      }
    } catch {
      window.alert("Could not save attachment.");
    }
  }
  function recover(name: string) {
    if (!isSyncReady()) {
      toast.error("Wait for your outline to sync, then try again.");
      return;
    }
    mark(name, "restoring");
    setNotice("");
    appRuntime.runFork(
      restoreImage(name).pipe(
        Effect.match({
          onSuccess: () => {
            mark(name, "done");
            setNotice("Restored to the bottom of Home.");
            refresh();
          },
          onFailure: (reason) => {
            mark(
              name,
              reason === 409 || reason === 404
                ? "unavailable"
                : reason === 403
                  ? "limit"
                  : "uncertain",
            );
          },
        }),
      ),
    );
  }
  return (
    <>
      <NativeView
        name="imageStorage"
        model={{
          open,
          usage,
          notice,
          load,
          actions,
          warn,
          full,
          recover,
          purge,
          refresh,
          download: downloadAttachment,
          close: () => setOpen(false),
        }}
      />
      <Button
        variant="outline"
        size="sm"
        className="min-h-11"
        id={storageRefused ? undefined : "attachment-storage"}
        onClick={show}
      >
        Manage storage
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          appearance="recovery"
          className="motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        >
          <DialogTitle className="pe-10">Attachment storage</DialogTitle>
          {notice && <p role="status">{notice}</p>}
          {load === "failed" && (
            <div role="alert">
              Couldn’t load storage.{" "}
              <Button variant="outline" onClick={refresh}>
                {usage ? "Refresh storage" : "Retry"}
              </Button>
            </div>
          )}
          {load === "loading" && <p role="status">Updating storage…</p>}
          {usage && (
            <>
              <div className="grid gap-2 text-sm">
                <strong>
                  {amount(usage.live)} of {amount(usage.limit)} used
                </strong>
                <progress
                  aria-label="Attachment storage"
                  className="h-2 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
                  max={usage.limit}
                  value={usage.live}
                />
                <p className="text-muted-foreground">
                  Up to {usage.limit === FREE_STORAGE_BYTES ? 10 : 25} MB per
                  file.
                </p>
                {warn && (
                  <p>
                    {full
                      ? "New uploads paused. Your files are still available."
                      : "Your storage is almost full."}
                  </p>
                )}
                {!hasNativeHost() &&
                  usage.limit === FREE_STORAGE_BYTES &&
                  (storageRefused || warn) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="justify-self-start"
                      onClick={() => {
                        setOpen(false);
                        openMembership();
                      }}
                    >
                      Get 5 GB and 25 MB per file with Pro
                    </Button>
                  )}
              </div>
              <div>
                <h3 ref={removedHeading} tabIndex={-1} className="font-medium">
                  Removed files · {amount(usage.retained)}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {usage.removed.length
                    ? "Restore to Home within 30 days. Recent removals may take a minute to appear."
                    : "No removed files."}
                </p>
              </div>
              {usage.removed.map(({ name, size, since, filename }) => {
                const action = actions[name];
                const busy = action === "restoring" || action === "deleting";
                if (action === "done") return null;
                return (
                  <div
                    key={name}
                    data-removed-file={name}
                    className="flex flex-wrap items-center gap-2 border-t pt-3"
                  >
                    {filename ? (
                      <span className="w-full text-sm wrap-anywhere">
                        {filename}
                      </span>
                    ) : (
                      <a
                        href={`/api/images/${name}?download`}
                        download
                        aria-label="Download removed image"
                      >
                        <AttachmentImage
                          className="size-12 rounded-lg object-cover"
                          src={`/api/images/${name}`}
                          loading={hasNativeHost() ? undefined : "lazy"}
                          crossOrigin={
                            hasNativeHost() ? "anonymous" : undefined
                          }
                          alt=""
                        />
                      </a>
                    )}
                    <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                      {amount(size)}
                      <br />
                      <RemovalTime since={since} />
                    </div>
                    {action === "unavailable" || action === "deleteFailed" ? (
                      <div role="alert" className="w-full">
                        {action === "unavailable"
                          ? "Already restored or no longer available."
                          : "Couldn’t confirm deletion. Refresh storage to check whether the file is still here."}{" "}
                        {load === "ready" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              removedHeading.current?.focus();
                              refresh();
                            }}
                          >
                            Refresh storage
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="flex w-full flex-wrap items-center gap-2">
                        {(action === "limit" || action === "uncertain") && (
                          <span
                            role="alert"
                            className="w-full text-destructive"
                          >
                            {action === "limit"
                              ? "You’ve reached your bullet limit. Make space before restoring."
                              : "Couldn’t confirm the restore. Check Home before trying again."}
                          </span>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          focusableWhenDisabled
                          disabled={busy}
                          onClick={() => recover(name)}
                        >
                          {action === "restoring"
                            ? "Restoring…"
                            : action === "limit" || action === "uncertain"
                              ? "Retry restore to Home"
                              : "Restore to Home"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          focusableWhenDisabled
                          disabled={busy}
                          onClick={() => purge(name, filename)}
                        >
                          {action === "deleting" ? "Deleting…" : "Delete now"}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
              <p className="text-muted-foreground">
                Uploads pause if active and removed files together reach{" "}
                {amount(usage.limit * 2)}.
              </p>
            </>
          )}
          <DialogDescription>
            Only you can download your files. Images may include location data.
            If your browser compresses a JPEG or PNG, only the compressed copy
            is saved.
          </DialogDescription>
        </DialogContent>
      </Dialog>
    </>
  );
}
