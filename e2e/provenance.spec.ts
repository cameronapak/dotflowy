import { expect, test, type Page } from "@playwright/test";

import {
  findInput,
  openSeededOutline,
  seedOutline,
  text,
  type SeedNode,
} from "./fixtures";

// The provenance plugin marks nodes an agent created via MCP (the write-once
// `origin` field) apart from what the user typed. The mark is a Seam F slot in
// both render paths (list bullet + zoomed title). This spec locks that a
// human-authored node stays unmarked, an agent-authored one shows the mark with
// its app attribution, and the mark rides the zoom into the title.

const TREE: SeedNode[] = [
  { id: "mine", parentId: null, prevSiblingId: null, text: "i typed this" },
  {
    id: "ai",
    parentId: null,
    prevSiblingId: "mine",
    text: "an agent added this",
    origin: "Claude",
  },
  {
    id: "amp",
    parentId: null,
    prevSiblingId: "ai",
    text: "an Amp-created node",
    origin: "Amp",
  },
  {
    id: "unknown",
    parentId: null,
    prevSiblingId: "amp",
    text: "a node from another AI app",
    origin: "Unknown app",
  },
  // External captures: sent from another app, not AI-created.
  {
    id: "stream",
    parentId: null,
    prevSiblingId: "unknown",
    text: "a spoken Stream capture",
    origin: "Sandbar Stream",
  },
  {
    id: "shortcut",
    parentId: null,
    prevSiblingId: "stream",
    text: "a shared Shortcut capture",
    origin: "Apple Shortcut",
  },
  // A person's CLI write: the CLI's default sourceApp, not an AI claim.
  {
    id: "cli",
    parentId: null,
    prevSiblingId: "shortcut",
    text: "a CLI write",
    origin: "Dotflowy CLI",
  },
];

