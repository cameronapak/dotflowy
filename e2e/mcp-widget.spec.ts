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
  // The same live frame can expand and collapse without signing in again.
  const resizeView = (displayMode: "inline" | "fullscreen") =>
    page.evaluate((mode) => {
      const widget = document.querySelector("iframe")!;
      widget.style.width = "375px";
      widget.contentWindow!.postMessage(
        {
          jsonrpc: "2.0",
          method: "ui/notifications/host-context-changed",
          params: { displayMode: mode },
        },
        "*",
      );
    }, displayMode);
  const today = app.getByRole("button", { name: "Today's daily note" });
  await resizeView("inline");
  await expect(
    app.getByRole("button", { name: "Search", exact: true }),
  ).toBeVisible();
  await expect(today).toHaveCount(0);
  await resizeView("fullscreen");
  await expect(today).toBeVisible();
  await resizeView("inline");
  await expect(today).toHaveCount(0);
  expect(tickets).toHaveLength(3);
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

test("account help works on mobile and desktop without opening an editor", async ({
  page,
}) => {
  const { widgetHtml } = widgetAssets("https://app.dotflowy.test");
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 640 });
    await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
    await page.goto("about:blank");
    await page.evaluate(
      ({ html, width }) => {
        document.body.style.margin = "0";
        const widget = document.createElement("iframe");
        widget.style.cssText = "display:block;width:100%;height:100vh;border:0";
        window.addEventListener("message", ({ source, data }) => {
          if (source !== widget.contentWindow) return;
          const send = (msg: WidgetHostMessage) =>
            widget.contentWindow?.postMessage({ jsonrpc: "2.0", ...msg }, "*");
          if (data.method === "ui/initialize")
            send({
              id: data.id,
              result: {
                hostContext: {
                  displayMode: width === 320 ? "inline" : "fullscreen",
                },
              },
            });
          if (data.method === "ui/notifications/initialized")
            send({
              method: "ui/notifications/tool-result",
              params:
                width === 320
                  ? { structuredContent: { outlineAccess: "unavailable" } }
                  : { _meta: { outlineAccess: "unavailable" } },
            });
          if (data.method === "ui/open-link") document.title = data.params.url;
        });
        widget.srcdoc = html;
        document.body.append(widget);
      },
      { html: widgetHtml, width },
    );
    const card = page.frameLocator("iframe");
    await expect(card.getByRole("heading")).toHaveText(
      "You’re connected to Dotflowy",
    );
    await expect(card.locator("iframe")).toHaveCount(0);
    await expect(card.locator("body")).not.toContainText(
      /checkout|upgrade|trial|ticket/i,
    );
    await card.getByRole("link", { name: "Learn about AI access" }).click();
    await expect(page).toHaveTitle("https://dotflowy.com/ai-access/");
    await card.getByRole("link", { name: "Open Dotflowy" }).click();
    await expect(page).toHaveTitle("https://app.dotflowy.test/");
    await card.getByText("Use another account").click();
    await expect(card.getByText(/Check the email/)).toBeVisible();
    expect(
      await card.locator("body").evaluate((el) => el.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  expect(
    requests.filter((url) => url.startsWith("https://app.dotflowy.test/")),
  ).toEqual([]);
});

test("a failed renewal can be retried and missing access closes the editor", async ({
  page,
}) => {
  const { widgetHtml } = widgetAssets("https://app.dotflowy.test");
  await page.route("https://app.dotflowy.test/embed/a", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<script>
 addEventListener("message", e=>{
 if(e.data.type==='dotflowy-ticket') parent.postMessage('dotflowy-expired','*');
 });
 parent.postMessage('dotflowy-ready','*');
 </script>`,
    }),
  );
  await page.evaluate((html) => {
    const widget = document.createElement("iframe");
    let attempts = 0;
    addEventListener("message", ({ data, source }) => {
      if (source !== widget.contentWindow) return;
      const send = (msg: WidgetHostMessage) =>
        widget.contentWindow?.postMessage({ jsonrpc: "2.0", ...msg }, "*");
      if (data.method === "ui/initialize") send({ id: data.id, result: {} });
      if (data.method === "ui/notifications/initialized")
        send({
          method: "ui/notifications/tool-result",
          params: { _meta: { nodeId: "a", ticket: "expired" } },
        });
      if (
        data.method === "tools/call" &&
        data.params.name === "refresh_embed"
      ) {
        if (++attempts === 1)
          send({ id: data.id, error: { message: "Internal error" } });
        else
          send({
            id: data.id,
            result: {
              mcp_tool_result: { _meta: { outlineAccess: "unavailable" } },
            },
          });
      }
    });
    widget.srcdoc = html;
    document.body.append(widget);
  }, widgetHtml);
  const card = page.frameLocator("iframe");
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card.getByRole("heading")).toHaveText(
    "You’re connected to Dotflowy",
  );
  await expect(card.locator("iframe")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

type WidgetHostMessage =
  | { id: number | string; result: unknown }
  | { id: number | string; error: { message: string } }
  | { method: "ui/notifications/tool-result"; params: unknown };
