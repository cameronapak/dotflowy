import { expect, test, type CDPSession, type Page } from "@playwright/test";

import {
  openSeededOutline,
  seedOutline,
  STANDARD_TREE,
  type SeedNode,
} from "./fixtures";

// A sideways touch swipe on a row toggles it in the node selection.
// Real touch input through CDP, so the browser's touch-action and pointer
// event pipeline decide what reaches the swipe, as on a phone.
test.use({
  hasTouch: true,
  isMobile: true,
  viewport: { width: 390, height: 844 },
});

const structure = async (page: Page) => {
  const nodes: SeedNode[] = await page.evaluate(async () =>
    (await fetch("/api/nodes")).json(),
  );
  return nodes.map((n) => [n.id, n.parentId, n.prevSiblingId]).sort();
};

const selected = (page: Page) =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>("li[data-selected]"),
      (li) => li.dataset.nodeId,
    ),
  );

/** Where a row sits on screen, and how far the canvas is panned sideways. */
const placement = (page: Page, id: string) =>
  page.evaluate((id) => {
    const row = document.querySelector(`li[data-node-id="${id}"]`)!;
    const canvas = document.querySelector(".outline-canvas-viewport")!;
    return [Math.round(row.getBoundingClientRect().top), canvas.scrollLeft];
  }, id);

/** One finger: down at the row's text, optional hold, then move by (dx, dy)
 *  over six steps, then lift. */
async function swipe(
  page: Page,
  cdp: CDPSession,
  id: string,
  dx: number,
  {
    dy = 0,
    holdMs = 0,
    from = 30,
    nth = 0,
    beforeLastMove,
  }: {
    dy?: number;
    holdMs?: number;
    from?: number;
    nth?: number;
    beforeLastMove?: () => Promise<void>;
  } = {},
) {
  const box = await page
    .locator(`li[data-node-id="${id}"] > .outline-row .node-text`)
    .nth(nth)
    .boundingBox();
  if (!box) throw new Error(`row ${id} has no text box`);
  const x = box.x + Math.min(from, box.width / 2);
  const y = box.y + box.height / 2;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  // Gesture duration, not a rendering wait.
  if (holdMs) await new Promise((resolve) => setTimeout(resolve, holdMs));
  for (let step = 1; step <= 6; step++) {
    if (step === 6) await beforeLastMove?.();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + (dx * step) / 6, y: y + (dy * step) / 6 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

test("swiping a row selects it, again unselects it, and nothing moves", async ({
  page,
}) => {
  const tree = [
    ...STANDARD_TREE,
    { id: "delta", parentId: null, prevSiblingId: "charlie", text: "Delta" },
  ];
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "alpha" });
  const before = await structure(page);
  const cdp = await page.context().newCDPSession(page);

  // Too short, too vertical, or after a long-press hold: not a swipe.
  await swipe(page, cdp, "charlie", 30);
  await swipe(page, cdp, "charlie", -30);
  await swipe(page, cdp, "charlie", 90, { dy: 120 });
  await swipe(page, cdp, "charlie", 90, { holdMs: 500 });
  await expect(page.locator(".outline-row[data-swiping]")).toHaveCount(0);
  expect(await selected(page)).toEqual([]);

  // Selecting opens the selection bar above the outline. The swiped row stays
  // exactly where the finger left it: no vertical jump, no sideways pan.
  const resting = await placement(page, "charlie");
  await swipe(page, cdp, "charlie", 90);
  await expect.poll(() => selected(page)).toEqual(["charlie"]);
  await expect(page.getByText("1 selected")).toBeVisible();
  expect(await placement(page, "charlie")).toEqual(resting);
  // A swipe is not a tap: no caret, so the phone keyboard stays closed.
  await expect(page.locator(".node-text:focus")).toHaveCount(0);

  // Another row joins the run; swiping it again takes it back out.
  await swipe(page, cdp, "delta", 90);
  await expect.poll(() => selected(page)).toEqual(["charlie", "delta"]);
  // A lifted bullet is no longer a tap-to-add, even without a single move.
  const anchor = page.locator('li[data-node-id="charlie"] .bullet');
  const box = (await anchor.boundingBox())!;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await expect(page.locator(".drag-pill")).toBeVisible();
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(page.locator(".drag-pill")).toHaveCount(0);
  expect(await selected(page)).toEqual(["charlie", "delta"]);
  await anchor.tap();
  await expect.poll(() => selected(page)).toEqual(["charlie"]);
  await page.locator('li[data-node-id="delta"] .bullet').tap();
  await expect.poll(() => selected(page)).toEqual(["charlie", "delta"]);
  await swipe(page, cdp, "delta", 90);
  await expect.poll(() => selected(page)).toEqual(["charlie"]);

  // Either direction toggles (Craft's swipe goes left): left adds, left removes.
  await swipe(page, cdp, "delta", -90);
  await expect.poll(() => selected(page)).toEqual(["charlie", "delta"]);
  await swipe(page, cdp, "delta", -90);
  await expect.poll(() => selected(page)).toEqual(["charlie"]);

  // Escape returns to editing. A final move before lift must not reselect.
  const charlie = page.locator('li[data-node-id="charlie"]');
  await swipe(page, cdp, "charlie", 90, {
    beforeLastMove: async () => {
      await expect(charlie).toHaveAttribute("data-swipe-tint", "unselect");
      await page.keyboard.press("Escape");
      await expect.poll(() => selected(page)).toEqual([]);
    },
  });
  await expect(charlie.locator(".node-text").first()).toBeFocused();
  expect(await selected(page)).toEqual([]);
  await swipe(page, cdp, "charlie", 90);
  await expect.poll(() => selected(page)).toEqual(["charlie"]);

  // Unselecting the last row closes the bar, and the row still doesn't move.
  await swipe(page, cdp, "charlie", 90);
  await expect.poll(() => selected(page)).toEqual([]);
  await expect(page.getByText("1 selected")).toHaveCount(0);
  await expect.poll(() => placement(page, "charlie")).toEqual(resting);

  // Swipes select; they never restructure the outline.
  expect(await structure(page)).toEqual(before);
});

