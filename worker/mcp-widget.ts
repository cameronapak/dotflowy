import { APP_VERSION } from "./version";

// Hosts cache the template by URI, so bump it when its metadata or HTML changes.
export const widgetUri = "ui://dotflowy/outline-v9.html";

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
<style>
*{box-sizing:border-box}
html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}
body{font:15px/1.5 system-ui,sans-serif;color-scheme:light dark;--ink:#171717;--muted:#595959;--paper:white;color:var(--ink)}
@media(prefers-color-scheme:dark){body:not([data-theme=light]){--ink:#f5f5f5;--muted:#bdbdbd;--paper:#171717}}
body[data-theme=dark]{--ink:#f5f5f5;--muted:#bdbdbd;--paper:#171717}
main{min-height:100%;display:grid;place-items:center;padding:clamp(16px,5vw,36px)}
section{max-width:390px;width:100%;text-align:center}
.brand{display:inline-flex;align-items:center;gap:7px;font-size:17px;font-weight:650;letter-spacing:-.5px}
h1{margin:22px 0 8px;font-size:clamp(21px,5vw,26px);line-height:1.2;letter-spacing:-.7px;text-wrap:balance}
p{margin:0;color:var(--muted);text-wrap:pretty;overflow-wrap:anywhere}
a,summary,button{font:inherit;font-size:14px;cursor:pointer;min-height:44px;display:inline-flex;align-items:center;justify-content:center;color:inherit;text-underline-offset:3px}
.action{border:0;border-radius:24px;font-weight:600;background:var(--ink);color:var(--paper);padding:0 22px;gap:9px;text-decoration:none;margin:21px 0 8px}
summary{color:var(--muted);gap:8px}
summary::-webkit-details-marker{display:none}
summary:after{content:"+";font-size:17px}
details[open] summary:after{content:"−"}
ol{font-size:14px;text-align:left;margin:0;padding:8px 0 0 24px}
li{margin-bottom:8px}
:focus-visible{outline:2px solid currentColor;outline-offset:3px}
[hidden]{display:none!important}
</style></head>
<body><main><p role="status">Opening Dotflowy…</p></main>
<template id="panel">
<main><section aria-live="polite">
<div class="brand"><svg width="26" height="26" viewBox="0 0 512 512" fill="none" aria-hidden="true">
<circle cx="256" cy="256" r="182.775" stroke-width="18.4505" stroke="currentColor"/>
<circle cx="256" cy="256" r="74.5412" fill="currentColor"/></svg>Dotflowy</div>
<h1>You’re connected to Dotflowy</h1>
<p>This account doesn’t include AI access. You can still open and edit your outline on the web.</p>
<div><button class="action" hidden>Try again</button></div>
<div><a class="action" id="web" target="_blank" rel="noopener noreferrer">Open Dotflowy <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 13 13 3M4 3h9v9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></a></div>
<div><a href="https://dotflowy.com/ai-access/" target="_blank" rel="noopener noreferrer">Learn about AI access</a></div>
<details><summary>Use another account</summary>
<ol>
<li>In ChatGPT, open Plugins and disconnect Dotflowy.</li>
<li>Open Dotflowy in your browser and sign in with the other account.</li>
<li>Reconnect in ChatGPT. Check the email before allowing access, then start a new chat.</li>
</ol></details>
</section></main>
</template><script>
const app = ${JSON.stringify(app)};
const panel = document.getElementById('panel').content;
let host, frame, ticket, fullscreen = false, loaded = false, refreshed = false;
let restricted = false, target, pending, nextId = 2, timeout;
function watch() {
  clearTimeout(timeout);
  timeout = setTimeout(() => fallback(!host ? 'Reopen Dotflowy in ChatGPT to reconnect.'
    : !frame ? 'The connection took too long. Reopen this view in ChatGPT.'
    : !loaded ? 'The editor took too long to load.' : 'Sign-in timed out.'), 20000);
}
watch();
function send(method, params, id) {
  const message = {jsonrpc:'2.0', method, params};
  if (id !== undefined) message.id = id;
  parent.postMessage(message, host && host !== 'null' ? host : '*');
}
function showPanel() {
  clearTimeout(timeout);
  frame = ticket = pending = undefined;
  loaded = false;
  const main = panel.firstElementChild.cloneNode(true);
  main.querySelector('#web').href = app;
  for (const a of main.querySelectorAll('a')) {
    a.onclick = event => {
      if (window.openai?.openExternal) {
        event.preventDefault();
        window.openai.openExternal({href:a.href});
      } else if (host) {
        event.preventDefault();
        send('ui/open-link', {url:a.href}, nextId++);
      }
    };
  }
  document.body.replaceChildren(main);
  return main;
}
function accountHelp() {
  if (restricted) return;
  restricted = true;
  target = undefined;
  showPanel();
}
function fallback(text) {
  if (restricted) return;
  const main = showPanel();
  const empty = /^No daily note for [0-9-]+[.]$/.test(text);
  main.querySelector('h1').textContent = empty ? 'No daily note yet' : 'Couldn’t open your outline';
  main.querySelector('p').textContent = text;
  if (empty) {
    main.querySelector('details').hidden = true;
    main.querySelector('a[href*="ai-access"]').hidden = true;
  } else if (host && target) {
    const retry = main.querySelector('button');
    main.querySelector('#web').className = '';
    retry.hidden = false;
    retry.onclick = () => {
      retry.disabled = true;
      retry.textContent = 'Connecting…';
      renew();
    };
  }
}
function renew() {
  refreshed = true;
  pending = nextId++;
  watch();
  send('tools/call', {name:'refresh_embed', arguments:{}}, pending);
}
function updateMode(mode) {
  if (mode === 'inline' || mode === 'fullscreen') fullscreen = mode === 'fullscreen';
  if (loaded && frame) frame.contentWindow.postMessage(fullscreen ? 'dotflowy-fullscreen' : 'dotflowy-inline', app);
}
function deliver() {
  if (!ticket || !frame) return fallback('Reopen Dotflowy to sign in again.');
  frame.contentWindow.postMessage({type:'dotflowy-ticket', ticket}, app);
  ticket = undefined;
}
function open(view) {
  if (view?.outlineAccess === 'unavailable') return accountHelp();
  if (restricted || frame || !view?.ticket) return;
  target = {nodeId:view.nodeId, query:view.query};
  const url = new URL('/embed/' + encodeURIComponent(view.nodeId ?? ''), app);
  if (!url.pathname.startsWith('/embed/')) return fallback('This view is invalid.');
  if (view.query) url.searchParams.set('q', view.query);
  ticket = view.ticket;
  frame = document.createElement('iframe');
  frame.title = 'Dotflowy outline';
  frame.src = url.href;
  watch();
  document.body.replaceChildren(frame);
}
// Hosts can wrap tool results and replace _meta. Keep the access state
// available through structured content too, including on a remount.
function viewIn(m) {
  for (const result of [m, m?.mcp_tool_result, m?.call_tool_result, m?.call_tool_result?.mcp_tool_result]) {
    for (const v of [result?.structuredContent, result?._meta, result]) {
      if (v?.outlineAccess === 'unavailable' || v?.ticket) return v;
    }
  }
}
const globals = () => viewIn(window.openai?.toolOutput) ?? viewIn(window.openai?.toolResponseMetadata);
const fromOpenAI = () => open(globals());
addEventListener('openai:set_globals', fromOpenAI);
addEventListener('message', event => {
  const msg = event.data;
  if (frame && event.source === frame.contentWindow && event.origin === app) {
    if (msg === 'dotflowy-ready') {
      loaded = true;
      updateMode();
    }
    if (msg === 'dotflowy-ready' && ticket) deliver();
    if (msg === 'dotflowy-signed-in') {
      clearTimeout(timeout);
      refreshed = false;
    }
    if (msg === 'dotflowy-expired') {
      if (refreshed) return fallback('Your session expired. Try signing in again.');
      renew();
    }
    return;
  }
  if (event.source !== parent || msg?.jsonrpc !== '2.0' || (host && host !== event.origin)) return;
  if (!host && msg.id === 1 && msg.result) {
    host = event.origin;
    send('ui/notifications/initialized', {});
    if (msg.result.hostContext?.theme) document.body.dataset.theme = msg.result.hostContext.theme;
    updateMode(msg.result.hostContext?.displayMode);
    if (!fullscreen) send('ui/notifications/size-changed', {height:480});
    fromOpenAI();
  } else if (host && msg.method === 'ui/notifications/host-context-changed') {
    if (msg.params?.displayMode) updateMode(msg.params.displayMode);
    if (msg.params?.theme) document.body.dataset.theme = msg.params.theme;
  } else if (msg.method === 'ui/notifications/tool-result') {
    // A host may deliver the result before the handshake.
    open(viewIn(msg.params) ?? globals());
    if (!frame && !restricted && host && !window.openai)
      fallback(/^No daily note for [0-9-]+[.]$/.test(msg.params?.content?.[0]?.text)
        ? msg.params.content[0].text : 'Reopen this view in ChatGPT or check your connection.');
  } else if (host && pending !== undefined && msg.id === pending && !msg.method) {
    pending = undefined;
    const view = viewIn(msg.result);
    if (view?.outlineAccess === 'unavailable') return accountHelp();
    if (!view?.ticket) return fallback('Couldn’t reconnect. Try again or check your account.');
    if (!frame) return open({...target, ticket:view.ticket});
    ticket = view.ticket;
    deliver();
  }
});
fromOpenAI();
send('ui/initialize', {appInfo:{name:'Dotflowy',version:${JSON.stringify(APP_VERSION)}},
  appCapabilities:{availableDisplayModes:['inline','fullscreen']}, protocolVersion:'2026-01-26'}, 1);
</script></body></html>`;
  return { widgetHtml, widgetResource };
}
