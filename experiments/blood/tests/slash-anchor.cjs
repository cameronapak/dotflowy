// node slash-anchor.cjs [--before] [chromium|webkit]
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync, mkdirSync } = require("node:fs");
const origin = "https://actions.test",
  url = origin + "/?pilot&local&expedition";
const before = process.argv.includes("--before");
const dist = join(__dirname, before ? "untouched" : "../web");
const out = join(__dirname, before ? "before" : "after");
mkdirSync(out, { recursive: true });

async function check(engine, touch) {
  const name = engine.name() + "-" + (touch ? "phone" : "desktop");
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices[engine === webkit ? "iPhone 14" : "Pixel 7"]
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
    await p.clock.setFixedTime(new Date("2031-08-13T03:00:00Z"));
    await p.goto(url);
    const field = p.getByRole("textbox", { name: /^Edit source 12\b/ });
    const list = p.locator("#commands");
    const active = list.locator(":scope > [aria-selected=true]");
    const key = (k) => p.keyboard.press(k);
    const frames = () =>
      p.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
    const shot = async (tag) => {
      await frames();
      await expect(list).toBeInViewport({ ratio: 0.99 });
      await p.screenshot({ path: join(out, `${name}-${tag}.png`) });
    };
    const geometry = async () => {
      await frames();
      return field.evaluate((el) => {
        const c = document.querySelector("#commands"),
          box = c.getBoundingClientRect(),
          row = el.getBoundingClientRect();
        const dir =
          box.bottom <= row.top
            ? "above"
            : box.top >= row.bottom
              ? "below"
              : "overlap";
        const gap =
          dir === "above" ? row.top - box.bottom : box.top - row.bottom;
        return {
          dir,
          left: box.x,
          gap,
          top: box.y,
          bottom: box.bottom,
          rowHeight: row.height,
          scroll: c.scrollTop,
          hidden: c.scrollHeight - c.clientHeight - c.scrollTop,
          up: getComputedStyle(c, "::before").content !== "none",
          down: getComputedStyle(c, "::after").content !== "none",
        };
      });
    };
    const selection = async () => {
      await expect(active).toBeInViewport({ ratio: 0.99 });
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute(
        "aria-activedescendant",
        await active.getAttribute("id"),
      );
      await expect(list.locator(":scope > :not([role=option])")).toHaveCount(0);
    };
    await expect(field).toHaveText("Red torch");
    await expect(p.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await p.evaluate(() => document.fonts.ready);
    expect(await p.evaluate(() => matchMedia("(pointer:coarse)").matches)).toBe(
      touch,
    );
    expect(await p.evaluate(() => devicePixelRatio)).toBe(2);
    if (touch) await field.tap();
    await field.focus();
    await field.evaluate((el) => {
      const s = getSelection();
      s.selectAllChildren(el);
      s.collapseToEnd();
    });
    await p.keyboard.type(" /");
    await expect(active).toHaveAccessibleName("To-do");
    await selection();
    const first = await geometry();
    console.log(name, "/", first);
    await shot("open");
    const steps = [];
    for (const char of "task") {
      await p.keyboard.type(char);
      await selection();
      const g = await geometry();
      steps.push(g);
      console.log(name, char, g.dir, g.left, g.gap, g.up, g.down);
    }
    await shot("task");
    expect(first.hidden).toBeGreaterThan(1);
    expect(first.dir).toBe(touch ? "below" : "above");
    for (const g of steps) {
      expect(g.dir).toBe(first.dir);
      expect(g.left).toBeCloseTo(first.left, 0);
      expect(Math.abs(g.gap - 6)).toBeLessThan(1);
    }
    expect(first).toMatchObject({ up: false, down: true });
    expect(steps.at(-1)).toMatchObject({ up: false, down: false });
    await expect(active).toHaveAccessibleName("To-do");
    for (let i = 0; i < 4; i++) await key("Backspace");
    expect(await geometry()).toMatchObject({
      dir: first.dir,
      up: false,
      down: true,
    });
    await key("ArrowUp");
    await expect(active).toHaveAccessibleName("Delete");
    await expect(active).toHaveAttribute("aria-haspopup", "dialog");
    await selection();
    expect(await geometry()).toMatchObject({ up: true, down: false });
    await shot("end");
    await key("ArrowDown");
    await expect(active).toHaveAccessibleName("To-do");
    await selection();
    expect(await geometry()).toMatchObject({ up: false, down: true });
    if (touch)
      await list.evaluate(
        (el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2),
      );
    else {
      const box = await list.boundingBox();
      await p.mouse.move(box.x + 105, box.y + 65);
      await p.mouse.wheel(0, 52);
    }
    await expect
      .poll(async () => {
        const g = await geometry();
        return [g.up, g.down];
      })
      .toEqual([true, true]);
    await shot("middle");
    await key("ArrowDown");
    await selection();
    await key("ArrowUp");
    await selection();
    if (!touch) {
      await p.setViewportSize({ width: 1000, height: 1200 });
      await expect.poll(async () => (await geometry()).dir).toBe("below");
      await shot("below");
      const below = await geometry();
      console.log(name, "resized", below);
      expect(below.gap).toBeCloseTo(6, 0);
      expect(below.left).not.toBe(first.left);
      await p.keyboard.type("task");
      expect(await geometry()).toMatchObject({
        dir: "below",
        left: below.left,
        up: false,
        down: false,
      });
      await shot("below-task");
      await p.setViewportSize({ width: 1128, height: 657 });
      await expect.poll(async () => (await geometry()).dir).toBe("above");
      expect((await geometry()).left).toBeCloseTo(first.left, 0);
      await key("Enter");
      await expect(list).toBeHidden();
      await expect(
        field.locator("xpath=../..").locator(".taskCheck"),
      ).toBeVisible();
      await key("Control+z");
    } else {
      await key("ArrowUp");
      await p.setViewportSize({ width: 375, height: 420 });
      await selection();
      const resized = await geometry();
      console.log(name, "resized", resized);
      expect(resized.dir).not.toBe("overlap");
      expect(resized).toMatchObject({ up: true, down: false });
      await shot("short");
      await p.setViewportSize({ width: 466, height: 288 });
      await expect
        .poll(async () => (await geometry()).bottom)
        .toBeLessThan(288);
      await selection();
      expect(await geometry()).toMatchObject({
        dir: "below",
        up: true,
        down: false,
      });
      await shot("landscape");
      await key("Escape");
      await p.setViewportSize({ width: 390, height: 664 });
    }
    const lead =
      "Plan 🌙 [sky](https://example.com/a/b) and a long checklist for tomorrow with extra batteries, hiking gear, food, and a red torch ";
    await field.fill(lead + "tail");
    await field.evaluate((el) => {
      const s = getSelection();
      s.selectAllChildren(el);
      s.collapseToEnd();
    });
    for (let n = 0; n < 4; n++) await key("ArrowLeft");
    await p.keyboard.type("/");
    await selection();
    const wrapped = await geometry();
    console.log(name, "wrapped", wrapped);
    expect(wrapped.rowHeight).toBeGreaterThan(first.rowHeight);
    expect(wrapped.dir).not.toBe("overlap");
    await shot("wrapped");
    await p.keyboard.type("task");
    await selection();
    expect(await geometry()).toMatchObject({
      dir: wrapped.dir,
      left: wrapped.left,
      up: false,
      down: false,
    });
    if (touch) await active.tap();
    else await key("Tab");
    await expect(list).toBeHidden();
    await expect(field).toHaveText(lead + "tail");
    await expect(
      field.locator("xpath=../..").locator(".taskCheck"),
    ).toBeVisible();
    expect(errors).toEqual([]);
    console.log(name, "PASS");
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv.includes(engine === webkit ? "chromium" : "webkit"))
      for (const touch of [false, true])
        await check(engine, touch).catch((error) => {
          console.error(error);
          process.exitCode = 1;
        });
})();
