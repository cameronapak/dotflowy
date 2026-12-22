import { expect, test, type Page, type Route } from "@playwright/test";

import { createNode } from "../src/data/tree";
import { openSeededOutline, seedOutline, text } from "./fixtures";

const timeline = "00000000-0000-4000-8000-000000000025";
const bullet = createNode({ id: "plan", text: "Plan" });
const revision = {
  seq: 1,
  opIndex: 2,
  recordedAt: Date.now() - 60_000,
  channel: "browser-patch",
  before: "First draft",
  after: "Plan",
};

async function enableHistory(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  // History is available without permission to store an offline outline.
  await page.route("**/api/nodes", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 403 })
      : route.fallback(),
  );
}

function historyRequest(route: Route) {
  const request = route.request();
  expect(request.method()).toBe("POST");
  expect(request.headers()["x-dotflowy-expected-account"]).toBe("test-user");
  expect(request.headers().authorization).toBeUndefined();
  return request.postDataJSON();
}

test("bullet history compares older plain text and restores only the selected revision after sync", async ({
  page,
}) => {
  const server = await seedOutline(page, [bullet]);
  const trigger = page.getByLabel("More actions for Plan");
  const action = page.getByRole("menuitem", { name: "Version history" });
  await openSeededOutline(page, { anchorId: "plan" });
  await trigger.click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  await expect(action).toHaveCount(0);
  await enableHistory(page);
  const cursor = { nodeId: "plan", timeline, seq: 6, opIndex: 0 };
  const reads: unknown[] = [];
  const restores: unknown[] = [];
  await page.route("**/api/version-history", (route) => {
    reads.push(historyRequest(route));
    return route.fulfill({
      json: {
        timeline,
        seq: 8,
        currentText: "Final plan",
        revisions:
          reads.length === 1
            ? [
                {
                  ...revision,
                  seq: 8,
                  opIndex: 0,
                  typingStart: 6,
                  before: "Second draft",
                  after: "Final plan",
                },
                {
                  ...revision,
                  seq: 7,
                  opIndex: 0,
                  typingStart: 6,
                  after: "Second draft",
                },
                {
                  ...revision,
                  seq: 6,
                  opIndex: 0,
                  typingStart: 6,
                  before: "<b>First</b>\nLine 2",
                  after: "First draft",
                },
              ]
            : [
                {
                  ...revision,
                  seq: 5,
                  channel: "mcp",
                  before: "Original",
                  after: "<b>First</b>\nLine 2",
                },
                {
                  ...revision,
                  channel: "history-restore",
                  before: "||private||",
                  after: "Original",
                },
              ],
        nextCursor: reads.length === 1 ? cursor : null,
      },
    });
  });
  await page.route("**/api/version-history/restore", async (route) => {
    restores.push(historyRequest(route));
    const seq = await server.injectExternalChange([
      { op: "update", value: { ...bullet, text: "<b>First</b>\nLine 2" } },
    ]);
    await route.fulfill({ json: { seq } });
  });
  await page.reload();
  await text(page, "plan").waitFor();
  server.sendSnapshot([{ ...bullet, text: "Final plan" }], undefined, 8);
  await page.getByLabel("More actions for Final plan").click();
  await action.click();
  const dialog = page.getByRole("dialog", { name: "Version history" });
  const earlier = dialog.getByRole("region", { name: "Earlier text" });
  await expect(earlier).toContainText("Second draft");
  await expect(
    dialog.getByRole("region", { name: "Current text" }),
  ).toContainText("Final plan");
  await dialog.getByRole("button", { name: "Older versions" }).click();
  await expect(earlier).toContainText("Original");
  await expect(dialog.locator("option")).toHaveCount(4);
  await expect(dialog.locator("optgroup option")).toHaveText([
    /Second draft/,
    /First draft/,
  ]);
  await expect(dialog.locator("option:checked")).toContainText("Restored");
  await dialog.getByRole("combobox").selectOption({ index: 2 });
  await expect(dialog.locator("option:checked")).toContainText(
    "Connected tool",
  );
  await expect(earlier).toContainText("<b>First</b>\nLine 2");
  await expect(dialog).not.toContainText("private");
  expect(reads).toEqual([{ nodeId: "plan" }, { nodeId: "plan", cursor }]);
  const release = server.holdChanges();
  const ack = page.waitForResponse("**/api/version-history/restore");
  await dialog.getByRole("button", { name: "Restore this version" }).click();
  await ack;
  expect(restores).toEqual([
    {
      nodeId: "plan",
      timeline,
      expectedSeq: 8,
      seq: 5,
      opIndex: 2,
      side: "after",
    },
  ]);
  await expect(dialog).toBeVisible();
  await expect(text(page, "plan")).toHaveText("Final plan");
  release();
  await expect(dialog).toBeHidden();
  await expect(text(page, "plan")).toHaveText("<b>First</b>\nLine 2");
  await expect(text(page, "plan")).toBeFocused();
});

