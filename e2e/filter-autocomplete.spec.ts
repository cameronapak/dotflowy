import { expect, test, type Page } from "@playwright/test";

import {
  findInput,
  openSeededOutline,
  seedOutline,
  type SeedNode,
} from "./fixtures";

// Registry-driven query autocomplete in Find, the one search box: a `key:` token shows that key's registered values and `#` shows
// the tag corpus. Selection only inserts text into Find's input; Shift+Enter
// applies the query to the outline. A bare word suggests nothing, so nodes and
// commands stay on top.

const TREE: SeedNode[] = [
  {
    id: "milk",
    parentId: null,
    prevSiblingId: null,
    text: "Buy milk #work",
    isTask: true,
  },
  { id: "mom", parentId: null, prevSiblingId: "milk", text: "Call mom" },
  { id: "ship", parentId: null, prevSiblingId: "mom", text: "Ship it #work" },
  { id: "home", parentId: null, prevSiblingId: "ship", text: "Tidy #home" },
];

const row = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"]`);
const suggestions = (page: Page) =>
  page.getByRole("dialog", { name: "Find" }).getByRole("group", {
    name: /^(Suggestions|Your sources|Other sources)$/,
  });
const option = (page: Page, name: string | RegExp) =>
  suggestions(page).getByRole("option", { name, exact: true });

async function load(page: Page) {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "milk" });
}

async function summon(page: Page) {
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findInput(page)).toBeFocused();
}

test("browser autocomplete and Worker search register the same operator metadata", async ({
  page,
}) => {
  await load(page);
  const metadata = await page.evaluate(async () => {
    const registryPath = "/src/plugins/registry.ts";
    const workerPath = "/src/plugins/filter-operators.ts";
    const queryPath = "/src/data/filter-query.ts";
    const { filterOperatorInfos } = await import(registryPath);
    const { queryOperators } = await import(workerPath);
    const { collectOperatorKeyInfos } = await import(queryPath);
    return {
      browser: filterOperatorInfos,
      worker: collectOperatorKeyInfos([...new Set(queryOperators.values())]),
    };
  });
  expect(metadata.browser).toEqual(metadata.worker);
  expect(metadata.browser.map((info: { key: string }) => info.key)).toEqual([
    "is",
    "has",
    "source",
    "from",
    "highlight",
  ]);
  await summon(page);
  await findInput(page).fill("highlight:");
  await expect(option(page, "highlight:red")).toBeVisible();
  await expect(option(page, "highlight:blue")).toBeVisible();
  await findInput(page).fill("from:");
  await expect(
    option(page, /Claude Code from:claude-code/)
      .locator("svg")
      .first(),
  ).toBeVisible();
  await option(page, /Sandbar Stream from:sandbar/).click();
  await expect(findInput(page)).toHaveValue("from:sandbar ");
});

test("Find prioritizes used sources and quotes custom app names", async ({
  page,
}) => {
  await seedOutline(page, [
    {
      id: "one",
      parentId: null,
      prevSiblingId: null,
      text: "Flight",
      origin: "Dots",
    },
    {
      id: "two",
      parentId: null,
      prevSiblingId: "one",
      text: "Train",
      origin: "My Assistant",
    },
    {
      id: "three",
      parentId: null,
      prevSiblingId: "two",
      text: "Hotel",
      origin: "my assistant",
    },
  ]);
  await openSeededOutline(page, { anchorId: "one" });
  await page.keyboard.press("ControlOrMeta+k");
  const find = findInput(page);
  await find.fill("from:");
  await expect(suggestions(page).first()).toHaveAccessibleName("Your sources");
  await expect(suggestions(page).first().getByRole("option")).toHaveCount(2);
  await expect(option(page, /Dots from:dots/)).toHaveCount(1);
  await expect(option(page, /Pi from:pi$/)).toHaveCount(1);
  await find.fill("from:my");
  await option(page, /My Assistant from:"my assistant"/).click();
  await expect(find).toHaveValue('from:"my assistant" ');
  await expect(page.locator('[data-result-id="two"]')).toBeVisible();
  await expect(page.locator('[data-result-id="three"]')).toBeVisible();
  await expect(page.locator('[data-result-id="one"]')).toHaveCount(0);
});

