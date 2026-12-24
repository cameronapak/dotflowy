import { expect, test } from "@playwright/test";

import { openSeededOutline, seedOutline } from "./fixtures";

test("a filtered mirror branch reveals its context and matching task", async ({
  page,
}) => {
  await seedOutline(page, [
    { id: "source", parentId: null, prevSiblingId: null, text: "Source" },
    {
      id: "copy",
      parentId: null,
      prevSiblingId: "source",
      text: "",
      mirrorOf: "source",
    },
    { id: "branch", parentId: "source", prevSiblingId: null, text: "Plan" },
    { id: "context", parentId: "branch", prevSiblingId: null, text: "Week" },
    {
      id: "match",
      parentId: "context",
      prevSiblingId: null,
      text: "Launch",
      isTask: true,
    },
    {
      id: "other",
      parentId: "branch",
      prevSiblingId: "context",
      text: "Unrelated",
    },
  ]);
  await openSeededOutline(page, { path: "/copy?q=Launch", anchorId: "match" });
  await page.getByLabel("More actions for Plan").click();
  await page.getByRole("menuitem", { name: "Present", exact: true }).click();
  const slide = page.getByRole("dialog");
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Plan");
  await page.keyboard.press("ArrowRight");
  await expect(slide.locator('[data-context="true"] .node-text')).toHaveText(
    "Week",
  );
  await page.keyboard.press("ArrowRight");
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Week");
  await page.keyboard.press("ArrowRight");
  const task = slide
    .locator(".sr-only")
    .filter({ hasText: "Launch, Incomplete task" });
  await expect(task).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(task).toHaveCount(1);
  await page.keyboard.press("PageDown");
  await expect(task).toHaveCount(1);
  await page.mouse.move(240, 180);
  await slide.getByRole("button", { name: "Finish" }).click();
  await expect(slide).toBeHidden();
});

test("the final reveal stays in view before zooming into an earlier branch", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 400 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedOutline(page, [
    { id: "root", parentId: null, prevSiblingId: null, text: "Talk" },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `point${i}`,
      parentId: "root",
      prevSiblingId: i ? `point${i - 1}` : null,
      text: `Point ${i}`,
    })),
    { id: "detail", parentId: "point0", prevSiblingId: null, text: "Detail" },
  ]);
  await openSeededOutline(page, { anchorId: "root" });
  await page.getByLabel("More actions for Talk").click();
  await page.getByRole("menuitem", { name: "Present", exact: true }).click();
  const slide = page.getByRole("dialog");
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Talk");
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight");
  await expect(slide.locator(".node-text").last()).toHaveText("Point 11");
  await expect(slide.locator(".node-text").last()).toBeInViewport({
    ratio: 0.95,
  });
  await page.keyboard.press("ArrowRight");
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Point 0");
});

