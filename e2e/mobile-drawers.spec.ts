import { expect, test, type Page } from "@playwright/test";

import {
  mockKeyboardViewport,
  openSeededOutline,
  seedOutline,
  type SeedNode,
} from "./fixtures";

// Include desktop scrollbar gutters in the narrow-window keyboard check.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const TARGET = "11111111-2222-3333-4444-555555555555";
const TREE: SeedNode[] = [
  { id: "tagged", parentId: null, prevSiblingId: null, text: "Ship #urgent" },
  {
    id: TARGET,
    parentId: null,
    prevSiblingId: "tagged",
    text: "Project Phoenix",
  },
  { id: "edit", parentId: null, prevSiblingId: TARGET, text: "" },
];
const editor = (page: Page) =>
  page.locator('li[data-node-id="edit"] .node-text');
const suggestions = (page: Page) => page.locator(".typing-suggestions");
const sheet = (page: Page) => page.locator(".menu-sheet");
const sheetDialog = (page: Page) => page.locator(".menu-sheet[data-open]");
const drawer = (page: Page) => page.locator(".typing-suggestions, .menu-sheet");
const quickAdd = (page: Page) =>
  page.getByRole("dialog", { name: "Quick add", exact: true });

async function load(page: Page, path = "/") {
  await seedOutline(page, TREE);
  if (path === "/") await openSeededOutline(page);
  else {
    await page.goto(path);
    await page
      .locator(".zoomed-title .node-text")
      .waitFor({ state: "visible" });
  }
}

async function setVisualViewport(
  page: Page,
  height: number,
  offsetTop: number,
) {
  await page.evaluate(
    ({ height, offsetTop }) => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, "height", {
        configurable: true,
        value: height,
      });
      Object.defineProperty(vv, "offsetTop", {
        configurable: true,
        value: offsetTop,
      });
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    },
    { height, offsetTop },
  );
}

async function settleSheet(page: Page) {
  await expect(sheetDialog(page)).toBeVisible();
  // Wait for entry before a locator can scroll the moving sheet. Sample
  // geometry and animation together, without backing off past a short slide.
  await expect
    .poll(
      () =>
        sheet(page).evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const bottom = visualViewport!.height + visualViewport!.offsetTop;
          return (
            rect.top >= visualViewport!.offsetTop &&
            Math.abs(rect.bottom - (bottom - 8)) < 0.5 &&
            rect.height > 0 &&
            el.getAnimations().length === 0
          );
        }),
      { intervals: [50] },
    )
    .toBe(true);
}

async function settleDrawer(page: Page) {
  if (await sheet(page).count()) await settleSheet(page);
  else {
    await expect(suggestions(page)).toHaveCSS("opacity", "1");
    await expect
      .poll(() =>
        suggestions(page).evaluate((el) =>
          Math.round(el.getBoundingClientRect().bottom),
        ),
      )
      .toBe(
        await page.evaluate(() =>
          Math.round(visualViewport!.height + visualViewport!.offsetTop),
        ),
      );
  }
}

async function swipeSheet(page: Page) {
  await settleSheet(page);
  const handle = await sheet(page)
    .locator('[data-slot="drawer-swipe-handle"]')
    .boundingBox();
  const x = handle!.x + handle!.width / 2;
  const y = handle!.y + handle!.height / 2;
  const distance = Math.max(
    200,
    (await sheetDialog(page).boundingBox())!.height * 0.7,
  );
  const cdp = await page.context().newCDPSession(page);
  // A short sheet needs a flick to reach the native dismissal snap point.
  // Describe a 100ms gesture instead of letting CDP/runner latency set its speed.
  const start = Date.now() / 1000;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
    timestamp: start,
  });
  for (let step = 1; step <= 5; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: y + (step * distance) / 5 }],
      timestamp: start + step * 0.02,
    });
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
    timestamp: start + 0.1,
  });
  await cdp.detach();
}