test("a tap on a link opens its menu, and a swipe that starts on it selects the row", async ({
  page,
}) => {
  await seedOutline(page, [
    ...STANDARD_TREE,
    {
      id: "link",
      parentId: null,
      prevSiblingId: "charlie",
      text: "[A page whose title fills the row](https://example.com/page)",
    },
  ]);
  await openSeededOutline(page, { anchorId: "alpha" });
  const cdp = await page.context().newCDPSession(page);
  const link = page.locator('li[data-node-id="link"] a[data-link]');
  const menu = page.getByRole("menu", { name: "Link actions" });

  // The swipe now sees touches on a link. A tap is still the link's own.
  await link.tap();
  await expect(menu).toBeVisible();
  expect(await selected(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The link covers the row's text, so the finger has nowhere else to start.
  await swipe(page, cdp, "link", 90);
  await expect.poll(() => selected(page)).toEqual(["link"]);
  // A swipe is not a tap: the link does not open its menu.
  await expect(menu).toHaveCount(0);
  await swipe(page, cdp, "link", 90);
  await expect.poll(() => selected(page)).toEqual([]);
});

test("a swiped selection completes, reorders, and numbers its rows from the dock", async ({
  page,
}) => {
  const tree = [
    ...STANDARD_TREE,
    { id: "delta", parentId: null, prevSiblingId: "charlie", text: "Delta" },
    {
      id: "echo",
      parentId: null,
      prevSiblingId: "delta",
      text: "",
      mirrorOf: "bravo",
    },
  ];
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "alpha" });
  const cdp = await page.context().newCDPSession(page);
  const action = (name: string) =>
    page
      .locator("[data-selection-menu] .typing-suggestions")
      .getByRole("option", { name, exact: true });
  const nodes = async () => {
    const list: SeedNode[] = await page.evaluate(async () =>
      (await fetch("/api/nodes")).json(),
    );
    return new Map(list.map((n) => [n.id, n]));
  };

  // Move up keeps the selection open for another step.
  await swipe(page, cdp, "charlie", 90);
  await swipe(page, cdp, "delta", 90);
  await expect.poll(() => selected(page)).toEqual(["charlie", "delta"]);
  await expect(action("Numbered list")).toBeVisible();
  await action("Move up").click();
  await expect.poll(() => selected(page)).toEqual(["charlie", "delta"]);
  await expect
    .poll(async () => (await nodes()).get("charlie")?.prevSiblingId)
    .toBe("alpha");

  // Complete marks both done in one step and closes the selection.
  await action("Complete").click();
  await expect.poll(() => selected(page)).toEqual([]);
  await expect
    .poll(async () => {
      const n = await nodes();
      return [n.get("charlie")?.completed, n.get("delta")?.completed];
    })
    .toEqual([true, true]);

  // One undo step restores both.
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(async () => {
      const n = await nodes();
      return [n.get("charlie")?.completed, n.get("delta")?.completed];
    })
    .toEqual([false, false]);

  // A mirror row completes its source, whose state it shows. (Undo brought
  // the earlier selection back, as on desktop; leave it first.)
  await page
    .getByRole("toolbar", { name: "Selection" })
    .getByRole("button", { name: "Done" })
    .click();
  // Start past the mirror badge, a control that keeps its own presses.
  await swipe(page, cdp, "echo", 90, { from: 140 });
  await expect.poll(() => selected(page)).toEqual(["echo"]);
  await action("Complete").click();
  await expect
    .poll(async () => {
      const n = await nodes();
      return [n.get("bravo")?.completed, n.get("echo")?.completed];
    })
    .toEqual([true, false]);
});

