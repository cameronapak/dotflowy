// node settings.cjs [chromium|webkit] [--focus] [--capture] — no server, profile or network.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { PuzzleIcon } = require("@hugeicons/core-free-icons");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const dist = join(__dirname, "../web"),
  origin = "https://settings.test";

function observe() {
  const intervals = new Set(),
    start = window.setInterval,
    stop = window.clearInterval;
  const probe = (window.probe = { intervals, rollovers: 0 });
  window.setInterval = (...args) => {
    const id = start(...args);
    if (args[1] === 1000) intervals.add(id);
    return id;
  };
  window.clearInterval = (id) => {
    intervals.delete(id);
    stop(id);
  };
  const add = document.addEventListener;
  document.addEventListener = function (type, listener, ...args) {
    if (type === "visibilitychange" && listener.name === "rollover")
      probe.rollovers++;
    return add.call(this, type, listener, ...args);
  };
  const store = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (probe.refuse && key.startsWith("dotflowy:pilot:plugin:"))
      throw new DOMException("Full", "QuotaExceededError");
    return store.call(this, key, value);
  };
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    if (probe.rejectDay && key[1] === "current")
      throw new DOMException("Read failed");
    return get.call(this, key);
  };
}

async function check(engine) {
  const touch = engine === webkit,
    name = engine.name();
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    context.setDefaultTimeout(4000);
    await context.addInitScript(observe);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url()),
        file = url.pathname.slice(1) || "index.html";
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
    const p = await context.newPage(),
      pilot = origin + "/?pilot&local",
      url = pilot + "&expedition";
    const press = (el) => (touch ? el.tap() : el.click());
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const go = (name, scope) => press(button(name, scope));
    const more = p.locator("#more"),
      sheet = p.locator("#plugins");
    const menu = async (name) => {
      await go("More");
      await go(name, more);
    };
    const show = async () => {
      await menu("Plugins");
      await expect(sheet).toBeVisible();
      await expect(p.locator("dialog[open]")).toHaveCount(1);
    };
    const done = () => go("Done", sheet);
    const feature = (name) => sheet.getByRole("switch", { name, exact: true });
    const bible = feature("Bible references"),
      daily = feature("Daily notes"),
      focus = feature("Focus sessions");
    const week = button("Week starts on…", sheet),
      calendar = p.locator("#monthPicker");
    const ready = async () => {
      await expect(button("More")).toBeVisible();
      await expect(p.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const reload = async () => {
      await p.reload();
      await ready();
    };
    const today = button("Today's daily note"),
      timer = p.locator("#focusBand [role=timer]");
    const intervals = async (n) =>
      expect(await p.evaluate(() => probe.intervals.size)).toBe(n);
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      await p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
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
    await p.goto(url);
    await ready();
    expect(
      await p.evaluate(() => [
        matchMedia("(pointer: coarse)").matches,
        devicePixelRatio,
      ]),
    ).toEqual([touch, 2]);
    if (process.argv.includes("--focus")) {
      const viewport = p.viewportSize(),
        picker = p.locator("#focusPicker"),
        band = p.locator("#focusBand");
      const schedule = "dotflowy:pilot:focus-settings",
        ambient = "dotflowy:pilot:focus-sound";
      const stored = (key) =>
        p.evaluate((key) => localStorage.getItem(key), key);
      const sessions = () =>
        p.evaluate(() =>
          Object.entries(localStorage).filter(
            ([key]) =>
              key.endsWith(":focus") && key !== "dotflowy:pilot:plugin:focus",
          ),
        );
      const options = button("Focus settings", sheet),
        sounds = feature("Timer sounds");
      const fields = [
        "Focus time",
        "Short break",
        "Long break",
        "Rounds before a long break",
      ].map((label) => sheet.getByLabel(label, { exact: true }));
      const [length, rest, long, rounds] = fields;
      const values = async (numbers) => {
        for (const [i, n] of numbers.entries())
          await expect(fields[i]).toHaveValue(String(n));
      };
      const edit = async (field, n, key = "Enter") => {
        await field.fill(String(n));
        await field.press(key);
      };
      const open = async () => {
        await show();
        await press(options);
        await expect(length).toBeVisible();
      };
      const outside = () =>
        touch ? p.touchscreen.tap(4, 4) : p.mouse.click(4, 4);
      // Playwright's WebKit touchscreen supports taps, not drags.
      const swipe = () =>
        sheet.locator("header").evaluate((header) => {
          for (const [type, clientY] of [
            ["touchstart", 50],
            ["touchend", 160],
          ]) {
            const point = { identifier: 3, clientY };
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.assign(event, {
              touches: type === "touchstart" ? [point] : [],
              changedTouches: [point],
            });
            header.dispatchEvent(event);
          }
        });
      const alert = sheet.getByRole("alert");
      const warning = async (field, max) => {
        await expect(alert).toContainText(new RegExp(field, "i"));
        if (max)
          await expect(alert).toContainText(new RegExp(`1 to ${max}\\b`));
        await expect(alert).toBeInViewport({ ratio: 1 });
        expect(await alert.ariaSnapshot()).toMatch(
          new RegExp(`alert.*${field}`, "is"),
        );
      };
      const cues = () => p.evaluate(() => probe.cues);
      let time = Date.parse("2026-11-09T18:00:00Z");
      const advance = async (seconds) => {
        await p.clock.setFixedTime((time += seconds * 1000));
        await p.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
      };
      // Observe public cue names, but run the shipped library and real Web Audio.
      await p.route(origin + "/cuelume.js", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `
        import {play, unlock} from './cuelume.js?real';
        export {unlock};
        export function playCue(name) { probe.cues.push(name); play(name); }
        export {playCue as play};
      `,
        }),
      );
      await p.addInitScript(() => {
        const store = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (probe.block && key.startsWith("dotflowy:pilot:focus-"))
            throw new DOMException("Full", "QuotaExceededError");
          return store.call(this, key, value);
        };
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if (probe.refuseRead && key === "dotflowy:pilot:focus-settings")
            throw new DOMException("Blocked", "SecurityError");
          return read.call(this, key);
        };
        probe.cues = [];
        probe.tones = probe.loops = 0;
        const playback = new WeakSet();
        window.AudioContext = class extends AudioContext {
          constructor(options) {
            super(options);
            if (options?.latencyHint === "playback") playback.add(this);
          }
        };
        const tone = OscillatorNode.prototype.start,
          loop = AudioBufferSourceNode.prototype.start;
        OscillatorNode.prototype.start = function (...args) {
          tone.apply(this, args);
          if (this.context.state === "running") probe.tones++;
        };
        AudioBufferSourceNode.prototype.start = function (...args) {
          loop.apply(this, args);
          if (this.loop && playback.has(this.context)) probe.loops++;
        };
      });
      await advance(0);
      for (const [location, kind] of [
        [url, "expedition"],
        [pilot, "pilot"],
      ]) {
        const expedition = location === url;
        const setup = async () => {
          if (expedition)
            await press(
              p
                .locator("#tree .line>.rowText [role=textbox]")
                .filter({ hasText: "Dust cover" })
                .first(),
            );
          await menu(expedition ? "Focus session…" : "Focus");
        };
        await p.goto(location);
        await ready();
        await p.evaluate(
          (key) => localStorage.setItem(key, "[0,9,10,13]"),
          schedule,
        );
        await show();
        await shot(kind + "-focus-plugins");
        await press(options);
        await values([25, 5, 15, 4]);
        await expect(sounds).toBeChecked();
        for (const input of [length, rest, long])
          await expect(input).toHaveAccessibleDescription(/minutes/i);
        await shot(kind + "-focus-defaults");
        await length.fill("239");
        await length.press("ArrowUp");
        await expect(length).toHaveValue("240");
        await length.press("Tab");
        await expect(rest).toBeFocused();
        await edit(rest, 2);
        await edit(long, 3);
        await edit(rounds, 12);
        for (const [field, n, previous, label] of [
          [length, 241, 240, "Focus time"],
          [rest, 0, 2, "Short break"],
          [long, 2.5, 3, "Long break"],
          [rounds, 13, 12, "Rounds before a long break"],
        ]) {
          await edit(field, n);
          await expect(field).toHaveValue(String(previous));
          await warning(label, field === rounds ? 12 : 240);
        }
        await shot(kind + "-focus-invalid");
        if (!touch) {
          const cdp = await context.newCDPSession(p);
          const { root } = await cdp.send("DOM.getDocument");
          const { nodeId } = await cdp.send("DOM.querySelector", {
            nodeId: root.nodeId,
            selector: "#plugins output",
          });
          const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
            nodeId,
          });
          const properties = Object.fromEntries(
            nodes[0].properties.map(({ name, value }) => [name, value.value]),
          );
          expect(properties).toMatchObject({ live: "assertive", atomic: true });
          await cdp.detach();
        }
        await edit(rounds, "");
        await values([240, 2, 3, 12]);
        await length.fill("1");
        await length.press("Escape");
        await expect(sheet).toBeHidden();
        expect(await stored(schedule)).toBe("[1,2,3,12]");
        await open();
        await rounds.fill("5");
        await outside();
        await expect(sheet).toBeHidden();
        expect(await stored(schedule)).toBe("[1,2,3,5]");
        if (touch) {
          await open();
          await rounds.fill("6");
          await swipe();
          await expect(sheet).toBeHidden();
          expect(await stored(schedule)).toBe("[1,2,3,6]");
        }
        await open();
        await press(sounds);
        await expect(sounds).not.toBeChecked();
        await rounds.fill("2");
        await done();
        await expect(sheet).toBeHidden();
        await intervals(0);
        expect(await sessions()).toEqual([]);
        expect(await stored(schedule)).toBe("[1,2,3,2]");
        expect(await stored(ambient)).toBeNull();
        await reload();
        await open();
        await values([1, 2, 3, 2]);
        await expect(sounds).not.toBeChecked();
        await p.evaluate(() => (probe.block = true));
        const exits = {
          done,
          escape: () => p.keyboard.press("Escape"),
          outside,
        };
        if (touch) exits.swipe = swipe;
        for (const [path, dismiss] of Object.entries(exits)) {
          await rest.fill("7");
          await dismiss();
          await expect(sheet, `${kind} ${path}`).toBeVisible();
          await expect(rest).toHaveValue("2");
          await warning("Short break");
          await expect(alert).toContainText("previous setting is unchanged");
          expect(await stored(schedule)).toBe("[1,2,3,2]");
          await shot(
            kind + "-focus-failure" + (path === "done" ? "" : "-" + path),
          );
          await dismiss();
          await expect(sheet).toBeHidden();
          await open();
        }
        console.log(
          name,
          kind,
          Object.keys(exits).join("/"),
          "refused edit visible, previous setting retained, second dismissal closed",
        );
        await press(sounds);
        await expect(sounds).not.toBeChecked();
        await warning("Timer sounds");
        await shot(kind + "-focus-sound-failure");
        await p.evaluate(() => (probe.block = false));
        await press(focus);
        await expect(options).toBeDisabled();
        await press(focus);
        await done();
        await p.evaluate(() => (probe.refuseRead = true));
        await open();
        await expect(rest).toBeDisabled();
        await expect(sounds).toBeDisabled();
        await expect(sheet.getByRole("alert")).not.toBeEmpty();
        await done();
        await p.evaluate(() => (probe.refuseRead = false));
        await setup();
        await expect(button("Timer", picker)).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await go("Pomodoro", picker);
        await expect(
          picker.getByLabel("Focus time", { exact: true }),
        ).toHaveValue("1");
        await expect(
          picker.getByLabel("Focus time", { exact: true }),
        ).toHaveAccessibleDescription(/minutes/i);
        await picker.getByLabel("Short break", { exact: true }).fill("8");
        await go("Cancel", picker);
        await open();
        await values([1, 2, 3, 2]);
        await done();
        await setup();
        await go("Pomodoro", picker);
        await go("Clock tick", picker);
        await shot(kind + "-focus-picker");
        await go("Start focus session", picker);
        await expect(timer).toHaveText("1:00");
        await expect.poll(() => p.evaluate(() => probe.loops)).toBe(1);
        const started = await sessions(),
          music = await stored(ambient);
        expect(started).toHaveLength(1);
        expect(JSON.parse(music)).toMatchObject({
          sound: "tick",
          autoStart: true,
        });
        await open();
        await edit(length, 6);
        await edit(rest, 9);
        await edit(rounds, 1);
        expect(await sessions()).toEqual(started);
        expect(await stored(ambient)).toBe(music);
        await done();
        await expect(button("Pause Clock tick", band)).toBeVisible();
        await advance(60);
        await expect(timer).toHaveText("2:00");
        expect(await cues()).toEqual([]);
        await open();
        await press(sounds);
        await expect(sounds).toBeChecked();
        await done();
        await advance(120);
        await expect(button("Start round 2", band)).toBeVisible();
        expect(await cues()).toEqual(["ready"]);
        await expect
          .poll(() => p.evaluate(() => probe.tones))
          .toBeGreaterThan(0);
        await advance(2);
        await go("Start round 2", band);
        await expect(timer).toHaveText("1:00");
        await advance(60);
        await expect(timer).toHaveText("3:00");
        expect(await cues()).toEqual(["ready", "attention"]);
        await go(expedition ? "End session" : "Done", band);
        expect(await cues()).toEqual(["ready", "attention", "success"]);
        const draft = band.locator("input,textarea");
        await draft.fill("Keep my rough notes.");
        const reflection = await sessions();
        await open();
        await expect(focus).toBeDisabled();
        await edit(long, 4);
        await p.emulateMedia({ colorScheme: "dark", contrast: "more" });
        await shot(kind + "-focus-draft");
        await p.setViewportSize({ width: 320, height: 568 });
        await sounds.scrollIntoViewIfNeeded();
        await expect(sounds).toBeInViewport({ ratio: 1 });
        await shot(kind + "-focus-narrow");
        await p.setViewportSize({ width: 466, height: 288 });
        await press(rounds);
        await expect(rounds).toBeInViewport({ ratio: 1 });
        await edit(rounds, 13);
        await warning("Rounds before a long break", 12);
        await shot(kind + "-focus-short");
        await p.evaluate(() => (probe.block = true));
        await edit(length, 15);
        await warning("Focus time");
        await p.evaluate(() => (probe.block = false));
        await edit(rounds, 3);
        await p.setViewportSize(viewport);
        await p.emulateMedia({
          colorScheme: "light",
          contrast: "no-preference",
        });
        await done();
        expect(await sessions()).toEqual(reflection);
        await reload();
        await expect(draft).toHaveValue("Keep my rough notes.");
        await go("Skip", band);
        await go("Discard");
        await setup();
        await expect(button("Pomodoro", picker)).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(
          picker.getByLabel("Focus time", { exact: true }),
        ).toHaveValue("6");
        await expect(button("Clock tick", picker)).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await go("Off", picker);
        await go("Timer", picker);
        await picker.getByLabel("Minutes", { exact: true }).fill("1");
        await go("Start focus session", picker);
        await advance(60);
        await expect(band).toHaveAttribute("data-expired", "");
        expect(await cues()).toEqual(["attention"]);
        expect(await p.evaluate(() => probe.loops)).toBe(0);
        await advance(3);
        expect(await cues()).toEqual(["attention"]);
        await go("+5 min", band);
        await advance(300);
        expect(await cues()).toEqual(["attention", "attention"]);
        await open();
        await press(sounds);
        await done();
        await go(expedition ? "End session" : "Done", band);
        expect(await cues()).toEqual(["attention", "attention"]);
        await go("Skip", band);
        await reload();
        await p.evaluate(() => {
          window.AudioContext = class {
            constructor() {
              throw new Error("Audio blocked");
            }
          };
        });
        await open();
        await press(sounds);
        await done();
        await setup();
        await go("Start focus session", picker);
        await advance(60);
        await expect(band).toHaveAttribute("data-expired", "");
        await go(expedition ? "End session" : "Done", band);
        await expect(draft).toBeEditable();
        expect(await p.evaluate(() => probe.tones)).toBe(0);
        await go("Skip", band);
        await p.goto(location + "&focus=off");
        await ready();
        await show();
        await expect(options).toBeDisabled();
        await done();
        await p.evaluate(() => {
          for (const key of Object.keys(localStorage))
            if (key.startsWith("dotflowy:pilot:focus-"))
              localStorage.removeItem(key);
        });
        console.log(
          name,
          kind,
          "Focus settings, validation, refused writes, ambient/alerts, active schedule, draft and link restriction passed",
        );
      }
      expect(errors).toEqual([]);
      return;
    }
    await press(button("Zoom in: Field notes 🌙").first());
    await go("More");
    const present = button("Present this page", more),
      plugins = button("Plugins", more);
    await expect(present).toBeInViewport({ ratio: 1 });
    await expect(plugins).toBeInViewport({ ratio: 1 });
    await shot("zoom-more");
    const row = await plugins.boundingBox(),
      page = await present.boundingBox();
    const gap = row.y - page.y - page.height;
    await press(plugins);
    await press(bible);
    const tracks = [];
    for (const [colorScheme, contrast] of [
      ["light", "no-preference"],
      ["dark", "no-preference"],
      ["dark", "more"],
    ]) {
      await p.emulateMedia({ colorScheme, contrast });
      await expect
        .poll(() =>
          p.evaluate(() => [
            document.documentElement.classList.contains("dark"),
            matchMedia("(prefers-contrast: more)").matches,
          ]),
        )
        .toEqual([colorScheme === "dark", contrast === "more"]);
      await sheet.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
      await shot(
        `mixed-${colorScheme}${contrast === "more" ? "-contrast" : ""}`,
      );
      const track = await bible.evaluate((el) => {
        const box = el.lastElementChild,
          style = getComputedStyle(box);
        const ctx = document.createElement("canvas").getContext("2d");
        function rgba(color) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        }
        const sample = document.createElement("span");
        sample.style.color = "var(--control-border)";
        el.parentElement.after(sample);
        const edge = rgba(getComputedStyle(sample).color);
        sample.remove();
        return {
          fill: rgba(style.backgroundColor),
          border: rgba(style.borderColor),
          edge,
          thumb: rgba(getComputedStyle(box, ":before").backgroundColor),
        };
      });
      tracks.push(track);
      console.log(name, colorScheme, contrast, JSON.stringify(track));
    }
    console.log(name, "page / Plugins gap", gap);
    for (const [i, { fill, border, edge, thumb }] of tracks.entries()) {
      expect(fill).toEqual(
        i === 0 ? [229, 229, 229, 255] : [255, 255, 255, 31],
      );
      expect(border).toEqual(edge);
      expect(thumb).not.toEqual(fill);
    }
    expect(gap).toBeGreaterThanOrEqual(12);
    await p.emulateMedia({ colorScheme: "light", contrast: "no-preference" });
    await press(bible);
    await done();
    await go("More");
    expect(await plugins.locator("svg path").getAttribute("d")).toBe(
      PuzzleIcon[0][1].d,
    );
    const glyph = await plugins.locator("svg").boundingBox(),
      play = await present.locator("svg").boundingBox();
    expect(glyph.x).toBe(play.x);
    expect(glyph.width).toBe(play.width);
    await expect(plugins.locator("svg")).toHaveCSS("stroke-width", "1.5px");
    await p.keyboard.press("Escape");
    await go("Home");
    await go("More");
    await expect(button("Plugins", more)).toBeVisible({ timeout: 1200 });
    await button("Plugins", more).scrollIntoViewIfNeeded();
    await shot("more");
    await go("Plugins", more);
    await expect(sheet).toHaveAccessibleName("Plugins");
    await expect(sheet.getByRole("switch")).toHaveCount(4);
    await expect(sheet).not.toContainText("route.bible");
    for (const control of [bible, daily, feature("Embeds"), focus])
      await expect(control).toBeChecked();
    await expect(week).toBeInViewport({ ratio: 1 });
    await press(week);
    await expect(
      calendar.getByRole("group", { name: "Week starts on" }),
    ).toBeVisible();
    await go("Close", calendar);
    await shot("settings");
    await done();
    await expect(button("More")).toBeFocused();

    const dust = p
      .locator("#tree .line>.rowText [role=textbox]")
      .filter({ hasText: "Dust cover" });
    await press(dust);
    await dust.evaluate((el) => {
      const text = document
        .createTreeWalker(el, NodeFilter.SHOW_TEXT)
        .nextNode();
      getSelection().setBaseAndExtent(text, 4, text, 1);
    });
    await show();
    await press(bible);
    await press(bible);
    await p.keyboard.press("Escape");
    await expect(dust).toBeFocused();
    expect(await p.evaluate(() => String(getSelection()))).toBe("ust");
    await dust.dispatchEvent("compositionstart");
    await go("More");
    await expect(more).toBeHidden();
    await dust.dispatchEvent("compositionend");
    await show();
    await (touch ? p.touchscreen.tap(10, 10) : p.mouse.click(10, 10));
    await expect(sheet).toBeHidden();
    const text = "Dust cover · John 3:16 · [[2027-01-12]]";
    await dust.fill(text);
    await dust.blur();
    await ready();
    await press(button("Show mirror children").first());
    const refs = p.locator('#tree .atom[data-kind="4"]'),
      dates = p.locator('#tree time[datetime="2027-01-12"]');
    await expect(refs).toHaveCount(2);
    await expect(dates).toHaveCount(2);
    await show();
    await press(bible);
    await expect(refs).toHaveCount(0);
    await expect(dates).toHaveCount(2);
    await press(daily);
    await expect(dates).toHaveCount(0);
    await press(focus);
    await shot("disabled");
    await done();
    await expect(dust).toHaveText(text);
    await expect(today).toBeHidden();
    await go("More");
    await expect(button("Focus session…", more)).toBeHidden();
    await expect(button("Go to date", more)).toBeHidden();
    await go("Week starts on…", more);
    await expect(p.locator("#weekStart")).toBeVisible();
    await go("Close", p.locator("#monthPicker"));
    await reload();
    await expect(refs).toHaveCount(0);
    await expect(dates).toHaveCount(0);
    await expect(today).toBeHidden();
    await show();
    for (const control of [bible, daily, focus]) {
      await expect(control).not.toBeChecked();
      await press(control);
    }
    for (let i = 0; i < 2; i++)
      for (const control of [daily, focus]) {
        await press(control);
        await press(control);
      }
    await done();
    await expect(today).toBeVisible();
    await expect(refs).toHaveCount(1);
    await expect(dates).toHaveCount(1);
    await expect(dust).toHaveText(text);
    for (const id of [
      "plugins",
      "week",
      "emptyDay",
      "today",
      "dayDraft",
      "focusPicker",
      "focusBand",
      "discardReflection",
    ])
      await expect(p.locator("#" + id)).toHaveCount(1);
    expect(await p.evaluate(() => probe.rollovers)).toBe(1);
    await menu("Go to date");
    await expect(p.locator("#monthPicker")).toHaveCount(1);
    await go("Close", p.locator("#monthPicker"));
    const capture = p.locator("#capture"),
      quick = () => (touch ? menu("Quick add") : go("Quick add"));
    await quick();
    await expect(button("Choose destination")).toContainText("Today");
    await capture.locator("textarea").fill("Keep the route map.");
    await go("Keep draft", capture);
    await show();
    await press(daily);
    await done();
    await reload();
    await quick();
    await expect(capture.locator("textarea")).toHaveValue(
      "Keep the route map.",
    );
    await expect(capture).toContainText("Daily notes is off");
    await expect(button("Done", capture)).toBeDisabled();
    await go("Keep draft", capture);
    await show();
    await press(daily);
    await done();
    await quick();
    await expect(button("Choose destination")).toContainText("Today");
    await expect(capture.locator("textarea")).toHaveValue(
      "Keep the route map.",
    );
    await expect(button("Done", capture)).toBeEnabled();
    await capture.locator("textarea").fill("");
    await go("Close", capture);
    console.log(
      name,
      "inline source and mirror, off reload, live re-enable, singleton controls and rollover passed",
    );

    const start = async () => {
      await press(dust);
      await menu("Focus session…");
      await go("Start focus session");
      await expect(timer).toBeVisible();
      await intervals(1);
    };
    await start();
    await show();
    await expect(focus).toContainText("ends your current session");
    await p.evaluate(() => (probe.refuse = true));
    await press(focus);
    await expect(focus).toBeChecked();
    await expect(sheet.getByRole("alert")).toContainText("unchanged");
    await intervals(1);
    await shot("storage");
    await p.evaluate(() => (probe.refuse = false));
    await press(focus);
    await expect(timer).toHaveCount(0);
    await intervals(0);
    await press(focus);
    await done();
    await expect(p.locator(".focusPie")).toHaveCount(0);
    await start();
    await go("End session");
    await intervals(0);
    const reflection = p.locator("#focusBand textarea");
    await reflection.fill("Check the weather before the next hike.");
    await reload();
    await show();
    await expect(focus).toBeDisabled();
    await expect(focus).toContainText("Save or skip your reflection");
    await p.emulateMedia({ colorScheme: "dark" });
    await shot("reflection");
    await done();
    await expect(reflection).toHaveValue(
      "Check the weather before the next hike.",
    );
    await go("Skip");
    await go("Discard");
    await p.emulateMedia({ colorScheme: "light" });
    console.log(
      name,
      "Focus failed persistence, end/restart, reflection reload and refusal passed",
    );

    const entry = p.locator("#emptyDay textarea");
    await press(today);
    await expect(entry).toBeVisible();
    await show();
    await expect(daily).toContainText("returns you to Home");
    await press(daily);
    await done();
    await expect(entry).toBeHidden();
    await expect(p.locator("#week")).toBeHidden();
    await expect(dust).toBeVisible();
    await expect(button("Back")).toBeHidden();
    await show();
    await press(daily);
    await done();
    await press(today);
    await p.evaluate(() => (probe.rejectDay = true));
    await entry.fill("Pack two blankets.");
    await expect(p.locator("#dayRecovery")).toBeVisible();
    await show();
    await expect(daily).toBeDisabled();
    await expect(daily).toContainText("Save or clear");
    await shot("daily");
    await expect(week).toBeDisabled();
    await press(bible);
    await done();
    await expect(entry).toHaveValue("Pack two blankets.");
    await go("Keep draft & go Home");
    await show();
    await expect(daily).toBeDisabled();
    await expect(week).toBeDisabled();
    await done();
    await p.evaluate(() => (probe.rejectDay = false));
    await go("Review entry");
    await expect(entry).toHaveValue("Pack two blankets.");
    await go("Retry entry");
    await ready();
    await expect(entry).toBeHidden();
    const note = p
      .locator("#tree [role=textbox]")
      .filter({ hasText: "Pack two blankets." });
    await expect(note).toHaveCount(1);
    await show();
    await expect(daily).toBeEnabled();
    await press(daily);
    await done();
    await expect(note).toHaveCount(1);
    await expect(p.locator("#week")).toBeHidden();
    await expect(today).toBeHidden();
    // The outline, not a plugin preference, owns week start. Check an independent
    // tab's persisted view, then refuse its stale write after Undo in this one.
    await show();
    await expect(button("Daily settings", sheet)).toBeDisabled();
    await shot("week-off");
    await press(week);
    await expect(button("Monday", calendar)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button("Monday", calendar)).toBeFocused();
    await go("Sunday", calendar);
    await expect(button("Sunday", calendar)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button("Sunday", calendar)).toBeEnabled();
    await ready();
    await shot("week-sunday");
    await go("Close", calendar);
    await done();
    await expect(note).toHaveCount(1);
    await expect(today).toBeHidden();
    const peer = await context.newPage();
    await peer.goto(url);
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await go("More", peer);
    await go("Plugins", peer);
    await go("Week starts on…", peer);
    await expect(button("Sunday", peer)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button("Sunday", peer)).toBeFocused();
    await go("Undo");
    await ready();
    await expect(note).toHaveCount(1);
    await expect(today).toBeHidden();
    await go("Monday", peer);
    await expect(
      peer.getByRole("group", { name: "Week starts on" }).getByRole("alert"),
    ).toBeVisible();
    await expect(button("Sunday", peer)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await peer.reload();
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await go("More", peer);
    await go("Week starts on…", peer);
    await expect(button("Monday", peer)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await peer.close();
    await menu("Week starts on…");
    await expect(button("Monday", calendar)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await shot("week-undone");
    await go("Close", calendar);
    console.log(
      name,
      "Daily off: Plugins → Sunday, persisted in peer tab, Undo, stale refusal, Monday on reload via More passed",
    );
    await show();
    await press(daily);
    await press(bible);
    await done();
    await expect(p.locator("#week")).toBeVisible();
    await go("Home");
    await menu("Go to date");
    await press(
      p.locator("#monthPicker [data-day-key]:not([data-today])").first(),
    );
    await expect(entry).toBeVisible();
    await press(today);
    await expect(note).toHaveCount(1);
    await expect(entry).toBeVisible();
    await show();
    await press(daily);
    await done();
    await expect(button("Add bullet")).toBeVisible();
    await go("Back");
    await expect(dust).toBeVisible();
    await expect(entry).toBeHidden();
    await expect(button("Back")).toBeHidden();
    await show();
    await press(daily);
    await done();
    await reload();
    await expect(note).toHaveCount(1);
    await expect(today).toBeVisible();
    console.log(
      name,
      "empty date, refused Daily entry, parked draft, retry and saved day passed",
    );

    await p.goto(url + "&bible=off&daily=off&focus=off");
    await ready();
    await show();
    for (const control of [bible, daily, focus]) {
      await expect(control).not.toBeChecked();
      await expect(control).toBeDisabled();
      await expect(control).toContainText("Off for this link");
    }
    await expect(week).toBeEnabled();
    await expect(button("Daily settings", sheet)).toBeDisabled();
    await shot("locked");
    await done();
    await expect(today).toBeHidden();
    await expect(refs).toHaveCount(0);
    await p.goto(url);
    await ready();
    await show();
    for (const control of [bible, daily, focus])
      await expect(control).toBeChecked();
    await p.evaluate(() =>
      history.replaceState(null, "", location.href + "#changed"),
    );
    await press(bible);
    await expect(bible).toBeChecked();
    await expect(sheet.getByRole("alert")).toContainText("unchanged");
    await done();
    for (const restriction of [
      "&daily=off&daily=on",
      "&unknown",
      "&sync",
      "&lab",
      "#other",
    ]) {
      await p.goto(url + restriction);
      await ready();
      await go("More");
      await expect(button("Plugins", more)).toBeHidden();
      await go("Close", more);
    }
    await p.goto(pilot);
    await ready();
    await show();
    await expect(sheet.getByRole("switch")).toHaveCount(4);
    await expect(week).toHaveCount(0);
    await expect(feature("Embeds")).toBeChecked();
    await expect(bible).toContainText("route.bible");
    await press(daily);
    await done();
    await expect(today).toBeHidden();
    await show();
    await press(daily);
    await done();
    await expect(today).toBeVisible();
    await p.addInitScript(() => {
      const instantiate = WebAssembly.instantiateStreaming;
      WebAssembly.instantiateStreaming = async (...args) => {
        const { instance } = await instantiate(...args);
        const {
          blood_ios_day_blank: _day,
          blood_ios_reflection: _reflection,
          ...exports
        } = instance.exports;
        return { instance: { exports } };
      };
    });
    await p.goto(url);
    await ready();
    await expect(today).toBeHidden();
    await show();
    await expect(sheet.getByRole("switch")).toHaveCount(2);
    await expect(bible).toBeChecked();
    await expect(feature("Embeds")).toBeChecked();
    await done();
    await go("More");
    await expect(button("Focus session…", more)).toBeHidden();
    await expect(button("Go to date", more)).toBeHidden();
    expect(errors).toEqual([]);
    console.log(
      name,
      "URL restrictions, ordinary pilot and unavailable WASM capabilities passed",
    );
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
