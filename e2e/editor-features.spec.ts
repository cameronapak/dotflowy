import { expect, test } from "@playwright/test";

import { localDateKey } from "../src/data/date-links";
import { placeCaret, seedOutline, type SeedNode } from "./fixtures";

const TREE: SeedNode[] = [
  {
    id: "reflection",
    parentId: null,
    prevSiblingId: null,
    text: "Read John 3:16 and [[2030-04-12]]",
  },
];

test("Cmd+K plugin settings stay reachable when disabled and share Settings preferences", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  await page.goto("/");
  await expect(
    page.locator('li[data-node-id="reflection"] .node-text'),
  ).toBeVisible({ timeout: 15000 });
  const action = async (query: string, label: string) => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByPlaceholder(/Search nodes and commands/).fill(query);
    await page.getByRole("option", { name: label, exact: false }).click();
  };
  await action("Bible references", "Turn off Bible references");
  await expect(page.locator("[data-bible-ref]")).toHaveCount(0);
  await action("Bible references", "Turn on Bible references");
  await expect(page.locator("[data-bible-ref]")).toBeVisible();
  await action("Week strip", "Turn off Week strip");
  await action("Daily notes", "Turn off Daily notes");
  await action("Daily notes", "Turn on Daily notes");
  await action("Embeds", "Turn off Embeds");
  await page.goto("/settings");
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(
    page.getByRole("switch", { name: "Daily notes", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("switch", { name: "Bible references", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("switch", { name: "Embeds", exact: true }),
  ).not.toBeChecked();
  const external = page.getByRole("switch", {
    name: "Allow external embeds",
    exact: true,
  });
  // Plugin options start closed and open one plugin at a time.
  await expect(external).toBeHidden();
  const embedsOptions = page.getByRole("button", { name: "Embeds options" });
  await embedsOptions.focus();
  await page.keyboard.press("Enter");
  await expect(embedsOptions).toHaveAttribute("aria-expanded", "true");
  await expect(external).not.toBeChecked();
  await page.keyboard.press("Space");
  await expect(embedsOptions).toHaveAttribute("aria-expanded", "false");
  await expect(external).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(external).toBeVisible();
  await page.getByRole("button", { name: "Daily notes options" }).click();
  await expect(external).toBeHidden();
  await expect(
    page.getByRole("switch", { name: "Day stream", exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("switch", { name: "Week strip", exact: true }),
  ).not.toBeChecked();
  await page.reload();
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(
    page.getByRole("switch", { name: "Embeds", exact: true }),
  ).not.toBeChecked();
});

test("feature switches default on and save independently across reloads", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible({ timeout: 15000 });
  const bible = page.getByRole("switch", { name: "Bible references" });
  const daily = page.getByRole("switch", { name: "Daily notes" });
  await expect(bible).toBeChecked();
  await expect(daily).toBeChecked();
  await expect(bible).toBeEnabled();
  await bible.click();
  await expect(bible).not.toBeChecked();
  await expect(bible).toBeEnabled();
  await page.reload();
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(bible).toBeEnabled();
  await expect(bible).not.toBeChecked();
  await expect(daily).toBeChecked();
  await page.getByRole("button", { name: "Daily notes options" }).click();
  await expect(
    page.getByRole("switch", { name: "Day stream", exact: true }),
  ).toBeDisabled();
  await daily.click();
  await expect(daily).toBeEnabled();
  await page.reload();
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(daily).toBeEnabled();
  await expect(bible).not.toBeChecked();
  await expect(daily).not.toBeChecked();
});

for (const enabled of [undefined, true, false]) {
  test(`Day stream stays unavailable with saved preference ${enabled}`, async ({
    page,
  }) => {
    const stored =
      enabled === undefined
        ? []
        : [
            {
              key: "daily:day-stream",
              value: { key: "daily:day-stream", enabled },
            },
          ];
    await page.route("**/api/auth/subscription/list", (route) =>
      route.fulfill({ json: [] }),
    );
    await seedOutline(page, TREE, { kv: { "account-prefs": stored } });
    await page.goto("/settings#daily");
    const stream = page.getByRole("switch", {
      name: "Day stream",
      exact: true,
    });
    // Route mounting uses the test deadline, not an assertion's 5s budget.
    await stream.waitFor({ state: "visible" });
    await expect(
      page.getByRole("switch", { name: "Week strip", exact: true }),
    ).toBeEnabled();
    await expect(stream).toBeDisabled();
    await expect(stream).not.toBeChecked();
    await expect(stream).toHaveAccessibleDescription(
      /We’re working to bring it back/,
    );
    await expect(
      page.getByRole("radio", { name: "Fold", exact: true }),
    ).toBeDisabled();
    // Refreshes and reloads cannot restore a prior opt-in.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.reload();
    await stream.waitFor({ state: "visible" });
    await expect(stream).toBeDisabled();
    await expect(stream).not.toBeChecked();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByPlaceholder(/Search nodes and commands/).fill("Day stream");
    await expect(
      page.getByRole("option", { name: /Turn (on|off) Day stream/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    const prefs = await page.evaluate(() =>
      fetch("/api/kv?collection=account-prefs").then((r) => r.json()),
    );
    expect(
      prefs.filter((row: { key: string }) => row.key === "daily:day-stream"),
    ).toEqual(stored.map((row) => row.value));
  });
}

test("old stream links and calendar navigation stay single-day with a saved opt-in", async ({
  page,
}) => {
  const nextKey = "2030-04-13";
  await seedOutline(
    page,
    [
      { id: "day", parentId: null, prevSiblingId: null, text: "April 12" },
      {
        id: "entry",
        parentId: "day",
        prevSiblingId: null,
        text: "Keep this note",
      },
      { id: "next", parentId: null, prevSiblingId: "day", text: "April 13" },
    ],
    {
      kv: {
        "account-prefs": [
          {
            key: "daily:day-stream",
            value: { key: "daily:day-stream", enabled: true },
          },
        ],
        "daily-index": [
          { key: "2030-04-12", value: { key: "2030-04-12", nodeId: "day" } },
          { key: nextKey, value: { key: nextKey, nodeId: "next" } },
        ],
      },
    },
  );
  // The path's anchor wins over the old stream's neighboring-day query.
  await page.goto(`/day?day=${nextKey}`);
  await page.locator("h2.zoomed-title").waitFor({ state: "visible" });
  await expect(page.locator("h2.zoomed-title")).toContainText("April 12");
  await expect(page.locator('li[data-node-id="entry"] .node-text')).toHaveText(
    "Keep this note",
  );
  await expect(page.locator("[data-stream-item]")).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Week calendar" })
    .locator(`[data-day-key="${nextKey}"]`)
    .click();
  await expect(page).toHaveURL(/\/next$/);
  await expect(page.locator("h2.zoomed-title")).toContainText("April 13");
  await expect(page.locator("[data-stream-item]")).toHaveCount(0);
});

test("Week start remains available while Daily is off and activates after migration", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  let weekStart: "sunday" | "monday" = "monday";
  let release!: () => void;
  let markSeen!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen = new Promise<void>((resolve) => {
    markSeen = resolve;
  });
  await page.route(
    (url) =>
      url.pathname === "/api/kv" &&
      url.searchParams.get("collection") === "account-prefs",
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: [
              { key: "editor-feature:daily", enabled: false },
              { key: "daily:week-start", weekStart },
            ],
          })
        : route.fallback(),
  );
  await page.route("**/api/daily/week-start", async (route) => {
    // SAFETY: this test intercepts only the app's schema-validated week-start
    // request and needs its discriminant to model the server response.
    const body = route.request().postDataJSON() as {
      operation: "canonicalize" | "set";
      weekStart?: "sunday" | "monday";
    };
    if (body.operation === "set" && body.weekStart) {
      markSeen();
      await pending;
      weekStart = body.weekStart;
    }
    await route.fulfill({ json: { weekStart, seq: 0 } });
  });

  await page.goto("/settings");
  const daily = page.getByRole("switch", { name: "Daily notes" });
  await expect(daily).not.toBeChecked({ timeout: 15000 });
  await page.getByRole("button", { name: "Daily notes options" }).click();
  const sunday = page.getByRole("radio", { name: "Sunday" });
  const monday = page.getByRole("radio", { name: "Monday" });
  await expect(monday).toBeChecked();
  await expect(sunday).toBeEnabled();

  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByPlaceholder(/Search nodes and commands/)
    .fill("Week starts on");
  await page.getByRole("option", { name: /Week starts on: Sunday/ }).click();
  await seen;
  await expect(monday).toBeChecked();
  await expect(monday).toBeDisabled();
  await expect(sunday).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByPlaceholder(/Search nodes and commands/)
    .fill("Week starts on");
  await expect(
    page.getByRole("option", { name: /Week starts on: Sunday/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await expect(
    page.getByRole("option", { name: /Week starts on: Monday/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  release();
  await expect(sunday).toBeChecked();
  await expect(monday).toBeEnabled();
  // A negative cursor would pass the sync barrier immediately even though it
  // cannot identify a committed calendar change.
  await page.route(
    "**/api/daily/week-start",
    (route) => route.fulfill({ json: { weekStart: "monday", seq: -1 } }),
    { times: 1 },
  );
  await monday.click();
  await expect(
    page.getByText(
      "Couldn’t confirm the week start. Check your calendar and try again.",
    ),
  ).toBeVisible();
  await expect(sunday).toBeChecked();
  await expect(monday).toBeEnabled();
  await monday.click();
  await expect(monday).toBeChecked();
  await expect(sunday).toBeEnabled();
  await expect(page.getByText("Weeks now start on Monday")).toBeVisible();
  await expect(daily).not.toBeChecked();
});

test("disabled features leave source text intact in rows, titles, and quick-add", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE, {
    kv: {
      "account-prefs": [
        {
          key: "editor-feature:bible",
          value: { key: "editor-feature:bible", enabled: false },
        },
        {
          key: "editor-feature:daily",
          value: { key: "editor-feature:daily", enabled: false },
        },
      ],
    },
  });
  await page.goto("/");
  const row = page.locator('li[data-node-id="reflection"] .node-text');
  await expect(row).toBeVisible({ timeout: 15000 });
  await expect(row).toHaveText("Read John 3:16 and [[2030-04-12]]");
  await expect(row.locator("[data-bible-ref], [data-date-link]")).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toHaveCount(0);
  await page.goto("/reflection");
  const title = page.locator(".zoomed-title-text");
  await title.waitFor({ state: "visible" });
  await expect(title).toHaveText("Read John 3:16 and [[2030-04-12]]");
  await expect(title.locator("[data-bible-ref], [data-date-link]")).toHaveCount(
    0,
  );
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.keyboard.press("q");
  await expect(
    page.getByRole("dialog", { name: "Quick add", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-quick-add-dest]")).toHaveAttribute(
    "data-quick-add-dest",
    "Top level",
  );
  const capture = page.locator(".quick-add-editor [contenteditable]");
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/nodes",
  );
  await capture.fill("John 3:16 [[2030-04-12]]");
  await expect(
    capture.locator("[data-bible-ref], [data-date-link]"),
  ).toHaveCount(0);
  await page.keyboard.press("Enter");
  const request = await saved;
  const inserted = request
    .postDataJSON()
    .ops.find((op: { op: string }) => op.op === "insert");
  expect(inserted.value.parentId).toBeNull();
  await expect(
    page.getByRole("dialog", { name: "Quick add", exact: true }),
  ).not.toBeVisible();
});

test("today waits for account preferences and creates nothing when Daily is off", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  let release!: () => void;
  let intercepted!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = new Promise<void>((resolve) => {
    intercepted = resolve;
  });
  await page.route(
    (url) =>
      url.pathname === "/api/kv" &&
      url.searchParams.get("collection") === "account-prefs",
    async (route) => {
      intercepted();
      await gate;
      await route.fulfill({
        json: [{ key: "editor-feature:daily", enabled: false }],
      });
    },
  );
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() !== "GET" &&
      (url.pathname === "/api/nodes" ||
        (url.pathname === "/api/kv" &&
          url.searchParams.get("collection") === "daily-index"))
    )
      writes.push(request.url());
  });
  await page.goto("/today");
  await held;
  await expect(page).toHaveURL(/\/today$/);
  expect(writes).toEqual([]);
  release();
  await expect(page).toHaveURL(/\/$/, { timeout: 15000 });
  await expect(
    page.getByText("Daily notes is off", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('li[data-node-id="reflection"] .node-text'),
  ).toBeVisible();
  expect(writes).toEqual([]);
});

test("focus refresh changes decoration in place and preserves local text and caret", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  await page.goto("/reflection");
  const title = page.locator(".zoomed-title-text");
  await expect(title.locator("[data-bible-ref]")).toHaveCount(1, {
    timeout: 15000,
  });
  await expect(title.locator("[data-date-link]")).toHaveCount(1);
  await placeCaret(title, "start");
  await page.keyboard.type("X");
  const setRemote = async (enabled: boolean) => {
    await page.evaluate(async (on) => {
      await fetch("/api/kv?collection=account-prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rows: ["bible", "daily"].map((feature) => ({
            key: `editor-feature:${feature}`,
            value: { key: `editor-feature:${feature}`, enabled: on },
          })),
        }),
      });
      window.dispatchEvent(new Event("focus"));
    }, enabled);
  };
  await setRemote(false);
  await expect(title).toHaveText("XRead John 3:16 and [[2030-04-12]]");
  await expect(title.locator("[data-bible-ref], [data-date-link]")).toHaveCount(
    0,
  );
  await expect(page).toHaveURL(/\/reflection$/);
  await expect
    .poll(() =>
      title.evaluate((el) => {
        const selection = window.getSelection()!;
        const prefix = document.createRange();
        prefix.selectNodeContents(el);
        prefix.setEnd(selection.anchorNode!, selection.anchorOffset);
        return {
          focused: document.activeElement === el,
          prefix: prefix.toString(),
        };
      }),
    )
    .toEqual({ focused: true, prefix: "X" });
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toHaveCount(0);
  await setRemote(true);
  await expect(title.locator("[data-bible-ref]")).toHaveCount(1);
  await expect(title.locator("[data-date-link]")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toBeVisible();
  await title.fill("[[today");
  await expect(page.getByRole("listbox")).toBeVisible();
  await setRemote(false);
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

test("remote Bible disable dismisses an open passage editor without changing the note", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  await page.goto("/");
  const row = page.locator('li[data-node-id="reflection"] .node-text');
  const chip = row.locator("[data-bible-ref]");
  await expect(chip).toBeVisible({ timeout: 15000 });
  await chip.click({ button: "right" });
  const dialog = page.getByRole("dialog", { name: "Edit Bible reference" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "Passage" }).fill("Romans 8:1");
  for (const enabled of [false, true]) {
    await page.evaluate(async (on) => {
      await fetch("/api/kv?collection=account-prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rows: [
            {
              key: "editor-feature:bible",
              value: { key: "editor-feature:bible", enabled: on },
            },
          ],
        }),
      });
      window.dispatchEvent(new Event("focus"));
    }, enabled);
    await expect(chip).toHaveCount(enabled ? 1 : 0);
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText("John 3:16");
    await expect(row).not.toContainText("Romans 8:1");
  }
  await expect(page).toHaveURL(/\/$/);
});

