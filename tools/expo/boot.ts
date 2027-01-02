import type { DOMImperativeFactory } from "expo/dom";

import * as z from "zod/mini";

import type { nodes, ServiceRequest, services } from "./transport";

import { EMBED_FRAME_ORIGINS, YOUTUBE_FRAME_PAGE } from "./embed-frames";
import { installDemoBackend } from "./generated/editor";

const writeSchema = z.object({
  method: z.enum(["POST", "PATCH"]),
  body: z.string(),
  timeline: z.nullable(z.string()),
});
export type Write = z.infer<typeof writeSchema>;

export type SharedFileEntry = {
  name: string;
  type: string;
  size: number;
  image: boolean;
  data?: string;
  error?: string;
};

export type Bridge = {
  account: string;
  confirmDelete: (name: string) => Promise<boolean>;
  openUrl: (url: string) => Promise<void>;
  signOut: () => Promise<void>;
  plugins: (request: ServiceRequest) => ReturnType<typeof services.service>;
  cancelUpload: (id: string) => Promise<void>;
  archive: () => Promise<void>;
  pdf: (token: string, data: string) => Promise<boolean>;
  share: (name: string, data: string) => Promise<void>;
  pick: (
    photos: boolean,
    multiple: boolean,
  ) => Promise<{ name: string; type: string; data: string }[]>;
  sharedFiles: (id: string) => Promise<SharedFileEntry[]>;
  write: (entry: Write) => ReturnType<typeof nodes>;
  stream: (
    ...args:
      | [id: string, action: "open" | "close"]
      | [id: string, action: "send", data: string]
  ) => Promise<void>;
};
// The editor owns the hello, cursor and reconnect loop. Native owns the socket.
let receive: DOMImperativeFactory[string] | undefined;
export const frame: DOMImperativeFactory[string] = (...args) =>
  receive?.(...args);

