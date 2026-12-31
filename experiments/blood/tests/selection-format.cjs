// node selection-format.cjs [--capture] [chromium|webkit]
// Focused selection formatting regression: desktop keeps one floating capsule
// with space above the row; touch keeps one keyboard-anchored bar that swaps
// edit actions for format actions, including keyboard-activated Italic after
// Undo/Redo on WebKit. Private fixture, routed from this copy only.
// --capture writes renders to BLOOD_ARTIFACTS or tests/captures.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync, mkdirSync } = require("node:fs");
const dist = join(__dirname, "../web"),
  origin = "https://actions.test",
  url = origin + "/?pilot&local&expedition",
  captureDir = process.env.BLOOD_ARTIFACTS || join(__dirname, "captures");

async function check(engine) {
  const touch = engine === webkit,
    name = engine.name(),
    browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(6000);
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url()),
        file = u.pathname.slice(1) || "index.html",
        path = join(dist, file);
      return u.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(path) &&
        route.request().method() === "GET"
        ? route.fulfill({ path })
        : route.abort();
    });
    const p = await context.newPage();
    await p.goto(url);
    await expect(p.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    const press = (el) => (touch ? el.tap() : el.click());
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const selected = () => p.evaluate(() => String(getSelection()));
    const torch = p
      .locator("#tree")
      .getByRole("textbox")
      .filter({ hasText: "Red torch" })
      .first();
    const selectAll = () =>
      torch.evaluate((el) => {
        const range = document.createRange(),
          sel = getSelection();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      });
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      expect(
        await p.evaluate(() =>
          [...document.querySelectorAll("main,main>header")]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
      ).toEqual([]);
      if (process.argv.includes("--capture")) {
        mkdirSync(captureDir, { recursive: true });
        await p.screenshot({
          path: join(captureDir, `${name}-selection-format-${tag}.png`),
          clip: touch
            ? { x: 0, y: 0, width: p.viewportSize().width, height: 422 }
            : undefined,
        });
      }
    };

    if (!touch) {
      expect(
        await p.evaluate(() => matchMedia("(pointer: fine)").matches),
      ).toBe(true);
      const bar = p.locator("#formatBar");
      await press(torch);
      await expect(bar).toBeHidden();
      await selectAll();
      await expect(bar).toBeVisible();
      await expect(
        p.getByRole("toolbar", { name: "Format selection", exact: true }),
      ).toHaveCount(1);
      await expect(p.locator("#editingBar")).toHaveCount(0);
      // One capsule above the whole row, clear of its top edge and the header.
      const room = await torch.evaluate((el) => {
        const row = el.closest(".line").getBoundingClientRect(),
          bar = document.querySelector("#formatBar").getBoundingClientRect(),
          header = document
            .querySelector("main>header")
            .getBoundingClientRect();
        return {
          above: bar.bottom <= row.top - 6,
          clear: bar.top >= header.bottom,
        };
      });
      expect(room.above).toBe(true);
      expect(room.clear).toBe(true);
      const bold = button("Bold", bar),
        italic = button("Italic", bar);
      await press(bold);
      await expect(torch).toHaveText("**Red torch**");
      await expect(bold).toHaveAttribute("aria-pressed", "true");
      expect(await selected()).toBe("Red torch");
      await press(italic);
      await expect(torch).toHaveText("***Red torch***");
      await expect(italic).toHaveAttribute("aria-pressed", "true");
      expect(await selected()).toBe("Red torch");
      await shot("format");
      await p.evaluate(() => getSelection().collapseToEnd());
      await expect(bar).toBeHidden();
      await p.keyboard.press("ControlOrMeta+a");
      await p.keyboard.insertText(
        "Red torch " + "along the trail ".repeat(120) + "camp",
      );
      for (let i = 0; i < 4; i++) await p.keyboard.press("Shift+ArrowLeft");
      expect(await selected()).toBe("camp");
      await expect(bar).toBeVisible();
      const gap = await bar.evaluate((el) => {
        const word = getSelection().getRangeAt(0).getBoundingClientRect();
        return word.top - el.getBoundingClientRect().bottom;
      });
      expect(gap).toBeGreaterThanOrEqual(7);
      expect(gap).toBeLessThanOrEqual(9);
      await shot("wrapped");
    } else {
      expect(
        await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
      expect(
        await p.evaluate(() => matchMedia("(pointer: fine)").matches),
      ).toBe(false);
      const bar = p.locator("#editingBar");
      await expect(bar).toBeHidden();
      await press(torch);
      await expect(torch).toBeFocused();
      // Keyboard closed: focus alone never shows the strip (DESIGN.md).
      await expect(bar).toBeHidden();
      await p.evaluate(() => {
        Object.defineProperty(visualViewport, "height", {
          configurable: true,
          value: 422,
        });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute("data-mode", "edit");
      await expect(bar).toHaveAccessibleName("Outline editing");
      await expect(button("Indent", bar)).toBeVisible();
      await expect(button("Bold", bar)).toHaveCount(0);
      await expect(p.locator("#formatBar")).toHaveCount(0);
      await shot("edit");

      await selectAll();
      await expect(bar).toHaveAttribute("data-mode", "format");
      await expect(bar).toHaveAccessibleName("Format selection");
      for (const label of [
        "Bold",
        "Italic",
        "Strikethrough",
        "Underline",
        "Highlight",
        "Spoiler",
        "Link",
      ])
        await expect(button(label, bar)).toBeVisible();
      await expect(button("Indent", bar)).toHaveCount(0);
      await expect(p.locator("#formatBar")).toHaveCount(0);
      const boxes = await bar.locator("button").evaluateAll((els) =>
        els
          .filter((el) => getComputedStyle(el).display !== "none")
          .map((el) => {
            const box = el.getBoundingClientRect();
            return [box.width, box.height];
          }),
      );
      expect(boxes).toHaveLength(7);
      expect(boxes.every(([w, h]) => w >= 44 && h >= 44)).toBe(true);
      const geometry = await p.evaluate(() => {
        const bar = document
            .querySelector("#editingBar")
            .getBoundingClientRect(),
          main = document.querySelector("main").getBoundingClientRect();
        return {
          top: bar.top,
          bottom: bar.bottom,
          mainBottom: main.bottom,
          visible: visualViewport.height,
        };
      });
      expect(geometry.top).toBeGreaterThanOrEqual(0);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.visible);
      expect(geometry.mainBottom).toBeLessThanOrEqual(geometry.top + 1);

      const bold = button("Bold", bar);
      await press(bold);
      await expect(torch).toHaveText("**Red torch**");
      await expect(bold).toHaveAttribute("aria-pressed", "true");
      expect(await selected()).toBe("Red torch");
      await shot("format");

      // Undo/Redo through the header buttons; format mode and the selection
      // return before the next action.
      await press(button("Undo"));
      await expect(torch).toHaveText("Red torch");
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute("data-mode", "format");
      await expect(bar).toHaveAccessibleName("Format selection");
      expect(await selected()).toBe("Red torch");
      await press(button("Redo"));
      await expect(torch).toHaveText("**Red torch**");
      await expect(bar).toHaveAttribute("data-mode", "format");
      expect(await selected()).toBe("Red torch");

      // Keyboard activation of Italic after Undo/Redo. WebKit previously
      // failed intermittently when focus moved to the format button.
      const italic = button("Italic", bar);
      await italic.focus();
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute("data-mode", "format");
      await p.keyboard.press("Enter");
      await expect(torch).toHaveText("***Red torch***");
      await expect(italic).toHaveAttribute("aria-pressed", "true");
      await expect(bold).toHaveAttribute("aria-pressed", "true");
      expect(await selected()).toBe("Red torch");
      await expect(bar).toHaveAttribute("data-mode", "format");
      await shot("final");

      await p.evaluate(() => getSelection().collapseToEnd());
      await expect(bar).toHaveAttribute("data-mode", "edit");
      await expect(bar).toHaveAccessibleName("Outline editing");
      await expect(button("Indent", bar)).toBeVisible();
      await expect(button("Bold", bar)).toHaveCount(0);
      await expect(p.locator("#formatBar")).toHaveCount(0);
    }
    expect(errors).toEqual([]);
    console.log(
      name,
      touch
        ? "single keyboard bar edit/format swap, 44px targets, Undo/Redo and keyboard Italic passed"
        : "single floating format bar with row/header room passed",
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
