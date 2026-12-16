import { expect, test, type Page } from "@playwright/test";

import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  type SeedNode,
} from "./fixtures";

// The `#` autocomplete is now a plugin menu (ADR 0018 Seam H): the tags plugin
// registers a MenuSpec, and the generic core engine (menu-engine.tsx) detects
// the trigger, portals the list, and splices the pick. This spec locks in that
// plugin-routed behavior end to end -- nothing else covers the menu engine.

const TAGGED_TREE: SeedNode[] = [
  // Carries an existing tag, so it's in the autocomplete corpus.
  { id: "a", parentId: null, prevSiblingId: null, text: "Ship it #urgent" },
  // The empty bullet we type into.
  { id: "b", parentId: null, prevSiblingId: "a", text: "" },
];

const text = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row .node-text`);

async function load(page: Page) {
  await seedOutline(page, TAGGED_TREE);
  await openSeededOutline(page, { anchorId: "a" });
}

test("typing #<query> lists matching existing tags; picking one completes it", async ({
  page,
}) => {
  await load(page);

  await text(page, "b").click();
  await page.keyboard.type("#urg");

  // The engine opened the tags plugin's menu, listing the existing tag as its
  // colored chip.
  const option = page.locator(
    '[role="listbox"] .tag-option[data-tag="urgent"]',
  );
  await expect(option).toBeVisible();

  // Click the option (mousedown keeps the bullet focused, then the engine
  // splices the full tag over the "#urg" the user typed).
  await option.click();
  await expect(page.locator('[role="listbox"]')).toHaveCount(0);

  // The bullet now carries the completed tag, rendered as its inline chip.
  await expect(
    text(page, "b").locator('.tag[data-tag="urgent"]'),
  ).toBeVisible();
});

test("scrolling # suggestions reaches and inserts the last tag", async ({
  page,
}) => {
  const tags = Array.from({ length: 60 }, (_, i) => `#project-${i + 10}`);
  await seedOutline(page, [
    { id: "b", parentId: null, prevSiblingId: null, text: "File notes under" },
    { id: "a", parentId: null, prevSiblingId: "b", text: tags.join(" ") },
  ]);
  await openSeededOutline(page, { anchorId: "b" });
  const editor = text(page, "b");
  await placeCaret(editor, "end");
  await page.keyboard.type(" #");
  const list = page.getByRole("listbox", { name: "Suggestions" });
  const options = list.getByRole("option");
  await expect(options.first()).toHaveText("#project-10");
  expect(await options.count()).toBeLessThan(tags.length);
  await list.hover();
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 2400);
      return options.count();
    })
    .toBe(tags.length);
  await page.mouse.wheel(0, 2400);
  const last = list.getByText("#project-69", { exact: true });
  await expect(last).toBeInViewport();
  await last.click();
  await expect(editor).toHaveText("File notes under #project-69");
  await expect(editor).toBeFocused();

  // Wrapping must reach the final match even before the user scrolls.
  await page.keyboard.type("#proj");
  await page.keyboard.press("ArrowUp");
  await expect(last).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(editor).toHaveText("File notes under #project-69 #project-69");
});

test("/tag types the # and opens the tag menu", async ({ page }) => {
  await load(page);

  await text(page, "b").click();
  await page.keyboard.type("/tag");
  await page.keyboard.press("Enter");

  const option = page.locator(
    '[role="listbox"] .tag-option[data-tag="urgent"]',
  );
  await expect(option).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    text(page, "b").locator('.tag[data-tag="urgent"]'),
  ).toBeVisible();
});

test("adding a second tag to a node that already has one still lists it", async ({
  page,
}) => {
  // Regression: the corpus used to exclude the whole node being edited, so a
  // node's OWN existing tags never autocompleted when you added another tag
  // to that same node. Here "#urgent" lives only on node "a"; typing a second
  // tag into "a" must still surface it.
  await seedOutline(page, [
    { id: "a", parentId: null, prevSiblingId: null, text: "#urgent" },
  ]);
  await openSeededOutline(page, { anchorId: "a" });

  // Focus + caret at the very end -- a plain click would land on
  // the "#urgent" chip and fire its filter interaction (Seam B), not the caret.
  await placeCaret(text(page, "a"), "end");
  await page.keyboard.type(" PR #123 #FF5733 #");
  await expect(page.locator('[role="listbox"] .tag-option')).toHaveCount(1);
  await expect(text(page, "a").locator(".tag")).toHaveText(["#urgent"]);

  await page.keyboard.type("urg");
  await expect(
    page.locator('[role="listbox"] .tag-option[data-tag="urgent"]'),
  ).toBeVisible();
});

test("a query with no existing match does not open the menu", async ({
  page,
}) => {
  await load(page);

  await text(page, "b").click();
  // No existing tag contains "xyz", so the menu stays closed -- finishing a
  // brand-new tag must never be swallowed (openWhenEmpty is off).
  await page.keyboard.type("#xyz");

  await expect(page.locator('[role="listbox"]')).toHaveCount(0);
});
