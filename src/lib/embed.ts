/**
 * The app framed inside ChatGPT at `/embed/<node>` (ADR 0101).
 *
 * The frame has no browser session: ChatGPT's partitioned frame cannot see
 * the app's cookies. Its parent, the Dotflowy widget, hands it a single-use
 * ticket from a show tool. This module trades the ticket for an outline-only
 * session cookie and reports the host's display mode on `<html data-embed>`,
 * so inline views hide the app chrome.
 */
import { Schema } from "effect";
import { useSyncExternalStore } from "react";

import { hasWindow } from "../env";

export const EMBED_BASE = "/embed";

const embedded =
  hasWindow() &&
  (window.location.pathname === EMBED_BASE ||
    window.location.pathname.startsWith(`${EMBED_BASE}/`));

/** True for the whole page load when the app booted under `/embed`. */
export const isEmbedBoot = () => embedded;

/** App pages the framed session cannot use: they need the browser session. */
export const EMBED_BLOCKED =
  /^\/(settings|admin|demo|mcp-consent|privacy|redeem|reset-password|share|terms)(\/|$)/;

export type EmbedState =
  | { status: "waiting" }
  | { status: "ready"; userId: string; scope: "read" | "write" }
  | { status: "failed"; message: string };

let state: EmbedState = { status: "waiting" };
const listeners = new Set<() => void>();
function update(next: EmbedState) {
  state = next;
  for (const listener of listeners) listener();
}

export const useEmbedState = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );

const Session = Schema.Struct({
  userId: Schema.String,
  scope: Schema.Literals(["read", "write"]),
});
const HostMessage = Schema.Struct({
  type: Schema.Literal("dotflowy:embed"),
  displayMode: Schema.optional(Schema.Literals(["inline", "fullscreen"])),
  ticket: Schema.optional(Schema.String),
});

/** Messages to the widget carry no secret, so any parent may read them. */
const tell = (type: string) => window.parent.postMessage({ type }, "*");

async function signIn(ticket: string) {
  const response = await fetch("/api/embed/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ticket }),
  });
  // Spent or expired: the widget asks its server once for a fresh ticket.
  if (response.status === 401) return tell("dotflowy:embed-expired");
  if (!response.ok) throw new Error(`embed sign-in: ${response.status}`);
  const session = Schema.decodeUnknownSync(Session)(await response.json());
  // A new ticket for another account must not reuse this page's data layer.
  if (state.status === "ready" && state.userId !== session.userId)
    return window.location.reload();
  update({ status: "ready", ...session });
  tell("dotflowy:embed-signed-in");
}

/** The account this page signed into. Every same-origin request names it, so
 *  the Worker refuses a session cookie another frame in ChatGPT swapped in
 *  (the partition is shared by every app's frame). */
const account = () => (state.status === "ready" ? state.userId : null);

function bindRequestsToAccount() {
  const realFetch = window.fetch.bind(window);
  const RealSocket = window.WebSocket;
  const embedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const userId = account();
    if (!userId || new URL(request.url).origin !== window.location.origin)
      return realFetch(request);
    request.headers.set("x-dotflowy-account", userId);
    const response = await realFetch(request);
    // Another frame's cookie: ask the widget for a ticket for this account.
    if (response.status === 409 && response.headers.has("x-dotflowy-embed"))
      tell("dotflowy:embed-expired");
    return response;
  };
  class EmbedSocket extends RealSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const target = new URL(url, window.location.href);
      const userId = account();
      if (userId) target.searchParams.set("account", userId);
      super(target, protocols);
    }
  }
  Object.defineProperty(window, "fetch", { value: embedFetch, writable: true });
  Object.defineProperty(window, "WebSocket", {
    value: EmbedSocket,
    writable: true,
  });
}

export function installEmbed(): void {
  const root = document.documentElement;
  root.dataset.embed = "inline";
  // A tab at /embed has no widget to sign it in. Send it to the app.
  if (window.parent === window) return window.location.replace("/");
  bindRequestsToAccount();
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = Schema.decodeUnknownOption(HostMessage)(event.data);
    if (message._tag === "None") return;
    if (message.value.displayMode)
      root.dataset.embed = message.value.displayMode;
    if (message.value.ticket)
      void signIn(message.value.ticket).catch(() =>
        update({
          status: "failed",
          message: "Dotflowy could not sign in. Ask ChatGPT to show it again.",
        }),
      );
  });
  setTimeout(() => {
    if (state.status === "waiting")
      update({
        status: "failed",
        message: "Dotflowy could not sign in. Ask ChatGPT to show it again.",
      });
  }, 20_000);
  tell("dotflowy:embed-ready");
}