// The mark is the source app's logo in a box carrying `data-origin`
// (the app name) and an aria-label attribution -- the same hook styles.css keys
// its alignment rule on.
const mark = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row [data-origin]`);

// Hand-verified signatures from the approved Simple Icons Claude and Hugeicons
// multi-sparkle artwork. Do not derive the oracle from the rendered result:
// every surface rendering the same wrong icon must still fail this journey.
const CLAUDE_GLYPH = /^m4\.7144 15\.9555 4\.7174-2\.6471/;
const SPARKLE_GLYPH = /^M15 2L15\.5387 4\.39157/;

test("agent task continuation lines wrap underneath the checkbox and source mark", async ({
  page,
}) => {
  await page.setViewportSize({ width: 540, height: 800 });
  await seedOutline(page, [
    {
      id: "wrapped",
      parentId: null,
      prevSiblingId: null,
      text: "Ask Brian for a final review of the Platform Developer Hub CI/CD speedup; my pipeline reruns fail with a permissions error since his preview-auth fix",
      isTask: true,
      origin: "Unknown app",
    },
  ]);
  await openSeededOutline(page, { anchorId: "wrapped" });
  for (const size of ["small", "default", "large"]) {
    await page.evaluate(
      (size) => (document.documentElement.dataset.textSize = size),
      size,
    );
    await expect(async () => {
      const { left, lines } = await text(page, "wrapped").evaluate((el) => {
        const source = el.firstChild!;
        const starts = new Map<number, number>();
        for (let i = 0; i < source.textContent!.length; i++) {
          if (!source.textContent![i]!.trim()) continue;
          const range = document.createRange();
          range.setStart(source, i);
          range.setEnd(source, i + 1);
          const rect = range.getBoundingClientRect();
          if (!starts.has(rect.top)) starts.set(rect.top, rect.left);
        }
        return {
          left: el.getBoundingClientRect().left,
          lines: [...starts.values()],
        };
      });
      expect(lines.length).toBeGreaterThanOrEqual(3);
      expect(lines[0]).toBeGreaterThan(left);
      for (const start of lines.slice(1)) expect(start).toBeCloseTo(left, 0);
    }).toPass({ timeout: 2000 });
  }
});

// A full load of /settings boots the app before the switch exists. Wait for the
// route within the test budget so assertions keep their 5s budget (as in
// settings.spec.ts); a cold dev server can take most of 5s to mount React.
async function settingsReady(page: Page) {
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
}

async function load(page: Page) {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "mine" });
}

test("linked Amp notes offer a private conversation or Find without prefetching", async ({
  page,
  context,
}) => {
  const url =
    "https://ampcode.com/threads/T-12345678-1234-4321-8765-123456789abc";
  const visits: string[] = [];
  await context.route("https://ampcode.com/**", (route) => {
    visits.push(route.request().url());
    return route.fulfill({
      body: "Test conversation",
      contentType: "text/html",
    });
  });
  await seedOutline(page, TREE, { sourceLinks: [{ nodeId: "amp", url }] });
  await openSeededOutline(page, { anchorId: "amp" });
  const trigger = page.getByRole("button", { name: "Amp source actions" });
  const link = page.getByRole("link", { name: "Open original conversation" });
  await text(page, "mine").focus();
  await trigger.hover();
  await expect(link).toBeVisible();
  await link.hover();
  await expect(text(page, "mine")).toBeFocused();
  await text(page, "mine").hover();
  await expect(link).toBeHidden();
  await trigger.press("Enter");
  await expect(link).toBeFocused();
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await page.keyboard.press("Tab");
  const find = page.getByRole("button", { name: "Find all notes from Amp" });
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await find.click();
  await expect(findInput(page)).toHaveValue("from:amp");
  await expect(findInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.press("Space");
  await expect(link).toBeVisible();
  expect(visits).toEqual([]);
  const popup = page.waitForEvent("popup");
  await link.click();
  const conversation = await popup;
  await expect(conversation).toHaveURL(url);
  expect(await conversation.evaluate(() => document.referrer)).toBe("");
  expect(visits).toEqual([url]);
});

test("the creator and original service chips find different notes, including a mirror", async ({
  page,
}) => {
  const url = "https://mail.google.com/mail/u/1/#inbox/abcdef0123456789";
  await seedOutline(
    page,
    [
      {
        id: "mail",
        text: "Read invoice",
        origin: "Muse",
        parentId: null,
        prevSiblingId: null,
      },
      {
        id: "plain",
        text: "Draft proposal",
        origin: "Muse",
        parentId: null,
        prevSiblingId: "mail",
      },
      {
        id: "other",
        text: "Confirm flights",
        origin: "Claude",
        parentId: null,
        prevSiblingId: "plain",
      },
      {
        id: "mirror",
        text: "",
        mirrorOf: "mail",
        origin: "Amp",
        parentId: null,
        prevSiblingId: "other",
      },
    ],
    {
      sourceLinks: [
        { nodeId: "mail", url },
        { nodeId: "other", url: "", service: "Gmail" },
      ],
    },
  );
  await openSeededOutline(page, { anchorId: "mail" });
  const trigger = page
    .locator('li[data-node-id="mirror"]')
    .getByRole("button", { name: "Muse source actions" });
  await expect(trigger).toHaveAccessibleDescription(/Source link available/);
  await expect(
    page.getByRole("button", { name: "Claude source actions" }),
  ).not.toHaveAccessibleDescription(/Source link available/);
  await trigger.press("Enter");
  await expect(
    page.getByRole("link", { name: "Open email in Gmail" }),
  ).toHaveAttribute("href", url);
  await page.getByRole("button", { name: "By Muse" }).click();
  await expect(findInput(page)).toHaveValue("from:muse");
  const draft = page.getByRole("option", { name: /Draft proposal/ });
  const flight = page.getByRole("option", { name: /Confirm flights/ });
  await expect(draft).toBeVisible();
  await expect(flight).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "Claude source actions" }).click();
  await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(0);
  await page.getByRole("button", { name: "From Gmail" }).click();
  await expect(findInput(page)).toHaveValue("source:gmail");
  await expect(flight).toBeVisible();
  await expect(draft).toHaveCount(0);
  await findInput(page).fill("source:GMAIL has:source-link");
  await expect(
    page.getByRole("option", { name: /Read invoice/ }).first(),
  ).toBeVisible();
  await expect(flight).toHaveCount(0);
  await page.getByRole("button", { name: /^Show in outline/ }).click();
  await expect(text(page, "other")).toHaveCount(0);
  await expect(text(page, "mail")).toBeVisible();
  await expect(trigger).toBeVisible();
});

test("source marks open Find and Escape returns to the same outline entry", async ({
  page,
}) => {
  await load(page);
  const stream = page.getByRole("button", {
    name: "Find all notes from Sandbar Stream",
  });
  await stream.hover();
  const card = page.getByRole("dialog", { name: /Sent from Sandbar Stream/ });
  await expect(
    card.getByRole("button", { name: "Find all notes from Sandbar Stream" }),
  ).toBeVisible();
  await expect(card.getByRole("link")).toHaveCount(0);
  await text(page, "mine").hover();
  await expect(card).toBeHidden();
  await stream.click();
  await expect(findInput(page)).toHaveValue("from:sandbar");
  await expect(
    page.getByRole("option", { name: /a spoken Stream capture/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stream).toBeFocused();

  await page.locator('li[data-node-id="amp"] .bullet').first().click();
  const title = page
    .locator(".zoomed-title")
    .getByRole("button", { name: "Find all notes from Amp" });
  await title.focus();
  const zoom = page.url();
  await page.keyboard.press("Enter");
  await expect(findInput(page)).toHaveValue("from:amp");
  await page.keyboard.press("Escape");
  await expect(title).toBeFocused();
  await expect(page).toHaveURL(zoom);
});

test("AI app icons default on, switch to a shared sparkle, and keep attribution across reloads and failed saves", async ({
  page,
}) => {
  await load(page);

  // The user's node carries no mark.
  await expect(mark(page, "mine")).toHaveCount(0);

  // The agent's node does, tagged with the app name plus an aria-label
  // attribution (the visible copy lives in the hover tooltip).
  const agentMark = mark(page, "ai");
  await expect(agentMark).toBeVisible();
  await expect(agentMark).toHaveAttribute("data-origin", "Claude");
  await expect(agentMark).toHaveAttribute("aria-label", /Created by Claude/);
  // External captures say where they were sent from, never that an AI made them.
  await expect(mark(page, "stream")).toHaveAttribute(
    "aria-label",
    /^Sent from Sandbar Stream ·/,
  );
  await expect(mark(page, "shortcut")).toHaveAttribute(
    "aria-label",
    /^Sent from Apple Shortcut ·/,
  );
  await expect(mark(page, "cli")).toHaveAttribute(
    "aria-label",
    /^Sent from Dotflowy CLI ·/,
  );
  // Each capture service draws its own file, bundled or served.
  const maskOf = (id: string) =>
    mark(page, id)
      .locator(".bg-current")
      .evaluate((el) => getComputedStyle(el).maskImage);
  expect(await maskOf("stream")).toMatch(/^url\(/);
  expect(await maskOf("stream")).not.toBe(await maskOf("shortcut"));
  // Every mark, square or wide, takes one slot, so marked text aligns.
  const slotEdges = new Set<number>();
  for (const id of ["ai", "amp", "unknown", "stream", "shortcut", "cli"])
    slotEdges.add(
      await mark(page, id).evaluate((el) => el.getBoundingClientRect().right),
    );
  expect(slotEdges.size).toBe(1);
  // A logo reads centered on the text's cap height; centered on the
  // x-height like the bullet dot, it looks low. Hold it at every reading size.
  const row = await capFit(mark(page, "ai"));
  for (const size of ["small", "default", "large"]) {
    await page.evaluate(
      (size) => (document.documentElement.dataset.textSize = size),
      size,
    );
    await expect(async () => {
      const { offset } = await capFit(mark(page, "ai"));
      expect(Math.abs(offset)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 2000 });
  }
  await page.evaluate(() => delete document.documentElement.dataset.textSize);

  // Zoom the agent node in by clicking its bullet dot.
  await page.locator(`li[data-node-id="ai"] .bullet`).first().click();

  // The zoomed title (registered under the rootId) shows the same mark.
  const titleMark = page.locator(`.zoomed-title [data-origin]`);
  await expect(titleMark).toBeVisible();
  await expect(titleMark).toHaveAttribute("data-origin", "Claude");
  await expect(titleMark.locator("svg path").first()).toHaveAttribute(
    "d",
    CLAUDE_GLYPH,
  );
  // The title mark is the row mark scaled with the title's type: centered on
  // its cap height, with the same logo-to-text size, at every reading size.
  for (const size of ["small", "default", "large"]) {
    await page.evaluate(
      (size) => (document.documentElement.dataset.textSize = size),
      size,
    );
    await expect(async () => {
      const title = await capFit(titleMark);
      expect(Math.abs(title.offset)).toBeLessThanOrEqual(1);
      if (size === "default")
        expect(title.perFontSize).toBeCloseTo(row.perFontSize, 2);
    }).toPass({ timeout: 2000 });
  }
  await page.evaluate(() => delete document.documentElement.dataset.textSize);

  await page.goto("/settings#appearance");
  await settingsReady(page);
  const toggle = page.getByRole("switch", { name: "Show AI app icons" });
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await settingsReady(page);
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "Back to outline" }).click();
  await expect(mark(page, "mine")).toHaveCount(0);
  for (const id of ["ai", "amp", "unknown"]) {
    await expect(mark(page, id)).toBeVisible();
    await expect(mark(page, id).locator("svg path").first()).toHaveAttribute(
      "d",
      SPARKLE_GLYPH,
    );
  }
  // Turning off AI app icons never turns an external capture into an AI mark.
  expect(await maskOf("stream")).toMatch(/^url\(/);
  expect(await maskOf("stream")).not.toBe(await maskOf("shortcut"));
  await expect(mark(page, "shortcut").locator(".bg-current")).toBeVisible();
  await expect(
    mark(page, "cli").locator("svg path").first(),
  ).not.toHaveAttribute("d", SPARKLE_GLYPH);
  await mark(page, "ai").hover();
  await expect(page.getByText(/^Created by Claude ·/)).toBeVisible();
  await page.locator('li[data-node-id="ai"] .bullet').first().click();
  await expect(titleMark).toBeVisible();
  await expect(titleMark.locator("svg path").first()).toHaveAttribute(
    "d",
    SPARKLE_GLYPH,
  );
  await expect(titleMark).toHaveAttribute("aria-label", /Created by Claude/);

  // A failed change rolls back instead of silently restoring the logos.
  await page.goto("/settings#appearance");
  await settingsReady(page);
  await expect(toggle).toBeEnabled();
  await page.route("**/api/kv?collection=account-prefs", (route) => {
    if (route.request().method() === "POST")
      return route.fulfill({ status: 500, body: "save failed" });
    return route.fallback();
  });
  await toggle.click();
  await expect(page.getByText(/Couldn’t save AI app icons/)).toBeVisible();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.unroute("**/api/kv?collection=account-prefs");
  await toggle.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await page.reload();
  await settingsReady(page);
  await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "Back to outline" }).click();
  await expect(mark(page, "ai").locator("svg path").first()).toHaveAttribute(
    "d",
    CLAUDE_GLYPH,
  );
  await expect(
    mark(page, "amp").locator("svg path").first(),
  ).not.toHaveAttribute("d", SPARKLE_GLYPH);

  // An account change from another tab/device is picked up on focus.
  await page.evaluate(async () => {
    const key = "appearance:ai-app-icons";
    const response = await fetch("/api/kv?collection=account-prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows: [{ key, value: { key, enabled: false } }] }),
    });
    if (!response.ok) throw new Error("preference update failed");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(mark(page, "ai").locator("svg path").first()).toHaveAttribute(
    "d",
    SPARKLE_GLYPH,
  );
});

// Where a source mark's logo sits against its text's first character: its
// vertical offset from the cap-height center, and its height per font size.
function capFit(mark: ReturnType<Page["locator"]>) {
  return mark.evaluate((el) => {
    const host = el.closest(".outline-row, .zoomed-title")!;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && (!node.textContent!.trim() || el.contains(node)))
      node = walker.nextNode();
    const range = document.createRange();
    range.setStart(node!, 0);
    range.setEnd(node!, 1);
    const line = range.getBoundingClientRect();
    const style = getComputedStyle(node!.parentElement!);
    // Canvas metrics round to whole pixels; measure at 1000px and scale down.
    const size = parseFloat(style.fontSize);
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = `${style.fontWeight} 1000px ${style.fontFamily}`;
    const font = ctx.measureText("H");
    const em = size / 1000;
    const baseline =
      line.top +
      (line.height +
        (font.fontBoundingBoxAscent - font.fontBoundingBoxDescent) * em) /
        2;
    const cap = font.actualBoundingBoxAscent * em;
    const glyph = el.querySelector("svg")!.getBoundingClientRect();
    return {
      offset: glyph.top + glyph.height / 2 - (baseline - cap / 2),
      perFontSize: glyph.height / size,
    };
  });
}