test("Command K filters lead to app, service, type, link and domain searches", async ({
  page,
}) => {
  await page.clock.install();
  await seedOutline(
    page,
    [
      {
        id: "mail",
        parentId: null,
        prevSiblingId: null,
        text: "Invoice https://example.com",
        origin: "Muse",
      },
      {
        id: "other",
        parentId: null,
        prevSiblingId: "mail",
        text: "Invoice",
        origin: "Claude",
      },
    ],
    {
      sourceLinks: [
        {
          nodeId: "mail",
          url: "https://mail.google.com/mail/u/0/#inbox/0123456789abcdef",
        },
      ],
    },
  );
  await openSeededOutline(page, { anchorId: "mail" });
  await page.keyboard.press("ControlOrMeta+k");
  const find = findInput(page);
  await find.fill("Invoice");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Filters").click();
  await button("Created by").press("Enter");
  await expect(find).toHaveValue("Invoice from:");
  await expect(find).toBeFocused();
  await page.keyboard.type("mu");
  await expect(find).toHaveValue("Invoice from:mu");
  await option(page, /Muse from:muse$/).click();
  await expect(find).toHaveValue("Invoice from:muse ");
  await expect(page.locator('[data-result-id="other"]')).toHaveCount(0);
  await button("Original service").click();
  await option(page, "source:gmail").click();
  await button("Node type").click();
  await option(page, "is:agent").click();
  await page
    .getByRole("group", { name: "Source link", exact: true })
    .getByRole("button", { name: "Yes" })
    .click();
  // Type the first letter before the filter's next paint can move the caret.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await button("Link domain").click();
  await find.pressSequentially("e");
  await page.clock.runFor(16);
  await page.clock.resume();
  await find.pressSequentially("xample.com");
  await expect(find).toHaveValue(
    "Invoice from:muse source:gmail is:agent has:source-link site:example.com",
  );
  await expect(button("Filters (5)")).toBeVisible();
  await expect(page.locator('[data-result-id="mail"]')).toBeVisible();
  await button("Remove Created by Muse filter").click();
  await expect(find).toHaveValue(
    "Invoice source:gmail is:agent has:source-link site:example.com",
  );
});

test("typing `is:` lists its values incl. todo; click inserts, Shift+Enter filters", async ({
  page,
}) => {
  await load(page);
  await summon(page);

  await findInput(page).fill("is:");
  // Values folded from every plugin sharing the `is` key (core + todos + …).
  await expect(option(page, "is:todo")).toBeVisible();
  await expect(option(page, "is:complete")).toBeVisible();
  await expect(page.getByText("No matches.")).toHaveCount(0);

  await option(page, "is:todo").click();

  // Insertion writes the completed term (trailing space) into Find's input and
  // keeps focus there; the outline is untouched until Shift+Enter.
  await expect(findInput(page)).toHaveValue("is:todo ");
  await expect(findInput(page)).toBeFocused();
  await expect(page).not.toHaveURL(/q=/);
  await findInput(page).press("Shift+Enter");
  await expect(page).toHaveURL(/[?&]q=is%3Atodo/);
  await expect(row(page, "milk").first()).toBeVisible();
  await expect(row(page, "mom")).toHaveCount(0);
  await expect(row(page, "ship")).toHaveCount(0);
});

test("keyboard: the first suggestion is active and Enter inserts it", async ({
  page,
}) => {
  await load(page);
  await summon(page);

  await findInput(page).fill("is:c");
  await expect(option(page, "is:complete")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await findInput(page).press("Enter");
  await expect(findInput(page)).toHaveValue("is:complete ");
  await expect(findInput(page)).toBeVisible();
});

test("a bare word suggests nothing; an unknown key suggests nothing", async ({
  page,
}) => {
  await load(page);
  await summon(page);
  await findInput(page).fill("is");
  await expect(suggestions(page)).toHaveCount(0);
  await findInput(page).fill("https:");
  await expect(suggestions(page)).toHaveCount(0);
});

test("`#` shows seeded tags; picking one then Shift+Enter filters", async ({
  page,
}) => {
  await load(page);
  await summon(page);

  await findInput(page).fill("#");
  await expect(option(page, "#home")).toBeVisible();
  await expect(option(page, "#work")).toBeVisible();

  await option(page, "#work").click();

  await expect(findInput(page)).toHaveValue("#work ");
  await findInput(page).press("Shift+Enter");
  await expect(page).toHaveURL(/q=%23work/);
  await expect(row(page, "milk").first()).toBeVisible();
  await expect(row(page, "ship").first()).toBeVisible();
  await expect(row(page, "mom")).toHaveCount(0);
  await expect(row(page, "home")).toHaveCount(0);
});
