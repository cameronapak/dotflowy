import { expect, test } from "@playwright/test";

import { openSeededOutline, seedOutline } from "./fixtures";

const key = "tips:enabled";
const kv = { "account-prefs": [{ key, value: { key, enabled: true } }] };
const first = {
  id: "first",
  text: "Saturday picnic",
  parentId: null,
  prevSiblingId: null,
};

test("return points across the week boundary without navigating", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 11, 21, 12));
  const yesterday = "2026-12-20";
  await seedOutline(
    page,
    [
      first,
      { ...first, id: "note", parentId: first.id, text: "Pack the cooler" },
    ],
    {
      kv: {
        ...kv,
        "daily-index": [
          { key: yesterday, value: { key: yesterday, nodeId: first.id } },
        ],
      },
    },
  );
  await openSeededOutline(page);
  await page.getByRole("button", { name: "Today's daily note" }).click();
  await expect(
    page.getByRole("button", { name: "Previous week" }),
  ).toHaveAccessibleDescription("Yesterday’s notes");
  await expect(page.locator('[data-day-key="2026-12-21"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("reset leaves an existing account opted out", async ({ page }) => {
  await seedOutline(page, [first]);
  await page.goto("/settings#editor");
  const toggle = page.getByRole("switch", { name: "Show contextual tips" });
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "Reset tips" }).click();
  await expect(page.getByText("Tips reset.")).toBeVisible();
  await expect(toggle).not.toBeChecked();
});

test("Escape dismisses the dot hint without changing what a click does", async ({
  page,
}) => {
  await seedOutline(page, [first], { kv });
  await openSeededOutline(page);
  const dot = page.locator(".outline-row .bullet");
  const tip = page.locator("#editor-tip");
  await page.locator(".outline-row .node-text").click();
  await dot.hover();
  await page.keyboard.type("a");
  await page.mouse.move(10, 10);
  await dot.hover();
  await expect(tip).toHaveText("Open as a page");
  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();
  await dot.click();
  await expect(page.locator(".zoomed-title")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator("[data-empty-page]")
        .evaluate((el) => getComputedStyle(el, "::after").content),
    )
    .toContain("Start writing…");
});

test("nesting wins over commands and stays out of the editable source", async ({
  page,
}) => {
  await seedOutline(page, [first], { kv });
  await openSeededOutline(page);
  await page.clock.install();
  const rows = page.locator(".outline-row .node-text");
  await rows.first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const second = rows.nth(1);
  await expect(second).toBeFocused();
  await page.clock.fastForward(850);
  await expect(page.locator("#editor-tip")).toBeEmpty();
  await page.clock.fastForward(400);
  await expect
    .poll(() =>
      second.evaluate((el) => getComputedStyle(el, "::before").content),
    )
    .toContain("Tab to nest");
  await expect(second).toHaveText("");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Bring a blanket");
  await expect(second).toHaveText("Bring a blanket");
  await expect(page.locator("#editor-tip")).toBeEmpty();
  await page.keyboard.press("Enter");
  await page.clock.fastForward(1500);
  await expect(page.locator("#editor-tip")).toBeEmpty();
});

test("typing before the nesting cue leaves the session free for a later hint", async ({
  page,
}) => {
  await seedOutline(page, [first], { kv });
  await openSeededOutline(page);
  await page.clock.install();
  const rows = page.locator(".outline-row .node-text");
  await rows.first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(rows.nth(1)).toBeFocused();
  await page.clock.fastForward(1100);
  await page.keyboard.type("Lunch");
  await page.clock.fastForward(200);
  await expect(page.locator("#editor-tip")).toBeEmpty();
  await page.keyboard.press("Enter");
  await expect(rows.nth(2)).toBeFocused();
  await page.clock.fastForward(850);
  await expect(rows.nth(2)).toHaveAttribute(
    "data-writing-tip",
    "Type / for commands",
  );
});

test("a cancelled /date doesn't retire commands, but picking Tomorrow does", async ({
  page,
}) => {
  const progress = {
    key: "tips:progress",
    generation: 0,
    retired: ["nest"],
    commands: ["one", "two"],
  };
  await seedOutline(
    page,
    [first, { ...first, id: "blank", text: "", prevSiblingId: first.id }],
    {
      kv: {
        "account-prefs": [
          ...kv["account-prefs"],
          { key: progress.key, value: progress },
        ],
      },
    },
  );
  const saves: number[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("collection=account-prefs")
    ) {
      for (const row of request.postDataJSON().rows)
        if (row.key === progress.key) saves.push(row.value.commands.length);
    }
  });
  await openSeededOutline(page);
  const blank = page.locator(".outline-row .node-text").last();
  await blank.click();
  await page.keyboard.type("/date");
  await expect(page.getByRole("option").first()).toContainText("@");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option").nth(1)).toContainText("Tomorrow");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");
  await page.locator(".outline-row .node-text").first().click();
  await blank.click();
  await expect(blank).toHaveAttribute(
    "data-writing-tip",
    "Type / for commands",
  );
  expect(saves).toEqual([]);
  await page.keyboard.type("/date");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(blank.locator("[data-date-link]")).toBeVisible();
  await expect.poll(() => saves).toEqual([3]);
});
