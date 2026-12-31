// node check.cjs [--capture] [chromium|webkit] [desktop|touch]
// No server or shared profile. All browser requests served from the private dist.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const origin = "https://markdown.test";
const dist = join(__dirname, "../web");

function observe() {
  if (location.protocol !== "https:") return;
  const state = (window.probe = { writes: [], calls: [], fault: null });
  const instantiate = WebAssembly.instantiateStreaming;
  WebAssembly.instantiateStreaming = async (...args) => {
    const result = await instantiate(...args),
      w = result.instance.exports;
    function markdown(book, root, ptr, capacity) {
      state.calls.push({ root, ptr, capacity });
      return w.blood_ios_markdown(book, root, ptr, capacity);
    }
    return { instance: { exports: { ...w, blood_ios_markdown: markdown } } };
  };
  // Observe real clipboard writes. Inject only the browser denial path; gate one
  // successful resolution to distinguish an attempted copy from a confirmed one.
  const write = navigator.clipboard.writeText.bind(navigator.clipboard);
  document.addEventListener(
    "click",
    (event) => {
      state.gesture = event;
    },
    true,
  );
  navigator.clipboard.writeText = (text) => {
    state.writes.push({
      text,
      trusted: state.gesture?.isTrusted,
      dispatching: !!state.gesture?.eventPhase,
    });
    if (state.fault === "denied")
      return Promise.reject(new DOMException("Denied", "NotAllowedError"));
    const writing = write(text);
    if (state.fault === "hold")
      return Promise.all([
        writing,
        new Promise((resolve) => (state.release = resolve)),
      ]);
    return writing;
  };
}

