import { expect, test, type Page } from "@playwright/test";

import {
  openSeededOutline,
  placeCaret,
  replay,
  seedOutline,
  type SeedNode,
} from "./fixtures";

// A small nested tree: alpha has a subtree (for "Collapse all"), bravo is a
// sibling to indent under alpha, zephyr is a distinctive leaf whose text matches
// NO action keyword (so a query for it highlights the node result, not an
// action row -- the per-result `->` path needs the node highlighted).
//
//   Alpha (alpha)
//     Alpha one (alpha-1)
//       Alpha one deep (alpha-1-a)
//   Bravo (bravo)
//   Zephyr (zephyr)
const TREE: SeedNode[] = [
  { id: "alpha", parentId: null, prevSiblingId: null, text: "Alpha" },
  { id: "bravo", parentId: null, prevSiblingId: "alpha", text: "Bravo" },
  { id: "zephyr", parentId: null, prevSiblingId: "bravo", text: "Zephyr" },
  { id: "alpha-1", parentId: "alpha", prevSiblingId: null, text: "Alpha one" },
  {
    id: "alpha-1-a",
    parentId: "alpha-1",
    prevSiblingId: null,
    text: "Alpha one deep",
  },
];

const text = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row .node-text`);

async function load(page: Page) {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
}

async function openPalette(page: Page) {
  await page.keyboard.press("ControlOrMeta+k");
  await expect(
    page.getByPlaceholder(/Search nodes and commands/),
  ).toBeVisible();
}

test("Spotlight commands preserve the zoomed child's source caret", async ({
  page,
}) => {
  await seedOutline(
    page,
    TREE.map((node) =>
      node.id === "alpha-1"
        ? { ...node, text: "Before **bright** after" }
        : node,
    ),
  );
  await openSeededOutline(page, { path: "/alpha", anchorId: "alpha-1" });
  const child = text(page, "alpha-1");
  // Inside a folding token: blur replaces its DOM, so a saved DOM Range is stale.
  await placeCaret(child, 7);
  await expect(child).toHaveText("Before **bright** after");
  await placeCaret(child, 12);
  for (const enabled of [true, false]) {
    await openPalette(page);
    await page.getByPlaceholder(/Search nodes and commands/).fill("spotlight");
    await page
      .getByRole("option", {
        name: enabled ? /^Spotlight mode/ : /^Turn off spotlight mode/,
      })
      .click();
    await expect(page.getByRole("dialog", { name: "Find" })).toHaveCount(0);
    await expect(child).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Turn off spotlight mode" }),
    ).toHaveCount(enabled ? 1 : 0);
    // Typing immediately must insert at the saved source offset, not start/end.
    await page.keyboard.type("!");
    await expect(child).toHaveText("Before **bri!ght** after");
    await page.keyboard.press("Backspace");
    await expect(child).toHaveText("Before **bright** after");
  }
});

test("Spotlight commands preserve title carets and retain no-editor fallbacks", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { path: "/alpha", anchorId: "alpha-1" });
  const title = page.locator("h2.zoomed-title .node-text");
  const indicator = page.getByRole("button", {
    name: "Turn off spotlight mode",
  });
  const toggle = async () => {
    await openPalette(page);
    await page.getByPlaceholder(/Search nodes and commands/).fill("spotlight");
    await page.getByRole("option", { name: /spotlight mode/i }).click();
    await expect(page.getByRole("dialog", { name: "Find" })).toHaveCount(0);
  };
  await placeCaret(title, 2);
  for (const enabled of [true, false]) {
    await toggle();
    await expect(title).toBeFocused();
    await expect(indicator).toHaveCount(enabled ? 1 : 0);
    await page.keyboard.type("!");
    await expect(title).toHaveText("Al!pha");
    await page.keyboard.press("Backspace");
  }
  // Cancellation must not leave a queued toggle for the next palette close.
  await openPalette(page);
  await page.getByPlaceholder(/Search nodes and commands/).fill("spotlight");
  await page.keyboard.press("Escape");
  await expect(indicator).toHaveCount(0);
  await expect(title).toBeFocused();
  await title.evaluate((el: HTMLElement) => el.blur());
  await toggle();
  await expect(indicator).toBeVisible();
  await expect(title).toBeFocused();
  await page.keyboard.type("!");
  await expect(title).toHaveText("!Alpha");
  await toggle();
  await expect(indicator).toHaveCount(0);

  await openSeededOutline(page, { anchorId: "alpha" });
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await toggle();
  await expect(text(page, "alpha")).toBeFocused();
  await page.keyboard.type("?");
  await expect(text(page, "alpha")).toHaveText("?!Alpha");
});

test("View bookmarks the current page on desktop and removes it in the narrow sheet", async ({
  page,
}) => {
  await load(page);
  const view = page.getByRole("button", { name: "View options" });
  const bookmark = page.getByRole("menuitemcheckbox", {
    name: "Bookmark this page",
    exact: true,
  });
  await expect(
    page.getByRole("button", { name: "Home", exact: true }),
  ).toHaveCount(0);
  await view.click();
  await expect(
    page.getByRole("menuitem", { name: "Node actions" }),
  ).toHaveCount(0);
  await expect(bookmark).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto("/alpha");
  // Page readiness uses the test budget, not the 5s interaction assertion budget.
  await page
    .locator("h2.zoomed-title .node-text")
    .waitFor({ state: "visible" });
  await view.click();
  await expect(bookmark).toHaveAttribute("aria-checked", "false");
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await openPalette(page);
  await expect(page.getByRole("option", { name: /Alpha/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.reload();
  await page
    .locator("h2.zoomed-title .node-text")
    .waitFor({ state: "visible" });
  await page.setViewportSize({ width: 390, height: 844 });
  // Narrow screens put View options in the More menu.
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
  await expect(bookmark).toHaveAttribute("aria-checked", "true");
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await openPalette(page);
  await expect(page.getByRole("option", { name: /Alpha/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto("/");
  await text(page, "alpha").waitFor({ state: "visible" });
  await more.click();
  await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
  await expect(bookmark).toHaveCount(0);
});

test("Find shows commands above notes but Enter still opens the first literal match", async ({
  page,
}) => {
  await seedOutline(page, [
    {
      id: "trip",
      text: "Weekend at the lake",
      parentId: null,
      prevSiblingId: null,
    },
    ...Array.from({ length: 29 }, (_, i) => ({
      id: `lake-${i}`,
      text: `Lake theme idea ${i + 1}`,
      parentId: null,
      prevSiblingId: i ? `lake-${i - 1}` : "trip",
    })),
  ]);
  await openSeededOutline(page, { anchorId: "trip" });
  await text(page, "trip").click();
  await openPalette(page);
  const input = page.getByRole("combobox");
  const options = page.getByRole("option");
  await input.fill("delete");
  await expect(options.first()).toContainText("Delete this bullet");
  await input.fill("deleted");
  await expect(page.getByRole("option", { name: /^Delete/ })).toHaveCount(0);
  await input.fill("theme");
  await expect(options.nth(3)).toHaveAttribute("data-result-id", "lake-0");
  await expect(options.nth(3)).toHaveAttribute("aria-selected", "true");
  await input.fill("spotlght");
  await expect(options.first()).toContainText("Spotlight mode");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.fill("lak");
  await input.press("End");
  await expect(options.last()).toBeInViewport();
  await input.fill("lake");
  await expect(options.first()).toContainText("Mountain Lake");
  await expect(options.first()).toBeInViewport();
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveAttribute(
    "aria-activedescendant",
    await options.nth(1).evaluate((row) => row.id),
  );
  await input.press("ArrowUp");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: /^Commands/ }).click();
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: /^Everywhere/ }).click();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/trip$/);
});

test.describe("mobile", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("centers within the visual viewport after keyboard resize and pan", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 900 });
    await load(page);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await text(page, "bravo").click();
    await openPalette(page);
    const dialog = page.getByRole("dialog", { name: "Find" });
    const center = () =>
      dialog.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });

    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperties(vv, {
        height: { configurable: true, value: 277 },
        offsetTop: { configurable: true, value: 103 },
      });
      vv.dispatchEvent(new Event("resize"));
    });
    await expect.poll(center).toBeCloseTo(241.5, 0); // 103 + 277 / 2
    const bounds = await dialog.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(103); // native modal follows visible top
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(380); // visible bottom
    const input = page.getByPlaceholder(/Search nodes and commands/);
    await expect(input).toBeFocused();
    // The center can be within half a pixel before the entry slide finishes.
    await expect
      .poll(() => dialog.evaluate((el) => el.getAnimations().length))
      .toBe(0);
    const inputTop = (await input.boundingBox())!.y;
    // Phones scroll the scope tabs and shortcuts away with the results.
    const list = dialog.locator("[data-find-scroll]");
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
      true,
    );
    // Reach the final action through the keyboard, not the bottom of the
    // trailing empty-bookmarks hint, which can fill a short keyboard viewport.
    await input.press("End");
    const last = dialog.getByRole("option").last();
    await expect(last).toHaveAttribute("data-selected", "true");
    await expect
      .poll(async () => {
        const bounds = (await last.boundingBox())!;
        const listBounds = (await list.boundingBox())!;
        return (
          bounds.y >= listBounds.y &&
          bounds.y + bounds.height <= listBounds.y + listBounds.height + 1
        );
      })
      .toBe(true);
    expect((await input.boundingBox())!.y).toBe(inputTop);

    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, "offsetTop", {
        configurable: true,
        value: 151,
      });
      vv.dispatchEvent(new Event("scroll"));
    });
    await expect.poll(center).toBeCloseTo(289.5, 0); // 151 + 277 / 2

    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperties(vv, {
        height: { configurable: true, value: 900 },
        offsetTop: { configurable: true, value: 0 },
      });
      vv.dispatchEvent(new Event("resize"));
    });
    await expect.poll(center).toBeCloseTo(450, 0);
  });
});

test("Find searches here and everywhere at once, returns to selection, and shows matches in the outline", async ({
  page,
}) => {
  const many: SeedNode[] = Array.from({ length: 55 }, (_, i) => ({
    id: `task-${i}`,
    parentId: "bravo",
    prevSiblingId: i === 0 ? null : `task-${i - 1}`,
    text: `Release checklist ${i} #launch`,
    isTask: true,
  }));
  await seedOutline(page, [
    ...TREE,
    {
      id: "near",
      parentId: "alpha",
      prevSiblingId: "alpha-1",
      text: "Release local #launch",
      isTask: true,
    },
    {
      id: "done",
      parentId: "alpha",
      prevSiblingId: "near",
      text: "Release done #launch",
      isTask: true,
      completed: true,
    },
    {
      id: "zephyr-mirror",
      parentId: "alpha",
      prevSiblingId: "done",
      text: "",
      mirrorOf: "zephyr",
    },
    ...many,
  ]);
  await openSeededOutline(page, { path: "/bravo", anchorId: "task-0" });
  await openSeededOutline(page, { path: "/alpha", anchorId: "alpha-1" });
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Find", exact: true });
  const find = dialog.getByRole("combobox");
  const results = dialog.locator("[data-result-id]");
  // Typo tolerance remains available for plain words, below the literal list.
  await find.fill("Zephr");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAttribute("data-result-id", "zephyr");
  await expect(dialog.getByText("Close matches · 1")).toBeVisible();
  await find.fill('"');
  await expect(results).toHaveCount(0);
  await find.fill('""');
  await expect(results).toHaveCount(0);
  await find.fill('"Zephyr"');
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAttribute("data-result-id", "zephyr");
  // Mirrored into this node, so it is nearby.
  await expect(dialog.getByText("In this node · 1")).toBeVisible();
  await find.fill('"Zephr"'); // Quotes switch to exact DQL, not fuzzy matching.
  await expect(results).toHaveCount(0);
  // Close matches are capped and never hand off to literal filtering.
  await find.fill("Releese");
  await expect(results).toHaveCount(10);
  await expect(
    dialog.getByRole("option", { name: /^Filter Home for/ }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: /^Show in outline/ }),
  ).toBeVisible();
  await find.fill("#launch is:todo -is:complete");
  // Every query shows both places; the rail stays on Everywhere.
  await expect(
    dialog.getByRole("button", { name: /^Everywhere/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    dialog.getByText(/DQL|fuzzy matching|exact matching/),
  ).toHaveCount(0);
  await expect(results).toHaveCount(50);
  await expect(results.first()).toHaveAttribute("data-result-id", "near");
  await expect(dialog.getByText("In this node · 1")).toBeVisible();
  await expect(dialog.getByText("Everywhere else · 55")).toBeVisible();
  await expect(
    dialog.getByRole("group", { name: "Commands", exact: true }),
  ).toHaveCount(0);
  await expect(dialog.getByText("Showing 50 of 56 matches")).toBeVisible();
  await results.nth(2).click();
  await expect(page).toHaveURL(/\/task-1$/);
  await expect(page).not.toHaveURL(/q=/);
  await page.getByRole("button", { name: "Back to search" }).click();
  await expect(page).toHaveURL(/\/alpha$/);
  await expect(find).toHaveValue("#launch is:todo -is:complete");
  await expect(dialog.locator('[data-result-id="task-1"]')).toHaveAttribute(
    "data-selected",
    "true",
  );
  await find.press("Escape");
  await page.goBack();
  await expect(page).toHaveURL(/\/bravo$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/alpha$/);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await find.fill("#launch is:todo -is:complete");
  // Cmd+F inside Find narrows the list to this node; the query stays.
  await find.press("ControlOrMeta+f");
  await expect(
    dialog.getByRole("button", { name: /^This node/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(find).toBeFocused();
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAttribute("data-result-id", "near");
  await expect(dialog.getByText(/^Everywhere else/)).toHaveCount(0);
  await find.press("Shift+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/alpha\?q=/);
  await expect(page.locator("[data-filter-pill]")).toHaveText(
    "#launch is:todo -is:completein this node",
  );
  await expect(page.locator('li[data-node-id="near"]')).toBeVisible();
  await expect(page.locator('li[data-node-id="task-0"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await find.fill("#launch is:todo -is:complete");
  await dialog.getByRole("option", { name: /^Filter Home for/ }).click();
  await expect(page).toHaveURL(/\/\?q=/);
  await expect(page.locator('li[data-node-id="bravo"]')).toBeVisible();
  await expect(page.locator('li[data-node-id="near"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const filters = dialog.getByRole("button", { name: "Filters", exact: true });
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await filters.click();
  const answer = (name: string, choice: string) =>
    dialog
      .getByRole("group", { name, exact: true })
      .getByRole("button", { name: choice });
  await answer("To-do", "Yes").press("Enter");
  await expect(find).toHaveValue("is:todo");
  await expect(find).toBeFocused();
  await answer("Completed", "No").click();
  await expect(find).toHaveValue("is:todo -is:complete");
  await dialog.getByRole("button", { name: "Tag", exact: true }).click();
  await page
    .getByRole("menuitemradio", { name: "Include tag…", exact: true })
    .click();
  await dialog.getByRole("option", { name: "#launch", exact: true }).click();
  await expect(find).toHaveValue("is:todo -is:complete #launch ");
  await find.fill("#launch");
  await answer("Completed", "Yes").click();
  await expect(find).toHaveValue("#launch is:complete");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAttribute("data-result-id", "done");
  await answer("Completed", "No").click();
  await expect(find).toHaveValue("#launch -is:complete");
  await expect(answer("Completed", "No")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await answer("Completed", "Yes").click();
  await expect(find).toHaveValue("#launch is:complete");
  // Home has no narrower place, so Cmd+F inside Find stays on Everywhere.
  await find.press("ControlOrMeta+f");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^This node/ })).toHaveCount(
    0,
  );
  await expect(
    dialog.getByRole("button", { name: /^Everywhere/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(find).toHaveValue("#launch is:complete");
  await expect(find).toBeFocused();
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAttribute("data-result-id", "done");
  await find.fill("#launch");
  await answer("Completed", "Yes").click();
  await expect(find).toHaveValue("#launch is:complete");
  await dialog.getByRole("button", { name: "#launch", exact: true }).click();
  await page
    .getByRole("menuitemradio", { name: "Exclude #launch", exact: true })
    .click();
  await expect(find).toHaveValue("-#launch is:complete");
  await dialog
    .getByRole("button", { name: "Not #launch", exact: true })
    .click();
  await page
    .getByRole("menuitemradio", { name: "Remove filter", exact: true })
    .click();
  await expect(find).toHaveValue("is:complete");
  await find.fill("");
  await answer("Has children", "Yes").click();
  await expect(find).toHaveValue("has:children");
  // Shift+Enter shows this node's matches in the outline, behind a pill.
  await find.press("Shift+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/q=has%3Achildren/);
  await expect(page.locator("[data-filter-pill]")).toHaveText(
    "has:childrenin Home",
  );
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await find.fill("");
  await filters.click();
  await answer("Has children", "Yes").click();
  await expect(find).toHaveValue("has:children");
  await expect(results).toHaveCount(3);
  await expect(results.nth(0)).toHaveAttribute("data-result-id", "alpha");
  await expect(results.nth(1)).toHaveAttribute("data-result-id", "alpha-1");
  await expect(results.nth(2)).toHaveAttribute("data-result-id", "bravo");
  await find.fill("Alpha HAS:CHILDREN");
  await expect(answer("Has children", "Yes")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await answer("Has children", "Yes").click();
  await expect(find).toHaveValue("Alpha");
  await expect(find).toBeFocused();
  await answer("Has children", "Yes").press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("Enter on a focused rail control works the control, not the highlighted row", async ({
  page,
}) => {
  await load(page);
  await text(page, "bravo").click();
  await openPalette(page);
  // The highlighted row is the ambient Indent, which would move Bravo.
  await expect(page.getByText(/Acting on:\s*Bravo/)).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Find" });
  const commands = dialog.getByRole("button", { name: /^Commands/ });
  await commands.focus();
  await commands.press("Enter");
  await expect(commands).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByText(/^Actions on:/)).toHaveCount(0);
  await expect(page.locator('li[data-node-id="bravo"]')).not.toHaveAttribute(
    "data-parent-id",
    "alpha",
  );
});

test("a row's More button and Mod+Shift+. open that bullet's actions", async ({
  page,
}) => {
  await load(page);
  const menu = page.getByRole("menu", { name: "Bullet actions" });

  // Pointer: hovering Bravo reveals its More button; picking an action runs
  // it against Bravo, not the focused row (Zephyr holds the caret).
  await text(page, "zephyr").click();
  const bravoRow = page.locator('li[data-node-id="bravo"] > .outline-row');
  await bravoRow.locator(".bullet").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Zoom in" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await bravoRow.hover();
  await bravoRow
    .getByRole("button", { name: "More actions for Bravo" })
    .click();
  await menu.getByRole("menuitem", { name: /^Indent/ }).click();
  await expect(page.locator('li[data-node-id="bravo"]')).toHaveAttribute(
    "data-parent-id",
    "alpha",
  );

  // Keyboard: the shortcut enters the menu on its first item, and Escape
  // returns the caret to the bullet it came from.
  await text(page, "zephyr").click();
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(text(page, "zephyr")).toBeFocused();

  // Delete runs from the menu on the shortcut's own row.
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await menu.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.locator('li[data-node-id="zephyr"]')).toHaveCount(0);
});

test("move to top and bottom keep the selected subtree in its sibling group", async ({
  page,
}) => {
  await seedOutline(page, [
    { id: "before", parentId: null, prevSiblingId: null, text: "Before" },
    { id: "parent", parentId: null, prevSiblingId: "before", text: "Parent" },
    { id: "after", parentId: null, prevSiblingId: "parent", text: "After" },
    { id: "first", parentId: "parent", prevSiblingId: null, text: "First" },
    {
      id: "target",
      parentId: "parent",
      prevSiblingId: "first",
      text: "Target",
    },
    { id: "last", parentId: "parent", prevSiblingId: "target", text: "Last" },
    { id: "child", parentId: "target", prevSiblingId: null, text: "Child" },
    { id: "deep", parentId: "child", prevSiblingId: null, text: "Deep" },
  ]);
  await openSeededOutline(page, { anchorId: "parent" });
  const rows = page.locator(".outline-row .node-text");
  const original = [
    "Before",
    "Parent",
    "First",
    "Target",
    "Child",
    "Deep",
    "Last",
    "After",
  ];
  await expect(rows).toHaveText(original);

  // Whole-node selection includes the subtree; the move must not reparent it.
  await text(page, "target").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.getByRole("menuitem", { name: /^Move to bottom/ }).click();
  await expect(rows).toHaveText([
    "Before",
    "Parent",
    "First",
    "Last",
    "Target",
    "Child",
    "Deep",
    "After",
  ]);
  await replay(page, "undo");
  await expect(rows).toHaveText(original);

  // A multi-node run moves as one block, keeps its order, and stays selected.
  const li = (id: string) => page.locator(`li[data-node-id="${id}"]`);
  await text(page, "first").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(li("first")).toHaveAttribute("data-selected", "top");
  await expect(li("deep")).toHaveAttribute("data-selected", "bottom");
  await page.getByRole("menuitem", { name: /^Move to bottom/ }).click();
  await expect(rows).toHaveText([
    "Before",
    "Parent",
    "Last",
    "First",
    "Target",
    "Child",
    "Deep",
    "After",
  ]);
  await expect(li("first")).toHaveAttribute("data-selected", "top");
  await expect(li("deep")).toHaveAttribute("data-selected", "bottom");
  await expect(li("last")).not.toHaveAttribute("data-selected", /.*/);
  await page.getByRole("menuitem", { name: /^Move to top/ }).click();
  await expect(rows).toHaveText(original);
  await page.keyboard.press("Escape");
  await replay(page, "undo");
  await expect(rows).toHaveText([
    "Before",
    "Parent",
    "Last",
    "First",
    "Target",
    "Child",
    "Deep",
    "After",
  ]);
  // Move the last sibling back on its own after restoring the block.
  await text(page, "last").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.getByRole("menuitem", { name: /^Move to bottom/ }).click();
  await expect(rows).toHaveText(original);
  await page.keyboard.press("Escape");

  // A row menu must target its row even with the caret on another node.
  const row = page.locator('li[data-node-id="target"] > .outline-row');
  for (let i = 0; i < 2; i++) {
    await text(page, "after").click();
    await row.hover();
    await row.getByRole("button", { name: "More actions for Target" }).click();
    await page.getByRole("menuitem", { name: /^Move to top/ }).click();
    await expect(rows).toHaveText([
      "Before",
      "Parent",
      "Target",
      "Child",
      "Deep",
      "First",
      "Last",
      "After",
    ]);
  }
  // Repeating an edge action is a no-op, with no extra undo step.
  await replay(page, "undo");
  await expect(rows).toHaveText(original);

  // Find shares the actions and can move a whole top-level subtree.
  await text(page, "parent").click();
  await openPalette(page);
  await page.getByRole("option", { name: /^Move to bottom/ }).click();
  await expect(rows).toHaveText([
    "Before",
    "After",
    "Parent",
    "First",
    "Target",
    "Child",
    "Deep",
    "Last",
  ]);
  await openSeededOutline(page, { anchorId: "parent" });
  await expect(rows).toHaveText([
    "Before",
    "After",
    "Parent",
    "First",
    "Target",
    "Child",
    "Deep",
    "Last",
  ]);
  // Slash actions use stored siblings even when the last sibling is filtered out.
  await openSeededOutline(page, {
    path: "/parent?q=Target",
    anchorId: "target",
  });
  await placeCaret(text(page, "target"), "start");
  await page.keyboard.type("/bottom");
  const moved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/nodes") &&
      response.request().method() === "POST" &&
      response.ok(),
  );
  await page.getByRole("option", { name: /^Move to bottom/ }).click();
  await moved;
  await openSeededOutline(page, { path: "/parent", anchorId: "target" });
  await expect(rows).toHaveText(["First", "Last", "Target", "Child", "Deep"]);
});

test("View targets the zoomed node even when a descendant holds the caret", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedOutline(page, TREE);
  await openSeededOutline(page, { path: "/alpha", anchorId: "alpha-1" });
  await text(page, "alpha-1-a").click();
  const before = page.url();
  await page.getByRole("button", { name: "View options" }).click();
  await page.getByRole("menuitem", { name: "Node actions" }).hover();
  const nodeMenu = page.getByRole("menu", { name: "Node actions" });
  await expect(nodeMenu).toBeVisible();
  await expect(nodeMenu.getByRole("menuitem", { name: "Zoom in" })).toHaveCount(
    0,
  );
  await nodeMenu.getByRole("menuitem", { name: "Copy link to node" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(new URL("/alpha", before).href);
  await expect(nodeMenu).toBeHidden();
  await page.getByRole("button", { name: "View options" }).click();
  await page
    .getByRole("menuitem", { name: "Node actions" })
    .press("ArrowRight");
  await nodeMenu
    .getByRole("menuitem", { name: "Move to…", exact: true })
    .click();
  await expect(page.getByPlaceholder("Move under...")).toBeFocused();
});

test("Copy link targets the row, preserves the view, and opens that node", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedOutline(page, TREE);
  await openSeededOutline(page, { path: "/alpha", anchorId: "alpha-1" });
  await text(page, "alpha-1-a").click();
  const before = page.url();
  const row = page.locator('li[data-node-id="alpha-1"] > .outline-row');
  await row.hover();
  await row
    .getByRole("button", { name: "More actions for Alpha one", exact: true })
    .click();
  const menu = page.getByRole("menu", { name: "Bullet actions" });
  await menu
    .getByRole("menuitem", { name: "Copy link to node", exact: true })
    .click();
  const expected = new URL("/alpha-1", before).href;
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(expected);
  await expect(page.getByText("Link copied", { exact: true })).toBeVisible();
  await expect(menu).toHaveCount(0);
  await expect(page).toHaveURL(before);
  await expect(text(page, "alpha-1-a")).toBeFocused();
  // The same menu copies the row's subtree as Markdown.
  await row.hover();
  await row
    .getByRole("button", { name: "More actions for Alpha one", exact: true })
    .click();
  await menu
    .getByRole("menuitem", { name: "Copy as Markdown", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("- Alpha one\n  - Alpha one deep");
  await openSeededOutline(page, {
    path: new URL(expected).pathname,
    anchorId: "alpha-1-a",
  });
  await expect(page.locator("h2.zoomed-title .node-text")).toHaveText(
    "Alpha one",
  );
});

test("Copy link keeps a mirror's identity and reports clipboard failure", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedOutline(page, [
    ...TREE,
    {
      id: "mirror",
      parentId: null,
      prevSiblingId: "zephyr",
      text: "",
      mirrorOf: "alpha",
    },
  ]);
  await openSeededOutline(page, { anchorId: "mirror" });
  await text(page, "mirror").click();
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  const copy = page.getByRole("menuitem", {
    name: "Copy link to node",
    exact: true,
  });
  await copy.focus();
  await page.keyboard.press("Enter");
  const expected = new URL("/mirror", page.url()).href;
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(expected);
  await expect(page.getByRole("menu", { name: "Bullet actions" })).toHaveCount(
    0,
  );
  await expect(text(page, "mirror")).toBeFocused();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Permission denied");
    };
  });
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await copy.click();
  await expect(
    page.getByText("Couldn’t copy to clipboard", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(expected);
});

test("per-result: -> opens a picked node's action sub-view", async ({
  page,
}) => {
  await load(page);
  await openPalette(page);
  await page.keyboard.press("Escape");
  // Reopening must read edits made while the closed palette skips its scan.
  await text(page, "zephyr").fill("Kestrel");
  await openPalette(page);

  await page.keyboard.type("kestrel");
  await expect(page.getByRole("option", { name: /Kestrel/ })).toBeVisible();

  // Arrow-right on the highlighted node result drills into its actions.
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/Actions on:\s*Kestrel/)).toBeVisible();

  // Delete the node from the sub-view; its row disappears.
  await page.getByRole("option", { name: /Delete/ }).click();
  await expect(page.locator('li[data-node-id="zephyr"]')).toHaveCount(0);
});

test("Scribble mode covers active text, tokens, titles, and Quick-add without changing source", async ({
  page,
}) => {
  const source =
    "Draft **bold** `code` #focus [link](https://example.com) John 3:16 ||spoiler||";
  const mixed = "测试 test 测试 日本語 かな 한국어 Привет 𠀀";
  await seedOutline(
    page,
    TREE.map((node) => {
      if (node.id === "alpha") return { ...node, text: source };
      if (node.id === "zephyr") return { ...node, text: mixed };
      return node;
    }),
  );
  await page.goto("/");
  const row = text(page, "alpha");
  await expect(row).toBeVisible({ timeout: 15000 });
  const sample = text(page, "zephyr");
  const normalFont = await sample.evaluate(
    (el) => getComputedStyle(el).fontFamily,
  );
  async function enableScribble() {
    await openPalette(page);
    await page.getByPlaceholder(/Search nodes and commands/).fill("scribble");
    await page.getByRole("option", { name: /Turn on Scribble mode/ }).click();
  }
  await enableScribble();
  const off = page.getByRole("button", {
    name: "Turn off Scribble mode",
    exact: true,
  });
  await expect(off).toBeVisible();
  const scribble = '"Redacted Script", "Dotflowy Scribble"';
  await expect(row).toHaveCSS("font-family", scribble);
  // Computed font-family stays the same even when readable system glyphs leak through.
  await expect(sample).toHaveText(mixed);
  await expect(sample).toHaveCSS("font-family", scribble);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeId } = await cdp.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'li[data-node-id="zephyr"] .node-text',
  });
  const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
  await cdp.detach();
  expect(fonts.map((font) => font.familyName).sort()).toEqual([
    "Dotflowy Scribble",
    "Redacted Script",
  ]);
  await off.click();
  await expect(sample).toHaveCSS("font-family", normalFont);
  expect(await sample.textContent()).toBe(mixed);
  await enableScribble();
  // Code and React widget text must not escape the font through their own styles.
  await expect(row.locator("code")).toHaveCSS("font-family", scribble);
  await expect(row.locator("[data-bible-ref]")).toBeVisible();
  await expect(row.locator("[data-bible-ref] span").first()).toHaveCSS(
    "font-family",
    scribble,
  );
  await text(page, "bravo").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" writing");
  await expect(text(page, "bravo")).toBeFocused();
  await expect(text(page, "bravo")).toHaveCSS("font-family", scribble);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("!");
  await expect(text(page, "bravo")).toHaveText("Bravo writin!g");
  await openPalette(page);
  await page
    .getByPlaceholder(/Search nodes and commands/)
    .fill("Spotlight mode");
  await page.getByRole("option", { name: /Spotlight mode/ }).click();
  await text(page, "bravo").click();
  await expect(text(page, "bravo")).toHaveCSS("font-family", scribble);
  await expect(
    page.getByRole("button", { name: "Turn off spotlight mode" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Turn off spotlight mode" }).click();
  await page.reload();
  // The document loads before the lazy editor; check persistence once it mounts.
  await row.waitFor({ state: "visible" });
  await expect(off).toBeVisible();
  await expect(text(page, "bravo")).toHaveText("Bravo writin!g");
  await expect(row).toHaveCSS("font-family", scribble);
  expect(
    await page.evaluate(async () => (await fetch("/api/nodes")).json()),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "alpha", text: source }),
      expect.objectContaining({ id: "zephyr", text: mixed }),
    ]),
  );

  await page.goto("/alpha");
  const title = page.locator("h2.zoomed-title .node-text");
  await title.waitFor({ state: "visible" });
  await expect(title).toHaveCSS("font-family", scribble);
  await expect(page.locator("header")).not.toHaveCSS(
    "font-family",
    /Redacted Script|Dotflowy Scribble/,
  );
  await openPalette(page);
  await page.getByPlaceholder(/Search nodes and commands/).fill("quick add");
  await page.getByRole("option", { name: /Quick add/ }).click();
  const capture = page.getByRole("textbox", { name: "Quick add", exact: true });
  await expect(capture).toBeFocused();
  await page.keyboard.type("A new thought");
  await expect(capture).toHaveCSS("font-family", scribble);
  await page.keyboard.press("Escape");
  await off.click();
  await expect(title).not.toHaveCSS(
    "font-family",
    /Redacted Script|Dotflowy Scribble/,
  );
  await expect(off).toHaveCount(0);

  await page.getByRole("button", { name: "View options" }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "Scribble mode", exact: true })
    .click();
  await expect(off).toBeVisible();
  await page.keyboard.press("Escape");
  await openPalette(page);
  await page.getByPlaceholder(/Search nodes and commands/).fill("scribble");
  await page.getByRole("option", { name: /Turn off Scribble mode/ }).click();
  await expect(title).not.toHaveCSS(
    "font-family",
    /Redacted Script|Dotflowy Scribble/,
  );
});
