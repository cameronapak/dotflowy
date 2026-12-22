import { Effect, Schema } from "effect";
import { useState } from "react";
import { toast } from "sonner";

import { isSyncReady, waitForSeqStrictE } from "../../data/collection";
import { ImageUsage } from "../../data/images";
import { firstUserId } from "../../data/outline-api";
import { appRuntime } from "../../data/runtime";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../kit";

function amount(bytes: number) {
  if (bytes >= 1e9) return `${+(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6 || !bytes) return `${+(bytes / 1e6).toFixed(2)} MB`;
  return `${Math.ceil(bytes / 1000)} KB`;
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

export function ImageStorage() {
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState<ImageUsage>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  function refresh(purge?: string) {
    setBusy(true);
    setFailed(false);
    appRuntime.runFork(
      readUsage(purge).pipe(
        Effect.tap((data) => Effect.sync(() => setUsage(data))),
        Effect.catch(() => Effect.sync(() => setFailed(true))),
        Effect.ensuring(Effect.sync(() => setBusy(false))),
      ),
    );
  }
  function recover(name: string) {
    if (!isSyncReady()) {
      toast.error("Wait for your outline to sync, then try again.");
      return;
    }
    setBusy(true);
    appRuntime.runFork(
      restoreImage(name).pipe(
        Effect.match({
          onSuccess: () =>
            toast.success("Image restored at the bottom of Home."),
          onFailure: (reason) =>
            toast.error(
              reason === 409
                ? "Image already restored or no longer available."
                : reason === 403
                  ? "You’ve reached your bullet limit. Make space before restoring this image."
                  : "Couldn’t confirm the restore. Check Home before trying again.",
            ),
        }),
        Effect.andThen(() => Effect.sync(() => refresh())),
      ),
    );
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true);
          refresh();
        }}
      >
        Manage images
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          appearance="spacious"
          className="max-h-[90dvh] overflow-y-auto"
        >
          <DialogTitle>Image storage</DialogTitle>
          <DialogDescription>
            JPEG, PNG, WebP and GIF up to 10 MB each. Your browser may compress
            JPEGs and PNGs before upload. Dotflowy saves only the uploaded
            version. Images can contain location data. Only your signed-in
            account can download them.
          </DialogDescription>
          {failed && (
            <div role="alert">
              Couldn’t update image storage.{" "}
              <Button
                disabled={busy}
                variant="outline"
                onClick={() => refresh()}
              >
                Retry
              </Button>
            </div>
          )}
          {busy && <p role="status">Updating storage…</p>}
          {usage && (
            <>
              <div className="grid gap-2 text-sm">
                <strong>
                  {amount(usage.live)} of {amount(usage.limit)} used
                </strong>
                <progress
                  aria-label="Image storage"
                  className="h-2 w-full accent-primary"
                  max={usage.limit}
                  value={usage.live}
                />
                {usage.live >= usage.limit * 0.8 && (
                  <p>
                    {usage.live >= usage.limit
                      ? "New uploads paused. Your images are still available."
                      : "Your storage is almost full."}
                  </p>
                )}
              </div>
              <div>
                <h3 className="font-medium">
                  Removed images · {amount(usage.retained)}
                </h3>
                <p className="text-sm text-muted-foreground">
                  Restore to Home within 30 days. Recent removals may take a
                  minute to appear. Uploads pause if active and removed images
                  together reach {amount(usage.limit * 2)}.
                </p>
              </div>
              {usage.removed.map(({ name, size, since }) => (
                <div key={name} className="flex flex-wrap items-center gap-2">
                  <a
                    href={`/api/images/${name}?download`}
                    download
                    aria-label="Download removed image"
                  >
                    <img
                      className="size-12 rounded-lg object-cover"
                      src={`/api/images/${name}`}
                      loading="lazy"
                      alt=""
                    />
                  </a>
                  <div className="me-auto text-xs text-muted-foreground">
                    {amount(size)}
                    <br />
                    {new Date(since).toLocaleDateString()}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => recover(name)}
                  >
                    Restore
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Permanently delete this image? Undo and restoring an older outline will no longer bring it back.",
                        )
                      )
                        refresh(name);
                    }}
                  >
                    Delete now
                  </Button>
                </div>
              ))}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