test.describe("narrow-screen drawers", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });

  test("slash keeps the caret, filters, and picks without changing surrounding text", async ({
    page,
  }) => {
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("Before /to");
    await expect(drawer(page)).toBeVisible();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type("do");
    await expect(page.getByRole("option", { name: /To-do/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /Paragraph/ })).toHaveCount(
      0,
    );
    await expect(page.locator(".typing-suggestions-viewport")).toBeVisible();
    await expect(
      suggestions(page).getByRole("button", { name: "Close" }),
    ).toHaveCount(0);
    await expect(suggestions(page).locator(".sheet-handle")).toHaveCount(0);
    await settleDrawer(page);
    await page.getByRole("option", { name: /To-do/ }).tap();
    await expect(drawer(page)).toHaveCount(0);
    await expect(editor(page)).toBeFocused();
    await expect(editor(page)).toHaveText("Before ");
    await expect(
      page.locator('li[data-node-id="edit"] [role="checkbox"]'),
    ).toBeVisible();
    await page.keyboard.type("after");
    await expect(editor(page)).toHaveText("Before after");
  });

  test("Escape leaves slash text untouched and short viewports shrink suggestions", async ({
    page,
  }) => {
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("/todo");
    await expect(drawer(page)).toBeVisible();
    await setVisualViewport(page, 180, 0);
    await expect
      .poll(() =>
        suggestions(page).evaluate((el) => el.getBoundingClientRect().height),
      )
      .toBeLessThan(140);
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(editor(page)).toHaveText("/todo");
    await expect(editor(page)).toBeFocused();
  });

  test("commands extend behind the iPhone accessory but the selected row clears it", async ({
    page,
  }) => {
    await load(page);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
      Object.defineProperty(window, "outerWidth", { value: 402 });
      Object.defineProperty(window, "outerHeight", { value: 874 });
    });
    await editor(page).tap();
    await setVisualViewport(page, 384, 302);
    await page.keyboard.type("/");
    await expect(suggestions(page)).toHaveCSS("opacity", "1");
    const bottom = () =>
      suggestions(page).evaluate((el) => el.getBoundingClientRect().bottom);
    // Synthetic Safari coordinates verify layout, not native WebKit painting.
    await expect.poll(bottom).toBe(302 + 484);
    await page.keyboard.press("ArrowUp");
    const last = page.getByRole("option").last();
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect
      .poll(() => last.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(302 + 384);
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, "scale", { value: 1.5 });
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await expect.poll(bottom).toBe(302 + 384);
  });

  test("typing suggestions replace the toolbar, scroll options, and dismiss outside", async ({
    page,
  }) => {
    await mockKeyboardViewport(page);
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("/");
    await expect(drawer(page)).toBeVisible();
    await expect(page.locator("[data-mobile-bar]")).toBeHidden();
    await settleDrawer(page);
    const first = page.getByRole("option").first();
    await expect
      .poll(() =>
        first.evaluate((el) => {
          const option = el.getBoundingClientRect();
          const scroll = el
            .closest(".typing-suggestions")!
            .getBoundingClientRect();
          return option.top >= scroll.top && option.bottom <= scroll.bottom;
        }),
      )
      .toBe(true);
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    const last = page.getByRole("option").last();
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect
      .poll(() =>
        last.evaluate((el) => {
          const option = el.getBoundingClientRect();
          const scroll = el
            .closest(".typing-suggestions")!
            .getBoundingClientRect();
          return option.top >= scroll.top && option.bottom <= scroll.bottom;
        }),
      )
      .toBe(true);
    // In both directions, an intermediate selected row stays out of the 16px
    // edge fades. First/last rows alone cannot catch dimmed keyboard selections.
    for (const keys of [["ArrowUp", "ArrowUp", "ArrowUp"], ["ArrowDown"]]) {
      for (const key of keys) await page.keyboard.press(key);
      await expect
        .poll(() =>
          page
            .locator('[role="option"][aria-selected="true"]')
            .evaluate((el) => {
              const option = el.getBoundingClientRect();
              const scroll = el
                .closest(".typing-suggestions-scroll")!
                .getBoundingClientRect();
              return (
                option.top >= scroll.top + 16 &&
                option.bottom <= scroll.bottom - 16
              );
            }),
        )
        .toBe(true);
    }
    // Await registration, not the exit itself, before sending Escape.
    const exitingInert = await page.evaluateHandle(() => ({
      result: new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          const menu = document.querySelector<HTMLElement>(
            ".typing-suggestions[data-exiting]",
          );
          if (menu) {
            observer.disconnect();
            resolve(menu.inert);
          }
        });
        observer.observe(document.body, {
          attributes: true,
          subtree: true,
          attributeFilter: ["data-exiting", "inert"],
        });
      }),
    }));
    await page.keyboard.press("Escape");
    expect(await exitingInert.evaluate(({ result }) => result)).toBe(true);
    await exitingInert.dispose();
    await expect(editor(page)).toHaveText("/");
    await expect(editor(page)).toBeFocused();
    await expect(suggestions(page)).toHaveCount(0);
    await expect(page.locator("[data-mobile-bar]")).toBeVisible();
    await page.keyboard.type("t");
    await expect(suggestions(page)).toBeVisible();
    // An outside tap is allowed to move focus naturally; the dock must not
    // trap it or delete the trigger when the user leaves the edited node.
    await page.touchscreen.tap(10, 100);
    await expect(suggestions(page)).toHaveCount(0);
    await expect(editor(page)).toHaveText("/t");
  });

  test("tag and link suggestions insert into the same focused node", async ({
    page,
  }) => {
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("#urg");
    await expect(drawer(page)).toBeVisible();
    await expect(editor(page)).toBeFocused();
    await settleDrawer(page);
    await page.locator('[role="option"] .tag-option[data-tag="urgent"]').tap();
    await expect(editor(page).locator('.tag[data-tag="urgent"]')).toBeVisible();
    await expect(drawer(page)).toHaveCount(0);
    await page.keyboard.type(" [[Phoe");
    await expect(drawer(page)).toBeVisible();
    await expect(editor(page)).toBeFocused();
    await settleDrawer(page);
    await page.getByRole("option", { name: /Project Phoenix/ }).tap();
    await expect(
      editor(page).locator(`[data-node-link="${TARGET}"]`),
    ).toBeVisible();
    await expect(drawer(page)).toHaveCount(0);
    await expect(editor(page)).toBeFocused();
  });

  test("a short tag sheet does not move an already visible caret or jump on dismissal", async ({
    page,
  }) => {
    const edit = TREE.find((node) => node.id === "edit");
    if (!edit) throw new Error("Drawer fixture must contain the edit node");
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `preceding-${i}`,
      parentId: null,
      prevSiblingId: i ? `preceding-${i - 1}` : TARGET,
      text: `Earlier note ${i}`,
    }));
    await seedOutline(page, [
      ...TREE.slice(0, 2),
      ...rows,
      { ...edit, prevSiblingId: "preceding-11" },
    ]);
    await page.goto("/");
    await expect(editor(page)).toBeVisible({ timeout: 15_000 });
    await editor(page).tap();
    await page.keyboard.type("Note ");
    await setVisualViewport(page, 420, 31);
    await editor(page).evaluate(() => {
      const range = window.getSelection()!.getRangeAt(0).cloneRange();
      range.collapse(false);
      document.querySelector(".outline-scroll")!.scrollBy({
        top: range.getBoundingClientRect().bottom - 280,
        behavior: "instant",
      });
    });
    const before = await page
      .locator(".outline-scroll")
      .evaluate((el) => el.scrollTop);
    await page.keyboard.type("#");
    await expect(suggestions(page)).toBeVisible();
    await expect
      .poll(() =>
        page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
      )
      .toBe(before);
    await page.keyboard.type("urg");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(editor(page)).toBeFocused();
    await expect
      .poll(() =>
        page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
      )
      .toBe(before);
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    expect(
      await page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
    ).toBe(before);
    await expect(editor(page)).toBeFocused();
    await expect(editor(page)).toHaveText("Note #urg");

    // Simulate a reported bottom safe area. Linux Chromium reports zero for
    // env(safe-area-inset-bottom), so supply the resulting margin explicitly.
    await page.setViewportSize({ width: 390, height: 620 });
    await setVisualViewport(page, 620, 0);
    await page.addStyleTag({
      content: ".typing-suggestions { margin-bottom: 34px !important; }",
    });
    await editor(page).evaluate(() => {
      const range = window.getSelection()!.getRangeAt(0).cloneRange();
      range.collapse(false);
      document.querySelector(".outline-scroll")!.scrollBy({
        top: range.getBoundingClientRect().bottom - (innerHeight - 100),
        behavior: "instant",
      });
    });
    await page.keyboard.type(" /");
    await expect(suggestions(page)).toBeVisible();
    await expect
      .poll(() =>
        suggestions(page).evaluate((panel) => {
          const range = window.getSelection()!.getRangeAt(0).cloneRange();
          range.collapse(false);
          return (
            panel.getBoundingClientRect().top -
            range.getBoundingClientRect().bottom
          );
        }),
      )
      .toBeGreaterThanOrEqual(7);
    await expect(editor(page)).toBeFocused();
  });

  test("daily chrome does not cover the caret in a short keyboard viewport", async ({
    page,
  }) => {
    const edit = TREE.find((node) => node.id === "edit");
    if (!edit) throw new Error("Drawer fixture must contain the edit node");
    await seedOutline(
      page,
      [
        ...TREE.slice(0, 2),
        { ...edit, parentId: "tagged", prevSiblingId: null },
      ],
      {
        kv: {
          "daily-index": [
            {
              key: "2030-06-12",
              value: { key: "2030-06-12", nodeId: "tagged" },
            },
          ],
        },
      },
    );
    await page.goto("/tagged");
    await expect(editor(page)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("week-calendar-month")).toBeVisible();
    await editor(page).tap();
    await page.keyboard.type("/");
    // Normal-flow daily chrome plus suggestions must leave room for a line.
    // Safari's native outer pan in smaller bands is not modeled here.
    await setVisualViewport(page, 320, 31);
    await expect(suggestions(page)).toBeVisible();
    await expect(page.getByTestId("week-calendar-month")).toBeHidden();
    await settleDrawer(page);
    const caretVisible = () =>
      editor(page).evaluate((el) => {
        const range = window.getSelection()!.getRangeAt(0).cloneRange();
        range.collapse(false);
        const caret = range.getBoundingClientRect();
        const top = el.closest(".outline-scroll")!.getBoundingClientRect().top;
        const bottom =
          document.querySelector(".typing-suggestions")?.getBoundingClientRect()
            .top ??
          document.querySelector("[data-mobile-bar]")!.getBoundingClientRect()
            .top;
        const hit = document.elementFromPoint(
          caret.left - 1,
          (caret.top + caret.bottom) / 2,
        );
        return (
          caret.top >= Math.max(31, top) &&
          caret.bottom < bottom &&
          el.contains(hit)
        );
      });
    await expect.poll(caretVisible).toBe(true);
    await expect(editor(page)).toBeFocused();
    // Visibility can precede the last frames of the smooth caret reveal.
    // Measure dismissal only after that existing scroll has stopped.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const scroller = document.querySelector(".outline-scroll")!;
              const y = scroller.scrollTop;
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve(scroller.scrollTop === y)),
              );
            }),
        ),
      )
      .toBe(true);
    const beforeClose = await page
      .locator(".outline-scroll")
      .evaluate((el) => el.scrollTop);
    expect(await caretVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await expect(suggestions(page)).toHaveCount(0);
    await expect(editor(page)).toBeFocused();
    await expect.poll(caretVisible).toBe(true);
    expect(
      await page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
    ).toBe(beforeClose);
    await editor(page).evaluate((el) => el.blur());
    await expect(page.locator(".outline-chrome")).toHaveCSS(
      "position",
      "static",
    );
  });

  test("wrapped quick-add keeps its caret inside the clipped draft when the keyboard shrinks", async ({
    page,
  }) => {
    await load(page);
    await page.keyboard.press("q");
    const draft = page.locator(".quick-add-editor [contenteditable]");
    await expect(draft).toBeFocused();
    const text =
      "A long capture with enough words to wrap across several lines and keep the final editing position far below its first line /todo";
    await page.keyboard.type(text);
    await setVisualViewport(page, 260, 31);
    await expect(suggestions(page)).toBeVisible();
    const caretVisible = () =>
      draft.evaluate((el) => {
        const range = window.getSelection()!.getRangeAt(0).cloneRange();
        range.collapse(false);
        const caret = range.getBoundingClientRect();
        const popup = el.closest('[role="dialog"]')!.getBoundingClientRect();
        const hit = document.elementFromPoint(
          caret.left - 1,
          (caret.top + caret.bottom) / 2,
        );
        return (
          caret.top >= popup.top &&
          caret.bottom <= popup.bottom &&
          el.contains(hit)
        );
      });
    await expect.poll(caretVisible).toBe(true);
    await expect(draft).toBeFocused();
    await page.keyboard.press("Backspace");
    await page.keyboard.type("o");
    await expect.poll(caretVisible).toBe(true);
    await page.keyboard.press("Escape");
    await expect(draft).toHaveText(text);
    await expect(draft).toBeFocused();
  });

  test("View does not reopen a dismissed menu after crossing the breakpoint", async ({
    page,
  }) => {
    await load(page);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await expect(drawer(page)).toBeVisible();
    await page.setViewportSize({ width: 900, height: 844 });
    await expect(drawer(page)).toHaveCount(0);
    const menu = page.locator('[data-slot="dropdown-menu-content"]');
    // Either dismiss on transition or carry the open state into the desktop menu.
    if (!(await menu.isVisible()))
      await page.getByRole("button", { name: "View options" }).click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(drawer(page)).toHaveCount(0);
  });

  test("zoomed title uses a drawer and Escape preserves the typed trigger", async ({
    page,
  }) => {
    await load(page, "/edit");
    const title = page.locator(".zoomed-title .node-text");
    await title.tap();
    await page.keyboard.type("/paragraph");
    await expect(drawer(page)).toBeVisible();
    await expect(title).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(title).toHaveText("/paragraph");
  });

  test("header toggles stay open, one-shot actions close, and wider screens keep menus", async ({
    page,
  }) => {
    await load(page);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await expect(drawer(page)).toBeVisible();
    await settleSheet(page);
    const completed = page.getByRole("menuitemcheckbox", {
      name: "Show completed",
    });
    const previous = await completed.getAttribute("aria-checked");
    await completed.tap();
    await expect(completed).toHaveAttribute(
      "aria-checked",
      previous === "true" ? "false" : "true",
    );
    await expect(drawer(page)).toBeVisible();
    await expect(sheetDialog(page)).toBeVisible();
    await expect(
      sheet(page).locator('[data-slot="drawer-swipe-handle"]'),
    ).toBeVisible();
    await expect(page.locator('[data-slot="drawer-overlay"]')).toBeVisible();
    await settleSheet(page);
    await page.getByRole("menuitem", { name: "Collapse all" }).tap();
    await expect(drawer(page)).toBeHidden();
    await page.setViewportSize({ width: 768, height: 844 });
    await page.getByRole("button", { name: "View options" }).click();
    await expect(
      page.locator('[data-slot="dropdown-menu-content"]'),
    ).toBeVisible();
    await expect(drawer(page)).toHaveCount(0);
  });

  test("quick-add child drawers dismiss independently and destination search picks a target", async ({
    page,
  }) => {
    await seedOutline(page, [
      ...TREE,
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `later-${i}`,
        parentId: null,
        prevSiblingId: i ? `later-${i - 1}` : "edit",
        text: `Later note ${i}`,
      })),
    ]);
    await page.goto("/");
    await expect(editor(page)).toBeVisible({ timeout: 15_000 });
    await page
      .locator(".outline-scroll")
      .evaluate((el) => el.scrollTo({ top: 400, behavior: "instant" }));
    await expect
      .poll(() =>
        page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
      )
      .toBe(400);
    await page.keyboard.press("q");
    await expect(quickAdd(page)).toBeVisible();
    const draft = page.locator(".quick-add-editor [contenteditable]");
    await draft.tap();
    await page.keyboard.type("Capture /todo");
    await expect(drawer(page)).toBeVisible();
    await expect(draft).toBeFocused();
    await settleDrawer(page);
    const draftBox = (await draft.boundingBox())!;
    const suggestionsBox = (await suggestions(page).boundingBox())!;
    expect(draftBox.y + draftBox.height).toBeLessThan(suggestionsBox.y);
    await setVisualViewport(page, 260, 31);
    await expect(suggestions(page)).toBeVisible();
    await expect
      .poll(async () => {
        const text = (await draft.boundingBox())!;
        const menu = (await suggestions(page).boundingBox())!;
        return text.y >= 31 && text.y + text.height < menu.y;
      })
      .toBe(true);
    await expect(draft).toBeFocused();
    await setVisualViewport(page, 844, 0);
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(quickAdd(page)).toBeVisible();
    await expect(draft).toHaveText("Capture /todo");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("o");
    await expect(drawer(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(quickAdd(page)).toBeVisible();
    await expect(draft).toHaveText("Capture /todo");
    await page.locator("[data-quick-add-dest]").tap();
    await expect(drawer(page)).toBeVisible();
    await settleSheet(page);
    await expect(drawer(page).getByPlaceholder("Capture into…")).toBeFocused();
    expect(
      await page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
    ).toBe(400);
    await page.touchscreen.tap(10, 100);
    await expect(drawer(page)).toBeHidden();
    await expect(quickAdd(page)).toBeVisible();
    await page.locator("[data-quick-add-dest]").tap();
    await expect(drawer(page)).toBeVisible();
    await drawer(page).getByPlaceholder("Capture into…").fill("Phoenix");
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toBeHidden();
    await expect(quickAdd(page)).toBeVisible();
    await expect(draft).toHaveText("Capture /todo");
    await expect(page.locator("[data-quick-add-dest]")).toHaveAttribute(
      "data-quick-add-dest",
      "Today",
    );
    await page.locator("[data-quick-add-dest]").tap();
    await expect(drawer(page)).toBeVisible();
    await swipeSheet(page);
    await expect(drawer(page)).toBeHidden();
    await expect(quickAdd(page)).toBeVisible();
    await expect(draft).toHaveText("Capture /todo");
    await expect(page.locator("[data-quick-add-dest]")).toHaveAttribute(
      "data-quick-add-dest",
      "Today",
    );
    await page.locator("[data-quick-add-dest]").tap();
    await drawer(page).getByPlaceholder("Capture into…").fill("Phoenix");
    await expect(
      drawer(page).getByRole("option", { name: "Project Phoenix" }),
    ).toBeInViewport();
    await settleSheet(page);
    await setVisualViewport(page, 420, 67);
    await settleSheet(page);
    await expect(
      drawer(page).getByRole("option", { name: "Project Phoenix" }),
    ).toBeInViewport();
    await drawer(page).getByRole("option", { name: "Project Phoenix" }).tap();
    await expect(drawer(page)).toBeHidden();
    await expect(quickAdd(page)).toBeVisible();
    await expect(page.locator("[data-quick-add-dest]")).toHaveAttribute(
      "data-quick-add-dest",
      "Project Phoenix",
    );
    await expect(draft).toHaveText("Capture /todo");
    await expect(draft).toBeFocused();
    const beforeClose = await page
      .locator(".outline-scroll")
      .evaluate((el) => el.scrollTop);
    await page.keyboard.press("Escape");
    await expect(quickAdd(page)).toBeHidden();
    await expect
      .poll(() =>
        page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
      )
      .toBe(beforeClose);
  });

  test("date suggestions use the drawer and insert a date token", async ({
    page,
  }) => {
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("[[2030-06-12");
    await expect(drawer(page)).toBeVisible();
    await settleDrawer(page);
    await page.getByRole("option").first().tap();
    await expect(
      editor(page).locator('[data-date-link="2030-06-12"]'),
    ).toBeVisible();
    await expect(editor(page)).toBeFocused();
  });

  test("empty results stay dismissible without editing or blurring the node", async ({
    page,
  }) => {
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("/not-a-command");
    await expect(drawer(page)).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    await settleDrawer(page);
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(editor(page)).toHaveText("/not-a-command");
    await expect(editor(page)).toBeFocused();
  });

  test("opening another dialog from App transfers focus without leaving a drawer", async ({
    page,
  }) => {
    await load(page);
    await page.getByRole("button", { name: /^More/ }).tap();
    await settleSheet(page);
    await page.getByRole("menuitem", { name: /What’s new/ }).tap();
    await expect(drawer(page)).toBeHidden();
    const changelog = page.getByRole("dialog", { name: "What’s new" });
    await expect(changelog).toBeVisible();
    await expect
      .poll(() =>
        changelog.evaluate((el) => el.contains(document.activeElement)),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(changelog).toBeHidden();
    await page.getByRole("button", { name: /^More/ }).tap();
    await settleSheet(page);
    const opened = page.waitForEvent("popup");
    await page.getByRole("menuitem", { name: "Terms", exact: true }).tap();
    const terms = await opened;
    await expect(terms).toHaveURL(/\/terms$/);
    await terms.close();
    await expect(drawer(page)).toBeHidden();
  });

  test("scrolling commands does not pick the touched option or blur the editor", async ({
    page,
  }) => {
    await load(page);
    await editor(page).tap();
    await page.keyboard.type("/");
    // Measure the touch origin after the option finishes sliding into place.
    await settleDrawer(page);
    const scroll = page.locator(".typing-suggestions-scroll");
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollHeight > el.clientHeight))
      .toBe(true);
    // Begin on an option, not the handle: a scroll must not run that command.
    const option = page.getByRole("option").nth(1);
    await expect(option).toBeInViewport();
    const box = (await option.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 8; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y - step * 18 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    await expect(drawer(page)).toBeVisible();
    await expect(editor(page)).toHaveText("/");
    await expect(editor(page)).toBeFocused();
  });

  test("modal content scrolls independently, a pull can reverse, and dismissal unlocks the page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 360 });
    await seedOutline(
      page,
      Array.from({ length: 30 }, (_, i) => ({
        id: `row-${i}`,
        parentId: null,
        prevSiblingId: i ? `row-${i - 1}` : null,
        text: `Outline row ${i}`,
      })),
    );
    await page.goto("/");
    await expect(page.locator(".node-text").first()).toBeVisible({
      timeout: 15_000,
    });
    expect(
      await page.locator(".outline-scroll").evaluate((el) => el.scrollHeight),
    ).toBeGreaterThan(620);
    const trigger = page.getByRole("button", { name: /^More/ });
    await trigger.tap();
    await settleSheet(page);
    const body = sheet(page).locator(".menu-sheet-content");
    const box = (await body.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 90);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(90);
    const scrollDistance = await body.evaluate((el) => el.scrollHeight);
    await page.mouse.wheel(0, scrollDistance);
    await expect
      .poll(() => body.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    await settleSheet(page);
    await expect(
      body.getByRole("menuitem", { name: "Sign out" }),
    ).toBeInViewport();
    await settleSheet(page);
    await page.mouse.wheel(0, -scrollDistance);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);

    // The Drawer owns handle dragging. Content scrolling must not drag the
    // sheet or activate a menu item; only the handle starts a pull.
    const handle = (await sheet(page)
      .locator('[data-slot="drawer-swipe-handle"]')
      .boundingBox())!;
    const y = handle.y + handle.height / 2;
    const x = handle.x + handle.width / 2;
    const top = (await sheet(page).boundingBox())!.y;
    const pageY = await page
      .locator(".outline-scroll")
      .evaluate((el) => el.scrollTop);
    const cdp = await page.context().newCDPSession(page);
    const start = Date.now() / 1000;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
      timestamp: start,
    });
    for (let step = 1; step <= 8; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + step * 20 }],
        timestamp: start + step * 0.02,
      });
    }
    await expect
      .poll(async () => (await sheet(page).boundingBox())!.y)
      .toBeGreaterThan(top + 50);
    await expect(page.locator('[data-slot="drawer-overlay"]')).not.toHaveCSS(
      "opacity",
      "1",
    );
    expect(
      await page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
    ).toBe(pageY);
    for (let step = 7; step >= 0; step--) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + step * 20 }],
        timestamp: start + 0.4 + (7 - step) * 0.02,
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
      timestamp: start + 0.82,
    });
    await cdp.detach();
    // Reversing must keep the sheet open and return it to rest, not strand
    // it partway down.
    await settleSheet(page);
    await expect(page.locator('[data-slot="drawer-overlay"]')).toHaveCSS(
      "opacity",
      "1",
    );
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toBeHidden();
    await expect(trigger).toBeFocused();
    await page
      .locator(".outline-scroll")
      .hover({ position: { x: 180, y: 100 } });
    await page.mouse.wheel(0, 120);
    await expect
      .poll(() =>
        page.locator(".outline-scroll").evaluate((el) => el.scrollTop),
      )
      .toBeGreaterThan(pageY);
  });

  test("reduced motion and increased contrast keep modal controls and dismissal usable", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
    await load(page);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await settleSheet(page);
    await expect(sheet(page)).toHaveCSS("backdrop-filter", "none");
    await page.getByRole("menuitemcheckbox", { name: "Show completed" }).tap();
    await expect(drawer(page)).toBeVisible();
    await settleSheet(page);
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toBeHidden();
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await swipeSheet(page);
    await expect(drawer(page)).toBeHidden();
  });

  test("a sheet with a text field stays above a docked keyboard", async ({
    page,
  }) => {
    await load(page);
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    const find = page.getByRole("combobox", { name: "Find nodes and actions" });
    await expect(find).toBeFocused();
    await settleSheet(page);
    await setVisualViewport(page, 420, 0);
    await expect
      .poll(() =>
        sheet(page).evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= 420.5 && box.height > 200;
        }),
      )
      .toBe(true);
    await expect(find).toBeInViewport();
    await setVisualViewport(page, 844, 0);
    await settleSheet(page);
    await page.keyboard.press("Escape");
    await expect(sheetDialog(page)).toHaveCount(0);
  });

  test("sheet entry stays bottom-anchored and focus follows pointer or keyboard input", async ({
    page,
  }) => {
    await load(page);
    const trigger = page.getByRole("button", { name: "More", exact: true });
    await trigger.tap();
    await settleSheet(page);
    await expect(sheetDialog(page)).toBeFocused();
    // iOS tries to scroll the outer dialog when offscreen content gets focus
    // during entry. Only the inner content may scroll, never the whole sheet.
    expect(
      await sheetDialog(page).evaluate((el) => {
        el.scrollTop = 400;
        return el.scrollTop;
      }),
    ).toBe(0);
    await settleSheet(page);
    await page.keyboard.press("Tab");
    const first = drawer(page).getByRole("menuitem").first();
    await expect(first).toBeFocused();
    await page.touchscreen.tap(4, 100);
    await expect(sheetDialog(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS("outline-style", "none");
    await page.keyboard.press("Enter");
    await settleSheet(page);
    await expect(first).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheetDialog(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS("outline-style", "solid");
    // A keyboard opening must not leak its focus policy into the next tap.
    await trigger.tap();
    await settleSheet(page);
    await expect(sheetDialog(page)).toBeFocused();
    await page.touchscreen.tap(4, 100);
    await expect(sheetDialog(page)).toHaveCount(0);
  });

  test("calendar drawer pages months and navigates to a chosen day", async ({
    page,
  }) => {
    await seedOutline(page, TREE, {
      kv: {
        "daily-index": [
          { key: "2030-06-12", value: { key: "2030-06-12", nodeId: "tagged" } },
          { key: "2030-07-15", value: { key: "2030-07-15", nodeId: TARGET } },
        ],
      },
    });
    await page.goto("/tagged");
    await page.getByTestId("week-calendar-month").tap();
    await expect(drawer(page)).toBeVisible();
    await settleSheet(page);
    // Dragging the calendar's content must not start a sheet drag.
    const content = sheet(page).locator(".menu-sheet-content");
    const box = (await content.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const top = (await sheet(page).boundingBox())!.y;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 40, { steps: 4 });
    expect((await sheet(page).boundingBox())!.y).toBeCloseTo(top, 0);
    await page.mouse.up();
    await page.getByTestId("month-picker-next").tap();
    await expect(drawer(page)).toContainText("July 2030");
    await settleSheet(page);
    const day = drawer(page).locator('[data-day-key="2030-07-15"]');
    expect((await day.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await day.tap();
    // With the stream suspended, a calendar pick navigates to one daily note.
    await expect(page).toHaveURL(new RegExp(`/${TARGET}$`));
    await expect(drawer(page)).toBeHidden();
  });
});

test("767px uses drawers even with a mouse; 768px uses caret menus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 767, height: 800 });
  await load(page);
  await editor(page).click();
  await page.keyboard.type("/");
  await expect(drawer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 768, height: 800 });
  await page.keyboard.type("t");
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);
});

