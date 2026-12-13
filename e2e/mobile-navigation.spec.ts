import { expect, test } from "@playwright/test";

import { openSeededOutline, seedOutline, STANDARD_TREE } from "./fixtures";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("the install invitation waits for three distinct days, an edit and a quiet editor, then stays dismissed", async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 3, 1, 12) });
  await seedOutline(page, STANDARD_TREE);
  const invite = page.getByRole("region", { name: "Install Dotflowy" });
  for (const day of [1, 1, 4]) {
    await page.clock.setSystemTime(new Date(2026, 3, day, 12));
    await openSeededOutline(page, { anchorId: "alpha" });
    await page.clock.fastForward(8000);
    await expect(invite).toHaveCount(0);
  }
  const row = page.locator(
    'li[data-node-id="alpha"] > .outline-row .node-text',
  );
  await row.tap();
  await page.keyboard.insertText("edited");
  await row.blur();
  await page.clock.fastForward(8000);
  await expect(invite).toHaveCount(0);
  await page.clock.setSystemTime(new Date(2026, 3, 7, 12));
  await openSeededOutline(page, { anchorId: "alpha" });
  await row.tap();
  await page.clock.fastForward(8000);
  await expect(invite).toHaveCount(0);
  await row.blur();
  await page.clock.fastForward(8000);
  await expect(invite).toBeVisible();
  await invite.getByRole("button", { name: "Not now" }).tap();
  await expect(invite).toHaveCount(0);
  await openSeededOutline(page, { anchorId: "alpha" });
  await page.clock.fastForward(8000);
  await expect(invite).toHaveCount(0);
});

test("More uses a deferred install prompt once, then opens help after the sheet closes", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "install", { value: undefined });
  });
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const more = page.getByRole("button", { name: "More", exact: true });
  const install = page.getByRole("menuitem", { name: "Install Dotflowy" });
  const help = page.getByRole("dialog", { name: "Install Dotflowy" });
  await page.evaluate(() => {
    window.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt"), {
        prompt() {
          console.log("install prompt");
          return Promise.resolve({ outcome: "dismissed" });
        },
      }),
    );
  });
  const prompted = page.waitForEvent(
    "console",
    (msg) => msg.text() === "install prompt",
  );
  await more.tap();
  await install.tap();
  await prompted;
  await expect(help).toBeHidden();
  await more.tap();
  await install.tap();
  await expect(help).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(help).toBeHidden();
  await more.tap();
  await expect(page.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  await expect(install).toHaveCount(0);
});

