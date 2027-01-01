const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");

const assert = require("node:assert/strict");
const origin = "https://slides.test",
  dist = join(__dirname, "../web");
const engine = { chromium, webkit }[process.argv[2]],
  touch =
    process.argv.includes("--touch") ||
    (engine === webkit && !process.argv.includes("--desktop"));
const name =
  engine.name() +
  (engine === chromium && touch
    ? "-touch"
    : engine === webkit && !touch
      ? "-desktop"
      : "");
const long =
  "Check the forecast twice before leaving the hut and tell the others what changed overnight";
const literal = "John 3:16 · [[2027-01-12]]";
function node(id, text, parentId = null, prevSiblingId = null, extra = {}) {
  return {
    id,
    parentId,
    prevSiblingId,
    text,
    isTask: false,
    completed: false,
    collapsed: false,
    bookmarkedAt: null,
    locked: false,
    mirrorOf: null,
    createdAt: 1,
    updatedAt: 1,
    origin: null,
    kind: null,
    ...extra,
  };
}
// The file order, preorder index and imported key are deliberately different.
const rows = [
  node("camp", "Camp before dusk", "walk"),
  node("n_ab_12", "North ridge ||SECRET||", null, "01"),
  node("01", "**Alpine crossing** ||SECRET||"),
  node("under", "Windproof layer", "pack"),
  node("walk", "Walk the ridge ||SECRET||", "01", "kit"),
  node("kit", "Equipment", "01", null, { collapsed: true }),
  node("pick", "Book the shuttle", "01", "walk", {
    isTask: true,
    completed: true,
  }),
  node("pack", "Pack the rucksack", "kit", null, { collapsed: true }),
  node(
    "route-☁",
    "Map: [[n_ab_12]] · [guide](https://example.org/PRIVATE)",
    "kit",
    "pack",
  ),
  node("nested", "Check `||SECRET||`", "pack", "under", { kind: "numbered" }),
  node("outside", "OUTSIDE", null, "n_ab_12"),
  node("r", "Ridge walk", null, "outside", { collapsed: true }),
  node("forecast", long, "r", null, { kind: "numbered" }),
  node("second", long, "r", "forecast"),
  node("references", literal, "r", "second"),
  node("long", "Extra layers for the pass.\n".repeat(32), "r", "references"),
  node(
    "privacy",
    "Real … · ||SECRET|| · `||SECRET||` · [||SECRET||](https://example.org/PRIVATE)",
    "r",
    "long",
  ),
  node("dense", "||x||".repeat(3276) + " End", "r", "privacy"),
  node("notes", "Trail notes ||SECRET||", null, "r", { collapsed: true }),
  node("east", "==🔴East ***é🌙***== ~pass~ ~~closed~~", "notes"),
  node(
    "west",
    "[[n_ab_12]] · [**guide**](https://example.org/PRIVATE)",
    "notes",
    "east",
  ),
  node("dates", "[x] [[2028-02-29]][[2028-03-01 09:05]] #trips", "east"),
  node(
    "files",
    '`a||**SECRET**||b` [map ||SECRET||.pdf](files/01234567-89ab-cdef-0123-456789abcdef.pdf "42")[[n_lost_1]]',
    "west",
  ),
  node("alias", "fallback", "brief", null, {
    mirrorOf: "plan",
    origin: "Codex",
  }),
  node("path", "Follow the blazes", "plan", null, { origin: "Amp" }),
  node("brief", "Morning briefing", null, "notes", { locked: true }),
  node("plan", "Trail plan ||SECRET||", null, "brief", {
    origin: "cLaUdE Code",
    collapsed: true,
  }),
  node("map", "Print a map", "plan", "path", { origin: "Apple Shortcut" }),
  node("lunch", "Pack lunch", "plan", "map", {
    origin: "PRIVATE client <b> OR from:amp",
  }),
  node("done", "Charge radio", "plan", "lunch", {
    completed: true,
    origin: "Dotflowy CLI",
  }),
];
async function main() {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(4300);
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== origin ||
        !/^\/[\w.-]+$/.test(url.pathname) ||
        route.request().method() !== "GET"
      )
        return route.abort();
      return route.fulfill({ path: join(dist, url.pathname) });
    });
    await context.addInitScript(() => {
      const instantiate = WebAssembly.instantiateStreaming;
      window.calls = [];
      window.decks = [];
      // Hold the next saved-head read after IDB commits, not the transaction.
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const result = get.call(this, key);
        if (window.hold && key[1] === "current") {
          window.hold = false;
          const tx = this.transaction;
          tx.addEventListener("complete", (event) => {
            event.stopImmediatePropagation();
            window.release = () => {
              delete window.release;
              tx.oncomplete();
            };
          });
        }
        return result;
      };
      WebAssembly.instantiateStreaming = async (...args) => {
        const { instance } = await instantiate(...args),
          w = instance.exports;
        return {
          instance: {
            exports: {
              ...w,
              blood_ios_deck(book, root, ...rest) {
                decks.push(root);
                return w.blood_ios_deck(book, root, ...rest);
              },
              blood_ios_slide_runs(...args) {
                return window.rejectCaption
                  ? 0
                  : w.blood_ios_slide_runs(...args);
              },
              blood_ios_slide_nav(
                plan,
                step,
                action,
                occurrence,
                buffer,
                capacity,
              ) {
                if (window.desync) {
                  window.desync = false;
                  // Advance the real plan behind the browser's back. Its old
                  // branch button now submits a stale cursor to Blood.
                  window.moved = w.blood_ios_slide_nav(
                    plan,
                    step,
                    2,
                    0,
                    buffer,
                    capacity,
                  );
                }
                return w.blood_ios_slide_nav(
                  plan,
                  step,
                  action,
                  occurrence,
                  buffer,
                  capacity,
                );
              },
              blood_ios_slide(book, root, index, buffer, capacity) {
                calls.push([root, index, capacity]);
                if (window.skipWrite) return 14;
                return w.blood_ios_slide(book, root, index, buffer, capacity);
              },
            },
          },
        };
      };
    });
    const p = await context.newPage(),
      tree = p.locator("#tree"),
      deck = p.locator("#deck"),
      menu = p.locator("#more");
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const trigger = button("More"),
      item = button("Present this page", menu);
    const more = async (label) => {
      await press(trigger);
      await press(button(label, menu));
    };
    const ready = async (page = p) => {
      await expect(button("More", page)).toBeVisible();
      await expect(page.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      await p.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      assert.deepEqual(
        await p.evaluate(() =>
          [...document.querySelectorAll("dialog[open],#deck section")]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
        [],
      );
      await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    const present = async (capture = false) => {
      if (touch) await press(trigger);
      else await trigger.press("Enter");
      await expect(item).toBeVisible();
      await expect(item).toHaveAccessibleDescription(
        /Includes folded branches$/,
      );
      if (capture) await shot("more");
      if (touch) await press(item);
      else await item.press("Enter");
      await expect(deck).toBeVisible();
    };
    const step = async (n, total, heading, points = []) => {
      const status = deck.getByRole("status");
      await expect(deck.locator("footer span")).toHaveText(`${n} / ${total}`);
      await expect(status).toHaveAttribute("aria-live", "polite");
      await expect(status).toHaveAttribute("aria-atomic", "true");
      await expect(status).toHaveText(
        [`Step ${n} of ${total}`, heading, ...points.slice(-1)].join(". "),
      );
      await expect(deck.locator("h2")).toHaveText(heading);
      await expect(deck.locator("section>div")).toHaveText(points);
      // Include attributes, hidden text, branch names, crumbs and live announcements.
      assert.doesNotMatch(
        await deck.innerHTML(),
        /SECRET|OUTSIDE|PRIVATE|example\.org|n_ab_12|n_lost_1|01234567|fallback|data-(origin|target|label|start|offset)|contenteditable|<iframe|<a |<img/,
      );
      if (touch)
        assert(
          await deck
            .locator("button")
            .evaluateAll((els) =>
              els.every((el) => el.offsetHeight >= 44 && el.offsetWidth >= 44),
            ),
        );
    };
    const forward = deck.locator("footer button").last();
    const action = async (label) => {
      await expect(forward).toHaveAccessibleName(label);
      await expect(forward).toHaveText(label);
    };
    const next = async () =>
      touch ? press(forward) : p.keyboard.press("ArrowRight");
    const branch = (label) => button(`Zoom into ${label}`, deck);
    const enter = async (label) =>
      touch ? press(branch(label)) : branch(label).press("Enter");
    const previous = async () =>
      touch ? press(button("Previous", deck)) : p.keyboard.press("ArrowLeft");
    const exit = async () => {
      if (touch) await press(button("Exit presentation", deck));
      else await p.keyboard.press("Escape");
      await expect(deck).toHaveCount(0);
    };
    const display = button("Presentation settings", deck),
      panel = p.getByRole("dialog", { name: "Presentation settings" });
    const toggle = (name) => panel.getByRole("switch", { name, exact: true });
    const options = ["Mirror counts", "Parent", "Progress"];
    const openDisplay = async () => {
      if (touch) await press(display);
      else await display.press("Enter");
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("switch")).toHaveCount(4);
    };
    const done = async () => {
      await press(button("Done", panel));
      await expect(panel).not.toBeVisible();
    };
    const hiddenDisplay = async () => {
      await expect(deck.locator(".crumb,.places")).toHaveCount(0);
      await expect(deck.locator("footer span")).toBeEmpty();
      await expect(deck.getByRole("status")).toHaveText(
        "Shared itinerary. Read Field notes 🌙 here",
      );
      assert.doesNotMatch(
        await deck.innerHTML(),
        /fallback|data-origin|n_ab_12|Locked archive|Appears in/,
      );
    };
    const state = () =>
      tree.evaluate((el) => [
        location.href,
        history.length,
        el.dataset.root,
        el.dataset.visible,
        ...[...el.querySelectorAll(".line")].map((line) => [
          line.dataset.id,
          line.querySelector(".rowText").textContent,
          line.querySelector(".branch")?.ariaExpanded,
        ]),
      ]);
    await p.goto(origin + "/index.html?pilot&local&expedition");
    await ready();
    assert.deepEqual(
      await p.evaluate(() => [
        matchMedia("(pointer: coarse)").matches,
        devicePixelRatio,
      ]),
      [touch, 2],
    );
    const bullet = button("Present this bullet", menu);
    const lockedRow = tree.locator(".line[data-locked][data-mirror]").last();
    await press(lockedRow.getByRole("textbox").first());
    await press(trigger);
    await expect(bullet).toBeInViewport({ ratio: 1 });
    await shot("bullet-menu");
    await expect(bullet).toBeVisible();
    await expect(item).toHaveCount(0);
    await press(bullet);
    await step(1, 2, "Shared itinerary");
    await next();
    await step(2, 2, "Shared itinerary", ["Read Field notes 🌙 here"]);
    await exit();
    await press(trigger);
    await expect(item).toHaveCount(0);
    await p.keyboard.press("Escape");
    const archive = button("Zoom in: Locked archive");
    await press(archive);
    const locked = await state();
    await present();
    await step(1, 4, "Locked archive");
    await next();
    await step(2, 4, "Locked archive", ["Shared itinerary"]);
    await expect(deck.locator("section>div .places")).toHaveAccessibleName(
      "Appears in 2 places",
    );
    await next();
    await step(3, 4, "Shared itinerary");
    await next();
    await step(4, 4, "Shared itinerary", ["Read Field notes 🌙 here"]);
    await expect(deck.locator("h2 .places")).toHaveAccessibleName(
      "Appears in 2 places",
    );
    await shot("display");
    await openDisplay();
    await expect(toggle("Source icons")).not.toBeChecked();
    for (const label of options) await expect(toggle(label)).toBeChecked();
    assert.equal(
      await panel.evaluate(
        (el) => getComputedStyle(el, "::backdrop").backgroundColor,
      ),
      touch ? "rgba(0, 0, 0, 0.4)" : "rgba(0, 0, 0, 0)",
    );
    await shot("display-settings");
    await p.keyboard.press("ArrowLeft");
    await p.keyboard.press("PageUp");
    if (touch) await press(toggle("Parent"));
    else await toggle("Parent").press("Space");
    await expect(deck.locator(".crumb")).toHaveCount(0);
    await expect(deck.locator(".places")).toBeVisible();
    await press(toggle("Mirror counts"));
    await expect(deck.locator(".places")).toHaveCount(0);
    await expect(deck.locator("footer span")).toHaveText("4 / 4");
    await press(toggle("Progress"));
    await p.keyboard.press("Escape");
    await expect(display).toBeFocused();
    await hiddenDisplay();
    await shot("display-off");
    await exit();
    assert.deepEqual(await state(), locked);
    await expect(button("Undo")).toBeDisabled();
    await p.reload();
    await ready();
    await press(archive);
    await present();
    await next();
    await next();
    await next();
    await hiddenDisplay();
    await p.setViewportSize({ width: 320, height: 568 });
    await openDisplay();
    await shot("display-narrow");
    for (const label of options) {
      await expect(toggle(label)).not.toBeChecked();
      await press(toggle(label));
      await expect(toggle(label)).toBeChecked();
    }
    await done();
    await step(4, 4, "Shared itinerary", ["Read Field notes 🌙 here"]);
    await shot("display-restored");
    await press(deck.locator(".crumb"));
    await step(2, 4, "Locked archive", ["Shared itinerary"]);
    await openDisplay();
    await p.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function () {
        Storage.prototype.setItem = write;
        throw new DOMException("Quota", "QuotaExceededError");
      };
    });
    await press(toggle("Mirror counts"));
    await expect(panel.getByRole("alert")).toContainText(
      "only applies to this presentation",
    );
    await done();
    await expect(deck.locator(".places")).toHaveCount(0);
    await p.setViewportSize(
      touch ? devices["iPhone 14"].viewport : { width: 1128, height: 657 },
    );
    console.log(
      name,
      "mirror badge, display defaults, keyboard isolation, persistence, 320px controls, history passed",
    );
    await exit();
    await press(button("Back"));
    await press(
      tree.getByRole("button", { name: /^Zoom in: Field notes/ }).last(),
    );
    await more("Show completed");
    await ready();
    await present();
    await step(1, 2, "Field notes 🌙");
    await next();
    await step(2, 2, "Field notes 🌙", ["Dust cover"]);
    await expect(deck.locator("h2 .places")).toHaveAccessibleName(
      "Appears in 2 places",
    );
    await exit();
    await more("Show completed");
    await press(button("Back"));
    console.log(
      engine.name(),
      "coarse:",
      touch,
      "Home, locked mirror expansion, source zoom, hidden completion passed",
    );
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      more("Open synthetic JSON…"),
    ]);
    await chooser.setFiles({
      name: "Alpine.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rows)),
    });
    await Promise.all([
      p.waitForURL((url) => url.searchParams.has("copy")),
      press(button("Open as copy")),
    ]);
    await ready();
    const stage = deck.locator("section"),
      points = stage.locator(":scope>div");
    const notes = "Trail notes [spoiler]",
      east = "East é🌙 pass closed",
      west = "North ridge [spoiler] · guide";
    await press(tree.getByRole("button", { name: /^Zoom in: Trail notes/ }));
    await present();
    await next();
    await next();
    await step(3, 8, notes, [east, west]);
    await expect(branch(east)).toHaveAccessibleDescription("Up next");
    const marks = points.first().locator(".mark");
    await expect(marks).toHaveText(["East ", "é🌙"]);
    await expect(marks.last()).toHaveCSS("font-weight", "700");
    await expect(marks.last()).toHaveCSS("font-style", "italic");
    assert.deepEqual(
      await marks.evaluateAll((els) =>
        els.map((el) => getComputedStyle(el).backgroundColor),
      ),
      ["rgb(252, 210, 206)", "rgb(252, 210, 206)"],
    );
    await expect(points.getByText("pass", { exact: true })).toHaveCSS(
      "text-decoration-line",
      "underline",
    );
    await expect(points.getByText("closed", { exact: true })).toHaveCSS(
      "text-decoration-line",
      "line-through",
    );
    await expect(points.getByText("guide", { exact: true })).toHaveCSS(
      "font-weight",
      "700",
    );
    await expect(points.locator(".mention")).toHaveCSS("font-style", "normal");
    await shot("rich-siblings");
    // The second chevron has no “Up next” label; the full title fits beside it.
    const mention = await points.locator(".mention").boundingBox(),
      guide = await points.getByText("guide", { exact: true }).boundingBox();
    assert(
      guide.y < mention.y + mention.height,
      "Guide wrapped below the mention",
    );
    await enter(west);
    await next();
    const safe = "a[spoiler]b File · map [spoiler].pdf Missing link";
    await step(8, 8, west, [safe]);
    await action("Return");
    await expect(stage.locator(".crumb")).toHaveAccessibleName("‹ " + notes);
    await expect(points.locator(".code")).toHaveText("a[spoiler]b");
    if (!touch) {
      const ink = await forward.evaluate((el) => getComputedStyle(el).color);
      await forward.hover();
      await shot("return-hover");
      await expect(forward).toHaveCSS("color", ink);
      await p.mouse.move(0, 0);
    }
    await expect(points.locator(".missing")).toHaveText("Missing link");
    await expect(points.locator(".missing")).toHaveCSS(
      "text-decoration-line",
      "line-through",
    );
    await expect(stage.locator("h2 .mention")).toHaveCSS(
      "text-decoration-line",
      "none",
    );
    await expect(points.locator(".attachment")).toHaveText(
      "File · map [spoiler].pdf",
    );
    await expect(
      points.locator("button,[href],[role=link],[role=button],[tabindex]"),
    ).toHaveCount(0);
    await shot("rich-private");
    // Round-trip the native selection, not textContent or a mocked copy event.
    const checkCopy = async (expected) => {
      await stage.evaluate((el) => {
        const range = document.createRange();
        range.setStartBefore(el.querySelector("h2"));
        range.setEndAfter(el.lastChild);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
      await p.keyboard.press("ControlOrMeta+c");
      await deck.evaluate((el) => {
        const field = document.createElement("textarea");
        el.append(field);
        field.focus();
      });
      await p.keyboard.press("ControlOrMeta+v");
      // The macOS pasteboard composes "e" + U+0301 on the way through.
      assert.equal(
        (await deck.locator("textarea").inputValue())
          .replace(/\s+/g, " ")
          .trim()
          .normalize("NFC"),
        expected.normalize("NFC"),
      );
      await deck.locator("textarea").evaluate((el) => el.remove());
    };
    await checkCopy(west + " " + safe);
    await press(forward);
    await step(3, 8, notes, [east, west]);
    await enter(east);
    await next();
    const dates = "☑ Feb 29, 2028 Mar 1, 2028 09:05 #trips";
    await step(5, 8, east, [dates]);
    assert.equal(await points.textContent(), dates);
    const times = points.locator("time");
    await expect(times).toHaveText(["Feb 29, 2028", "Mar 1, 2028 09:05"]);
    await expect(times.last()).toHaveCSS("text-decoration-line", "none");
    await expect(times.first()).toHaveCSS("font-style", "normal");
    await expect(points.locator(".tag")).toHaveText("#trips");
    await shot("rich-dates");
    const [first, second] = await times.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().toJSON()),
    );
    assert(
      second.left > first.right || second.top > first.bottom,
      "Date chips touch",
    );
    await checkCopy(east + " " + dates);
    await exit();
    await present();
    await p.evaluate(() => (window.rejectCaption = true));
    await next();
    await expect(stage).toContainText("Presentation stopped");
    await expect(deck.getByRole("status")).toBeEmpty();
    assert.doesNotMatch(await deck.innerHTML(), /SECRET|East|Trail notes/);
    await exit();
    await p.evaluate(() => (window.rejectCaption = false));
    await press(button("Back"));
    console.log(
      name,
      "nested styles, sibling detour, private links, native copy, adjacent dates and refusal passed",
    );
    const alias = tree.locator(".line[data-mirror]"),
      aliasText = alias.locator(":scope>.rowText");
    const plan = "Trail plan [spoiler]",
      checklist = [
        "Follow the blazes",
        "Print a map",
        "Pack lunch",
        "Charge radio",
      ];
    const icons = toggle("Source icons"),
      glyphs = deck.locator(".creator");
    const checkMasks = async (keys) => {
      assert.deepEqual(
        await glyphs.evaluateAll(async (els) => {
          const { icons } = await import("./creators.js");
          return els.map((el) =>
            Object.keys(icons).find((key) =>
              getComputedStyle(el, "::before").maskImage.includes(
                icons[key].image,
              ),
            ),
          );
        }),
        keys,
      );
      await expect(
        deck.locator("button.creator,.creator[tabindex],.lockBadge"),
      ).toHaveCount(0);
      assert.doesNotMatch(
        await deck.innerHTML(),
        /from:|PRIVATE|SECRET|Codex|fallback|data-origin|data-target|Locked/,
      );
    };
    await press(button("Zoom in: Morning briefing"));
    await press(aliasText);
    const view = await state(),
      physical = Number(await alias.getAttribute("data-id"));
    await press(trigger);
    await expect(item).toBeVisible();
    await expect(bullet).toBeVisible();
    await shot("present-targets");
    for (const [command, target] of [
      [item, "Morning briefing"],
      [bullet, "Trail plan ••••"],
    ]) {
      await expect(command.getByText(target, { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(
        command.getByText("Includes folded branches", { exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await expect(command).toHaveAccessibleDescription(
        target + " Includes folded branches",
      );
      assert.doesNotMatch(await command.innerHTML(), /SECRET|fallback/);
    }
    const common = [
      "Copy as Markdown",
      "Collapse all",
      "Expand all",
      item,
      bullet,
      "Plugins",
      "Show completed",
    ];
    const boxes = [];
    for (const action of common) {
      const row = require("effect/Predicate").isString(action)
        ? button(action, menu)
        : action;
      await expect(row).toBeInViewport({ ratio: 1 });
      boxes.push(await row.boundingBox());
    }
    const gap = (i) => boxes[i].y - boxes[i - 1].y - boxes[i - 1].height;
    assert(
      gap(3) >= 12 && gap(4) >= 0 && gap(4) < 6 && gap(5) >= 12,
      "Presentation actions should be grouped between folds and settings",
    );
    await press(item);
    await step(1, 7, "Morning briefing");
    await exit();
    await p.evaluate(() =>
      localStorage.setItem("dotflowy:pilot:presentation:origins", "invalid"),
    );
    await press(aliasText);
    if (touch) await press(trigger);
    else await aliasText.press("Control+Shift+Period");
    await expect(bullet).toBeVisible();
    await expect(item).toHaveCount(touch ? 1 : 0);
    if (!touch) await bullet.scrollIntoViewIfNeeded();
    await expect(
      bullet.getByText("Includes folded branches", { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await shot("bullet-actions");
    await bullet.dispatchEvent("click");
    await expect(menu).toBeVisible();
    if (touch) await press(bullet);
    else await bullet.press("Enter");
    await step(1, 5, plan);
    assert.equal(await p.evaluate(() => decks.at(-1)), physical);
    for (let i = 0; i < 4; i++) await next();
    await step(5, 5, plan, checklist);
    assert.doesNotMatch(
      await deck.innerHTML(),
      /creator|Claude|Shortcut|Amp|CLI|from:|Codex/,
    );
    await shot("icons-off");
    await openDisplay();
    await expect(icons).not.toBeChecked();
    await press(icons);
    await shot("icons-settings");
    await done();
    await step(5, 5, plan, checklist);
    await checkMasks([
      "from:claude-code",
      "from:amp",
      "from:shortcut",
      "from:dotflowy-cli",
    ]);
    await expect(glyphs.first()).toHaveAccessibleName("Created by Claude Code");
    await expect(glyphs.nth(2)).toHaveAccessibleName(
      "Sent from Apple Shortcut",
    );
    await shot("icons-on");
    await checkCopy([plan, ...checklist].join(" "));
    await exit();
    assert.deepEqual(await state(), view);
    await expect(button("Undo")).toBeDisabled();
    await press(button("Back"));
    await press(trigger);
    await press(menu.getByRole("radio", { name: "Sparkles" }));
    await press(button("Close", menu));
    await p.reload();
    await ready();
    await more("Show completed");
    await press(aliasText);
    await more("Present this bullet");
    await step(1, 4, plan);
    for (let i = 0; i < 3; i++) await next();
    await step(4, 4, plan, checklist.slice(0, 3));
    await checkMasks(["generic", "generic", "from:shortcut"]);
    await shot("icons-sparkles");
    await openDisplay();
    await expect(icons).toBeChecked();
    await press(icons);
    await done();
    await checkMasks([]);
    await exit();
    await more("Show completed");
    console.log(
      name,
      "page vs bullet, physical root",
      physical,
      "hidden completion, read-only logos, Sparkles, private origins, copy and persistence passed",
    );
    await press(button("Show mirror children", alias));
    const inline = alias.locator("[data-preview-key]").first();
    await press(inline);
    await more("Present this bullet");
    await step(1, 1, "Follow the blazes");
    await exit();
    await press(button("Hide mirror children", alias));
    // A mirror and its source both match, and a child matches under the
    // source only. Re-rooting the query at the source would leak that child.
    await press(button("Find"));
    const filter = p.locator("#find");
    await filter.getByRole("combobox").fill('"Trail plan" OR blazes');
    await press(button("Show in outline", filter));
    await expect(tree).toHaveAttribute("data-filtered", "");
    await press(aliasText);
    const filtered = await state();
    await shot("bullet-filter");
    if (touch) await press(trigger);
    else await aliasText.click({ button: "right" });
    await press(bullet);
    await step(1, 1, plan);
    await action("Finish");
    await shot("bullet-filtered");
    assert.equal(await p.evaluate(() => decks.at(-1)), physical);
    await exit();
    assert.deepEqual(await state(), filtered);
    const original = tree
      .locator(".line:not([data-mirror])>.rowText")
      .filter({ hasText: "Trail plan" });
    await press(original);
    await more("Present this bullet");
    await step(1, 2, plan);
    await next();
    await step(2, 2, plan, ["Follow the blazes"]);
    await shot("bullet-source");
    await exit();
    await press(button("Clear outline filter"));
    await expect(button("Undo")).toBeDisabled();
    const dust = tree.getByRole("textbox").filter({ hasText: "OUTSIDE" });
    await dust.fill("Spare batteries");
    await ready();
    const spare = tree
      .getByRole("textbox")
      .filter({ hasText: "Spare batteries" });
    await p.evaluate(() => (decks.length = 0));
    for (const stale of ["reopen", "selection"]) {
      await press(aliasText);
      await press(trigger);
      await p.evaluate(() => (window.hold = true));
      await press(bullet);
      await p.waitForFunction(() => !!window.release);
      if (stale === "reopen") {
        await p.keyboard.press("Escape");
        await press(spare);
        await press(trigger);
      } else await alias.evaluate((el) => (el.ariaCurrent = "false"));
      await p.evaluate(() => window.release());
      if (stale === "reopen") {
        await expect(menu).toBeVisible();
        await p.keyboard.press("Escape");
      } else {
        await expect(menu).not.toBeVisible();
        await alias.evaluate((el) => (el.ariaCurrent = "true"));
      }
      assert.deepEqual(await p.evaluate(() => decks), []);
      await expect(deck).toHaveCount(0);
    }
    await press(spare);
    await more("Present this bullet");
    await step(1, 1, "Spare batteries");
    await exit();
    await press(button("Undo"));
    await expect(dust).toBeVisible();
    await expect(button("Redo")).toBeEnabled();
    await press(aliasText);
    await more("Present this bullet");
    await step(1, 5, plan);
    await exit();
    await expect(button("Redo")).toBeEnabled();
    await p.reload();
    await ready();
    console.log(
      name,
      "inline child, filtered mirror 1 step vs source 2, stale selection, dismissal and Undo/Redo passed",
    );
    await press(button("Zoom in: Ridge walk"));
    await present();
    const slide = async (n) =>
      expect(deck.locator("footer span").first()).toHaveText(`${n} / 7`);
    await next();
    await next();
    await slide(3);
    await shot("wrapped");
    const lines = await points.evaluateAll((els) =>
      els.map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const rows = new Map();
        for (const r of range.getClientRects())
          if (r.width > 0)
            rows.set(r.y, Math.min(rows.get(r.y) ?? Infinity, Math.round(r.x)));
        return [...rows.values()];
      }),
    );
    console.log(name, "number and bullet line starts", JSON.stringify(lines));
    await expect(points.first()).toHaveAttribute("data-ordinal", "1.");
    assert(lines.every((group) => group.length > 1));
    assert.equal(new Set(lines.flat()).size, 1);
    await next();
    await slide(4);
    await expect(stage.locator("time")).toHaveCount(1);
    await exit();
    await more("Plugins");
    const settings = p.locator("#plugins");
    for (const name of ["Daily notes", "Bible references"]) {
      const toggle = settings.getByRole("switch", { name });
      await expect(toggle).toBeChecked();
      await press(toggle);
      await expect(toggle).not.toBeChecked();
    }
    await press(button("Done", settings));
    await press(tree.getByRole("textbox").filter({ hasText: "John 3:16" }));
    await more("Present this bullet");
    await step(1, 1, literal);
    await expect(stage.locator("time")).toHaveCount(0);
    await exit();
    await present();
    const session =
      engine === chromium && touch ? await context.newCDPSession(p) : null;
    // WebKit automation only exposes tap. Exercise its DOM gesture guards
    // directly as well as a real CDP finger drag in touch Chromium.
    const drag = async (dx, dy = 0, mode = "") => {
      if (session && !mode) {
        const x = dx < 0 ? 295 : 80,
          y = 320;
        const finger = (type, t) =>
          session.send("Input.dispatchTouchEvent", {
            type,
            touchPoints:
              type === "touchEnd" ? [] : [{ x: x + dx * t, y: y + dy * t }],
          });
        await finger("touchStart", 0);
        for (let i = 1; i <= 8; i++) await finger("touchMove", i / 8);
        // A deliberate drag, not a fling that consumes the next tap.
        await p.waitForTimeout(125);
        await finger("touchEnd", 1);
      } else
        await stage.evaluate(
          (el, { dx, dy, mode }) => {
            const start = { clientX: 200, clientY: 300, identifier: 0 },
              end = {
                clientX: 200 + dx,
                clientY: 300 + dy,
                identifier: mode === "other" ? 1 : 0,
              };
            function dispatch(type, touches, changedTouches) {
              const e = new Event(type, { bubbles: true, cancelable: true });
              Object.assign(e, { touches, changedTouches });
              el.dispatchEvent(e);
            }
            dispatch("touchstart", [start], [start]);
            if (mode === "cancel") dispatch("touchcancel", [], [start]);
            if (mode === "pinch")
              dispatch(
                "touchstart",
                [start, { ...start, identifier: 1 }],
                [start],
              );
            if (mode === "scroll") el.scrollTop -= 40;
            dispatch("touchend", [], [end]);
          },
          { dx, dy, mode },
        );
    };
    await drag(180);
    await slide(1);
    await drag(-180);
    await slide(2);
    await drag(-50, 0, "threshold");
    await drag(-90, 60, "threshold");
    await drag(-100, 120);
    await slide(2);
    for (const mode of ["pinch", "other", "cancel"]) {
      await drag(-150, 0, mode);
      await slide(2);
    }
    await points.first().evaluate((el) => getSelection().selectAllChildren(el));
    await drag(-150, 0, "selection");
    await slide(2);
    await p.evaluate(() => getSelection().removeAllRanges());
    await drag(150);
    await slide(1);
    await drag(-150);
    await drag(-150);
    await drag(-150);
    await slide(4);
    await expect(stage.locator("time")).toHaveCount(0);
    await expect(points.last()).toHaveText(literal);
    await shot("off");
    await next();
    await slide(5);
    await shot("tall");
    const offset = await points
      .last()
      .evaluate(
        (el) =>
          el.getBoundingClientRect().top -
          el.parentElement.getBoundingClientRect().top,
      );
    assert(
      offset >= -1 && offset < 50,
      `Opening line is ${offset}px from slide top`,
    );
    await stage.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const prior = await stage.evaluate((el) => el.scrollTop);
    assert(prior > 100);
    if (session) await drag(-10, 170);
    else await drag(-10, 170, "scroll");
    await expect
      .poll(() => stage.evaluate((el) => el.scrollTop))
      .toBeLessThan(prior);
    await slide(5);
    console.log(
      name,
      "vertical scroll",
      prior,
      "to",
      await stage.evaluate((el) => el.scrollTop),
    );
    await stage.evaluate((el) => (el.scrollTop = 100));
    await drag(-140, 0, "scroll");
    await slide(5);
    const position = await stage.evaluate((el) => el.scrollTop);
    assert(position > 0);
    await openDisplay();
    await press(toggle("Progress"));
    await done();
    assert.equal(await stage.evaluate((el) => el.scrollTop), position);
    await openDisplay();
    await press(toggle("Progress"));
    await done();
    await slide(5);
    await next();
    await slide(6);
    await expect(points.last()).toHaveText(
      "Real … · [spoiler] · [spoiler] · [spoiler]",
    );
    await expect(deck.getByRole("status")).toHaveText(
      "Step 6 of 7. Ridge walk. Real … · [spoiler] · [spoiler] · [spoiler]",
    );
    console.log(
      name,
      "accessible status:",
      await deck.getByRole("status").ariaSnapshot(),
    );
    assert.doesNotMatch(await deck.innerHTML(), /SECRET|PRIVATE/);
    await shot("spoilers");
    await next();
    await slide(7);
    assert.equal(
      await points.last().textContent(),
      "[spoiler]".repeat(3276) + " End",
    );
    await expect(deck.getByRole("status")).toHaveText(
      "Step 7 of 7. Ridge walk. Long note",
    );
    await drag(-150);
    await slide(7);
    await previous();
    await slide(6);
    await exit();
    await press(button("Back"));
    console.log(
      name,
      session
        ? "CDP touch drag and native scroll"
        : "DOM touch and scroll guards",
      "boundaries, cancellation, plugins off and max-size redaction passed",
    );
    const zoom = tree.getByRole("button", {
      name: /^Zoom in: Alpine crossing/,
    });
    await press(zoom);
    const before = await state();
    assert.equal(before[3], "5");
    await p.evaluate(() => (calls.length = decks.length = 0));
    await present(true);
    const head = "Alpine crossing [spoiler]",
      walk = "Walk the ridge [spoiler]",
      overview = ["Equipment", walk, "☑ Book the shuttle"];
    const gear = ["Pack the rucksack", "Map: North ridge [spoiler] · guide"];
    await step(1, 14, head);
    await action("Next");
    await expect(button("Previous", deck)).toBeDisabled();
    await shot("title");
    assert.equal(await p.evaluate(() => calls[0][0]), 1);
    await next();
    await step(2, 14, head, overview.slice(0, 1));
    await previous();
    await step(1, 14, head);
    await p.keyboard.press("PageDown");
    await step(2, 14, head, overview.slice(0, 1));
    await p.keyboard.press("PageUp");
    await step(1, 14, head);
    // A nested detour before either overview is complete. Neither Return
    // should expose the next sibling, even after a settings repaint.
    await next();
    await expect(branch(walk)).toHaveCount(0);
    await action("Next");
    await enter("Equipment");
    await step(5, 14, "Equipment");
    await previous();
    await step(2, 14, head, ["Equipment"]);
    await enter("Equipment");
    await next();
    await step(6, 14, "Equipment", gear.slice(0, 1));
    await enter("Pack the rucksack");
    await step(8, 14, "Pack the rucksack");
    await next();
    await next();
    await step(10, 14, "Pack the rucksack", [
      "Windproof layer",
      "Check [spoiler]",
    ]);
    await action("Return");
    await openDisplay();
    await press(toggle("Parent"));
    await done();
    await expect(deck.locator(".crumb")).toHaveCount(0);
    await action("Return");
    await shot("detour");
    await next();
    await step(6, 14, "Equipment", gear.slice(0, 1));
    await openDisplay();
    await press(toggle("Parent"));
    await done();
    await next();
    await next();
    await next();
    await next();
    await action("Zoom out");
    await next();
    await step(11, 14, "Equipment", gear);
    await action("Return");
    await next();
    await step(2, 14, head, ["Equipment"]);
    await next();
    await next();
    await step(4, 14, head, overview);
    await action("Zoom in");
    await expect(points.getByRole("button")).toHaveCount(2);
    await expect(branch("Equipment")).toHaveAccessibleDescription("Up next");
    await expect(branch(walk)).toHaveAccessibleDescription("");
    await shot("overview");
    // Jump to the final branch out of order. Advancing at the absolute
    // end now returns instead of closing the presentation.
    await press(points.nth(1));
    await next();
    await step(14, 14, walk, ["Camp before dusk"]);
    await action("Return");
    await drag(-150);
    await step(4, 14, head, overview);
    await action("Zoom in");
    await next();
    await step(5, 14, "Equipment");
    await next();
    await next();
    await step(7, 14, "Equipment", gear);
    await shot("folded");
    await next();
    await step(8, 14, "Pack the rucksack");
    await next();
    await next();
    await step(10, 14, "Pack the rucksack", [
      "Windproof layer",
      "Check [spoiler]",
    ]);
    await shot("nested");
    await press(deck.locator(".crumb"));
    await step(7, 14, "Equipment", gear);
    for (let i = 0; i < 4; i++) await next();
    await step(11, 14, "Equipment", gear);
    await next();
    await step(12, 14, head, overview);
    await expect(branch(walk)).toHaveAccessibleDescription("Up next");
    // Revisiting an earlier sibling must return to this overview, not its
    // identical-looking first appearance on step 4.
    await enter("Equipment");
    await step(5, 14, "Equipment");
    await press(deck.locator(".crumb"));
    await step(12, 14, head, overview);
    await next();
    await step(13, 14, walk);
    await next();
    await step(14, 14, walk, ["Camp before dusk"]);
    await action("Finish");
    await p.keyboard.press("ArrowRight");
    await step(14, 14, walk, ["Camp before dusk"]);
    await shot("finish");
    await press(button("Finish", deck));
    await expect(deck).toHaveCount(0);
    assert.deepEqual(await p.evaluate(() => decks), [Number(before[2])]);
    assert.deepEqual(await state(), before);
    await expect(button("Undo")).toBeDisabled();
    await present();
    await step(1, 14, head);
    await exit();
    console.log(
      name,
      "nested detours, exact return, previous and parent, end-of-deck swipe, redaction, exit and unchanged folds/history passed",
    );
    await press(button("Find"));
    const finder = p.locator("#find");
    await finder.getByRole("combobox").fill("windproof");
    await press(button("Show in outline", finder));
    await expect(tree).toHaveAttribute("data-filtered", "");
    await present();
    await step(1, 7, head);
    await next();
    await step(2, 7, head, ["Equipment"]);
    await next();
    await next();
    await next();
    await next();
    await step(6, 7, "Pack the rucksack", ["Windproof layer"]);
    await exit();
    await press(button("Clear outline filter"));
    await more("Scribble");
    await press(trigger);
    await expect(item).toHaveCount(0);
    await expect(bullet).toHaveCount(0);
    await press(menu.getByRole("button", { name: /^Scribble/, pressed: true }));
    const other = await context.newPage();
    await other.goto(p.url());
    await ready(other);
    // Drive touch input only in the foreground tab. Background Chromium
    // throttles the frames Playwright needs to hit-test a tap.
    await p.bringToFront();
    await press(trigger);
    await expect(item).toBeVisible();
    await other.evaluate(() =>
      localStorage.setItem("dotflowy:pilot:scribble", "true"),
    );
    await expect(item).toBeHidden();
    await p.keyboard.press("Escape");
    await other.evaluate(() =>
      localStorage.removeItem("dotflowy:pilot:scribble"),
    );
    await expect(p.locator("html")).not.toHaveClass(/scribble/);
    await present();
    await next();
    await openDisplay();
    await other.evaluate(() =>
      localStorage.setItem("dotflowy:pilot:scribble", "true"),
    );
    await expect(panel).not.toBeVisible();
    await expect(display).toBeDisabled();
    await expect(deck).toContainText("Presentation stopped");
    await expect(deck.getByRole("status")).toBeEmpty();
    await drag(-150, 0, "stopped");
    assert.doesNotMatch(await deck.innerHTML(), /Alpine|Equipment/);
    await shot("scribble");
    await exit();
    await other.evaluate(() =>
      localStorage.removeItem("dotflowy:pilot:scribble"),
    );
    await expect(p.locator("html")).not.toHaveClass(/scribble/);
    await present();
    await p.evaluate(() => (window.skipWrite = true));
    await next();
    await expect(deck).toContainText("Presentation stopped");
    await exit();
    await p.evaluate(() => (window.skipWrite = false));
    await present();
    await next();
    await p.evaluate(() => (window.desync = true));
    await enter("Equipment");
    assert.equal(await p.evaluate(() => window.moved), 1);
    await expect(stage).toContainText("Presentation stopped");
    await expect(forward).toBeDisabled();
    await expect(deck.getByRole("status")).toBeEmpty();
    assert.doesNotMatch(await deck.innerHTML(), /Alpine|Equipment|ridge/);
    await exit();
    await present();
    await step(1, 14, head);
    await other.bringToFront();
    await other
      .locator("#tree")
      .getByRole("textbox")
      .filter({ hasText: "Equipment" })
      .fill("Newer title");
    await ready(other);
    await p.bringToFront();
    await next();
    await step(2, 14, head, ["Equipment"]);
    await exit();
    await press(tree.getByRole("textbox").filter({ hasText: "Equipment" }));
    await more("Present this bullet");
    await expect(p.locator("#captureToast")).toContainText(
      "Reload before presenting",
    );
    await expect(deck).toHaveCount(0);
    await more("Present this page");
    await expect(deck).toHaveCount(0);
    await expect(p.locator("#captureToast")).toContainText(
      "Reload before presenting",
    );
    await other.close();
    await p.reload();
    await ready();
    await press(zoom);
    await present();
    await next();
    await step(2, 14, head, ["Newer title"]);
    await exit();
    console.log(
      name,
      "filter, Scribble on open and mid-session, short write, stale cursor, cross-tab stale refusal and reload passed",
    );
    await p.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await press(button("Zoom in: Camp before dusk"));
    await present();
    await step(1, 1, "Camp before dusk");
    await shot("leaf");
    await exit();
    await press(button("Back"));
    await present();
    await p.setViewportSize({ width: 466, height: 288 });
    for (let i = 0; i < 3; i++) await next();
    await expect(points.last()).toBeInViewport({ ratio: 0.95 });
    await next();
    await press(deck.locator(".crumb"));
    await expect(branch("Newer title")).toBeInViewport({ ratio: 0.95 });
    await shot("upcoming-short");
    await expect(stage.locator("h2")).toBeInViewport({ ratio: 1 });
    await expect(points.last()).toBeInViewport({ ratio: 1 });
    for (let i = 0; i < 6; i++) await next();
    await step(10, 14, "Pack the rucksack", [
      "Windproof layer",
      "Check [spoiler]",
    ]);
    await expect(button("Exit presentation")).toBeInViewport({ ratio: 1 });
    await expect(button("Zoom out", deck)).toBeInViewport({ ratio: 1 });
    await openDisplay();
    await expect(button("Done", panel)).toBeInViewport({ ratio: 1 });
    await press(toggle("Progress"));
    await press(toggle("Progress"));
    await shot("display-short");
    await done();
    await expect(deck.locator(".crumb")).toBeInViewport({ ratio: 1 });
    await expect(deck.locator("section>div").last()).toBeInViewport({
      ratio: 0.95,
    });
    await shot("short");
    await exit();
    await p.setViewportSize(
      touch ? devices["iPhone 14"].viewport : { width: 1128, height: 657 },
    );
    await p.goto(origin + "/index.html?pilot&local");
    await ready();
    await more("Present this page");
    await expect(display).toHaveCount(0);
    await expect(deck).toBeVisible();
    await press(button("App icons", deck));
    await next();
    await expect(deck.locator("section>div")).toHaveCount(1);
    await expect(points.getByRole("button")).toHaveCount(0);
    await expect(button("Next", deck)).toHaveText("→");
    await exit();
    assert.deepEqual(errors, []);
    console.log(engine.name(), "original pilot and zero page errors passed");
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
