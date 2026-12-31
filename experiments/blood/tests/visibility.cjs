// node visibility.cjs [--inspect] [chromium|webkit]. Private files, no server.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { strict: assert } = require("node:assert");
const origin = "https://outline.test";
const key = "dotflowy:show-completed";

async function run(engine) {
  const name = engine.name(),
    touch = engine === webkit;
  const browser = await engine.launch();
  const errors = [];
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(5000);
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
      return route.fulfill({ path: join(__dirname, "../web", url.pathname) });
    });
    const p = await context.newPage();
    const btn = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const edge = async (field, end = false) => {
      await press(field);
      await field.evaluate((el, end) => {
        getSelection().selectAllChildren(el);
        if (end) getSelection().collapseToEnd();
        else getSelection().collapseToStart();
      }, end);
    };
    const go = (name, scope) => press(btn(name, scope));
    const menu = p.getByRole("dialog", { name: "More", exact: true });
    const more = async (name) => {
      await go("More");
      await go(name, menu);
    };
    const ready = async () => {
      await expect(btn("More")).toBeVisible();
      await expect(p.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const tree = p.locator("#tree"),
      editors = tree.getByRole("textbox");
    const current = tree.locator(".line[aria-current=true]");
    const box = (label) =>
      tree.getByRole("textbox", { name: label, exact: true });
    const dialog = p.getByRole("dialog", { name: "Find", exact: true });
    const search = async (query) => {
      await go("Find");
      await dialog.getByRole("combobox").fill(query);
    };
    const filter = async (query) => {
      await search(query);
      await go("Show in outline", dialog);
    };
    const clear = () => go("Clear outline filter");
    const count = p.getByRole("status", { name: "Direct matches" });
    const strip = p.locator("#outlineFilter");
    const partial = strip.getByRole("button", { name: /^Show completed/ });
    const empty = p.locator("#outlineEmpty");
    const recover = empty.getByRole("button", { name: /^Show completed/ });
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      expect(
        await p.evaluate(() =>
          [...document.querySelectorAll("main,main>header,dialog[open]")]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
      ).toEqual([]);
      if (process.argv.includes("--inspect"))
        await p.screenshot({
          caret: "initial",
          path: join(__dirname, `${name}-${tag}.png`),
        });
    };
    const toggle = async (show, tag) => {
      await go("More");
      const option = btn("Show completed", menu);
      await expect(option).toHaveAttribute("aria-pressed", String(!show));
      await expect(option).toBeInViewport({ ratio: 1 });
      expect((await option.boundingBox()).height).toBeGreaterThanOrEqual(
        touch ? 44 : 36,
      );
      if (tag) await shot(tag);
      if (!touch) await option.press("Space");
      else await press(option);
      await expect(menu).toBeHidden();
      expect(await p.evaluate((k) => localStorage.getItem(k), key)).toBe(
        String(show),
      );
    };
    async function download(ext) {
      await more(ext === "json" ? "Export JSON…" : "Back up outline…");
      const [file] = await Promise.all([
        p.waitForEvent("download"),
        go(`Download .${ext}`),
      ]);
      return readFileSync(await file.path());
    }
    await p.goto(origin + "/index.html?pilot&local&expedition");
    await ready();
    expect(
      await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(touch);
    const json = await download("json"),
      backup = await download("dfo");
    await expect(editors).toHaveCount(14);
    const weather = editors.filter({ hasText: "Check the weather" });
    const dust = box("Edit source 3");
    await press(weather);
    await toggle(false, "more-on");
    await expect(current).toHaveText(/Dust cover/);
    await expect(weather).toHaveCount(0);
    await expect(btn("Undo")).toBeDisabled();
    assert.deepEqual(await download("json"), json);
    assert.deepEqual(await download("dfo"), backup);
    await p.reload();
    await ready();
    await expect(dust).toBeVisible();
    await expect(weather).toHaveCount(0);
    const peer = await context.newPage();
    await peer.goto(origin + "/index.html?pilot&local&expedition");
    await expect(btn("More", peer)).toBeVisible();
    await peer.evaluate((k) => localStorage.setItem(k, "true"), key);
    await expect(weather).toHaveCount(1);
    await press(weather);
    await weather.dispatchEvent("compositionstart");
    await peer.evaluate((k) => localStorage.setItem(k, "false"), key);
    await expect(weather).toBeFocused();
    await weather.dispatchEvent("compositionend");
    await expect(dust).toBeFocused();
    await p.evaluate((k) => {
      localStorage.removeItem(k);
      localStorage.setItem("dotflowy-oss:show-completed", "false");
    }, key);
    await p.reload();
    await ready();
    await expect(dust).toBeVisible();
    expect(
      await p.evaluate(
        (k) => [
          localStorage.getItem(k),
          localStorage.getItem("dotflowy-oss:show-completed"),
        ],
        key,
      ),
    ).toEqual(["false", null]);
    console.log(
      name,
      `default, handoff, reload, cross-tab, IME and legacy migration; identical JSON ${json.length} bytes and backup ${backup.length} bytes`,
    );

    await press(btn("Show mirror children").first());
    const panel = p.getByRole("group", { name: "Mirror children" }).first();
    const child = panel.getByRole("textbox");
    await expect(child).toHaveText(["Dust cover"]);
    await edge(child);
    await p.keyboard.press("ArrowRight");
    await peer.evaluate((k) => localStorage.setItem(k, "true"), key);
    await expect(child).toHaveCount(2);
    await expect(child.last()).toBeFocused();
    await peer.evaluate((k) => localStorage.setItem(k, "false"), key);
    await expect(child).toHaveCount(1);
    await expect(child).toBeFocused();
    await peer.close();
    await p.keyboard.type("x");
    await expect(dust).toHaveText("Dxust cover");
    await go("Undo");
    await press(child);
    await child.fill("Lens cloth");
    await expect(dust).toHaveText("Lens cloth");
    await go("Undo");
    await expect(child).toHaveText("Dust cover");
    await expect(child).toBeFocused();
    const field = box("Edit source 1, 2 places");
    const branch = tree
      .locator(".line")
      .filter({
        has: p.getByRole("textbox", {
          name: "Edit source 1, 2 places",
          exact: true,
        }),
      })
      .locator(".branch");
    const mirror = tree.locator(".mirrorToggle").first();
    const badgeLefts = () =>
      Promise.all(
        ["source 1", "mirror 4"].map(
          async (row) =>
            (await btn(`Appears in 2 places, ${row}`).boundingBox()).x,
        ),
      );
    async function completeLastChild(folded) {
      const label = folded ? "folded" : "expanded";
      await expect(branch).toHaveAccessibleName(folded ? "Expand" : "Collapse");
      const positions = await badgeLefts();
      await child.press("Control+Enter");
      await expect(panel).toHaveCount(0);
      await expect(branch).toBeHidden();
      await expect(mirror).toBeHidden();
      await expect(dust).toHaveCount(0);
      await shot(label + "-hidden");
      assert.deepEqual(
        await badgeLefts(),
        positions,
        "Places moved into a disclosure target",
      );
      await field.press(folded ? "Control+ArrowDown" : "Control+ArrowUp");
      if (p.viewportSize().width < 390) await go("More");
      await go("Undo");
      await expect(child).toBeFocused();
      await expect(child).toHaveText("Dust cover");
      await expect(branch).toBeVisible();
      await expect(branch).toHaveAccessibleName(folded ? "Expand" : "Collapse");
      await expect(mirror).toBeVisible();
      await expect(mirror).toHaveAttribute("aria-expanded", "true");
      await expect(dust).toHaveCount(folded ? 0 : 1);
      await shot(label + "-undo");
      assert.deepEqual(await badgeLefts(), positions);
      await go("Hide mirror children");
    }
    await completeLastChild(false);
    await edge(dust);
    await p.keyboard.press("Backspace");
    await expect(p.locator("#status")).toContainText("show completed");
    await expect(dust).toHaveText("Dust cover");
    await expect(btn("Undo")).toBeDisabled();
    const original = p.viewportSize();
    if (touch) await p.setViewportSize({ width: 320, height: 568 });
    await field.press("Control+ArrowUp");
    await expect(dust).toHaveCount(0);
    await press(mirror);
    await completeLastChild(true);
    await filter("dust OR weather");
    await expect(count).toHaveText("1 shown · 1 hidden");
    await expect(editors).toHaveText([/Field notes/, /Dust cover/]);
    await shot("partial");
    await expect(partial).toHaveAccessibleName(
      "Show completed, reveal 1 hidden match",
    );
    await expect(partial).toHaveText("Show completed", { useInnerText: true });
    await expect(partial).toHaveAccessibleDescription(
      /Show completed in More.*after you clear the filter/,
    );
    await expect(empty).toBeHidden();
    const edit = btn("Edit query");
    const query = edit.locator("bdi.words");
    await expect(query).toHaveText("dust OR weather");
    const queryBox = await edit.boundingBox();
    for (const control of [
      edit,
      partial,
      btn("Save filter"),
      btn("Clear outline filter"),
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 });
      const rect = await control.boundingBox();
      expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(44);
      expect(
        Math.abs(rect.y + rect.height / 2 - queryBox.y - queryBox.height / 2),
      ).toBeLessThan(1);
    }
    expect(
      await strip.evaluate(
        (s) =>
          s.clientHeight === 44 &&
          s.scrollWidth <= s.clientWidth &&
          [
            ...s.querySelectorAll("button>bdi,output,button:not([hidden])"),
          ].every(
            (b) => b.clientWidth > 0 && b.scrollWidth <= b.clientWidth + 1,
          ),
      ),
    ).toBe(true);
    await press(edit);
    await expect(dialog.getByRole("combobox")).toHaveValue("dust OR weather");
    await dialog.getByRole("combobox").fill("dust");
    await go("Show in outline", dialog);
    await expect(count).toHaveText("1 match");
    await expect(partial).toHaveCount(0);
    await press(edit);
    await dialog.getByRole("combobox").fill("dust OR weather");
    await go("Show in outline", dialog);
    if (touch) await press(partial);
    else await partial.press("Space");
    await expect(count).toHaveText("2 matches");
    await expect(partial).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expect(weather).toBeVisible();
    expect(await p.evaluate((k) => localStorage.getItem(k), key)).toBe("true");
    await shot("partial-revealed");
    expect(
      await query.evaluate((b) => b.scrollWidth <= b.clientWidth + 1),
    ).toBe(true);
    await toggle(false);
    await expect(count).toHaveText("1 shown · 1 hidden");
    await expect(partial).toBeVisible();
    await toggle(true, "more-off");
    await expect(count).toHaveText("2 matches");
    await toggle(false);
    await expect(count).toHaveText("1 shown · 1 hidden");
    await clear();
    await expect(dust).toHaveCount(0);
    console.log(
      name,
      "stable Places, partial matches, query editing, reveal and clear passed at",
      p.viewportSize().width,
    );
    if (touch) await p.setViewportSize(original);
    await expect(btn("Expand").first()).toBeVisible();
    await search("dust");
    await dialog.getByRole("combobox").press("Enter");
    await expect(dust).toBeVisible();
    await expect(weather).toHaveCount(0);
    await go("Dismiss search");
    await go("Undo");
    await expect(dust).toBeVisible();
    console.log(
      name,
      "mirror raw slot editing, completion, Undo, hidden-between refusal, folded search and temporary reveal passed",
    );

    await filter("is:complete");
    await expect(count).toHaveText("0 matches");
    await expect(recover).toHaveAccessibleName("Show completed, 1 match");
    await shot("empty-filter");
    await press(recover);
    await expect(count).toHaveText("1 match");
    await clear();
    await toggle(false);
    await filter("is:complete is:todo is:agent");
    await expect(recover).toHaveCount(0);
    await expect(empty.getByRole("button")).toHaveCount(0);
    await clear();
    await press(btn("Zoom in: Field notes 🌙").first());
    await filter("weather OR telescope");
    await expect(count).toHaveText("0 matches");
    await expect(recover).toHaveAccessibleName("Show completed, 1 match");
    const home = btn("Show results in Home, 1 match", empty);
    await expect(home).toBeVisible();
    await shot("choices");
    await press(home);
    await expect(count).toHaveText("1 shown · 1 hidden");
    await expect(partial).toHaveText("Show completed");
    await clear();
    await filter("weather");
    await expect(empty.getByRole("button")).toHaveCount(1);
    await expect(recover).toHaveAccessibleName("Show completed, 1 match");
    await go("Edit query");
    await dialog.getByRole("combobox").fill("missing constellation");
    await go("Show in outline", dialog);
    await expect(empty).toBeVisible();
    await expect(empty.getByRole("button")).toHaveCount(0);
    await expect(btn("Edit query")).toBeVisible();
    await shot("no-recovery");
    await clear();
    await go("Back");
    await search("weather");
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await dialog.getByRole("combobox").press("Enter");
    await expect(editors).toHaveText([/Check the weather/]);
    await go("Back");
    await expect(weather).toHaveCount(0);
    await search("");
    await go("Quick add", dialog);
    await go("Choose destination");
    const dest = p.getByRole("dialog", { name: "Choose destination" });
    await dest.getByRole("combobox").fill("weather");
    await expect(dest.getByRole("option").first()).toContainText(
      "Check the weather",
    );
    await dest.getByRole("combobox").press("Enter");
    await expect(btn("Choose destination")).toContainText("Check the weather");
    await go("Close", p.getByRole("dialog", { name: "Quick add" }));
    await press(btn("Zoom in: Field notes 🌙").last());
    await press(field);
    await field.press("Control+Enter");
    await expect(editors).toHaveText([/Field notes/, /Dust cover/]);
    await go("Back");
    await expect(editors.filter({ hasText: /^Field notes/ })).toHaveCount(1);
    await expect(current).toHaveAttribute("data-mirror", "");
    await press(box("Edit source 12"));
    await expect(editors.filter({ hasText: /^Field notes/ })).toHaveCount(0);
    await expect(dust).toHaveCount(0);
    await go("Undo");
    await expect(dust).toBeVisible();
    console.log(
      name,
      "completion-only recovery, truthful alternatives, global Find and destinations, completed title and exact return-until-blur passed",
    );

    const pack = box("Edit source 9"),
      hike = box("Edit source 11");
    await filter("telescope");
    await press(pack);
    await pack.press("Control+Enter");
    await expect(count).toHaveText("0 matches");
    await expect(btn("Edit query")).toBeFocused();
    await expect(recover).toHaveAccessibleName("Show completed, 1 match");
    await go("Undo");
    await expect(pack).toBeFocused();
    await expect(count).toHaveText("1 match");
    await clear();
    await press(pack);
    await pack.press("Control+Enter");
    await expect(hike).toBeFocused();
    await expect(editors.filter({ hasText: "Clean the lens" })).toHaveCount(0);
    // The lens isn't completed. Its parent is. Count neither context row.
    await filter('dust OR weather OR "Clean the lens"');
    await expect(count).toHaveText("1 shown · 2 hidden");
    await expect(partial).toHaveAccessibleName(
      "Show completed, reveal 2 hidden matches",
    );
    await shot("partial-child");
    await press(partial);
    await expect(count).toHaveText("3 matches");
    await expect(editors.filter({ hasText: "Clean the lens" })).toBeVisible();
    await expect(partial).toHaveCount(0);
    await shot("partial-child-revealed");
    await clear();
    await toggle(false);
    await go("Undo");
    await expect(pack).toBeFocused();
    await go("Redo");
    await expect(pack).toHaveCount(0);
    await expect(current).toHaveText(/Night hike/);
    await go("Undo");
    await press(box("Edit source 14"));
    await more("Complete");
    await expect(current).toHaveText(/Spare/);
    await go("Undo");
    // A filtered split can be joined after clearing the filter.
    await edge(hike, true);
    await p.keyboard.type("Trail marker");
    for (let i = 0; i < "Trail marker".length; i++)
      await p.keyboard.press("ArrowLeft");
    await p.keyboard.press("Enter");
    await expect(current).toHaveText(/Trail marker/);
    await filter('torch OR "Trail marker"');
    await expect(count).toHaveText("2 matches");
    const marker = editors.filter({ hasText: "Trail marker" });
    await edge(marker);
    await p.keyboard.press("Backspace");
    await expect(marker).toHaveText("Trail marker");
    await expect(p.locator("#status")).toContainText("Clear the filter");
    await clear();
    await edge(marker);
    await p.keyboard.press("Backspace");
    await expect(hike).toHaveText("Night hikeTrail marker");
    await go("Undo");
    await expect(hike).toHaveText("Night hike");
    await expect(marker).toHaveText("Trail marker");
    await ready();
    await p.reload();
    await ready();
    await expect(marker).toBeVisible();
    await expect(weather).toHaveCount(0);
    console.log(
      name,
      "next and previous survivors, task subtree, normal and filtered joins, Undo/Redo and real edit reload passed",
    );

    const rows = JSON.parse(json).filter((row) =>
      ["10", "82d6b93d-3104-4cbf-a863-ea2bfffbb35e"].includes(row.id),
    );
    rows[0].prevSiblingId = null;
    rows[0].text = "Pack the telescope";
    rows[1].text = "Clean the lens";
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      more("Open synthetic JSON…"),
    ]);
    await chooser.setFiles({
      name: "Packing.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rows)),
    });
    await Promise.all([p.waitForURL(/copy=/), go("Open as copy")]);
    await ready();
    await expect(editors).toHaveText(["Pack the telescope", "Clean the lens"]);
    await go("Zoom in: Pack the telescope");
    await press(editors.last());
    await editors.last().press("Control+Enter");
    await expect(editors).toHaveText(["Pack the telescope"]);
    await expect(editors.first()).toBeFocused();
    await expect(recover).toBeVisible();
    await go("Undo");
    await go("Back");
    await press(tree.getByRole("checkbox"));
    await expect(editors).toHaveCount(0);
    await expect(btn("Add bullet")).toBeFocused();
    await expect(recover).toBeVisible();
    await ready();
    await p.reload();
    await ready();
    await expect(recover).toBeVisible();
    await expect(tree.locator(".line")).toHaveCount(0);
    await expect(recover).toHaveAccessibleName("Show completed, 2 bullets");
    await p.emulateMedia({ colorScheme: "dark" });
    await expect(p.locator("html")).toHaveClass(/dark/);
    await shot("hidden-home");
    await filter("lens");
    await expect(count).toHaveText("0 matches");
    await expect(recover).toHaveAccessibleName("Show completed, 1 match");
    await press(recover);
    await expect(count).toHaveText("1 match");
    await expect(editors).toHaveText(["Pack the telescope", "Clean the lens"]);
    await shot("recovered");
    await clear();
    await toggle(false);
    await go("Add bullet");
    await p.keyboard.type("Buy a case");
    await expect(editors).toHaveText(["Buy a case"]);
    await ready();
    await p.reload();
    await ready();
    await expect(editors).toHaveText(["Buy a case"]);
    await toggle(true);
    await expect(editors).toHaveText([
      "Pack the telescope",
      "Clean the lens",
      "Buy a case",
    ]);
    await expect(tree.getByRole("checkbox")).toBeChecked();
    console.log(
      name,
      "imported copy, title and add fallback, empty Home reload, recovery and append passed",
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit])
    if (
      !process.argv.some((x) => ["chromium", "webkit"].includes(x)) ||
      process.argv.includes(engine.name())
    )
      await run(engine);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
