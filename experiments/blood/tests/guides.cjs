// node guides.cjs [chromium|webkit] — isolated local Blood copy, no server.

const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const origin = "https://guides.test",
  dist = join(__dirname, "../web");
const long =
  "Check the weather before leaving the trailhead. Pack the telescope, lens cloth and tripod in the padded case.";
const rows = [
  ["list", null, null, "Packing list"],
  ["gear", "list", null, "Optics", null, "Claude Code"],
  ["case", "gear", null, long],
  ["maps", "list", "gear", "Trail maps"],
  ["plan", null, "list", "Friday night"],
  ["mirror", "plan", null, "", "list"],
  ["stop", null, "plan", "Saturday morning"],
].map(
  ([id, parentId, prevSiblingId, text, mirrorOf = null, origin = null], i) => ({
    id,
    parentId,
    prevSiblingId,
    text,
    mirrorOf,
    origin,
    createdAt: 100 + i,
    updatedAt: 100 + i,
    kind: null,
    isTask: false,
    completed: false,
    collapsed: false,
    bookmarkedAt: null,
    locked: false,
  }),
);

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
    context.setDefaultTimeout(5000);
    const errors = [];
    context.on("weberror", (e) => errors.push(e.error().message));
    await context.route("**/*", (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        file = url.pathname.slice(1) || "index.html";
      if (
        url.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(join(dist, file)) &&
        req.method() === "GET"
      )
        return route.fulfill({ path: join(dist, file) });
      errors.push(url.href);
      return route.abort();
    });
    const p = await context.newPage(),
      url = origin + "/?pilot&local&expedition";
    const press = (el) => (touch ? el.tap() : el.click());
    const go = (label, scope = p) =>
      press(scope.getByRole("button", { name: label, exact: true }));
    const menu = p.locator("#more"),
      tree = p.locator("#tree");
    const ready = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    const guide = (page) =>
      page.getByRole("group", { name: "Show indent guides" });
    const option = (group, label) =>
      group.getByRole("radio", { name: label, exact: true });
    const icons = menu.getByRole("group", { name: "AI app icons" });
    const expand = async () => {
      await ready();
      await go("Show mirror children");
      await expect(tree.locator("[data-preview-slot]")).toHaveCount(3);
      await p.evaluate(() => document.fonts.ready);
    };
    await p.goto(url);
    await ready();
    expect(
      await p.evaluate(() => [
        matchMedia("(pointer:coarse)").matches,
        devicePixelRatio,
      ]),
    ).toEqual([touch, 2]);
    await go("More");
    const [file] = await Promise.all([
      p.waitForEvent("filechooser"),
      go("Open synthetic JSON…", menu),
    ]);
    await file.setFiles({
      name: "Hike.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rows)),
    });
    await Promise.all([
      p.waitForURL((u) => u.searchParams.has("copy")),
      go("Open as copy"),
    ]);
    await expand();
    const physical = tree
      .locator(".line>.rowText [role=textbox]")
      .filter({ hasText: long });
    const projection = tree
      .locator("[data-preview-slot] [role=textbox]")
      .filter({ hasText: long });
    const logo = tree.locator(".line>.creator").first();
    const glyph = () =>
      logo.evaluate((el) => getComputedStyle(el, "::before").maskImage);
    const initialGlyph = await glyph();
    const layout = () =>
      tree.evaluate((el) =>
        [
          ...el.querySelectorAll(
            ".rowText,.bullet,[data-preview-key],.previewMarker",
          ),
        ].map((e) => {
          const { x, y, width, height } = e.getBoundingClientRect();
          return [x, y, width, height];
        }),
      );
    const shot = async (tag) => {
      await p.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r())),
          ),
      );
      return p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    // Sample both ends of each wrapped row on the actual ancestor bullet axes.
    // The mirror's blue edge replaces the guide directly below its own bullet.
    async function paint(tag, on, threshold = 10) {
      // The mirror toggle scrolls its footer into view; More returns focus to
      // the sticky header. Frame the same outline in both screenshots.
      if (!touch) await p.mouse.move(0, 0);
      await tree.evaluate((el) => {
        document.activeElement.blur();
        el.querySelector(".rowWindow").scrollIntoView({ block: "start" });
      });
      const png = await shot(tag);
      const samples = await p.evaluate(async (data) => {
        const image = new Image();
        image.src = "data:image/png;base64," + data;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const rects = (selector) =>
          [...document.querySelectorAll(selector)].map((el) =>
            el.getBoundingClientRect(),
          );
        const [list, gear, , , plan, mirror] = rects("#tree .line>.bullet");
        const [child] = rects("#tree .previewMarker");
        const [source, preview] = rects(
          '#tree .line[data-depth="2"],#tree [data-preview-slot="2"]',
        );
        const contrast = (parent, y) => {
          const axis = parent.x + parent.width / 2;
          const pixel = (x) =>
            ctx.getImageData(Math.round(x * 2), Math.round(y * 2), 1, 1).data;
          const bg = pixel(axis - 7);
          return Math.max(
            ...[-0.5, 0, 0.5].map((dx) =>
              Math.abs(pixel(axis + dx)[0] - bg[0]),
            ),
          );
        };
        return [source, preview].map((row, i) => ({
          height: row.height,
          visible: row.bottom < innerHeight,
          guides: [row.top + 6, row.bottom - 6].flatMap((y) =>
            (i ? [plan, child] : [list, gear]).map((parent) =>
              contrast(parent, y),
            ),
          ),
          marker: i && contrast(mirror, row.bottom - 6),
        }));
      }, png.toString("base64"));
      console.log(name, tag, samples);
      for (const row of samples) {
        expect(row.height).toBeGreaterThan(50);
        expect(row.visible).toBe(true);
        for (const diff of row.guides)
          if (on) expect(diff).toBeGreaterThan(threshold);
          else expect(diff).toBe(0);
      }
      expect(samples[1].marker).toBeGreaterThan(20);
    }
    await expect(tree.locator('.line[data-depth="0"]').first()).toHaveCSS(
      "padding-left",
      "0px",
    );
    expect(
      await tree
        .locator('.line[data-depth="0"]')
        .evaluateAll((lines) =>
          lines.every(
            (line) =>
              getComputedStyle(line, "::before").backgroundImage === "none",
          ),
        ),
    ).toBe(true);
    await paint("light", true);
    const before = await layout();
    await go("More");
    await expect(option(guide(p), "On")).toBeChecked();
    await guide(p).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("settings");
    await press(option(guide(p), "Off"));
    await expect(option(icons, "Logos")).toBeChecked();
    await go("Close", menu);
    await paint("off", false);
    expect(await layout()).toEqual(before);
    expect(await glyph()).toBe(initialGlyph);
    await p.reload();
    await expand();
    await go("More");
    await expect(option(guide(p), "Off")).toBeChecked();
    await press(option(icons, "Sparkles"));
    await expect(option(guide(p), "Off")).toBeChecked();
    await press(option(menu, "Dark"));
    await go("Close", menu);
    await paint("dark-off", false);
    const sparkle = await glyph();
    expect(sparkle).not.toBe(initialGlyph);
    await go("More");
    await press(option(guide(p), "On"));
    await go("Close", menu);
    await p.reload();
    await expand();
    await paint("dark", true);
    expect(await glyph()).toBe(sparkle);
    await p.emulateMedia({ contrast: "more" });
    await paint("contrast", true, 100);
    await p.emulateMedia({ contrast: "no-preference" });
    // Cross-tab updates change only paint, even for a backwards selection in a mirror.
    const other = await context.newPage();
    await other.goto(origin + "/?pilot&local&messy&scale=100");
    await go("More", other);
    const pilotChild = other.locator('#tree .line[data-depth="1"]').first();
    for (const field of [physical, projection]) {
      await p.bringToFront();
      await press(field);
      await field.evaluate((el) => {
        const node = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode();
        getSelection().setBaseAndExtent(node, 9, node, 2);
      });
      const selected = () =>
        p.evaluate(() => [
          String(getSelection()),
          getSelection().anchorOffset,
          getSelection().focusOffset,
        ]);
      expect(await selected()).toEqual(["eck the", 9, 2]);
      const geometry = await layout();
      for (const value of ["Off", "On"]) {
        await press(option(guide(other), value));
        expect(
          await pilotChild.evaluate(
            (el) => getComputedStyle(el, "::before").backgroundImage !== "none",
          ),
        ).toBe(value === "On");
        await expect
          .poll(() =>
            tree
              .locator('.line[data-depth="2"]')
              .evaluate(
                (el) =>
                  getComputedStyle(el, "::before").backgroundImage !== "none",
              ),
          )
          .toBe(value === "On");
        await expect(field).toBeFocused();
        expect(await selected()).toEqual(["eck the", 9, 2]);
        expect(await layout()).toEqual(geometry);
      }
      // In-page changes give focus back to More, but keep the original range.
      await go("More");
      await press(option(guide(p), "Off"));
      await go("Close", menu);
      expect(await selected()).toEqual(["eck the", 9, 2]);
      expect(
        await field.evaluate((el) => el.contains(getSelection().anchorNode)),
      ).toBe(true);
      await go("More");
      await press(option(guide(p), "On"));
      await go("Close", menu);
    }
    expect(errors).toEqual([]);
    console.log(
      name,
      "passed: nested physical and mirror rows, reload, appearance, independent icons, stable selection and geometry",
    );
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv[2] || process.argv[2] === engine.name())
      await check(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