test("Daily off removes daily slash commands, date suggestions, and command-center navigation", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE, {
    kv: {
      "account-prefs": [
        {
          key: "editor-feature:daily",
          value: { key: "editor-feature:daily", enabled: false },
        },
      ],
    },
  });
  await page.goto("/");
  const row = page.locator('li[data-node-id="reflection"] .node-text');
  await row.waitFor();
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toHaveCount(0);
  await expect(row.locator("[data-date-link]")).toHaveCount(0);
  await row.fill("/today");
  await expect(page.getByRole("option", { name: /Send to Today/ })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("option", { name: /Mirror to Today/ }),
  ).toHaveCount(0);
  await row.fill("[[today");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await row.focus();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("today");
  await expect(page.getByRole("option", { name: /Go to Today/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole("option", { name: /Send to Today/ })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("option", { name: /Mirror to Today/ }),
  ).toHaveCount(0);
  await page.getByRole("combobox").fill("quick add");
  await expect(page.getByRole("option", { name: /Quick add/ })).toContainText(
    "top level",
  );
});

test("a failed save restores the previous switch and does not change the other feature", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  await page.route(
    (url) =>
      url.pathname === "/api/kv" &&
      url.searchParams.get("collection") === "account-prefs",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 400, json: { error: "Rejected save" } })
        : route.fallback(),
  );
  await page.goto("/settings");
  const bible = page.getByRole("switch", { name: "Bible references" });
  const daily = page.getByRole("switch", { name: "Daily notes" });
  await expect(bible).toBeEnabled({ timeout: 15000 });
  await bible.click();
  await expect(
    page.getByText(
      "Couldn’t save bible references. Your previous setting was restored.",
    ),
  ).toBeVisible();
  await expect(bible).toBeEnabled();
  await expect(bible).toBeChecked();
  await expect(daily).toBeChecked();
  await page.reload();
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(bible).toBeEnabled();
  await expect(bible).toBeChecked();
});

