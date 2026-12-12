import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

import { createNode } from "../src/data/tree";
import { widgetHtml } from "../worker/mcp-widget";
import { seedOutline, openSeededOutline, text } from "./fixtures";

// The suite is fully parallel. Each process builds in a private directory so
// Vite can never empty a peer's assets while a frame is loading.
const assets = "node_modules/.cache/widget-test-" + process.pid;
test.beforeAll(() => {
  execFileSync("bun", ["run", "build:mcp", "--outDir", assets], {
    stdio: "pipe",
  });
});
// Playwright screenshots can leave empty style attributes after disabling animations.
const markup = (html: string) => html.replaceAll(' style=""', "");
const nodes = [
  createNode({ id: "a", text: "Launch" }),
  createNode({
    id: "b",
    parentId: "a",
    text: "**Ship** #project https://example.org",
    isTask: true,
  }),
  createNode({
    id: "c",
    parentId: "a",
    prevSiblingId: "b",
    text: "Another task",
    isTask: true,
    completed: true,
  }),
  createNode({ id: "d", prevSiblingId: "a", text: "Unrelated" }),
  createNode({
    id: "e",
    parentId: "a",
    prevSiblingId: "c",
    text: "First",
    kind: "numbered",
  }),
  createNode({
    id: "f",
    parentId: "a",
    prevSiblingId: "e",
    text: "Second",
    kind: "numbered",
  }),
  createNode({
    id: "g",
    parentId: "a",
    prevSiblingId: "f",
    mirrorOf: "b",
    text: "",
  }),
];
async function frame(
  page: Page,
  view: {
    query?: string;
    presentation?: "node" | "editor";
    proposedText?: string;
    nodeId?: string;
    rows?: { id: string; text: string }[];
    draft?: { text: string }[];
  },
  theme = "light",
) {
  // Keep a secure localhost context for crypto.randomUUID. Hydrating a live
  // React root can replace a frame inserted into its document during startup.
  if (page.url() === "about:blank") {
    await page.route("**/widget-host", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><body></body>",
      }),
    );
    await page.goto("/widget-host");
  }
  await page.route("https://app.dotflowy.com/mcp-editor/**", (route) =>
    route.fulfill({
      path: assets + "/" + route.request().url().split("/").pop(),
    }),
  );
  await page.evaluate(
    ({ html, view, nodes, theme }) => {
      const iframe = document.createElement("iframe");
      iframe.sandbox.add("allow-scripts");
      iframe.style.cssText =
        "position:fixed;inset:0;z-index:9999;width:100%;height:100%;border:0;background:white";
      const log = document.createElement("pre");
      log.id = "bridge-log";
      log.hidden = true;
      document.body.append(log);
      window.addEventListener("message", (event) => {
        if (event.source !== iframe.contentWindow) return;
        const { id, method, params } = event.data;
        if (method === "ui/notifications/initialized")
          iframe.contentWindow?.postMessage(
            {
              jsonrpc: "2.0",
              method: "ui/notifications/tool-result",
              params: { _meta: view },
            },
            "*",
          );
        if (id === undefined) return;
        log.textContent += JSON.stringify(params);
        const result =
          method === "ui/initialize"
            ? { hostContext: { theme } }
            : params.name === "editor_page"
              ? {
                  _meta: {
                    page: {
                      nodes,
                      seq: 7,
                      next: null,
                      prefs: [],
                      days: [],
                      tags: [],
                    },
                  },
                }
              : { _meta: { seq: 8 } };
        iframe.contentWindow?.postMessage({ jsonrpc: "2.0", id, result }, "*");
      });
      iframe.srcdoc = html;
      document.body.append(iframe);
    },
    { html: widgetHtml, view, nodes, theme },
  );
  return page.frameLocator("iframe").last();
}
test("the filtered widget renders the same formatted rows and preserves the search in the full editor", async ({
  page,
}) => {
  await seedOutline(page, nodes);
  await openSeededOutline(page, { path: "/?q=%23project", anchorId: "b" });
  const expected = await text(page, "b").innerHTML();
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("standalone-filter.png"),
  });
  const app = await frame(page, { query: "#project" });
  const row = app.locator('li[data-node-id="b"] .node-text').first();
  await expect(row).toBeVisible();
  expect(markup(await row.innerHTML())).toBe(markup(expected));
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("inline-filter.png"),
  });
  await expect(app.locator('li[data-node-id="a"]')).toBeVisible();
  await expect(app.locator('li[data-node-id="d"]')).toHaveCount(0);
  await app.getByRole("button", { name: "Open editor", exact: true }).click();
  await expect(app.locator("[data-filter-pill]")).toBeVisible();
  await expect(page.locator("#bridge-log")).toContainText(
    '"mode":"fullscreen"',
  );
  await app.getByRole("button", { name: "Clear filter" }).click();
  const plain = app.locator('li[data-node-id="d"] .node-text');
  await plain.fill("Updated");
  await expect(page.locator("#bridge-log")).not.toContainText("save_editor");
  await app.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator("#bridge-log")).toContainText(
    '"seq":7,"ops":[{"op":"update"',
  );
  await expect(page.locator("#bridge-log")).toContainText("Updated");
});
test("draft editing uses the production editor and only writes on save", async ({
  page,
}) => {
  const app = await frame(page, { draft: [{ text: "Launch" }] });
  await app.locator("li .node-text").first().fill("New launch");
  await expect(page.locator("#bridge-log")).not.toContainText("editor_page");
  await app.getByLabel("Save under").selectOption("today");
  await app.getByRole("button", { name: "Save outline" }).click();
  await expect(page.locator("#bridge-log")).toContainText("add_subtree");
  await expect(page.locator("#bridge-log")).toContainText("New launch");
});