test("keyboard opening App focuses its first item and supports immediate arrows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 360 });
  await seedOutline(
    page,
    Array.from({ length: 30 }, (_, i) => ({
      id: `row-${i}`,
      parentId: null,
      prevSiblingId: i ? `row-${i - 1}` : null,
      text: `Outline row ${i}`,
    })),
  );
  await page.goto("/");
  await expect(page.locator(".node-text").first()).toBeVisible({
    timeout: 15_000,
  });
  expect(
    await page.locator(".outline-scroll").evaluate((el) => el.scrollHeight),
  ).toBeGreaterThan(620);
  expect(
    await page.locator(".outline-scroll").evaluate((el) => {
      // SAFETY: OutlineEditor renders .outline-scroll as an HTML div.
      return (el as HTMLElement).offsetWidth - el.clientWidth;
    }),
  ).toBeGreaterThan(0);
  const trigger = page.getByRole("button", { name: /^More/ });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const items = drawer(page).locator('button[role^="menuitem"]:not(:disabled)');
  await expect(items.first()).toBeFocused();
  await settleSheet(page);
  // The editor's classic scrollbar must not push the sheet outside the viewport.
  await expect
    .poll(() =>
      sheetDialog(page).evaluate(
        (el) =>
          el.getBoundingClientRect().right <=
          document.documentElement.clientWidth,
      ),
    )
    .toBe(true);
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(items.last()).toBeFocused();
  await expect(items.last()).toBeInViewport();
  expect(
    await sheet(page)
      .locator(".menu-sheet-content")
      .evaluate((el) => el.scrollTop),
  ).toBeGreaterThan(0);
  await page.keyboard.press("ArrowDown");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items.last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