test("malformed preferences keep switches unavailable until a successful retry", async ({
  page,
}) => {
  await page.route("**/api/keys", (route) =>
    route.fulfill({ json: { keys: [] } }),
  );
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  let invalid = true;
  await page.route(
    (url) =>
      url.pathname === "/api/kv" &&
      url.searchParams.get("collection") === "account-prefs",
    (route) =>
      route.fulfill({
        json: [
          { key: "editor-feature:daily", enabled: invalid ? "false" : false },
        ],
      }),
  );
  await page.goto("/settings");
  const daily = page.getByRole("switch", { name: "Daily notes" });
  await expect(
    page.getByText("Couldn’t load your plugin settings.", { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  await expect(daily).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByText("Couldn’t load your plugin settings.", { exact: true }),
  ).toBeVisible();
  await expect(daily).toBeDisabled();
  invalid = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(daily).toBeEnabled();
  await expect(daily).not.toBeChecked();
  await expect(
    page.getByRole("switch", { name: "Bible references" }),
  ).toBeChecked();
});

test("quick-add waits for preferences before choosing a default destination", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) =>
      url.pathname === "/api/kv" &&
      url.searchParams.get("collection") === "account-prefs",
    async (route) => {
      await gate;
      await route.fulfill({
        json: [{ key: "editor-feature:daily", enabled: false }],
      });
    },
  );
  await page.goto("/");
  await expect(
    page.locator('li[data-node-id="reflection"] .node-text'),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toHaveCount(0);
  const row = page.locator('li[data-node-id="reflection"] .node-text');
  await row.fill("[[today");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await row.fill(TREE[0]!.text);
  await row.evaluate((el) => {
    if (el instanceof HTMLElement) el.blur();
  });
  await page.keyboard.press("q");
  await expect(
    page.getByRole("dialog", { name: "Quick add", exact: true }),
  ).toHaveCount(0);
  release();
  await expect(
    page.getByRole("dialog", { name: "Quick add", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-quick-add-dest]")).toHaveAttribute(
    "data-quick-add-dest",
    "Top level",
  );
});

test("Daily off preserves every scaffold deletion guard and existing note access", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  const scaffold = [
    { id: "container", parentId: null, prevSiblingId: null, text: "Daily" },
    { id: "year", parentId: "container", prevSiblingId: null, text: "2026" },
    { id: "month", parentId: "year", prevSiblingId: null, text: "October" },
    { id: "week", parentId: "month", prevSiblingId: null, text: "Week 40" },
    {
      id: "day",
      parentId: "week",
      prevSiblingId: null,
      text: "October 3, 2026",
    },
    { ...TREE[0]!, prevSiblingId: "container" },
  ];
  await seedOutline(page, scaffold, {
    kv: {
      "account-prefs": [
        {
          key: "editor-feature:daily",
          value: { key: "editor-feature:daily", enabled: false },
        },
      ],
      "daily-index": [
        "container",
        "2026",
        "2026-10",
        "2026-W40",
        "2026-10-03",
      ].map((key, i) => ({ key, value: { key, nodeId: scaffold[i]!.id } })),
    },
  });
  await page.goto("/");
  const plain = page.locator('li[data-node-id="reflection"] .node-text');
  await expect(plain).toContainText("[[2030-04-12]]", { timeout: 15000 });
  for (const id of ["container", "year", "month", "week"]) {
    const row = page.locator(`li[data-node-id="${id}"] .outline-row`);
    await expect(row.getByLabel("Protected Daily scaffold")).toBeVisible();
    await row.locator(".node-text").click();
    await page.keyboard.press("ControlOrMeta+Shift+Backspace");
    await expect(row).toHaveClass(/node-rejected/);
    await expect(page.locator('li[data-node-id="day"]')).toBeVisible();
  }
  await plain.click();
  await page.keyboard.press("ControlOrMeta+Shift+Backspace");
  await expect(page.locator('li[data-node-id="reflection"]')).toHaveCount(0);
  await page.goto("/day");
  await page.locator(".zoomed-title-text").waitFor({ state: "visible" });
  await expect(page.locator(".zoomed-title-text")).toHaveText(
    "October 3, 2026",
  );
  await expect(page.locator("[data-daily-date], [data-date-link]")).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toHaveCount(0);
});

