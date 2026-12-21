import { expect, test, type Locator, type Page } from "@playwright/test";
import { Schema } from "effect";

import {
  dayKeyToWeekKey,
  localDateKey,
  monthKeyToYearKey,
  monthLabel,
  weekKeyToMonthKey,
  weekLabel,
  yearLabel,
} from "../src/data/date-links";
import { KvClaimBody, NodesPostBody } from "../worker/wire";
import {
  holdDailyClaims,
  openSeededOutline,
  placeCaret,
  seedOutline,
  STANDARD_TREE,
  type ApiNode,
  type SeedNode,
} from "./fixtures";

function modifier() {
  return "ControlOrMeta";
}

const todayButton = (page: Page) =>
  page.getByRole("button", { name: "Today's daily note" });

// A daily node's id is a generated UUID, so locate rows by their visible text.
const rowWithText = (page: Page, t: string) =>
  page.locator("li[data-node-id] > .outline-row", { hasText: t });

// Escape a literal string for use inside a RegExp.
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The `<li>` whose OWN `.node-text` equals `t` exactly. The rows are a flat
// windowed list (ADR 0019) -- one `.node-text` per `<li>`, no DOM nesting -- so a
// full-string regex match distinguishes a scaffold node (text "2026" / "July" /
// "Week 29") from a day note whose full-date text merely CONTAINS "2026"/"July".
const rowLi = (page: Page, t: string): Locator =>
  page.locator("li[data-node-id]").filter({
    has: page.locator(".node-text", { hasText: new RegExp(`^${esc(t)}$`) }),
  });

const nodeIdOf = (li: Locator) => li.getAttribute("data-node-id");

// Today's scaffold chain keys, derived the same way the app does (ADR 0052): the
// day's ISO week (Thursday rule) owns the month + year. Computed, never hardcoded,
// so the chain is correct whichever calendar day the suite runs on.
function todayChain() {
  const dayKey = localDateKey();
  const weekKey = dayKeyToWeekKey(dayKey)!;
  const monthKey = weekKeyToMonthKey(weekKey)!;
  const yearKey = monthKeyToYearKey(monthKey)!;
  return { dayKey, weekKey, monthKey, yearKey };
}

async function load(page: Page, tree: SeedNode[] = STANDARD_TREE) {
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "alpha" });
}

// The breadcrumb's leading icon button zooms back to the top. It's a CLIENT
// navigation, so the seedOutline init script does not re-run and wipe the nodes
// created at runtime (a full reload would).
//
// The nav rides a view transition (navigateZoom). When a write-intent Today nav
// left the page on `/<day>?focus=last` (ADR 0041), that transition can race the
// focus-last mount effect and swallow the first click before it commits -- so
// under parallel load the URL stayed on the day note (a deterministic race, not
// slowness). Retry the click until it lands: the Home button always renders and
// no-ops once we're home, so a re-click is safe.
async function goHome(page: Page) {
  const home = page.locator("nav.breadcrumb button").first();
  await expect(async () => {
    await home.click();
    await expect(page).toHaveURL(/\/$/, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

// Drop the caret at the very START of a contentEditable span. Sets the Selection
// range directly: Home/Arrow keys are unreliable in macOS Chromium
// contentEditable and a plain click lands past the text (see enter-split.spec).
async function caretAtStart(target: Locator) {
  await placeCaret(target, "start");
}

async function clientNavigate(page: Page, path: string) {
  await page.evaluate((to) => {
    window.history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

// Open the Cmd+K node switcher and type a query. cmdk autofocuses its input a
// beat AFTER the dialog mounts; when Cmd+K fires right after a navigation, the
// editor's post-nav focus effect can win that race and the dialog input never
// takes focus, so typed keys land on the outline and are dropped (harmless at
// human speed — seconds pass before you type — but deterministic at test speed).
// Click the input to deterministically own focus, confirm it stuck, then type.
async function openSwitcherAndType(page: Page, text: string) {
  await page.keyboard.press(`${modifier()}+k`);
  const input = page.getByPlaceholder("Search nodes and commands…");
  await expect(input).toBeVisible();
  await input.click();
  await expect(input).toBeFocused();
  await page.keyboard.type(text);
}

test("Today creates the Daily container + today's note and zooms in", async ({
  page,
}) => {
  await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith("/api/kv?collection=daily-index"),
    ),
    load(page),
  ]);
  let indexReads = 0;
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      request.url().endsWith("/api/kv?collection=daily-index")
    )
      indexReads++;
  });

  await expect(todayButton(page)).toBeVisible();
  await todayButton(page).click();

  // Zoomed into a node (URL left "/"); its title is today's full date.
  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(page).not.toHaveURL(/\/$/);
  const year = String(new Date().getFullYear());
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(year);
  // Canonicalization uses server state; only its resulting index needs a refresh.
  expect(indexReads).toBe(1);

  // Home: the protected "Daily" container holds today's note, badged "Today".
  await goHome(page);
  await expect(rowWithText(page, "Daily")).toBeVisible();
  const badge = page.locator("[data-daily-date]");
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText("Today");
  // Today's badge wears the distinct (primary) treatment -- the data hook the
  // variant swap sets only when the key is today.
  await expect(badge).toHaveAttribute("data-daily-today", "");
});

test("Today waits for typing queued during an earlier edit's echo", async ({
  page,
}) => {
  const server = await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const gate = await holdDailyClaims(page);
  const release = server.holdChanges();
  const batches: (number | undefined)[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/nodes"))
      batches.push(
        Schema.decodeUnknownSync(NodesPostBody)(req.postDataJSON()).expectedSeq,
      );
  });
  await todayButton(page).click();
  await gate.seen;
  await placeCaret(rowLi(page, "Alpha").locator(".node-text"), "end");
  const type = async (letter: string) => {
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH");
    await page.keyboard.type(letter);
    await saved;
  };
  await type("A");
  const lastClaim = page.waitForResponse(
    (r) =>
      r.url().includes("op=claim") &&
      Schema.decodeUnknownSync(KvClaimBody)(
        r.request().postDataJSON(),
      ).key.startsWith("week:"),
  );
  gate.release();
  await (await lastClaim).finished();
  await expect(rowLi(page, "AlphaA")).toBeVisible();
  await type("B");
  release(1);
  // A round trip through the page while the second echo is still withheld.
  await expect(rowLi(page, "AlphaAB")).toBeVisible();
  release();
  await expect.poll(() => batches).toEqual([2]);
  await expect(page.locator("h2.zoomed-title .node-text")).toBeVisible();
});

