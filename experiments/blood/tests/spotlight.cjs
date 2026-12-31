// node spotlight.cjs [--capture] [chromium|webkit]. Private intercepted origin only.

const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");

const assert = require("node:assert/strict");
const origin = "https://spotlight.test",
  dist = join(__dirname, "../web");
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
    context.setDefaultTimeout(4500);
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
    const p = await context.newPage();
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const tree = p.locator("#tree"),
      main = p.locator("main"),
      note = p.locator("#note");
    const box = (name) => tree.getByRole("textbox", { name, exact: true });
    const trigger = button("More"),
      menu = p.getByRole("dialog", { name: "More", exact: true });
    const toggle = button("Spotlight mode", menu);
    const off = button("Turn off spotlight mode");
    const ready = async () => {
      await expect(trigger).toBeVisible();
      await expect(p.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const open = async (params) => {
      await p.goto(origin + "/index.html?pilot&local" + params);
      await ready();
    };
    const frames = async (ms = 0) =>
      p.evaluate(
        (ms) =>
          new Promise((resolve) => {
            const start = performance.now();
            function tick() {
              if (performance.now() - start > ms)
                requestAnimationFrame(() => resolve());
              else requestAnimationFrame(tick);
            }
            requestAnimationFrame(tick);
          }),
        ms,
      );
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      await frames();
      assert.deepEqual(
        await p.evaluate(() =>
          [...document.querySelectorAll("dialog[open],main,main>header")]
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
    // Avoid an automation scroll to the static position of a sticky button.
    const headerPress = async (el) => {
      const { x, y, width, height } = await el.boundingBox();
      await (touch
        ? p.touchscreen.tap(x + width / 2, y + height / 2)
        : p.mouse.click(x + width / 2, y + height / 2));
    };
    const switchMode = async (on, keyboard = false) => {
      if (keyboard) await trigger.press("Enter");
      else await headerPress(trigger);
      await expect(toggle).toHaveAttribute("aria-pressed", String(!on));
      if (keyboard) await toggle.press("Space");
      else await press(toggle);
      await expect(menu).toBeHidden();
      if (on) await expect(off).toBeVisible();
      else await expect(off).toBeHidden();
      assert.equal(
        await p.evaluate(() => localStorage.getItem("dotflowy:spotlight")),
        String(on),
      );
    };
    const selection = () =>
      p.evaluate(() => [
        String(getSelection()),
        getSelection().anchorOffset,
        getSelection().focusOffset,
      ]);
    const select = async (field) => {
      await field.evaluate((el) => {
        const text = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode();
        getSelection().setBaseAndExtent(text, 4, text, 1);
      });
      await frames();
      return selection();
    };
    const selected = async (field, range) => {
      await expect(field).toBeFocused();
      assert.deepEqual(await selection(), range);
    };
    const full = () =>
      expect
        .poll(() =>
          tree
            .locator(".line")
            .evaluateAll((lines) =>
              lines.every((line) => getComputedStyle(line).opacity === "1"),
            ),
        )
        .toBe(true);
    const read = () =>
      p.evaluate(() => {
        const el = document.activeElement,
          line = el.closest(".inlineChildren>div,.line");
        const main = document.querySelector("main"),
          head = main.querySelector("header").getBoundingClientRect();
        const bounds = main.getBoundingClientRect(),
          rect = line?.getBoundingClientRect();
        const others = [...main.querySelectorAll(".line:not(:focus-within)")];
        return {
          label: el.ariaLabel,
          id: line?.dataset.id,
          offset: main.scrollTop,
          top: rect?.top,
          header: head.bottom,
          gap: rect?.top - head.bottom,
          center: (rect?.top + rect?.bottom - bounds.top - bounds.bottom) / 2,
          lit:
            !!line &&
            getComputedStyle(line).opacity === "1" &&
            others.every((row) => getComputedStyle(row).opacity === "0.3"),
        };
      });
    const aligned = async (field, tag) => {
      await expect(field).toBeFocused();
      try {
        await expect
          .poll(
            async () => {
              const r = await read();
              return r.lit && Math.abs(touch ? r.gap : r.center) < 8;
            },
            { timeout: 1400 },
          )
          .toBe(true);
      } catch (error) {
        console.log(tag, await read());
        throw error;
      }
      const state = await read();
      console.log(
        name,
        tag,
        state.label,
        touch ? "header gap" : "center delta",
        touch ? state.gap : state.center,
      );
    };
    const blur = async () => {
      await p.evaluate(() => document.activeElement.blur());
      await full();
    };
    const scroll = () => main.evaluate((el) => el.scrollTop);
    await open("&expedition");
    assert.equal(
      await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
      touch,
    );
    await expect(off).toBeHidden();
    const dust = box("Edit source 3"),
      first = box("Edit source 1, 2 places"),
      last = box("Edit source 14");
    const before = await scroll();
    await press(dust);
    await frames(240);
    await full();
    assert.equal(await scroll(), before);
    await switchMode(true);
    await aligned(dust, "toggle with caret");
    await headerPress(trigger);
    assert.equal(
      await toggle.evaluate((el) => el.previousElementSibling.ariaLabel),
      "Show completed",
    );
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toBeInViewport({ ratio: 1 });
    assert((await toggle.boundingBox()).height >= (touch ? 44 : 36));
    await full();
    await shot("more");
    await p.keyboard.press("Escape");
    await p.reload();
    await ready();
    await full();
    await expect(first).toBeInViewport();
    await press(first);
    await aligned(first, "first");
    await shot("first");
    await press(dust);
    await aligned(dust, "middle");
    await shot("editing");
    const caret = await selection();
    await headerPress(off);
    await expect(off).toBeHidden();
    await selected(dust, caret);
    await full();
    await switchMode(true);
    await aligned(dust, "resume");
    const range = await select(dust);
    await full();
    assert.deepEqual(range, ["ust", 4, 1]);
    await switchMode(false);
    await selected(dust, range);
    await full();
    await switchMode(true);
    await selected(dust, range);
    await full();
    // Single replacement: subsequent keystrokes form their own Blood undo run.
    await p.keyboard.insertText("ash");
    await expect(dust).toHaveText("Dash cover");
    await ready();
    await switchMode(false);
    await switchMode(true);
    await aligned(dust, "after edit");
    await headerPress(button("Undo"));
    await expect(dust).toHaveText("Dust cover");
    await headerPress(button("Redo"));
    await expect(dust).toHaveText("Dash cover");
    await press(dust);
    await dust.dispatchEvent("compositionstart");
    await headerPress(off);
    await expect(off).toBeVisible();
    await expect(dust).toBeFocused();
    await headerPress(trigger);
    await expect(menu).toBeHidden();
    await expect(dust).toBeFocused();
    await dust.dispatchEvent("compositionend");
    await blur();
    const locked = box("Locked source 5");
    await press(locked);
    await aligned(locked, "locked");
    await expect(locked).not.toBeEditable();
    await shot("locked-reading");
    await p.emulateMedia({ contrast: "more" });
    if (await p.evaluate(() => matchMedia("(prefers-contrast:more)").matches)) {
      await expect(tree.locator(".line:not(:focus-within)").first()).toHaveCSS(
        "opacity",
        "0.85",
      );
      await shot("increased");
    }
    await p.emulateMedia({ contrast: "no-preference" });
    await press(box("Edit source 10"));
    await aligned(box("Edit source 10"), "wrapped sibling");
    await p.emulateMedia({ colorScheme: "dark" });
    await shot("dark");
    await p.emulateMedia({ colorScheme: "light" });
    await blur();
    await shot("reading");
    await press(last);
    await aligned(last, "last");
    await shot("last");
    await blur();
    await shot("blur");
    await press(button("Zoom in: Field notes 🌙").first());
    await expect(tree).not.toHaveAttribute("data-root", "0");
    await full();
    const title = tree.locator("[data-title] [contenteditable]");
    if (touch) {
      const original = p.viewportSize();
      for (const viewport of [{ width: 768, height: 520 }, original]) {
        await p.setViewportSize(viewport);
        await frames();
        assert(
          (await title.boundingBox()).y >=
            (await p.locator("main>header").boundingBox()).height,
        );
      }
    }
    await expect(title).toBeInViewport({ ratio: 1 });
    await press(title);
    await aligned(title, "zoom title");
    await press(dust);
    await aligned(dust, "zoom child");
    await expect(tree.locator(".line[data-title]")).toHaveCSS("opacity", "0.3");
    await shot("zoom");
    if (touch) {
      const original = p.viewportSize();
      for (const width of [320, 375, 390, 430]) {
        await p.setViewportSize({ width, height: 600 });
        await frames();
        const controls = await p
          .locator("main>header button:visible")
          .evaluateAll((buttons) =>
            buttons
              .map((el) => {
                const r = el.getBoundingClientRect();
                return [el.ariaLabel, r.left, r.right, r.height];
              })
              .sort((a, b) => a[1] - b[1]),
          );
        assert.equal(
          controls.length,
          width < 390 ? 7 : 9,
          JSON.stringify(controls),
        );
        assert(
          controls.every(
            ([, l, r, h], i) =>
              l >= 0 &&
              r <= width &&
              h >= 44 &&
              (!i || controls[i - 1][2] <= l),
          ),
          JSON.stringify(controls),
        );
        if (width === 320) await shot("narrow");
      }
      await p.setViewportSize(original);
      await frames();
    }
    await headerPress(button("Back"));
    await expect(tree).toHaveAttribute("data-root", "0");
    await full();
    await press(button("Show mirror children").first());
    const projection = tree.getByRole("group", { name: "Mirror children" }),
      projected = projection.getByRole("textbox").last();
    await press(projected);
    await aligned(projected, "mirror child");
    await expect(tree.locator(".line:focus-within > .rowText")).toHaveCSS(
      "opacity",
      "0.3",
    );
    await shot("mirror");
    await blur();
    await switchMode(false, true);
    await full();
    await expect(trigger).toBeFocused();
    await switchMode(true, true);
    await full();
    await p.emulateMedia({ reducedMotion: "reduce" });
    await press(dust);
    await frames();
    await aligned(dust, "reduced motion");
    assert.equal(
      await tree.evaluate(
        (el) =>
          el
            .getAnimations({ subtree: true })
            .filter((a) => a.transitionProperty === "opacity").length,
      ),
      0,
    );
    if (touch) {
      // Simulate the visual viewport shrinking without resizing layout.
      await p.evaluate(() => {
        Object.defineProperty(visualViewport, "height", {
          configurable: true,
          value: 422,
        });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await frames();
      await aligned(dust, "keyboard viewport");
      assert((await main.boundingBox()).height <= 422);
      await press(last);
      await aligned(last, "last above keyboard");
      await headerPress(off);
      await expect(last).toBeFocused();
      await full();
      await switchMode(true);
      await aligned(last, "re-enable above keyboard");
    }
    console.log(
      name,
      "Expedition default off, menu, reload, selection, edit, undo/redo, IME, locked, blur, scope, mirror and reduced motion passed",
    );

    await p.emulateMedia({ reducedMotion: "no-preference" });
    await open("&scale=120");
    await full();
    const pilotRow = (i) => tree.locator(`.line[data-index="${i}"] .rowText`);
    await press(pilotRow(1));
    await aligned(note, "pilot");
    await shot("pilot");
    const saved = await select(note);
    await switchMode(false);
    await selected(note, saved);
    await switchMode(true);
    await selected(note, saved);
    await headerPress(off);
    await expect(off).toBeHidden();
    await selected(note, saved);
    await switchMode(true);
    await selected(note, saved);
    await p.keyboard.press("ArrowRight");
    // End scrolls the outline in Chromium on macOS and does nothing in WebKit.
    await p.keyboard.press(
      process.platform === "darwin" ? "Meta+ArrowRight" : "End",
    );
    await p.keyboard.press("ArrowRight");
    await expect(note).toContainText("Tripod");
    await aligned(note, "pilot ArrowRight");
    await p.keyboard.press("ArrowLeft");
    await expect(note).toContainText("Packing list");
    await aligned(note, "pilot ArrowLeft");
    await p.keyboard.press("Shift+ArrowDown");
    await full();
    await expect(p.locator("body")).toHaveClass(/ranging/);
    await p.keyboard.press("Escape");
    await expect(p.locator("body")).not.toHaveClass(/ranging/);
    await press(pilotRow(5));
    if (touch)
      await main.evaluate((el) => {
        el.dispatchEvent(new Event("touchmove", { bubbles: true }));
        el.scrollBy(0, 330);
      });
    else {
      await p.mouse.move(440, 310);
      await p.mouse.wheel(0, 330);
    }
    await frames(260);
    const away = await read();
    console.log(name, "manual scroll", away);
    assert(Math.abs(touch ? away.gap : away.center) > 90);
    await expect(note).toBeFocused();
    await main.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(pilotRow(119)).toBeVisible();
    await press(pilotRow(119));
    await aligned(note, "virtual last");
    await note.dispatchEvent("compositionstart");
    await headerPress(trigger);
    await expect(toggle).toBeDisabled();
    await p.keyboard.press("Escape");
    await note.dispatchEvent("compositionend");
    await press(button("Zoom in: Field notes 116"));
    await expect(tree).not.toHaveAttribute("data-root", "0");
    await full();
    await expect(note).toBeInViewport();
    await p.goBack();
    await expect(tree).toHaveAttribute("data-root", "0");
    await expect(note).toContainText("120");
    await expect(note).toBeInViewport();
    const second = await context.newPage();
    await second.goto(origin + "/index.html?pilot&local&expedition&daily=off");
    const peerOff = button("Turn off spotlight mode", second);
    await expect(peerOff).toBeVisible();
    await expect(second.locator("#tree .line").first()).toBeVisible();
    await press(peerOff);
    await expect(off).toBeHidden();
    await second.close();
    await p.bringToFront();
    await switchMode(true, true);
    await switchMode(false);
    await p.reload();
    await ready();
    await expect(off).toBeHidden();
    await main.evaluate((el) => (el.scrollTop = 0));
    await press(pilotRow(1));
    await full();
    assert.deepEqual(errors, []);
    console.log(
      name,
      "pilot cross-outline preference, keyboard traversal, node selection, manual scroll, virtual edge, IME, navigation, disabled reload passed",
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