test("source icons are opt-in for slides and stay intact in the editor", async ({
  page,
}) => {
  await seedOutline(page, [
    {
      id: "root",
      parentId: null,
      prevSiblingId: null,
      text: "Talk",
      origin: "Claude",
    },
    {
      id: "child",
      parentId: "root",
      prevSiblingId: null,
      text: "Topic https://example.org/",
      origin: "Amp",
    },
  ]);
  await openSeededOutline(page, { anchorId: "root" });
  await page.getByLabel("More actions for Talk").click();
  const menu = page.getByRole("menu", { name: "Bullet actions" });
  await expect(menu.locator("time")).toHaveCount(2);
  await expect(menu.getByText("Claude", { exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Present", exact: true }).click();
  const slide = page.locator("[role=dialog] article");
  await expect(slide).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(slide.locator(".node-text")).toHaveCount(2);
  await expect(slide.locator(".node-link")).toHaveText("https://example.org/");
  await expect(slide.getByRole("button", { name: "Edit link" })).toHaveCount(0);
  const marks = slide.locator("[data-origin]");
  await expect(marks).toHaveCount(0);
  await page.getByRole("button", { name: "Presentation settings" }).click();
  const icons = page.getByRole("switch", { name: "Source icons" });
  await icons.click();
  await expect(marks).toHaveCount(2);
  for (const name of ["Mirror counts", "Parent", "Progress"]) {
    await page.getByRole("switch", { name }).click();
  }
  await page.keyboard.press("Escape");
  await expect(icons).toBeHidden();
  await expect(slide).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".outline-row [data-origin]")).toHaveCount(2);

  await openSeededOutline(page, { anchorId: "child" });
  await page.getByLabel("More actions for Topic").click();
  await page.getByRole("menuitem", { name: "Present", exact: true }).click();
  await expect(marks).toHaveCount(1);
  await page.getByRole("button", { name: "Presentation settings" }).click();
  await expect(icons).toBeChecked();
  for (const name of ["Mirror counts", "Parent", "Progress"]) {
    await expect(page.getByRole("switch", { name })).not.toBeChecked();
  }
  await expect(
    page.getByRole("switch", { name: "Dotflowy logo" }),
  ).toBeChecked();
  await icons.click();
  await expect(marks).toHaveCount(0);
});

test("a presentation zooms from the visible branch and keeps its logo dismissed", async ({
  page,
}) => {
  await seedOutline(page, [
    { id: "root", parentId: null, prevSiblingId: null, text: "Talk" },
    { id: "branch", parentId: "root", prevSiblingId: null, text: "Topic" },
    { id: "leaf", parentId: "branch", prevSiblingId: null, text: "Point" },
  ]);
  await openSeededOutline(page, { anchorId: "root" });
  const play = page.getByRole("button", { name: "Present this page" });
  await expect(page.getByLabel("More actions for Talk")).toBeVisible();
  await expect(play).toHaveCount(0);
  await page.locator('li[data-node-id="root"] > .outline-row .bullet').click();
  await expect(play).toBeVisible();
  await page.getByRole("button", { name: "View options" }).click();
  const view = page.getByRole("menu", { name: "View options" });
  await expect(view).toBeVisible();
  await expect(
    view.getByRole("menuitem", { name: "Present this page" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await play.click();
  const slide = page.getByRole("dialog");
  const logo = slide.getByRole("link", { name: "Dotflowy" });
  await expect(logo).toHaveAttribute("href", "https://dotflowy.com");
  const hideLogo = slide.getByLabel("Hide Dotflowy logo");
  await expect(hideLogo).toHaveCSS("opacity", "0");
  await logo.focus();
  await page.keyboard.press("Tab");
  await expect(hideLogo).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  const controls = slide.getByLabel("Previous").locator("..");
  await expect(controls).toHaveCSS("opacity", "0");
  await page.mouse.move(240, 180);
  await expect(controls).toHaveCSS("opacity", "1");
  const topic = slide.locator(".node-text").filter({ hasText: "Topic" });
  await expect(topic).toBeVisible();
  // The editor still has its own zoom target behind the dialog. A duplicate
  // name aborts the native transition before its ready promise resolves.
  await page.evaluate(() => {
    const start = document.startViewTransition.bind(document);
    const pivot = () =>
      document.querySelector("article .vt-morph")?.textContent;
    document.startViewTransition = (options) => {
      const from = pivot();
      const transition = start(options);
      void transition.ready.then(() => {
        document.documentElement.dataset.slideZoom = `${from}:${pivot()}`;
      });
      return transition;
    };
  });
  await slide.getByRole("button", { name: "Zoom into Topic" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-slide-zoom",
    "Topic:Topic",
  );
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Topic");
  await expect(logo).toHaveCount(0);
  const parent = slide
    .locator("article")
    .getByRole("button", { name: "Talk", exact: true });
  await parent.click();
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Talk");
  await expect(parent).toHaveCount(0);
  await expect(topic).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const more = page.locator("header").getByRole("button", { name: /^More\b/ });
  await expect(more).toBeVisible();
  await expect(play).toHaveCount(0);
  await more.click();
  await page.getByText("Present this page", { exact: true }).click();
  await expect(slide.getByRole("heading")).toHaveAccessibleName("Talk");
  await expect(logo).toHaveCount(0);
});
