// node highlights.cjs [--base] [--capture] [chromium|webkit]. No server or network.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const root = join(
  __dirname,
  process.argv.includes("--base") ? "base" : "../web",
);
const origin = "https://ink.test";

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
    context.setDefaultTimeout(4500);
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url()),
        file = u.pathname.slice(1) || "index.html";
      const path = join(root, file);
      return u.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(path) &&
        route.request().method() === "GET"
        ? route.fulfill({ path })
        : route.abort();
    });
    const p = await context.newPage();
    const key = (k) => p.keyboard.press(k),
      press = (el) => (touch ? el.tap() : el.click());
    const dialog = p.getByRole("dialog", { name: "Highlight color" });
    const choice = (name) => dialog.getByRole("button", { name, exact: true });
    const apply = async (name) => {
      await press(choice(name));
      if (touch) {
        await expect(choice(name)).toHaveAttribute("aria-pressed", "true");
        await expect(dialog.locator("[aria-pressed=true]")).toHaveCount(1);
        await press(choice("Apply"));
      }
    };
    const shot = async (tag) => {
      if (!process.argv.includes("--capture")) return;
      await p.evaluate(() => document.fonts.ready);
      await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    await p.goto(origin + "/?pilot&local&expedition");
    const row = p.getByRole("textbox", { name: /^Edit source 12\b/ });
    const saved = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    await expect(row).toHaveText("Red torch");
    await saved();
    const prefix = "🌙 ==🟢**星** maps== [[n_ab_12]] [[2031-08-14]] ";
    const suffix = " `==no==`";
    const original = prefix + "==🟢**星** maps==" + suffix;
    const purple = prefix + "==🟣**星** maps==" + suffix;
    const target = row.locator(".mark").filter({ hasText: "星" }).last();
    const pen = row.getByRole("button", { name: "Highlight color" });
    const source = async (value) =>
      expect.poll(() => row.textContent()).toBe(value);
    await row.fill(original);
    await row.blur();
    await saved();
    await source(original);
    await expect(row.locator("time")).toHaveCount(1);
    await expect(
      row.getByRole("link", { name: /Open Field notes/ }),
    ).toHaveCount(1);
    await expect(row.locator(".mark").filter({ hasText: "星" })).toHaveCount(2);
    await p.locator("#localState").evaluate((el) => {
      window.saves = 0;
      el.addEventListener("localsaved", () => window.saves++);
    });
    await press(target);
    await expect(pen).toBeVisible();
    await shot("pen");
    await press(pen);
    await expect(dialog).toBeVisible();
    await expect(choice("Green")).toHaveAttribute("aria-pressed", "true");
    await expect(choice("Green")).toBeFocused();
    const preview = dialog.locator("mark");
    await expect(preview).toHaveText("星 maps");
    const fill = () =>
      preview.evaluate((el) => getComputedStyle(el).backgroundColor);
    const green = await fill();
    if (!touch) {
      await choice("Yellow").hover();
      expect(await fill()).not.toBe(green);
      await choice("Green").hover();
      expect(await fill()).toBe(green);
    } else {
      expect(
        await p.evaluate(() => matchMedia("(pointer:coarse)").matches),
      ).toBe(true);
      await press(choice("Orange"));
      await expect(dialog).toBeVisible();
      expect(await fill()).not.toBe(green);
      await press(choice("Remove highlight"));
      await source(original);
      expect(await p.evaluate(() => window.saves)).toBe(0);
      await expect(choice("Remove highlight")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await shot("removing");
      await press(choice("Cancel"));
      await source(original);
      await press(pen);
      await expect(choice("Green")).toBeFocused();
    }
    await key("ArrowDown");
    await expect(choice("Purple")).toBeFocused();
    expect(await fill()).not.toBe(green);
    const bounds = await dialog.boundingBox();
    const active = await target.boundingBox();
    expect(
      active.y + active.height + 5 <= bounds.y ||
        bounds.y + bounds.height + 5 <= active.y,
    ).toBe(true);
    expect(
      await target.evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe(await fill());
    expect(
      await row
        .locator(".mark")
        .filter({ hasText: "星" })
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe(green);
    await shot("preview");
    const expired = await choice("Red").elementHandle();
    await key("Escape");
    await expect(dialog).toBeHidden();
    await source(original);
    await saved();
    expect(await p.evaluate(() => window.saves)).toBe(0);
    await expect(row).toBeFocused();
    await expect(pen).toBeVisible();
    await key("Shift+F10");
    await expect(dialog).toBeVisible();
    await expired.evaluate((el) => el.click());
    await expect(dialog).toBeVisible();
    await key("ArrowDown");
    await key("Enter");
    await source(purple);
    await saved();
    expect(await p.evaluate(() => window.saves)).toBe(1);
    expect(await p.evaluate(() => getSelection().isCollapsed)).toBe(true);
    await key("Control+z");
    await source(original);
    await key("Control+Shift+z");
    await source(purple);
    await row.blur();
    await saved();
    await shot("purple");
    console.log(
      name,
      "nested run, UTF-16 offsets, preview, Escape, expired choice, keyboard, selection and history passed",
    );
    await p.reload();
    await source(purple);
    await saved();
    let prior = purple;
    for (const [name, run] of [
      ["Red", "==🔴**星** maps=="],
      ["Orange", "==🟠**星** maps=="],
      ["Yellow", "==🟡**星** maps=="],
      ["Green", "==🟢**星** maps=="],
      ["Default (blue)", "==**星** maps=="],
      ["Remove highlight", "**星** maps"],
    ]) {
      await row.blur();
      if (touch) {
        await press(target);
        try {
          await press(pen);
        } catch (e) {
          await shot("failed-pen");
          console.error(
            name,
            await row.evaluate((el) => [
              document.activeElement.ariaLabel,
              el.innerHTML,
              getSelection().anchorOffset,
            ]),
          );
          throw e;
        }
      } else await target.click({ button: "right" });
      await expect(dialog).toBeVisible();
      await apply(name);
      const next = prefix + run + suffix;
      await source(next);
      await key("Control+z");
      await source(prior);
      // Force blur before WebKit dispatches Redo's selectionchange. The next
      // tap hits the same caret, so focus can return without a new event.
      if (touch && name === "Red")
        await p.evaluate(() => {
          function blurOnRedo(e) {
            if (!e.ctrlKey || !e.shiftKey || e.key.toLowerCase() !== "z")
              return;
            window.removeEventListener("keydown", blurOnRedo);
            document.activeElement.blur();
          }
          window.addEventListener("keydown", blurOnRedo);
        });
      await key("Control+Shift+z");
      await source(next);
      prior = next;
      if (touch && name === "Red") await expect(row).not.toBeFocused();
    }
    await row.blur();
    await saved();
    await press(row.locator(".code").filter({ hasText: "==no==" }));
    await key("Shift+F10");
    await expect(dialog).toBeHidden();
    await source(prior);
    await key("Escape");
    await press(target);
    await press(pen);
    await expect(dialog).toBeVisible();
    await row.dispatchEvent("compositionstart");
    await apply("Red");
    await expect(dialog).toBeHidden();
    await source(prior);
    await row.dispatchEvent("compositionend");
    // A late input while the picker owns focus must invalidate its old position.
    await press(target);
    await press(pen);
    await expect(dialog).toBeVisible();
    await row.evaluate((field) => {
      field.append(" revised");
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    await apply("Red");
    await source(prior + " revised");
    await saved();
    await press(target);
    await press(p.getByRole("button", { name: "More", exact: true }));
    await press(
      p.locator("#more").getByRole("button", { name: "Lock branch…" }),
    );
    await press(
      p.locator("#transfer").getByRole("button", { name: "Lock", exact: true }),
    );
    const locked = p.getByRole("textbox", { name: /^Locked source 12\b/ });
    await expect(locked).toHaveAttribute("aria-readonly", "true");
    const protectedMark = locked.locator(".mark").filter({ hasText: "星" });
    await press(protectedMark);
    await key("Shift+F10");
    await expect(dialog).toBeHidden();
    await key("Escape");
    await protectedMark.dispatchEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    await expect(dialog).toBeHidden();
    await expect(locked.locator(".pen")).toHaveCount(0);
    await expect(locked).toContainText("==🟢**星** maps==");
    await saved();
    // A locked view displays generated date and note labels. Undo the lock
    // itself to read back the exact source and rule out a hidden edit.
    await key("Escape");
    await press(p.getByRole("button", { name: "Undo", exact: true }));
    await source(prior + " revised");
    await saved();
    console.log(
      name,
      "persistence, palette, reset, remove, code literal, IME, stale row and locked control passed",
    );
    await p.goto(origin + "/?note");
    const note = p.locator("#note");
    await press(note.locator(".mark"));
    await press(note.locator(".pen"));
    await key("Escape");
    await expect(dialog).toBeHidden();
    await press(note.locator(".pen"));
    await press(choice("Orange"));
    await expect(note).toContainText("==🟠tonight==");
    await key("Control+z");
    await expect(note).toContainText("==tonight==");
    await p.goto(origin + "/?pilot");
    await press(p.locator("#tree .mark").filter({ hasText: "both maps" }));
    await press(note.locator(".pen"));
    await press(choice("Purple"));
    await expect(note).toContainText("==🟣both maps==");
    await key("Control+z");
    await expect(note).toContainText("==🟢both maps==");
    expect(errors).toEqual([]);
    console.log(name, "standalone and pilot cancel, recolor and Undo passed");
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
      await check(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
