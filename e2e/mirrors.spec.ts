import { expect, test, type Page } from "@playwright/test";

import {
  findInput,
  openSeededOutline,
  seedOutline,
  text,
  type ApiNode,
  type SeedNode,
} from "./fixtures";

// Node mirrors, slice 1b: render + field split. A node carrying
// `mirrorOf` windows its source's text + children; all instances are editable
// and text-synced. These specs SEED a mirror (creation is slice 1c) and prove
// the rendered behavior.
//
// Tree (display order, nothing collapsed):
//   A  "alpha source"
//     a1 "alpha child one"
//     a2 "alpha child two"
//   P  "project"
//     M  "mirror placeholder"  (mirrorOf=A)  -> windows a1, a2
//
// So `a1`/`a2` each appear twice: once under the real source A, once under the
// mirror M. The mirror row M itself shows A's text, not "mirror placeholder".
const MIRROR_TREE: SeedNode[] = [
  { id: "A", parentId: null, prevSiblingId: null, text: "alpha source" },
  { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
  { id: "a1", parentId: "A", prevSiblingId: null, text: "alpha child one" },
  { id: "a2", parentId: "A", prevSiblingId: "a1", text: "alpha child two" },
  {
    id: "M",
    parentId: "P",
    prevSiblingId: null,
    text: "mirror placeholder",
    mirrorOf: "A",
  },
];

async function load(page: Page, tree: SeedNode[]) {
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "A" });
}

test("the mirror image picker follows current source text but not a replacement target", async ({
  page,
}) => {
  const server = await seedOutline(page, MIRROR_TREE);
  await openSeededOutline(page, { anchorId: "A" });
  const nodes: ApiNode[] = await page.evaluate(() =>
    fetch("/api/nodes").then((r) => r.json()),
  );
  const picker = async () => {
    await text(page, "M").click();
    await page.keyboard.press("ControlOrMeta+k");
    await findInput(page).fill("Image");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("option", { name: /^Image/ }).click();
    return chooser;
  };
  let sends = 0;
  let attempt: string | null = null;
  await page.route("**/api/images", async (route) => {
    sends++;
    attempt = await route.request().headerValue("x-dotflowy-upload-id");
    if (sends === 1) return route.abort();
    return route.fulfill({
      json: {
        name: "00000000-1234-1234-1234-000000000002.png",
        warning: false,
      },
    });
  });
  let checks = 0;
  await page.route("**/api/images?attemptId=*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("attemptId")).toBe(
      attempt,
    );
    if (++checks === 1) return route.fulfill({ status: 401 });
    if (checks === 2)
      return route.fulfill({
        status: 429,
        json: { error: "Storage full", storageFull: true },
      });
    return route.fulfill({
      json: {
        name: "00000000-1234-1234-1234-000000000001.png",
        width: 16,
        height: 16,
        warning: false,
      },
    });
  });
  await page.route("**/api/images/*.png", (route) =>
    route.fulfill({ path: "public/favicon-16.png" }),
  );
  const first = await picker();
  await server.injectExternalChange([
    {
      op: "update",
      value: { ...nodes.find((n) => n.id === "A")!, text: "Edited" },
    },
  ]);
  await expect(text(page, "M")).toHaveText("Edited");
  await first.setFiles("public/favicon-16.png");
  // Returning after sign-in and freeing space must resume the receipt, not resend bytes.
  await expect(
    page.getByText("Sign in to the original account to resume.").first(),
  ).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("Storage full").first()).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(text(page, "A")).toHaveText("Edited");
  await expect(page.locator("li [data-image-expanded]")).toHaveCount(2);
  expect(sends).toBe(1);
  expect(checks).toBe(3);

  // Typing before the image must keep both decoded previews mounted.
  const previews = page.locator(
    'li button[aria-busy="false"] img[src^="/api/images/"]',
  );
  await expect(previews).toHaveCount(2);
  const originals = await previews.elementHandles();
  await text(page, "A").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("x");
  await expect(text(page, "M")).toHaveText("xEdited");
  for (const img of originals)
    expect(await img.evaluate((el) => el.isConnected)).toBe(true);

  const second = await picker();
  await server.injectExternalChange([
    {
      op: "update",
      value: { ...nodes.find((n) => n.id === "M")!, mirrorOf: null },
    },
  ]);
  await expect(text(page, "M")).toHaveText("mirror placeholder");
  await second.setFiles("public/favicon-16.png");
  await expect(
    page.locator("[data-sonner-toast]", { hasText: "destination changed" }),
  ).toBeVisible();
  expect(sends).toBe(1);

  // The detached mirror is now a standalone bullet. If it disappears during
  // upload, no queue UI remains to explain where the original went.
  const third = await picker();
  await page.route("**/api/images", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: { live: 0, retained: 0, limit: 250000000, removed: [] },
      });
    await server.injectExternalChange([{ op: "delete", key: "M" }]);
    await expect(text(page, "M")).toHaveCount(0);
    await route.fallback();
  });
  await third.setFiles("public/favicon-16.png");
  const notice = page.locator("[data-sonner-toast]", {
    hasText: "favicon-16.png uploaded, but its bullet was deleted",
  });
  await notice.getByRole("button", { name: "Open storage" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Attachment storage" })
      .getByText("No removed files.", { exact: false }),
  ).toBeVisible();
});

