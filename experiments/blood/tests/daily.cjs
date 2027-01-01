// node daily.cjs [chromium|webkit] [--capture] — isolated, no network or live preview.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const dist = join(__dirname, "../web"),
  origin = "https://daily.test";
const pilot = origin + "/?pilot&local",
  expedition = pilot + "&expedition";
const date = "2026-11-09"; // Still Monday in New York, not Tuesday UTC.

function observe() {
  // Playwright's clock also removes the browser's real navigation entries.
  const timestamp = Date.parse("2026-11-10T02:30:00Z");
  window.Date = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [timestamp]));
    }
    static now() {
      return timestamp;
    }
  };
  const probe = (window.probe = { writes: 0, history: history.length });
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === "books") {
      probe.writes++;
      if (probe.refuseWrite)
        throw new DOMException(
          "Failed",
          probe.refuseWrite === true ? "QuotaExceededError" : "UnknownError",
        );
    }
    return put.apply(this, args);
  };
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    if (probe.refuseDay && key[1] === "current")
      throw new DOMException("Read failed");
    return get.call(this, key);
  };
  for (const method of ["setItem", "getItem"]) {
    const original = Storage.prototype[method];
    Storage.prototype[method] = function (key, ...args) {
      if (probe.block === method && key.startsWith("dotflowy:pilot:daily-"))
        throw new DOMException("Blocked", "SecurityError");
      return original.call(this, key, ...args);
    };
  }
}

