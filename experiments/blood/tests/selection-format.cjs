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

    // Home link-aware paste: selected label, single-anchor HTML, bare URL,
    // caret, Undo/Redo and reopen. Synthetic clipboard data, routed locally.
    await p.goto(origin + "/?pilot&local&home");
    const homeReady = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    await homeReady();
    const homeFields = p.locator("#tree").getByRole("textbox");
    await expect(homeFields).toHaveCount(1);
    const root = homeFields.first();
    await root.fill("Read the guide");
    await homeReady();
    const homeRows = () =>
      p
        .locator("#tree .rowText")
        .evaluateAll((els) => els.map((el) => el.dataset.value));
    const homePaste = (data) =>
      p.evaluate((data) => {
        const event = new Event("paste", { bubbles: true, cancelable: true });
        const clipboard = new DataTransfer();
        for (const [type, value] of Object.entries(data))
          clipboard.setData(type, value);
        Object.defineProperty(event, "clipboardData", { value: clipboard });
        document.activeElement.dispatchEvent(event);
      }, data);
    const selectWord = (field, word) =>
      field.evaluate((el, word) => {
        el.focus();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
          const at = node.data.indexOf(word);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + word.length);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return selection.toString();
        }
        return null;
      }, word);
    const caretToEnd = (field) =>
      field.evaluate((el) => {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    const caretSource = () =>
      p.evaluate(() => {
        const field = document.activeElement,
          selection = getSelection();
        if (!selection.anchorNode || !field?.contains(selection.anchorNode))
          return null;
        const range = document.createRange();
        range.selectNodeContents(field);
        range.setEnd(selection.anchorNode, selection.anchorOffset);
        return [range.toString().length, selection.isCollapsed];
      });
    const folded = (field) =>
      field.evaluate((el) => el.querySelectorAll(".fold").length);

    const linked = "Read the [guide](https://Example.org/Docs)";
    expect(await selectWord(root, "guide")).toBe("guide");
    await homePaste({ "text/plain": "HTTPS://Example.org/Docs" });
    await expect(root).toHaveText(linked);
    expect(await caretSource()).toEqual([linked.length, true]);
    await press(button("Undo"));
    await expect(root).toHaveText("Read the guide");
    expect(await selected()).toBe("guide");
    await press(button("Redo"));
    await expect(root).toHaveText(linked);
    expect(await caretSource()).toEqual([linked.length, true]);
    await homeReady();
    await p.reload();
    await homeReady();
    await expect(root).toHaveText(linked);
    expect(await folded(root)).toBeGreaterThan(0);

    // A single HTML anchor with no selection inserts a folded link and a
    // trailing space so the caret lands past it, like the links plugin.
    await caretToEnd(root);
    await p.keyboard.press("Enter");
    await expect(homeFields).toHaveCount(2);
    const child = homeFields.last();
    await expect(child).toBeFocused();
    const anchored = "[Anchor docs](https://example.org/anchor) ";
    await homePaste({
      "text/plain": "Anchor docs",
      "text/html":
        '<head><style>a { color: red; }</style></head><body><a href="HTTPS://example.org/anchor">Anchor docs</a></body>',
    });
    await expect.poll(homeRows).toEqual([linked, anchored]);
    expect(await caretSource()).toEqual([anchored.length, true]);
    expect(await folded(child)).toBeGreaterThan(0);
    await press(button("Undo"));
    await expect.poll(homeRows).toEqual([linked, ""]);
    await press(button("Redo"));
    await expect.poll(homeRows).toEqual([linked, anchored]);
    expect(await caretSource()).toEqual([anchored.length, true]);
    await homeReady();
    await p.reload();
    await homeReady();
    await expect.poll(homeRows).toEqual([linked, anchored]);
    expect(await folded(child)).toBeGreaterThan(0);

    // Unsafe schemes never become markdown links; richer HTML stays plain.
    await caretToEnd(child);
    await p.keyboard.press("Enter");
    await expect(homeFields).toHaveCount(3);
    const third = homeFields.last();
    await expect(third).toBeFocused();
    await third.fill("Read the guide");
    await expect.poll(homeRows).toEqual([linked, anchored, "Read the guide"]);
    expect(await selectWord(third, "guide")).toBe("guide");
    await homePaste({ "text/plain": "javascript:alert(1)" });
    await expect
      .poll(homeRows)
      .toEqual([linked, anchored, "Read the javascript:alert(1)"]);
    await press(button("Undo"));
    await expect.poll(homeRows).toEqual([linked, anchored, "Read the guide"]);
    await caretToEnd(third);
    await p.keyboard.press("Enter");
    await expect(homeFields).toHaveCount(4);
    const fourth = homeFields.last();
    await expect(fourth).toBeFocused();
    await homePaste({
      "text/plain": "Docs",
      "text/html": '<a href="data:text/html,hi">Docs</a>',
    });
    await expect
      .poll(homeRows)
      .toEqual([linked, anchored, "Read the guide", "Docs"]);
    await press(button("Undo"));
    await expect
      .poll(homeRows)
      .toEqual([linked, anchored, "Read the guide", ""]);
    await caretToEnd(fourth);
    await homePaste({
      "text/plain": "A B",
      "text/html":
        '<a href="https://example.org/a">A</a> <a href="https://example.org/b">B</a>',
    });
    await expect
      .poll(homeRows)
      .toEqual([linked, anchored, "Read the guide", "A B"]);
    // Standalone URLs stay raw pending the display choice, never auto-wrapped.
    await caretToEnd(fourth);
    await p.keyboard.press("Enter");
    await expect(homeFields).toHaveCount(5);
    const fifth = homeFields.last();
    await expect(fifth).toBeFocused();
    const raw = "https://example.org/raw";
    await homePaste({ "text/plain": raw });
    await expect
      .poll(homeRows)
      .toEqual([linked, anchored, "Read the guide", "A B", raw]);
    expect(await caretSource()).toEqual([raw.length, true]);
    await homeReady();
    await p.evaluate(() =>
      localStorage.setItem("dotflowy:pilot:plugin:embeds", "off"),
    );
    await p.reload();
    await homeReady();
    await expect
      .poll(homeRows)
      .toEqual([linked, anchored, "Read the guide", "A B", raw]);
    await caretToEnd(fifth);
    await p.keyboard.press("Enter");
    await expect(homeFields).toHaveCount(6);
    await homePaste({ "text/plain": raw });
    await expect(homeFields.last()).toHaveJSProperty(
      "textContent",
      `[${raw}](${raw}) `,
    );
    // Embeds off: an overlong URL at a collapsed caret pastes plain text,
    // while the same URL still refuses to overwrite a selected label.
    await caretToEnd(homeFields.last());
    await p.keyboard.press("Enter");
    await expect(homeFields).toHaveCount(7);
    await expect(homeFields.last()).toBeFocused();
    const longUrl = "https://example.org/".padEnd(2049, "a");
    await homePaste({ "text/plain": longUrl });
    await expect(homeFields.last()).toHaveText(longUrl);
    await expect(p.locator("#status")).not.toContainText(
      "Keep each link field under 2,049 characters.",
    );
    expect(await selectWord(homeFields.nth(2), "guide")).toBe("guide");
    await homePaste({ "text/plain": longUrl });
    await expect(p.locator("#status")).toContainText(
      "Keep each link field under 2,049 characters.",
    );
    await expect(homeFields.nth(2)).toHaveText("Read the guide");
    expect(errors).toEqual([]);
    console.log(
      name,
      touch
        ? "single keyboard bar edit/format swap, 44px targets, Undo/Redo and keyboard Italic passed; Home link paste passed"
        : "single floating format bar with row/header room passed; Home link paste passed",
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