test("a mirror windows its source's text and children", async ({ page }) => {
  await load(page, MIRROR_TREE);

  // The mirror row reads the SOURCE's content, not its own placeholder text.
  await expect(text(page, "M")).toHaveText("alpha source");
  await expect(page.locator('li[data-node-id="M"]')).toHaveAttribute(
    "data-mirror",
    "instance",
  );

  // The source's children appear under the mirror too: a1/a2 each render twice
  // (once under real A, once under M). Distinct render keys, same node id.
  await expect(page.locator('li[data-node-id="a1"]')).toHaveCount(2);
  await expect(page.locator('li[data-node-id="a2"]')).toHaveCount(2);
  await expect(
    page.locator('li[data-node-id="a1"] .node-text', {
      hasText: "alpha child one",
    }),
  ).toHaveCount(2);
});

test("editing the source updates the mirror live, and vice versa", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);
  await expect(text(page, "M")).toHaveText("alpha source");

  // Type into the SOURCE -> the mirror reflects it (one client, no reload).
  await text(page, "A").click();
  await page.keyboard.type("XYZ");
  await expect(text(page, "A")).toContainText("XYZ");
  await expect(text(page, "M")).toContainText("XYZ");

  // Type into the MIRROR -> the source reflects it. Editing a mirror writes
  // the source (commands.onTextChange(content.id, ...)).
  await text(page, "M").click();
  await page.keyboard.type("QQQ");
  await expect(text(page, "M")).toContainText("QQQ");
  await expect(text(page, "A")).toContainText("QQQ");
});

test("the source's completed state shows through the mirror", async ({
  page,
}) => {
  const completedTree = MIRROR_TREE.map((n) =>
    n.id === "A" ? { ...n, completed: true } : n,
  );
  await load(page, completedTree);

  // data-completed lives on the node-text and bullet-dot; the mirror reads it
  // from the source, so checking the source off strikes through every instance.
  await expect(text(page, "A")).toHaveAttribute("data-completed", "true");
  await expect(text(page, "M")).toHaveAttribute("data-completed", "true");
});

test("collapse is local: collapsing the mirror hides only its windowed children", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);
  await expect(page.locator('li[data-node-id="a1"]')).toHaveCount(2);

  // Collapse the MIRROR via its own chevron -> its windowed copy of a1/a2
  // disappears, but the real source A stays expanded (one copy remains).
  await page
    .locator('li[data-node-id="M"] > .outline-row > .collapse-toggle')
    .click();
  await expect(page.locator('li[data-node-id="a1"]')).toHaveCount(1);
  // The surviving copy is the real one, under the source.
  await expect(text(page, "A")).toBeVisible();
  await expect(page.locator('li[data-node-id="a2"]')).toHaveCount(1);
});

test("a broken mirror (missing source) renders a leaf, never hangs", async ({
  page,
}) => {
  const brokenTree: SeedNode[] = [
    { id: "P", parentId: null, prevSiblingId: null, text: "project" },
    {
      id: "M",
      parentId: "P",
      prevSiblingId: null,
      text: "mirror placeholder",
      mirrorOf: "ghost",
    },
  ];
  await seedOutline(page, brokenTree);
  await openSeededOutline(page, { anchorId: "P" });

  const broken = page.locator('li[data-node-id="M"]');
  await expect(broken).toBeVisible();
  await expect(broken).toHaveAttribute("data-mirror", "broken");
  await expect(broken).toContainText("source not found");
});

// Slice 1c: creating a mirror via the `/mirror` destination picker (reuses the
// `/move` dialog in mirror mode). Source A (children a1/a2) + a bookmarked
// destination box D.
const CREATE_TREE: SeedNode[] = [
  { id: "A", parentId: null, prevSiblingId: null, text: "alpha source" },
  {
    id: "D",
    parentId: null,
    prevSiblingId: "A",
    text: "dest box",
    bookmarkedAt: 100,
  },
  { id: "a1", parentId: "A", prevSiblingId: null, text: "alpha child one" },
  { id: "a2", parentId: "A", prevSiblingId: "a1", text: "alpha child two" },
];