test("Delete and Move on a swiped selection keep the keyboard closed", async ({
  page,
}) => {
  await seedOutline(page, [
    ...STANDARD_TREE,
    { id: "delta", parentId: null, prevSiblingId: "charlie", text: "Delta" },
  ]);
  await openSeededOutline(page, { anchorId: "alpha" });
  const cdp = await page.context().newCDPSession(page);
  const action = (name: string) =>
    page
      .locator("[data-selection-menu] .typing-suggestions")
      .getByRole("option", { name, exact: true });
  // Anything focused that types: a row's text or the picker's search box.
  const typing = page.locator(".node-text:focus, input:focus");
  // Focus lands after the commit that removes or opens something; let it.
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );

  // Delete: the row goes, and no neighbor takes a caret.
  await swipe(page, cdp, "charlie", 90);
  await expect.poll(() => selected(page)).toEqual(["charlie"]);
  await action("Delete").click();
  await expect(page.locator('li[data-node-id="charlie"]')).toHaveCount(0);
  await settle();
  await expect(typing).toHaveCount(0);

  // Move: the picker opens without focusing its search box, and dismissing it
  // brings the selection back, still without a caret.
  await swipe(page, cdp, "delta", 90);
  await expect.poll(() => selected(page)).toEqual(["delta"]);
  await action("Move").click();
  const search = page.getByPlaceholder("Move under...");
  await expect(search).toBeVisible();
  await settle();
  await expect(typing).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect.poll(() => selected(page)).toEqual(["delta"]);
  await settle();
  await expect(typing).toHaveCount(0);

  // Picking a destination (tapping the search box is the person's choice to
  // type) moves the row and leaves nothing focused.
  await action("Move").click();
  await search.tap();
  await search.fill("Alpha");
  await page.getByRole("option", { name: "Alpha", exact: true }).tap();
  await expect(
    page.locator('li[data-node-id="delta"][data-parent-id="alpha"]'),
  ).toBeVisible();
  await settle();
  await expect(typing).toHaveCount(0);
});

