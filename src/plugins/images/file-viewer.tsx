import { Effect, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { useCallback, useEffect, useRef, useState } from "react";

import { hasNativeHost, nativeHost, NativeView } from "@/host/native";
import { CloseIcon, DownloadIcon } from "@/lib/icons";

import { firstUserId } from "../../data/outline-api";
import { appRuntime } from "../../data/runtime";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "../kit";

declare module "@/host/native" {
  interface NativeViews {
    fileViewer: {
      label: string;
      download: {
        progress: string | null;
        failed: boolean;
        start: () => void;
        cancel: () => void;
      };
      close: () => void;
    };
    pdfPreview: {
      url: string | null;
      failed: () => void;
    };
  }
}

const readFile = Effect.fn("Files.read")(
  function* (name: string, progress?: (percent: number) => void) {
    if (!firstUserId) return yield* Effect.fail("unavailable" as const);
    const response = yield* HttpClient.get(
      new URL(`/api/images/${name}`, location.href),
      {
        headers: { "x-dotflowy-expected-account": firstUserId },
      },
    );
    if (
      response.status !== 200 ||
      response.headers["content-type"]?.split(";")[0] !==
        "application/octet-stream"
    ) {
      return yield* Effect.fail(
        response.status === 404
          ? ("unavailable" as const)
          : ("failed" as const),
      );
    }
    const total = Number(response.headers["content-length"]);
    const parts: BlobPart[] = [];
    let loaded = 0;
    yield* Stream.runForEach(response.stream, (chunk) =>
      Effect.sync(() => {
        parts.push(Uint8Array.from(chunk));
        loaded += chunk.length;
        if (total > 0)
          progress?.(Math.min(99, Math.floor((100 * loaded) / total)));
      }),
    );
    if (total > 0 && loaded !== total)
      return yield* Effect.fail("failed" as const);
    return new Blob(parts, { type: "application/octet-stream" });
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, {
    redirect: "error",
    cache: "no-store",
  }),
);

function handOff(blob: Blob, name: string) {
  const host = nativeHost();
  if (host) {
    const href = URL.createObjectURL(blob);
    void host
      .saveFile({ href, name })
      .catch(() => window.alert("Could not save attachment."))
      .finally(() => URL.revokeObjectURL(href));
    return;
  }
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    // The browser can still be opening the URL after click returns.
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
}

export function useDownload(name: string, filename: string) {
  const request = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<
    "idle" | "failed" | "requesting" | number
  >("idle");
  useEffect(() => () => request.current?.abort(), []);

  function start() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("requesting");
    appRuntime.runFork(
      readFile(name, setStatus).pipe(
        Effect.flatMap((blob) => Effect.try(() => handOff(blob, filename))),
        Effect.match({
          onSuccess: () => setStatus("idle"),
          onFailure: () => setStatus("failed"),
        }),
        Effect.ensuring(
          Effect.sync(() => {
            if (request.current === controller) request.current = null;
          }),
        ),
      ),
      { signal: controller.signal },
    );
  }

  function cancel() {
    request.current?.abort();
    request.current = null;
    setStatus("idle");
  }

  const progress =
    status === "idle" || status === "failed"
      ? null
      : status === "requesting"
        ? "Downloading…"
        : `${status}%`;
  return { start, cancel, progress, failed: status === "failed" };
}

type Download = ReturnType<typeof useDownload>;

const recoverySize = "max-md:min-h-11 pointer-coarse:min-h-11";

