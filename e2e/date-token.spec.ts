import { expect, test, type Page } from "@playwright/test";

import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  text,
  type SeedNode,
} from "./fixtures";

// Date token (ADR 0038): a `[[YYYY-MM-DD]]` in node.text renders as a
// badge-language chip (Seam A widget, daily plugin); click travels to that
// day's note, or to its date while it has none (Seam B) -- browsing never mints.
// Date suggestions fold into the node-links `[[` picker (no second menu).

// Local date keys, computed the localDateKey way (never toISOString) -- the
// test process and the browser share the machine's local timezone.
function keyWithOffset(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}
const TODAY = keyWithOffset(0);
const TOMORROW = keyWithOffset(1);

const chipIn = (page: Page, id: string) =>
  text(page, id).locator("[data-date-link]");

const TREE: SeedNode[] = [
  {
    id: "today-node",
    parentId: null,
    prevSiblingId: null,
    text: `plan [[${TODAY}]] party`,
  },
  {
    id: "tomorrow-node",
    parentId: null,
    prevSiblingId: "today-node",
    text: `standup [[${TOMORROW} 09:30]]`,
  },
  {
    id: "nearmiss",
    parentId: null,
    prevSiblingId: "tomorrow-node",
    text: "see [[2026-7-8]] maybe",
  },
  { id: "blank", parentId: null, prevSiblingId: "nearmiss", text: "" },
];

async function load(page: Page) {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "today-node" });
  await expect(text(page, "today-node")).toBeVisible();
}

/** Place the caret at the end of a bullet via the Selection API (a plain click
 *  can land on a chip or past the text -- see CONTRIBUTING.md). */
async function caretAtEnd(page: Page, id: string) {
  await placeCaret(text(page, id), "end");
}

test("date chips render without minting, preserve near-misses, and open a missing day without minting", async ({
  page,
}) => {
  await load(page);

  // Today's chip: relative label + the sun icon (an SVG inside the widget),
  // absolute date on hover, key exposed for the click handler.
  const today = chipIn(page, "today-node");
  await expect(today).toBeVisible();
  await expect(today).toHaveAttribute("data-date-link", TODAY);
  await expect(today).toContainText("Today");
  await expect(today.locator("svg")).toHaveCount(1);

  // Time is display-only, trailing the label.
  const tomorrow = chipIn(page, "tomorrow-node");
  await expect(tomorrow).toHaveAttribute("data-date-link", TOMORROW);
  await expect(tomorrow).toContainText("Tomorrow 09:30");

  // A near-miss (`[[2026-7-8]]`) stays literal text -- no chip.
  await expect(chipIn(page, "nearmiss")).toHaveCount(0);
  await expect(text(page, "nearmiss")).toContainText("[[2026-7-8]]");

  // Rendering three chips minted NOTHING: no Daily container exists until a
  // chip is clicked (ADR 0038's no-import-time-minting rule).
  await expect(
    page.locator("li[data-node-id] > .outline-row", { hasText: "Daily" }),
  ).toHaveCount(0);
  await chipIn(page, "tomorrow-node").click();

  // A day with no note opens at its date, still minting nothing (issue #608):
  // its placeholder stands in until something is written there.
  await expect(page).toHaveURL(new RegExp(`/${TOMORROW}$`));
  await expect(
    page.locator(
      `[data-stream-item="placeholder"][data-section="${TOMORROW}"]`,
    ),
  ).toBeVisible();

  // Back home via the breadcrumb (client nav -- keeps runtime state): still no
  // Daily container, and a second click opens the same date.
  await page.locator("nav.breadcrumb button").first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.locator("li[data-node-id] > .outline-row", { hasText: "Daily" }),
  ).toHaveCount(0);
  await chipIn(page, "tomorrow-node").click();
  await expect(page).toHaveURL(new RegExp(`/${TOMORROW}$`));
});

test("typing [[tomo in the picker offers Tomorrow; picking inserts the chip", async ({
  page,
}) => {
  await load(page);

  await text(page, "blank").click();
  await page.keyboard.type("[[tomo");

  // The date entry (label + its ISO key) -- the seeded tomorrow-node ALSO
  // matches "tomo" via its flattened label, so target the date row's
  // accessible name and assert it's PINNED above the node match.
  const option = page.getByRole("option", { name: `Tomorrow ${TOMORROW}` });
  await expect(option).toBeVisible();
  const firstOption = page.locator('[role="listbox"] [role="option"]').first();
  await expect(firstOption).toContainText("Tomorrow");
  await expect(firstOption).toContainText(TOMORROW);

  await option.click();
  await expect(page.locator('[role="listbox"]')).toHaveCount(0);
  const chip = chipIn(page, "blank");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("data-date-link", TOMORROW);
});

test("empty [[ and /date start with Today, Tomorrow, and a calendar", async ({
  page,
}) => {
  await load(page);
  const options = page.locator('[role="listbox"] [role="option"]');
  const blank = text(page, "blank");

  // An empty `[[` leads with the two dates, then the calendar row.
  await blank.click();
  await page.keyboard.type("[[");
  await expect(options.nth(0)).toContainText(`Today${TODAY}`);
  await expect(options.nth(1)).toContainText(`Tomorrow${TOMORROW}`);
  await expect(options.nth(2)).toContainText("Pick a date…");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");

  // `/date` types `@`; Enter inserts today.
  await page.keyboard.type("/date");
  await page.keyboard.press("Enter");
  await expect(options.nth(0)).toContainText(`Today${TODAY}`);
  await page.keyboard.press("Enter");
  await expect(page.locator('[role="listbox"]')).toHaveCount(0);
  await expect(chipIn(page, "blank")).toHaveAttribute("data-date-link", TODAY);
  await expect(blank).not.toContainText("@");
});

