// node folds.cjs [--capture] [chromium|webkit]. Private dist, no server.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const origin = "https://folds.test",
  dist = join(__dirname, "../web");
const collapse = "Collapse all",
  expand = "Expand all";

function observe() {
  const instantiate = WebAssembly.instantiateStreaming;
  const calls = (window.calls = []);
  WebAssembly.instantiateStreaming = async (...args) => {
    const result = await instantiate(...args),
      w = result.instance.exports;
    if (!w.blood_ios_fold_view)
      throw Error("Install the fold-enabled editor.wasm in dist first.");
    function fold(book, root, collapsed) {
      const result = window.refuse
        ? 0
        : w.blood_ios_fold_view(book, root, collapsed);
      calls.push([root, collapsed, result]);
      return result;
    }
    return { instance: { exports: { ...w, blood_ios_fold_view: fold } } };
  };
}

async function run(engine) {
  const name = engine.name(),
    touch = engine === webkit;
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(5000);
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.addInitScript(observe);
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
    const p = await context.newPage();
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    // macOS WebKit skips buttons on Tab unless full keyboard access is on.
    const tabKey =
      engine === webkit && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const go = (name, scope) => press(button(name, scope));
    const tree = p.locator("#tree"),
      toast = p.locator("#captureToast");
    const trigger = button("More"),
      menu = p.getByRole("dialog", { name: "More", exact: true });
    const ready = async (page = p) => {
      await expect(button("More", page)).toBeVisible();
      await expect(page.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const open = async (params) => {
      await p.goto(origin + "/index.html?pilot&local" + params);
      await ready();
    };
    const more = async (label) => {
      await press(trigger);
      await go(label, menu);
      await expect(menu).toBeHidden();
    };
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      assert.deepEqual(
        await p.evaluate(() =>
          [
            ...document.querySelectorAll(
              "dialog[open],main,#captureToast:not([hidden])",
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
        [],
      );
      if (process.argv.includes("--capture"))
        await p.screenshot({
          caret: "initial",
          path: join(__dirname, `${name}-${tag}.png`),
        });
    };
    const selection = () =>
      p.evaluate(() => [
        String(getSelection()),
        getSelection().anchorOffset,
        getSelection().focusOffset,
      ]);
    const select = async (field) => {
      await press(field);
      await field.evaluate((el) => {
        const text = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode();
        getSelection().setBaseAndExtent(text, 4, text, 1);
      });
      return selection();
    };
    const selected = async (field, range) => {
      await expect(field).toBeFocused();
      assert.deepEqual(await selection(), range);
    };
    const calls = () => p.evaluate(() => window.calls);
    const visible = (n) =>
      expect(tree).toHaveAttribute("data-visible", String(n));
    const fold = async (label, result, keyboard = false) => {
      const before = await calls(),
        root = await tree.getAttribute("data-root"),
        url = p.url();
      if (keyboard) {
        await trigger.press("Enter");
        const item = button(label, menu);
        const count = await menu.getByRole("button").count();
        for (
          let i = 0;
          i < count &&
          !(await item.evaluate((el) => el === document.activeElement));
          i++
        )
          await p.keyboard.press(tabKey);
        await expect(item).toBeFocused();
        await p.keyboard.press("Space");
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
      } else await more(label);
      await ready();
      assert.deepEqual(await calls(), [
        ...before,
        [+root, label === collapse, result],
      ]);
      await expect(tree).toHaveAttribute("data-root", root);
      assert.equal(p.url(), url);
    };

    await open("&expedition");
    assert.equal(
      await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
      touch,
    );
    await press(trigger);
    const copy = button("Copy as Markdown", menu);
    assert.deepEqual(
      await copy.evaluate((el) => [
        el.nextElementSibling.ariaLabel,
        el.nextElementSibling.nextElementSibling.ariaLabel,
      ]),
      [collapse, expand],
    );
    for (const label of [collapse, expand]) {
      const item = button(label, menu);
      await expect(item).toBeInViewport({ ratio: 1 });
      await expect(item).toHaveAccessibleDescription("Entire outline");
      assert((await item.boundingBox()).height >= (touch ? 44 : 36));
    }
    await shot("more");
    await p.keyboard.press("Escape");
    await fold(collapse, 5, true);
    await visible(9);
    await expect(button("Undo")).toBeDisabled();
    await shot("collapsed");
    await fold(collapse, 1);
    await expect(toast).toContainText("Already collapsed");
    await p.reload();
    await ready();
    await visible(9);
    await fold(expand, 5);
    await visible(14);
    await shot("expanded");
    await more("Show completed");
    await visible(13);
    const dust = tree.getByRole("textbox", {
      name: "Edit source 3",
      exact: true,
    });
    await dust.fill("Lens cloth 🌙");
    const range = await select(dust);
    await fold(collapse, 5);
    await expect(dust).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await fold(expand, 5);
    await selected(dust, range);
    await visible(13);
    await go("Undo");
    await expect(dust).toHaveText("Dust cover");
    await fold(collapse, 5);
    await fold(expand, 5);
    await go("Redo");
    await expect(dust).toHaveText("Lens cloth 🌙");
    await press(dust);
    await dust.dispatchEvent("compositionstart");
    await press(trigger);
    await expect(menu).toBeHidden();
    await dust.dispatchEvent("compositionend");
    const before = await calls();
    await go("Find");
    const find = p.getByRole("dialog", { name: "Find", exact: true });
    await find.getByRole("combobox").fill("lens");
    await go("Show in outline", find);
    await more(collapse);
    await expect(toast).toContainText("Clear the outline filter");
    await expect(tree).toHaveAttribute("data-filtered", "");
    await shot("filtered");
    await go("Clear outline filter");
    await go("Today's daily note");
    await expect(p.locator("#emptyDay")).toBeVisible();
    await more(expand);
    await expect(toast).toContainText("No bullets on this date");
    await go("Back");
    assert.deepEqual(await calls(), before);
    console.log(
      name,
      "Home, reload, keyboard, hidden selection, Undo/Redo, IME, completed and search filters, empty date passed",
    );

    // The projected second child changes slots when its older sibling folds.
    const seed = JSON.parse(
      readFileSync(join(dist, "Expedition.dfo")).subarray(8),
    ).find((row) => row.parentId === "10");
    const node = (id, text, parentId = null, prevSiblingId = null) => ({
      ...seed,
      id,
      text,
      parentId,
      prevSiblingId,
    });
    const rows = [
      node("sky", "Night sky"),
      node("scope", "Telescope", "sky"),
      node("lens", "Clean the lens", "scope"),
      node("cloth", "Find the cloth", "lens"),
      node("star", "Star chart", "sky", "scope"),
      { ...node("alias", "Mirror fallback", null, "sky"), mirrorOf: "sky" },
      node("trip", "Packing list", null, "alias"),
      node("tent", "Tent", "trip"),
    ];
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      more("Open synthetic JSON…"),
    ]);
    await chooser.setFiles({
      name: "Observatory.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rows)),
    });
    await Promise.all([p.waitForURL(/copy=/), go("Open as copy")]);
    await ready();
    await go("Show mirror children");
    const projection = tree.getByRole("group", { name: "Mirror children" });
    const chart = projection
      .getByRole("textbox")
      .filter({ hasText: "Star chart" });
    const mirrorSelection = await select(chart);
    await fold(collapse, 5);
    await selected(chart, mirrorSelection);
    await expect(projection.getByRole("textbox")).toHaveText([
      "Telescope",
      "Star chart",
    ]);
    await fold(expand, 5);
    await selected(chart, mirrorSelection);
    await shot("mirror");
    const projectedCloth = projection
      .getByRole("textbox")
      .filter({ hasText: "Find the cloth" });
    const hiddenSelection = await select(projectedCloth);
    await fold(collapse, 5);
    await expect(projectedCloth).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await fold(expand, 5);
    await selected(projectedCloth, hiddenSelection);
    await go("Hide mirror children");
    await press(button("Zoom in: Night sky").last());
    await visible(5);
    await expect(tree).not.toHaveAttribute("data-root", "0");
    await press(trigger);
    await expect(button(collapse, menu)).toHaveAccessibleDescription(
      "This page",
    );
    await shot("scope-menu");
    await go(collapse, menu);
    await expect(menu).toBeHidden();
    await ready();
    await visible(3);
    await shot("scope");
    await fold(collapse, 1);
    await expect(toast).toContainText("Already collapsed");
    await go("Back");
    await visible(6);
    await expect(tree.getByText("Tent", { exact: true })).toBeVisible();
    await press(button("Zoom in: Night sky").first());
    await fold(expand, 3);
    await visible(5);
    const cloth = tree
      .getByRole("textbox")
      .filter({ hasText: "Find the cloth" });
    const saved = await select(cloth);
    await p.evaluate(() => (window.refuse = true));
    await fold(collapse, 0);
    await selected(cloth, saved);
    await expect(toast).toContainText("Couldn’t change this view");
    await p.evaluate(() => (window.refuse = false));
    const peer = await context.newPage();
    await peer.goto(p.url());
    await ready(peer);
    await peer
      .getByRole("textbox")
      .filter({ hasText: "Tent" })
      .fill("Shared tent");
    await ready(peer);
    await peer.close();
    await p.bringToFront();
    const prior = await calls();
    await more(collapse);
    await expect(toast).toContainText("saved outline changed");
    await visible(5);
    assert.deepEqual(await calls(), prior);
    await selected(cloth, saved);
    await shot("stale");
    await p.evaluate(() =>
      localStorage.setItem(
        "dotflowy:pilot:lab:recovery:" +
          new URLSearchParams(location.search).get("copy"),
        "null",
      ),
    );
    await p.reload();
    await ready();
    await press(trigger);
    await expect(menu).toBeVisible();
    await expect(button(collapse, menu)).toHaveCount(0);
    console.log(
      name,
      "mirror paths, scoped nested tree, refusal, stale tab and retired lab passed",
    );

    await open("");
    const note = p.locator("#note");
    const home = await select(note);
    await fold(collapse, 2);
    await selected(note, home);
    await visible(4);
    await fold(expand, 2);
    await selected(note, home);
    await visible(5);
    await press(tree.locator(".rowText").filter({ hasText: "Tripod" }));
    const child = await select(note);
    await fold(collapse, 2);
    await visible(4);
    await expect(note).toHaveText("Packing list");
    await fold(expand, 2);
    await selected(note, child);
    await expect(note).toContainText("Tripod");
    await note.dispatchEvent("compositionstart");
    await press(trigger);
    await expect(menu).toBeVisible();
    await expect(button(expand, menu)).toHaveCount(0);
    await p.keyboard.press("Escape");
    await note.dispatchEvent("compositionend");
    await open("&scale=40&messy");
    await go("Zoom in: Expedition 6");
    await visible(35);
    await fold(collapse, 34);
    await visible(2);
    await shot("pilot");
    await fold(expand, 34);
    await visible(35);
    for (const params of [
      "&lab",
      "&sync",
      "&expedition&lab",
      "&expedition&sync",
    ]) {
      await open(params);
      await press(trigger);
      await expect(menu).toBeVisible();
      for (const label of [collapse, expand])
        await expect(button(label, menu)).toHaveCount(0);
    }
    assert.deepEqual(errors, []);
    console.log(
      name,
      "pilot selection, nested page, virtualization and lab exclusion passed",
    );
  } finally {
    await browser.close();
  }
}

(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv.includes(engine === webkit ? "chromium" : "webkit"))
      await run(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
