import { expect, test, type Page } from "@playwright/test";

import { seedOutline, type SeedNode } from "./fixtures";

// The Allo font experiment (ADR 0104). The switch and knobs are the account's,
// so they survive losing this device's storage, and a slider drag saves once.

const TREE: SeedNode[] = [
  { id: "a", parentId: null, prevSiblingId: null, text: "Alpha" },
];

const isPrefs = (url: URL) =>
  url.pathname === "/api/kv" &&
  url.searchParams.get("collection") === "account-prefs";

async function openSettings(page: Page, path = "/settings") {
  await page.route("**/api/membership", (route) =>
    route.fulfill({
      json: { plan: "free", legacyLeaf: false, subs: [], welcome: null },
    }),
  );
  await page.goto(path);
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
}

const knob = (page: Page, name: string) =>
  page.evaluate(
    (name) => document.documentElement.style.getPropertyValue(`--allo-${name}`),
    name,
  );

test("Allo is the account's: a drag saves once and survives cleared storage", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await openSettings(page);
  await page.getByRole("switch", { name: "Try the Allo font" }).click();
  await expect(page.locator("html")).toHaveClass(/\bfont-allo\b/);

  const saves: string[] = [];
  page.on("request", (request) => {
    const body = request.postData() ?? "";
    if (
      request.method() === "POST" &&
      isPrefs(new URL(request.url())) &&
      body.includes("experiment:allo-font-settings")
    )
      saves.push(body);
  });
  const weight = page.getByRole("slider", { name: "Weight" });
  await weight.focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(() => knob(page, "weight")).toBe("410");
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toContain('"weight":410');

  // Lose this device's cache: the account row brings Allo and the knob back.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(page.locator("html")).toHaveClass(/\bfont-allo\b/);
  await expect.poll(() => knob(page, "weight")).toBe("410");
  expect(saves).toHaveLength(1);
});

test("a failed knob save restores the previous knobs", async ({ page }) => {
  await seedOutline(page, TREE, {
    kv: {
      "account-prefs": [
        {
          key: "experiment:allo-font",
          value: { key: "experiment:allo-font", enabled: true },
        },
      ],
    },
  });
  await page.route(isPrefs, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 500, json: { error: "unavailable" } })
      : route.fallback(),
  );
  await openSettings(page, "/settings#allo-font");
  await page.getByRole("radio", { name: "Sturdy" }).click();
  await expect(
    page.getByText(
      "Couldn’t save your Allo settings. Your previous settings were restored.",
    ),
  ).toBeVisible();
  await expect.poll(() => knob(page, "weight")).toBe("400");
  await expect(page.getByRole("radio", { name: "Friendly" })).toBeChecked();
});

test("knobs from a newer client fall back to Friendly", async ({ page }) => {
  await seedOutline(page, TREE, {
    kv: {
      "account-prefs": [
        {
          key: "experiment:allo-font",
          value: { key: "experiment:allo-font", enabled: true },
        },
        {
          key: "experiment:allo-font-settings",
          value: {
            key: "experiment:allo-font-settings",
            settings: { weight: 520, round: 30, glyphs: ["ss09"] },
          },
        },
      ],
    },
  });
  await openSettings(page, "/settings#allo-font");
  await expect(page.locator("html")).toHaveClass(/\bfont-allo\b/);
  await expect(page.getByRole("radio", { name: "Friendly" })).toBeChecked();
  await expect.poll(() => knob(page, "weight")).toBe("400");
});
