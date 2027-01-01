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
  const state = (window.probe = {
    writes: [],
    calls: [],
    selected: [],
    fault: null,
  });
  const instantiate = WebAssembly.instantiateStreaming;
  WebAssembly.instantiateStreaming = async (...args) => {
    const result = await instantiate(...args),
      w = result.instance.exports;
    function markdown(book, root, ptr, capacity) {
      state.calls.push({ root, ptr, capacity });
      return w.blood_ios_markdown(book, root, ptr, capacity);
    }
    function selected(book, keys, count, out, capacity) {
      state.selected.push({
        keys: Array.from(new Uint32Array(w.memory.buffer, keys, count)),
        capacity,
      });
      return w.blood_ios_selected_markdown(book, keys, count, out, capacity);
    }
    return {
      instance: {
        exports: {
          ...w,
          blood_ios_markdown: markdown,
          blood_ios_selected_markdown: selected,
        },
      },
    };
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
  const writeItems = navigator.clipboard.write?.bind(navigator.clipboard);
  if (writeItems)
    navigator.clipboard.write = (items) => {
      const trusted = state.gesture?.isTrusted,
        dispatching = !!state.gesture?.eventPhase,
        text = items[0].getType("text/plain").then((blob) => blob.text());
      text.catch(() => {});
      if (state.fault === "denied")
        return Promise.reject(new DOMException("Denied", "NotAllowedError"));
      const written = writeItems(items);
      if (state.fault === "hold")
        return Promise.all([
          written,
          text,
          new Promise((resolve) => (state.release = resolve)),
        ]).then(([, value]) =>
          state.writes.push({ text: value, trusted, dispatching }),
        );
      return Promise.all([written, text]).then(([, value]) => {
        state.writes.push({ text: value, trusted, dispatching });
        return value;
      });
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
  // Installed Chromium denies clipboard writes without this grant; WebKit
  // rejects the permission name and needs no grant.
  if (engine === "chromium")
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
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
    const session =
      engine === "chromium" && touch ? await context.newCDPSession(p) : null;
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const rowField = (scope, name) =>
      scope.getByRole("textbox", { name, exact: true });
    // macOS WebKit skips buttons on Tab unless full keyboard access is on.
    const tabKey =
      engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const tree = p.locator("#tree"),
      toast = p.locator("#captureToast"),
      menu = p.getByRole("dialog", { name: "More", exact: true }),
      bulletMenu = p.getByRole("dialog", {
        name: "Bullet actions",
        exact: true,
      });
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
      if (process.argv.includes("--capture"))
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
          await p.keyboard.press(tabKey);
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
    // A phone opens the single-row menu by holding the bullet dot (tap still
    // zooms). Chromium sends a real CDP touch hold; Playwright WebKit exposes
    // tap but not a timed hold, so it gets the same touch pointer sequence the
    // chips hold test uses. Choosing a command is a real tap in both engines.
    const holdBullet = async (id) => {
      const dot = tree.locator(`.line[data-id="${id}"] > .bullet`);
      const root = await tree.getAttribute("data-root");
      await dot.scrollIntoViewIfNeeded();
      const box = await dot.boundingBox();
      assert(box, "Bullet dot must be visible");
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      if (session) {
        const finger = (type) =>
          session.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: type === "touchEnd" ? [] : [{ x, y }],
          });
        await finger("touchStart");
        await expect(bulletMenu).toBeVisible();
        // Drift after the menu opens must not dismiss it on release.
        await session.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y + 14 }],
        });
        await finger("touchEnd");
      } else {
        const init = {
          pointerType: "touch",
          pointerId: 5,
          isPrimary: true,
          clientX: x,
          clientY: y,
        };
        await dot.dispatchEvent("pointerdown", init);
        await expect(bulletMenu).toBeVisible();
        await dot.dispatchEvent("pointerup", init);
      }
      await expect(bulletMenu).toBeVisible();
      await expect(tree).toHaveAttribute("data-root", root);
      await expect(tree.locator(`.line[data-id="${id}"]`)).toHaveAttribute(
        "aria-current",
        "true",
      );
    };
    const openBulletMenu = async (field) => {
      const id = await field.evaluate((el) => +el.closest(".line").dataset.id);
      if (touch) await holdBullet(id);
      else {
        await press(field);
        const line = tree.locator(`.line[data-id="${id}"]`);
        await line.hover();
        await line.locator(".rowMenu").click();
      }
      await expect(bulletMenu).toBeVisible();
      // A pointer or touch opening must not make the first command look chosen.
      await expect(bulletMenu).toBeFocused();
      return id;
    };
    const bulletCopy = async (field, { shots = false } = {}) => {
      const id = await openBulletMenu(field),
        before = await state(),
        [calls, writes] = await counts(),
        chosen = await p.evaluate(() => probe.selected.length);
      const bullet = button("Copy as Markdown", bulletMenu);
      await expect(bullet).toHaveCount(1);
      await expect(bullet).toBeInViewport({ ratio: 1 });
      await expect(bullet).toHaveAccessibleDescription(
        "Includes hidden children and spoilers",
      );
      assert((await bullet.boundingBox()).height >= (touch ? 44 : 36));
      if (shots) await capture("bullet-menu");
      await press(bullet);
      await expect(bulletMenu).toBeHidden();
      await expect(toast).toBeVisible();
      await expect(toast.locator(".markdownNotice")).toHaveText(
        "Branch copied as Markdown",
      );
      if (shots) await capture("bullet-copied");
      assert.deepEqual(await state(), before);
      assert.deepEqual(await counts(), [calls, writes + 1]);
      const { text, trusted, dispatching } = await p.evaluate(() =>
        probe.writes.at(-1),
      );
      assert(
        trusted && dispatching,
        "bullet clipboard write must run inside the trusted click",
      );
      const selectedCalls = await p.evaluate(() =>
        probe.selected.slice(-2).map(({ keys, capacity }) => [keys, capacity]),
      );
      assert.deepEqual(selectedCalls, [
        [[id], 0],
        [[id], Buffer.byteLength(text)],
      ]);
      assert.equal(await p.evaluate(() => probe.selected.length), chosen + 2);
      return text;
    };
    const bulletRefusal = async (field, beforePress = async () => {}) => {
      const before = await counts();
      await openBulletMenu(field);
      await beforePress();
      await press(button("Copy as Markdown", bulletMenu));
      await expect(bulletMenu).toBeHidden();
      assert.deepEqual(await counts(), before);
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
    if (touch) {
      // Moving off the dot before the hold completes stays a scroll gesture:
      // no row menu, no zoom. Tapping still zooms (checked below).
      const dot = tree.locator(".line:not([data-title]) > .bullet").first(),
        at = {
          pointerType: "touch",
          pointerId: 7,
          isPrimary: true,
          clientX: 20,
          clientY: 120,
        };
      await dot.dispatchEvent("pointerdown", at);
      await dot.dispatchEvent("pointermove", { ...at, clientY: 140 });
      await p.waitForTimeout(600);
      await dot.dispatchEvent("pointerup", { ...at, clientY: 140 });
      await expect(bulletMenu).toBeHidden();
      await expect(tree).toHaveAttribute("data-root", "0");
    }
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
    rows.push({
      ...rows[1],
      id: "neighbor",
      parentId: null,
      prevSiblingId: "10",
      text: "Neighbor after",
      isTask: false,
      completed: false,
      collapsed: false,
      mirrorOf: null,
      kind: null,
      locked: false,
      bookmarkedAt: null,
    });
    await importRows(rows);
    const pack = rowField(tree, "Edit source 1"),
      child = rowField(tree, "Edit source 2"),
      neighbor = rowField(tree, "Edit source 3");
    await child.fill("Map 🌙 · café");
    await ready();
    await press(button("Collapse"));
    await expect(tree.getByRole("textbox")).toHaveCount(2);
    await expect(child).toHaveCount(0);
    const folded = await copy();
    assert.match(
      folded,
      /^- \[ \] Pack the telescope[^]*\n  - Map 🌙 · café\n- Neighbor after$/,
    );
    assert.equal(
      await bulletCopy(pack, { shots: true }),
      "- [ ] " + rows[0].text + "\n  - Map 🌙 · café",
    );
    assert.equal(await bulletCopy(neighbor), "- Neighbor after");
    // A changed view must not release the target captured when the menu opened.
    await bulletRefusal(pack, () =>
      tree.evaluate((el) => el.setAttribute("data-root", "99")),
    );
    await tree.evaluate((el) => el.setAttribute("data-root", "0"));
    // Scribble blocks the same command without touching the selection buffer.
    await more("Scribble");
    await expect(p.locator("html")).toHaveClass(/scribble/);
    const scribbleSelected = await p.evaluate(() => probe.selected.length);
    await bulletRefusal(pack);
    await expect(toast).toContainText("Turn off Scribble to copy as Markdown.");
    assert.equal(
      await p.evaluate(() => probe.selected.length),
      scribbleSelected,
    );
    await press(trigger);
    await press(menu.getByRole("button", { name: /^Scribble/, pressed: true }));
    await expect(p.locator("html")).not.toHaveClass(/scribble/);
    await press(button("Undo"));
    await expect(child).toHaveText("Map 🌙 · café");
    await press(button("Undo"));
    await expect(child).toHaveText("Clean the lens 🌙 · bring wipes");
    await ready();
    // A peer edit after the menu opens refuses the stale target and writes nothing.
    await bulletRefusal(pack, async () => {
      const peer = await context.newPage();
      await peer.goto(p.url());
      await expect(peer.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
      await rowField(peer, "Edit source 3").fill("Peer edit");
      await expect(peer.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
      await peer.close();
      await p.bringToFront();
    });
    await expect(toast).toContainText("saved outline changed");
    await p.reload();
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
      "import, folded bullet copy, neighbors, view and peer guards, Scribble, Undo, >8 MiB refusal, smaller retry and retired lab exclusion passed",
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
      if (params === "&expedition&sync") {
        await p.keyboard.press("Escape");
        const field = tree.getByRole("textbox").first();
        await openBulletMenu(field);
        await expect(button("Copy as Markdown", bulletMenu)).toHaveCount(0);
        await p.keyboard.press("Escape");
        assert.deepEqual(await counts(), [0, 0]);
      }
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
