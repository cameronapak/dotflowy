import { APP_VERSION } from "./version";

// Hosts cache the template by URI, so bump it when its metadata or HTML changes.
export const widgetUri = "ui://dotflowy/outline-v8.html";

export function widgetAssets(app: string) {
  const widgetResource = {
    uri: widgetUri,
    name: "Dotflowy editor",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        domain: app,
        prefersBorder: true,
        csp: { frameDomains: [app], resourceDomains: [], connectDomains: [] },
      },
      "openai/ui": {
        availableDisplayModes: ["inline", "fullscreen"],
        preferredDisplayMode: "inline",
      },
      // ChatGPT's compatibility keys for the same settings. Without an
      // allowed frame domain, the widget sandbox blocks the app frame before
      // it makes any request.
      "openai/widgetDomain": app,
      "openai/widgetCSP": {
        frame_domains: [app],
        resource_domains: [],
        connect_domains: [],
      },
    },
  };
  // The host owns the display-mode controls. The frame fills whatever size it grants.
  const widgetHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}body{font:14px system-ui;color-scheme:light dark}p{padding:16px;white-space:pre-wrap;overflow-wrap:anywhere}</style></head>
<body><p role="status">Opening Dotflowy…</p><script>
const app = ${JSON.stringify(app)};
let host, frame, ticket, fullscreen = false, loaded = false, refreshed = false;
// Each fallback names the step that failed, so a report from one device says
// where the view stopped: the host handshake, the tool result, the frame load,
// or sign-in.
const timeout = setTimeout(() => fallback(
  !host ? 'ChatGPT did not start this view.'
  : !frame ? 'This view received no Dotflowy result (result _meta: ' + seen
    + '; window.openai: ' + (window.openai ? keys(window.openai.toolResponseMetadata) : 'absent') + ').'
  : !loaded ? 'Dotflowy did not load inside this view.'
  : 'Dotflowy did not finish signing in.'), 20000);
function send(method, params, id) {
  // Unlike JSON serialization, postMessage preserves an undefined id.
  const message = {jsonrpc:'2.0', method, params};
  if (id !== undefined) message.id = id;
  parent.postMessage(message, host && host !== 'null' ? host : '*');
}
function fallback(text) {
  clearTimeout(timeout);
  const p = document.createElement('p');
  p.textContent = (text ? text + ' ' : '') + (fullscreen ? 'Reopen Dotflowy to try again.' : 'Use the text result in this conversation.');
  document.body.replaceChildren(p);
}
function deliver(reason) {
  clearTimeout(timeout);
  if (!ticket) return fallback(reason || 'Dotflowy could not sign in.');
  frame.contentWindow.postMessage({type:'dotflowy-ticket', ticket}, app);
  ticket = undefined;
}
function open(view) {
  if (frame || !view?.ticket) return;
  const url = new URL('/embed/' + encodeURIComponent(view.nodeId ?? ''), app);
  if (!url.pathname.startsWith('/embed/')) return fallback('This result has an invalid view.');
  if (view.query) url.searchParams.set('q', view.query);
  ticket = view.ticket;
  frame = document.createElement('iframe');
  frame.title = 'Dotflowy outline';
  frame.src = url.href;
  document.body.replaceChildren(frame);
}
// ChatGPT web replaces the notification's _meta with its own keys and does
// not resend the result after a remount. window.openai.toolResponseMetadata
// keeps the whole MCP result, wrapped in mcp_tool_result or call_tool_result.
function viewIn(m) {
  return [m?._meta, m?.mcp_tool_result?._meta, m?.call_tool_result?._meta,
    m?.call_tool_result?.mcp_tool_result?._meta, m].find(v => v?.ticket);
}
// Key names only, never values: the fallback names what the host delivered.
const keys = o => o && typeof o === 'object' ? Object.keys(o).join(',') || 'empty' : typeof o;
let seen = 'none';
const fromOpenAI = () => open(viewIn(window.openai?.toolResponseMetadata));
addEventListener('openai:set_globals', fromOpenAI);
addEventListener('message', event => {
  const msg = event.data;
  if (frame && event.source === frame.contentWindow && event.origin === app) {
    if (msg === 'dotflowy-ready') loaded = true;
    if (msg === 'dotflowy-ready' && ticket) deliver();
    // Each signed-in session may renew once, so a 30-minute session keeps going.
    if (msg === 'dotflowy-signed-in') refreshed = false;
    if (msg === 'dotflowy-expired') {
      if (refreshed) return fallback('Dotflowy could not sign in again.');
      refreshed = true;
      send('tools/call', {name:'refresh_embed', arguments:{}}, 2);
    }
    return;
  }
  if (event.source !== parent || msg?.jsonrpc !== '2.0' || (host && host !== event.origin)) return;
  if (!host && msg.id === 1 && msg.result) {
    host = event.origin;
    send('ui/notifications/initialized', {});
    fullscreen = msg.result.hostContext?.displayMode === 'fullscreen';
    if (!fullscreen) send('ui/notifications/size-changed', {height:480});
    fromOpenAI();
  } else if (msg.method === 'ui/notifications/tool-result') {
    // Accepted before the handshake reply too: a host may send the result
    // first, and dropping it leaves the view empty.
    seen = keys(msg.params?._meta);
    open(viewIn(msg.params) ?? viewIn(window.openai?.toolResponseMetadata));
    // In ChatGPT the ticket may still arrive through openai:set_globals.
    if (!frame && host && !window.openai)
      fallback(msg.params?.content?.[0]?.text || 'This result has no Dotflowy sign-in ticket.');
  } else if (host && refreshed && msg.id === 2 && !msg.method) {
    ticket = viewIn(msg.result)?.ticket;
    deliver(msg.error?.message || msg.result?.content?.[0]?.text);
  }
});
fromOpenAI();
send('ui/initialize', {appInfo:{name:'Dotflowy',version:${JSON.stringify(APP_VERSION)}},
  appCapabilities:{availableDisplayModes:['inline','fullscreen']}, protocolVersion:'2026-01-26'}, 1);
</script></body></html>`;
  return { widgetHtml, widgetResource };
}