test("a focus change updates an untouched quick-add destination without creating notes", async ({
  page,
}) => {
  await page.route("**/api/auth/subscription/list", (route) =>
    route.fulfill({ json: [] }),
  );
  await seedOutline(page, TREE);
  await page.goto("/");
  await expect(
    page.locator('li[data-node-id="reflection"] .node-text'),
  ).toBeVisible({ timeout: 15000 });
  await page.keyboard.press("q");
  const destination = page.locator("[data-quick-add-dest]");
  await expect(destination).toHaveAttribute("data-quick-add-dest", "Today");
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() !== "GET" &&
      (url.pathname === "/api/nodes" ||
        (url.pathname === "/api/kv" &&
          url.searchParams.get("collection") === "daily-index"))
    )
      writes.push(request.url());
  });
  await page.evaluate(async () => {
    await fetch("/api/kv?collection=account-prefs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rows: [
          {
            key: "editor-feature:daily",
            value: { key: "editor-feature:daily", enabled: false },
          },
        ],
      }),
    });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(destination).toHaveAttribute("data-quick-add-dest", "Top level");
  expect(writes).toEqual([]);
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/nodes",
  );
  await page
    .locator(".quick-add-editor [contenteditable]")
    .fill("Capture after switching off Daily");
  const inserted = (await saved)
    .postDataJSON()
    .ops.find((op: { op: string }) => op.op === "insert");
  expect(inserted.value.parentId).toBeNull();
});

