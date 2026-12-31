// node media.cjs [chromium|webkit] [--capture] — real Blood, no external network.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const dist = join(__dirname, "../web"),
  origin = "https://expedition.test";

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
    const errors = [],
      external = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.route("**/*", (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        file = url.pathname.slice(1) || "index.html";
      if (url.origin !== origin) {
        external.push([
          req.method(),
          url.href,
          req.resourceType(),
          req.headers().referer,
        ]);
        return route.fulfill({
          contentType: "text/html",
          body: "<p>Intercepted player</p>",
        });
      }
      if (
        /^[\w.-]+$/.test(file) &&
        existsSync(join(dist, file)) &&
        req.method() === "GET"
      )
        return route.fulfill({ path: join(dist, file) });
      errors.push(url.href);
      return route.abort();
    });
    if (!touch)
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin,
      });
    const p = await context.newPage(),
      url = origin + "/?pilot&local&expedition";
    const tree = p.locator("#tree"),
      more = p.locator("#more"),
      settings = p.locator("#plugins");
    const picker = p.getByRole("dialog", { name: "Display as" });
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const go = (name, scope) => press(button(name, scope));
    const saved = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    const source = p.getByRole("textbox", { name: /^Edit source 1,/ });
    const mirror = p.getByRole("textbox", { name: /^Edit mirror 4,/ });
    const other = tree.getByRole("textbox", { name: /^Edit source 12\b/ });
    const line = (field) => tree.locator(".line").filter({ has: field });
    const read = async (text) => {
      await expect(source).toHaveText(text);
      await expect(mirror).toHaveText(text);
      await saved();
    };
    const choose = async (field, current) => {
      await field.focus();
      await go("More");
      await go("Display as", more);
      await expect(button(current, picker)).toBeDisabled();
      await expect(button(current, picker)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    };
    const off = async (count) => {
      await expect(tree.locator("iframe")).toHaveCount(0);
      expect(external).toHaveLength(count);
    };
    const shot = async (tag) => {
      if (process.argv.includes("--capture"))
        await p.screenshot({
          path: join(__dirname, `${name}-media-${tag}.png`),
          animations: "disabled",
        });
    };
    const song = "https://youtu.be/a-B_5678901?t=3",
      markdown = `[🎵 Live](${song})`;
    const load = (field) => button("Load YouTube player", line(field));
    const youtube = [
      "GET",
      "https://www.youtube.com/embed/a-B_5678901",
      "document",
      origin + "/",
    ];
    const play = async (field, count) => {
      await press(load(field));
      const frame = line(field).locator("iframe");
      await expect(frame).toHaveAttribute(
        "sandbox",
        "allow-scripts allow-same-origin allow-presentation",
      );
      await expect(frame).toHaveAttribute("referrerpolicy", "strict-origin");
      await expect(
        frame.contentFrame().getByText("Intercepted player"),
      ).toBeVisible();
      await expect(frame).toBeInViewport();
      await expect(tree.locator("iframe")).toHaveCount(1);
      expect(external).toEqual(Array(count).fill(youtube));
    };
    const toggle = async (enabled) => {
      await go("More");
      await go("Plugins", more);
      const plugin = settings.getByRole("switch", { name: "Embeds" });
      await press(plugin);
      await expect(plugin).toHaveAttribute("aria-checked", String(enabled));
      await go("Done", settings);
    };
    await p.goto(url);
    await read("Field notes 🌙");
    expect(await p.evaluate(() => matchMedia("(pointer:coarse)").matches)).toBe(
      touch,
    );
    for (const invalid of [
      "watch " + song,
      "[one](https://vimeo.com/1)[two](https://vimeo.com/2)",
      "https://vimeo.com.evil.test/1",
    ]) {
      await other.fill(invalid);
      await go("More");
      await expect(button("Display as", more)).toHaveCount(0);
      await go("Close", more);
    }
    await mirror.fill("");
    await mirror.focus();
    if (touch)
      await mirror.evaluate((el, text) => {
        const data = new DataTransfer();
        data.setData("text/plain", text);
        const paste = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(paste, "clipboardData", { value: data });
        el.dispatchEvent(paste);
      }, markdown);
    else {
      await p.evaluate((text) => navigator.clipboard.writeText(text), markdown);
      await p.keyboard.press("ControlOrMeta+v");
    }
    await read(markdown);
    await off(0);
    await choose(mirror, "Link title");
    await expect(picker).toContainText("Changes all 2 places");
    await shot("menu");
    await expect(picker).toContainText("replace the link title");
    expect(
      await picker
        .locator("#displayHelp")
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
    ).toBe(true);
    await go("Cancel", picker);
    await expect(mirror).toBeFocused();
    await read(markdown);
    await choose(mirror, "Link title");
    await go("Embed", picker);
    await read(song);
    await expect(mirror).toBeFocused();
    await expect(load(mirror)).toHaveAccessibleDescription(
      /IP address.*YouTube.*cookies/,
    );
    await expect(load(source)).toBeVisible();
    await shot("offer");
    await off(0);
    await p.keyboard.press("Control+z");
    await read(markdown);
    await expect(mirror).toBeFocused();
    await expect(load(mirror)).toHaveCount(0);
    await p.keyboard.press("Control+Shift+z");
    await read(song);
    await expect(load(mirror)).toBeVisible();
    await off(0);
    await p.reload();
    await read(song);
    await expect(load(source)).toBeVisible();
    await off(0);
    await load(source).evaluate((el) => el.click());
    await off(0);
    await play(mirror, 1);
    await expect(load(source)).toHaveAttribute("aria-expanded", "false");
    await shot("playing");
    await go("Remove YouTube player", line(mirror));
    await off(1);
    await play(source, 2);
    await press(line(source).locator(".bullet"));
    await expect(line(source)).toHaveAttribute("data-title", "");
    await expect(load(source)).toBeVisible();
    await off(2);
    await play(source, 3);
    await go("Back");
    await read(song);
    await off(3);
    await play(mirror, 4);
    await mirror.fill(song + "0");
    await read(song + "0");
    await off(4);
    await expect(load(source)).toBeVisible();
    await expect(load(mirror)).toBeVisible();
    await play(mirror, 5);
    await toggle(false);
    await expect(load(mirror)).toHaveCount(0);
    await off(5);
    await p.reload();
    await read(song + "0");
    await mirror.focus();
    await go("More");
    await expect(button("Display as", more)).toHaveCount(0);
    await go("Close", more);
    await off(5);
    await toggle(true);
    await expect(load(mirror)).toBeVisible();
    await off(5);
    await choose(source, "Embed");
    await go("Plain URL", picker);
    await read(song + "0");
    await expect(load(source)).toHaveCount(0);
    await choose(mirror, "Plain URL");
    await go("Link title", picker);
    await read(`[${song}0](${song}0)`);
    await off(5);
    await choose(source, "Link title");
    await expect(picker).not.toContainText("replace the link title");
    await expect(picker).toContainText("Changes all 2 places");
    await go("Cancel", picker);
    await p.keyboard.press("Control+z");
    await read(song + "0");
    await expect(load(source)).toHaveCount(0);
    await p.keyboard.press("Control+z");
    await expect(load(source)).toBeVisible();
    await saved();
    await off(5);
    await p.goto(url + "&embeds=off");
    await read(song + "0");
    await expect(load(source)).toHaveCount(0);
    await go("More");
    await go("Plugins", more);
    await expect(
      settings.getByRole("switch", { name: "Embeds" }),
    ).toBeDisabled();
    await p.goto(url);
    await read(song + "0");
    await play(source, 6);
    const peer = await context.newPage();
    await peer.goto(url);
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await peer.evaluate(() =>
      localStorage.setItem("dotflowy:pilot:plugin:embeds", "off"),
    );
    await expect(load(source)).toHaveCount(0);
    await off(6);
    await peer.evaluate(() =>
      localStorage.setItem("dotflowy:pilot:plugin:embeds", "on"),
    );
    await expect(load(source)).toBeVisible();
    await off(6);
    await p.bringToFront();
    await choose(mirror, "Embed");
    await peer
      .getByRole("textbox", { name: /^Edit source 1,/ })
      .fill("Newer version");
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await go("Link title", picker);
    await expect(picker).toBeHidden();
    await read(song + "0");
    await p.reload();
    await read("Newer version");
    await off(6);
    await other.fill("https://vimeo.com/123/Ab3?share=copy");
    await choose(other, "Plain URL");
    await go("Embed", picker);
    await expect(button("Load Vimeo player")).toBeVisible();
    await off(6);
    await go("Load Vimeo player");
    const frame = tree.locator("iframe");
    await expect(
      frame.contentFrame().getByText("Intercepted player"),
    ).toBeVisible();
    await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(external[6]).toEqual([
      "GET",
      "https://player.vimeo.com/video/123?h=Ab3",
      "document",
      undefined,
    ]);
    await other.fill("https://open.spotify.com/track/Ab3?si=xyz");
    await saved();
    await off(7);
    await go("Load Spotify player");
    await expect(
      frame.contentFrame().getByText("Intercepted player"),
    ).toBeVisible();
    expect(external[7]).toEqual([
      "GET",
      "https://open.spotify.com/embed/track/Ab3",
      "document",
      undefined,
    ]);
    await other.fill("https://x.com/User_1/status/9007199254740993?s=20");
    await saved();
    await expect(button("Open on X ↗")).toBeVisible();
    await expect(button("Load X player")).toHaveCount(0);
    await off(8);
    await choose(other, "Embed");
    await p.evaluate(() => (location.hash = "changed"));
    await expect(picker).toBeHidden();
    await expect(button("Open on X ↗")).toHaveCount(0);
    await off(8);
    expect(errors).toEqual([]);
    console.log(
      name,
      "paste, explicit display, mirrors, Undo/Redo, reload, consent, route, plugin and stale revision passed; eight intercepted player requests",
    );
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
