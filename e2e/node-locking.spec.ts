import { expect, test, type Page } from "@playwright/test";

import {
  applyFilter,
  openSeededOutline,
  placeCaret,
  seedOutline,
  text,
  type SeedNode,
} from "./fixtures";

const TREE: SeedNode[] = [
  { id: "root", parentId: null, prevSiblingId: null, text: "Lock root" },
  { id: "child", parentId: "root", prevSiblingId: null, text: "Child" },
  { id: "sibling", parentId: null, prevSiblingId: "root", text: "Sibling" },
];

const row = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row`);

test("presenting a locked branch keeps editor formatting without lock icons", async ({
  page,
}) => {
  await seedOutline(page, [
    { ...TREE[0]!, locked: true },
    {
      ...TREE[1]!,
      isTask: true,
      text: "Review #launch ||secret|| [[n_demo_person]]",
    },
    {
      id: "n_demo_person",
      parentId: null,
      prevSiblingId: "root",
      text: "Ada ||secret||",
    },
  ]);
  await openSeededOutline(page, { anchorId: "root" });
  const lock = row(page, "root").getByLabel("Locked subtree");
  await expect(lock).toBeVisible();
  await row(page, "root").getByLabel("More actions for Lock root").click();
  await page.getByRole("menuitem", { name: "Present", exact: true }).click();
  const slide = page.getByRole("dialog");
  await expect(slide.getByRole("heading")).toHaveText(/Lock root/);
  await expect(slide.locator(".node-text")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(slide.locator(".tag[data-tag=launch]")).toBeVisible();
  await expect(slide.locator(".checkbox")).toBeVisible();
  await expect(slide.locator("[data-node-link]")).toHaveText("Ada [spoiler]");
  await expect(slide).not.toContainText("secret");
  await expect(slide.getByLabel("Locked subtree")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(lock).toBeVisible();
  await expect(text(page, "child")).toHaveAttribute("contenteditable", "false");
});

test("locking a node makes its subtree read-only while view state stays mutable", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await page.goto("/");
  await expect(text(page, "root")).toBeVisible({ timeout: 15_000 });

  const rootTextbox = row(page, "root").getByRole("textbox");
  await expect(rootTextbox).toHaveText("Lock root");
  await placeCaret(text(page, "root"), "end");
  await page.keyboard.type(" /lock");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter");

  const cdp = await page.context().newCDPSession(page);
  const readonlyTextbox = async (name: string) => {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const textbox = nodes.find(
      (node) =>
        node.role?.value === "textbox" && node.name?.value.trim() === name,
    );
    return {
      value: textbox?.value?.value.trim(),
      readonly: textbox?.properties?.find((prop) => prop.name === "readonly")
        ?.value.value,
    };
  };
  await expect
    .poll(() => readonlyTextbox("Lock root"))
    .toEqual({
      value: "Lock root",
      readonly: true,
    });
  await expect(text(page, "root")).toHaveAttribute("contenteditable", "false");
  await expect(text(page, "child")).toHaveAttribute("contenteditable", "false");
  await expect(text(page, "root")).toHaveAttribute("aria-readonly", "true");
  await expect(row(page, "root").getByLabel("Locked subtree")).toBeVisible();
  await expect(row(page, "child").getByLabel("Locked subtree")).toBeVisible();

  const disclosure = (expanded: boolean) =>
    row(page, "root").getByRole("button", {
      name: expanded ? "Collapse" : "Expand",
      expanded,
    });
  await expect(
    row(page, "child").getByRole("button", { name: /^(Expand|Collapse)$/ }),
  ).toHaveCount(0);
  await disclosure(true).click();
  await expect(text(page, "child")).toBeHidden();
  await expect(disclosure(false)).toBeAttached();

  // Filtering opens matching descendants without changing saved collapse state.
  await applyFilter(page, "Child");
  await expect(text(page, "child")).toBeVisible();
  await expect(disclosure(true)).toBeAttached();
  await applyFilter(page, "");
  await expect(text(page, "child")).toBeHidden();
  await disclosure(false).click();
  await expect(text(page, "child")).toBeVisible();

  await row(page, "root").getByRole("button", { name: "Zoom in" }).click();
  const title = page.getByRole("heading", { level: 2 }).getByRole("textbox", {
    name: "Title",
  });
  await expect(title).toHaveText("Lock root");
  await expect
    .poll(() => readonlyTextbox("Title"))
    .toEqual({
      value: "Lock root",
      readonly: true,
    });
  await title.focus();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: /^Unlock/ }).click();
  await expect(title).toHaveAttribute("contenteditable", "true");
  await expect(text(page, "child")).toHaveAttribute("contenteditable", "true");
  await expect
    .poll(() => readonlyTextbox("Title"))
    .toEqual({
      value: "Lock root",
      readonly: false,
    });
  await cdp.detach();
});

test("an inherited lock blocks image retries and the image command", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "root" });
  let sends = 0;
  await page.route("**/api/images", (route) => {
    sends++;
    return route.fulfill({
      status: 429,
      json: { error: "Full", storageFull: true },
    });
  });
  await text(page, "child").evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["photo"], "photo.png", { type: "image/png" }));
    data.items.add(new File(["next"], "next.png", { type: "image/png" }));
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const retry = row(page, "child").getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await placeCaret(text(page, "root"), "end");
  await page.keyboard.type(" /lock");
  await page.getByRole("option", { name: /^Lock/ }).click();
  await expect(text(page, "child")).toHaveAttribute("aria-readonly", "true");
  await expect(retry).toBeDisabled();
  await row(page, "child")
    .getByRole("button", { name: "Remove photo.png" })
    .click();
  await expect(row(page, "child").getByText("next.png")).toBeVisible();
  await expect(retry).toBeDisabled();
  await text(page, "child").click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Image");
  await expect(page.getByRole("option", { name: /^Image/ })).toHaveCount(0);
  expect(sends).toBe(1);
});

test("a persisted lock remains focusable and exposes both unlock palettes", async ({
  page,
}) => {
  await seedOutline(
    page,
    TREE.map((node) => (node.id === "root" ? { ...node, locked: true } : node)),
  );
  await page.goto("/");
  await expect(text(page, "root")).toBeVisible({ timeout: 15_000 });

  await text(page, "root").click();
  await expect(text(page, "root")).toBeFocused();
  await page.keyboard.press("/");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("option", { name: /^Unlock/ }).click();
  await expect(text(page, "root")).toHaveAttribute("contenteditable", "true");

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: /^Lock/ }).click();
  await expect(text(page, "root")).toHaveAttribute("contenteditable", "false");

  await text(page, "sibling").click();
  await text(page, "root").click();
  await expect(text(page, "root")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: /^Unlock/ }).click();
  await expect(text(page, "root")).toHaveAttribute("contenteditable", "true");
});