test("a zoomed branch shares numbered, completed and mirrored rows at mobile width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.emulateMedia({ colorScheme: "dark" });
  await seedOutline(page, nodes);
  await openSeededOutline(page, { path: "/a", anchorId: "b" });
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("standalone-mobile.png"),
  });
  const app = await frame(
    page,
    { nodeId: "a", rows: [{ id: "a", text: "Launch" }] },
    "dark",
  );
  await expect(app.locator(".zoomed-title-text")).toBeVisible();
  // Wait for virtualization to measure the wrapped link before comparing layout.
  await expect
    .poll(() =>
      app.locator(".outline-list").evaluate((list) => {
        const rows = Array.from(list.querySelectorAll(".outline-row"));
        return (
          rows.length === 5 &&
          rows.every(
            (row, i) =>
              !i ||
              row.getBoundingClientRect().top >=
                rows[i - 1]!.getBoundingClientRect().bottom - 1,
          )
        );
      }),
    )
    .toBe(true);

  for (const id of ["b", "c", "e", "f", "g"]) {
    const row = app.locator('li[data-node-id="' + id + '"] .node-text').first();
    await expect(row).toBeVisible();
    expect(markup(await row.innerHTML())).toEqual(
      markup(await text(page, id).innerHTML()),
    );
    const style = (el: Element) => {
      const css = getComputedStyle(el);
      return [
        css.fontFamily,
        css.fontSize,
        css.color,
        css.lineHeight,
        css.textDecorationLine,
      ];
    };
    expect(await row.evaluate(style)).toEqual(
      await text(page, id).evaluate(style),
    );
  }
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("inline-mobile.png"),
  });
  await app.getByRole("button", { name: "Open editor", exact: true }).click();
  await expect(app.locator(".outline-chrome")).toBeVisible();
  await expect(app.locator(".mcp-bar [role=status]")).toBeEmpty();
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("editor-mobile.png"),
  });
  await expect(app.locator('[data-node-id="d"]')).toHaveCount(0);
});

test("one node previews an edit without writing and opens its real branch and focus picker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 480 });

  const app = await frame(page, {
    presentation: "node",
    nodeId: "a",
    rows: [{ id: "a", text: "Launch" }],
    proposedText: "**Launch** #project",
  });
  await expect(app.locator(".zoomed-title-text")).toHaveText("Launch");
  await expect(app.locator(".outline-canvas-viewport")).toBeHidden();
  await app.getByRole("button", { name: "Preview suggestion" }).click();
  await expect(app.locator(".zoomed-title-text")).toContainText("#project");
  await expect(page.locator("#bridge-log")).not.toContainText("save_editor");
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("suggestion.png"),
  });
  await app.getByRole("button", { name: "Restore original" }).click();
  await app.getByRole("button", { name: "Open editor", exact: true }).click();
  await expect(app.locator('li[data-node-id="b"]')).toBeVisible();
  await app.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(
    app.getByRole("dialog", { name: "Focus session" }),
  ).toBeVisible();
});

test("the direct editor can create and complete a node before an explicit save", async ({
  page,
}) => {
  const app = await frame(page, { presentation: "editor" });
  const row = app.locator('li[data-node-id="d"] .node-text');
  await row.click();
  await row.press("End");
  await row.press("Enter");
  await page.keyboard.type("Follow up");
  await expect(app.getByRole("textbox", { name: "Follow up" })).toBeVisible();
  await app.locator('li[data-node-id="b"]').getByRole("checkbox").click();
  await expect(app.locator('li[data-node-id="b"] .node-text')).toHaveAttribute(
    "data-completed",
    "true",
  );
  await app.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator("#bridge-log")).toContainText('"op":"insert"');
  await expect(page.locator("#bridge-log")).toContainText("Follow up");
  await expect(app.locator(".mcp-bar [role=status]")).toHaveText(
    "Saved to Dotflowy.",
  );
});