export function DownloadError({
  download,
  focusTarget,
}: {
  download: Download;
  focusTarget: React.RefObject<HTMLElement | null>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span role="alert" className="text-muted-foreground">
        Couldn’t download file.
      </span>
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          className={recoverySize}
          onClick={() => {
            focusTarget.current?.focus();
            download.start();
          }}
        >
          Retry
        </Button>
        <Button
          variant="ghost"
          className={recoverySize}
          onClick={() => {
            focusTarget.current?.focus();
            download.cancel();
          }}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}

const previewPdf = Effect.fn("Files.previewPdf")(function* (name: string) {
  if (!hasNativeHost() && !navigator.pdfViewerEnabled)
    return yield* Effect.fail("unsupported" as const);
  const bytes = yield* readFile(name);
  // Neither the display name nor a server MIME type authorizes inline content.
  const header = yield* Effect.tryPromise(() => bytes.slice(0, 5).text());
  if (header !== "%PDF-") return yield* Effect.fail("unsupported" as const);
  return bytes.slice(0, bytes.size, "application/pdf");
});

const messages = {
  loading: "Loading preview…",
  offline: "Offline. Reconnect to preview this file.",
  unavailable: "File unavailable.",
  unsupported: "Can’t preview this PDF here. Download it to open it instead.",
  failed: "Couldn’t load preview.",
};

function PdfPreview({
  name,
  label,
  close,
}: {
  name: string;
  label: string;
  close: React.RefObject<HTMLButtonElement | null>;
}) {
  const retryButton = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<
    { phase: keyof typeof messages } | { phase: "viewing"; url: string }
  >({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    appRuntime.runFork(
      previewPdf(name).pipe(
        Effect.match({
          onSuccess: (pdf) => {
            url = URL.createObjectURL(pdf);
            setState({ phase: "viewing", url });
          },
          onFailure: (error) =>
            setState({
              phase:
                error === "unsupported" || error === "unavailable"
                  ? error
                  : navigator.onLine
                    ? "failed"
                    : "offline",
            }),
        }),
      ),
      { signal: controller.signal },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [name, attempt]);
  const retry = useCallback(() => {
    if (document.activeElement === retryButton.current) close.current?.focus();
    setState({ phase: "loading" });
    setAttempt((previous) => previous + 1);
  }, [close]);
  useEffect(() => {
    if (state.phase !== "offline" && state.phase !== "failed") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state.phase, retry]);
  return (
    <>
      <NativeView
        name="pdfPreview"
        model={{
          url: state.phase === "viewing" ? state.url : null,
          failed: () => setState({ phase: "failed" }),
        }}
      />
      {state.phase !== "viewing" ? (
        <div
          role="status"
          className="m-auto flex flex-col items-center gap-3 text-muted-foreground"
        >
          {messages[state.phase]}
          {state.phase !== "loading" && state.phase !== "unsupported" && (
            <Button
              ref={retryButton}
              variant="outline"
              className={recoverySize}
              onClick={retry}
            >
              Retry
            </Button>
          )}
        </div>
      ) : hasNativeHost() ? null : (
        <iframe
          className="min-h-0 w-full flex-1 rounded-xl"
          title={label}
          src={state.url}
          onError={() => setState({ phase: "failed" })}
        />
      )}
    </>
  );
}

export function FileViewer({
  name,
  label,
  download,
  onClose,
  invoker,
}: {
  name: string;
  label: string;
  download: Download;
  onClose: () => void;
  invoker: React.RefObject<HTMLButtonElement | null>;
}) {
  const close = useRef<HTMLButtonElement>(null);
  return (
    <>
      <NativeView
        name="fileViewer"
        model={{ label, download, close: onClose }}
      />
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent
          data-native-panel={hasNativeHost() ? "" : undefined}
          appearance="fullscreen"
          showCloseButton={false}
          finalFocus={invoker}
          className="overscroll-contain md:h-[90dvh] md:max-w-4xl motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        >
          <div className="flex shrink-0 items-center gap-2">
            <DialogTitle className="max-h-[20dvh] min-w-0 flex-1 overflow-auto leading-snug wrap-anywhere">
              {label}
            </DialogTitle>
            {!download.failed && (
              <Button
                data-native-action={hasNativeHost() ? "" : undefined}
                variant="ghost"
                size="lg"
                className={recoverySize}
                onClick={download.progress ? download.cancel : download.start}
              >
                {!download.progress && (
                  <DownloadIcon data-icon="inline-start" />
                )}
                {download.progress ? "Cancel download" : "Download"}
              </Button>
            )}
            <DialogClose
              ref={close}
              data-native-action={hasNativeHost() ? "" : undefined}
              aria-label="Close"
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  className="pointer-coarse:size-11"
                />
              }
            >
              <CloseIcon />
            </DialogClose>
          </div>
          {download.progress && (
            <span className="text-muted-foreground tabular-nums">
              {download.progress}
            </span>
          )}
          {download.failed && (
            <DownloadError download={download} focusTarget={close} />
          )}
          <PdfPreview name={name} label={label} close={close} />
        </DialogContent>
      </Dialog>
    </>
  );
}
