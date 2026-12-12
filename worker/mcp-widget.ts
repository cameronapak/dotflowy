// Only static, trusted editor assets load from the app. Account data travels
// through the MCP bridge, never through a nested frame or a cookie.
export function widgetAssets(app: string) {
  const widgetResource = {
    uri: "ui://dotflowy/outline-v2.html",
    name: "Dotflowy editor",
    mimeType: "text/html;profile=mcp-app",
    _meta: { ui: { csp: { resourceDomains: [app], connectDomains: [] } } },
  };
  const widgetHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<base href="${app}/">
<link rel="stylesheet" href="${app}/mcp-editor/v2.css">
</head><body><div id="editor">Opening Dotflowy...</div>
<script src="${app}/mcp-editor/v2.js"></script></body></html>`;

  return { widgetHtml, widgetResource };
}
export const { widgetResource, widgetHtml } = widgetAssets(
  "https://app.dotflowy.com",
);
