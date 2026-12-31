// node find.cjs [--saved|--creator] [--inspect] — isolated Expedition fixture, no server.
const { chromium, webkit, devices } = require("playwright");
const { expect } = require("@playwright/test");
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const dist = join(__dirname, "../web");
const filters = {
  "To-do": "is:todo",
  Completed: "is:complete",
  "Has children": "has:children",
  "Has link": "has:link",
  Mirror: "is:mirror",
  Paragraph: "is:paragraph",
  Numbered: "is:numbered",
  Embed: "is:embed",
  Bullet: "is:bullet",
  Quote: "is:quote",
  Agent: "is:agent",
  Highlight: "highlight:",
};

async function check(engine) {
  const touch = engine === webkit;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage(
      touch
        ? { ...devices["iPhone 14"], deviceScaleFactor: 2 }
        : { viewport: { width: 1128, height: 657 }, deviceScaleFactor: 2 },
    );
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(4000);
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const name = url.pathname.slice(1) || "index.html";
      return url.origin === "http://localhost" &&
        !name.includes("/") &&
        existsSync(join(dist, name))
        ? route.fulfill({ path: join(dist, name) })
        : route.abort();
    });
    await page.goto("http://localhost/?pilot&local&expedition");
    if (touch)
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
    const press = (target) => (touch ? target.tap() : target.click());
    const dialog = page.getByRole("dialog", { name: "Find", exact: true });
    const input = dialog.getByRole("combobox");
    const toggle = dialog.getByRole("button", { name: "Filters", exact: true });
    const clear = dialog.getByRole("button", {
      name: "Clear filters",
      exact: true,
    });
    const removals = dialog.locator("#filterRecovery button");
    const panel = dialog.getByRole("group", { name: "Filters", exact: true });
    const row = (name) => panel.getByRole("group", { name, exact: true });
    const answer = (name, value) =>
      row(name).getByRole("button", { name: value, exact: true });
    const selected = dialog.locator("[role=option][aria-selected=true]");
    const open = () => press(page.locator('#actions [aria-label="Find"]'));
    const show = dialog.getByRole("button", { name: "Show in outline" });
    const edit = page.getByRole("button", { name: "Edit query" });
    const exit = page.getByRole("button", { name: "Clear outline filter" });
    const outline = page.locator("#tree");
    const editors = outline.getByRole("textbox");
    const empty = page.locator("#outlineEmpty");
    const everywhere = empty.getByRole("button", {
      name: "Show results in Home",
    });
    const strip = page.locator("#outlineFilter");
    const count = strip.getByRole("status", { name: "Direct matches" });
    const direct = outline.getByRole("group", {
      name: "Direct match",
      exact: true,
    });
    async function hits(n) {
      await expect(count).toHaveText(n === 1 ? "1 match" : `${n} matches`);
      await expect(direct).toHaveCount(n);
    }
    const noRing = () =>
      expect(page.locator("main>header button:focus-visible")).toHaveCount(0);
    const apply = async (query, pointer = touch, display = query) => {
      await input.fill(query);
      await expect(show).toBeVisible();
      if (pointer) {
        await press(show);
        await noRing();
      } else {
        await input.press("Shift+Enter");
        await expect(edit).toBeFocused();
        await expect(edit).toHaveCSS("outline-style", "solid");
      }
      await expect(edit).toContainText(display);
    };
    const shot = async (name) => {
      if (process.argv.includes("--inspect"))
        await dialog.screenshot({
          path: join(__dirname, `inspect-${engine.name()}-${name}.png`),
        });
    };
    const capture = async (name) => {
      if (process.argv.includes("--inspect"))
        await page.screenshot({
          caret: "initial",
          path: join(__dirname, `outline-${engine.name()}-${name}.png`),
        });
    };
    if (process.argv.includes("--creator")) {
      const button = (name, scope = page) =>
        scope.getByRole("button", { name, exact: true });
      const more = async (name) => {
        await press(button("More"));
        await press(button(name, page.locator("#more")));
      };
      const ready = () =>
        expect(page.locator("#localState")).toHaveAttribute(
          "data-state",
          "saved",
        );
      const from = (name, scope = outline) =>
        button(`Find all notes from ${name}`, scope);
      const close = () => press(button("Close", dialog));
      const glyph = async (mark, key, width = 18) => {
        const result = await mark.evaluate(async (el, key) => {
          const { icons } = await import("./creators.js");
          const style = getComputedStyle(el, "::before");
          return {
            mask: style.maskImage.includes(icons[key].image),
            width: style.width,
          };
        }, key);
        expect(result, key).toEqual({ mask: true, width: width + "px" });
      };
      const icons = async (before, after) => {
        await press(button("More"));
        const settings = page.getByRole("group", { name: "AI app icons" });
        await expect(
          settings.getByRole("radio", { name: before }),
        ).toBeChecked();
        await press(settings.getByRole("radio", { name: after }));
        await expect(
          settings.getByRole("radio", { name: after }),
        ).toBeChecked();
        if (after === "Sparkles") {
          await settings.evaluate((el) =>
            el.scrollIntoView({ block: "center" }),
          );
          await expect(settings).toBeInViewport({ ratio: 1 });
          await inspect("preference");
        }
        await press(button("Close", page.locator("#more")));
      };
      const check = async (query, n, label) => {
        await expect(input).toBeFocused();
        await expect(input).toHaveValue(query);
        await expect(dialog.locator(".creatorLabel")).toHaveText(label);
        await expect(dialog.getByRole("option")).toHaveCount(n);
      };
      const importJSON = async (buffer) => {
        const [file] = await Promise.all([
          page.waitForEvent("filechooser"),
          more("Open synthetic JSON…"),
        ]);
        await file.setFiles({
          name: "Alpine.json",
          mimeType: "application/json",
          buffer,
        });
        const where = page.url();
        await Promise.all([
          page.waitForURL(
            (url) => url.href !== where && url.searchParams.has("copy"),
          ),
          press(button("Open as copy")),
        ]);
        await ready();
      };
      const inspect = async (name) => {
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        // Branch and mirror toggles intentionally extend into the phone gutter.
        const problems = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              "main,.line>button,.rowText,.creator,.mirrorPreview>div,[data-preview-key],#find[open],#matches,.creatorLabel,#matches>small,#appearance label",
            ),
          ]
            .filter(
              (el) =>
                el.getClientRects().length &&
                (el.scrollWidth > el.clientWidth + 1 ||
                  el.getBoundingClientRect().right > innerWidth + 1 ||
                  (el.matches(".creator,#matches>small,#appearance label") &&
                    el.scrollHeight > el.clientHeight + 1) ||
                  (el.matches("#appearance label") &&
                    matchMedia("(pointer:coarse)").matches &&
                    el.clientHeight < 44) ||
                  (el.matches(".creator") &&
                    (el.clientWidth <
                      (matchMedia("(pointer:coarse)").matches
                        ? innerWidth >= 390
                          ? 44
                          : 30
                        : 24) ||
                      el.clientHeight < 44 ||
                      el.getBoundingClientRect().right > innerWidth ||
                      el.closest("[role=textbox]")))),
            )
            .map((el) => [
              el.className,
              el.id,
              el.clientWidth,
              el.scrollWidth,
              el.clientHeight,
              el.scrollHeight,
            ]),
        );
        await capture("creator-" + name);
        expect(problems, name).toEqual([]);
      };
      await ready();
      await expect(from("synthetic")).toHaveCount(2);
      await expect(from("example")).toHaveCount(1);
      await expect(outline.locator(".creator")).toHaveCount(3);
      await press(from("synthetic").last());
      await check('from:"synthetic"', 2, "Created by synthetic");
      await close();
      await importJSON(
        readFileSync(join(__dirname, "../exchange/Alpine167.json")),
      );
      await expect(from("Codex")).toHaveCount(0);
      await expect(from("Claude Code")).toHaveCount(2);
      await expect(from("Claude Code").last()).toHaveAccessibleDescription(
        "Created by Claude Code",
      );
      await expect(from("Apple Shortcut").first()).toHaveAccessibleDescription(
        "Sent from Apple Shortcut",
      );
      await expect(from("Amp").first()).toHaveAttribute(
        "title",
        "Created by Amp",
      );
      await glyph(from("Claude Code").last(), "from:claude-code");
      await glyph(from("Amp").first(), "from:amp", 20);
      await glyph(from("Apple Shortcut").first(), "from:shortcut");
      await inspect("alpine");
      const source = editors.first();
      const select = (field) =>
        field.evaluate((el) => {
          el.focus();
          const text = document
            .createTreeWalker(el, NodeFilter.SHOW_TEXT)
            .nextNode();
          getSelection().setBaseAndExtent(text, 8, text, 2);
        });
      const restored = async (field) => {
        await expect(field).toBeFocused();
        expect(
          await field.evaluate(() => [
            getSelection().anchorOffset,
            getSelection().focusOffset,
          ]),
        ).toEqual([8, 2]);
      };
      await select(source);
      await press(from("Claude Code").last());
      await check("from:claude-code", 2, "Created by Claude Code");
      await input.press("Escape");
      await restored(source);
      expect(
        await source.evaluate((el) => {
          const clipboardData = new DataTransfer();
          el.dispatchEvent(
            new ClipboardEvent("copy", {
              clipboardData,
              cancelable: true,
              bubbles: true,
            }),
          );
          return clipboardData.getData("text/plain");
        }),
      ).toBe("eld no");
      const alias = outline
        .locator(".line[data-mirror]")
        .filter({ has: from("Claude Code", page) });
      await press(button("Show mirror children", alias));
      const preview = alias.locator(".mirrorPreview");
      await expect(from("Amp", preview).first()).toBeVisible();
      await glyph(from("Amp", preview).first(), "from:amp", 20);
      const child = preview.getByRole("textbox").first();
      await select(child);
      await press(from("Amp", preview).first());
      await check("from:amp", 2, "Created by Amp");
      await close();
      await restored(child);
      await inspect("mirror");
      await press(button("Hide mirror children", alias));
      await press(outline.locator(".line[data-locked]>.branch").first());
      const locked = outline.locator(".line[data-locked][data-mirror]").last();
      await expect(locked.getByRole("textbox")).toHaveAttribute(
        "aria-readonly",
        "true",
      );
      await page.setViewportSize({ width: 320, height: 760 });
      await press(locked.getByRole("textbox"));
      await inspect("locked");
      const task = outline
        .locator(".line")
        .filter({ hasText: "Look for mountain goats" })
        .first();
      const box = task.getByRole("checkbox"),
        mark = from("Amp", task),
        field = task.getByRole("textbox");
      const lines = await field.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set(Array.from(range.getClientRects(), (rect) => rect.top))
          .size;
      });
      console.log(
        engine.name(),
        "320px task:",
        lines,
        "lines, creator width",
        (await mark.boundingBox()).width,
      );
      expect(lines).toBe(2);
      const [left, center, right] = await Promise.all(
        [box, mark, field].map((target) => target.boundingBox()),
      );
      expect(left.x + left.width).toBeLessThanOrEqual(center.x);
      expect(center.x + center.width).toBeLessThanOrEqual(right.x);
      const edge = (target, x) =>
        touch
          ? target.tap({ position: { x, y: 22 } })
          : target.click({ position: { x, y: 22 } });
      await edge(box, left.width - 2);
      await expect(box).toBeChecked();
      await expect(dialog).toBeHidden();
      await press(box);
      await expect(box).not.toBeChecked();
      await edge(field, 2);
      await expect(field).toBeFocused();
      await expect(dialog).toBeHidden();
      expect(
        await field.evaluate(
          (el) =>
            el.contains(getSelection().anchorNode) &&
            getSelection().isCollapsed &&
            getSelection().anchorOffset === 0,
        ),
      ).toBe(true);
      for (const x of [2, center.width - 2]) {
        await select(field);
        await edge(mark, x);
        await check("from:amp", 2, "Created by Amp");
        await close();
        await restored(field);
        await expect(box).not.toBeChecked();
      }
      await inspect("neighbors");
      const branch = task.locator(">.branch");
      await press(branch);
      await expect(branch).toHaveAttribute("aria-expanded", "true");
      await press(branch);
      await expect(branch).toHaveAttribute("aria-expanded", "false");
      await press(from("Apple Shortcut", locked));
      await check("from:shortcut", 4, "Sent from Apple Shortcut");
      await inspect("locked-find");
      const disclosure = button("Full creator name", dialog);
      await expect(disclosure).toBeHidden();
      const status = dialog.locator("#matches>small[role=status]");
      const warning = "This copy doesn’t include private source links.";
      await input.fill("source:gmail");
      await expect(status).toHaveText(warning);
      await expect(dialog.getByRole("option")).toHaveCount(0);
      await inspect("private");
      const reset = button("Clear search", dialog);
      await press(reset);
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("");
      await expect(status).not.toContainText(warning);
      await expect(reset).toBeHidden();
      for (const query of ["-source:amp", "-has:source-link"]) {
        await input.fill(query);
        await expect(status).toContainText(warning);
        await expect(reset).toBeHidden();
        await expect(dialog.getByRole("option")).toHaveCount(10);
      }
      await inspect("private-negative");
      await input.fill("from:amp OR SOURCE:SLACK");
      await expect(status).toContainText(warning);
      await expect(dialog.getByRole("option")).toHaveCount(2);
      await input.fill("goats OR source:web");
      await expect(status).toContainText(warning);
      await expect(dialog.getByRole("option")).toHaveCount(1);
      await inspect("private-or");
      for (const query of [
        "source:unknown",
        '"source:gmail"',
        'from:"legacy source:amp"',
        "> source:gmail",
        "from:amp",
      ]) {
        await input.fill(query);
        await expect(status).not.toContainText(warning);
      }
      await expect(dialog.getByRole("option")).toHaveCount(2);
      await close();
      await press(button("Zoom in: Field notes 🌙").first());
      const title = from("Claude Code", outline.locator(".line[data-title]"));
      await glyph(title, "from:claude-code", 20);
      await title.press("Enter");
      await check("from:claude-code", 2, "Created by Claude Code");
      await expect(button("Home", dialog)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await inspect("title-find");
      await input.press("Escape");
      await expect(title).toBeFocused();
      await more("Present this page");
      await expect(page.locator("#deck")).toBeVisible();
      expect(await page.locator("#deck").innerHTML()).not.toMatch(
        /creator|Claude|Shortcut|Amp|from:/,
      );
      await press(button("Exit presentation"));
      await open();
      await apply("goats", true);
      await hits(1);
      await press(from("Amp"));
      await check("from:amp", 2, "Created by Amp");
      await close();
      await expect(edit).toContainText("goats");
      const retained = editors.filter({ hasText: "Look for wolves" });
      await editors.last().fill("Look for wolves");
      await hits(0);
      await select(retained);
      await press(from("Amp"));
      await check("from:amp", 2, "Created by Amp");
      await close();
      await restored(retained);
      await press(exit);
      await press(title);
      await press(dialog.getByRole("option").last());
      await expect(page.locator("#backToSearch")).toContainText(
        "from:claude-code",
      );
      await more("Scribble");
      await expect(outline.locator(".creator")).toHaveCount(0);
      await expect(page.locator("#backToSearch")).toHaveAccessibleDescription(
        "Hidden search",
      );
      await inspect("scribble");
      await more(/^Scribble/);
      await expect(from("Claude Code")).toHaveCount(2);
      const legacy = 'A🌙%22" OR is:todo <b> & B',
        max = "%".repeat(168) + "a";
      const names = [
        legacy,
        "  Voicenotes  ",
        "Dotflowy CLI",
        "Sandbar Stream",
        "Claude-Code",
        "ChatGPT",
        "Apple Shortcut",
        max,
        max + "b",
        "　 ",
        "x".repeat(257),
        null,
      ];
      const seed = JSON.parse(
        readFileSync(join(__dirname, "../exchange/Alpine167.json")),
      ).find((row) => row.id === "field");
      await importJSON(
        Buffer.from(
          JSON.stringify(
            names.map((origin, i) => ({
              ...seed,
              id: "r" + i,
              prevSiblingId: i ? "r" + (i - 1) : null,
              text: `Ridge ${i}`,
              origin,
            })),
          ),
        ),
      );
      await expect(outline.locator("button.creator")).toHaveCount(8);
      await expect(outline.locator("span.creator")).toHaveAccessibleName(
        "Created by " + max + "b",
      );
      await expect(from("Voicenotes")).toHaveAccessibleDescription(
        "AI-generated by Voicenotes",
      );
      await expect(from("Dotflowy CLI")).toHaveAccessibleDescription(
        "Sent from Dotflowy CLI",
      );
      await expect(from("Sandbar Stream")).toHaveAccessibleDescription(
        "Sent from Sandbar Stream",
      );
      await glyph(from("Claude-Code"), "fallback");
      await glyph(from("ChatGPT"), "from:chatgpt");
      expect(
        await from("ChatGPT").evaluate(
          (el) =>
            getComputedStyle(el, "::before").backgroundColor ===
            getComputedStyle(document.body).color,
        ),
      ).toBe(true);
      await inspect("logos");
      await icons("Logos", "Sparkles");
      await glyph(from("ChatGPT"), "generic");
      await page.reload();
      await ready();
      await glyph(from("ChatGPT"), "generic");
      await glyph(from("Claude-Code"), "generic");
      await glyph(from("Voicenotes"), "from:voicenotes");
      await glyph(from("Dotflowy CLI"), "from:dotflowy-cli");
      await glyph(from("Sandbar Stream"), "from:sandbar", 20);
      await glyph(from("Apple Shortcut"), "from:shortcut");
      await inspect("sparkles");
      await press(from("ChatGPT"));
      await check("from:chatgpt", 1, "Created by ChatGPT");
      await close();
      await icons("Sparkles", "Logos");
      await glyph(from("ChatGPT"), "from:chatgpt");
      await press(from("Claude-Code"));
      await check('from:"claude-code"', 1, "Created by Claude-Code");
      await close();
      await press(from(legacy));
      await check(
        'from:"a🌙%2522%22 or is:todo <b> & b"',
        1,
        "Created by " + legacy,
      );
      await expect(dialog.locator(".creatorLabel b")).toHaveCount(0);
      await inspect("quoted");
      await input.fill("Ridge");
      await expect(dialog.locator(".creatorLabel")).toBeHidden();
      await close();
      await press(from(max));
      await check('from:"' + "%25".repeat(168) + 'a"', 1, "Created by " + max);
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(disclosure).toHaveAttribute("aria-controls", "creatorName");
      const label = dialog.locator(".creatorLabel span");
      const clamped = () =>
        label.evaluate(
          (el) =>
            el.clientHeight <=
              2 * parseFloat(getComputedStyle(el).lineHeight) + 1 &&
            el.scrollHeight > el.clientHeight,
        );
      expect(await clamped()).toBe(true);
      await expect(selected).toBeInViewport({ ratio: 1 });
      await inspect("limit");
      await press(disclosure);
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      expect(
        await label.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      ).toBe(true);
      await inspect("expanded");
      await disclosure.press("Enter");
      expect(await clamped()).toBe(true);
      await input.fill("Ridge");
      await expect(disclosure).toBeHidden();
      await close();
      await press(button("More"));
      await expect(button("Undo")).toBeDisabled();
      await press(button("Export JSON…"));
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        press(button("Download .json")),
      ]);
      expect(
        JSON.parse(readFileSync(await file.path())).map((row) => row.origin),
      ).toEqual(names);
      expect(errors).toEqual([]);
      console.log(
        engine.name(),
        "creator: masks, AI preference, private predicates, Expedition, Alpine, mirrors, caret, clipboard, locked, zoom, filter, slides, Scribble, legacy names and 512 units passed",
      );
      return;
    }
    if (process.argv.includes("--saved")) {
      const key = "dotflowy:pilot:saved-queries";
      const data = () =>
        page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
      const pin = page.locator("#saveFilter");
      const group = dialog.getByRole("group", {
        name: "Saved filters",
        exact: true,
      });
      const names = group.locator(".useFilter>span");
      const action = (name) => group.getByRole("button", { name, exact: true });
      const draft = group.getByRole("textbox", { name: "Rename saved filter" });
      const removal = page.getByRole("dialog", {
        name: "Remove saved filter?",
      });
      const remove = async (name) => {
        await press(action(`Delete ${name}`));
        await expect(removal).toContainText(name);
        await press(removal.getByRole("button", { name: "Remove" }));
      };
      const more = () => press(page.locator('#actions [aria-label="More"]'));
      const checkSavedLayout = async () => {
        expect(
          await group.evaluate(
            (g) =>
              g.scrollWidth <= g.clientWidth &&
              g.closest("#matches").scrollWidth <=
                g.closest("#matches").clientWidth &&
              [...g.querySelectorAll("button,input")]
                .filter((b) => b.getClientRects().length)
                .every((b) => b.clientWidth >= 44 && b.clientHeight >= 44),
          ),
        ).toBe(true);
      };
      await open();
      await expect(group).toBeHidden();
      await input.fill("  is:todo  ");
      await input.press("Shift+Enter");
      await expect(pin).toHaveAccessibleName("Save filter");
      await expect(pin).toHaveAccessibleDescription("On this device only");
      if (!touch) {
        await page.keyboard.press("Tab");
        await expect(pin).toBeFocused();
        await page.keyboard.press("Space");
      } else await press(pin);
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      await expect(pin).toHaveAccessibleName("Unsave filter");
      await expect(page.locator("#captureToast")).toContainText(
        "on this device only",
      );
      const [first] = await data();
      expect(first).toMatchObject({
        name: "is:todo",
        query: "is:todo",
        id: expect.any(String),
        createdAt: expect.any(Number),
      });
      await press(edit);
      await apply("is:todo");
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      expect(await data()).toEqual([first]);
      await press(edit);
      await apply("dust OR telescope");
      await press(pin);
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      await capture("pin");
      await page.reload();
      await open();
      await expect(names).toHaveText(["dust OR telescope", "is:todo"]);
      await expect(group).toContainText("On this device only");
      await input.press("ArrowDown");
      await expect(action("dust OR telescope")).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(action("is:todo")).toBeFocused();
      if (touch) await press(action("Rename is:todo"));
      else {
        await page.keyboard.press("Tab");
        await expect(action("Rename is:todo")).toBeFocused();
        await page.keyboard.press("Enter");
      }
      await expect(draft).toBeFocused();
      await draft.fill("Discard");
      await draft.press("Escape");
      await expect(input).toBeFocused();
      await expect(action("is:todo")).toBeVisible();
      await press(action("Rename is:todo"));
      await draft.fill("Discard");
      await press(input);
      await expect(draft).toBeHidden();
      await expect(action("is:todo")).toBeVisible();
      await press(action("Rename is:todo"));
      await draft.fill("   ");
      await draft.press("Enter");
      await expect(action("is:todo")).toBeVisible();
      const name = "Packing 🌙";
      await press(action("Rename is:todo"));
      await draft.fill(`  ${name}  `);
      await checkSavedLayout();
      if (touch) await press(action("Save filter name"));
      else await draft.press("Enter");
      await expect(input).toBeFocused();
      await expect(names).toHaveText(["dust OR telescope", name]);
      expect((await data())[1]).toEqual({ ...first, name });
      await checkSavedLayout();
      await capture("saved");
      if (touch) await page.setViewportSize({ width: 320, height: 568 });
      await press(action(`Rename ${name}`));
      await checkSavedLayout();
      await capture("rename");
      await draft.press("Escape");
      await input.fill("packing missing");
      await expect(group).toBeHidden();
      await input.fill("  PACK\u00a0🌙  TODO ");
      await expect(names).toHaveText([name]);
      await capture("match");
      await input.press("Enter");
      await expect(input).toHaveValue("is:todo");
      await expect(input).toBeFocused();
      await expect(selected).toContainText("Pack the telescope");
      await input.press("Escape");
      await press(
        page.getByRole("button", { name: "Zoom in: Field notes 🌙" }).first(),
      );
      await open();
      await press(action("dust OR telescope"));
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("dust OR telescope");
      await expect(selected).toContainText("Dust cover");
      await expect(dialog.locator("section:first-of-type small")).toHaveText([
        "1",
        "2",
      ]);
      await press(show);
      await hits(1);
      await expect(edit).toHaveAccessibleDescription(
        "dust OR telescope in Field notes 🌙",
      );
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      await capture("scoped");
      await press(pin);
      await expect(pin).toHaveAttribute("aria-pressed", "false");
      await hits(1);
      await press(edit);
      await input.fill("");
      await expect(names).toHaveText([name]);
      await press(dialog.getByRole("button", { name: "Home", exact: true }));
      await press(action(name));
      await expect(selected).toContainText("Pack the telescope");
      await press(show);
      await expect(edit).toHaveAccessibleDescription("is:todo in Home");
      await expect(edit.locator("bdi.words")).toHaveText(name);
      await press(pin);
      await expect(removal).toContainText(name);
      await expect(
        removal.getByRole("button", { name: "Cancel" }),
      ).toBeFocused();
      await expect(page.locator("#captureToast")).toBeHidden();
      await capture("remove");
      await press(removal.getByRole("button", { name: "Cancel" }));
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      await press(edit);
      await remove(name);
      await expect(input).toHaveValue("is:todo");
      await expect(edit.locator("bdi.words")).toHaveText("is:todo");
      await expect(input).toBeFocused();
      await expect(group).toBeHidden();
      await input.press("Escape");
      await expect(pin).toHaveAttribute("aria-pressed", "false");
      await page.reload();
      await open();
      await expect(group).toBeHidden();
      const long = "🔭".repeat(256);
      await apply(long);
      await press(pin);
      await press(edit);
      await expect(names).toHaveText([long]);
      await checkSavedLayout();
      await press(action(`Rename ${long}`));
      await draft.fill(name);
      await draft.press("Enter");
      await expect(names).toHaveText([name]);
      await input.fill("");
      await checkSavedLayout();
      await press(dialog.getByRole("button", { name: "Quick add" }));
      await press(page.getByRole("button", { name: "Choose destination" }));
      await expect(
        page
          .getByRole("dialog", { name: "Choose destination" })
          .locator("#savedFilters"),
      ).toHaveCount(0);
      await page.reload();
      await open();
      await expect(names).toHaveText([name]);
      const saved = await data();
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k.endsWith(":saved-queries"))
            throw new DOMException("Blocked", "QuotaExceededError");
          return set.call(this, k, v);
        };
      });
      await remove(name);
      await expect(dialog.locator(".savedProblem")).toContainText(
        "Check storage",
      );
      await expect(names).toHaveText([name]);
      await press(action(`Rename ${name}`));
      await draft.fill("Unstored");
      await draft.press("Enter");
      await expect(draft).toHaveValue("Unstored");
      await draft.press("Escape");
      await expect(names).toHaveText([name]);
      await apply("dust");
      await press(pin);
      await expect(pin).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("#status")).toContainText("Check storage");
      await capture("blocked");
      expect(await data()).toEqual(saved);
      await page.reload();
      await open();
      await press(action(`Rename ${name}`));
      await page.evaluate(() => {
        localStorage.setItem("dotflowy:pilot:scribble", "true");
        dispatchEvent(
          new StorageEvent("storage", { key: "dotflowy:pilot:scribble" }),
        );
      });
      await expect(group).toBeHidden();
      await expect(dialog.locator("#savedFilters")).toBeEmpty();
      expect(
        await dialog.evaluate((d) => d.outerHTML.includes("Packing")),
      ).toBe(false);
      await apply("dust", touch, "Hidden search");
      await expect(pin).toBeHidden();
      await page.reload();
      await open();
      await expect(group).toBeHidden();
      await apply("is:todo", touch, "Hidden search");
      await expect(pin).toBeHidden();
      await expect(edit).toHaveAccessibleDescription("Hidden search");
      expect(await data()).toEqual(saved);
      await more();
      await press(
        page.getByRole("button", { name: /^Scribble/, pressed: true }),
      );
      await expect(pin).toBeVisible();
      await expect(edit).toHaveAccessibleDescription("is:todo in Home");
      await press(exit);
      await more();
      const [file] = await Promise.all([
        page.waitForEvent("filechooser"),
        press(page.getByRole("button", { name: "Open backup as a copy…" })),
      ]);
      await file.setFiles(join(dist, "Expedition.dfo"));
      await press(page.getByRole("button", { name: "Open as copy" }));
      await page.waitForURL(/copy=/);
      const copyURL = page.url();
      await open();
      await expect(names).toHaveText([name]);
      await press(action(name));
      await expect(input).toHaveValue(long);
      await apply("dust");
      await press(pin);
      await page.reload();
      await open();
      await expect(names).toHaveText(["dust", name]);
      expect((await data())[1]).toEqual(saved[0]);
      await page.goto("http://localhost/?pilot&local&expedition");
      await open();
      await expect(names).toHaveText(["dust", name]);
      await remove(name);
      await page.goto(copyURL);
      await open();
      await expect(names).toHaveText(["dust"]);
      await capture("reopened-copy");
      await page.goto(copyURL + "&lab");
      await page.locator("#tree .line").first().waitFor();
      await expect(page.locator("#saveFilter,#savedFilters")).toHaveCount(0);
      // Simulate a damaged head in the disposable copy; the good revision
      // remains available to the actual read-only fallback in local.js.
      await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const request = indexedDB.open("blood-outline-preview");
            request.onsuccess = () => {
              const tx = request.result.transaction("books", "readwrite"),
                store = tx.objectStore("books");
              const book =
                "expedition:copy:" +
                new URL(location.href).searchParams.get("copy");
              const current = store.get([book, "current"]);
              current.onsuccess = () => {
                store.put(current.result, [book, "previous"]);
                store.put({}, [book, "current"]);
              };
              tx.oncomplete = () => resolve();
              tx.onabort = () => reject(tx.error);
            };
          }),
      );
      await page.goto(copyURL);
      await expect(page.locator("#localState")).toContainText(
        "Read-only backup",
      );
      await page.locator("#tree .line").first().waitFor();
      await expect(page.locator("#saveFilter,#savedFilters")).toHaveCount(0);
      await page.evaluate((k) => localStorage.setItem(k, "{broken"), key);
      await page.goto("http://localhost/?pilot&local&expedition");
      await open();
      await expect(dialog.locator(".savedProblem")).toContainText("Can’t read");
      await apply("dust");
      await press(pin);
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(
        "{broken",
      );
      await page.addInitScript(() =>
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Blocked", "SecurityError");
          },
        }),
      );
      await page.reload();
      await open();
      await expect(group).toBeHidden();
      await apply("dust");
      await press(pin);
      await expect(pin).toHaveAttribute("aria-pressed", "false");
      await hits(1);
      expect(errors).toEqual([]);
      console.log(
        engine.name(),
        "saved filters: pin, reload, order, identity, keyboard, rename, match, scope, delete, 512 units, destination, failure, Scribble and import passed",
      );
      return;
    }
    async function wholeRows() {
      if (!touch) return;
      await expect
        .poll(() =>
          panel.evaluate((el) => {
            const top = el.getBoundingClientRect().top,
              bottom = top + el.clientHeight;
            return [...el.children]
              .filter((row) => {
                const box = row.getBoundingClientRect();
                return (
                  box.bottom > top + 1 &&
                  box.top < bottom - 1 &&
                  (box.top < top - 1 || box.bottom > bottom + 1)
                );
              })
              .map((row) => row.ariaLabel);
          }),
        )
        .toEqual([]);
    }
    async function checkLayout(short = false) {
      const layout = await dialog.evaluate((d) => {
        const panel = d.querySelector("#findFilters");
        const controls = [
          ...d.querySelectorAll(
            ":is(#findFilters,#filterBar,#filterRecovery) button:not([hidden])",
          ),
        ].map((b) => b.getBoundingClientRect());
        return {
          overflow: Math.max(
            d.scrollWidth - d.clientWidth,
            panel.scrollWidth - panel.clientWidth,
            d.scrollHeight - d.clientHeight,
          ),
          target: Math.min(...controls.map((r) => Math.min(r.width, r.height))),
          row: panel.clientHeight,
          results: d.querySelector("#matches").clientHeight,
        };
      });
      expect(layout.overflow).toBeLessThanOrEqual(1);
      expect(layout.target).toBeGreaterThanOrEqual(touch ? 44 : 36);
      expect(layout.row).toBeGreaterThanOrEqual(short ? 100 : 48);
      expect(layout.results).toBeGreaterThanOrEqual(short ? 100 : 54);
    }
    await page.locator('#actions [aria-label="Find"]').waitFor();
    if (touch) await open();
    else await page.keyboard.press("Control+f");
    await expect(input).toBeFocused();
    await expect(show).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await press(toggle);
    await expect(panel.getByRole("group")).toHaveCount(12);
    await checkLayout();
    await wholeRows();
    if (touch) {
      await panel.evaluate((el) => {
        el.scrollTop = 183;
      });
      await expect(row("To-do")).not.toBeInViewport();
      await wholeRows();
    }
    for (const [name, term] of Object.entries(filters)) {
      const yes = answer(name, "Yes"),
        no = answer(name, "No");
      await press(yes);
      await expect(input).toHaveValue(term);
      await expect(yes).toHaveAttribute("aria-pressed", "true");
      await press(no);
      await expect(input).toHaveValue("-" + term);
      await expect(no).toHaveAttribute("aria-pressed", "true");
      await press(no);
      await expect(input).toHaveValue("");
    }
    console.log(engine.name(), "12 Yes/No/toggle-off controls passed");
    const rest = '"is:todo" 🌙 OR 星 #trip -has:link';
    await input.fill(`${rest} is:TODO -is:todo`);
    await expect(answer("To-do", "Yes")).toHaveAttribute(
      "aria-pressed",
      "mixed",
    );
    await press(
      row("To-do").getByRole("button", { name: "Clear To-do filter" }),
    );
    await expect(input).toHaveValue(rest);
    await expect(answer("Has link", "No")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await press(answer("To-do", "Yes"));
    await expect(input).toHaveValue(`${rest} is:todo`);
    await expect(dialog.getByRole("status")).toHaveText("No matches.");
    await press(clear);
    await expect(input).toHaveValue('"is:todo" 🌙 OR 星 #trip');
    await expect(clear).toBeHidden();
    await input.fill("is:mirror is:todo");
    await expect(removals).toHaveCount(2);
    await expect(removals.first()).toHaveAccessibleName(
      "Remove “To-do: Yes”, 2 matches",
    );
    await expect(removals.last()).toHaveAccessibleName(
      "Remove “Mirror: Yes”, 1 match",
    );
    await expect(removals.last()).toBeInViewport({ ratio: 0.99 });
    await checkLayout();
    await shot("empty");
    await press(removals.first());
    await expect(input).toHaveValue("is:mirror");
    await expect(dialog.getByRole("option")).toHaveCount(2);
    await expect(removals).toHaveCount(0);
    await input.fill("telescope -is:todo");
    await expect(removals.first()).toHaveAccessibleName(
      "Remove “To-do: No”, 1 match",
    );
    await press(removals.first());
    await expect(input).toHaveValue("telescope");
    await expect(selected).toContainText("Pack the telescope");
    await input.fill("x".repeat(512));
    await press(answer("To-do", "Yes"));
    await expect(input).toHaveValue("x".repeat(512));
    await expect(dialog.getByRole("alert")).toContainText("shorter");
    await input.fill("");
    await input.dispatchEvent("compositionstart");
    await press(answer("To-do", "Yes"));
    await expect(input).toHaveValue("");
    await input.dispatchEvent("compositionend");
    await press(answer("To-do", "Yes"));
    await press(answer("Completed", "No"));
    await expect(selected).toContainText("Pack the telescope");
    await expect(input).toBeFocused();
    await checkLayout();
    if (touch) {
      await page.setViewportSize({ width: 320, height: 568 });
      await checkLayout();
      await wholeRows();
      await shot("narrow");
      await page.setViewportSize({ width: 390, height: 844 });
      await wholeRows();
    }
    await shot("open");
    await press(toggle);
    await expect(toggle).toContainText("To-do: Yes · Completed: No");
    await shot("collapsed");
    await page.keyboard.type(" lens");
    await expect(input).toHaveValue("is:todo -is:complete lens");
    await input.fill("-is:complete");
    await input.press("ArrowUp");
    await expect(selected).toContainText("batteries");
    await press(toggle);
    await expect(selected).toBeInViewport({ ratio: 0.8 });
    await press(toggle);
    if (!touch) {
      await input.fill("");
      await input.press("Tab");
      await page.keyboard.press("Tab");
      await expect(toggle).toBeFocused();
      await toggle.press("Space");
      await page.keyboard.press("Tab");
      await expect(answer("To-do", "Yes")).toBeFocused();
      await page.keyboard.press("Space");
      await expect(answer("To-do", "Yes")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(answer("To-do", "No")).toBeFocused();
      await expect(input).toHaveValue("is:todo");
      await page.keyboard.press("Space");
      await expect(input).toHaveValue("-is:todo");
      await page.keyboard.press("ArrowDown");
      await expect(answer("Completed", "Yes")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(answer("Has children", "Yes")).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(answer("Completed", "Yes")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
      await expect(panel).toBeHidden();
    }
    await input.fill("is:mirror");
    await input.press("ArrowDown");
    await expect(selected).toContainText("Shared itinerary");
    await input.press("Enter");
    await press(page.getByRole("button", { name: "Back to search" }));
    await expect(input).toHaveValue("is:mirror");
    await expect(toggle).toContainText("Mirror: Yes");
    await expect(selected).toContainText("Shared itinerary");
    await input.press("Escape");
    await press(
      page.getByRole("button", { name: "Zoom in: Field notes 🌙" }).first(),
    );
    await open();
    await input.fill("is:todo is:agent");
    await expect(removals).toHaveCount(1);
    await expect(removals.first()).toHaveAccessibleName(
      "Remove “To-do: Yes”, 2 matches",
    );
    await press(removals.first());
    await expect(input).toHaveValue("is:agent");
    await expect(dialog.locator("section:first-of-type small")).toHaveText([
      "2",
      "3",
    ]);
    await press(clear);
    await expect(input).toHaveValue("");
    await press(toggle);
    await press(answer("To-do", "Yes"));
    await expect(dialog.locator("section:first-of-type small")).toHaveText([
      "0",
      "1",
    ]);
    await expect(dialog.getByRole("status")).toHaveText(
      "No matches in this branch.",
    );
    await press(dialog.getByRole("button", { name: "Try Home" }));
    await expect(selected).toContainText("Pack the telescope");
    await checkLayout();
    if (touch) {
      await page.setViewportSize({ width: 466, height: 288 });
      await checkLayout(true);
      await press(answer("Highlight", "No"));
      await expect(input).toHaveValue("is:todo -highlight:");
      await expect(selected).toBeInViewport({ ratio: 0.95 });
      await checkLayout(true);
      await wholeRows();
      await shot("short");
      await input.fill("is:todo is:agent");
      await expect(removals).toHaveCount(2);
      await expect(removals.first()).toHaveAccessibleName(
        "Remove “To-do: Yes”, 3 matches",
      );
      await checkLayout(true);
      await press(removals.first());
      await expect(dialog.getByRole("option")).toHaveCount(3);
      await page.setViewportSize({ width: 390, height: 844 });
    }
    // Switching to Home from the branch should not strand the user there.
    await apply("telescope");
    await hits(1);
    await expect(count).toHaveAttribute("aria-live", "polite");
    await expect(edit).toHaveAccessibleDescription("telescope in Home");
    await expect(editors).toHaveText([/Pack the telescope/, /Clean the lens/]);
    await capture("home");
    await press(edit);
    await expect(input).toHaveValue("telescope");
    await expect(dialog.getByRole("button", { name: "Home" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await input.fill("discarded");
    await input.press("Escape");
    await expect(edit).toContainText("telescope");
    await press(exit);
    await expect(editors).toHaveText([
      /Field notes/,
      /Check the weather/,
      /Dust cover/,
    ]);
    const original = page.viewportSize();
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [466, 288],
    ]) {
      await page.setViewportSize({ width, height });
      await open();
      await apply("dust OR telescope", true);
      await hits(1);
      await expect(edit).toHaveAccessibleDescription(
        "dust OR telescope in Field notes 🌙",
      );
      await expect(edit.locator("svg")).toBeVisible();
      await expect(edit.getByText("Edit", { exact: true })).toBeHidden();
      await expect(edit.locator("small")).toHaveText("in Field notes 🌙");
      await expect(exit).toBeInViewport({ ratio: 1 });
      expect(
        await strip.evaluate(
          (s) =>
            s.scrollWidth <= s.clientWidth &&
            s.clientHeight === 44 &&
            [...s.querySelectorAll("button")].every(
              (b) => b.clientWidth >= 44 && b.clientHeight >= 44,
            ) &&
            [...s.querySelectorAll("button>bdi,small")].every(
              (b) => b.clientWidth > 0 && b.scrollWidth <= b.clientWidth + 1,
            ),
        ),
      ).toBe(true);
      await capture(`scope-${width}`);
      await press(edit);
      await apply("telescope", true);
      await hits(0);
      await expect(everywhere).toBeInViewport();
      await expect(everywhere).toHaveAccessibleName(
        "Show results in Home, 1 match",
      );
      if (width === 320) await capture("empty-320");
      await press(everywhere);
      await noRing();
      await hits(1);
      await expect(edit).toHaveAccessibleDescription("telescope in Home");
      await expect(editors).toHaveText([
        /Pack the telescope/,
        /Clean the lens/,
      ]);
      if (width === 320) {
        await capture("recovered-320");
        const long = "telescope OR " + "x".repeat(490);
        await press(edit);
        await apply(long, true);
        await expect(edit).toHaveAccessibleDescription(`${long} in Home`);
        await expect(exit).toBeInViewport({ ratio: 1 });
        await press(edit);
        await expect(input).toHaveValue(long);
        await press(dialog.getByRole("button", { name: "Close", exact: true }));
        await noRing();
      }
      await press(exit);
      await noRing();
      await expect(editors).toHaveText([
        /Field notes/,
        /Check the weather/,
        /Dust cover/,
      ]);
    }
    await page.setViewportSize(original);
    console.log(
      engine.name(),
      "320/390/466: visible query and scope, pointer focus, 1→0→Home 1→Clear passed",
    );
    await open();
    await apply("dust OR telescope");
    await expect(edit).toHaveAccessibleDescription(
      "dust OR telescope in Field notes 🌙",
    );
    await expect(editors).toHaveText([/Field notes/, /Dust cover/]);
    await capture("branch");
    await press(edit);
    await expect(input).toHaveValue("dust OR telescope");
    await capture("edit-query");
    // The zoom title is navigation context, not a hit revealing all children.
    await apply('"Field notes"');
    await expect(empty).toBeVisible();
    await hits(0);
    await expect(editors).toHaveText([/Field notes/]);
    await expect(everywhere).toHaveAccessibleName(
      "Show results in Home, 2 matches",
    );
    await capture("empty-branch");
    await everywhere.press("Enter");
    await expect(edit).toBeFocused();
    await hits(2);
    await expect(edit).toHaveAccessibleDescription('"Field notes" in Home');
    await capture("recovered");
    await press(edit);
    await expect(dialog.getByRole("button", { name: "Home" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await apply("is:mirror");
    await expect(editors).toHaveText([
      /Field notes/,
      /Locked archive/,
      /Shared itinerary/,
    ]);
    await press(exit);
    await expect(editors).toHaveCount(3);
    await press(page.getByRole("button", { name: "Back", exact: true }));
    const field = outline
      .locator(".line")
      .filter({
        has: page.getByRole("button", { name: "Zoom in: Field notes 🌙" }),
      })
      .first();
    await press(field.getByRole("button", { name: "Collapse" }));
    await expect(editors.filter({ hasText: "Dust cover" })).toHaveCount(0);
    await open();
    await apply("dust OR telescope", true);
    await expect(editors).toHaveText([
      /Field notes/,
      /Dust cover/,
      /Pack the telescope/,
      /Clean the lens/,
    ]);
    await hits(2);
    await expect(direct.getByRole("textbox")).toHaveText([
      /Dust cover/,
      /Pack the telescope/,
    ]);
    const ink = await editors
      .nth(1)
      .evaluate((el) => getComputedStyle(el).color);
    await expect(editors.last()).toHaveCSS("color", ink);
    const dot = (el) => getComputedStyle(el, "::after").backgroundColor;
    expect(await direct.first().evaluate(dot)).not.toBe(
      await outline.locator(".line").last().evaluate(dot),
    );
    await expect(outline.locator("[data-context]")).toHaveCount(1);
    await expect(outline.getByRole("button", { name: "Expand" })).toHaveCount(
      0,
    );
    await capture("context");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/dark/);
    await capture("context-dark");
    await page.emulateMedia({ colorScheme: "light" });
    await editors.first().press("Control+ArrowDown");
    const dust = editors.nth(1);
    await press(dust);
    await dust.fill("Tripod");
    await expect(dust).toBeFocused();
    await page.keyboard.type(" case");
    await expect(dust).toHaveText("Tripod case");
    await hits(1);
    await expect(editors).toHaveCount(4);
    await capture("editing");
    await press(editors.filter({ hasText: "Clean the lens" }));
    await expect(editors).toHaveText([/Pack the telescope/, /Clean the lens/]);
    await press(exit);
    await expect(direct).toHaveCount(0);
    await expect(field.getByRole("button", { name: "Expand" })).toBeVisible();
    await expect(editors.filter({ hasText: "Tripod case" })).toHaveCount(0);
    await capture("cleared");
    // Neither projection nor its keyboard commands write fold history.
    await press(page.getByRole("button", { name: "Undo", exact: true }));
    await expect(
      editors.filter({ hasText: /^Tripod(?! case)|Dust cover/ }),
    ).toHaveCount(1);
    await open();
    await apply("is:todo -is:complete is:agent");
    await expect(empty).toBeVisible();
    await hits(0);
    await expect(everywhere).toBeHidden();
    await expect(editors).toHaveCount(0);
    await capture("empty");
    await press(
      empty.getByRole("button", { name: "Remove “Agent: Yes”, 1 match" }),
    );
    await hits(1);
    await noRing();
    await expect(editors).toHaveText([/Pack the telescope/, /Clean the lens/]);
    await press(edit);
    await expect(input).toHaveValue("is:todo -is:complete");
    await press(show);
    await expect(editors).toHaveText([/Pack the telescope/, /Clean the lens/]);
    await press(outline.getByRole("checkbox"));
    await expect(empty).toBeVisible();
    await hits(0);
    await press(exit);
    await expect(
      editors.filter({ hasText: "Pack the telescope" }),
    ).toBeVisible();
    await open();
    await apply("torch");
    await hits(1);
    // Break the only match in the middle of a word, then repair it. A
    // replaced editor or reset selection loses the insertion point here.
    const torch = await editors.first().elementHandle();
    await torch.press("End");
    await torch.press("ArrowLeft");
    const caret = (el) =>
      document.activeElement === el &&
      getSelection().isCollapsed &&
      getSelection().anchorOffset;
    expect(await torch.evaluate(caret)).toBe(8);
    await page.keyboard.type("x");
    await hits(0);
    await expect(empty).toBeHidden();
    await expect(editors).toHaveText(["Red torcxh"]);
    expect(await torch.evaluate(caret)).toBe(9);
    const retained = outline
      .getByRole("status")
      .filter({ hasText: /No longer matches/ });
    await expect(retained).toBeVisible();
    await expect(retained).toHaveAttribute("aria-live", "polite");
    // Replacing the live text on each key would announce the hint repeatedly.
    const announced = await retained.evaluateHandle((el) => el.firstChild);
    await page.keyboard.type("y");
    await page.keyboard.press("Backspace");
    expect(
      await retained.evaluate((el, text) => el.firstChild === text, announced),
    ).toBe(true);
    expect(await torch.evaluate(caret)).toBe(9);
    await capture("retained");
    await page.keyboard.press("Backspace");
    await hits(1);
    await expect(editors).toHaveText(["Red torch"]);
    await expect(retained).toHaveCount(0);
    expect(await torch.evaluate(caret)).toBe(8);
    await capture("restored");
    console.log(
      engine.name(),
      "same editor: 1→0→1 direct matches, caret 8→9→8 passed",
    );
    // A Return creates an unmatched editor; Undo removes that occurrence,
    // not the view. The query stays attached to Home throughout.
    await editors.first().press("End");
    await page.keyboard.press("Enter");
    await expect(editors).toHaveCount(2);
    await hits(1);
    await expect(editors.last()).toBeFocused();
    await page.keyboard.press("Control+z");
    await expect(editors).toHaveText(["Red torch"]);
    await expect(edit).toContainText("torch");
    await press(edit);
    await apply('"Field notes"');
    const mirror = outline.locator("[data-mirror]").getByRole("textbox");
    await press(mirror);
    await mirror.fill("Observations");
    await expect(mirror).toBeFocused();
    await expect(editors).toHaveText(["Observations"]);
    await hits(0);
    await expect(empty).toBeHidden();
    await press(edit);
    await input.press("Escape");
    await expect(empty).toBeVisible();
    await press(edit);
    console.log(
      engine.name(),
      "outline: scope, title, context, mirrors, edits, blur, folds, history, empty recovery and completion passed",
    );
    await input.fill("");
    await press(dialog.getByRole("button", { name: "Quick add" }));
    await press(page.getByRole("button", { name: "Choose destination" }));
    const dest = page.getByRole("dialog", { name: "Choose destination" });
    await expect(dest.getByRole("combobox")).toBeFocused();
    await expect(dest.getByRole("combobox")).toHaveValue("");
    await expect(dest.locator("#findFilters,#filterToggle")).toHaveCount(0);
    await dest.getByRole("combobox").fill("telescope");
    await expect(
      dest.getByRole("button", { name: "Show in outline" }),
    ).toHaveCount(0);
    await expect(dest.getByRole("option").first()).toContainText(
      "Pack the telescope",
    );
    await dest.getByRole("combobox").press("Shift+Enter");
    await expect(
      page.getByRole("button", { name: "Choose destination" }),
    ).toContainText("Pack the telescope");
    await press(
      page
        .getByRole("dialog", { name: "Quick add" })
        .getByRole("button", { name: "Close" }),
    );
    await expect(empty).toBeVisible();
    await edit.press("Escape");
    await expect(edit).toBeHidden();
    await expect(editors.filter({ hasText: /^Observations$/ })).toHaveCount(2);
    expect(errors).toEqual([]);
    console.log(
      engine.name(),
      "mixed text, clear, limit, composition guard, focus, return, scoped recovery, destination and layout passed",
    );
  } finally {
    await browser.close();
  }
}

(async () => {
  const module = new WebAssembly.Module(
    readFileSync(join(dist, "editor.wasm")),
  );
  expect(WebAssembly.Module.exports(module).map((e) => e.name)).toContain(
    "blood_ios_filter",
  );
  expect(WebAssembly.Module.exports(module).map((e) => e.name)).toContain(
    "blood_ios_project",
  );
  expect(WebAssembly.Module.exports(module).map((e) => e.name)).toContain(
    "blood_ios_saved_match",
  );
  for (const engine of [chromium, webkit]) await check(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