test("a circle tap toggles its row, and sliding from a circle selects the run", async ({
  page,
}) => {
  const tree = [
    ...STANDARD_TREE,
    { id: "delta", parentId: null, prevSiblingId: "charlie", text: "Delta" },
  ];
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "alpha" });
  const cdp = await page.context().newCDPSession(page);
  const circleAt = async (id: string) => {
    const box = (await page
      .locator(`li[data-node-id="${id}"] > .outline-row`)
      .boundingBox())!;
    return { x: box.x + box.width - 17, y: box.y + box.height / 2 };
  };
  const touch = (
    type: "touchStart" | "touchMove" | "touchEnd",
    points: { x: number; y: number }[],
  ) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const scrollTop = () =>
    page.evaluate(() => document.querySelector(".outline-scroll")!.scrollTop);

  await swipe(page, cdp, "bravo", 90);
  await expect.poll(() => selected(page)).toEqual(["bravo"]);

  // Tapping an empty circle adds its row; tapping a filled one removes it.
  const charlie = await circleAt("charlie");
  await touch("touchStart", [charlie]);
  await touch("touchEnd", []);
  await expect.poll(() => selected(page)).toEqual(["bravo", "charlie"]);
  await touch("touchStart", [charlie]);
  await touch("touchEnd", []);
  await expect.poll(() => selected(page)).toEqual(["bravo"]);
  await expect(page.locator(".node-text:focus")).toHaveCount(0);

  // Hold Delta's circle and slide up to Bravo's: the run between selects,
  // and the outline doesn't scroll under the finger.
  const before = await scrollTop();
  const delta = await circleAt("delta");
  const bravo = await circleAt("bravo");
  await touch("touchStart", [delta]);
  for (let step = 1; step <= 8; step++)
    await touch("touchMove", [
      { x: delta.x, y: delta.y + ((bravo.y - delta.y) * step) / 8 },
    ]);
  await touch("touchEnd", []);
  await expect
    .poll(() => selected(page))
    .toEqual(["bravo", "charlie", "delta"]);
  expect(await scrollTop()).toBe(before);

  // Sliding from a filled circle unselects instead: Delta's circle up to
  // Charlie's leaves only Bravo.
  const charlie2 = await circleAt("charlie");
  await touch("touchStart", [delta]);
  for (let step = 1; step <= 6; step++)
    await touch("touchMove", [
      { x: delta.x, y: delta.y + ((charlie2.y - delta.y) * step) / 6 },
    ]);
  await touch("touchEnd", []);
  await expect.poll(() => selected(page)).toEqual(["bravo"]);
  expect(await scrollTop()).toBe(before);

  // A filled slide over every selected row ends the selection on release.
  await swipe(page, cdp, "charlie", 90);
  await expect.poll(() => selected(page)).toEqual(["bravo", "charlie"]);
  const charlie3 = await circleAt("charlie");
  const bravo3 = await circleAt("bravo");
  await touch("touchStart", [bravo3]);
  for (let step = 1; step <= 6; step++)
    await touch("touchMove", [
      { x: bravo3.x, y: bravo3.y + ((charlie3.y - bravo3.y) * step) / 6 },
    ]);
  await touch("touchEnd", []);
  await expect.poll(() => selected(page)).toEqual([]);

  // From one filled circle, sliding up reaches unselected rows, so it grows
  // the selection; sliding back down over selected rows unselects them.
  const slide = async (from: string, to: string) => {
    // Press once the swiped row has glided back into place.
    await expect(page.locator(".outline-row[data-swipe-return]")).toHaveCount(
      0,
    );
    const a = await circleAt(from);
    const b = await circleAt(to);
    const top = await scrollTop();
    await touch("touchStart", [a]);
    for (let step = 1; step <= 6; step++)
      await touch("touchMove", [{ x: a.x, y: a.y + ((b.y - a.y) * step) / 6 }]);
    await touch("touchEnd", []);
    // The slide itself never scrolls the outline.
    expect(await scrollTop()).toBe(top);
  };
  await swipe(page, cdp, "delta", 90);
  await expect.poll(() => selected(page)).toEqual(["delta"]);
  await slide("delta", "bravo");
  await expect
    .poll(() => selected(page))
    .toEqual(["bravo", "charlie", "delta"]);
  await slide("charlie", "delta");
  await expect.poll(() => selected(page)).toEqual(["bravo"]);
});

