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
  const today = page.getByRole("button", { name: "Today's daily note" });
  await expect(today).toBeVisible();
  await page.getByRole("button", { name: "Search", exact: true }).tap();
  const search = page.getByRole("combobox");
  await search.fill("Alpha");
  await page
    .getByRole("option", { name: /Alpha/ })
    .first()
    .getByText("Alpha", { exact: true })
    .tap();
  await expect(page).toHaveURL(/\/alpha$/);
  await expect(today).not.toHaveAttribute("aria-current", "page");
  await today.tap();
  await expect(today).toHaveAttribute("aria-current", "page");
  const todayUrl = page.url();
  await page.getByRole("button", { name: "Show breadcrumbs" }).tap();
  await page.getByText("Home", { exact: true }).tap();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: /^More/ }).tap();
  await page.getByRole("menuitem", { name: "Quick add", exact: true }).tap();
  const capture = page.getByRole("textbox", { name: "Quick add", exact: true });
  await expect(capture).toBeFocused();
  await page.keyboard.insertText("Captured from the mobile toolbar");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Quick add", exact: true }),
  ).toBeHidden();
  await today.tap();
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
  const filters = page.getByRole("button", { name: /^Filters/ });
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await filters.tap();
  const incomplete = page
    .getByRole("group", { name: "Completed" })
    .getByRole("button", { name: "No" });
  await incomplete.tap();
  await expect(find).toHaveValue("-is:complete");
  await filters.tap();
  await expect(filters).toHaveText("Filters (1)");
  await expect(page.getByText("Completed: No", { exact: true })).toBeVisible();
  await filters.tap();
  await incomplete.tap();
  await expect(find).toHaveValue("");
  await filters.tap();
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

test("header actions keep their normal padding inside the safe area", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Safe area emulation requires CDP");
  await page.setViewportSize({ width: 466, height: 678 });
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const actions = page.getByRole("group", { name: "Actions", exact: true });
  const session = await page.context().newCDPSession(page);
  for (const right of [0, 83]) {
    await session.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { right },
    });
    const gap = await actions.evaluate(
      (el) => innerWidth - el.getBoundingClientRect().right,
    );
    expect(gap).toBe(right + 12);
  }
});

test("only the installed Duo moves actions into the lower system column", async ({
  page,
}) => {
  await page.setViewportSize({ width: 382, height: 678 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
    Object.defineProperty(navigator, "standalone", {
      value: !!sessionStorage.installed,
    });
    Object.defineProperty(window, "outerWidth", {
      get: () =>
        innerWidth === 382 || innerWidth === 867 ? innerWidth + 84 : innerWidth,
    });
    Object.defineProperty(window, "outerHeight", { get: () => innerHeight });
  });
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const search = page.getByRole("button", { name: "Search", exact: true });
  const center = () =>
    search.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return [rect.x + rect.width / 2, rect.y + rect.height / 2];
    });
  await expect.poll(center).toEqual([304, 30]);
  await page.evaluate(() => {
    sessionStorage.installed = "yes";
  });
  await page.reload();
  await expect.poll(center).toEqual([417.5, 558]);
  await page.setViewportSize({ width: 867, height: 669 });
  await expect.poll(center).toEqual([902.5, 549]);
  await page.setViewportSize({ width: 669, height: 951 });
  await expect.poll(center).toEqual([591, 30]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(center).toEqual([312, 30]);
  await page.setViewportSize({ width: 382, height: 678 });
  await expect.poll(center).toEqual([417.5, 558]);
  // Outside the layout viewport WebKit delivers the touch to <html>.
  await page.evaluate(() => {
    const root = document.documentElement;
    const touch = { clientX: 418, clientY: 558 };
    for (const type of ["touchstart", "touchend"]) {
      root.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          touches: [touch],
          changedTouches: [touch],
        }),
      );
    }
  });
  await expect(
    page.getByRole("combobox", { name: "Find nodes and actions" }),
  ).toBeVisible();
});

test("Today respects Daily preferences and the calendar makes room for the keyboard", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const today = page.getByRole("button", { name: "Today's daily note" });
  await expect(today).toBeVisible();
  const setDaily = async (label: string) => {
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await page
      .getByRole("combobox", { name: "Find nodes and actions" })
      .fill("Daily notes");
    await page.getByRole("option", { name: label }).tap();
  };
  await setDaily("Turn off Daily notes");
  await expect(today).toHaveCount(0);
  await setDaily("Turn on Daily notes");
  await expect(today).toBeVisible();
  for (const width of [320, 767]) {
    await page.setViewportSize({ width, height: 844 });
    const targets = await page
      .locator(".outline-header button")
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
  const home = page.getByRole("button", { name: "Back to Home" });
  await home.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/$/);
  await today.tap();
  const calendar = page.locator("[data-week-calendar]");
  await expect(calendar).toBeVisible();
  await page.locator(".outline-row .node-text").first().tap();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      configurable: true,
      value: innerHeight - 300,
    });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator("[data-mobile-bar]")).toBeVisible();
  await expect(calendar).toBeHidden();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      configurable: true,
      value: innerHeight,
    });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect(calendar).toBeVisible();
  await page.setViewportSize({ width: 768, height: 844 });
  await expect(page.locator(".outline-header-desktop")).toBeVisible();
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
  const today = page.getByRole("button", { name: "Today's daily note" });
  await expect(today).toBeVisible();
  await search.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: /^More/ })).toBeFocused();
  // The More trigger is a React Aria button, which stops key propagation.
  await page.keyboard.press("ArrowRight");
  await expect(today).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(search).toBeFocused();
  await page.keyboard.press("Home");
  await expect(today).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: /^More/ })).toBeFocused();
});