test("Today sorts a new week before a peer week synced during claims", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2030, 5, 3, 12));
  const server = await seedOutline(
    page,
    [
      { id: "daily", text: "Daily", parentId: null, prevSiblingId: null },
      { id: "year", text: "2030", parentId: "daily", prevSiblingId: null },
      { id: "month", text: "June", parentId: "year", prevSiblingId: null },
    ],
    {
      kv: {
        "daily-index": Object.entries({
          container: "daily",
          "2030": "year",
          "2030-06": "month",
        }).map(([key, nodeId]) => ({ key, value: { key, nodeId } })),
      },
    },
  );
  await openSeededOutline(page, { anchorId: "month" });
  const nodes: ApiNode[] = await page.evaluate(() =>
    fetch("/api/nodes").then((r) => r.json()),
  );
  const month = nodes.find((n) => n.id === "month")!;
  const gate = await holdDailyClaims(page);
  await todayButton(page).click();
  await gate.seen;
  // The peer's mapping is in KV, but only its node arrives over the socket.
  await page.evaluate(async () => {
    const key = "week:2030-06-10";
    await fetch("/api/kv?collection=daily-index", {
      method: "POST",
      body: JSON.stringify({ rows: [{ key, value: { key, nodeId: "peer" } }] }),
    });
  });
  await server.injectExternalChange([
    {
      op: "insert",
      value: { ...month, id: "peer", text: "Peer week", parentId: month.id },
    },
  ]);
  await expect(rowLi(page, "Peer week")).toBeVisible();
  gate.release();
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(
    "2030",
  );
  const saved: ApiNode[] = await page.evaluate(() =>
    fetch("/api/nodes").then((r) => r.json()),
  );
  const week = saved.find((n) => n.text === weekLabel("week:2030-06-03"));
  expect(week?.prevSiblingId).toBeNull();
  expect(saved.find((n) => n.id === "peer")?.prevSiblingId).toBe(week?.id);
});

test("/today seeds an entry line and lands the caret on it (write-intent, ADR 0041)", async ({
  page,
}) => {
  await load(page);
  // Client-nav to /today so the seedOutline mock survives (a full reload
  // re-runs the init script). The route creates today's note, seeds ONE empty
  // entry line, and redirects to /$nodeId?focus=last.
  await clientNavigate(page, "/today");

  // Redirected off /today, into today's note (title = the full date).
  await expect(page).not.toHaveURL(/today/);
  const year = String(new Date().getFullYear());
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(year);

  // A single empty entry line was seeded under the day, and the caret landed
  // ON it (focus=last) -- the day opens ready to append, not on the title.
  // (The old tests only checked the redirect + badge, which is why the dead
  // focus=last shipped green.)
  const entry = page.locator("li[data-node-id] > .outline-row .node-text");
  await expect(entry).toHaveCount(1);
  await expect(entry).toBeFocused();
  await expect(entry).toHaveText("");
  const prompt = () =>
    entry.evaluate((el) => getComputedStyle(el, "::before").content);
  await expect.poll(prompt).toContain("What’s on your mind today?");
  await page.keyboard.type("Saturday picnic");
  await expect(entry).toHaveText("Saturday picnic");
  await expect.poll(prompt).not.toContain("What’s on your mind today?");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect.poll(prompt).toContain("What’s on your mind today?");
});

test("Today on today's empty date page creates the note and lands the caret on its entry line", async ({
  page,
}) => {
  await load(page);
  // Opening a date writes nothing (issue #608): the page is today's date.
  const today = localDateKey();
  await clientNavigate(page, `/${today}`);
  await expect(
    page.locator(`[data-stream-item="placeholder"][data-section="${today}"]`),
  ).toBeVisible();

  // Today is still write-intent (ADR 0041): it creates and seeds the note.
  await todayButton(page).click();
  await expect(page).toHaveURL(/\?focus=last$/);
  await page.keyboard.type("Plan the day");
  await expect(
    page.locator(".node-text").filter({ hasText: /^Plan the day$/ }),
  ).toBeFocused();
});