// Open the CORE `/mirror` picker for a node the way a user does: focus the
// bullet, type the slash command (a leading space so `detectSlash` fires), then
// click the core option -- disambiguated from daily's "Mirror to Today" by its
// unique description ("...another node"). Mirrors openMove in move-dialog.spec.
async function openMirror(page: Page, id: string) {
  await text(page, id).click();
  await expect(text(page, id)).toBeFocused();
  await page.keyboard.type(" /mirror");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("option", { name: /another node/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("/mirror creates a live copy under the chosen destination", async ({
  page,
}) => {
  await load(page, CREATE_TREE);
  await openMirror(page, "A");

  // Pick the bookmarked destination from the empty-query state.
  await page
    .getByRole("dialog")
    .getByRole("option", { name: "dest box" })
    .click();
  await expect(page.getByText("Mirrored to dest box")).toBeVisible();

  // A new mirror instance now lives under D, windowing A's text + children.
  const mirror = page.locator('li[data-mirror="instance"]');
  await expect(mirror).toHaveCount(1);
  await expect(mirror).toHaveAttribute("data-parent-id", "D");
  await expect(mirror.locator("> .outline-row .node-text")).toContainText(
    "alpha source",
  );
  // a1/a2 now each render twice: under real A, and under the new mirror.
  await expect(page.locator('li[data-node-id="a1"]')).toHaveCount(2);
  await expect(page.locator('li[data-node-id="a2"]')).toHaveCount(2);
});

test("the picker excludes the source's own subtree (cycle guard)", async ({
  page,
}) => {
  // Bookmark a1 (a child of A) so it WOULD surface in the empty-query picker --
  // but mirroring A into its own child would cycle, so it must be excluded.
  const tree: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alpha source" },
    {
      id: "D",
      parentId: null,
      prevSiblingId: "A",
      text: "dest box",
      bookmarkedAt: 100,
    },
    {
      id: "a1",
      parentId: "A",
      prevSiblingId: null,
      text: "alpha child one",
      bookmarkedAt: 200,
    },
  ];
  await load(page, tree);
  await openMirror(page, "A");

  const dialog = page.getByRole("dialog");
  // D is offered; the source's own child a1 is not (it would cycle).
  await expect(dialog.getByRole("option", { name: "dest box" })).toBeVisible();
  await expect(
    dialog.getByRole("option", { name: "alpha child one" }),
  ).toHaveCount(0);
});

// Slice 1d: mirror chrome -- the "appears in N places" badge, the source/instance
// border attribute, the places jump list, and the Cmd+K dedup. Seeded directly
// (the MIRROR_TREE from above: source A with one mirror M under P).
test("the source and the instance both show the 'appears in N places' badge", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);

  // A is the source of exactly one mirror, so the content appears in 2 places.
  // The badge shows the total (2) on BOTH the source row and the mirror row.
  const sourceBadge = page
    .locator('li[data-node-id="A"] > .outline-row')
    .getByRole("button", { name: "Appears in 2 places" });
  const mirrorBadge = page
    .locator('li[data-node-id="M"] > .outline-row')
    .getByRole("button", { name: "Appears in 2 places" });
  await expect(sourceBadge).toHaveText("2");
  await expect(mirrorBadge).toHaveText("2");

  // The source row carries data-mirror="source" (its colored edge); the mirror
  // row stays "instance".
  await expect(page.locator('li[data-node-id="A"]')).toHaveAttribute(
    "data-mirror",
    "source",
  );
  await expect(page.locator('li[data-node-id="M"]')).toHaveAttribute(
    "data-mirror",
    "instance",
  );
});

