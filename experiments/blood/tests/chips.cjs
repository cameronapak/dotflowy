// node chips.cjs [--capture] [chromium|webkit] — no server or external requests.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const origin = "https://actions.test",
  url = origin + "/?pilot&local&expedition";
const dist = join(__dirname, "../web");

async function check(engine) {
  const touch = engine === webkit,
    name = engine.name();
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      timezoneId: "America/Los_Angeles",
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    context.setDefaultTimeout(4000);
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url()),
        file = u.pathname.slice(1) || "index.html";
      const path = join(dist, file);
      return u.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(path) &&
        route.request().method() === "GET"
        ? route.fulfill({ path })
        : route.abort();
    });
    const p = await context.newPage();
    await p.addInitScript(() => {
      window.colorWrites = [];
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key.endsWith(":tag-colors"))
          colorWrites.push(JSON.parse(value));
        return set.call(this, key, value);
      };
    });
    const writes = () => p.evaluate(() => window.colorWrites);
    const outside = () =>
      touch ? p.touchscreen.tap(10, 10) : p.mouse.click(10, 10);
    await p.clock.setFixedTime(new Date("2031-08-13T03:00:00Z"));
    const ready = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    const revision = () =>
      p.evaluate(
        () =>
          new Promise((resolve) => {
            const open = indexedDB.open("blood-outline-preview");
            open.onsuccess = () => {
              const get = open.result
                .transaction("books")
                .objectStore("books")
                .get(["expedition", "current"]);
              get.onsuccess = () => {
                open.result.close();
                resolve(get.result.revision);
              };
            };
          }),
      );
    const press = (el) => (touch ? el.tap() : el.click());
    const key = (k) => p.keyboard.press(k);
    const source = (n) =>
      p.getByRole("textbox", { name: new RegExp(`^Edit source ${n}\\b`) });
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const first = source(2),
      second = source(3),
      torch = source(12);
    const camp = button("#Camp", first),
      other = button("#cAMP", second),
      fire = button("#Campfire", first);
    const strip = p.locator("#outlineFilter"),
      query = strip.locator("bdi.words").first();
    const edit = button("Edit query"),
      clear = button("Clear outline filter");
    const hits = strip.getByRole("status", { name: "Direct matches" });
    const action = button("Tag color", strip);
    const dialog = p.getByRole("dialog", { name: "Tag color" });
    const option = (name) => button(name, dialog);
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      if (await dialog.count()) {
        await expect(dialog).toBeInViewport({ ratio: 0.99 });
        expect(
          await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
        ).toBe(true);
      }
      if (process.argv.includes("--capture"))
        await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    // Playwright WebKit exposes tap but not hold. Send the pointer sequence to
    // exercise the timer and movement cancellation, then tap a real swatch.
    const point = (el, type, x = 20) =>
      el.dispatchEvent(type, {
        pointerType: "touch",
        pointerId: 5,
        isPrimary: true,
        clientX: x,
        clientY: 20,
      });
    const colors = async (chip) => {
      if (touch) {
        await chip.scrollIntoViewIfNeeded();
        await point(chip, "pointerdown");
        await expect(dialog).toBeVisible();
        await point(chip, "pointerup");
      } else await chip.click({ button: "right" });
      await expect(dialog.getByRole("button")).toHaveCount(10);
      await expect(dialog).toBeInViewport({ ratio: 0.99 });
    };
    const bg = (el) => el.evaluate((n) => getComputedStyle(n).backgroundColor);
    const choose = async (name) => {
      await press(option(name));
      if (touch) {
        await expect(dialog).toBeVisible();
        await expect(option(name)).toHaveAttribute("aria-pressed", "true");
        await outside();
      }
      await expect(dialog).toHaveCount(0);
    };
    const apply = async (text) => {
      await press(button("Find", p.locator("#actions")));
      const find = p.getByRole("dialog", { name: "Find", exact: true });
      await find.getByRole("combobox").fill(text);
      await press(button("Show in outline", find));
      await expect(query).toHaveText(text);
    };
    const weather = "Check [[2031-08-14]] **#Camp** #Campfire";
    const dust = "Dust cover #cAMP #Été";
    await p.goto(url);
    await ready();
    await first.fill(weather);
    await second.fill(dust);
    await source(11).fill("Night hike #Campfire #été");
    await torch.fill("Red torch #camp `#Code` ||#Spoiler||");
    await torch.blur();
    await ready();
    await expect(torch.locator(".tag")).toHaveText(["#camp"]);
    const saved = await revision();
    expect(saved).toBeTruthy();
    await press(camp);
    await expect(query).toHaveText("#Camp");
    await expect(hits).toHaveText("3 matches");
    await expect(other).toHaveAttribute("aria-pressed", "true");
    await expect(fire).toHaveAttribute("aria-pressed", "false");
    await expect(source(11)).toHaveCount(0);
    await expect(p.locator("#tree :focus")).toHaveCount(0);
    await expect(action).toBeVisible();
    await expect(action).toBeInViewport({ ratio: 0.99 });
    await shot("filtered");
    await press(fire);
    await expect(query).toHaveText("#Camp #Campfire");
    await expect(action).toBeHidden();
    await expect(hits).toHaveText("1 match");
    await press(camp);
    await expect(query).toHaveText("#Campfire");
    await expect(hits).toHaveText("2 matches");
    await press(fire);
    await expect(strip).toBeHidden();
    await apply('"#Camp" OR -#camp');
    await press(camp);
    await expect(query).toHaveText('"#Camp" OR #Camp');
    await press(other);
    await expect(query).toHaveText('"#Camp"');
    await expect(action).toBeHidden();
    await press(clear);
    await apply("#123");
    await expect(action).toBeHidden();
    await press(clear);
    await apply("#CAMP OR #Campfire");
    await press(other);
    await expect(query).toHaveText("#Campfire");
    await press(clear);
    await press(button("#Été", second));
    await expect(hits).toHaveText("2 matches");
    await press(button("#été", source(11)));
    await expect(strip).toBeHidden();
    console.log(
      name,
      "exact tags, case, Unicode, quote/OR/negative and chained filter passed",
    );

    await press(button("Zoom in: Field notes 🌙").first());
    await apply("cover");
    await press(other);
    await expect(query).toHaveText("cover #cAMP");
    await expect(edit).toHaveAccessibleDescription(
      "cover #cAMP in Field notes 🌙",
    );
    await press(other);
    await expect(query).toHaveText("cover");
    await press(clear);
    await camp.focus();
    await expect(camp).toBeFocused();
    await key("Enter");
    await expect(edit).toBeFocused();
    await expect(hits).toHaveText("2 matches");
    await shot("branch");
    await other.focus();
    await key("Space");
    await expect(strip).toBeHidden();
    await expect(source(11)).toHaveCount(0);
    await first.focus();
    await first.evaluate((el) =>
      getSelection().collapse(el.querySelector(".tag").firstChild, 3),
    );
    await key("Shift+F10");
    await expect(dialog).toBeVisible();
    await key("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(first).toHaveText(weather);
    await first.blur();
    console.log(
      name,
      "zoomed search, Enter/Space activation and keyboard color at caret passed",
    );

    const neutral = await bg(camp);
    if (touch) {
      await point(camp, "pointerdown");
      await point(camp, "pointermove", 80);
      await point(camp, "pointerup", 80);
      await expect(strip).toBeHidden();
      await expect(dialog).toHaveCount(0);
    }
    await colors(camp);
    expect(
      await dialog.evaluate(
        (d) => getComputedStyle(d, "::backdrop").backgroundColor,
      ),
    ).toBe("rgba(0, 0, 0, 0)");
    await expect(option("No color")).toHaveAttribute("aria-pressed", "true");
    if (touch) {
      await press(option("Pink"));
      await expect(dialog).toBeVisible();
      await expect(camp).toHaveCSS(
        "background-color",
        await bg(option("Pink").locator("span")),
      );
      await press(option("Teal"));
      await expect(dialog).toBeVisible();
      await expect(option("Teal")).toHaveAttribute("aria-pressed", "true");
    } else await option("Teal").hover();
    const teal = await bg(option("Teal").locator("span"));
    expect(teal).not.toBe(neutral);
    await expect(camp).toHaveCSS("background-color", teal);
    await expect(other).toHaveCSS("background-color", teal);
    await expect(fire).toHaveCSS("background-color", neutral);
    await shot("preview");
    const stale = await option("Red").elementHandle();
    await key("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(camp).toHaveCSS("background-color", neutral);
    expect(await writes()).toEqual([]);
    await colors(other);
    await stale.evaluate((el) => el.click());
    await expect(dialog).toBeVisible();
    await choose("Teal");
    await expect(camp).toHaveCSS("background-color", teal);
    expect(await writes()).toEqual([[["#camp", 5]]]);
    await expect(strip).toBeHidden();
    await expect(first).toHaveText(weather);
    await expect(second).toHaveText(dust);
    await ready();
    expect(await revision()).toBe(saved);
    await p.reload();
    await ready();
    await expect(first).toHaveText(weather);
    await expect(camp).toHaveCSS("background-color", teal);
    await expect(button("#camp", torch)).toHaveCSS("background-color", teal);
    await expect(button("Undo").first()).toBeDisabled();
    await p.emulateMedia({ colorScheme: "dark" });
    // Escape releases the editor's next Tab for navigation instead of indenting.
    await first.focus();
    await key("Escape");
    await key("Tab");
    await expect(camp).toBeFocused();
    await key("Shift+F10");
    await expect(option("Teal")).toBeFocused();
    await key("ArrowRight");
    await expect(option("Blue")).toBeFocused();
    await shot("dark");
    await key("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(camp).toBeFocused();
    await p.emulateMedia({ colorScheme: "light" });
    await expect(camp).toHaveCSS("background-color", teal);
    await key("Backspace");
    await key("Delete");
    await expect(first).toHaveText(weather);
    await colors(camp);
    await option("Red").focus();
    await expect(other).not.toHaveCSS("background-color", teal);
    await outside();
    await expect(dialog).toHaveCount(0);
    await expect(camp).toHaveCSS("background-color", teal);
    await ready();
    expect(await revision()).toBe(saved);
    console.log(
      name,
      "preview, Escape, commit, stale swatch, reload, unchanged IndexedDB revision and history passed",
    );

    // No synthetic gestures in this flow: tap the tag, filter action, two
    // swatches, then the backdrop. Desktop clicks choose immediately.
    const summer = button("#Été", second);
    await press(summer);
    await expect(query).toHaveText("#Été");
    await press(action);
    const pink = await bg(option("Pink").locator("span"));
    if (touch) {
      await press(option("Green"));
      await expect(dialog).toBeVisible();
      await expect(summer).toHaveCSS(
        "background-color",
        await bg(option("Green").locator("span")),
      );
      await press(option("Pink"));
      await expect(option("Pink")).toHaveAttribute("aria-pressed", "true");
    } else await option("Pink").hover();
    await expect(summer).toHaveCSS("background-color", pink);
    await expect(button("#été", source(11))).toHaveCSS(
      "background-color",
      pink,
    );
    expect(await writes()).toEqual([]);
    const rings = await dialog
      .locator("button,button span")
      .evaluateAll(
        (els) =>
          els.filter((el) => getComputedStyle(el).outlineStyle !== "none")
            .length,
      );
    expect(rings).toBe(1);
    await shot("filter-palette");
    if (touch) await outside();
    else await press(option("Pink"));
    await expect(dialog).toHaveCount(0);
    await expect(query).toHaveText("#Été");
    expect(await writes()).toEqual([
      [
        ["#camp", 5],
        ["#été", 9],
      ],
    ]);
    await p.reload();
    await ready();
    await expect(summer).toHaveCSS("background-color", pink);
    await press(summer);
    await press(action);
    if (touch) await press(option("Red"));
    else await option("Red").hover();
    await p.evaluate(() =>
      history.replaceState({}, "", "/other" + location.search),
    );
    if (touch) await outside();
    else await press(option("Red"));
    await expect(dialog).toHaveCount(0);
    await expect(summer).toHaveCSS("background-color", pink);
    await p.evaluate((url) => history.replaceState({}, "", url), url);
    await press(action);
    if (touch) await press(option("Blue"));
    await p.evaluate(() => document.documentElement.classList.add("scribble"));
    await expect(dialog).toHaveCount(0);
    await expect(action).toBeHidden();
    await p.evaluate(() =>
      document.documentElement.classList.remove("scribble"),
    );
    await press(clear);
    expect(await writes()).toEqual([]);
    expect(await revision()).toBe(saved);
    console.log(
      name,
      "single-tag action, live preview, one write, reload, changed path and privacy passed",
    );

    await torch.dispatchEvent("compositionstart");
    await press(camp);
    await camp.dispatchEvent("contextmenu");
    await expect(strip).toBeHidden();
    await expect(dialog).toHaveCount(0);
    await torch.dispatchEvent("compositionend");
    await colors(camp);
    await option("Red").evaluate((b) => {
      history.replaceState({}, "", location.href + "&sync");
      b.click();
    });
    await expect(dialog).toHaveCount(0);
    await expect(camp).toHaveCSS("background-color", teal);
    await press(camp);
    await expect(strip).toBeHidden();
    await p.evaluate((url) => history.replaceState({}, "", url), url);
    await colors(camp);
    await p.evaluate(() => document.documentElement.classList.add("scribble"));
    await expect(dialog).toHaveCount(0);
    await expect(camp).toHaveCount(0);
    await expect(first.locator(".tag").first()).not.toHaveCSS(
      "background-color",
      teal,
    );
    await press(first.locator(".tag").first());
    await expect(strip).toBeHidden();
    await shot("scribble");
    await p.evaluate(() =>
      document.documentElement.classList.remove("scribble"),
    );
    await expect(camp).toBeVisible();
    await expect(first).toHaveText(weather);
    await ready();
    expect(await revision()).toBe(saved);
    await torch.fill("Another #Camp");
    await expect(button("#Camp", torch)).toHaveCSS("background-color", teal);
    await torch.blur();
    await ready();
    await press(button("More"));
    const [file] = await Promise.all([
      p.waitForEvent("filechooser"),
      press(button("Open backup as a copy…")),
    ]);
    await file.setFiles(join(dist, "Expedition.dfo"));
    await Promise.all([p.waitForURL(/copy=/), press(button("Open as copy"))]);
    await ready();
    await first.fill(weather);
    await expect(camp).toHaveCSS("background-color", neutral);
    await ready();
    await colors(camp);
    await choose("Pink");
    await p.goto(url);
    await ready();
    await expect(camp).toHaveCSS("background-color", teal);
    await colors(camp);
    await choose("No color");
    await p.reload();
    await ready();
    await expect(camp).toHaveCSS("background-color", neutral);
    await expect(first).toHaveText(weather);
    expect(errors).toEqual([]);
    console.log(
      name,
      "IME, stale route, Scribble, new chips, separate copy and reset passed",
    );
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv.includes(engine === webkit ? "chromium" : "webkit"))
      await check(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