test("Daily rejects deletion with feedback; ordinary nodes still delete", async ({
  page,
}) => {
  await load(page);

  // Materialize the protected container (+ today's note), then go home so the
  // "Daily" container row sits in the list.
  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  const container = rowWithText(page, "Daily");
  await expect(container).toBeVisible();

  // Daily owns the protected scaffold's visual identity; owner locks use a
  // separate lock glyph.
  await expect(container.getByLabel("Protected Daily scaffold")).toBeVisible();

  // Focus the container's own text and fire the subtree-delete hotkey
  // (Mod+Shift+Backspace -> the single onDeleteNode funnel).
  await container.locator(".node-text").click();
  await page.keyboard.press(`${modifier()}+Shift+Backspace`);

  // It refuses: the row carries the one-shot reject class bound to the shake
  // keyframe (confirms rejectRow wired through the isProtected branch), and
  // the container is still present -- nothing was deleted.
  await expect(container).toHaveClass(/node-rejected/);
  await expect(
    container.evaluate((el) => getComputedStyle(el).animationName),
  ).resolves.toBe("node-rejected-shake");
  await expect(container).toBeVisible();

  // ...and a toast spells out *why* it can't go (the plugin's reason).
  await expect(page.getByText(/can't be deleted/i)).toBeVisible();

  // The class clears itself when the animation ends (so it can re-trigger).
  await expect(container).not.toHaveClass(/node-rejected/, { timeout: 4000 });

  // The same gesture DOES delete an ordinary node -- the guard is specific.
  await page
    .locator('li[data-node-id="bravo"] > .outline-row .node-text')
    .click();
  await page.keyboard.press(`${modifier()}+Shift+Backspace`);
  await expect(page.locator('li[data-node-id="bravo"]')).toHaveCount(0);
});

test("an existing Daily container shows its lock on first load, before any zoom", async ({
  page,
}) => {
  // The container is already here from a prior session: a real outline node
  // PLUS the daily-index `container -> nodeId` mapping that marks it protected.
  // That mapping loads async (the kv GET), and this load never navigates -- so
  // the lock must appear when the index resolves, NOT only after a re-render
  // forced by zooming in and back out. (The bug this guards: a render-time
  // `isProtected` read with no subscription to the index, so the lock showed
  // late.) The other protection specs always navigate first, masking it.
  await seedOutline(
    page,
    [
      {
        id: "daily-container",
        parentId: null,
        prevSiblingId: null,
        text: "Daily",
      },
    ],
    {
      kv: {
        "daily-index": [
          {
            key: "container",
            value: { key: "container", nodeId: "daily-container" },
          },
        ],
      },
    },
  );
  await page.goto("/");

  const container = rowWithText(page, "Daily");
  await expect(container).toBeVisible({ timeout: 15_000 });
  await expect(container.locator(".protection-indicator")).toBeVisible();
});

test("blanking the protected Daily container restores its name and explains on blur", async ({
  page,
}) => {
  await load(page);

  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  // The container's id is a UUID; capture it so we can target the row even
  // while its text is momentarily empty.
  const containerId = await rowWithText(page, "Daily").evaluate(
    (el) => el.closest("li[data-node-id]")?.getAttribute("data-node-id") ?? "",
  );
  expect(containerId).not.toBe("");
  const containerText = page.locator(
    `li[data-node-id="${containerId}"] > .outline-row .node-text`,
  );

  // Select the whole word and delete it through the real input path (selecting
  // the contents directly -- arrow/select-all keys are unreliable in macOS
  // Chromium contentEditable; see enter-split.spec).
  await containerText.click();
  await containerText.evaluate((el) => {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await page.keyboard.press("Backspace");
  // Editing is unfought: the field is allowed to sit empty mid-edit (no
  // silent instant snap-back that would hide the reason).
  await expect(containerText).toHaveText("");

  // Blur by focusing another bullet -> the name heals AND a toast explains
  // why, so the restore isn't a mystery.
  await page
    .locator('li[data-node-id="alpha"] > .outline-row .node-text')
    .click();
  await expect(containerText).toHaveText("Daily");
  await expect(page.getByText(/needs a name/i)).toBeVisible();
});

test("Enter at the start of the protected Daily container never blanks it", async ({
  page,
}) => {
  // Enter at offset 0 used to take the mid-split arm: it wrote "" into the
  // node and handed its text to a NEW node below -- so a protected node sat
  // visibly blanked until its row blurred and the heal fired. The insert-above
  // arm writes nothing to it at all. A noncollapsed selection starting at zero
  // would blank the original node instead and must respect its protection.
  await load(page);

  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  // The container's id is a UUID; capture it so the row can be targeted by id
  // rather than by the text this test is asserting about.
  const containerId = await rowWithText(page, "Daily").evaluate(
    (el) => el.closest("li[data-node-id]")?.getAttribute("data-node-id") ?? "",
  );
  expect(containerId).not.toBe("");
  const containerRow = page.locator(`li[data-node-id="${containerId}"]`);
  const containerText = page.locator(
    `li[data-node-id="${containerId}"] > .outline-row .node-text`,
  );

  await caretAtStart(containerText);
  await page.keyboard.press("Enter");

  // Wait for the insert to land: a blank row appears directly above.
  const rowAbove = () =>
    page.evaluate((id) => {
      const lis = Array.from(document.querySelectorAll("li[data-node-id]"));
      const i = lis.findIndex((li) => li.getAttribute("data-node-id") === id);
      const prev = i > 0 ? lis[i - 1] : null;
      return prev?.querySelector(".node-text")?.textContent ?? null;
    }, containerId);
  await expect.poll(rowAbove).toBe("");

  // ...and the container was never blanked, not even momentarily. Read the
  // text directly (no retrying matcher, which would happily pass on a value
  // that had already healed).
  expect(await containerText.textContent()).toBe("Daily");
  // No rejection either: the arm is non-destructive, so there is nothing to
  // refuse -- no shake, no "needs a name" toast.
  await expect(containerRow).not.toHaveClass(/node-rejected/);
  await expect(page.getByText(/needs a name/i)).toHaveCount(0);
  // Still protected, still locked.
  await expect(containerRow.locator(".protection-indicator")).toBeVisible();

  const count = await page.locator("li[data-node-id]").count();
  for (const end of [2, 5]) {
    await containerText.evaluate((el, end) => {
      el.focus();
      window
        .getSelection()!
        .setBaseAndExtent(el.firstChild!, end, el.firstChild!, 0);
    }, end);
    await page.keyboard.press("Enter");
    await expect(page.getByText(/needs a name/i)).toBeVisible();
    expect(await containerText.textContent()).toBe("Daily");
    await expect(page.locator("li[data-node-id]")).toHaveCount(count);
  }
});

test("the protected Daily container can't be turned into a to-do", async ({
  page,
}) => {
  await load(page);

  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  const containerId = await rowWithText(page, "Daily").evaluate(
    (el) => el.closest("li[data-node-id]")?.getAttribute("data-node-id") ?? "",
  );
  expect(containerId).not.toBe("");
  const containerRow = page.locator(
    `li[data-node-id="${containerId}"] > .outline-row`,
  );

  // Run /todo on the container (the conversion the daily plugin forbids).
  await containerRow.locator(".node-text").click();
  await page.keyboard.type(" /todo");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("option", { name: /Turn into a To-do/i }).click();

  // Rejected: it stays a plain bullet (no checkbox) and a toast explains why.
  await expect(containerRow.locator(".checkbox")).toHaveCount(0);
  await expect(page.getByText(/can't be a to-do/i)).toBeVisible();
  // ...and it still wears its Daily protection indicator, leading the text.
  await expect(containerRow.locator(".protection-indicator")).toBeVisible();
});

test("the protected Daily container can't be completed", async ({ page }) => {
  await load(page);

  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  const containerId = await rowWithText(page, "Daily").evaluate(
    (el) => el.closest("li[data-node-id]")?.getAttribute("data-node-id") ?? "",
  );
  expect(containerId).not.toBe("");
  const containerRow = page.locator(
    `li[data-node-id="${containerId}"] > .outline-row`,
  );
  const containerText = containerRow.locator(".node-text");

  // Mod+Enter (the completion hotkey, Seam D) on the container: completing it
  // would strike through every day note under it, so the daily plugin forbids
  // it. The single onToggleCompleted funnel rejects.
  await containerText.click();
  await page.keyboard.press(`${modifier()}+Enter`);

  // Rejected: it stays un-done, the row shakes, and a toast explains why.
  await expect(containerText).toHaveAttribute("data-completed", "false");
  await expect(containerRow).toHaveClass(/node-rejected/);
  await expect(page.getByText(/can't be completed/i)).toBeVisible();
});

test("the protected Daily container can't be completed when zoomed in as the title", async ({
  page,
}) => {
  await load(page);

  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  // Zoom INTO the container so it becomes the page title (not a list bullet).
  await rowWithText(page, "Daily").locator(".bullet").click();
  const title = page.locator("h2.zoomed-title");
  const titleText = title.locator(".node-text");
  await expect(titleText).toHaveText("Daily");
  // The plugin-owned protection affordance follows the node when zoomed.
  await expect(title.getByLabel("Protected Daily scaffold")).toBeVisible();

  // The completion rule applies to the zoomed node too: Mod+Enter on the
  // title routes through the same funnel and is rejected.
  await titleText.click();
  await page.keyboard.press(`${modifier()}+Enter`);

  await expect(titleText).toHaveAttribute("data-completed", "false");
  await expect(page.getByText(/can't be completed/i)).toBeVisible();
});

test("the `/` command moves a node under today's note", async ({ page }) => {
  await load(page);

  // Run the slash command from a top-level node. The leading space makes the
  // "/" follow whitespace so detectSlash fires; "/today" uniquely matches
  // "Move to Today" (see move-dialog.spec for the pattern).
  const charlie = page.locator(
    'li[data-node-id="charlie"] > .outline-row .node-text',
  );
  await charlie.click();
  await expect(charlie).toBeFocused();
  await page.keyboard.type(" /today");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter");

  // Confirming toast, and the node -- a top-level sibling before -- now nests
  // under the Daily container's today note (creating both on first use).
  await expect(page.getByText("Moved to Today")).toBeVisible();
  // charlie now nests under TODAY's note (itself a child of the Daily
  // container). The flat render has no nested <li> (ADR 0019), so assert
  // charlie's real parent is the today note -- located by its "today" badge.
  const todayId = await page
    .locator("li[data-node-id] [data-daily-today]")
    .first()
    .evaluate(
      (el) =>
        el.closest("li[data-node-id]")?.getAttribute("data-node-id") ?? "",
    );
  expect(todayId).not.toBe("");
  await expect(
    page.locator(`li[data-node-id="charlie"][data-parent-id="${todayId}"]`),
  ).toBeVisible();
});

test("Cmd+K 'today' offers a create-today action when the note is absent", async ({
  page,
}) => {
  await load(page);

  await openSwitcherAndType(page, "today");

  // The virtual (non-node) action -- today's note doesn't exist yet.
  const go = page.getByRole("option", { name: /Go to Today/ });
  await expect(go).toBeVisible();
  await go.click();

  // It created + navigated to today's note (URL left "/"; year in the title).
  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(page).not.toHaveURL(/\/$/);
  const year = String(new Date().getFullYear());
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(year);
  await goHome(page);
  await expect(page.locator("[data-daily-date]")).toHaveText("Today");
});

test("Cmd+K 'today' surfaces the existing note by its label, with no dup action", async ({
  page,
}) => {
  await load(page);
  await todayButton(page).click(); // create today's note
  // Let the create+zoom settle before going home: the daily nav is async
  // (fire-and-forget from the click), so without this wait it can race the
  // home nav and land last, leaving us on the day. See the other Today tests.
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  await openSwitcherAndType(page, "today");

  // The create-action is suppressed (the note exists)...
  await expect(page.getByRole("option", { name: /Go to Today/ })).toHaveCount(
    0,
  );

  // ...and the real day note is found via its "Today" alias even though its
  // text is the full date (the row displays that date, hence the year). The
  // row also carries a "(Today)" suffix (Seam J annotation) for clarity.
  const year = String(new Date().getFullYear());
  const hit = page.getByRole("option", { name: new RegExp(year) });
  await expect(hit).toBeVisible();
  await expect(page.getByRole("option", { name: /\(Today\)/ })).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(year);
});

test("Cmd+K creates and reopens an ISO day, then creates a prose date", async ({
  page,
}) => {
  await load(page);

  // Far future ISO — no collision with "today" fixtures.
  await openSwitcherAndType(page, "2031-08-12");
  const go = page.getByRole("option", { name: /Go to .*2031/ });
  await expect(go).toBeVisible();
  await expect(go).toContainText("Creates this daily note");
  await go.click();

  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(
    "2031",
  );
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(
    "August",
  );
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText("12");

  // Idempotent reopen: create action suppressed; real node via Fuse.
  await goHome(page);
  await openSwitcherAndType(page, "2031-08-12");
  await expect(
    page.getByRole("option", { name: /Creates this daily note/ }),
  ).toHaveCount(0);
  const existing = page.getByRole("option", { name: /2031/ });
  await expect(existing).toBeVisible();
  await existing.click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(
    "2031",
  );

  // A different date must still offer creation through the prose parser.
  await goHome(page);
  await openSwitcherAndType(page, "August 12 2032");
  const prose = page.getByRole("option", { name: /Go to .*2032/ });
  await expect(prose).toBeVisible();
  await prose.click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  const title = page.locator("h2.zoomed-title .node-text");
  await expect(title).toContainText("2032");
  await expect(title).toContainText("August");
  await expect(title).toContainText("12");
});

for (const failedClaim of ["container", "scaffold"] as const) {
  test(`a failed ${failedClaim} claim reports failure without creating a phantom Daily note, then allows retry`, async ({
    page,
  }) => {
    await load(page);
    let failClaims = true;
    const ordinaryWrites: string[] = [];
    const nodeWrites: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() !== "POST") return;
      if (url.pathname === "/api/nodes")
        nodeWrites.push(request.postData() ?? "");
      if (
        url.pathname === "/api/kv" &&
        url.searchParams.get("collection") === "daily-index" &&
        url.searchParams.get("op") !== "claim"
      )
        ordinaryWrites.push(request.postData() ?? "");
    });
    await page.route(
      (url) =>
        url.pathname === "/api/kv" && url.searchParams.get("op") === "claim",
      async (route) => {
        const { key } = Schema.decodeUnknownSync(KvClaimBody)(
          route.request().postDataJSON(),
        );
        if (
          failClaims &&
          (failedClaim === "container"
            ? key === "container"
            : /^(year|month|week):/.test(key))
        )
          return route.fulfill({ status: 503, body: "Unavailable" });
        return route.fallback();
      },
    );
    await todayButton(page).click();
    await expect(
      page.getByText("Couldn’t open today’s daily note"),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    expect(nodeWrites).toEqual([]);
    expect(ordinaryWrites).toEqual([]);
    expect(errors).toEqual([]);
    failClaims = false;
    await todayButton(page).click();
    await expect(page.locator("h2.zoomed-title .node-text")).toContainText(
      String(new Date().getFullYear()),
    );
    await expect(page).not.toHaveURL(/\/$/);
    expect(ordinaryWrites).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("a lost claim adopts the winner's note (no duplicate on a race)", async ({
  page,
}) => {
  // Fake a stale `/api/kv` replica + `?op=claim` winner ack.
  // Simulate the race: this device's local daily-index replica is empty (it
  // GETs an empty /api/kv below), so it thinks today is absent and CLAIMS --
  // but another device already created the container + today's note, so the
  // atomic claim returns THEIR winning ids. The device must adopt those, not
  // mint duplicates. We pre-seed the winners as real nodes (so navigation +
  // badge resolve) and force ?op=claim to return them.
  const d = new Date();
  const todayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(d.getDate()).padStart(2, "0")}`;
  const winners = new Map([
    ["container", "race-container"],
    [todayKey, "race-today"],
  ]);

  await seedOutline(page, [
    ...STANDARD_TREE,
    {
      id: "race-container",
      parentId: null,
      prevSiblingId: "charlie",
      text: "Daily",
    },
    {
      id: "race-today",
      parentId: "race-container",
      prevSiblingId: null,
      text: `Note for ${d.getFullYear()}`,
    },
  ]);

  // Override only `?op=claim` to return the pre-existing winners; everything
  // else (the empty daily-index GET, the setMapping POST) falls through to the
  // seedOutline mock -- which is what keeps the local replica "stale".
  await page.route(
    (url) => url.pathname === "/api/kv",
    async (route) => {
      const req = route.request();
      if (
        req.method() === "POST" &&
        new URL(req.url()).searchParams.get("op") === "claim"
      ) {
        const { key } = Schema.decodeUnknownSync(KvClaimBody)(
          req.postDataJSON(),
        );
        const nodeId = winners.get(key);
        if (nodeId) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ value: { key, nodeId } }),
          });
        }
      }
      return route.fallback();
    },
  );

  await openSeededOutline(page, { anchorId: "alpha" });

  await todayButton(page).click();

  // Adopted the winner -> navigated to race-today, never a freshly minted id.
  // The Today button is a write-intent surface (ADR 0041), so it lands with
  // ?focus=last -- match race-today whether or not the query trails.
  await expect(page).toHaveURL(/race-today(\?|$)/);

  await goHome(page);
  // Exactly one day badge and one "Daily" container: no duplicate was created
  // despite this device having claimed.
  await expect(page.locator("[data-daily-date]")).toHaveCount(1);
  await expect(page.locator("[data-daily-date]")).toHaveText("Today");
  await expect(rowWithText(page, "Daily")).toHaveCount(1);
  await expect(page.locator('li[data-node-id="race-today"]')).toHaveCount(1);
});

test("orphaned kv mapping materializes the node instead of zooming to a ghost", async ({
  page,
}) => {
  // daily-index points at ids with no matching outline rows (stale mapping).
  // Today must create those nodes under the claimed ids, not show the
  // "That bullet doesn’t exist" empty state. Seed via `kv` so `/api/kv`
  // returns the orphaned claims.
  const d = new Date();
  const todayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(d.getDate()).padStart(2, "0")}`;
  const orphans = {
    container: "ghost-container",
    [todayKey]: "ghost-today",
  };

  await seedOutline(page, STANDARD_TREE, {
    kv: {
      "daily-index": [
        {
          key: "container",
          value: { key: "container", nodeId: orphans.container },
        },
        {
          key: todayKey,
          value: { key: todayKey, nodeId: orphans[todayKey] },
        },
      ],
    },
  });

  await openSeededOutline(page, { anchorId: "alpha" });

  await todayButton(page).click();

  // Write-intent nav (ADR 0041) lands with ?focus=last; match either way.
  await expect(page).toHaveURL(/ghost-today(\?|$)/);
  await expect(page.getByText("That bullet doesn’t exist")).toHaveCount(0);
  const year = String(d.getFullYear());
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(year);

  await goHome(page);
  await expect(page.locator('li[data-node-id="ghost-container"]')).toHaveCount(
    1,
  );
  await expect(page.locator('li[data-node-id="ghost-today"]')).toHaveCount(1);
  await expect(page.locator("[data-daily-date]")).toHaveText("Today");
});

test("Start on Today applies only to a fresh plain launch", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await page.goto("/settings#daily");
  const start = page.getByRole("switch", { name: "Start on Today" });
  await expect(start).toBeEnabled({ timeout: 15000 });
  await expect(start).not.toBeChecked();
  await start.press("Space");
  await expect(start).toBeChecked();
  await expect(start).toBeEnabled();

  await page.goto("/");
  const title = page.locator("h2.zoomed-title .node-text");
  await expect(
    page.locator("h2.zoomed-title [data-daily-today]"),
  ).toBeVisible();
  const entry = page.locator("li[data-node-id] > .outline-row .node-text");
  await expect(entry).toBeFocused();
  await entry.fill("Keep writing");
  await page.mouse.move(600, 300);
  await goHome(page);
  await expect(page.locator('li[data-node-id="alpha"]')).toBeVisible();
  await page.reload();
  await expect(todayButton(page)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/alpha");
  await expect(title).toHaveText("Alpha");
  await page.goto("/?q=Alpha");
  await expect(todayButton(page)).toBeVisible();
  await expect(page).toHaveURL(/q=Alpha/);
  await page.goto("/");
  await expect(entry).toHaveText(["Keep writing"]);
});

test("/today creates today's note once and returns to it on a second visit", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await page.goto("/today");

  // The redirect is async (wait for collection ready + get-or-create day),
  // so wait for it to leave /today before asserting the zoom view.
  await expect(page).not.toHaveURL(/\/today$/, { timeout: 15000 });
  await expect(page).not.toHaveURL(/\/$/, { timeout: 10000 });
  const year = String(new Date().getFullYear());
  await expect(page.locator("h2.zoomed-title .node-text")).toContainText(year);

  const titleBadge = page.locator("h2.zoomed-title [data-daily-date]");
  await expect(titleBadge).toBeVisible();
  await expect(titleBadge).toHaveAttribute("data-daily-today", "");
  const firstUrl = page.url();

  await goHome(page);
  await clientNavigate(page, "/today");
  await expect(page).toHaveURL(firstUrl);

  await goHome(page);
  await expect(page.locator("[data-daily-date]")).toHaveCount(1);
});

// --- calendar hierarchy: Daily > Year > Month > Week > Day (ADR 0052) -------

test("visiting today materializes the full Daily > Year > Month > Week > Day chain", async ({
  page,
}) => {
  await load(page);

  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  const { weekKey, monthKey, yearKey } = todayChain();

  // Container (top level -- no data-parent-id).
  const containerLi = rowLi(page, "Daily");
  await expect(containerLi).toBeVisible();
  const containerId = await nodeIdOf(containerLi);

  // Year "2026" nests under the container, with its canonical label as text.
  const yearLi = rowLi(page, yearLabel(yearKey));
  await expect(yearLi).toBeVisible();
  await expect(yearLi).toHaveAttribute("data-parent-id", containerId!);
  const yearId = await nodeIdOf(yearLi);

  // Month "July" nests under the year.
  const monthLi = rowLi(page, monthLabel(monthKey));
  await expect(monthLi).toBeVisible();
  await expect(monthLi).toHaveAttribute("data-parent-id", yearId!);
  const monthId = await nodeIdOf(monthLi);

  // The Calendar week nests under the month AND carries its own Seam-F badge
  // (a date range with a "This week" prefix), present only on week rows.
  const weekLi = rowLi(page, weekLabel(weekKey));
  await expect(weekLi).toBeVisible();
  await expect(weekLi).toHaveAttribute("data-parent-id", monthId!);
  const weekBadge = weekLi.locator("[data-daily-week]");
  await expect(weekBadge).toBeVisible();
  await expect(weekBadge).toContainText("This week");
  await expect(weekBadge).toHaveAttribute("data-daily-this-week", "");
  const weekId = await nodeIdOf(weekLi);

  // Today's day note is the leaf, nested under the week (not the container).
  const dayLi = page.locator("li[data-node-id]").filter({
    has: page.locator("[data-daily-today]"),
  });
  await expect(dayLi).toHaveAttribute("data-parent-id", weekId!);
});

test("days sort chronologically ascending under their week (sorted insertion, not append)", async ({
  page,
}) => {
  // Two days in the same Monday-start week: created LATER-first by writing on
  // their date pages, so a passing order proves sorted INSERTION, not head/tail
  // append. A chip opens the date; the first keystroke creates the day.
  const EARLY = "2030-03-05";
  const LATE = "2030-03-07";
  await seedOutline(page, [
    {
      id: "chips",
      parentId: null,
      prevSiblingId: null,
      text: `[[${LATE}]] [[${EARLY}]]`,
    },
  ]);
  await openSeededOutline(page, { anchorId: "chips" });

  const chip = (key: string) =>
    page.locator(`li[data-node-id="chips"] [data-date-link="${key}"]`);

  const writeOn = async (key: string) => {
    await chip(key).click();
    await expect(page).toHaveURL(new RegExp(`/${key}$`));
    await page.locator(`[data-stream-entry="${key}"]`).click();
    await page.keyboard.type("x");
    await expect(
      page.locator(`[data-stream-item="title"][data-section="${key}"]`),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await goHome(page);
  };
  // Create the LATER day first, then the EARLIER day.
  await writeOn(LATE);
  await writeOn(EARLY);

  const earlyLi = page.locator(
    `li[data-node-id]:has([data-daily-date="${EARLY}"])`,
  );
  const lateLi = page.locator(
    `li[data-node-id]:has([data-daily-date="${LATE}"])`,
  );
  await expect(earlyLi).toBeVisible();
  await expect(lateLi).toBeVisible();

  // Both are day-children of the same Calendar-week node.
  const earlyParent = await earlyLi.getAttribute("data-parent-id");
  const lateParent = await lateLi.getAttribute("data-parent-id");
  expect(earlyParent).not.toBeNull();
  expect(earlyParent).toBe(lateParent);
  await expect(
    page.locator(`li[data-node-id="${earlyParent}"] [data-daily-week]`),
  ).toBeVisible();

  // Despite being created SECOND, the earlier date renders FIRST in document
  // order (ascending), i.e. sorted insertion put it above the later one.
  const rowIndex = (key: string) =>
    page.evaluate((k) => {
      const rows = Array.from(document.querySelectorAll("li[data-node-id]"));
      return rows.findIndex((r) => r.querySelector(`[data-daily-date="${k}"]`));
    }, key);
  const earlyIdx = await rowIndex(EARLY);
  const lateIdx = await rowIndex(LATE);
  expect(earlyIdx).toBeGreaterThan(-1);
  expect(lateIdx).toBeGreaterThan(earlyIdx);
});

test("the first daily touch migrates flat pre-hierarchy days under their weeks (one-time, ADR 0052)", async ({
  page,
}) => {
  // A legacy account: every day sits FLAT, directly under the container, with
  // matching daily-index kv rows. Two days in different ISO weeks of one month.
  const A = "2022-05-10"; // 2022-W19
  const B = "2022-05-17"; // 2022-W20
  // today, seeded FLAT but WITH a child so the first daily touch neither
  // creates nor seeds it (present + childful). The migration is then the ONLY
  // structural batch, so the single undo below cleanly reverts it (finding 8).
  const TODAY = todayChain().dayKey;
  await seedOutline(
    page,
    [
      { id: "keep", parentId: null, prevSiblingId: null, text: "Keep" },
      {
        id: "mig-container",
        parentId: null,
        prevSiblingId: "keep",
        text: "Daily",
      },
      {
        id: "mig-a",
        parentId: "mig-container",
        prevSiblingId: null,
        text: "Day A",
      },
      {
        id: "mig-b",
        parentId: "mig-container",
        prevSiblingId: "mig-a",
        text: "Day B",
      },
      {
        id: "mig-today",
        parentId: "mig-container",
        prevSiblingId: "mig-b",
        text: "Today (flat)",
      },
      {
        id: "mig-today-child",
        parentId: "mig-today",
        prevSiblingId: null,
        text: "existing child",
      },
    ],
    {
      kv: {
        "daily-index": [
          {
            key: "container",
            value: { key: "container", nodeId: "mig-container" },
          },
          { key: A, value: { key: A, nodeId: "mig-a" } },
          { key: B, value: { key: B, nodeId: "mig-b" } },
          { key: TODAY, value: { key: TODAY, nodeId: "mig-today" } },
        ],
      },
    },
  );
  await openSeededOutline(page, { anchorId: "mig-container" });
  await expect(rowWithText(page, "Daily")).toBeVisible();

  // Pre-migration: both days are DIRECT children of the container (flat).
  await expect(page.locator('li[data-node-id="mig-a"]')).toHaveAttribute(
    "data-parent-id",
    "mig-container",
  );
  await expect(page.locator('li[data-node-id="mig-b"]')).toHaveAttribute(
    "data-parent-id",
    "mig-container",
  );

  // Touch a daily surface -> the automatic one-time migration runs and toasts.
  await todayButton(page).click();
  await expect(
    page.getByText("Organized your daily notes by week"),
  ).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);

  // Each formerly-flat day now nests under its own week node (a row bearing the
  // Seam-F week badge) -- no longer a direct child of the container.
  for (const id of ["mig-a", "mig-b"]) {
    const li = page.locator(`li[data-node-id="${id}"]`);
    const parent = await li.getAttribute("data-parent-id");
    expect(parent).not.toBeNull();
    expect(parent).not.toBe("mig-container");
    await expect(
      page.locator(`li[data-node-id="${parent}"] [data-daily-week]`),
    ).toBeVisible();
  }

  // One-time contract (finding 8): re-touching a daily surface must NOT
  // re-migrate. Wait for the first toast to clear, re-enter, and assert no
  // second "Organized..." toast fires (today is pre-seeded + childful, so the
  // re-entry creates nothing -- a migration is the only thing that could toast).
  await expect(page.getByText("Organized your daily notes by week")).toBeHidden(
    { timeout: 10_000 },
  );
  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await goHome(page);
  await expect(
    page.getByText("Organized your daily notes by week"),
  ).toBeHidden();

  // The migration is ONE undo point (one capture(), one runStructural batch --
  // ADR 0009/0052): a single Cmd+Z restores every flat day as a direct child of
  // the container. today is pre-seeded, so the migration is the ONLY structural
  // batch on the stack and the re-entry above added none.
  const keepText = page.locator(
    'li[data-node-id="keep"] > .outline-row .node-text',
  );
  await keepText.click();
  await expect(keepText).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  for (const id of ["mig-a", "mig-b"]) {
    await expect(page.locator(`li[data-node-id="${id}"]`)).toHaveAttribute(
      "data-parent-id",
      "mig-container",
      { timeout: 10_000 },
    );
  }
});
