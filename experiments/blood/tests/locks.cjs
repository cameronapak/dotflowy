// node locks.cjs [--capture] [chromium|webkit]. Uses the private build, no server.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const origin = "https://locks.test",
  dist = join(__dirname, "../web");
const wasm = join(dist, "editor.wasm");
const names = WebAssembly.Module.exports(
  new WebAssembly.Module(readFileSync(wasm)),
).map((e) => e.name);
for (const name of ["blood_ios_lock_action", "blood_ios_set_locked"])
  assert(names.includes(name), `Missing ${name} in ${wasm}`);
console.log(wasm);

function observe() {
  const instantiate = WebAssembly.instantiateStreaming;
  const calls = (window.calls = []);
  WebAssembly.instantiateStreaming = async (...args) => {
    const result = await instantiate(...args),
      w = result.instance.exports;
    function set(book, key, locked) {
      const result = window.refuse
        ? 0
        : w.blood_ios_set_locked(book, key, locked);
      calls.push([key, locked, result]);
      return result;
    }
    return { instance: { exports: { ...w, blood_ios_set_locked: set } } };
  };
}

async function run(engine) {
  const name = engine.name(),
    touch = engine === webkit;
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
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    await context.addInitScript(observe);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== origin ||
        !/^\/[\w.-]+$/.test(url.pathname) ||
        route.request().method() !== "GET"
      )
        return route.abort();
      return route.fulfill({
        path: url.pathname === "/editor.wasm" ? wasm : join(dist, url.pathname),
      });
    });
    const p = await context.newPage();
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const go = (name, scope) => press(button(name, scope));
    const tree = p.locator("#tree"),
      menu = p.locator("#more"),
      dialog = p.locator("#transfer[open]");
    const box = (n) =>
      tree.getByRole("textbox", {
        name: new RegExp(`^(Edit|Locked|Read-only) (source|mirror) ${n}\\b`),
      });
    const ready = async (page = p) => {
      await expect(button("More", page)).toBeVisible();
      await expect(page.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const more = async (label) => {
      await go("More");
      await go(label, menu);
      await expect(menu).toBeHidden();
    };
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      assert.deepEqual(
        await p.evaluate(() =>
          [...document.querySelectorAll("dialog[open],main,#transfer .copy")]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.tagName),
        ),
        [],
      );
      if (process.argv.includes("--capture"))
        await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    const calls = () => p.evaluate(() => window.calls);
    const absent = async () => {
      await go("More");
      await expect(menu).toBeVisible();
      await expect(
        menu.getByRole("button", {
          name: /^(Lock|Unlock) (branch|this page)…$/,
        }),
      ).toHaveCount(0);
      await p.keyboard.press("Escape");
    };
    const ask = async (verb, page = false, keyboard = false) => {
      const label = verb + (page ? " this page…" : " branch…");
      if (keyboard) {
        await p.keyboard.press("Control+Shift+.");
        await expect(menu).toHaveAccessibleName("Bullet actions");
        const item = button(label, menu);
        const count = await menu.getByRole("button").count();
        for (
          let i = 0;
          i < count &&
          !(await item.evaluate((el) => el === document.activeElement));
          i++
        )
          await p.keyboard.press("Tab");
        await expect(item).toBeFocused();
        await p.keyboard.press("Space");
      } else await more(label);
      await expect(dialog).toHaveAccessibleDescription(
        verb === "Lock" ? /including hidden bullets/ : /mirrors/,
      );
      await expect(button("Cancel", dialog)).toBeFocused();
      await expect(button(verb, dialog)).toBeInViewport({ ratio: 1 });
      assert(
        (await button(verb, dialog).boundingBox()).height >= (touch ? 44 : 36),
      );
    };
    const change = async (verb, key, keyboard = false) => {
      const before = await calls();
      if (keyboard) {
        await p.keyboard.press("Tab");
        await expect(button(verb, dialog)).toBeFocused();
        await p.keyboard.press("Enter");
      } else await go(verb, dialog);
      await expect(dialog).toHaveCount(0);
      await ready();
      assert.deepEqual(await calls(), [...before, [+key, verb === "Lock", 1]]);
    };
    const open = async (params) => {
      await p.goto(origin + "/index.html?pilot&local" + params);
      await ready();
    };
    await open("&expedition");
    assert.equal(
      await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
      touch,
    );
    const seed = JSON.parse(
      readFileSync(join(dist, "Expedition.dfo")).subarray(8),
    ).find((row) => row.parentId === "10");
    const node = (id, text, parentId = null, prevSiblingId = null) => ({
      ...seed,
      id,
      text,
      parentId,
      prevSiblingId,
    });
    const rows = [
      node("sky", "Night sky"),
      node("scope", "Telescope", "sky"),
      node("lens", "Clean the lens", "scope"),
      { ...node("nested", "Shared map", "sky", "scope"), mirrorOf: "map" },
      { ...node("alias", "Mirror fallback", null, "sky"), mirrorOf: "sky" },
      node("map", "Star chart", null, "alias"),
      node("reader", "Check north", "map"),
      node("trip", "Packing list", null, "map"),
    ];
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      more("Open synthetic JSON…"),
    ]);
    await chooser.setFiles({
      name: "Observatory.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rows)),
    });
    await Promise.all([p.waitForURL(/copy=/), go("Open as copy")]);
    await ready();
    const key = (n) => box(n).evaluate((el) => el.closest(".line").dataset.id);
    const root = await key(1),
      mirror = await key(5),
      scope = await key(2),
      lens = await key(3);
    await press(box(2));
    await box(2).dispatchEvent("compositionstart");
    await go("More");
    await expect(menu).toBeHidden();
    await box(2).dispatchEvent("compositionend");
    await box(2).fill("Telescope 🌙");
    await press(box(5));
    await ask("Lock", false, !touch);
    await expect(dialog).toContainText("Night sky");
    await expect(dialog).toContainText("6 bullets outside this branch");
    await shot("confirm");
    await go("Cancel", dialog);
    await expect(box(2)).toHaveText("Telescope 🌙");
    assert.deepEqual(await calls(), []);
    await p.evaluate(() => (window.refuse = true));
    await press(box(5));
    await ask("Lock");
    await go("Lock", dialog);
    await expect(dialog.getByRole("alert")).toContainText("Nothing changed");
    await go("Close", dialog);
    assert.deepEqual(await calls(), [[+mirror, true, 0]]);
    await expect(box(1)).toBeEditable();
    await p.evaluate(() => (window.refuse = false));
    {
      await press(box(5));
      await ask("Lock", false, !touch);
      await change("Lock", mirror, !touch);
      await expect(box(5)).toBeFocused();
      for (let i = 1; i <= 7; i++)
        await expect(box(i)).toHaveAttribute("aria-readonly", "true");
      await expect(box(8)).toBeEditable();
      await press(box(7));
      await expect(
        button(/Show mirror: Locked through a mirror in Night sky/),
      ).toBeVisible();
      await shot("through-mirror");
      await absent();
      await go("Undo");
      await expect(box(5)).toBeEditable();
      await expect(box(2)).toHaveText("Telescope 🌙");
      await expect(box(7)).toBeEditable();
      await expect(box(5)).toBeFocused();
      await go("Redo");
      await expect(box(2)).not.toBeEditable();
      await ready();
      await p.reload();
      await ready();
      await expect(box(2)).toHaveText("Telescope 🌙");
      await expect(box(7)).not.toBeEditable();
      await more("Export JSON…");
      const [download] = await Promise.all([
        p.waitForEvent("download"),
        go("Download .json"),
      ]);
      assert.deepEqual(
        JSON.parse(readFileSync(await download.path()))
          .filter((row) => row.locked)
          .map((row) => row.id),
        ["sky"],
      );
      await press(box(1));
      await ask("Unlock");
      await change("Unlock", root);
      await expect(box(7)).toBeEditable();
      await go("Undo");
      await expect(box(1)).not.toBeEditable();
      await go("Redo");
      await expect(box(1)).toBeEditable();
      await press(button("Show mirror children").last());
      const projection = tree.getByRole("group", { name: "Mirror children" });
      const projected = projection
        .getByRole("textbox")
        .filter({ hasText: "Telescope" });
      await press(projected);
      await ask("Lock");
      await change("Lock", scope);
      await expect(projected).toBeFocused();
      await expect(projected).not.toBeEditable();
      await expect(box(5)).toBeEditable();
      await expect(box(3)).not.toBeEditable();
      await ask("Unlock");
      await change("Unlock", scope);
      await expect(projected).toBeEditable();
      await expect(projected).toBeFocused();
      await go("Hide mirror children");
      console.log(
        name,
        "source, mirror, inherited, projected child, undo/redo and reload passed",
      );
    }
    await press(box(3));
    await ask("Lock");
    await change("Lock", lens);
    await press(button("Zoom in: Night sky").first());
    await press(box(2));
    await go("More");
    await expect(button("Lock branch…", menu)).toBeVisible();
    await expect(button("Lock this page…", menu)).toBeVisible();
    await button("Lock branch…", menu).scrollIntoViewIfNeeded();
    await shot("page-menu");
    await go("Lock this page…", menu);
    await expect(dialog).toContainText("Night sky");
    await expect(dialog).toContainText("3 bullets outside this branch");
    {
      await change("Lock", root);
      await expect(box(1)).not.toBeEditable();
      await expect(tree).toHaveAttribute("data-root", root);
      await press(box(2));
      await expect(button(/Show lock: Locked by Night sky/)).toBeVisible();
      await shot("page-locked");
      await go("Collapse");
      await expect(box(3)).toHaveCount(0);
      await go("Expand");
      await press(box(3));
      await go("More");
      await expect(button("Unlock branch…", menu)).toHaveCount(0);
      await go("Unlock this page…", menu);
      await shot("unlock");
      await change("Unlock", root);
      await expect(box(2)).toBeEditable();
      await expect(tree).toHaveAttribute("data-root", root);
      await expect(box(3)).not.toBeEditable();
      await press(box(3));
      await ask("Unlock");
      await change("Unlock", lens);
      await go("Back");
      await press(box(1));
      await more("Focus session…");
      await go("Start focus session");
      await go("End session");
      const draft = p.getByRole("textbox", { name: "How did it go?" });
      await draft.fill("Keep my reflection");
      await press(box(1));
      await ask("Lock");
      await change("Lock", root);
      await expect(draft).toHaveValue("Keep my reflection");
      await expect(button("Save")).toBeDisabled();
      await go("Undo");
      await expect(box(1)).toBeEditable();
      await expect(draft).toHaveValue("Keep my reflection");
      await expect(button("Save")).toBeEnabled();
      await go("Skip");
      await go("Discard");
      console.log(name, "zoomed page identity and Focus draft passed");
    }
    const before = await calls();
    await press(box(2));
    await ask("Lock");
    const labKey =
      "dotflowy:pilot:lab:recovery:" +
      new URL(p.url()).searchParams.get("copy");
    await p.evaluate((key) => localStorage.setItem(key, "null"), labKey);
    await go("Lock", dialog);
    await expect(dialog.getByRole("alert")).toContainText("changed");
    await go("Close", dialog);
    await absent();
    await p.evaluate((key) => localStorage.removeItem(key), labKey);
    await press(box(2));
    await ask("Lock");
    const peer = await context.newPage();
    await peer.goto(p.url());
    await ready(peer);
    await peer
      .getByRole("textbox")
      .filter({ hasText: "Packing list" })
      .fill("Shared tent");
    await ready(peer);
    await peer.close();
    await p.bringToFront();
    await go("Lock", dialog);
    await expect(dialog.getByRole("alert")).toContainText(
      "saved outline changed",
    );
    await expect(button("Reload", dialog)).toBeVisible();
    await expect(dialog).not.toContainText("becomes read-only");
    await shot("stale");
    await go("Close", dialog);
    await expect(box(2)).toBeEditable();
    assert.deepEqual(await calls(), before);
    await go("Redo");
    await expect(p.locator("#status")).toContainText("saved copy");
    await expect(box(1)).toBeEditable();
    // Corrupt only this disposable browser context's current head, leaving the previous version valid.
    await p.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open("blood-outline-preview");
          req.onsuccess = () => {
            const tx = req.result.transaction("books", "readwrite"),
              store = tx.objectStore("books");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            const copy = new URLSearchParams(location.search).get("copy");
            const keys = store.getAllKeys();
            keys.onsuccess = () =>
              store.put(
                {},
                keys.result.find(
                  ([id, part]) => id.endsWith(copy) && part === "current",
                ),
              );
          };
        }),
    );
    await p.reload();
    await expect(p.locator("#localState")).toHaveAttribute(
      "data-state",
      "recovered",
    );
    await press(box(1));
    await absent();
    await expect(box(1)).not.toBeEditable();
    assert.deepEqual(await calls(), []);
    for (const params of [
      "",
      "&lab",
      "&sync",
      "&expedition&lab",
      "&expedition&sync",
    ]) {
      await open(params);
      await absent();
    }
    assert.deepEqual(errors, []);
    console.log(
      name,
      "IME, cancellation, refusal, retired lab, stale peer, read-only recovery and excluded routes passed",
    );
  } finally {
    await browser.close();
  }
}

(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv.includes(engine === webkit ? "chromium" : "webkit"))
      await run(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