test("clicking the badge opens the places list and jumps to the source", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);

  await page
    .locator('li[data-node-id="A"] > .outline-row')
    .getByRole("button", { name: "Appears in 2 places" })
    .click();

  const dialog = page.getByRole("dialog", { name: "alpha source" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Appears in 2 places")).toBeVisible();
  await expect(dialog.getByText("Source", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Mirror", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Unsync/ })).toHaveCount(1);
  await dialog.getByRole("button", { name: "Go to mirror in project" }).click();
  await expect(page).toHaveURL(/\/P$/);
  await page
    .locator('li[data-node-id="M"] > .outline-row .mirror-badge')
    .click();

  // Picking "Source" zooms into A -- it becomes the page title.
  await dialog.getByRole("button", { name: "Go to source in Home" }).click();
  await expect(page).toHaveURL(/\/A$/);
  await expect(page.locator("h2.zoomed-title")).toContainText("alpha source");
});

test("unlink keeps live content, copies owned children and leaves nested mirrors linked", async ({
  page,
}) => {
  await load(page, [
    ...MIRROR_TREE.map((node) =>
      node.id === "A"
        ? { ...node, isTask: true }
        : node.id === "M"
          ? { ...node, bookmarkedAt: 123 }
          : node,
    ),
    {
      id: "other",
      parentId: null,
      prevSiblingId: "P",
      text: "",
      mirrorOf: "A",
    },
    {
      id: "nested",
      parentId: "a1",
      prevSiblingId: null,
      text: "",
      mirrorOf: "a2",
    },
  ]);
  const badge = page.locator(
    'li[data-node-id="M"] > .outline-row .mirror-badge',
  );
  await badge.focus();
  await page.keyboard.press("Enter");
  const unlink = page.getByRole("button", { name: "Unsync this mirror" });
  await unlink.press("Enter");
  await expect(page.getByText("Mirror unsynced")).toBeVisible();
  const saved = () =>
    page.evaluate(async (): Promise<ApiNode[]> =>
      (await fetch("/api/nodes")).json(),
    );
  const nodes = await saved();
  expect(nodes.find((n) => n.id === "M")).toMatchObject({
    parentId: "P",
    text: "alpha source",
    isTask: true,
    bookmarkedAt: 123,
    mirrorOf: null,
  });
  expect(nodes.find((n) => n.id === "other")?.mirrorOf).toBe("A");
  const first = nodes.find(
    (n) => n.parentId === "M" && n.prevSiblingId === null,
  )!;
  expect(first.text).toBe("alpha child one");
  expect(
    nodes.find((n) => n.parentId === "M" && n.prevSiblingId === first.id)?.text,
  ).toBe("alpha child two");
  expect(nodes.find((n) => n.parentId === first.id)?.mirrorOf).toBe("a2");
  expect(nodes).toHaveLength(10);
  await text(page, "M").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(badge).toHaveText("3");
  await expect.poll(async () => (await saved()).length).toBe(7);

  await badge.click();
  const all = page.getByRole("button", { name: "Unsync all…", exact: true });
  await all.click();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(all).toBeFocused();
  await all.press("Enter");
  await page
    .getByRole("dialog", { name: "Unsync 2 mirrors?" })
    .getByRole("button", { name: "Unsync all" })
    .click();
  await expect(page.getByText("2 mirrors unsynced")).toBeVisible();
  const independent = await saved();
  expect(independent).toHaveLength(13);
  for (const id of ["A", "M", "other"]) {
    expect(independent.find((n) => n.id === id)).toMatchObject({
      mirrorOf: null,
      text: "alpha source",
      isTask: true,
    });
    const child = independent.find(
      (n) => n.parentId === id && n.text === "alpha child one",
    )!;
    expect(independent.find((n) => n.parentId === child.id)?.mirrorOf).toBe(
      "a2",
    );
  }
  await text(page, "M").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(badge).toHaveText("3");
  await expect.poll(async () => (await saved()).length).toBe(7);
});

// Slice 2b: caret nav across the mirror boundary. Arrow Up/Down walks ROW KEYS
// (visible-order's path address), so pressing Down from a mirror enters the
// mirror's OWN windowed copy of the source's children -- never the source's real
// row elsewhere in the view. Same MIRROR_TREE (A + a1/a2; P > M -> A); visible
// order is A, a1, a2, P, M, then M's windowed a1, a2.
//
// Both copies of a source child share data-node-id AND data-parent-id (they are
// the same instance node, rendered at two paths), so they're indistinguishable
// by attribute. Document order IS the flat visible order, so nth(0) is the real
// row under the source and nth(1) is the windowed copy under the mirror.
test("ArrowDown from a mirror enters its windowed child, not the source's row", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);
  await expect(text(page, "a1")).toHaveCount(2);

  await text(page, "M").click();
  await expect(text(page, "M")).toBeFocused();
  await page.keyboard.press("ArrowDown");

  // Focus crossed into the mirror's OWN a1 (the row just below M), not the
  // source's real a1 (which sits far above, under A).
  await expect(text(page, "a1").nth(1)).toBeFocused();
  await expect(text(page, "a1").nth(0)).not.toBeFocused();
  // Decisive anti-teleport check: the focused row sits BELOW M (the windowed
  // child), not above it where the source's real a1 lives.
  const mBox = await text(page, "M").boundingBox();
  const focusedBox = await page.locator(":focus").boundingBox();
  expect(focusedBox!.y).toBeGreaterThan(mBox!.y);
});

test("arrow nav walks between windowed instances and back to the mirror", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);

  await text(page, "M").click();
  await page.keyboard.press("ArrowDown"); // M -> windowed a1
  await expect(text(page, "a1").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown"); // -> windowed a2
  await expect(text(page, "a2").nth(1)).toBeFocused();

  // a2 is the last visible row: Down holds focus, never teleports to the source.
  await page.keyboard.press("ArrowDown");
  await expect(text(page, "a2").nth(1)).toBeFocused();

  // Back up: windowed a2 -> windowed a1 -> M.
  await page.keyboard.press("ArrowUp");
  await expect(text(page, "a1").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(text(page, "M")).toBeFocused();
});
