import { expect, test } from "@playwright/test";

import { createNode } from "../src/data/tree";
import { widgetAssets } from "../worker/mcp-widget";

test("a view renews its ticket when reopened and before its session ends, keeping the live editor", async ({
  page,
  baseURL,
}) => {
  const { widgetHtml } = widgetAssets("https://app.dotflowy.test");
  await page.route("https://app.dotflowy.test/**", async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await page.request.get(`${baseURL}${pathname}${search}`);
    await route.fulfill({ response });
  });
  const tickets: string[] = [];
  let statuses = 0;
  const accountRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/auth/"))
      accountRequests.push(request.url());
  });
  await page.route("**/widget-host", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.route("**/api/embed/*/redeem", (r) => {
    tickets.push(r.request().postDataJSON().ticket);
    if (tickets.length === 1) return r.fulfill({ status: 401 });
    const path = new URL(".", r.request().url()).pathname;
    return r.fulfill({
      status: 204,
      headers: {
        "set-cookie": `__Secure-df-embed=fixture; Path=${path}; Secure; HttpOnly; SameSite=None; Partitioned`,
      },
    });
  });
  await page.route("**/api/embed/*/status", async (r) => {
    const cookie = await r.request().headerValue("cookie");
    if (!cookie?.includes("__Secure-df-embed=fixture"))
      return r.fulfill({ status: 401 });
    // The first session is about to end, so the frame renews it; the
    // renewed one runs the full 30 minutes.
    statuses += 1;
    return r.fulfill({
      json: { ttl: statuses === 1 ? 2000 : 1_800_000, writable: true },
    });
  });
  await page.route("**/api/embed/*/kv?*", (r) => r.fulfill({ json: [] }));
  await page.routeWebSocket("**/api/embed/*/sync", (ws) =>
    ws.onMessage(() =>
      ws.send(
        JSON.stringify({
          type: "snapshot",
          seq: 1,
          nodes: [
            createNode({ id: "a", text: "Launch checklist" }),
            createNode({
              id: "b",
              parentId: "a",
              text: "Draft the release notes",
              isTask: true,
            }),
            createNode({
              id: "c",
              parentId: "a",
              prevSiblingId: "b",
              text: "Schedule the walkthrough",
              isTask: true,
            }),
          ],
        }),
      ),
    ),
  );
  // Different top-level site from the editor, as in ChatGPT.
  await page.goto("https://chat.test/widget-host");
  await page.evaluate((html) => {
    const widget = document.createElement("iframe");
    widget.style.cssText = "width:640px;height:480px;border:0";
    let renewals = 0;
    window.addEventListener("message", ({ data }) => {
      type HostMessage =
        | {
            id: number;
            result: {
              _meta?: { ticket: string };
              mcp_tool_result?: { _meta: { ticket: string } };
            };
          }
        | {
            method: string;
            params: { _meta: { nodeId: string; ticket: string } };
          };
      const send = (body: HostMessage) =>
        widget.contentWindow!.postMessage({ jsonrpc: "2.0", ...body }, "*");
      if (data.method === "ui/initialize") send({ id: data.id, result: {} });
      // postMessage preserves an undefined id. A notification must omit it.
      if (data.method === "ui/notifications/initialized" && !("id" in data))
        send({
          method: "ui/notifications/tool-result",
          params: { _meta: { nodeId: "a", ticket: "old" } },
        });
      if (data.method === "tools/call" && data.params.name === "refresh_embed")
        send({
          id: data.id,
          result:
            renewals++ === 0
              ? { mcp_tool_result: { _meta: { ticket: "new" } } }
              : { _meta: { ticket: "new" } },
        });
    });
    widget.srcdoc = html;
    document.body.append(widget);
  }, widgetHtml);
  const app = page.frameLocator("iframe").frameLocator("iframe");
  const row = app.locator('li[data-node-id="b"] > .outline-row .node-text');
  await expect(row).toHaveText("Draft the release notes");
  // Reopened: the replayed ticket fails once and is renewed. Then the
  // session nears its end and renews again without remounting the editor.
  await expect.poll(() => tickets).toEqual(["old", "new", "new"]);
  await expect(row).toHaveText("Draft the release notes");
  const save = page.waitForRequest("**/api/embed/*/nodes");
  await page.route("**/api/embed/*/nodes", (r) =>
    r.fulfill({ json: { ok: true, seq: 2 } }),
  );
  await row.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" today");
  await row.blur();
  expect((await save).postData()).toContain("Draft the release notes today");
  // The header navigates the outline, but account pages stay in the app.
  await app.getByRole("button", { name: /^More/ }).click();
  await expect(
    app.getByRole("menuitem", { name: "Collapse all" }),
  ).toBeVisible();
  await expect(app.getByRole("menuitem", { name: "Sign out" })).toHaveCount(0);
  expect(accountRequests).toEqual([]);
});

test("the root view leaves fullscreen sizing to ChatGPT and sizes inline cards", async ({
  page,
}) => {
  const { widgetHtml } = widgetAssets("https://app.dotflowy.test");
  await page.route("https://app.dotflowy.test/embed/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<body>Outline</body>" }),
  );
  for (const mode of ["fullscreen", "inline"]) {
    await page.goto("about:blank");
    await page.evaluate(
      ({ html, mode }) => {
        const widget = document.createElement("iframe");
        widget.height = "720";
        window.addEventListener("message", ({ data, source }) => {
          if (source !== widget.contentWindow) return;
          if (data.method === "ui/initialize") {
            widget.contentWindow?.postMessage(
              {
                jsonrpc: "2.0",
                id: data.id,
                result: { hostContext: { displayMode: mode } },
              },
              "*",
            );
          }
          if (data.method === "ui/notifications/size-changed")
            widget.height = String(data.params.height);
          if (data.method === "ui/notifications/initialized")
            widget.contentWindow?.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/tool-result",
                params: { _meta: { ticket: "fixture" } },
              },
              "*",
            );
        });
        widget.srcdoc = html;
        document.body.append(widget);
      },
      { html: widgetHtml, mode },
    );
    const editor = page.frameLocator("iframe").locator("iframe");
    await expect(editor).toHaveAttribute(
      "src",
      "https://app.dotflowy.test/embed/",
    );
    await expect(editor).toHaveCSS(
      "height",
      mode === "fullscreen" ? "720px" : "480px",
    );
  }
});
