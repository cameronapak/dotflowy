import { APP_VERSION } from "./version";

/**
 * The ChatGPT widget: one frame of the real app at `/embed` (ADR 0101). The
 * widget only relays. It hands the frame the show tool's single-use ticket,
 * the host's display mode, and a fresh ticket when the first one has been
 * spent or has expired. Outline data never passes through it.
 */
export const APP_ORIGIN = "https://app.dotflowy.com";

export function widgetAssets(app: string) {
  const widgetResource = {
    uri: "ui://dotflowy/outline-v3.html",
    name: "Dotflowy",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        domain: app,
        prefersBorder: true,
        csp: { frameDomains: [app], connectDomains: [], resourceDomains: [] },
      },
    },
  };
  const widgetHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;height:100%;font:14px/1.4 system-ui,sans-serif;color:#555}
iframe{display:block;border:0;width:100%;height:100%}
#note{padding:16px}
#expand{position:fixed;right:10px;bottom:10px;border:1px solid #0002;border-radius:999px;padding:4px 12px;background:#fff;color:#222;font:inherit;cursor:pointer}
@media (prefers-color-scheme:dark){html,body{color:#bbb}#expand{background:#222;color:#eee;border-color:#fff3}}
</style></head><body>
<div id="note">Opening Dotflowy...</div>
<button id="expand" type="button" hidden>Expand</button>
<script>
(() => {
  const APP = ${JSON.stringify(app)};
  const note = document.getElementById("note");
  const expand = document.getElementById("expand");
  const pending = new Map();
  let counter = 0, host = null, view = null, frame = null, retried = false;
  let mode = "inline", modes = ["inline"];
  const post = (message) => parent.postMessage(message, host || "*");
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++counter;
    pending.set(id, { resolve, reject });
    post({ jsonrpc: "2.0", id, method, params });
  });
  const show = (text) => { note.textContent = text; note.hidden = false; };
  const tell = (ticket) => frame && frame.contentWindow.postMessage(
    { type: "dotflowy:embed", displayMode: mode, ticket }, APP);
  const render = () => {
    expand.hidden = !frame || mode !== "inline" || !modes.includes("fullscreen");
    tell();
  };
  const context = (value) => {
    if (!value) return;
    if (value.displayMode) mode = value.displayMode;
    if (Array.isArray(value.availableDisplayModes)) modes = value.availableDisplayModes;
    render();
  };
  const open = (embed) => {
    if (frame || !embed || typeof embed.path !== "string") return;
    view = embed;
    frame = document.createElement("iframe");
    frame.title = "Dotflowy";
    frame.allow = "clipboard-read; clipboard-write";
    frame.src = APP + embed.path;
    note.hidden = true;
    document.body.append(frame);
    render();
    if (embed.fullscreen && modes.includes("fullscreen")) expand.click();
  };
  // The tool result's ticket is single-use and short-lived. A reopened
  // conversation replays it, so ask once for a fresh one.
  const refresh = async () => {
    if (retried) return show("Dotflowy could not sign in. Ask ChatGPT to show it again.");
    retried = true;
    try {
      const result = await request("tools/call", { name: "embed_ticket", arguments: {} });
      tell(result && result._meta && result._meta.embed && result._meta.embed.ticket);
    } catch (error) {
      show("Dotflowy could not sign in. " + error.message);
    }
  };
  addEventListener("message", (event) => {
    const message = event.data;
    if (frame && event.source === frame.contentWindow) {
      if (event.origin !== APP || !message) return;
      if (message.type === "dotflowy:embed-ready") tell(view.ticket);
      if (message.type === "dotflowy:embed-expired") void refresh();
      if (message.type === "dotflowy:embed-signed-in") retried = false;
      return;
    }
    if (event.source !== parent || !message || message.jsonrpc !== "2.0") return;
    if (host && event.origin !== host) return;
    if (message.id && !message.method && pending.has(message.id)) {
      host = host || event.origin;
      const reply = pending.get(message.id);
      pending.delete(message.id);
      if (message.error || (message.result && message.result.isError))
        reply.reject(new Error((message.error && message.error.message) ||
          (message.result.content && message.result.content[0] && message.result.content[0].text) ||
          "Request declined."));
      else reply.resolve(message.result || {});
      return;
    }
    if (!host) return;
    if (message.method === "ui/notifications/tool-result")
      open(message.params && message.params._meta && message.params._meta.embed);
    if (message.method === "ui/notifications/host-context-changed") context(message.params);
  });
  expand.addEventListener("click", () => {
    request("ui/request-display-mode", { mode: "fullscreen" })
      .then((result) => context({ displayMode: result.mode }))
      .catch(() => {});
  });
  request("ui/initialize", {
    appInfo: { name: "Dotflowy", version: ${JSON.stringify(APP_VERSION)} },
    appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    protocolVersion: "2026-01-26",
  }).then((result) => {
    context(result.hostContext);
    post({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
    post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 480 } });
  }).catch((error) => show("Could not open Dotflowy. " + error.message));
})();
</script></body></html>`;

  return { widgetHtml, widgetResource };
}
export const { widgetResource, widgetHtml } = widgetAssets(APP_ORIGIN);