test("@next week and a calendar pick both insert date chips", async ({
  page,
}) => {
  await load(page);
  const blank = text(page, "blank");
  await blank.click();

  // Natural language: "next week" is the start of next week.
  await page.keyboard.type("@next week");
  const option = page.locator('[role="listbox"] [role="option"]').first();
  const dateRow = option.locator("[data-date-key]");
  await expect(dateRow).toBeVisible();
  const nextWeek = (await dateRow.getAttribute("data-date-key"))!;
  expect(nextWeek > TODAY).toBe(true);
  await page.keyboard.press("Enter");
  await expect(blank.locator(`[data-date-link="${nextWeek}"]`)).toBeVisible();

  // The calendar: open it from an empty `@`, go to next month, pick the 15th.
  await page.keyboard.type("@");
  await page.getByRole("option", { name: "Pick a date…" }).click();
  const calendar = page.getByTestId("date-pick");
  await expect(calendar).toBeVisible();
  await expect(blank).toBeFocused();
  await calendar.getByRole("button", { name: "Next month" }).click();
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + 1);
  const picked = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-15`;
  await calendar.locator(`[data-day-key="${picked}"]`).click();
  await expect(calendar).toHaveCount(0);
  await expect(blank.locator(`[data-date-link="${picked}"]`)).toBeVisible();
  await expect(blank).not.toContainText("@");

  // Typing continues after the chip.
  await page.keyboard.type("done");
  await expect(blank).toContainText("done");
});

test("backspace deletes the whole token (an atom, not folding)", async ({
  page,
}) => {
  await seedOutline(page, [
    { id: "n", parentId: null, prevSiblingId: null, text: `x [[${TODAY}]]` },
  ]);
  await openSeededOutline(page, { anchorId: "n" });
  await expect(chipIn(page, "n")).toBeVisible();

  await caretAtEnd(page, "n");
  await page.keyboard.press("Backspace");

  await expect(chipIn(page, "n")).toHaveCount(0);
  await expect(text(page, "n")).toHaveText("x");
});

test("NL picker inserts [[YYYY-MM-DD]]; bare month offers no date row; mapped day uuid suppressed", async ({
  page,
}) => {
  const DAY = "2026-04-22";
  await seedOutline(
    page,
    [
      {
        id: "apr-day",
        parentId: null,
        prevSiblingId: null,
        text: "Wednesday, April 22, 2026",
      },
      { id: "blank", parentId: null, prevSiblingId: "apr-day", text: "" },
    ],
    {
      kv: {
        "daily-index": [{ key: DAY, value: { key: DAY, nodeId: "apr-day" } }],
      },
    },
  );
  await openSeededOutline(page, { anchorId: "blank" });
  await expect(text(page, "blank")).toBeVisible();

  await text(page, "blank").click();
  // Year-qualified so chrono is calendar-complete (day + year).
  await page.keyboard.type("[[April 22 2026");

  const listbox = page.locator('[role="listbox"]');
  const option = listbox
    .getByRole("option")
    .filter({ has: page.locator('[data-date-key="2026-04-22"]') });
  await expect(option).toBeVisible();
  // Mapped day node's uuid row is suppressed (title would otherwise match):
  // only the date row and the calendar row remain.
  await expect(listbox.getByRole("option")).toHaveCount(2);
  await expect(listbox.getByRole("option").nth(1)).toHaveText("Pick a date…");

  await option.click();
  await expect(listbox).toHaveCount(0);
  const chip = chipIn(page, "blank");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("data-date-link", DAY);

  // Bare month: no date row (the mapped day's title may still match as a node).
  await page.keyboard.type("[[April");
  const bare = page.locator('[role="listbox"]');
  await expect(bare).toBeVisible();
  await expect(bare.locator("[data-date-key]")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Weekday phrase: date row appears (ADR 0057); bare month stayed blocked above.
  await text(page, "blank").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("[[Thursday");
  const weekdayBox = page.locator('[role="listbox"]');
  await expect(weekdayBox.locator("[data-date-key]")).toBeVisible();
});

test("zoomed day unifies date-mention backlinks with node-link referrers", async ({
  page,
}) => {
  const DAY_KEY = "2026-04-22";
  const DAY_ID = "11111111-2222-3333-4444-555555555555";
  const MENTIONER = "22222222-3333-4444-5555-666666666666";
  const LINKER = "33333333-4444-5555-6666-777777777777";
  await seedOutline(
    page,
    [
      {
        id: DAY_ID,
        parentId: null,
        prevSiblingId: null,
        text: "Wednesday, April 22, 2026",
      },
      {
        id: MENTIONER,
        parentId: null,
        prevSiblingId: DAY_ID,
        text: `plan [[${DAY_KEY}]] party`,
      },
      {
        id: LINKER,
        parentId: null,
        prevSiblingId: MENTIONER,
        text: `kickoff for [[${DAY_ID}]]`,
      },
    ],
    {
      kv: {
        "daily-index": [
          { key: DAY_KEY, value: { key: DAY_KEY, nodeId: DAY_ID } },
        ],
      },
    },
  );
  // This day has no children, so its ordinary outline list has no height.
  await page.goto(`/${DAY_ID}`);
  await page.locator(".zoomed-title").waitFor({ state: "visible" });
  await expect(page.locator(".zoomed-title")).toContainText("April 22");

  const line = page.getByRole("button", { name: /2 backlinks/ });
  await expect(line).toBeVisible();
  await line.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("plan");
  await expect(dialog).toContainText("kickoff for");
});
