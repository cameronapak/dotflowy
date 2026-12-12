import { useMatches } from "@tanstack/react-router";
import { Schema } from "effect";
import { useEffect, useState, type ReactNode } from "react";

import { outlineApi } from "../data/outline-api";
import { InlineEmbed } from "./inline-embed";

const isTicket = Schema.is(
  Schema.Struct({
    type: Schema.Literal("dotflowy-ticket"),
    ticket: Schema.String,
  }),
);
const isSession = Schema.is(
  Schema.Struct({ ttl: Schema.Finite, writable: Schema.Boolean }),
);

export function EmbedGate({
  children,
  opening,
}: {
  children: ReactNode;
  opening: ReactNode;
}) {
  const [inline, setInline] = useState(true);
  const route = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const [state, setState] = useState<
    "opening" | "ready" | "failed" | "readonly" | "expired"
  >(parent === window ? "failed" : "opening");
  useEffect(() => {
    if (parent === window) return;
    let busy = false;
    let renew: number | undefined;
    let timer = window.setTimeout(() => setState("failed"), 15000);
    async function receive(event: MessageEvent<unknown>) {
      if (event.source !== parent) return;
      if (
        event.data === "dotflowy-inline" ||
        event.data === "dotflowy-fullscreen"
      ) {
        setInline(event.data === "dotflowy-inline");
        return;
      }
      if (busy || !isTicket(event.data)) return;
      busy = true;
      try {
        const response = await fetch(`${outlineApi}/redeem`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ticket: event.data.ticket }),
        });
        if (response.status === 401) {
          parent.postMessage("dotflowy-expired", "*");
          return;
        }
        if (!response.ok) return setState("failed");
        // Confirm that this webview actually retained the partitioned cookie.
        const status = await fetch(`${outlineApi}/status`);
        if (!status.ok) return setState("failed");
        const session: unknown = await status.json();
        if (!isSession(session)) return setState("failed");
        // Ask for a fresh ticket a minute before the session ends (never in
        // its first half), so an open editor keeps working. A redeemed ticket
        // replaces this frame's cookie.
        const left = session.ttl;
        window.clearTimeout(timer);
        window.clearTimeout(renew);
        renew = window.setTimeout(
          () => parent.postMessage("dotflowy-expired", "*"),
          Math.max(left / 2, left - 60_000),
        );
        timer = window.setTimeout(() => setState("expired"), left);
        setState(session.writable ? "ready" : "readonly");
        parent.postMessage("dotflowy-signed-in", "*");
      } catch {
        setState("failed");
      } finally {
        busy = false;
      }
    }
    window.addEventListener("message", receive);
    parent.postMessage("dotflowy-ready", "*");
    return () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer);
      window.clearTimeout(renew);
    };
  }, []);
  if (
    (state === "ready" || state === "readonly") &&
    (route === "/embed/{-$nodeId}" || route === "/" || route === "/$nodeId")
  ) {
    return (
      <InlineEmbed value={inline}>
        {state === "ready" ? (
          children
        ) : (
          <>
            <p
              role="status"
              className="px-6 pt-3 text-sm text-muted-foreground"
            >
              Read only
            </p>
            <div className="h-full" inert>
              {children}
            </div>
          </>
        )}
      </InlineEmbed>
    );
  }
  if (state === "opening") return opening;
  return (
    <p role="status" className="p-6">
      {state === "expired"
        ? "This session ended. Reopen the outline in chat."
        : "This view is unavailable. Use the text result in chat."}
    </p>
  );
}
