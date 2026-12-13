import { expect, test, type CDPSession, type Page } from "@playwright/test";

import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  STANDARD_TREE,
  type SeedNode,
} from "./fixtures";

// Issue #610 (ADR 0076): below 768px the dock slides away while the reader
// scrolls down, returns on scroll up or at either end, and steps aside for
// sheets and the editing bar. Real touch input through CDP, as on a phone.
test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

const longTree = (count: number): SeedNode[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    parentId: null,
    prevSiblingId: i === 0 ? null : `n${i - 1}`,
    text: `Row ${i}`,
  }));

/** One finger drags by (dx, dy) from (x, y); a negative `dy` scrolls the
 *  content down. */
async function drag(cdp: CDPSession, dy: number, y = 420, dx = 0, x = 340) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  for (let step = 1; step <= 10; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + (dx * step) / 10, y: y + (dy * step) / 10 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

/** Whether the dock sits on screen, as a tap would find it. */
const dockOnScreen = (page: Page) =>
  page.locator(".mobile-navigation").evaluate((el) => {
    // The frame passes taps through; the bar inside it takes them.
    const bar = el.firstElementChild!;
    const { top } = bar.getBoundingClientRect();
    return (
      top < innerHeight &&
      getComputedStyle(el).opacity !== "0" &&
      getComputedStyle(bar).pointerEvents !== "none"
    );
  });

/** Wait out the app's own caret reveal, which scrolls over a few frames. */
const settleScroll = (page: Page) =>
  page.locator(".outline-scroll").evaluate(async (el) => {
    let last = NaN;
    for (let still = 0; still < 10;) {
      await new Promise(requestAnimationFrame);
      still = el.scrollTop === last ? still + 1 : 0;
      last = el.scrollTop;
    }
  });

const scrollTop = (page: Page) =>
  page.locator(".outline-scroll").evaluate((el) => el.scrollTop);

test("scrolling down hides the dock; scrolling up, the bottom, and focus bring it back", async ({
  page,
}) => {
  await seedOutline(page, longTree(80));
  await openSeededOutline(page, { anchorId: "n0" });
  const cdp = await page.context().newCDPSession(page);
  await expect.poll(() => dockOnScreen(page)).toBe(true);

  await drag(cdp, -300);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(100);
  await expect.poll(() => dockOnScreen(page)).toBe(false);

  await drag(cdp, 150);
  await expect.poll(() => dockOnScreen(page)).toBe(true);

  // Programmatic scrolling, such as the virtualizer re-seating rows or a
  // caret reveal, is not the reader scrolling and leaves the dock alone.
  await page
    .locator(".outline-scroll")
    .evaluate((el) => el.scrollBy({ top: 400, behavior: "instant" }));
  await page.waitForTimeout(300);
  expect(await dockOnScreen(page)).toBe(true);

  await drag(cdp, -300);
  await expect.poll(() => dockOnScreen(page)).toBe(false);

  // Keyboard focus reveals the dock it lands in.
  await page.locator(".mobile-navigation a").first().focus();
  await expect.poll(() => dockOnScreen(page)).toBe(true);
  await page.locator(".mobile-navigation a").first().blur();
  await expect.poll(() => dockOnScreen(page)).toBe(false);

  // Reaching the end brings it back, and pulling past the end (rubber band)
  // does not hide it again.
  await page.locator(".outline-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight - el.clientHeight - 200;
  });
  await drag(cdp, -400);
  await expect
    .poll(() =>
      page
        .locator(".outline-scroll")
        .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
    )
    .toBeLessThan(2);
  await expect.poll(() => dockOnScreen(page)).toBe(true);
  await drag(cdp, -200);
  await page.waitForTimeout(300);
  expect(await dockOnScreen(page)).toBe(true);
});

test("the dock steps aside for quick add, sheets, and selection actions", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const cdp = await page.context().newCDPSession(page);
  await expect.poll(() => dockOnScreen(page)).toBe(true);

  await page.getByRole("button", { name: "Quick add", exact: true }).tap();
  await expect(
    page.getByRole("textbox", { name: "Quick add", exact: true }),
  ).toBeFocused();
  await expect.poll(() => dockOnScreen(page)).toBe(false);
  await page.keyboard.press("Escape");
  await expect.poll(() => dockOnScreen(page)).toBe(true);

  await page.getByRole("button", { name: "More", exact: true }).tap();
  await expect(
    page.getByRole("dialog", { name: "More", exact: true }),
  ).toBeVisible();
  await expect.poll(() => dockOnScreen(page)).toBe(false);
  // Escape closes the sheet once it has finished rising.
  await expect
    .poll(() =>
      page
        .locator(".menu-sheet")
        .evaluate((el) => Math.round(el.getBoundingClientRect().bottom)),
    )
    .toBe(836);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "More" })).toHaveCount(0);
  await expect.poll(() => dockOnScreen(page)).toBe(true);

  // A sideways swipe selects a row; its actions dock along the bottom edge.
  const alpha = await page
    .locator('li[data-node-id="alpha"] > .outline-row .node-text')
    .boundingBox();
  await drag(cdp, 0, alpha!.y + alpha!.height / 2, 120, alpha!.x + 30);
  await expect(page.locator(".typing-suggestions-viewport")).toBeVisible();
  await expect.poll(() => dockOnScreen(page)).toBe(false);
  await page
    .getByRole("toolbar", { name: "Selection" })
    .getByRole("button", { name: "Done" })
    .click();
  await expect(page.locator(".typing-suggestions-viewport")).toHaveCount(0);
  await expect.poll(() => dockOnScreen(page)).toBe(true);
});

test("a caret the returning dock would cover moves it aside", async ({
  page,
}) => {
  await seedOutline(page, longTree(80));
  await openSeededOutline(page, { anchorId: "n0" });
  await expect.poll(() => dockOnScreen(page)).toBe(true);
  const row = (id: string) =>
    page.locator(`li[data-node-id="${id}"] > .outline-row .node-text`);

  // A caret well above the dock leaves it in place.
  await placeCaret(row("n20"), "end");
  await page.waitForTimeout(300);
  expect(await dockOnScreen(page)).toBe(true);

  // With no software keyboard to lift it, as with a hardware keyboard or after
  // iOS closes the keyboard and keeps focus, the caret can park under the dock.
  await settleScroll(page);
  await row("n20").evaluate((el) => {
    document.querySelector(".outline-scroll")!.scrollBy({
      top: el.getBoundingClientRect().bottom - (innerHeight - 40),
    });
  });
  await placeCaret(row("n20"), "end");
  await expect.poll(() => dockOnScreen(page)).toBe(false);
});

test("reduced motion fades the dock instead of sliding it", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedOutline(page, longTree(80));
  await openSeededOutline(page, { anchorId: "n0" });
  const cdp = await page.context().newCDPSession(page);
  await expect.poll(() => dockOnScreen(page)).toBe(true);
  await drag(cdp, -300);
  await expect.poll(() => dockOnScreen(page)).toBe(false);
  const style = await page.locator(".mobile-navigation").evaluate((el) => {
    const s = getComputedStyle(el);
    return { translate: s.translate, opacity: s.opacity };
  });
  expect(style).toEqual({ translate: "none", opacity: "0" });
});