test("a peer edit and a stale refusal each require a fresh comparison before restoring", async ({
  page,
}) => {
  const server = await seedOutline(page, [bullet]);
  await enableHistory(page);
  let seq = 1;
  let currentText = "Latest";
  let reads = 0;
  const restores: unknown[] = [];
  await page.route("**/api/version-history", (route) => {
    reads++;
    return route.fulfill({
      json: {
        timeline,
        seq,
        currentText,
        revisions: [revision],
        nextCursor: null,
      },
    });
  });
  await page.route("**/api/version-history/restore", (route) => {
    restores.push(historyRequest(route));
    return route.fulfill({ status: 409 });
  });
  await openSeededOutline(page, { anchorId: "plan" });
  await server.injectExternalChange([
    { op: "update", value: { ...bullet, text: currentText } },
  ]);
  await text(page, "plan").click();
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const dialog = page.getByRole("dialog", { name: "Version history" });
  const restore = dialog.getByRole("button", { name: "Restore this version" });
  await expect(restore).toBeEnabled();
  currentText = "Peer edit";
  seq = await server.injectExternalChange([
    { op: "update", value: { ...bullet, text: currentText } },
  ]);
  await expect(restore).toBeDisabled();
  expect(restores).toHaveLength(0);
  await dialog.getByRole("button", { name: "Refresh history" }).click();
  await expect(
    dialog.getByRole("region", { name: "Current text" }),
  ).toContainText("Peer edit");
  await dialog.getByRole("combobox").selectOption({ index: 1 });
  await expect(
    dialog.getByRole("region", { name: "Earlier text" }),
  ).toContainText("First draft");
  await restore.click();
  await expect(restore).toBeDisabled();
  expect(restores).toEqual([
    {
      nodeId: "plan",
      timeline,
      expectedSeq: 2,
      seq: 1,
      opIndex: 2,
      side: "before",
    },
  ]);
  await page.keyboard.press("Escape");
  await expect(text(page, "plan")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await expect(restore).toBeEnabled();
  expect(reads).toBe(3);
  await server.injectExternalChange([
    { op: "update", value: { ...bullet, locked: true } },
  ]);
  await expect(restore).toBeDisabled();
});

test.describe("phone commands", () => {
  test.use({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });

  test("More opens the zoomed bullet’s history without editing it and returns focus to the title", async ({
    page,
  }) => {
    const child = createNode({ id: "child", parentId: "plan", text: "Detail" });
    const server = await seedOutline(page, [bullet, child]);
    await enableHistory(page);
    const edits: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/nodes") && request.method() !== "GET")
        edits.push(request.method());
    });
    let seq = 0;
    await page.route("**/api/version-history", (route) => {
      expect(historyRequest(route)).toEqual({ nodeId: "plan" });
      return route.fulfill({
        json: {
          timeline,
          seq,
          currentText: "Plan",
          revisions: [revision],
          nextCursor: null,
        },
      });
    });
    const enrollment = page.waitForResponse("**/api/nodes");
    await openSeededOutline(page, { anchorId: "plan" });
    await enrollment;
    seq = await server.injectExternalChange([{ op: "update", value: bullet }]);
    await page
      .locator('li[data-node-id="plan"]')
      .getByRole("button", { name: "Zoom in", exact: true })
      .first()
      .tap();
    const title = page.locator('h2 .node-text[contenteditable="true"]');
    await expect(title).toHaveText("Plan");
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Version history" }).tap();
    const dialog = page.getByRole("dialog", { name: "Version history" });
    await expect(
      dialog.getByRole("region", { name: "Earlier text" }),
    ).toContainText("First draft");
    await dialog.getByRole("button", { name: "Close" }).tap();
    await expect(title).toBeFocused();
    await expect(title).toHaveText("Plan");
    expect(edits).toEqual([]);
  });
});