export async function boot({
  account,
  confirmDelete,
  openUrl,
  signOut,
  write,
  stream,
  plugins,
  cancelUpload,
  archive,
  pdf,
  pick,
  share,
  sharedFiles,
}: Bridge) {
  const demo = account === "demo";
  // Give URL constructors an absolute base. Only the bridge resolves it.
  const services = "https://editor.invalid";
  async function select(photos: boolean, multiple: boolean) {
    if (demo) {
      window.alert("Attachments need the simulator’s local server.");
      return [];
    }
    const selected = await pick(photos, multiple);
    return Promise.all(
      selected.map(async ({ name, type, data }) => {
        const bytes = await network(
          `data:application/octet-stream;base64,${data}`,
        );
        return new File([await bytes.blob()], name, { type });
      }),
    );
  }
  Object.defineProperty(window, "labPick", { value: select });
  Object.defineProperty(window, "labSharedFiles", {
    value: async (id: string) => {
      const entries = await sharedFiles(id);
      if (demo) {
        if (entries.length)
          window.alert("Attachments need the simulator’s local server.");
        return [];
      }
      return Promise.all(
        entries.map(async ({ name, type, size, image, data, error }) => {
          if (data === undefined) {
            const file = new File([], name, {
              type: error ? "application/octet-stream" : type,
            });
            if (file.size !== size)
              Object.defineProperty(file, "size", { value: size });
            return { file, imageOnly: image, error };
          }
          const response = await network(
            `data:application/octet-stream;base64,${data}`,
          );
          const file = new File([await response.blob()], name, { type });
          if (file.size !== size)
            Object.defineProperty(file, "size", { value: size });
          return { file, imageOnly: image, error };
        }),
      );
    },
  });
  Object.defineProperty(window, "labDelete", { value: confirmDelete });
  Object.defineProperty(window, "labOpenUrl", { value: openUrl });
  Object.defineProperty(window, "labSignOut", { value: signOut });
  Object.defineProperty(window, "labServices", { value: services });
  const network = window.fetch.bind(window);
  // WKWebView does not implement the browser download shelf. Only export
  // blobs from the file viewer and this session's own attachment URLs.
  async function encoded(url: string) {
    if (!url.startsWith("blob:") && !url.startsWith(services + "/api/images/"))
      throw new Error("Invalid file");
    const response = await fetch(url, { redirect: "error" });
    if (!response.ok) throw new Error("Download failed");
    return base64(await response.blob());
  }
  function base64(blob: Blob) {
    const reader = new FileReader();
    return new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function download(link: { href: string; download?: string }) {
    if (new URL(link.href).pathname === "/api/images/export.zip")
      return archive();
    await share(
      link.download ||
        new URL(link.href).pathname.split("/").pop() ||
        "Attachment",
      await encoded(link.href),
    );
  }
  Object.defineProperty(window, "labDownload", { value: download });
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  // Embed players are the only frames; X's widget script stays blocked.
  policy.content = `script-src 'self'; object-src 'none'; frame-src ${YOUTUBE_FRAME_PAGE} ${EMBED_FRAME_ORIGINS.join(" ")}; connect-src blob: data:`;
  document.head.append(policy);
  if (demo) {
    installDemoBackend();
    return async () => {
      throw new Error("PDF attachments need the simulator’s local server.");
    };
  }
  class SyncSocket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    id = crypto.randomUUID();
    constructor(url: string) {
      super();
      if (!url.includes("/api/sync")) throw new Error("Unexpected socket");
      receive = (id, type, data) => {
        if (
          id !== this.id ||
          (type !== "open" && type !== "message" && type !== "close")
        )
          return;
        if (type === "open") this.readyState = 1;
        if (type === "close") this.readyState = 3;
        this.dispatchEvent(
          type === "message"
            ? new MessageEvent(type, { data })
            : type === "close"
              ? new CloseEvent(type, { code: 1006 })
              : new Event(type),
        );
      };
      void stream(this.id, "open");
    }
    send(data: string) {
      void stream(this.id, "send", data);
    }
    close() {
      this.readyState = 3;
      void stream(this.id, "close");
    }
  }
  Object.defineProperty(window, "WebSocket", {
    value: SyncSocket,
    configurable: true,
  });
  // upload.tsx needs upload progress, so it uses XMLHttpRequest. Native cannot
  // report progress yet: run the request through the fetch bridge instead.
  type Progress = { onprogress: ((event: ProgressEvent) => void) | null };
  class BridgeRequest {
    upload: Progress = { onprogress: null };
    responseType = "";
    timeout = 0;
    status = 0;
    response: unknown;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    #method = "GET";
    #url = "";
    #headers = new Headers();
    #controller = new AbortController();
    open(method: string, url: string) {
      this.#method = method;
      this.#url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.#headers.set(name, value);
    }
    abort() {
      this.#controller.abort();
    }
    send(body: Blob | null) {
      const limit = AbortSignal.timeout(this.timeout || 60_000);
      void window
        .fetch(this.#url, {
          method: this.#method,
          headers: this.#headers,
          body,
          signal: AbortSignal.any([this.#controller.signal, limit]),
        })
        .then(async (reply) => {
          this.response = await reply.json().catch(() => null);
          this.status = reply.status;
        })
        .then(
          () => this.onload?.(),
          () => {
            if (this.#controller.signal.aborted) this.onabort?.();
            else if (limit.aborted) this.ontimeout?.();
            else this.onerror?.();
          },
        );
    }
  }
  Object.defineProperty(window, "XMLHttpRequest", {
    value: BridgeRequest,
    configurable: true,
  });
  // Only retry the exact live request with the original Worker receipt. The
  // editor serializes sends. Never replace an unresolved write with a newer one.
  const key = `probe:${account}`;
  async function send(entry: Write) {
    const { status, text } = await write(entry);
    if (status === 200 && Number.isInteger(JSON.parse(text).seq)) {
      localStorage.removeItem(key);
    } else if (
      (status === 403 && JSON.parse(text).error === "node_limit") ||
      (status === 409 && JSON.parse(text).error === "stale_outline") ||
      (status === 423 && JSON.parse(text).error === "node_locked")
    ) {
      localStorage.setItem(`${key}:refused:${crypto.randomUUID()}`, entry.body);
      localStorage.removeItem(key);
    }
    return new Response(text, { status });
  }
  const pending = localStorage.getItem(key);
  if (pending) {
    await send(writeSchema.parse(JSON.parse(pending)));
    if (localStorage.getItem(key))
      throw new Error("Unresolved save. Review before continuing.");
  }
  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname: path, search, protocol } = new URL(request.url);
    if (protocol === "blob:" || protocol === "data:") return network(request);
    if (
      protocol !== "file:" &&
      !request.url.startsWith(services + "/api/images")
    )
      return new Response(null, { status: 403 });
    if (path !== "/api/nodes" && path.startsWith("/api/")) {
      request.signal.throwIfAborted();
      const upload = request.headers.get("x-dotflowy-upload-id") ?? undefined;
      const input: ServiceRequest = {
        path: path + search,
        method: request.method,
        upload,
        type: request.headers.get("content-type") ?? undefined,
        filename: request.headers.get("x-dotflowy-filename") ?? undefined,
        body:
          request.method === "GET"
            ? undefined
            : upload
              ? await base64(await request.blob())
              : await request.text(),
      };
      // Encoding large files yields to the Cancel button. Never start an
      // upload that was cancelled while WebKit was reading the blob.
      request.signal.throwIfAborted();
      const cancel = () => {
        if (upload) void cancelUpload(upload);
      };
      if (upload)
        request.signal.addEventListener("abort", cancel, { once: true });
      const reply = await plugins(input).finally(() =>
        request.signal.removeEventListener("abort", cancel),
      );
      // A late success after Cancel belongs to the queue's storage warning.
      if (!upload) request.signal.throwIfAborted();
      const body = reply.binary
        ? await (
            await network(`data:application/octet-stream;base64,${reply.body}`)
          ).blob()
        : reply.body;
      return new Response(reply.status === 204 ? null : body, {
        status: reply.status,
        headers: { "content-type": reply.type },
      });
    }
    if (
      path !== "/api/nodes" ||
      (request.method !== "POST" && request.method !== "PATCH")
    )
      return new Response("{}", { status: 404 });
    const body = await request.text();
    const parsed = JSON.parse(body);
    const entry: Write = {
      method: request.method,
      body,
      timeline: request.headers.get("x-dotflowy-timeline"),
    };
    const prior = localStorage.getItem(key);
    if (prior && prior !== JSON.stringify(entry))
      throw new Error("Previous save pending");
    if (!parsed.batchId && !parsed.receipt?.id) {
      // History restores use a sequence guard instead of a receipt. Send
      // once, never journal: a replay after commit would look stale.
      const restore =
        Array.isArray(parsed.ops) &&
        Number.isSafeInteger(parsed.expectedSeq) &&
        parsed.expectedSeq >= 0;
      if (entry.method !== "POST" || !(restore || Array.isArray(parsed.nodes)))
        throw new Error("Missing receipt");
      const { status, text } = await write(entry);
      return new Response(text, { status });
    }
    localStorage.setItem(key, JSON.stringify(entry));
    return send(entry);
  };
  return async (token: string, url: string) => {
    if (!(await pdf(token, await encoded(url)))) throw new Error("Invalid PDF");
  };
}