test("mobile destinations, search, capture, and filter use existing app behavior", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  await expect(
    page.locator(".outline-header").getByText("Home", { exact: true }),
  ).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Outline navigation" });
  await expect(nav.getByRole("link")).toHaveCount(2);
  await expect(
    nav.getByRole("link", { name: "Home", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Search", exact: true }).tap();
  const search = page.getByRole("combobox");
  await search.fill("Alpha");
  await page
    .getByRole("option", { name: /Alpha/ })
    .first()
    .getByText("Alpha", { exact: true })
    .tap();
  await expect(page).toHaveURL(/\/alpha$/);
  await expect(nav.locator("[aria-current=page]")).toHaveCount(0);

  await nav.getByRole("link", { name: "Today", exact: true }).tap();
  await expect(
    nav.getByRole("link", { name: "Today", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const todayUrl = page.url();
  await nav.getByRole("link", { name: "Home", exact: true }).tap();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: "Quick add", exact: true }).tap();
  const capture = page.getByRole("textbox", { name: "Quick add", exact: true });
  await expect(capture).toBeFocused();
  await page.keyboard.insertText("Captured from the mobile toolbar");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Quick add", exact: true }),
  ).toBeHidden();
  await nav.getByRole("link", { name: "Today", exact: true }).tap();
  await expect(page).toHaveURL(todayUrl);
  await expect(
    page.locator("li[data-node-id] > .outline-row", {
      hasText: "Captured from the mobile toolbar",
    }),
  ).toBeVisible();

  // View options and Account and help share the narrow-screen More menu.
  await page.getByRole("button", { name: "More", exact: true }).tap();
  await expect(
    page.getByRole("dialog", { name: "More", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".menu-sheet")
        .evaluate((el) => Math.round(el.getBoundingClientRect().bottom)),
    )
    .toBe(836);
  await expect(
    page.getByRole("menuitem", { name: "Sign out", exact: true }),
  ).toBeAttached();
  // Search this view opens Find on this node; Show in outline filters it.
  await page
    .getByRole("menuitem", { name: "Search this view", exact: true })
    .tap();
  const find = page.getByRole("combobox", { name: "Find nodes and actions" });
  await expect(find).toBeFocused();
  await expect(
    page.getByRole("button", { name: /^This node/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await find.fill("Captured");
  await page.getByRole("button", { name: /^Show in outline/ }).tap();
  await expect(page).toHaveURL(/q=Captured/);
  await expect(page.locator("[data-filter-pill]")).toHaveText(
    "Capturedin this node",
  );
});

test("dock waits for account preferences instead of growing from Home to Home and Today", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  let releasePrefs!: () => void;
  const prefsHeld = new Promise<void>((resolve) => (releasePrefs = resolve));
  await page.route(
    (url) =>
      url.pathname === "/api/kv" &&
      url.searchParams.get("collection") === "account-prefs",
    async (route) => {
      if (route.request().method() === "GET") await prefsHeld;
      await route.fallback();
    },
  );
  await openSeededOutline(page, { anchorId: "alpha" });
  const nav = page.getByRole("navigation", { name: "Outline navigation" });
  // The glass header shares the dock's Suspense boundary, so the dock has
  // mounted by now; it must not appear until Daily's preference is known.
  await expect(page.locator(".mobile-glass-header")).toBeVisible();
  await expect(page.locator(".mobile-navigation")).toHaveCount(0);
  releasePrefs();
  await expect(nav.getByRole("link")).toHaveCount(2);
});

test("Find menus and overlay handoffs work inside the native phone sheet", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const searchButton = page.getByRole("button", {
    name: "Search",
    exact: true,
  });
  await searchButton.tap();
  const find = page.getByRole("combobox", { name: "Find nodes and actions" });
  await page.getByRole("button", { name: "Completed", exact: true }).tap();
  await page
    .getByRole("menuitemradio", { name: "Not completed", exact: true })
    .tap();
  await expect(find).toHaveValue("-is:complete");
  await page.getByRole("button", { name: "Not completed", exact: true }).tap();
  await page.getByRole("menuitemradio", { name: "Any", exact: true }).tap();
  await expect(find).toHaveValue("");
  await find.fill("quick add");
  await page.getByRole("option", { name: /Quick add/ }).tap();
  const capture = page.getByRole("textbox", { name: "Quick add", exact: true });
  await expect(capture).toBeFocused();
  await capture.fill("A thought after Find closes");
  await expect(capture).toHaveText("A thought after Find closes");
  await expect(page.locator("dialog[open]").filter({ has: find })).toHaveCount(
    0,
  );
  await capture.press("Escape");
  await searchButton.tap();
  await find.fill("Alpha");
  await page
    .locator('[data-result-id="alpha"]')
    .getByRole("button", { name: "Node actions" })
    .tap();
  await page.getByRole("option", { name: /^Move to…/ }).tap();
  const move = page.getByRole("dialog", { name: "Move node", exact: true });
  await expect(move.getByRole("combobox")).toBeFocused();
  await move.getByRole("combobox").fill("Bravo");
  await expect(move.getByRole("option", { name: /Bravo/ })).toBeVisible();
  await move.getByRole("combobox").press("Escape");
  await searchButton.tap();
  await find.fill("tomorrow");
  await page.getByRole("option", { name: /tomorrow/i }).tap();
  await expect(page).not.toHaveURL(/\/$/);
  await expect(page.locator("h2.zoomed-title")).toBeVisible();
  await expect(page.locator("dialog[open]").filter({ has: find })).toHaveCount(
    0,
  );
});

test("dock respects keyboard geometry, accessibility preferences, feature settings and desktop boundary", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const nav = page.getByRole("navigation", { name: "Outline navigation" });
  await expect(nav.getByRole("link")).toHaveCount(2);
  // Home alone would only duplicate Back, so Daily off removes the dock.
  const setDaily = async (label: string) => {
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await page
      .getByRole("combobox", { name: "Find nodes and actions" })
      .fill("Daily notes");
    await page.getByRole("option", { name: label }).tap();
  };
  await setDaily("Turn off Daily notes");
  await expect(page.locator(".mobile-navigation")).toHaveCount(0);
  await setDaily("Turn on Daily notes");
  await expect(nav.getByRole("link")).toHaveCount(2);
  for (const width of [320, 767]) {
    await page.setViewportSize({ width, height: 844 });
    const targets = await page
      .locator(".outline-header button, .mobile-navigation a")
      .evaluateAll((elements) =>
        elements.map((el) => {
          const { width, height, left, right } = el.getBoundingClientRect();
          return (
            width >= 44 && height >= 44 && left >= 0 && right <= innerWidth
          );
        }),
      );
    expect(targets.every(Boolean)).toBe(true);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(
    page.locator(".mobile-glass-header .glass-header-solid-group"),
  ).toHaveCount(1);
  await page.goto("/alpha");
  await expect(nav.locator("[aria-current=page]")).toHaveCount(0);
  const home = nav.getByRole("link", { name: "Home", exact: true });
  await home.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/$/);
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      configurable: true,
      value: innerHeight - 300,
    });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect(nav).toBeHidden();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      configurable: true,
      value: innerHeight,
    });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect(nav).toBeVisible();
  await page.setViewportSize({ width: 768, height: 844 });
  await expect(nav).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Search", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator(".outline-header")
      .getByRole("button", { name: "Quick add", exact: true }),
  ).toHaveCount(0);
});

test("arrow keys, Home, and End move across the whole toolbar, past the More trigger", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page);
  const search = page.getByRole("button", { name: "Search", exact: true });
  const quickAdd = page.getByRole("button", { name: "Quick add", exact: true });
  await search.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: /^More/ })).toBeFocused();
  // The More trigger is a React Aria button, which stops key propagation.
  await page.keyboard.press("ArrowRight");
  await expect(quickAdd).toBeFocused();
  await page.keyboard.press("Home");
  await expect(search).toBeFocused();
  await page.keyboard.press("End");
  await expect(quickAdd).toBeFocused();
});
