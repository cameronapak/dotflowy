const { chromium, webkit, devices, expect } = require("@playwright/test");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const engine = process.argv[2] === "webkit" ? webkit : chromium,
  touch = engine === webkit;
const path = process.argv[3] || ".",
  dist = join(__dirname, path, "../web");
const shots = join(__dirname, path, "anchor");
mkdirSync(shots, { recursive: true });
const site = "https://focus.test";
(async () => {
  const b = await engine.launch();
  try {
    const c = await b.newContext({
      serviceWorkers: "block",
      deviceScaleFactor: 2,
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
    });
    c.setDefaultTimeout(5000);
    await c.route("**/*", (r) => {
      const u = new URL(r.request().url());
      return u.origin === site
        ? r.fulfill({ path: join(dist, u.pathname) })
        : r.abort();
    });
    const p = await c.newPage();
    let t = Date.parse("2026-12-30T20:00:00Z");
    const adv = (s) => p.clock.setFixedTime((t += s * 1000));
    await adv(0);
    const btn = (n) => p.getByRole("button", { name: n, exact: true });
    const press = (x) => (touch ? x.tap() : x.click());
    const box = (n) => p.getByRole("textbox", { name: n, exact: true });
    const band = p.locator("#focusBand");
    const saved = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    const show = async (tag) => {
      await p.evaluate(
        () =>
          new Promise((resolve) => {
            const layout = new ResizeObserver(() => {
              layout.disconnect();
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              );
            });
            layout.observe(document.querySelector("main"));
          }),
      );
      const m = await p.evaluate(() => {
        const main = document.querySelector("main"),
          floor = main.querySelector("header").getBoundingClientRect().bottom,
          end = main.getBoundingClientRect().bottom;
        const sel = getSelection(),
          field = document.activeElement,
          caret = sel.rangeCount && sel.getRangeAt(0).getBoundingClientRect();
        const rect = (e) => e && [e.top, e.bottom].map(Math.round).join("-");
        return [
          innerWidth,
          innerHeight,
          Math.round(main.scrollTop),
          rect({ top: floor, bottom: end }),
          field.ariaLabel,
          rect(field.getBoundingClientRect()),
          rect(caret),
          [...document.querySelectorAll("#tree .line")]
            .filter(
              (e) =>
                e.getBoundingClientRect().bottom > floor &&
                e.getBoundingClientRect().top < end,
            )
            .map((e) => e.dataset.id + ":" + rect(e.getBoundingClientRect()))
            .join(", "),
        ];
      });
      console.log(tag, JSON.stringify(m));
      await p.screenshot({ path: join(shots, `${engine.name()}-${tag}.png`) });
    };
    await p.goto(site + "/index.html?pilot&local&expedition");
    await saved();
    const task = box("Edit source 9");
    await press(task);
    await task.fill(
      "Draft the quarterly planning summary for the engineering leadership group\nand send it to Priya, Marcus and the finance team before Thursday afternoon",
    );
    await saved();
    await press(btn("More"));
    await press(btn("Focus session…"));
    await press(btn("Start focus session"));
    await p.setViewportSize({ width: 320, height: 568 });
    const editor = box("Edit source 2");
    await press(editor);
    await show("editing");
    await adv(1530);
    await expect(band).toContainText("Time is up");
    await show("expired");
    await p.setViewportSize({ width: 466, height: 288 });
    await show("short");
    await p.keyboard.type("x");
    await show("typed");
    await saved();
    // Locator.click/tap scrolls the sticky header's parent to the top, even
    // when the button is already visible. Press its visible center instead.
    const extend = btn("+5 min");
    await expect(extend).toBeInViewport({ ratio: 1 });
    const { x, y, width, height } = await extend.boundingBox();
    if (touch) await p.touchscreen.tap(x + width / 2, y + height / 2);
    else await p.mouse.click(x + width / 2, y + height / 2);
    await expect(band.getByRole("timer")).toHaveText("5:00");
    await show("extended");
    const visible = async () => {
      await expect(editor).toBeFocused();
      expect(
        await editor.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            main = el.closest("main");
          return (
            r.top >=
              main.querySelector("header").getBoundingClientRect().bottom &&
            r.bottom <= main.getBoundingClientRect().bottom
          );
        }),
      ).toBe(true);
    };
    await visible();
    await editor.focus();
    await editor.press("End");
    await show("before-expiry");
    await adv(310);
    await expect(band).toContainText("Time is up");
    await show("short-expired");
    await visible();
    await p.setViewportSize({ width: 320, height: 568 });
    await box("Edit source 3").fill("Watch the trail for snow. ".repeat(14));
    await saved();
    await p.evaluate(() => document.activeElement.blur());
    await show("blur");
    await p.evaluate(() => {
      const m = document.querySelector("main");
      m.scrollTop +=
        document.querySelector('.line[data-index="5"]').getBoundingClientRect()
          .top -
        m.querySelector("header").getBoundingClientRect().bottom +
        4;
    });
    await show("read-320");
    await p.setViewportSize({ width: 466, height: 288 });
    await show("read-short");
    await p.setViewportSize({ width: 320, height: 568 });
    await show("read-return");
    // Force a new editor and a deliberate scroll between resize and the
    // deferred restore. The old reading position must no longer win.
    await editor.evaluate((field) => {
      const main = field.closest("main"),
        row = field.closest(".line");
      window.addEventListener(
        "resize",
        () => {
          field.focus({ preventScroll: true });
          field.blur();
          const layout = new ResizeObserver(() => {
            layout.disconnect();
            main.scrollTop +=
              row.getBoundingClientRect().top -
              main.querySelector("header").getBoundingClientRect().bottom +
              5;
          });
          layout.observe(main);
        },
        { once: true },
      );
    });
    await p.setViewportSize({ width: 466, height: 288 });
    await show("changed-anchor");
    const error = await editor.evaluate((field) =>
      Math.abs(
        field.closest(".line").getBoundingClientRect().top -
          document.querySelector("main>header").getBoundingClientRect().bottom +
          5,
      ),
    );
    console.log("changed anchor error", error);
    expect(error).toBeLessThanOrEqual(1);
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