for (const surface of ["Move", "Quick add"] as const) {
  test(`${surface} refreshes Daily aliases without losing access to ordinary note titles`, async ({
    page,
  }) => {
    await page.route("**/api/auth/subscription/list", (route) =>
      route.fulfill({ json: [] }),
    );
    const key = localDateKey();
    await seedOutline(
      page,
      [
        ...TREE,
        {
          id: "mapped-day",
          parentId: null,
          prevSiblingId: "reflection",
          text: "Planning record",
        },
      ],
      {
        kv: {
          "daily-index": [{ key, value: { key, nodeId: "mapped-day" } }],
        },
      },
    );
    await page.goto("/");
    const row = page.locator('li[data-node-id="reflection"] .node-text');
    await expect(row).toBeVisible({ timeout: 15000 });
    if (surface === "Move") {
      await row.fill("/move");
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "Move node" }),
      ).toBeVisible();
    } else {
      await page.keyboard.press("q");
      await page.locator("[data-quick-add-dest]").click();
    }
    const query = page.getByRole("combobox");
    await query.fill("today");
    const note = page.getByRole("option", { name: /Planning record/ });
    await expect(note).toBeVisible();
    await page.evaluate(async () => {
      await fetch("/api/kv?collection=account-prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rows: [
            {
              key: "editor-feature:daily",
              value: { key: "editor-feature:daily", enabled: false },
            },
          ],
        }),
      });
      window.dispatchEvent(new Event("focus"));
    });
    await expect(note).toHaveCount(0);
    await query.fill("Planning record");
    await expect(note).toBeVisible();
    await expect(note).not.toContainText("Today");
  });
}