async function check(engine) {
  const touch = engine === webkit,
    name = engine.name();
  const browser = await engine.launch();
  try {
    const ctx = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      timezoneId: "America/New_York",
      serviceWorkers: "block",
    });
    ctx.setDefaultTimeout(5000);
    const errors = [];
    ctx.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await ctx.addInitScript(observe);
    let holdWasm;
    await ctx.route("**/*", async (route) => {
      const url = new URL(route.request().url()),
        file = url.pathname.slice(1) || "index.html";
      if (file === "editor.wasm" && holdWasm) await holdWasm();
      if (url.href === origin + "/blank")
        return route.fulfill({
          contentType: "text/html",
          body: "<p>Between launches</p>",
        });
      if (
        url.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(join(dist, file)) &&
        route.request().method() === "GET"
      )
        return route.fulfill({ path: join(dist, file) });
      errors.push(url.href);
      return route.abort();
    });
    const p = await ctx.newPage();
    const press = (el) => (touch ? el.tap() : el.click());
    const btn = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const go = (name, scope) => press(btn(name, scope));
    const more = p.locator("#more"),
      sheet = p.locator("#plugins"),
      tree = p.locator("#tree");
    const menu = async (label) => {
      await go("More");
      await go(label, more);
    };
    const show = () => menu("Plugins"),
      done = () => go("Done", sheet);
    const options = btn("Daily settings", sheet);
    const open = async () => {
      await show();
      await press(options);
    };
    const feature = (name) => sheet.getByRole("switch", { name, exact: true });
    const start = feature("Start on Today"),
      strip = feature("Show week strip"),
      daily = feature("Daily notes");
    const today = btn("Today's daily note"),
      week = p.locator("#week"),
      entry = p.locator("#emptyDay textarea");
    const home = async () => {
      await expect(p.locator("h1")).toBeVisible();
      await expect(entry).toBeHidden();
      await expect(tree).toHaveAttribute("data-root", "0");
    };
    const empty = async (iso = date) => {
      await expect(entry).toBeVisible();
      await expect(entry).toHaveAttribute("data-stream-entry", iso);
    };
    const state = p.locator("#localState");
    const ready = async () => {
      await expect(btn("More")).toBeVisible();
      await expect(state).toHaveAttribute("data-state", "saved");
      await expect(state).toBeHidden();
      await expect(state).toBeEmpty();
      await expect(tree).toHaveAttribute("data-root", /\d+/);
      expect(errors).toEqual([]);
    };
    const launch = async (url) => {
      await p.goto(origin + "/blank");
      await p.goto(url);
      await ready();
    };
    const unchanged = async (total) => {
      expect(await p.evaluate(() => probe.writes)).toBe(0);
      await expect(tree).toHaveAttribute("data-total", total);
    };
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      await p.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect.getTiming().iterations !== Infinity)
            .map((a) => a.finished),
        ),
      );
      expect(
        await p.evaluate(() =>
          [
            ...document.querySelectorAll(
              "dialog[open],#plugins[open] section,main,main>header",
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
      ).toEqual([]);
      if (process.argv.includes("--capture"))
        await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    await launch(expedition);
    await home();
    expect(
      await p.evaluate(() => [
        matchMedia("(pointer: coarse)").matches,
        devicePixelRatio,
      ]),
    ).toEqual([touch, 2]);
    const dust = tree
      .locator(".line>.rowText [role=textbox]")
      .filter({ hasText: "Dust cover" })
      .first();
    await press(dust);
    await p.keyboard.press("End");
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const height = await state.evaluate((el) => {
      const main = document.querySelector("main");
      probe.heights = [];
      new MutationObserver(() => {
        if (el.dataset.state === "pending")
          probe.heights.push(main.clientHeight);
      }).observe(el, { attributeFilter: ["data-state"] });
      return main.clientHeight;
    });
    await p.keyboard.type(" for the trail", { delay: 30 });
    await ready();
    await expect(dust).toContainText("Dust cover for the trail");
    const heights = await p.evaluate(() => probe.heights);
    console.log(
      name,
      "typing: initial height",
      height,
      "pending heights",
      [...new Set(heights)],
      "saves",
      heights.length,
    );
    expect(heights.length).toBeGreaterThan(1);
    expect([...new Set(heights)]).toEqual([height]);
    await launch(expedition);
    await expect(dust).toContainText("Dust cover for the trail");
    const size = p.viewportSize();
    await p.setViewportSize({ width: size.width, height: 400 });
    const bottom = tree
      .locator(".line>.rowText [role=textbox]")
      .filter({ hasText: "batteries" })
      .last();
    await p.locator("main").evaluate((m) => (m.scrollTop = m.scrollHeight));
    await press(bottom);
    await p.keyboard.press("End");
    await p.locator("main").evaluate((m) => (m.scrollTop = m.scrollHeight));
    await p.evaluate(() => (probe.refuseWrite = true));
    await p.keyboard.type("!");
    await expect(state).toHaveAttribute("data-state", "error");
    await expect(bottom).toBeInViewport({ ratio: 1 });
    await state.evaluate((el) => {
      probe.frames = [];
      new MutationObserver(() =>
        probe.frames.push(el.getBoundingClientRect().height),
      ).observe(el, { attributeFilter: ["data-state"] });
    });
    await p.keyboard.type(" AA", { delay: 50 });
    await expect(state).toHaveAttribute("data-state", "error");
    await expect(bottom).toBeInViewport({ ratio: 1 });
    await shot("last-row");
    const retry = btn("Retry", state);
    await retry.focus();
    await p.keyboard.press("Enter");
    await expect(state).toHaveAttribute("data-state", "error");
    await expect(retry).toBeFocused();
    expect(await p.evaluate(() => [...new Set(probe.frames)])).toEqual([
      await state.evaluate((el) => el.getBoundingClientRect().height),
    ]);
    await expect(state).toContainText("Storage full");
    await p.evaluate(() => (probe.refuseWrite = "other"));
    await p.keyboard.press("Enter");
    await expect(state).toContainText("Storage error");
    await expect(retry).toBeFocused();
    await p.evaluate(() => (probe.refuseWrite = false));
    await p.keyboard.press("Enter");
    await ready();
    await expect(bottom).toBeFocused();
    await p.keyboard.type("A");
    await ready();
    await p.setViewportSize(size);
    await launch(expedition);
    await expect(bottom).toContainText("! AAA");
    // A second tab wins the write lock while Retry is still available here.
    await p.evaluate(() => (probe.refuseWrite = true));
    await dust.fill("Only in this tab");
    await expect(retry).toBeVisible();
    const peer = await ctx.newPage();
    await peer.goto(expedition);
    await peer
      .getByRole("textbox")
      .filter({ hasText: "Dust cover for the trail" })
      .first()
      .fill("Dust cover saved by the other tab");
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await peer.close();
    await p.bringToFront();
    await p.evaluate(() => (probe.refuseWrite = false));
    await retry.focus();
    await p.keyboard.press("Enter");
    await expect(state).toHaveAttribute("data-state", "stale");
    await expect(btn("Back up…", state)).toBeFocused();
    await expect(retry).toHaveCount(0);
    await expect(tree).toContainText("Only in this tab");
    await shot("retry-stale");
    await launch(expedition);
    await expect(dust).toContainText("Dust cover saved by the other tab");
    await launch(pilot);
    await home(); // Both seed saves complete before measuring any day opens.
    for (const url of [expedition, pilot]) {
      const snapshot = url === expedition,
        kind = snapshot ? "expedition" : "pilot";
      await launch(url);
      await home();
      const total = await tree.getAttribute("data-total");
      await press(today);
      await empty();
      await expect(week).toBeVisible();
      await expect(week.locator("[data-day-key]")).toHaveCount(7);
      await shot(kind + "-week");
      await open();
      await expect(start).not.toBeChecked();
      await expect(strip).toBeChecked();
      if (snapshot) await shot("defaults");
      await press(strip);
      await expect(strip).not.toBeChecked();
      await expect(week).toBeHidden();
      await press(start);
      await expect(start).toBeChecked();
      await shot(kind + "-settings");
      await p.evaluate(() => (probe.block = "setItem"));
      for (const [control, label] of [
        [strip, "Show week strip"],
        [start, "Start on Today"],
      ]) {
        await press(control);
        const alert = sheet.getByRole("alert");
        await expect(alert).toContainText(label);
        await expect(alert).toContainText("unchanged");
        await expect(alert).toBeInViewport({ ratio: 1 });
        await expect(start).toBeChecked();
        await expect(strip).not.toBeChecked();
        await expect(week).toBeHidden();
      }
      if (snapshot) await shot("refused");
      await p.evaluate(() => (probe.block = null));
      await done();
      await empty();
      await expect(today).toBeVisible();
      await menu("Go to date");
      if (snapshot)
        await press(p.locator('#monthPicker [data-day-key="2026-11-11"]'));
      else {
        await p.locator("#datePicker input").fill("2026-11-11");
        await go("Open date");
      }
      await empty("2026-11-11");
      await expect(week).toBeHidden();
      await press(today);
      await empty();
      await expect(week).toBeHidden();
      // Back from a blank day returns to the previous blank day, not Home.
      // Saved Home keeps its own Back trail. The lab copy uses history.
      if (snapshot) await go("Back");
      else await p.goBack();
      await empty("2026-11-11");
      if (snapshot) await press(today);
      else await p.goForward();
      await empty();
      await unchanged(total);
      await go("Home");
      await home();
      await p.reload();
      await ready();
      await home();
      await p.goto(origin + "/blank");
      await p.goBack();
      await ready();
      await home();
      await launch(url);
      await empty();
      await expect(entry).not.toBeFocused();
      await expect(week).toBeHidden();
      expect(await p.evaluate(() => history.length - probe.history)).toBe(0);
      await unchanged(total);
      await shot(kind + "-launch");
      if (snapshot) {
        await launch(origin + "/");
        await empty();
        await expect(entry).not.toBeFocused();
        const homeTotal = await tree.getAttribute("data-total");
        await launch(origin + "/");
        await empty();
        await unchanged(homeTotal);
        await launch(url);
        await empty();
      }
      await show();
      await press(daily);
      await expect(options).toBeDisabled();
      await expect(sheet.locator("#dailySettings button")).toHaveCount(2);
      for (const control of await sheet.locator("#dailySettings button").all())
        await expect(control).toBeDisabled();
      if (snapshot) await shot("disabled");
      await done();
      await home();
      await launch(url);
      await home();
      await expect(today).toBeHidden();
      await show();
      await expect(options).toBeDisabled();
      await press(daily);
      await press(options);
      await expect(start).toBeChecked();
      await expect(strip).not.toBeChecked();
      if (snapshot) {
        const size = p.viewportSize();
        await p.emulateMedia({ colorScheme: "dark", contrast: "more" });
        await p.setViewportSize({ width: 320, height: 568 });
        await strip.scrollIntoViewIfNeeded();
        await shot("narrow");
        await p.setViewportSize({ width: 466, height: 288 });
        await press(strip);
        await expect(strip).toBeChecked();
        await press(strip);
        await expect(strip).not.toBeChecked();
        await expect(btn("Done", sheet)).toBeInViewport({ ratio: 1 });
        await p.setViewportSize(size);
        await p.emulateMedia({
          colorScheme: "light",
          contrast: "no-preference",
        });
      }
      await done();
      await home();
      await launch(url + "&daily=off");
      await home();
      await expect(today).toBeHidden();
      await show();
      await expect(options).toBeDisabled();
      await done();
      for (const suffix of ["&sync", "&lab", "&unknown", "&pilot", "#other"]) {
        await launch(url + suffix);
        await home();
        expect(p.url()).toBe(url + suffix);
      }
      if (!snapshot) {
        await launch(url + "#date-2026-11-08");
        await empty("2026-11-08");
        await p.reload();
        await ready();
        await empty("2026-11-08");
        await launch(url + "#node-1");
        await expect(tree).toHaveAttribute("data-root", "1");
        await expect(entry).toBeHidden();
      }
      await launch(url);
      await empty();
      await unchanged(total);
      console.log(
        name,
        kind,
        "defaults, saved options, failed writes, no-write launch, calendar, disabled, reload and explicit routes passed",
      );

      // Hold real Wasm while a user or the browser takes over the initial navigation.
      for (const action of [
        "tap",
        "key",
        "wheel",
        "beforeinput",
        "pagehide",
        "visibilitychange",
        "popstate",
        "discarded",
        "readError",
        "none",
      ]) {
        await p.goto(origin + "/blank");
        let release, signal;
        const held = new Promise((resolve) => (signal = resolve)),
          gate = new Promise((resolve) => (release = resolve));
        holdWasm = () => {
          signal();
          return gate;
        };
        await p.goto(url, { waitUntil: "commit" });
        await held;
        try {
          if (action === "tap")
            await (touch ? p.touchscreen.tap(20, 20) : p.mouse.click(20, 20));
          else if (action === "key") await p.keyboard.press("Shift");
          else if (action === "discarded")
            await p.evaluate(() =>
              Object.defineProperty(document, "wasDiscarded", { value: true }),
            );
          else if (action === "readError")
            await p.evaluate(() => (probe.block = "getItem"));
          else if (action !== "none")
            await p.evaluate(
              (event) =>
                document.dispatchEvent(new Event(event, { bubbles: true })),
              action,
            );
        } finally {
          holdWasm = null;
          release();
        }
        await ready();
        if (action === "none") await empty();
        else await home();
        if (action === "readError") {
          await open();
          await expect(start).toBeDisabled();
          await expect(strip).toBeDisabled();
          await expect(sheet.getByRole("alert")).toContainText(
            "read Daily settings",
          );
          await done();
        }
      }
      await go("Home");
      await go("More");
      await expect(btn("Back up outline…", more)).toBeEnabled();
      await expect(btn("Open backup as a copy…", more)).toBeEnabled();
      await go("Recovery Center", more);
      await go("Restore as copy");
      await p.waitForURL(/copy=/);
      await ready();
      await home();
      await expect(
        p.getByRole("link", { name: "Back to original" }),
      ).toBeInViewport();
      await shot(kind + "-copy");
      const quick = () => (touch ? menu("Quick add") : go("Quick add"));
      await launch(url);
      await empty();
      await go("Home");
      await quick();
      const capture = p.locator("#capture"),
        draft = capture.locator("textarea");
      await draft.fill("Keep this thought");
      await go("Keep draft", capture);
      await launch(url);
      await home();
      await quick();
      await expect(draft).toHaveValue("Keep this thought");
      await draft.fill("");
      await go("Close", capture);
      if (snapshot)
        await press(
          p
            .locator("#tree .line>.rowText [role=textbox]")
            .filter({ hasText: "Dust cover" })
            .first(),
        );
      await menu(snapshot ? "Focus session…" : "Focus");
      await go("Start focus session");
      const band = p.locator("#focusBand"),
        reflection = band.locator("textarea,input");
      await go(snapshot ? "End session" : "Done", band);
      await reflection.fill("Keep this reflection");
      await launch(url);
      await home();
      await expect(reflection).toHaveValue("Keep this reflection");
      await go("Skip", band);
      await go("Discard");
      await launch(url);
      await empty();
      if (snapshot) {
        await p.evaluate(() => (probe.refuseDay = true));
        await entry.fill("Held entry");
        await expect(p.locator("#dayRecovery")).toBeVisible();
        await go("Keep draft & go Home");
        await launch(url);
        await home();
        await go("Review entry");
        await expect(entry).toHaveValue("Held entry");
        await open();
        await press(strip);
        await expect(week).toBeVisible();
        await press(strip);
        await done();
        await expect(entry).toHaveValue("Held entry");
        await expect(p.locator("#dayRecovery")).toBeVisible();
        await entry.fill("");
        await expect(p.locator("#dayRecovery")).toBeHidden();
      }
      await unchanged(total);
      // Check pending itself, even when it ends before the next paint.
      await state.evaluate((el) => {
        probe.refuseWrite = true;
        new MutationObserver(() => {
          if (el.dataset.state === "pending")
            probe.pending = [el.getClientRects().length, el.textContent];
        }).observe(el, { attributeFilter: ["data-state"] });
      });
      await entry.fill("One local entry");
      await expect(entry).toBeHidden();
      await expect(state).toHaveAttribute("data-state", "error");
      expect(await p.evaluate(() => probe.pending)).toEqual([0, ""]);
      await expect(btn("Retry", state)).toBeInViewport();
      await expect(btn("Back up…", state)).toBeInViewport();
      await shot(kind + "-write-failure");
      await p.evaluate(() => (probe.refuseWrite = false));
      await go("Retry", state);
      await ready();
      expect(await p.evaluate(() => probe.writes)).toBeGreaterThan(0);
      const saved = await tree.getAttribute("data-total");
      expect(+saved).toBeGreaterThan(+total);
      await launch(url);
      await expect(tree).toContainText("One local entry");
      await expect(p.locator("h1")).toBeHidden();
      await expect(tree).not.toHaveAttribute("data-root", "0");
      await expect(week).toBeHidden();
      await unchanged(saved);
      await shot(kind + "-saved");
      await open();
      await press(strip);
      await expect(week).toBeVisible();
      await press(start);
      await done();
      await expect(week.locator("[aria-pressed=true]")).toHaveAttribute(
        "data-day-key",
        date,
      );
      await unchanged(saved);
      await launch(url);
      await home();
      await unchanged(saved);
      console.log(
        name,
        kind,
        "held Wasm interactions/positive control, blocked reads, restored copy, drafts, real write and saved-day relaunch passed",
        { total, saved },
      );
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit])
    if (
      !process.argv[2] ||
      process.argv[2].startsWith("--") ||
      process.argv[2] === engine.name()
    )
      await check(engine);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