async function run(browser, touch) {
  const engine = browser.browserType().name();
  const name = `${engine}-${touch ? "touch" : "desktop"}`;
  const context = await browser.newContext({
    ...(touch
      ? devices["iPhone 14"]
      : { viewport: { width: 1128, height: 657 } }),
    deviceScaleFactor: 2,
    serviceWorkers: "block",
  });
  try {
    context.setDefaultTimeout(4500);
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.addInitScript(observe);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== "GET")
        return route.abort();
      // Exercise the actual lab menu without contacting the isolated lab.
      if (url.pathname === "/" || url.pathname === "/lab.js") {
        const file = url.pathname === "/" ? "index.html" : "lab.js";
        return route.fulfill({
          contentType:
            file === "index.html"
              ? "text/html; charset=utf-8"
              : "text/javascript",
          body: readFileSync(join(dist, file), "utf8").replace(
            "http://127.0.0.1:4767",
            origin,
          ),
        });
      }
      if (!/^\/[\w.-]+$/.test(url.pathname)) return route.abort();
      return route.fulfill({ path: join(dist, url.pathname) });
    });
    const p = await context.newPage();
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const tree = p.locator("#tree"),
      toast = p.locator("#captureToast"),
      menu = p.getByRole("dialog", { name: "More", exact: true });
    const trigger = button("More"),
      item = button("Copy as Markdown", menu);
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
    const more = async (label) => {
      await press(trigger);
      await press(button(label, menu));
    };
    const importRows = async (rows) => {
      const [chooser] = await Promise.all([
        p.waitForEvent("filechooser"),
        more("Open synthetic JSON…"),
      ]);
      await chooser.setFiles({
        name: "Observatory.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(rows)),
      });
      const old = p.url();
      await Promise.all([
        p.waitForURL((url) => url.href !== old && url.searchParams.has("copy")),
        press(button("Open as copy")),
      ]);
      await ready();
    };
    const fault = (value) =>
      p.evaluate((value) => (probe.fault = value), value);
    const counts = () =>
      p.evaluate(() => [probe.calls.length, probe.writes.length]);
    const state = () =>
      p.evaluate(() => [
        location.href,
        history.length,
        history.state,
        document.querySelector("#tree").dataset.root,
        document.querySelector(".line[aria-current=true]")?.dataset.id,
        ...[...document.querySelectorAll(".line")].map((n) => [
          n.dataset.id,
          n.hasAttribute("data-locked"),
          n.querySelector(".rowText")?.textContent,
        ]),
      ]);
    const capture = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      assert.deepEqual(
        await p.evaluate(() =>
          [
            ...document.querySelectorAll(
              "dialog[open],main,#captureToast:not([hidden])",
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
        [],
      );
      if (process.argv.includes("--capture") && touch === (engine === "webkit"))
        await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    const copy = async (keyboard = false, shots = false) => {
      const before = await state(),
        root = Number(await tree.getAttribute("data-root"));
      const [calls, writes] = await counts();
      if (keyboard) {
        await trigger.press("Enter");
        for (
          let i = 0;
          i < 8 &&
          !(await item.evaluate((el) => el === document.activeElement));
          i++
        )
          await p.keyboard.press("Tab");
        await expect(item).toBeFocused();
      } else await press(trigger);
      await expect(item).toBeInViewport({ ratio: 1 });
      await expect(item).toHaveAccessibleDescription(
        (root ? "This page" : "Entire outline") + ", including hidden bullets",
      );
      await expect(item.locator("small")).toBeVisible();
      assert(
        await item.evaluate((button) => {
          const label = button
              .querySelector("small")
              .parentElement.getBoundingClientRect(),
            frame = button.getBoundingClientRect();
          return label.top >= frame.top && label.bottom <= frame.bottom;
        }),
        "Both lines must fit inside the focus ring",
      );
      assert((await item.boundingBox()).height >= (touch ? 44 : 36));
      if (shots) await capture("more");
      if (keyboard) await p.keyboard.press("Space");
      else await press(item);
      await expect(menu).toBeHidden();
      if (await p.evaluate(() => probe.fault === "hold")) {
        await expect(toast).toBeHidden();
        await p.evaluate(() => {
          probe.release();
          probe.fault = null;
        });
      }
      await expect(toast).toBeVisible();
      await expect(toast.locator(".markdownNotice")).toHaveText(
        root ? "Page copied as Markdown" : "Outline copied as Markdown",
      );
      if (shots) await capture("copied");
      assert.deepEqual(await state(), before);
      assert.deepEqual(await counts(), [calls + 2, writes + 1]);
      const { text, trusted, dispatching } = await p.evaluate(() =>
        probe.writes.at(-1),
      );
      assert(
        trusted && dispatching,
        "clipboard write must run inside the trusted click",
      );
      const [size, write] = await p.evaluate(() => probe.calls.slice(-2));
      assert.deepEqual(size, { root, ptr: 0, capacity: 0 });
      assert(
        write.ptr &&
          write.root === root &&
          write.capacity === Buffer.byteLength(text),
      );
      return text;
    };
    const select = async (field) => {
      await press(field);
      await field.evaluate((el) => {
        const text = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode();
        getSelection().setBaseAndExtent(text, 4, text, 1);
      });
      return p.evaluate(() => [
        String(getSelection()),
        getSelection().anchorOffset,
        getSelection().focusOffset,
      ]);
    };
    const selected = async (field, prior) => {
      await expect(field).toBeFocused();
      assert.deepEqual(
        await p.evaluate(() => [
          String(getSelection()),
          getSelection().anchorOffset,
          getSelection().focusOffset,
        ]),
        prior,
      );
    };
    await open("&expedition");
    assert.equal(
      await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
      touch,
    );
    const dust = tree.getByRole("textbox", {
      name: "Edit source 3",
      exact: true,
    });
    const weather = tree
      .getByRole("textbox")
      .filter({ hasText: "Check the weather" });
    await expect(weather).toBeVisible();
    await more("Show completed");
    await expect(weather).toHaveCount(0);
    await fault("hold");
    const home = await copy(true, true);
    await expect(trigger).toBeFocused();
    await expect(button("Undo")).toBeDisabled();
    assert.equal(home.match(/Check the weather/g)?.length, 2);
    assert.equal(home.match(/Dust cover/g)?.length, 2);
    assert.match(home, /東京 · café/);
    assert.match(home, /Locked archive/);
    assert.doesNotMatch(home, /fallback/i);
    const zoom = tree.getByRole("button", { name: /^Zoom in: Field notes/ });
    await press(zoom.last()); // Physical mirror opens its source page.
    await expect(tree).not.toHaveAttribute("data-root", "0");
    const prior = await select(dust);
    const page = await copy();
    await selected(dust, prior);
    await capture("scope");
    assert.match(
      page,
      /^Field notes 🌙\n  1\. Check the weather[^\n]*\n  - Dust cover$/,
    );
    assert.doesNotMatch(page, /Locked archive|telescope|fallback/i);
    await press(button("Back"));
    await expect(tree).toHaveAttribute("data-root", "0");
    await press(button("Zoom in: Locked archive"));
    const locked = await copy();
    assert.match(locked, /^- Locked archive\n  - Shared itinerary/);
    await expect(tree.getByRole("textbox")).toHaveCount(2);
    for (const field of await tree.getByRole("textbox").all())
      await expect(field).not.toBeEditable();
    await press(button("Back"));
    await press(dust);
    await dust.dispatchEvent("compositionstart");
    const unchanged = await counts();
    await press(trigger);
    await expect(menu).toBeHidden();
    await dust.dispatchEvent("compositionend");
    await more("Scribble");
    await more("Copy as Markdown");
    await expect(toast).toContainText("Turn off Scribble");
    await press(trigger);
    await press(menu.getByRole("button", { name: /^Scribble/, pressed: true }));
    assert.deepEqual(await counts(), unchanged);
    await press(button("Today's daily note"));
    await expect(p.locator("#emptyDay")).toBeVisible();
    await more("Copy as Markdown");
    await expect(toast).toContainText("Nothing to copy");
    assert.deepEqual(await counts(), unchanged);
    await press(button("Back"));
    await fault("denied");
    await more("Copy as Markdown");
    const manual = p.getByRole("dialog", { name: "Copy Markdown manually" });
    const preview = manual.getByRole("textbox", { name: "Markdown" });
    await expect(preview).toBeVisible();
    await expect(preview).not.toBeEditable();
    await expect(preview).toHaveValue(home);
    assert.deepEqual(
      await preview.evaluate((el) => [el.selectionStart, el.selectionEnd]),
      [0, home.length],
    );
    assert.deepEqual(await counts(), [unchanged[0] + 2, unchanged[1] + 1]);
    await capture("denied");
    await fault(null);
    await press(button("Done", manual));
    await expect(manual).toHaveCount(0);
    assert.equal(await copy(), home);
    await expect(button("Undo")).toBeDisabled();
    console.log(
      name,
      "Expedition Home, mirror page, locked page, selection, keyboard, masking, IME, date, permission and retry passed",
    );

    const rows = JSON.parse(
      readFileSync(join(dist, "Expedition.dfo")).subarray(8),
    ).filter((n) => n.id === "10" || n.parentId === "10");
    rows[0].prevSiblingId = null;
    await importRows(rows);
    const child = tree.getByRole("textbox").last();
    await child.fill("Map 🌙 · café");
    await ready();
    await press(button("Collapse"));
    await expect(tree.getByRole("textbox")).toHaveCount(1);
    const folded = await copy();
    assert.match(folded, /^- \[ \] Pack the telescope[^]*\n  - Map 🌙 · café$/);
    await press(button("Undo"));
    await expect(child).toHaveText("Map 🌙 · café");
    await press(button("Undo"));
    await expect(child).toHaveText("Clean the lens 🌙 · bring wipes");
    await ready();
    // Expand a small input beyond 8 MiB in Blood itself. A refused Home copy
    // must not write even a prefix or prevent copying a smaller page afterward.
    const source = {
      ...rows[0],
      text: "Telescope",
      collapsed: true,
      isTask: false,
    };
    const many = [source, { ...rows[1], text: "x".repeat(16384) }];
    for (let i = 0; i < 512; i++)
      many.push({
        ...source,
        id: `mirror-${i}`,
        mirrorOf: source.id,
        collapsed: false,
        prevSiblingId: i ? `mirror-${i - 1}` : source.id,
        text: "Fallback",
      });
    await importRows(many);
    await more("Copy as Markdown");
    await expect(toast).toContainText("Nothing copied");
    assert.deepEqual(await counts(), [1, 0]);
    await press(
      tree.getByRole("button", { name: "Zoom in: Telescope" }).first(),
    );
    assert.equal(await copy(), "- Telescope\n  - " + "x".repeat(16384));
    await p.evaluate(() =>
      localStorage.setItem(
        "dotflowy:pilot:lab:recovery:" +
          new URLSearchParams(location.search).get("copy"),
        "null",
      ),
    );
    await p.reload();
    await ready();
    await press(trigger);
    await expect(menu).toBeVisible();
    await expect(item).toHaveCount(0);
    console.log(
      name,
      "import, folded edit, Undo, >8 MiB refusal, smaller retry and retired lab exclusion passed",
    );

    await open("");
    const note = p.locator("#note");
    const old = await select(note);
    const pilot = await copy();
    await selected(note, old);
    assert.match(pilot, /Meet at dusk/);
    await note.dispatchEvent("compositionstart");
    await press(trigger);
    await expect(menu).toBeVisible();
    await expect(item).toHaveCount(0);
    await p.keyboard.press("Escape");
    await note.dispatchEvent("compositionend");
    await press(tree.getByRole("button", { name: /^Zoom in:/ }).first());
    await expect(tree).not.toHaveAttribute("data-root", "0");
    await copy(true);
    await press(button("Today's daily note"));
    await expect(p.locator("#emptyDay")).toBeVisible();
    const before = await counts();
    await more("Copy as Markdown");
    await expect(toast).toContainText("Nothing to copy");
    assert.deepEqual(await counts(), before);
    for (const params of ["&lab", "&expedition&lab", "&expedition&sync"]) {
      await open(params);
      await press(trigger);
      await expect(menu).toBeVisible();
      await expect(item).toHaveCount(0);
      assert.deepEqual(await counts(), [0, 0]);
    }
    await p.goto(origin + "/?pilot&local&lab");
    await ready();
    await press(trigger);
    await expect(button("Open shared test outline", menu)).toBeVisible();
    await expect(item).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log(name, "original pilot and lab exclusion passed");
  } finally {
    await context.close();
  }
}

(async () => {
  for (const engine of [chromium, webkit]) {
    if (process.argv.includes(engine === chromium ? "webkit" : "chromium"))
      continue;
    const browser = await engine.launch();
    try {
      for (const touch of [false, true])
        if (!process.argv.includes(touch ? "desktop" : "touch"))
          await run(browser, touch);
    } finally {
      await browser.close();
    }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