test("a newer selection command supersedes a held touch", async ({ page }) => {
  const nodes = Array.from({ length: 8 }, (_, i) => ({
    id: `a${i}`,
    text: `Row ${i}`,
    parentId: null,
    prevSiblingId: i ? `a${i - 1}` : null,
  }));
  await seedOutline(page, nodes);
  await openSeededOutline(page, { anchorId: "a0" });
  const cdp = await page.context().newCDPSession(page);
  const before = await structure(page);
  const row = (i: number) =>
    page.locator(`li[data-node-id="a${i}"] > .outline-row`);
  const all = nodes.map((n) => n.id);
  for (const gesture of ["row", "circle", "slide", "reorder", "escape"]) {
    await swipe(page, cdp, "a2", 90);
    await expect.poll(() => selected(page)).toEqual(["a2"]);
    if (gesture === "slide") {
      await swipe(page, cdp, "a3", 90);
      await expect.poll(() => selected(page)).toEqual(["a2", "a3"]);
    }
    await expect(page.locator("[data-swipe-return]")).toHaveCount(0);
    const drag = gesture === "reorder" || gesture === "escape";
    const box = (await (
      drag ? row(2).locator(".bullet") : row(2)
    ).boundingBox())!;
    const x =
      box.x + (drag || gesture === "row" ? box.width / 2 : box.width - 17);
    const y = box.y + box.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    if (drag || gesture === "slide") {
      if (drag) await new Promise((resolve) => setTimeout(resolve, 500));
      const dest = (await row(drag ? 6 : 3).boundingBox())!;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: dest.y + (drag ? 0 : dest.height / 2) }],
      });
      if (drag) await expect(page.locator(".drag-indicator")).toBeVisible();
    }
    const expected = gesture === "escape" ? [] : all;
    await page.keyboard.press(
      gesture === "escape" ? "Escape" : "ControlOrMeta+a",
    );
    await expect.poll(() => selected(page)).toEqual(expected);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(page.locator(".drag-pill, .drag-indicator")).toHaveCount(0);
    expect(await selected(page), gesture).toEqual(expected);
    expect(await structure(page), gesture).toEqual(before);
    if (expected.length) await page.keyboard.press("Escape");
  }
});

test("swipes inside a mirror select and unselect the mirror's own rows", async ({
  page,
}) => {
  await seedOutline(page, [
    ...STANDARD_TREE,
    {
      id: "echo",
      parentId: null,
      prevSiblingId: "charlie",
      text: "",
      mirrorOf: "alpha",
    },
  ]);
  await openSeededOutline(page, { anchorId: "alpha" });
  const cdp = await page.context().newCDPSession(page);
  // Selected rows by row key, which tells a mirror's copy from its source.
  const keys = () =>
    page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "li[data-selected] > .outline-row .node-text",
        ),
        (el) => el.dataset.historyKey,
      ),
    );
  // The second "alpha-1" / "alpha-2" rows are the copies under the mirror.
  await swipe(page, cdp, "alpha-1", 90, { nth: 1 });
  await swipe(page, cdp, "alpha-2", 90, { nth: 1 });
  const both = await keys();
  expect(both).toHaveLength(2);
  expect(both.every((k) => k?.includes("echo"))).toBe(true);
  // Unselecting the anchor keeps the mirror's other row, not the source's.
  await expect(page.locator(".outline-row[data-swipe-return]")).toHaveCount(0);
  await swipe(page, cdp, "alpha-1", 90, { nth: 1 });
  await expect.poll(keys).toEqual([both[1]]);
});
