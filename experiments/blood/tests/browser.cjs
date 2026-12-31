const { chromium, webkit, devices, expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { readFileSync, mkdirSync } = require("node:fs");
const [, , origin, engine, journey] = process.argv;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.notEqual(new URL(origin).port, "4767");
const touch = engine === "webkit";
const dist = join(__dirname, "../web");
const root = origin + "/?pilot&local&lab";
const peer = async (body) => {
  const result = await fetch(origin + "/lab", {
    method: "POST",
    headers: { origin, "content-type": "application/json", "x-blood-lab": "1" },
    body: JSON.stringify({ client: "ios", ...body }),
  });
  const value = await result.json();
  assert.equal(value.state, "ready", JSON.stringify(value));
  return value;
};
const node = (rows, id) => rows.find((row) => row.id === id);
const byId = (list) => new Map(list.map((n) => [n.id, n]));

(async () => {
  const launch = {};
  const type = touch ? webkit : chromium;
  const position = [
    "mixed",
    "split",
    "peerRemoval",
    "position",
    "rival",
    "swaps",
    "gap",
  ].includes(journey);
  const persistent =
    position ||
    journey === "completion" ||
    journey === "conflict" ||
    journey === "remove" ||
    journey === "peerDeletion";
  let browser, context;
  try {
    const sent = [],
      bodies = [],
      errors = [],
      answers = [];
    const checks = [],
      states = [];
    let offline, held;
    let loseReply = false,
      holdReply;
    const policy = (await fetch(origin)).headers.get("content-security-policy");
    const intercept = async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, origin);
      if (url.pathname === "/lab") {
        assert.equal(request.headers()["x-blood-lab"], "1");
        const body = request.postDataJSON();
        if (body.action === "check") {
          assert.equal(request.method(), "POST");
          assert.deepEqual(body, {
            client: "web",
            action: "check",
            base: body.base,
          });
          checks.push(body.base);
          // Only the watcher cases inspect or delay check replies. Let the
          // browser own cancellation during reload instead of fulfilling a
          // Playwright fetch into a WebKit document that's already gone.
          if (!["watch", "idle", "bounded"].includes(journey))
            return route.continue();
          if (offline) return route.abort();
          const response = await route.fetch();
          states.push(await response.json());
          if (held) await held.promise;
          return route.fulfill({ response });
        }
        sent.push(request.postDataJSON());
        bodies.push(request.postData());
        const response = await route.fetch();
        answers.push(await response.json());
        if (loseReply) {
          loseReply = false;
          return route.abort();
        }
        if (holdReply) await holdReply.promise;
        return route.fulfill({ response });
      }
      const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      assert.match(file, /^[\w.-]+$/);
      const path = join(dist, file);
      // Only substitute the private origin gate, in memory. Route every file
      // from this copy and every POST to our own newly seeded disposable lab.
      const headers = { "content-security-policy": policy };
      if (file === "lab.js" || file === "index.html")
        return route.fulfill({
          headers,
          contentType:
            file === "lab.js" ? "text/javascript" : "text/html; charset=utf-8",
          body: readFileSync(path, "utf8").replace(
            "http://127.0.0.1:4767",
            origin,
          ),
        });
      return route.fulfill({ path, headers });
    };
    async function openBrowser() {
      const options = {
        serviceWorkers: "block",
        ...(touch && devices["iPhone 14"]),
        viewport: touch
          ? { width: 390, height: 844 }
          : { width: 1128, height: 657 },
        deviceScaleFactor: 2,
      };
      if (persistent) {
        assert(process.env.LAB_PROFILE);
        context = await type.launchPersistentContext(process.env.LAB_PROFILE, {
          ...launch,
          ...options,
        });
      } else {
        browser = await type.launch(launch);
        context = await browser.newContext(options);
      }
      context.setDefaultTimeout(6000);
      context.on("weberror", (err) => {
        errors.push(err.error().message);
        console.error(err.error());
      });
      if (position)
        await context.addInitScript(() => {
          const instantiate = WebAssembly.instantiateStreaming;
          window.moves = [];
          WebAssembly.instantiateStreaming = async (...args) => {
            const result = await instantiate(...args),
              w = result.instance.exports;
            return {
              instance: {
                exports: {
                  ...w,
                  blood_ios_move(h, first, last, target, place) {
                    const key = w.blood_ios_move(h, first, last, target, place);
                    window.moves.push([first, last, target, place, key]);
                    return key;
                  },
                },
              },
            };
          };
        });
      await context.route("**/*", intercept);
      return context.pages()[0] ?? context.newPage();
    }
    let page = await openBrowser();
    const btn = (name, area = page) =>
      area.getByRole("button", {
        name: name.startsWith("Copy ")
          ? new RegExp(`^${name} · Bullet [0-9]+: `)
          : name,
        exact: true,
      });
    const press = (name, area) =>
      touch ? btn(name, area).tap() : btn(name, area).click();
    const box = (n) =>
      page.getByRole("textbox", { name: new RegExp(`^Edit source ${n}\\b`) });
    const saved = async () => {
      await page
        .locator("#localState[data-state=saved]")
        .waitFor({ state: "attached" });
      await page.locator("#labNotice").waitFor({ state: "attached" });
    };
    const reload = async () => {
      await page.reload();
      await saved();
    };
    const menu = async (name) => {
      await press("More");
      await press(name);
    };
    let dialog = page.locator("#lab[open]");
    let notice = page.locator("#labNotice");
    const partial = /some or all .*may already have synced/i;
    const sideName = (name) => new RegExp(`^${name} · Bullet [0-9]+: `);
    const side = (name) => dialog.getByRole("region", { name: sideName(name) });
    const card = (name) =>
      dialog
        .locator(".pair>section")
        .filter({ has: page.getByRole("region", { name: sideName(name) }) });
    const sequence = async (
      original,
      before,
      action,
      after,
      prior = before,
    ) => {
      const steps = dialog.locator(".moveSummary li");
      await expect(steps).toHaveCount(3);
      // Don't collapse whitespace, translate a date token or trim the draft.
      assert.deepEqual(await steps.locator(".words").allTextContents(), [
        original,
        before,
        prior,
        after,
      ]);
      await expect(steps.nth(1)).toHaveText(action);
    };
    const clipboard = async () => {
      // Touch WebKit has no Playwright clipboard grant. Exercise both the
      // text handed to the browser and the manual-selection fallback there.
      if (touch)
        await page.evaluate(() =>
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: async (text) => {
                window.copied = text;
              },
            },
          }),
        );
      else
        await context.grantPermissions(["clipboard-write", "clipboard-read"], {
          origin,
        });
    };
    const copyText = async (name, text, action) => {
      await expect(side(name)).toHaveText(text);
      await clipboard();
      await press(action, dialog);
      await expect(dialog).toContainText("Copied");
      assert.equal(
        await page.evaluate(
          () => window.copied ?? navigator.clipboard.readText(),
        ),
        text,
      );
    };
    const separateNote = async () => {
      await expect(dialog).toContainText(/paste.*another note/i);
      // textContent joins “replace it” in the disclosure to “Copy text”
      // in the next section. Check the actual lines of advice instead.
      await expect(dialog).not.toContainText(/matching bullet|replace.*text/i, {
        useInnerText: true,
      });
    };
    const next = async (name, area) => {
      const before = page.url();
      await press(name, area);
      await page.waitForURL(
        (u) => u.href !== before && u.searchParams.has("copy"),
      );
      await saved();
    };
    const shot = async (name) => {
      if (!process.argv.includes("--capture")) return;
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      const dir = join(__dirname, "screens");
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `${engine}-${name}.png`) });
    };
    const key = (i) => box(i).evaluate((el) => +el.closest(".line").dataset.id);
    const selected = (id) =>
      expect(page.locator(".line[aria-current=true]")).toHaveAttribute(
        "data-id",
        String(id),
      );
    const absent = async (i, ...names) => {
      await box(i).focus();
      await press("More");
      for (const name of names) await expect(btn(name)).toHaveCount(0);
      await press("Close");
    };
    const swap = async (index, name, from, to) => {
      const count = await page.evaluate(() => window.moves.length),
        chosen = await key(index);
      await box(index).focus();
      await menu(name);
      await expect
        .poll(() => page.evaluate(() => window.moves.length))
        .toBe(count + 1);
      assert.deepEqual(await page.evaluate(() => window.moves.at(-1)), [
        from,
        from,
        to,
        1,
        from,
      ]);
      await selected(chosen);
      await expect(page.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    try {
      if (["watch", "idle", "bounded"].includes(journey))
        await page.clock.install();
      if (journey === "position") {
        await page.goto(origin + "/?pilot&local&expedition");
        const localSaved = () =>
          expect(page.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
        await localSaved();
        await expect(box(11)).toHaveText("Night hike");
        await expect(box(12)).toHaveText("Red torch");
        const hike = await key(11),
          torch = await key(12);
        await box(12).evaluate((el) => el.scrollIntoView({ block: "center" }));
        await box(12).focus();
        await press("More");
        await expect(btn("Move up")).toBeVisible();
        await expect(btn("Move down")).toBeVisible();
        await btn("Move down").scrollIntoViewIfNeeded();
        await shot("expedition-menu");
        await press("Close");
        await swap(11, "Move down", torch, hike);
        await expect(box(11)).toHaveText("Red torch");
        await press("Undo");
        await expect(box(11)).toHaveText("Night hike");
        await selected(hike);
        await localSaved();
        await press("Redo");
        await expect(box(12)).toHaveText("Night hike");
        await selected(hike);
        await localSaved();
        await page.reload();
        await localSaved();
        await expect(box(12)).toHaveText("Night hike");
        await swap(12, "Move up", await key(12), await key(11));
        await expect(box(12)).toHaveText("Red torch");
        await box(12).focus();
        await menu("Complete");
        await localSaved();
        await menu("Show completed");
        await expect(box(12)).toHaveCount(0);
        await absent(11, "Move down");
        await absent(13, "Move up");
        await menu("Show completed");
        await box(12).focus();
        await menu("Lock branch…");
        await press("Lock");
        await expect(box(12)).toHaveCount(0);
        await localSaved();
        await absent(11, "Move down");
        await absent(13, "Move up");
        await press("Undo");
        await expect(box(12)).toHaveCount(1);
        await localSaved();
        // Moving before Pack would use the locked itinerary as predecessor.
        await absent(11, "Move up");
        // An entire branch is one sibling, not its last rendered descendant.
        await box(12).focus();
        await menu("Indent");
        await localSaved();
        await swap(13, "Move up", await key(13), await key(11));
        await expect(box(11)).toContainText("Spare");
        await expect(box(12)).toHaveText("Night hike");
        await expect(box(13)).toHaveText("Red torch");
        await box(12).evaluate((el) => el.scrollIntoView({ block: "center" }));
        await shot("expedition-order");
        await menu("Export JSON…");
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          press("Download .json"),
        ]);
        const rows = JSON.parse(
          readFileSync(join(dist, "Expedition.dfo")).subarray(8),
        );
        const id = (text) => rows.find((n) => n.text === text).id;
        node(rows, id("**Spare** ")).prevSiblingId = "10";
        node(rows, id("Night hike")).prevSiblingId = id("**Spare** ");
        node(rows, id("**batteries**")).prevSiblingId = id("Night hike");
        Object.assign(node(rows, id("Red torch")), {
          parentId: id("Night hike"),
          prevSiblingId: null,
          completed: true,
        });
        assert.deepEqual(
          byId(JSON.parse(readFileSync(await download.path()))),
          byId(rows),
        );
        assert.equal(sent.length, 0);
      }
      await page.goto(root);
      await saved();
      if (touch)
        assert(
          await page.evaluate(() => matchMedia("(pointer:coarse)").matches),
        );
      if (journey === "watch") {
        await page.clock.fastForward(60000);
        assert.deepEqual(checks, []);
      }
      await menu("Open shared test outline");
      await next("Open as copy");
      const first = page.url();
      await expect(box(2)).toHaveValue(/Pack the telescope/);
      if (journey === "idle" || journey === "bounded") {
        const link = () =>
          page.evaluate(() =>
            JSON.parse(localStorage.getItem("dotflowy:pilot:lab:current")),
          );
        const review = page.locator("#labPeer button");
        const edit = async (text) => {
          const { base, nodes } = await peer({ action: "open" });
          await peer({
            action: "sync",
            base,
            nodes: nodes.map((n) => (n.id === "10" ? { ...n, text } : n)),
          });
        };
        const tick = () => page.clock.fastForward(10000);
        await expect.poll(() => states[0]).toEqual({ state: "unchanged" });
        if (journey === "bounded") {
          const copies = new Map([[first, "Pack the telescope\n東京 · café"]]);
          const automatic = async (text) => {
            await edit(text);
            await tick();
            await expect(box(2)).toHaveValue(text);
            await saved();
            assert(!copies.has(page.url()));
            copies.set(page.url(), text);
            const current = await link();
            assert.equal(
              new URL(page.url()).searchParams.get("copy"),
              current.copy,
            );
            await expect
              .poll(() => checks[states.length - 1])
              .toBe(current.base);
          };
          await automatic("  First 🌙\nKeep this line  ");
          const count = states.length;
          await reload();
          await expect
            .poll(() => states[count])
            .toEqual({ state: "unchanged" });
          await automatic("Second ||hidden||");
          const third = "Third · 東京";
          await automatic(third);
          const capped = await link(),
            atCap = page.url();
          await edit("Fourth");
          await tick();
          await expect(btn("Review shared changes")).toBeVisible();
          await edit("Fifth");
          await reload();
          await expect(review).toBeVisible();
          assert.equal(page.url(), atCap);
          assert.deepEqual(await link(), capped);
          assert.equal(sent.length, 4); // No full reads after the third automatic copy.
          await press("Review shared changes");
          await expect(side("This copy")).toHaveText(third);
          await expect(side("Shared copy")).toHaveText("Fifth");
          await next("Open shared copy");
          copies.set(page.url(), "Fifth");
          await press("Dismiss");
          await reload();
          await expect(notice).toBeHidden();
          await automatic("Sixth");

          // The new book commits, but the link write fails. Reload must not
          // create another copy from the same source, even with slots left.
          const prior = await link();
          await page.evaluate(() => {
            const set = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
              if (key === "dotflowy:pilot:lab:current")
                throw Error("Interrupted handoff");
              return set.call(this, key, value);
            };
          });
          await edit("Seventh");
          await tick();
          await expect(review).toBeVisible();
          await reload();
          await expect(review).toBeVisible();
          assert.deepEqual(await link(), prior);
          await expect(box(2)).toHaveValue("Sixth");
          await menu("Recovery Center");
          await press("Saved copies");
          const list = page.locator(".savedCopy");
          await expect(list).toHaveCount(7);
          await list.first().click();
          await expect(box(2)).toHaveValue("Seventh");
          for (const [url, text] of copies) {
            await page.goto(url);
            await saved();
            assert.equal(await box(2).inputValue(), text);
          }
          assert.deepEqual(
            sent,
            Array(8).fill({ client: "web", action: "open" }),
          );
          assert.deepEqual(errors, []);
          console.log(
            engine,
            "bounded: three automatic copies, reload, manual comparison and reset, interrupted handoff and exact retained sources passed",
          );
          return;
        }
        const length = await page.evaluate(() => history.length);
        const clean = "Pack the telescope before sundown";
        await edit(clean);
        await tick();
        await expect
          .poll(() => states.some((s) => s.state === "changed"))
          .toBe(true);
        await expect(box(2)).toHaveValue(clean);
        await saved();
        const current = page.url(),
          linked = await link();
        assert.notEqual(current, first);
        assert.equal(linked.copy, new URL(current).searchParams.get("copy"));
        assert.equal(linked.base, answers[1].base);
        assert.equal(await page.evaluate(() => history.length), length);
        await expect(review).toHaveCount(0);
        await expect(notice).toBeHidden();
        await expect(btn("Undo")).toBeDisabled();
        await expect(btn("Redo")).toBeDisabled();
        await reload();
        await expect(box(2)).toHaveValue(clean);
        await expect.poll(() => checks.at(-1)).toBe(linked.base);

        // A peer advances again while the automatic read is returning.
        holdReply = Promise.withResolvers();
        await edit("Pack the telescope after sundown");
        await tick();
        await expect.poll(() => answers.length).toBe(3);
        await edit("Pack the telescope at midnight");
        holdReply.resolve();
        holdReply = null;
        await expect(review).toBeVisible();
        await expect(box(2)).toHaveValue(clean);
        assert.deepEqual(await link(), linked);
        assert.equal(page.url(), current);

        // Enter text while the automatic read (not just the check) is held.
        const local = "Keep my typed text";
        holdReply = Promise.withResolvers();
        await reload();
        await expect.poll(() => answers.length).toBe(4);
        // Hold a real local write behind an IndexedDB read transaction.
        await page.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const request = indexedDB.open("blood-outline-preview");
              request.onerror = () => reject(request.error);
              request.onsuccess = () => {
                const db = request.result,
                  store = db.transaction("books").objectStore("books");
                let waiting = true;
                window.unblock = () => {
                  waiting = false;
                  db.close();
                };
                function read() {
                  if (waiting) store.get("gate").onsuccess = read;
                }
                read();
                resolve();
              };
            }),
        );
        await box(2).fill(local);
        await expect(page.locator("#localState")).toHaveAttribute(
          "data-state",
          "pending",
        );
        await box(2).evaluate((el) => el.setSelectionRange(3, 9));
        holdReply.resolve();
        holdReply = null;
        const stayed = async () => {
          await expect(review).toBeVisible();
          assert.equal(page.url(), current);
          assert.deepEqual(await link(), linked);
          assert.equal(sent.length, 4);
        };
        await stayed();
        await expect(box(2)).toHaveValue(local);
        await expect(box(2)).toBeFocused();
        assert.deepEqual(
          await box(2).evaluate((el) => [el.selectionStart, el.selectionEnd]),
          [3, 9],
        );
        await page.evaluate(() => window.unblock());
        await saved();
        await press("Undo");
        await saved();
        await expect(box(2)).toHaveValue(clean);
        await tick();
        await stayed();
        await press("Redo");
        await saved();
        await expect(box(2)).toHaveValue(local);
        await press("Undo");
        await saved();

        // Reload into a fresh, empty journal each time. Hold the changed
        // check until the control is in place, then await the comparison UI.
        const start = async () => {
          const count = states.length;
          held = Promise.withResolvers();
          await reload();
          await expect(box(2)).toHaveValue(clean);
          await expect.poll(() => states[count]).toEqual({ state: "changed" });
        };
        const release = async () => {
          held.resolve();
          held = null;
          await stayed();
        };
        await start();
        await press("More");
        await release();
        await expect(page.locator("#more")).toBeVisible();
        await press("Close");
        await start();
        await page
          .locator("h1")
          .evaluate((el) => getSelection().selectAllChildren(el));
        await release();
        assert.equal(
          await page.evaluate(() => getSelection().toString()),
          "Synthetic snapshot",
        );
        await start();
        await box(2).focus();
        await box(2).dispatchEvent("compositionstart");
        await release();
        await expect(box(2)).toBeFocused();
        await box(2).dispatchEvent("compositionend");
        await start();
        await page.locator(".line .bullet").first().click();
        held.resolve();
        held = null;
        await expect(review).toBeAttached();
        await expect(btn("Back")).toBeVisible();
        await press("Back");
        await stayed();
        await page.setViewportSize({ width: 390, height: 310 });
        await start();
        const scroll = await page.locator("main").evaluate((el) => {
          el.scrollTop = 100;
          return el.scrollTop;
        });
        assert(scroll > 0);
        await release();
        assert.equal(
          await page.locator("main").evaluate((el) => el.scrollTop),
          scroll,
        );
        await page.setViewportSize(
          touch ? { width: 390, height: 844 } : { width: 1128, height: 657 },
        );
        await start();
        const other = await context.newPage();
        await other.goto(current);
        await other.locator("#labNotice").waitFor({ state: "attached" });
        await page.bringToFront();
        await release();
        await start();
        // No storage event for IndexedDB. Close the other view so only the
        // stale persisted head, not a second open tab, blocks adoption.
        await other
          .getByRole("textbox", { name: "Edit source 2" })
          .fill("Saved in another tab");
        await other
          .locator("#localState[data-state=saved]")
          .waitFor({ state: "attached" });
        await other.close();
        await page.bringToFront();
        await release();
        await expect(box(2)).toHaveValue(clean);
        await reload();
        await expect(box(2)).toHaveValue("Saved in another tab");
        await stayed();
        await box(2).fill(clean);
        await saved();
        await start();
        await box(1).focus();
        await menu("Quick add");
        const draft = page.locator("#capture textarea");
        await draft.fill("Kept across reload");
        await press("Keep draft");
        await release();
        await reload();
        await stayed();
        await box(1).focus();
        await menu("Quick add");
        await expect(draft).toHaveValue("Kept across reload");
        await press("Keep draft");
        await page.goto(first);
        await saved();
        await expect(box(2)).toHaveValue(/東京/);
        await expect(notice).toContainText("Local only");
        assert.deepEqual(await link(), linked);
        assert.deepEqual(
          sent,
          Array(4).fill({ client: "web", action: "open" }),
        );
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "idle: durable refresh, retained original, superseded read, pending save, Undo/Redo, selection, IME, dialog, zoom, scroll, second view, stale head and kept draft passed",
        );
        return;
      }
      if (journey === "watch") {
        const key = "dotflowy:pilot:lab:current";
        const link = () =>
          page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
        const initial = await link();
        const hidden = (value) =>
          page.evaluate((value) => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value: value ? "hidden" : "visible",
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }, value);
        const quiet = async () => {
          const count = checks.length;
          await page.clock.fastForward(60000);
          await page.evaluate(
            () =>
              new Promise((r) =>
                requestAnimationFrame(() => requestAnimationFrame(r)),
              ),
          );
          assert.equal(checks.length, count);
        };
        const advance = () => page.clock.fastForward(10000);
        const review = "Review shared changes";
        await advance();
        await expect.poll(() => states[0]).toEqual({ state: "unchanged" });
        await expect(btn(review)).toHaveCount(0);
        await hidden(true);
        await quiet();
        const edit = (snapshot, id, text) =>
          peer({
            action: "sync",
            base: snapshot.base,
            nodes: snapshot.nodes.map((n) =>
              n.id === id ? { ...n, text } : n,
            ),
          });
        await edit(
          await peer({ action: "open" }),
          "10",
          "Pack the telescope at dusk ||secret A||",
        );
        held = Promise.withResolvers();
        await hidden(false);
        await expect.poll(() => states.at(-1)).toEqual({ state: "changed" });
        await quiet();
        await expect(btn(review)).toHaveCount(0);
        // A different tab freezes a retry before the slow check arrives.
        const tab = await context.newPage();
        await tab.goto(root);
        const setLink = (value) =>
          tab.evaluate(
            ([k, v]) => localStorage.setItem(k, JSON.stringify(v)),
            [key, value],
          );
        const frozen = {
          ...initial,
          attempt: crypto.randomUUID(),
          frozen: answers[0].nodes.map(({ id, text }) => ({ id, text })),
        };
        await setLink(frozen);
        await expect(btn("Review retry")).toBeVisible();
        held.resolve();
        held = null;
        await quiet();
        assert.deepEqual(await link(), frozen);
        await expect(btn(review)).toHaveCount(0);
        await expect(btn("Review retry")).toBeVisible();
        offline = true;
        await setLink(initial);
        await tab.close();
        await expect(page.locator("#labPeer")).toContainText("Can’t check");
        await shot("watch-offline");
        offline = false;
        const kept = "  Kept private draft 🌙\n||secret draft||  ",
          second = "  Private packing list\nLens  ";
        const sheet = page.locator("#capture[open]"),
          draft = sheet.locator("textarea");
        await box(1).focus();
        await menu("Quick add");
        await draft.fill(kept);
        const local = "Pack the telescope at sunrise";
        await press("Keep draft");
        await box(2).fill(local);
        await saved();
        const selection = () =>
          box(2).evaluate((el) => [
            el.selectionStart,
            el.selectionEnd,
            el.getBoundingClientRect().y,
          ]);
        await box(2).evaluate((el) => el.setSelectionRange(22, 29));
        const before = await selection();
        await advance();
        await expect(btn(review)).toBeVisible();
        await expect(box(2)).toBeFocused();
        assert.deepEqual(await selection(), before);
        await expect(dialog).toHaveCount(0);
        assert.equal(page.url(), first);
        assert.deepEqual(await link(), initial);
        await expect(btn("Review sync")).toHaveCount(0);
        await expect(notice).toContainText("Comparing won’t send your edits");
        await expect(page.locator("#labPeer")).toHaveAttribute(
          "role",
          "status",
        );
        await shot("watch-pending");
        await press("Undo");
        await saved();
        await expect(box(2)).toHaveValue(/東京/);
        await shot("watch-clean");
        await press("Redo");
        await saved();
        await press("More");
        await expect(btn("Review before sending")).toBeVisible();
        await shot("watch-menu");
        await press("Review before sending");
        await expect(btn("Sync now")).toHaveCount(0);
        await press("Cancel", dialog);
        assert.equal(sent.length, 1);
        await press(review);
        await expect(side("Shared copy")).toHaveText(
          "Pack the telescope at dusk [spoiler]",
        );
        await expect(side("This copy")).toHaveText(local);
        assert.doesNotMatch(
          await dialog.ariaSnapshot(),
          /secret|Kept private draft|Sync now|Retry same version/,
        );
        await expect(dialog.locator("footer")).toContainText(
          "only in this tab",
        );
        await expect(btn("Open shared copy")).toHaveCount(0);
        await quiet();
        await shot("watch-compare");
        await press("Open draft", dialog);
        await expect(sheet.locator("header")).toContainText(
          "Add to Field notes",
        );
        await expect(draft).toHaveValue(kept);
        await expect(draft).toBeFocused();
        await advance();
        await expect(page.locator("#labPeer")).toContainText("Link expired");
        assert.deepEqual(states.at(-1), { state: "expired" });
        const expires = /Done saves only in this copy\. It won’t sync\./;
        await expect(sheet).toContainText(expires);
        await expect(draft).toBeFocused();
        await shot("watch-draft");
        await expect(btn("Done", sheet)).toHaveAccessibleDescription(expires);
        const copyDraft = async () => {
          const copy = sheet.getByRole("button", {
            name: "Copy text",
            exact: true,
          });
          if (touch) await copy.tap();
          else await copy.click();
        };
        const copyKept = async (value) => {
          await clipboard();
          await copyDraft();
          await expect(sheet).toContainText("Copied");
          assert.equal(
            await page.evaluate(
              () => window.copied ?? navigator.clipboard.readText(),
            ),
            value,
          );
        };
        await page.evaluate(() =>
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: async () => {
                throw Error("denied");
              },
            },
          }),
        );
        await copyDraft();
        await expect(sheet).toContainText("Text selected");
        assert.equal(
          await draft.evaluate((el) =>
            el.value.slice(el.selectionStart, el.selectionEnd),
          ),
          kept,
        );
        await page.evaluate(() => delete navigator.clipboard);
        await copyKept(kept);
        await press("Keep draft", sheet);
        await press("Undo");
        await saved();
        await expect(box(2)).toHaveValue(/東京/);
        await press("Redo");
        await saved();
        await expect(box(2)).toHaveValue(local);
        await expect(btn("Review sync")).toHaveCount(0);
        await quiet();
        assert.deepEqual(await link(), initial);
        const entries = () =>
          page.evaluate(() =>
            Object.fromEntries(
              Object.keys(sessionStorage)
                .filter((k) => k.includes(":labDraft:"))
                .map((k) => [
                  k.split(":labDraft:")[1],
                  JSON.parse(sessionStorage.getItem(k)).value,
                ]),
            ),
          );
        const compare = async () => {
          await press("Link expired · Compare");
          await expect(dialog.locator("footer")).toContainText(
            "only in this tab",
          );
          await expect(btn("Open shared copy")).toHaveCount(0);
          // After Done, a saved bullet should be comparable. Drafts still in
          // the tab must never appear, even in labels or collapsed elements.
          const unsaved = Object.values(await entries());
          for (const view of [
            await dialog.innerHTML(),
            await dialog.ariaSnapshot(),
          ]) {
            assert.doesNotMatch(view, /secret draft|secret fallback/);
            for (const value of unsaved)
              assert(!view.includes(value.trim().split("\n")[0]));
          }
        };
        await shot("watch-expired");
        await compare();
        await expect(dialog).toContainText(expires);
        await shot("watch-expired-compare");
        await press("Close", dialog);
        await box(2).focus();
        await menu("Quick add");
        await draft.fill(second);
        await press("Keep draft", sheet);
        // Simulate two destination slots no longer writable in this copy.
        const locked = answers[0].nodes.find(
          (n) => n.locked && n.mirrorOf === null,
        );
        const missing = "  Private missing\n||secret fallback||  ",
          blocked = "  Private locked\n🔒  ";
        assert.deepEqual(await entries(), { n_ab_12: kept, 10: second });
        await page.evaluate(
          ([id, a, b]) => {
            const key = Object.keys(sessionStorage)
              .find((k) => k.endsWith(":labDraft:10"))
              .slice(0, -2);
            sessionStorage.setItem(key + "gone", JSON.stringify({ value: a }));
            sessionStorage.setItem(key + id, JSON.stringify({ value: b }));
          },
          [locked.id, missing, blocked],
        );
        const openDraft = async (label) => {
          const option = dialog
            .getByRole("button", { name: /^Open draft \d+/ })
            .filter({ hasText: label });
          if (touch) await option.tap();
          else await option.click();
        };
        await compare();
        await expect(dialog).toContainText(expires);
        await shot("watch-drafts");
        await openDraft("Missing destination");
        await expect(sheet).toHaveCount(0);
        await expect(dialog.locator(".pair")).toHaveCount(0);
        await expect(btn("Done")).toHaveCount(0);
        await expect(dialog).toContainText("Read only");
        assert.doesNotMatch(await dialog.innerHTML(), /secret fallback/);
        await shot("watch-missing");
        await copyText(
          "Quick add draft",
          "  Private missing\n[spoiler]  ",
          "Copy visible text from quick add draft",
        );
        await press("Show spoilers in quick add draft", dialog);
        await copyText(
          "Quick add draft",
          missing,
          "Copy full text from quick add draft",
        );
        await press("Back", dialog);
        await openDraft(locked.text);
        await expect(sheet).toHaveCount(0);
        await expect(dialog).toContainText("Read only");
        await copyText(
          "Quick add draft",
          blocked,
          "Copy text from quick add draft",
        );
        await shot("watch-locked");
        await press("Back", dialog);
        assert.doesNotMatch(
          await dialog.innerHTML(),
          /Private locked|secret fallback/,
        );
        await openDraft("Field notes");
        await expect(draft).toHaveValue(kept);
        await expect(sheet.locator("header")).toContainText(
          "Add to Field notes",
        );
        await expect(sheet).toContainText(expires);
        await press("Done", sheet);
        await expect(sheet).toHaveCount(0);
        await saved();
        await expect(box(4)).toHaveValue(kept);
        await press("Undo");
        await saved();
        await expect(box(4)).toHaveCount(0);
        await press("Redo");
        await saved();
        await expect(box(4)).toHaveValue(kept);
        await expect(notice).toContainText("They won’t sync");
        await shot("watch-saved");
        await compare();
        await openDraft(local);
        await expect(draft).toHaveValue(second);
        await expect(sheet.locator("header")).toContainText("Add to " + local);
        await expect(sheet).toContainText(expires);
        await copyKept(second);
        await press("Done", sheet);
        await expect(sheet).toHaveCount(0);
        await saved();
        await expect(box(3)).toHaveValue(second);
        await expect(box(5)).toHaveValue(kept);
        assert.deepEqual(await entries(), {
          gone: missing,
          [locked.id]: blocked,
        });
        assert.equal(page.url(), first);
        assert.deepEqual(await link(), initial);
        await quiet();
        await compare();
        await expect(
          card("This copy")
            .filter({ hasText: "Kept private draft" })
            .locator(".place"),
        ).toHaveText("Under Field notes 🌙");
        await expect(
          card("This copy")
            .filter({ hasText: "Private packing list" })
            .locator(".place"),
        ).toHaveText("Under " + local);
        await press("Continue without drafts", dialog);
        await expect(btn("Open shared copy")).toBeVisible();
        await expect(dialog.locator("footer")).toContainText(
          /Local edits that differ won’t carry over.*clears Undo/,
        );
        await shot("watch-switch");
        await edit(
          await peer({ action: "open" }),
          "01",
          "Check for clouds at dusk",
        );
        await press("Open shared copy");
        await expect(side("Shared copy")).toHaveText([
          "Check for clouds at dusk",
          "Not in this version",
          "Not in this version",
          "Pack the telescope at dusk [spoiler]",
        ]);
        await expect(side("Shared copy").first()).toBeInViewport();
        assert.equal(page.url(), first);
        assert.deepEqual(await link(), initial);
        assert(checks.every((base) => base === initial.base));
        await shot("watch-recheck");
        await next("Open shared copy");
        await expect(box(3)).toHaveValue("Check for clouds at dusk");
        await expect(box(4)).toHaveCount(0);
        const latest = await link();
        await advance();
        await expect.poll(() => checks.at(-1)).toBe(latest.base);
        await page.goto(first);
        await saved();
        await quiet();
        await expect(box(2)).toHaveValue(local);
        await expect(notice).toContainText("Local only");
        await expect(btn(review)).toHaveCount(0);
        await expect(box(3)).toHaveValue(second);
        await expect(box(5)).toHaveValue(kept);
        assert.deepEqual(await entries(), {
          gone: missing,
          [locked.id]: blocked,
        });
        assert.deepEqual(
          sent,
          Array(8).fill({ client: "web", action: "open" }),
        );
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "watch: hidden, held, frozen, offline, expiry, multi-draft Done, exact copy, read-only fallback, Undo/Redo and rechecked switch passed",
        );
        return;
      }
      for (const name of [
        "Edit mirror 4",
        "Locked source 5",
        "Locked mirror 6",
      ]) {
        await page.getByRole("textbox", { name }).focus();
        await press("More");
        await expect(btn("Move bullet…")).toHaveCount(0);
        await expect(btn("Move this mirror…")).toHaveCount(0);
        if (name.startsWith("Locked"))
          await expect(btn("Remove this mirror…")).toHaveCount(0);
        await expect(btn("Mirror to…")).toHaveCount(0);
        await expect(btn("Quick add")).toHaveCount(0);
        await expect(btn("Outdent")).toHaveCount(0);
        await expect(btn("Move up")).toHaveCount(0);
        await expect(btn("Move down")).toHaveCount(0);
        await expect(btn("Complete")).toHaveCount(0);
        await expect(btn("Reopen")).toHaveCount(0);
        await press("Close");
      }
      if (journey.startsWith("remove")) {
        const { base, nodes: original } = answers[0],
          sourceId = "n_ab_12",
          title = node(original, sourceId).text;
        const remove = "Remove this mirror…",
          confirm = "Remove mirror";
        const mirror = (n) =>
          page.getByRole("textbox", {
            name: new RegExp(`^Edit mirror ${n}\\b`),
          });
        const middleId = node(original, "next")?.prevSiblingId;
        const middle = original
          .filter((n) => n.id !== middleId)
          .map((n) =>
            n.id === "next" ? { ...n, prevSiblingId: "anchor" } : n,
          );
        const verify = async (rows) =>
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(rows),
          );
        const request = (index, base, id, nodes) => {
          assert.deepEqual(
            { ...sent[index], nodes: byId(sent[index].nodes) },
            {
              client: "web",
              action: "sync",
              base,
              commands: [{ kind: "removeMirror", id, sourceId }],
              nodes: byId(nodes),
            },
          );
          assert.equal(sent[index].nodes.length, nodes.length);
        };
        const choose = async (n, capture = false) => {
          await mirror(n).focus();
          await press("More");
          await expect(btn(remove)).toBeVisible();
          if (capture) await shot("remove-menu");
          await press(remove);
          await expect(btn(confirm, dialog)).toBeVisible();
          await expect(dialog).toContainText(title);
          await expect(dialog).toContainText(
            "The source, its children and other mirrors stay.",
          );
          await expect(dialog).toContainText("Undo clears");
          await expect(dialog).toContainText("mirror the source again");
          await expect(dialog).toContainText(/locked notes and mirrors/);
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret|fallback/);
        };
        const unavailable = async (n) => {
          await mirror(n).focus();
          await press("More");
          await expect(btn(remove)).toHaveCount(0);
          await press("Close");
        };
        // A clean linked copy polls on load. Let WebKit finish that read
        // before navigating away again; don't suppress browser errors.
        const reloadShared = async () => {
          const checked = page.waitForEvent(
            "requestfinished",
            (request) =>
              request.url() === origin + "/lab" &&
              request.postDataJSON()?.action === "check" &&
              request.postDataJSON().base === answers.at(-1).base,
          );
          await reload();
          await checked;
        };
        if (journey === "removeHome") {
          // A new tail may focus the locked itinerary without changing it.
          await box(1).focus();
          await menu("Mirror to…");
          await press("Mirror again in Home");
          await saved();
          await expect(mirror(9)).toHaveValue(title);
          await unavailable(9);
          await press("Review sync");
          await next("Sync now");
          const added = sent[1].commands[0],
            row = node(answers[1].nodes, added.id);
          assert.equal(added.kind, "mirror");
          assert.equal(row.mirrorOf, sourceId);
          assert.equal(row.parentId, null);
          assert.equal(row.prevSiblingId, "field");
          await expect(
            page.getByRole("textbox", { name: /Locked source 7/ }),
          ).toBeVisible();
          const previous = page.url();
          const line = page.locator(".line").filter({ has: mirror(9) });
          await press("Show mirror preview", line);
          await line.locator("[data-preview-key]").first().focus();
          await press("More");
          await expect(btn(remove)).toHaveCount(0);
          await press("Close");
          await press("Hide mirror preview", line);
          await box(2).fill("Temporary title");
          await saved();
          await box(2).fill(node(original, "10").text);
          await saved();
          await expect(btn("Undo")).toBeEnabled();
          await choose(9);
          await expect(dialog).toContainText("After Shared itinerary");
          await expect(dialog).toContainText("Bullet 5 of 5");
          await shot("remove-home");
          await next(confirm, dialog);
          request(2, answers[1].base, added.id, original);
          await verify(original);
          await expect(mirror(9)).toHaveCount(0);
          await expect(btn("Undo")).toBeDisabled();
          await expect(mirror(4)).toHaveValue(title);
          await expect(notice).toContainText("Mirror removed");
          await shot("remove-home-synced");
          await reloadShared();
          await expect(mirror(9)).toHaveCount(0);
          // Only the incoming link to the locked archive changes, never
          // its content, timestamps, child, or the child's projected tree.
          await choose(4);
          await expect(dialog).toContainText("Before Locked archive");
          await shot("remove-archive");
          await next(confirm, dialog);
          const intact = original
            .filter((n) => n.id !== "alias")
            .map((n) =>
              n.id === "archive" ? { ...n, prevSiblingId: sourceId } : n,
            );
          request(3, answers[2].base, "alias", intact);
          await verify(intact);
          await expect(mirror(4)).toHaveCount(0);
          await expect(
            page.getByRole("textbox", { name: /Locked source 4/ }),
          ).toBeVisible();
          await page.goto(previous);
          await saved();
          await expect(mirror(9)).toHaveValue(title);
          await unavailable(9);
          assert.equal(sent.length, 4);
          assert.deepEqual(errors, []);
          console.log(engine, journey, "passed");
          return;
        }
        await absent(1, remove);
        await unavailable(10); // linked fallback
        await box(2).fill("Pending edit");
        await saved();
        await unavailable(12);
        await press("Undo");
        await saved();
        await expect(box(2)).toHaveValue(node(original, "10").text);
        await choose(12, true);
        await expect(dialog).toContainText("Home");
        await expect(dialog).toContainText("After Packing [spoiler]");
        await expect(dialog).toContainText("Before Night hike");
        await shot("remove-review");
        await press("Cancel", dialog);
        await expect(mirror(12)).toHaveValue(title);
        await expect(btn("Redo")).toBeEnabled();
        await expect(notice).toBeHidden();
        assert.equal(sent.length, 1);
        await verify(original);
        await reload();
        await choose(12);
        if (journey === "removeStale") {
          const tab = await context.newPage();
          await tab.goto(first);
          await tab
            .getByRole("textbox", { name: /Edit source 2/ })
            .fill("Changed elsewhere");
          await tab
            .locator("#localState[data-state=saved]")
            .waitFor({ state: "attached" });
          await tab.getByRole("button", { name: "Undo", exact: true }).click();
          await tab
            .locator("#localState[data-state=saved]")
            .waitFor({ state: "attached" });
          await tab.close();
          await press(confirm, dialog);
          await expect(dialog.getByRole("alert")).toBeVisible();
          assert.equal(sent.length, 1);
          await reload();
          await choose(12);
          const other = await peer({ action: "open" });
          const fresh = await peer({
            action: "sync",
            base: other.base,
            nodes: other.nodes.map((n) =>
              n.id === "next" ? { ...n, text: "Peer hike" } : n,
            ),
          });
          await press(confirm, dialog);
          await expect(btn("Open shared copy", dialog)).toBeVisible();
          assert.equal(answers[1].code, "reopen");
          request(1, base, middleId, middle);
          const status = async (words) => {
            await expect(dialog.getByRole("alert")).toContainText(words);
            await expect(dialog).toContainText("Peer hike");
            await expect(dialog).not.toContainText(
              /Your edits|Edited here|you removed|you deleted|Retry same version/i,
            );
            await expect(btn("Review retry")).toHaveCount(0);
          };
          const compareAgain = async (words) => {
            await press("Close", dialog);
            await reload();
            await expect(mirror(12)).toHaveValue(title);
            await unavailable(12);
            await press("Compare with shared", notice);
            await status(words);
          };
          await status("still points to the same source");
          await shot("remove-stale");
          await compareAgain("still points to the same source");
          const gone = await peer({
            action: "sync",
            base: fresh.base,
            commands: [{ kind: "removeMirror", id: middleId, sourceId }],
            nodes: fresh.nodes
              .filter((n) => n.id !== middleId)
              .map((n) =>
                n.id === "next" ? { ...n, prevSiblingId: "anchor" } : n,
              ),
          });
          await compareAgain("This mirror isn’t in the shared copy");
          await shot("remove-absent");
          // A peer reuses the missing physical ID for a different source.
          // Neither another mirror of the old source nor the ID alone proves a match.
          const createdAt = Date.now(),
            replacement = {
              ...node(original, middleId),
              prevSiblingId: "tail",
              mirrorOf: "10",
              text: node(original, "10").text,
              createdAt,
              updatedAt: createdAt,
            };
          const changed = await peer({
            action: "sync",
            base: gone.base,
            nodes: [...gone.nodes, replacement],
            commands: [
              {
                kind: "mirror",
                id: middleId,
                sourceId: "10",
                parentId: null,
                createdAt,
              },
            ],
          });
          await compareAgain("no longer points to the same source");
          await shot("remove-changed");
          await next("Open shared copy");
          await expect(box(12)).toHaveValue("Peer hike");
          await expect(mirror(14)).toHaveValue(replacement.text);
          assert.equal(sent.filter((r) => r.action === "sync").length, 1);
          await verify(changed.nodes);
        } else {
          await press(confirm, dialog);
          await expect(dialog).toContainText("Couldn’t confirm sync");
          request(1, base, middleId, middle);
          await verify(middle);
          await shot("remove-unknown");
          await press("Review retry", dialog);
          await expect(btn("Retry same version", dialog)).toBeVisible();
          await press("Cancel", dialog);
          await unavailable(12);
          await expect(mirror(12)).toHaveValue(title);
          await reload();
          await press("Review retry");
          await expect(dialog).toContainText("Before Night hike");
          await expect(dialog.locator(".localChanges")).toHaveCount(0);
          await press("Cancel", dialog);
          const privateText = "Private field journal";
          await mirror(12).fill(privateText);
          await saved();
          await expect(box(1)).toHaveValue(privateText);
          await context.close();
          page = await openBrowser();
          dialog = page.locator("#lab[open]");
          notice = page.locator("#labNotice");
          await page.goto(first);
          await saved();
          await expect(mirror(12)).toHaveValue(privateText);
          await press("Review retry");
          await expect(side("This copy")).toHaveText(privateText);
          await expect(side("Text when you chose Remove")).toHaveText(title);
          await expect(dialog).not.toContainText(
            /previous copy|version in retry/i,
          );
          await expect(dialog.locator(".retryPlan")).toContainText(title);
          await expect(dialog.locator(".retryPlan")).not.toContainText(
            privateText,
          );
          await shot("remove-retry");
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          assert.equal(bodies[2], bodies[1]);
          await verify(middle);
          await reload();
          await press("Review retry");
          await next("Retry same version");
          assert.equal(bodies[3], bodies[1]);
          assert.doesNotMatch(bodies.join(""), /Private field/);
          await expect(box(12)).toHaveValue("Night hike");
          await expect(mirror(13)).toHaveValue(title);
          await expect(btn("Undo")).toBeDisabled();
          await expect(btn("Redo")).toBeDisabled();
          await expect(notice).toContainText("previous copy");
          await press("Compare copies", notice);
          await expect(dialog).toContainText("Text not sent");
          await expect(dialog).toContainText("Mirror removed");
          await expect(dialog).not.toContainText(
            /Night hike|Order differs|Location not sent/,
          );
          await expect(side("Previous copy").first()).toHaveText(privateText);
          await shot("remove-previous");
          const second = page.url();
          await next("Open previous copy");
          assert.equal(page.url(), first);
          await expect(mirror(12)).toHaveValue(privateText);
          await expect(notice).toContainText(
            "Local only. Your newer text and the old mirror stayed here.",
          );
          await mirror(12).evaluate((el) =>
            el.scrollIntoView({ block: "center" }),
          );
          await shot("remove-private");
          await unavailable(12);
          await press("Compare copies", notice);
          await next("Open shared copy");
          assert.equal(page.url(), second);
          await choose(11);
          await expect(dialog).toContainText("Packing [spoiler]");
          await expect(dialog).toContainText("After mirror of " + title);
          await shot("remove-nested");
          await next(confirm, dialog);
          const final = middle.filter((n) => n.id !== "nested");
          request(4, answers[3].base, "nested", final);
          await verify(final);
          await expect(btn("Undo")).toBeDisabled();
          await reloadShared();
          await expect(box(11)).toHaveValue("Night hike");
          await expect(mirror(12)).toHaveValue(title);
          await expect(box(2)).toHaveValue(node(original, "10").text);
          await expect(box(3)).toHaveValue(node(original, "01").text);
          await mirror(12).evaluate((el) =>
            el.scrollIntoView({ block: "center" }),
          );
          await shot("remove-synced");
          await page.goto(second);
          await saved();
          await expect(mirror(11)).toHaveValue(title);
          await unavailable(11);
          assert.equal(sent.length, 5);
        }
        assert.deepEqual(errors, []);
        console.log(engine, journey, "passed");
        return;
      }
      if (journey.startsWith("mirror")) {
        const original = answers[0].nodes,
          sourceId = "10",
          parentId = "n_ab_12";
        const source = node(original, sourceId).text,
          parent = node(original, parentId).text;
        const picker = page.locator("#snapshotMove[open]");
        const repeat = `Mirror again in “${parent}”`;
        const capture = async (name, area = dialog, focus) => {
          if (focus) await focus.scrollIntoViewIfNeeded();
          await shot("mirror-" + name);
          const viewport = page.viewportSize();
          await page.setViewportSize({ width: 320, height: 640 });
          if (focus) await focus.scrollIntoViewIfNeeded();
          await expect
            .poll(() =>
              area.evaluate(
                (el) =>
                  el.scrollWidth <= el.clientWidth &&
                  el.getBoundingClientRect().right <= 320,
              ),
            )
            .toBe(true);
          await shot("mirror-" + name + "-320");
          await page.setViewportSize(viewport);
        };
        const disclosure = async (submit) => {
          const expected =
            /Sync and Retry send hidden words.*Earlier wording.*even after you replace it/;
          await expect(dialog.locator("#labDisclosure")).toBeInViewport();
          await expect(dialog.locator("#labDisclosure")).toHaveText(expected);
          await expect(btn(submit, dialog)).toHaveAccessibleDescription(
            expected,
          );
          for (const view of [
            await dialog.innerHTML(),
            await dialog.ariaSnapshot(),
          ]) {
            assert.match(view, expected);
            assert.doesNotMatch(view, /secret|fallback|linked copy/i);
          }
        };
        const mirror = (n) =>
          page.getByRole("textbox", {
            name: new RegExp(`^Edit mirror ${n}\\b`),
          });
        const choose = async () => {
          await box(2).focus();
          await menu("Mirror to…");
          await expect(picker).toHaveAccessibleName("Mirror to");
          await expect(btn("Mirror to Home", picker)).toBeVisible();
          await expect(btn(repeat, picker)).toHaveAccessibleName(repeat);
          await expect(btn(repeat, picker).locator("bdi")).toHaveText(repeat);
          await expect(
            picker.locator("#destinationChoices button"),
          ).toHaveCount(3);
        };
        const placed = async (target) => {
          await press(target === parent ? repeat : "Mirror to Home", picker);
          await expect(picker).toHaveCount(0);
          await saved();
          await expect(page.locator("#snapshotMoved")).toContainText(
            "Mirrored to " + (target === parent ? `“${target}”` : target),
          );
        };
        const instance = ({ id, createdAt }, parentId, text) => {
          assert.match(
            id,
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          );
          assert(Number.isSafeInteger(createdAt) && createdAt > 0);
          return {
            id,
            parentId,
            prevSiblingId: parentId === null ? "field" : "01",
            text,
            mirrorOf: sourceId,
            createdAt,
            updatedAt: createdAt,
            isTask: false,
            completed: false,
            collapsed: false,
            locked: false,
            bookmarkedAt: null,
            origin: null,
            kind: null,
          };
        };
        const command = ({ id, createdAt, parentId }) => ({
          kind: "mirror",
          id,
          sourceId,
          parentId,
          createdAt,
        });
        if (journey === "mirror") {
          const before = "Pack the telescope ||secret||",
            after = "Bring the star chart 🌙";
          await box(2).fill(before);
          await saved();
          await choose();
          assert.doesNotMatch(await picker.ariaSnapshot(), /secret/);
          await capture("picker", picker, btn(repeat, picker));
          await placed(parent);
          await expect(mirror(4)).toHaveValue(before);
          await press("Undo mirror");
          await expect(mirror(4)).toHaveValue(parent);
          await saved();
          await press("Redo");
          await expect(mirror(4)).toHaveValue(before);
          await saved();
          await mirror(4).fill(after);
          await expect(box(2)).toHaveValue(after);
          await saved();
          await choose();
          await placed("Home");
          await expect(mirror(10)).toHaveValue(after);
          await expect(notice).toContainText(/2 mirrors.*text/);
          await shot("mirror-pending");
          await absent(2, "Move bullet…", "Outdent");
          await reload();
          await expect(mirror(4)).toHaveValue(after);
          await expect(mirror(10)).toHaveValue(after);
          await press("Review sync");
          await disclosure("Sync now");
          await capture("disclosure");
          await dialog.locator(".moveSummary summary").click();
          const steps = dialog.locator(".moveSummary li");
          await expect(steps).toHaveCount(4);
          await expect(steps.nth(1)).toHaveText(
            `Mirror “Pack the telescope [spoiler]” to the end of “${parent}”`,
          );
          await expect(steps.nth(3)).toHaveText(
            `Mirror “${after}” to the end of Home`,
          );
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret|fallback/);
          await capture("review", dialog, steps.nth(1));
          await press("Sync now");
          await expect(dialog).toContainText("Couldn’t confirm sync");
          const request = sent[1],
            child = instance(request.commands[1], parentId, before),
            home = instance(request.commands[3], null, after);
          assert.notEqual(child.id, home.id);
          assert.deepEqual(request.commands, [
            { kind: "text", id: sourceId, text: before },
            command(child),
            { kind: "text", id: sourceId, text: after },
            command(home),
          ]);
          const rows = (text) =>
            original.map((n) => (n.id === sourceId ? { ...n, text } : n));
          assert.deepEqual(
            byId(request.nodes),
            byId([...rows(after), child, home]),
          );
          const verify = async (text, ...added) => {
            const actual = (await peer({ action: "open" })).nodes,
              expected = [...rows(text), ...added];
            node(expected, sourceId).updatedAt = node(
              actual,
              sourceId,
            ).updatedAt;
            assert.deepEqual(byId(actual), byId(expected));
          };
          await verify(before, child);
          await press("Close");
          await absent(2, "Mirror to…");
          await reload();
          await press("Review retry");
          await disclosure("Retry same version");
          await capture("retry");
          await dialog.locator(".moveSummary summary").click();
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret|fallback/);
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          await verify(after, child, home);
          await reload();
          await press("Review retry");
          await next("Retry same version");
          assert.equal(bodies[2], bodies[1]);
          assert.equal(bodies[3], bodies[1]);
          await verify(after, child, home);
          await expect(mirror(4)).toHaveValue(after);
          await expect(mirror(10)).toHaveValue(after);
          await shot("mirror-synced");
        } else if (journey === "mirrorUndo" || journey === "mirrorAbsent") {
          const known = journey === "mirrorUndo";
          await choose();
          const tab = await context.newPage();
          await tab.goto(first);
          await tab
            .getByRole("textbox", { name: /Edit source 2/ })
            .fill("Other tab");
          await tab
            .locator("#localState[data-state=saved]")
            .waitFor({ state: "attached" });
          await tab.getByRole("button", { name: "Undo", exact: true }).click();
          await tab
            .locator("#localState[data-state=saved]")
            .waitFor({ state: "attached" });
          await tab.close();
          await press("Mirror to Home", picker);
          await expect(picker).toContainText("Nothing mirrored");
          await expect(mirror(9)).toHaveCount(0);
          await press("Cancel", picker);
          await reload();
          await choose();
          await placed("Home");
          await expect(mirror(9)).toHaveValue(source);
          await press("Review sync");
          await expect(dialog.locator(".moveSummary li")).toHaveText(
            "Mirror “Pack the telescope” to the end of Home",
          );
          loseReply = true;
          await press("Sync now");
          await expect(dialog).toContainText("No reply");
          const home = instance(sent[1].commands[0], null, source),
            expected = [...original, home];
          assert.deepEqual(sent[1].commands, [command(home)]);
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(expected),
          );
          await press("Close");
          if (known) {
            await press("Undo");
            await expect(mirror(9)).toHaveCount(0);
            await saved();
            await press("Redo");
            await expect(page.locator("body")).toContainText(
              "can’t redo the mirror",
            );
          } else {
            // Restore just the last sealed IDB revision, not the frozen link.
            // Same missing ID as Undo, but no Undo occurred.
            await page.evaluate(
              () =>
                new Promise((resolve, reject) => {
                  const open = indexedDB.open("blood-outline-preview");
                  open.onerror = () => reject(open.error);
                  open.onsuccess = () => {
                    const db = open.result,
                      tx = db.transaction("books", "readwrite");
                    const store = tx.objectStore("books"),
                      keys = store.getAllKeys();
                    keys.onsuccess = () => {
                      const copy = new URL(location.href).searchParams.get(
                        "copy",
                      );
                      const key = keys.result.find(
                        (k) =>
                          k[1] === "previous" && k[0].endsWith(":copy:" + copy),
                      );
                      if (!key) return tx.abort();
                      const read = store.get(key);
                      read.onsuccess = () =>
                        store.put(read.result, [key[0], "current"]);
                    };
                    tx.onabort = () => reject(tx.error);
                    tx.oncomplete = () => {
                      db.close();
                      resolve();
                    };
                  };
                }),
            );
          }
          await absent(2, "Mirror to…", "Quick add");
          await reload();
          await press("Review retry");
          await expect(dialog).toContainText(
            known
              ? "You undid this mirror after sending it. Retry still includes it."
              : "This mirror is missing here. Retry still includes it.",
          );
          await expect(dialog.locator(".localChanges")).toContainText(
            "Mirror of “Pack the telescope”",
          );
          await expect(dialog).not.toContainText(
            /locations match|Only on this device|fallback|remove this mirror/i,
          );
          await capture(
            known ? "late-undo" : "absence",
            dialog,
            dialog.locator(".localChanges .warning"),
          );
          await press("Retry same version");
          await expect(btn("Open shared copy")).toBeVisible();
          if (known)
            await expect(dialog).toContainText(
              "Undo stayed in the previous copy",
            );
          else await expect(dialog).not.toContainText(/Undo stayed|you undid/i);
          await expect(dialog).not.toContainText(
            /No later edits|locations match|fallback|recreate this mirror/,
          );
          await capture(known ? "shared" : "absent-shared");
          assert.equal(bodies[2], bodies[1]);
          if (known) {
            assert(
              await btn("Show mirror…", dialog).evaluate(
                (button) =>
                  button.getBoundingClientRect().top >=
                  button.parentElement
                    .querySelector("[role=region]")
                    .getBoundingClientRect().bottom,
              ),
              "Show mirror covers its title",
            );
            await press("Show mirror…", dialog);
            await next("Show mirror", dialog);
            await expect(dialog).toHaveCount(0);
            await expect(
              page.locator(".line[aria-current=true]"),
            ).toContainText("Show source");
            await expect(page.locator("#captureToast")).toContainText(
              "Remove this mirror",
            );
            await shot("mirror-shown");
            await menu("Remove this mirror…");
            await expect(dialog).toContainText("After Shared itinerary");
            await press("Cancel", dialog);
            await box(2).fill("Private later title");
            await saved();
            await press("Compare copies");
            await expect(dialog).not.toContainText("Remove this mirror");
            await press("Show mirror", dialog);
            await expect(dialog).toHaveCount(0);
            await press("More");
            await expect(btn("Remove this mirror…")).toHaveCount(0);
            await press("Close");
            await press("Undo");
            await saved();
            await box(1).focus();
          } else {
            await expect(btn("Show mirror…", dialog)).toHaveCount(0);
            await next("Open shared copy");
          }
          await expect(mirror(9)).toHaveValue(source);
          await press("Compare copies");
          await expect(dialog).toContainText("Mirror of “Pack the telescope”");
          if (known) {
            await expect(dialog).toContainText(
              "Undo stayed in the previous copy",
            );
            await press("Show mirror", dialog);
            await expect(dialog).toHaveCount(0);
            await menu("Remove this mirror…");
            await expect(dialog).toContainText("After Shared itinerary");
            await press("Cancel", dialog);
            assert.equal(sent.length, 3);
          } else {
            await expect(dialog).not.toContainText(/Undo stayed|you undid/i);
            await expect(btn("Show mirror", dialog)).toHaveCount(0);
          }
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(expected),
          );
        } else {
          const missing = journey === "mirrorMissingParent";
          if (missing) {
            await box(1).focus();
            await menu("Quick add");
            await page.locator("#capture textarea").fill("Local destination");
            await press("Done");
            await expect(box(4)).toHaveValue("Local destination");
            await saved();
            await box(2).focus();
            await menu("Mirror to…");
            await press("Mirror to “Local destination”", picker);
            await saved();
            await box(2).focus();
            await menu("Mirror to…");
          } else {
            await choose();
            await placed(parent);
            await choose();
          }
          const { base } = await peer({ action: "open" });
          const home = instance(
            { id: crypto.randomUUID(), createdAt: Date.now() },
            null,
            source,
          );
          const expected = [...original, home];
          await peer({
            action: "sync",
            base,
            nodes: expected,
            commands: [command(home)],
          });
          await page.evaluate(() => window.dispatchEvent(new Event("online")));
          await expect(page.locator("#labPeer")).toContainText(
            "Review shared changes",
          );
          await press("Mirror to Home", picker);
          await expect(picker).toContainText("Nothing mirrored");
          await press("Cancel", picker);
          await absent(2, "Mirror to…");
          await menu("Review before sending");
          await press("Sync now");
          await expect(btn("Open shared copy")).toBeVisible();
          assert.equal(answers[1].code, "reopen");
          assert.equal(sent[1].commands.length, missing ? 2 : 1);
          assert.equal(
            sent[1].commands.at(-1).parentId,
            missing ? sent[1].commands[0].id : parentId,
          );
          await expect(dialog).toContainText("Mirror added here");
          await expect(dialog).toContainText(
            `Under “${missing ? "Local destination" : parent}”`,
          );
          await expect(
            dialog
              .locator("[role=region]")
              .filter({ hasText: "Mirror of “Pack the telescope”" }),
          ).toHaveCount(2);
          await expect(dialog).toContainText(
            "Different mirror in the shared copy",
          );
          await expect(dialog).not.toContainText(
            /locations match|Moved here|fallback|linked copy|you undid/i,
          );
          if (missing)
            await expect(dialog).not.toContainText(
              /recreate this mirror|Mirror to…/,
            );
          else {
            await expect(dialog.locator(".mirrorGuide")).toHaveText(
              `Open the shared copy. To recreate this mirror, select “Pack the telescope” and choose More → Mirror to… → ${repeat}. Then choose Review sync.`,
            );
            await capture("conflict", dialog, dialog.locator(".mirrorGuide"));
            await capture("different", dialog, dialog.locator(".pair").last());
          }
          await press("Close");
          await absent(2, "Mirror to…");
          await press("Compare with shared", notice);
          await next("Open shared copy");
          await expect(mirror(9)).toHaveValue(source);
          await page.goto(first);
          await saved();
          await expect(mirror(missing ? 5 : 4)).toHaveValue(source);
          await absent(2, "Mirror to…");
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(expected),
          );
        }
        assert.deepEqual(errors, []);
        console.log(engine, journey, "passed");
        return;
      }
      if (journey === "textEarlier" || journey === "textShared") {
        const replace = journey === "textEarlier";
        const earlier = "Meet at dawn ||secret A||",
          shared = replace
            ? "Meet at dawn ||secret B||"
            : "Meet at noon ||secret B||",
          local = "Private plan ||secret C||";
        await box(3).fill(earlier);
        await saved();
        await press("Review sync");
        loseReply = true;
        await press("Sync now");
        await expect(dialog).toContainText("No reply");
        assert.equal(answers[1].state, "ready");
        assert(!("commands" in sent[1]));
        await press("Close");
        await box(3).fill(local);
        await saved();
        await reload();
        const committed = await peer({ action: "open" });
        assert.equal(node(committed.nodes, "01").text, earlier);
        await peer({
          action: "sync",
          base: committed.base,
          nodes: committed.nodes.map((n) =>
            n.id === "01" ? { ...n, text: shared } : n,
          ),
        });
        await press("Review retry");
        await press("Retry same version");
        await expect(btn("Use shared text")).toBeVisible();
        assert.equal(bodies[2], bodies[1]);
        assert.equal(answers[2].state, "conflict");
        await shot("text-conflict");
        const versions = [
          ["Earlier text sent", "Meet at dawn [spoiler]"],
          [
            "Shared text",
            replace ? "Meet at dawn [spoiler]" : "Meet at noon [spoiler]",
          ],
          ["Newer text on this device", "Private plan [spoiler]"],
        ];
        if (replace)
          await expect(dialog).toContainText("The visible text matches");
        await expect(side("Newer text on this device")).toBeInViewport({
          ratio: 1,
        });
        for (const [label, value] of versions)
          await expect(side(label)).toHaveText(value);
        assert.doesNotMatch(await dialog.ariaSnapshot(), /secret|Keep mine/);
        for (const [i, [label, value]] of versions.entries()) {
          await copyText(
            label,
            value,
            "Copy visible text from " + label.toLowerCase(),
          );
          await expect(dialog).toContainText("Hidden words weren’t copied");
          await press("Show spoilers in " + label.toLowerCase(), dialog);
          await copyText(
            label,
            [earlier, shared, local][i],
            "Copy full text from " + label.toLowerCase(),
          );
          if (i === 1) {
            await shot("text-revealed");
            await page.evaluate(() =>
              Object.defineProperty(navigator, "clipboard", {
                configurable: true,
                value: {
                  writeText: async () => {
                    throw Error("denied");
                  },
                },
              }),
            );
            await press("Copy full text from shared text", dialog);
            await expect(dialog).toContainText(
              "Copy the selected text manually",
            );
            assert.equal(
              await page.evaluate(() => getSelection().toString()),
              shared,
            );
            await page.evaluate(() => delete navigator.clipboard);
          }
          await press("Hide spoilers in " + label.toLowerCase(), dialog);
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
        }
        // Cancelling review must not turn the private draft into the next submission.
        await press("Cancel");
        await reload();
        await press("Review retry");
        await press("Retry same version");
        await expect(btn("Use earlier text")).toBeVisible();
        assert.equal(bodies[3], bodies[1]);
        const choose = replace ? "Use earlier text" : "Use shared text";
        const confirm = replace ? "Replace shared text" : "Use shared text";
        await press(choose);
        await expect(dialog).toContainText(
          replace
            ? "The earlier text will replace the shared text"
            : "The shared text will stay unchanged",
        );
        await expect(dialog).toContainText(
          "Your newer text stays on this device and won’t be sent",
        );
        await expect(dialog).not.toContainText("Both copies stay saved");
        await expect(dialog).toContainText("Show spoilers");
        await expect(dialog.getByRole("region")).toHaveText(
          versions[replace ? 0 : 1][1],
        );
        assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
        await shot(journey + "-confirm");
        const stale = await btn(confirm).elementHandle();
        await press("Back");
        await stale.evaluate((el) => el.click());
        await expect(side("Newer text on this device")).toHaveText(
          versions[2][1],
        );
        assert.equal(sent.length, 4);
        await press(choose);
        await press(confirm);
        const expected = replace ? earlier : shared;
        await expect(dialog.locator("h2")).toHaveText("Review complete");
        await expect(side("Previous copy")).toHaveText(versions[2][1]);
        await expect(side("Shared copy")).toHaveText(
          versions[replace ? 0 : 1][1],
        );
        await shot(journey + "-outcome");
        assert.deepEqual(sent[4], {
          ...sent[1],
          action: "resolve",
          choice: replace ? "keep-mine" : "use-server",
          review: answers[3].review,
        });
        await next("Open shared copy");
        await reload();
        await expect(box(3)).toHaveValue(expected);
        await page.goto(first);
        await saved();
        await expect(box(3)).toHaveValue(local);
        assert.equal(
          node((await peer({ action: "open" })).nodes, "01").text,
          expected,
        );
        assert.equal(sent.length, 5);
        assert.doesNotMatch(bodies.join(""), /Private plan|secret C/);
        assert.deepEqual(errors, []);
        console.log(
          engine,
          journey,
          "three versions, private draft retained, exact retry and resolution passed",
        );
        return;
      }
      if (journey === "peerDeletion") {
        const earlier = "Meet at dawn ||secret A||",
          privateDraft = "Private plan ||secret C||";
        const visibleEarlier = "Meet at dawn [spoiler]",
          visiblePrivate = "Private plan [spoiler]";
        const original = answers[0].nodes;
        // The edit to 01 commits in the disposable Worker, but its reply is lost.
        await box(3).fill(earlier);
        await saved();
        await press("Review sync");
        loseReply = true;
        await press("Sync now");
        await expect(dialog).toContainText("No reply");
        assert.equal(answers[1].state, "ready");
        assert(!("commands" in sent[1]));
        assert.equal(node(sent[1].nodes, "01").text, earlier);
        await press("Close");
        // The writer types a newer private draft and reloads.
        await box(3).fill(privateDraft);
        await saved();
        await reload();
        await expect(box(3)).toHaveValue(privateDraft);
        // This first peer read triggers another login's direct Worker DELETE.
        const committed = await peer({ action: "open" });
        assert.equal(node(committed.nodes, "01"), undefined);
        assert(
          !committed.nodes.some(
            (row) =>
              row.text.includes("Private plan") ||
              row.text.includes("secret C"),
          ),
        );
        // Retry the original bytes exactly.
        await press("Review retry");
        await expect(side("This copy now")).toHaveText(visiblePrivate);
        await expect(side("Version in retry")).toHaveText(visibleEarlier);
        await expect(dialog.locator(".retryPlan")).not.toContainText(
          "Private plan",
        );
        await shot("peer-deletion-retry");
        await press("Retry same version");
        await expect(dialog.locator("h2")).toHaveText("Bullet deleted");
        await expect(btn("Keep deleted")).toBeVisible();
        assert.equal(bodies[2], bodies[1]);
        assert.equal(answers[2].state, "conflict");
        await expect(dialog).toContainText(
          "“Keep deleted” keeps your draft here without sending it.",
        );
        await expect(dialog).toContainText(
          "This edit may be lost. Show spoilers before copying to include hidden words.",
        );
        const versions = [
          ["Earlier edit", visibleEarlier],
          ["Shared text", "Not in this version"],
          ["Newer text on this device", visiblePrivate],
        ];
        await expect(side("Newer text on this device")).toBeInViewport({
          ratio: 1,
        });
        for (const [label, value] of versions)
          await expect(side(label)).toHaveText(value);
        assert.doesNotMatch(
          await dialog.ariaSnapshot(),
          /secret|Keep mine|Use earlier text/,
        );
        await expect(btn("Keep mine")).toHaveCount(0);
        await expect(btn("Use earlier text")).toHaveCount(0);
        await shot("peer-deletion-conflict");
        await copyText(
          "Newer text on this device",
          visiblePrivate,
          "Copy visible text from newer text on this device",
        );
        await expect(dialog).toContainText("Hidden words weren’t copied");
        await press("Show spoilers in newer text on this device", dialog);
        await expect(side("Newer text on this device")).toHaveText(
          privateDraft,
        );
        await shot("peer-deletion-revealed");
        await copyText(
          "Newer text on this device",
          privateDraft,
          "Copy full text from newer text on this device",
        );
        await press("Hide spoilers in newer text on this device", dialog);
        assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
        // Cancel keeps the frozen attempt; relaunching keeps it and the draft.
        await press("Cancel");
        await context.close();
        page = await openBrowser();
        dialog = page.locator("#lab[open]");
        notice = page.locator("#labNotice");
        await page.goto(first);
        await saved();
        if (touch)
          assert(
            await page.evaluate(() => matchMedia("(pointer:coarse)").matches),
          );
        await expect(box(3)).toHaveValue(privateDraft);
        await press("Review retry");
        await expect(btn("Retry same version")).toBeVisible();
        await press("Retry same version");
        await expect(dialog.locator("h2")).toHaveText("Bullet deleted");
        assert.equal(bodies[3], bodies[1]);
        assert.equal(answers[3].state, "conflict");
        await press("Keep deleted");
        await expect(dialog.locator("h2")).toHaveText(
          "Keep this bullet deleted?",
        );
        await expect(dialog).toContainText("Your earlier edit may be lost.");
        await expect(dialog).toContainText(
          "“Keep deleted” keeps your draft here without sending it.",
        );
        await expect(dialog).toContainText(
          "Switching copies clears Undo history for this session.",
        );
        assert.doesNotMatch(await dialog.ariaSnapshot(), /secret|Keep mine/);
        await shot("peer-deletion-accept");
        await press("Back");
        await press("Show spoilers in earlier edit", dialog);
        await copyText(
          "Earlier edit",
          earlier,
          "Copy full text from earlier edit",
        );
        await press("Keep deleted");
        assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
        await press("Keep deleted");
        await expect(dialog.locator("h2")).toHaveText("Review complete");
        assert.equal(answers[4].state, "ready");
        assert.equal(node(answers[4].nodes, "01"), undefined);
        assert.equal(sent.length, 5);
        assert.equal(sent.filter((r) => r.action === "sync").length, 3);
        assert.deepEqual(sent[4], {
          ...sent[3],
          action: "resolve",
          review: answers[3].review,
          choice: "use-server",
        });
        assert(!bodies.join("").includes("Private plan"));
        assert(!bodies.join("").includes("secret C"));
        // The old copy keeps the draft; the new shared copy has no 01.
        await expect(dialog).toContainText(
          "The previous copy is saved on this device. Changes after the first attempt weren’t sent.",
        );
        await expect(dialog).toContainText(
          "You’re in the previous copy. Only the shared copy can sync.",
        );
        await expect(card("Previous copy")).toContainText("Text not sent");
        await expect(side("Previous copy")).toHaveText(visiblePrivate);
        await expect(side("Shared copy")).toHaveText("Not in this version");
        assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
        await shot("peer-deletion-compared");
        await copyText(
          "Previous copy",
          visiblePrivate,
          "Copy visible text from previous copy",
        );
        await press("Show spoilers in previous copy", dialog);
        await expect(side("Previous copy")).toHaveText(privateDraft);
        await copyText(
          "Previous copy",
          privateDraft,
          "Copy full text from previous copy",
        );
        await press("Hide spoilers in previous copy", dialog);
        const final = await peer({ action: "open" });
        assert.equal(node(final.nodes, "01"), undefined);
        assert.equal(final.nodes.length, original.length - 1);
        assert(
          !final.nodes.some(
            (row) =>
              row.text.includes("Private plan") ||
              row.text.includes("secret C"),
          ),
        );
        await next("Open shared copy", dialog);
        await saved();
        await expect(page.locator('.line[data-id="01"]')).toHaveCount(0);
        await expect(page.locator("#tree")).not.toContainText("Meet at dawn");
        await expect(page.locator("#tree")).not.toContainText("Private plan");
        await shot("peer-deletion-shared");
        // Reopen the old copy through Recovery Center's saved-copy comparison.
        await expect(notice).toContainText("previous copy");
        await press("Compare copies", notice);
        await expect(dialog.locator("h2")).toHaveText("Compare saved copies");
        await expect(side("Previous copy")).toHaveText(visiblePrivate);
        await expect(side("Shared copy")).toHaveText("Not in this version");
        await next("Open previous copy", dialog);
        await saved();
        assert.equal(page.url(), first);
        await expect(box(3)).toHaveValue(privateDraft);
        await expect(notice).toContainText("Local only");
        await shot("peer-deletion-old-draft");
        assert.equal(sent.length, 5);
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "peer deletion: lost reply, direct Worker delete, exact retry, private copy, cancel/relaunch, Keep deleted, no resurrection and old draft passed",
        );
        return;
      }
      if (position) {
        const original = answers[0].nodes,
          pack = node(original, "10").text,
          weather = node(original, "01").text;
        const command = { kind: "move", id: "01", to: "n_ab_12", before: "10" };
        const reverse = { kind: "move", id: "10", to: "n_ab_12", before: "01" };
        const changed = original.map((n) =>
          n.id === "01"
            ? { ...n, prevSiblingId: null }
            : n.id === "10"
              ? { ...n, prevSiblingId: "01" }
              : n,
        );
        const forecast = "Check the weather on Jan 15, 2026",
          telescope = "Pack the telescope";
        const order = async (name, expected) => {
          const list = dialog.getByRole("list", {
            name: `${name} · Order under Field notes 🌙`,
          });
          await expect(list).toBeVisible();
          await expect(list.getByRole("listitem")).toHaveText(expected);
          await expect(dialog).not.toContainText("Moved bullet");
        };
        const relaunch = async () => {
          await context.close();
          page = await openBrowser();
          dialog = page.locator("#lab[open]");
          notice = page.locator("#labNotice");
          await page.goto(first);
          await saved();
          await expect(btn("Undo")).toBeDisabled();
        };
        await absent(2, "Move up");
        await absent(3, "Move down");
        await menu("Show completed");
        await expect(box(3)).toHaveCount(0);
        await absent(2, "Move down");
        await menu("Show completed");
        const ten = await key(2),
          one = await key(3);
        if (journey === "peerRemoval") {
          const privateDraft = "Private route via the lake",
            suffix = "Bring the spare lens";
          const mirror = () =>
            page.getByRole("textbox", { name: /^Edit mirror 9\b/ });
          await swap(2, "Move down", one, ten);
          await box(3).focus();
          await menu("Mirror to…");
          await press("Mirror to Home");
          await saved();
          await expect(mirror()).toHaveValue(pack);
          await mirror().fill(suffix);
          await saved();
          await expect(box(3)).toHaveValue(suffix);
          await press("Review sync");
          await press("Sync now");
          await expect(dialog).toContainText("Couldn’t confirm sync");
          const [move, placement, text] = sent[1].commands;
          assert.deepEqual(move, command);
          assert.equal(placement.kind, "mirror");
          assert.equal(placement.sourceId, "10");
          assert.deepEqual(text, { kind: "text", id: "10", text: suffix });
          const accepted = await peer({ action: "open" });
          assert.equal(node(accepted.nodes, placement.id).mirrorOf, "10");
          assert.deepEqual(
            byId(accepted.nodes.filter((n) => n.id !== placement.id)),
            byId(changed),
          );
          await press("Close");
          await press("Undo");
          await saved();
          await expect(box(3)).toHaveValue(pack);
          await press("Undo");
          await saved();
          await expect(mirror()).toHaveCount(0);
          await press("Undo");
          await saved();
          await expect(box(2)).toHaveValue(pack);
          await box(2).fill(privateDraft);
          await saved();
          const removed = await peer({
            action: "sync",
            base: accepted.base,
            nodes: changed,
            commands: [
              { kind: "removeMirror", id: placement.id, sourceId: "10" },
            ],
          });
          assert.deepEqual(byId(removed.nodes), byId(changed));
          await relaunch();
          await expect(box(2)).toHaveValue(privateDraft);
          await press("Review retry");
          await expect(dialog).toContainText("You undid this mirror");
          await shot("race-retry");
          await press("Retry same version");
          await expect(btn("Open shared copy", dialog)).toBeVisible();
          assert.equal(bodies[2], bodies[1]);
          assert.equal(answers[2].code, "reopen");
          await expect(dialog).toContainText(privateDraft);
          await expect(dialog).toContainText(pack);
          await expect(dialog).toContainText(
            "The mirror from your earlier edit is in neither copy.",
          );
          await expect(dialog).not.toContainText(
            /still has this mirror|recreate this mirror|locations match/i,
          );
          await shot("race-compared");
          // Verify the reopened ticket itself before tearing down its document.
          // A visible editor alone doesn't mean its first peer check has finished.
          for (const open of [() => next("Open shared copy"), reload]) {
            const checked = page.waitForResponse(
              (r) =>
                r.url() === origin + "/lab" &&
                r.request().postDataJSON().action === "check",
            );
            await open();
            assert.equal((await (await checked).json()).state, "unchanged");
          }
          await expect(mirror()).toHaveCount(0);
          await expect(box(2)).toHaveValue(weather);
          await expect(box(3)).toHaveValue(pack);
          await page.goto(first);
          await saved();
          await expect(box(2)).toHaveValue(privateDraft);
          await expect(mirror()).toHaveCount(0);
          assert(!bodies.join("").includes(privateDraft));
          assert.equal(sent.filter((r) => r.action === "sync").length, 2);
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(changed),
          );
          assert.deepEqual(errors, []);
          console.log(
            engine,
            "move, mirror, lost reply, three Undos, competing removal and restart passed",
          );
          return;
        }
        if (journey === "mixed") {
          const draft = "Trail ||secret||",
            revised = "Trail map",
            local = "Keep the paper map";
          const task = page.getByRole("checkbox", { name: /^Task source / });
          await swap(2, "Move down", one, ten);
          await expect(task).toBeEnabled();
          await box(3).press("ControlOrMeta+Enter");
          await expect(task).toBeChecked();
          await saved();
          await absent(3, "Move bullet…", "Outdent");
          await box(1).focus();
          await menu("Quick add");
          await page.locator("#capture textarea").fill(draft);
          await press("Done");
          await expect(box(4)).toHaveValue(draft);
          await saved();
          const added = await key(4);
          await swap(4, "Move up", added, ten);
          await box(3).fill(revised);
          await saved();
          await menu("Complete");
          await expect(box(3)).toHaveAccessibleDescription("Completed");
          await saved();
          await swap(3, "Move up", added, one);
          for (const action of ["Undo", "Redo"]) {
            for (let i = 1; i <= 7; i++) {
              const step = action === "Undo" ? 7 - i : i;
              await press(action);
              await expect(task).toBeChecked({ checked: step >= 2 });
              await expect(box(!step ? 2 : step < 4 ? 3 : 4)).toHaveValue(pack);
              await expect(box(!step || step === 7 ? 3 : 2)).toHaveValue(
                weather,
              );
              if (step < 3) await expect(box(4)).toHaveCount(0);
              else {
                const child = box(step === 3 ? 4 : step === 7 ? 2 : 3);
                await expect(child).toHaveValue(step >= 5 ? revised : draft);
                await expect(child).toHaveAccessibleDescription(
                  step >= 6 ? "Completed" : "",
                );
              }
              await saved();
            }
            if (action === "Undo") await expect(notice).toBeHidden();
          }
          await expect(notice).toContainText(
            /3 moves.*Completion.*Quick add.*text/,
          );
          await shot("mixed-outline");
          await press("Review sync");
          await dialog.locator(".moveSummary summary").click();
          const summary = dialog.locator(".moveSummary");
          await expect(summary.locator("h3")).toHaveText(
            "3 moves · 2 completion changes · 1 Quick add · 1 text edit",
          );
          await expect(summary.locator("li")).toHaveText([
            `New order: ${forecast} then ${telescope}`,
            `Complete ${telescope}`,
            "Add Trail [spoiler] to the end of Field notes 🌙",
            `New order: Trail [spoiler] then ${telescope}`,
            /BeforeTrail \[spoiler\]AfterTrail map/,
            `Complete ${revised}`,
            `New order: ${revised} then ${forecast}`,
          ]);
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
          await shot("mixed-review");
          await press("Sync now");
          await expect(dialog).toContainText("Couldn’t confirm sync");
          const request = sent[1],
            { id, createdAt } = request.commands[2],
            parentId = command.to;
          assert.deepEqual(request.commands, [
            command,
            { kind: "complete", id: "10", completed: true },
            { kind: "insert", id, createdAt, parentId, text: draft },
            { kind: "move", id, to: parentId, before: "10" },
            { kind: "text", id, text: revised },
            { kind: "complete", id, completed: true },
            { kind: "move", id, to: parentId, before: "01" },
          ]);
          const child = {
            id,
            createdAt,
            updatedAt: createdAt,
            parentId,
            prevSiblingId: "01",
            text: draft,
            isTask: false,
            completed: false,
            collapsed: false,
            bookmarkedAt: null,
            locked: false,
            mirrorOf: null,
            origin: null,
            kind: null,
          };
          const prefix = [
            ...changed.map((n) =>
              n.id === "10" ? { ...n, prevSiblingId: id, completed: true } : n,
            ),
            child,
          ];
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(prefix),
          );
          await press("Close");
          await expect(task).toBeDisabled();
          await absent(2, "Move down", "Quick add", "Reopen");
          await press("Undo");
          await expect(box(3)).toHaveValue(revised);
          await saved();
          await press("Redo");
          await expect(page.locator("body")).toContainText(
            "can’t redo the move",
          );
          await press("Undo");
          await expect(box(3)).toHaveAccessibleDescription("");
          await saved();
          await box(3).fill(local);
          await saved();
          await relaunch();
          await absent(3, "Move up", "Quick add", "Complete");
          await press("Review retry");
          const visible = async (...items) => {
            for (const item of items)
              await expect(item).toBeInViewport({ ratio: 1 });
          };
          const newer = card("This copy now");
          const retry = dialog.getByRole("region", {
            name: "Retry sends · may already have synced",
            exact: true,
          });
          await expect(newer).toContainText(
            "Only on this device · won’t be sent",
          );
          await expect(card("Version in retry")).not.toContainText(
            "won’t be sent",
          );
          await expect(newer).toContainText(local);
          await expect(card("Version in retry")).toContainText(revised);
          await expect(retry).toContainText(
            /full original test outline.*locked notes and mirrors/i,
          );
          await expect(retry.locator(".moveSummary")).toContainText(
            "Retry sequence · 7 changes",
          );
          await expect(retry).not.toContainText(local);
          await visible(
            side("This copy now"),
            side("Version in retry"),
            retry.locator("h3").first(),
          );
          await expect(dialog).not.toContainText("More → Reopen");
          await shot("mixed-retry");
          await dialog.locator(".orderDetails > summary").click();
          await order("This copy now", [forecast, local]);
          await order("Version in retry", [revised, forecast]);
          await dialog.locator(".orderDetails > summary").click();
          await retry.locator("summary").click();
          await expect(retry.locator("li")).toHaveCount(7);
          await expect(retry.locator("li").nth(4)).toHaveText(
            "Edit textBeforeTrail [spoiler]AfterTrail map",
          );
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
          await retry.locator("li").last().scrollIntoViewIfNeeded();
          await shot("mixed-retry-steps");
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          assert.equal(answers[2].state, "ready");
          assert.equal(bodies[2], bodies[1]);
          await relaunch();
          await press("Review retry");
          await press("Retry same version");
          await expect(dialog.locator("h2")).toHaveText("Earlier edits synced");
          await expect(
            dialog.locator(".orderDetails:not([open]) > summary"),
          ).toHaveText("Order not sent · Compare");
          await expect(card("Previous copy")).toContainText(
            "Text and completion not sent",
          );
          await expect(side("Shared copy")).toHaveAccessibleName(
            /Trail map · Completed$/,
          );
          await expect(btn("Add as new bullet…")).toHaveAccessibleDescription(
            /second bullet.*original stays unchanged/i,
          );
          await expect(card("Shared copy")).toContainText(
            /only completion.*More → Reopen/,
          );
          await visible(
            side("Previous copy"),
            side("Shared copy"),
            btn("Add as new bullet…"),
            btn("Show in shared copy…"),
            dialog.locator(".orderDetails > summary"),
          );
          await shot("mixed-compared");
          assert.equal(bodies[3], bodies[1]);
          await dialog.locator(".orderDetails > summary").click();
          await order("Previous copy", [forecast, local]);
          await order("Shared copy", [revised, forecast]);
          await dialog
            .locator(":scope > section")
            .evaluate((el) => (el.scrollTop = el.scrollHeight));
          await visible(
            dialog.getByRole("list", { name: /Shared copy · Order/ }),
            btn("Open shared copy"),
          );
          await shot("mixed-compared-order");
          await next("Open shared copy");
          await reload();
          await expect(box(2)).toHaveValue(revised);
          await expect(box(2)).toHaveAccessibleDescription("Completed");
          await expect(box(3)).toHaveValue(weather);
          await expect(box(4)).toHaveValue(pack);
          const final = [
            ...original.map((n) =>
              n.id === "10"
                ? { ...n, completed: true, prevSiblingId: "01" }
                : n.id === "01"
                  ? { ...n, prevSiblingId: id }
                  : n,
            ),
            { ...child, prevSiblingId: null, completed: true, text: revised },
          ];
          assert.deepEqual(byId(request.nodes), byId(final));
          const committed = (await peer({ action: "open" })).nodes;
          assert.deepEqual(
            byId(committed),
            byId(
              final.map((n) =>
                n.id === id
                  ? { ...n, updatedAt: node(committed, id).updatedAt }
                  : n,
              ),
            ),
          );
          assert.deepEqual(errors, []);
          console.log(
            engine,
            "mixed journal, Undo/Redo, interrupted prefix and identical retries passed",
          );
          return;
        }
        if (journey === "split") {
          const draft = "Trail map north",
            left = "Trail ma",
            right = "p north",
            rest = "p north ridge",
            local = "p north ridge, detour";
          const task = () =>
            page.getByRole("checkbox", {
              name: "Task source 2",
              exact: true,
            });
          // Field notes is a paragraph with a task as its first child.
          await box(1).focus();
          await box(1).evaluate((el) =>
            el.setSelectionRange(el.value.length, el.value.length),
          );
          await page.keyboard.press("Enter");
          await expect(box(2)).toBeFocused();
          await expect(box(2)).toHaveValue("");
          await saved();
          await box(2).press("Backspace");
          await expect(box(1)).toBeFocused();
          await expect(task()).toBeVisible();
          await saved();
          await box(1).focus();
          await menu("Quick add");
          await page.locator("#capture textarea").fill(draft);
          await press("Done");
          await expect(box(4)).toHaveValue(draft);
          await saved();
          const added = await key(4);
          await swap(4, "Move up", added, one);
          await expect(box(3)).toHaveValue(draft);
          await expect(box(4)).toHaveValue(weather);
          // Enter mid plain bullet: cut the source and relink its follower 01.
          await box(3).focus();
          await box(3).evaluate((el, at) => el.setSelectionRange(at, at), 8);
          await page.keyboard.press("Enter");
          await expect(box(3)).toHaveValue(left);
          await expect(box(4)).toHaveValue(right);
          await expect(box(5)).toHaveValue(weather);
          await saved();
          await box(4).press("Backspace");
          await expect(box(3)).toHaveValue(draft);
          await expect(box(4)).toHaveValue(weather);
          await expect(box(3)).toBeFocused();
          assert.equal(
            await box(3).evaluate((el) => el.selectionStart),
            left.length,
          );
          await saved();
          await press("Redo");
          await expect(box(4)).toHaveValue(right);
          await saved();
          const leftEdge = () =>
            box(4).evaluate((el) => el.getBoundingClientRect().left);
          const sibling = await leftEdge();
          await box(4).press("Tab");
          await saved();
          await expect(box(4)).toBeFocused();
          assert((await leftEdge()) > sibling);
          await press("Undo");
          await saved();
          assert.equal(await leftEdge(), sibling);
          await press("Redo");
          await expect.poll(leftEdge).toBeGreaterThan(sibling);
          await saved();
          await press("Review sync");
          await dialog.locator(".moveSummary summary").click();
          await expect(dialog).toContainText(`Indent ${right} under ${left}`);
          await page.keyboard.press("Escape");
          // Return on the newly expanded parent precedes its existing child.
          await box(3).focus();
          await box(3).evaluate((el) =>
            el.setSelectionRange(el.value.length, el.value.length),
          );
          await page.keyboard.press("Enter");
          await expect(box(4)).toBeFocused();
          await expect(box(4)).toHaveValue("");
          await expect(box(5)).toHaveValue(right);
          await expect.poll(leftEdge).toBeGreaterThan(sibling);
          await saved();
          await box(4).press("Backspace");
          await expect(box(3)).toBeFocused();
          await expect(box(4)).toHaveValue(right);
          await saved();
          await press("Undo");
          await saved();
          assert.equal(await leftEdge(), sibling);
          await box(4).fill(rest);
          await saved();
          await box(3).fill("Trail");
          await saved();
          await box(4).press("Tab");
          await expect.poll(leftEdge).toBeGreaterThan(sibling);
          await saved();
          await press("Undo");
          await expect.poll(leftEdge).toBe(sibling);
          await press("Redo");
          await expect.poll(leftEdge).toBeGreaterThan(sibling);
          await saved();
          await press("Undo");
          await expect.poll(leftEdge).toBe(sibling);
          await press("Undo");
          await expect(box(3)).toHaveValue(left);
          await expect(box(4)).toHaveValue(rest);
          await saved();
          await box(4).evaluate((el) => el.setSelectionRange(0, 0));
          await box(4).press("Backspace");
          await expect(box(4)).toHaveValue(rest);
          await box(2).press("ControlOrMeta+Enter");
          await expect(task()).toBeChecked();
          await saved();
          for (const action of ["Undo", "Redo"]) {
            for (let i = 1; i <= 5; i++) {
              const step = action === "Undo" ? 5 - i : i;
              await press(action);
              await expect(task()).toBeChecked({ checked: step === 5 });
              await expect(box(2)).toHaveValue(pack);
              if (step === 0) {
                await expect(box(3)).toHaveValue(weather);
                await expect(box(4)).toHaveCount(0);
              } else if (step === 1) {
                await expect(box(3)).toHaveValue(weather);
                await expect(box(4)).toHaveValue(draft);
              } else if (step === 2) {
                await expect(box(3)).toHaveValue(draft);
                await expect(box(4)).toHaveValue(weather);
              } else {
                await expect(box(3)).toHaveValue(left);
                await expect(box(4)).toHaveValue(step === 3 ? right : rest);
                await expect(box(5)).toHaveValue(weather);
              }
              await saved();
            }
            if (action === "Undo") await expect(notice).toBeHidden();
          }
          await expect(notice).toContainText(
            /1 move.*1 split.*Completion.*Quick add.*text/,
          );
          await press("Review sync");
          await dialog.locator(".moveSummary summary").click();
          const summary = dialog.locator(".moveSummary");
          await expect(summary.locator("h3")).toHaveText(
            "1 move · 1 split · 1 completion change · 1 Quick add · 1 text edit",
          );
          await expect(summary.locator("li")).toHaveText([
            `Add ${draft} to the end of Field notes 🌙`,
            `New order: ${draft} then ${forecast}`,
            `Split ${draft} → “${left}” then “${right}”`,
            `Edit textBefore${right}After${rest}`,
            `Complete ${telescope}`,
          ]);
          await shot("split-review");
          await press("Sync now");
          await expect(dialog).toContainText("Couldn’t confirm sync");
          const request = sent[1],
            insert = request.commands[0],
            piece = request.commands[2],
            { id, createdAt } = insert,
            parentId = insert.parentId;
          assert.equal(parentId, "n_ab_12");
          assert.deepEqual(request.commands, [
            {
              kind: "insert",
              id,
              createdAt,
              parentId,
              text: draft,
            },
            { kind: "move", id, to: parentId, before: "01" },
            {
              kind: "split",
              id: piece.id,
              sourceId: id,
              leftText: left,
              text: right,
              createdAt: piece.createdAt,
            },
            { kind: "text", id: piece.id, text: rest },
            { kind: "complete", id: "10", completed: true },
          ]);
          const plain = {
            isTask: false,
            completed: false,
            collapsed: false,
            bookmarkedAt: null,
            locked: false,
            mirrorOf: null,
            origin: null,
            kind: null,
          };
          const child = {
            id,
            createdAt,
            updatedAt: createdAt,
            parentId,
            prevSiblingId: "10",
            text: left,
            ...plain,
          };
          const firstHalf = {
            id: piece.id,
            createdAt: piece.createdAt,
            updatedAt: piece.createdAt,
            parentId,
            prevSiblingId: id,
            text: right,
            ...plain,
          };
          const prefix = [
            ...original.map((n) =>
              n.id === "01" ? { ...n, prevSiblingId: piece.id } : n,
            ),
            child,
            firstHalf,
          ];
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(prefix),
          );
          await press("Close");
          await expect(task()).toBeDisabled();
          await absent(2, "Move down", "Quick add", "Reopen");
          await press("Undo");
          await expect(task()).not.toBeChecked();
          await saved();
          await press("Redo");
          await expect(page.locator("body")).toContainText(
            "can’t redo completion",
          );
          await press("Undo");
          await expect(box(4)).toHaveValue(right);
          await saved();
          await box(4).fill(local);
          await saved();
          await relaunch();
          await absent(3, "Move up", "Quick add", "Complete");
          await press("Review retry");
          const newer = dialog.locator(".localChanges");
          const retry = dialog.getByRole("region", {
            name: "Retry sends · may already have synced",
            exact: true,
          });
          await expect(newer).toContainText(
            "Newer edits stay in this copy. Undo can’t change the retry.",
          );
          await expect(newer).toContainText(
            "Only on this device · won’t be sent",
          );
          await expect(newer).toContainText(local);
          await expect(newer).toContainText(rest);
          await expect(newer).toContainText("Not completed");
          await expect(newer).toContainText("Completed");
          await expect(newer).not.toContainText(draft);
          await expect(retry).not.toContainText(local);
          await expect(retry).toContainText(
            /full original test outline.*locked notes and mirrors/i,
          );
          await expect(retry.locator(".moveSummary")).toContainText(
            "Retry sequence · 5 changes",
          );
          await retry.locator("summary").click();
          await expect(retry.locator("li")).toHaveText([
            `Add ${draft} to the end of Field notes 🌙`,
            `New order: ${draft} then ${forecast}`,
            `Split ${draft} → “${left}” then “${right}”`,
            `Edit textBefore${right}After${rest}`,
            `Complete ${telescope}`,
          ]);
          await retry.locator("li").last().scrollIntoViewIfNeeded();
          await expect(retry.locator("li").last()).toBeInViewport({ ratio: 1 });
          await shot("split-retry-steps");
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          assert.equal(answers[2].state, "ready");
          assert.equal(bodies[2], bodies[1]);
          await relaunch();
          await press("Review retry");
          await press("Retry same version");
          await expect(dialog.locator("h2")).toHaveText("Earlier edits synced");
          assert.equal(bodies[3], bodies[1]);
          const pairOf = (name) =>
            dialog
              .locator(".pair>section")
              .filter({ has: page.getByRole("region", { name }) });
          const taskPair = pairOf(
            /^Previous copy · Bullet \d+: Pack the telescope · Not completed$/,
          );
          await expect(
            dialog.getByRole("region", {
              name: /^Previous copy · Bullet \d+: Pack the telescope · Not completed$/,
            }),
          ).toBeVisible();
          await expect(
            dialog.getByRole("region", {
              name: /^Shared copy · Bullet \d+: Pack the telescope · Completed$/,
            }),
          ).toBeVisible();
          await expect(
            dialog.getByRole("region", {
              name: new RegExp(`^Previous copy · Bullet \\d+: ${local}$`),
            }),
          ).toBeVisible();
          await expect(
            dialog.getByRole("region", {
              name: new RegExp(`^Shared copy · Bullet \\d+: ${rest}$`),
            }),
          ).toBeVisible();
          await expect(taskPair).toContainText("Completion not sent");
          await expect(
            pairOf(
              /^Shared copy · Bullet \d+: Pack the telescope · Completed$/,
            ),
          ).toContainText("uncheck the task in the shared copy");
          await expect(
            pairOf(new RegExp(`^Previous copy · Bullet \\d+: ${local}$`)),
          ).toContainText("Text not sent");
          await expect(btn("Add as new bullet…")).toBeVisible();
          await expect(btn("Add as new bullet…")).toHaveAccessibleDescription(
            /second bullet.*original stays unchanged/i,
          );
          await btn("Add as new bullet…").scrollIntoViewIfNeeded();
          await expect(btn("Add as new bullet…")).toBeInViewport({ ratio: 1 });
          await shot("split-compared");
          await next("Open shared copy");
          await reload();
          await expect(box(2)).toHaveValue(pack);
          await expect(box(2)).toHaveAccessibleDescription("Completed");
          await expect(box(3)).toHaveValue(left);
          await expect(box(4)).toHaveValue(rest);
          await expect(box(5)).toHaveValue(weather);
          await expect(task()).toBeChecked();
          const final = [
            ...original.map((n) =>
              n.id === "10"
                ? { ...n, completed: true }
                : n.id === "01"
                  ? { ...n, prevSiblingId: piece.id }
                  : n,
            ),
            child,
            { ...firstHalf, text: rest },
          ];
          assert.deepEqual(byId(request.nodes), byId(final));
          const committed = (await peer({ action: "open" })).nodes;
          assert.deepEqual(
            byId(committed),
            byId(
              final.map((n) =>
                n.id === piece.id
                  ? { ...n, updatedAt: node(committed, piece.id).updatedAt }
                  : n,
              ),
            ),
          );
          assert.deepEqual(errors, []);
          console.log(
            engine,
            "split mid bullet, Undo/Redo, interrupted prefix and lost reply passed",
          );
          return;
        }
        if (journey === "swaps") {
          await box(2).press("ControlOrMeta+Enter");
          await saved();
          await box(2).focus();
          await press("More");
          await expect(btn("Move down")).toBeVisible();
          await press("Close");
          await box(3).focus();
          await press("More");
          await expect(btn("Move up")).toBeVisible();
          await press("Close");
          await press("Undo");
          await expect(notice).toBeHidden();
          await saved();
          const title = "Pack the compass",
            suffix = "Check the sky 🌙";
          await box(2).fill(title);
          await saved();
          await swap(3, "Move up", one, ten);
          await swap(3, "Move up", ten, one);
          await swap(2, "Move down", one, ten);
          await box(2).fill(suffix);
          await saved();
          for (const action of ["Undo", "Redo"]) {
            for (let i = 1; i <= 5; i++) {
              const step = action === "Undo" ? 5 - i : i;
              await press(action);
              const reversed = step === 2 || step >= 4;
              await expect(box(reversed ? 3 : 2)).toHaveValue(
                step ? title : pack,
              );
              await expect(box(reversed ? 2 : 3)).toHaveValue(
                step === 5 ? suffix : weather,
              );
              await saved();
            }
          }
          await reload();
          await expect(notice).toContainText("3 moves pending with text edits");
          await press("Review sync");
          await dialog.locator(".moveSummary summary").click();
          await expect(dialog.locator(".moveSummary h3")).toHaveText(
            "3 moves · 2 text edits",
          );
          const items = dialog.locator(".moveSummary li");
          await expect(items).toHaveCount(5);
          await expect(items.nth(1)).toHaveText(
            `New order: ${forecast} then ${title}`,
          );
          await expect(items.nth(2)).toHaveText(
            `New order: ${title} then ${forecast}`,
          );
          await expect(items.nth(3)).toHaveText(
            `New order: ${forecast} then ${title}`,
          );
          await shot("sequence");
          await next("Sync now");
          assert.deepEqual(sent[1].commands, [
            { kind: "text", id: "10", text: title },
            command,
            reverse,
            command,
            { kind: "text", id: "01", text: suffix },
          ]);
          await expect(box(2)).toHaveValue(suffix);
          await expect(box(3)).toHaveValue(title);
          assert.deepEqual(errors, []);
          console.log(
            engine,
            "text / up / up / down / text, 5 Undo and Redo, reload and sync passed",
          );
          return;
        }
        await box(2).focus();
        await press("More");
        await shot("lab-menu");
        await press("Close");
        await box(2).focus();
        await box(2).evaluate((el) => el.setSelectionRange(1, 5));
        await swap(2, "Move down", one, ten);
        await expect(box(2)).toHaveValue(weather);
        await expect(box(3)).toBeFocused();
        assert.deepEqual(
          await box(3).evaluate((el) => [el.selectionStart, el.selectionEnd]),
          [1, 5],
        );
        await shot("lab-order");
        await absent(3, "Move bullet…", "Outdent");
        await press("More");
        await expect(btn("Quick add")).toBeVisible();
        await press("Close");
        await press("Undo");
        await expect(box(2)).toHaveValue(pack);
        await selected(ten);
        await saved();
        await expect(notice).toBeHidden();
        await press("Redo");
        await expect(box(3)).toHaveValue(pack);
        await selected(ten);
        await saved();
        await press("Review sync");
        await expect(dialog.locator(".moveSummary li")).toHaveText(
          `New order: ${forecast} then ${telescope}`,
        );
        await expect(dialog.locator(".moveSummary h3")).toHaveText("1 move");
        await expect(notice).toContainText("1 move pending");
        await expect(dialog).toContainText(
          /entire test outline.*locked notes and mirrors/i,
        );
        await shot("position-review");
        loseReply = journey !== "position";
        await press("Sync now");
        await expect(dialog).toContainText("Couldn’t confirm sync");
        assert.deepEqual(sent[1].commands, [command]);
        assert.deepEqual(byId(sent[1].nodes), byId(changed));
        const committed = await peer({ action: "open" });
        assert.deepEqual(byId(committed.nodes), byId(changed));
        await press("Close");
        if (journey === "rival" || journey === "gap") {
          assert.equal(answers[1].state, "ready");
          let expected = original;
          if (journey === "gap") {
            const id = crypto.randomUUID(),
              createdAt = Date.now(),
              text = "Check the tripod",
              parentId = "n_ab_12";
            const inserted = {
              id,
              parentId,
              prevSiblingId: "10",
              text,
              isTask: false,
              completed: false,
              collapsed: false,
              bookmarkedAt: null,
              locked: false,
              mirrorOf: null,
              createdAt,
              updatedAt: createdAt,
              origin: null,
              kind: null,
            };
            const tail = await peer({
              action: "sync",
              base: committed.base,
              nodes: [...changed, inserted],
              commands: [{ kind: "insert", id, parentId, text, createdAt }],
            });
            expected = [
              ...changed.map((n) =>
                n.id === "10" ? { ...n, prevSiblingId: id } : n,
              ),
              { ...inserted, prevSiblingId: "01" },
            ];
            await peer({
              action: "sync",
              base: tail.base,
              nodes: expected,
              commands: [{ kind: "move", id, to: parentId, before: "10" }],
            });
          } else
            await peer({
              action: "sync",
              base: committed.base,
              nodes: original,
              commands: [reverse],
            });
          await relaunch();
          await absent(3, "Move up");
          if (journey === "rival") {
            await box(3).fill("Local telescope");
            await saved();
          }
          await press("Review retry");
          await press("Retry same version");
          await expect(btn("Open shared copy")).toBeVisible();
          assert.equal(answers[2].code, "reopen");
          assert.equal(bodies[2], bodies[1]);
          if (journey === "rival") {
            const summary = dialog.locator(
              ".orderDetails:not([open]) > summary",
            );
            await expect(summary).toHaveText("Order differs · Compare");
            await shot("peer-collapsed");
            await summary.click();
          }
          await order("This copy", [
            forecast,
            journey === "rival" ? "Local telescope" : telescope,
          ]);
          await order(
            "Shared copy",
            journey === "gap"
              ? [forecast, "Check the tripod", telescope]
              : [telescope, forecast],
          );
          await shot(journey === "gap" ? "peer-gap" : "peer");
          if (journey === "gap") {
            await dialog.getByText(/Other differences/).click();
            await expect(side("This copy")).toHaveText("Not in this version");
            await expect(side("Shared copy")).toHaveText("Check the tripod");
          }
          await next("Open shared copy");
          await expect(box(journey === "gap" ? 4 : 2)).toHaveValue(pack);
          assert(sent.slice(3).every((s) => s.action === "open"));
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(expected),
          );
        } else {
          assert.equal(answers[1].state, "error");
          await press("Undo");
          await expect(box(2)).toHaveValue(pack);
          await saved();
          await press("Redo");
          await expect(page.locator("body")).toContainText(
            "can’t redo the move",
          );
          await relaunch();
          await absent(2, "Move down");
          await press("Review retry");
          await order("This copy now", [telescope, forecast]);
          await order("Version in retry", [forecast, telescope]);
          await expect(dialog.locator(".moveSummary li")).toHaveText(
            `New order: ${forecast} then ${telescope}`,
          );
          await expect(dialog).toContainText(
            "Only on this device · won’t be sent",
          );
          await shot("retry-position");
          // Order labels must not replace an unsent draft or enter its clipboard text.
          await press("Cancel");
          await box(3).fill("Forecast ||secret||");
          await saved();
          await press("Review retry");
          await dialog.locator(".orderDetails > summary").click();
          await order("This copy now", [telescope, "Forecast [spoiler]"]);
          await order("Version in retry", [forecast, telescope]);
          await expect(card("This copy now")).toContainText(
            "Only on this device · won’t be sent",
          );
          assert.doesNotMatch(await dialog.ariaSnapshot(), /secret/);
          await copyText(
            "This copy now",
            "Forecast [spoiler]",
            "Copy visible text from this copy now",
          );
          await press("Cancel");
          await press("Undo");
          await expect(box(3)).toHaveValue(weather);
          await saved();
          await press("Review retry");
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          assert.equal(answers[2].state, "ready");
          await relaunch();
          await press("Review retry");
          await press("Retry same version");
          await order("Previous copy", [telescope, forecast]);
          await order("Shared copy", [forecast, telescope]);
          await expect(dialog).toContainText("Order not sent");
          await expect(dialog).not.toContainText("More → Move bullet");
          await shot("position-saved");
          assert.equal(bodies[2], bodies[1]);
          assert.equal(bodies[3], bodies[1]);
          await next("Open shared copy");
          await reload();
          await expect(box(2)).toHaveValue(weather);
          assert.deepEqual(
            byId((await peer({ action: "open" })).nodes),
            byId(changed),
          );
        }
        assert.deepEqual(errors, []);
        console.log(
          engine,
          journey,
          "exact swap, selection, comparison, lost reply, relaunch and byte-identical retry passed",
        );
        return;
      }
      if (journey === "locate") {
        const locate = "Show in shared copy",
          switchTo = locate + "…";
        const task = page.getByRole("checkbox", { name: /^Task source / });
        await box(2).press("ControlOrMeta+Enter");
        await expect(task).toBeChecked();
        await saved();
        await press("Review sync");
        loseReply = true;
        await press("Sync now");
        await expect(dialog).toContainText("No reply");
        await press("Close");
        await press("Undo");
        await expect(task).not.toBeChecked();
        await saved();
        await press("Review retry");
        await expect(side("Version in retry")).toHaveAccessibleName(
          /Completed$/,
        );
        await expect(side("This copy now")).toHaveAccessibleName(
          /Not completed$/,
        );
        await expect(btn(switchTo)).toHaveCount(0);
        await press("Retry same version");
        await expect(card("Previous copy")).toContainText(
          "Completion not sent",
        );
        await expect(card("Previous copy")).toContainText("Viewing");
        await expect(card("Shared copy")).not.toContainText("Viewing");
        await expect(dialog).toContainText(
          /uncheck the task in the shared copy.*Review sync/i,
        );
        await expect(dialog.locator("button.primary")).toHaveAccessibleName(
          switchTo,
        );
        await expect(btn(switchTo, card("Shared copy"))).toBeVisible();
        await shot("locate-compare");
        await press(switchTo);
        await expect(dialog).toContainText("clears Undo");
        await shot("locate-confirm");
        await page.keyboard.press("Escape");
        await expect(btn(switchTo)).toBeVisible();
        assert.equal(page.url(), first);
        await press("Close");
        await expect(btn("Redo")).toBeEnabled();
        // Exact retries reject intervening frames. Rename on the Worker after
        // the receipt and explicitly refresh the link before comparing again.
        const base = await peer({ action: "open" }),
          renamed = "Pack the star atlas";
        assert.equal(node(base.nodes, "10").completed, true);
        const remote = await peer({
          action: "sync",
          base: base.base,
          nodes: base.nodes.map((n) =>
            n.id === "10" ? { ...n, text: renamed } : n,
          ),
        });
        await press("Compare copies");
        await press("Open shared copy");
        await next("Switch copies");
        await menu("Sync test outline");
        await next("Sync now");
        await expect(box(2)).toHaveValue(renamed);
        const linked = page.url(),
          requests = sent.length;
        // Showing a task only locates it. Reapply the omitted change by hand,
        // then undo it before the pending move below disables completion.
        const focused = btn("Zoom in: " + renamed);
        await page.goto(first);
        await saved();
        await press("Compare copies");
        await press(switchTo);
        await next("Show bullet");
        assert.equal(page.url(), linked);
        await expect(focused).toBeFocused();
        await expect(task).toBeChecked();
        await expect(btn("Undo")).toBeDisabled();
        await shot("locate-task");
        if (touch) await task.tap();
        else await task.click();
        await expect(task).not.toBeChecked();
        await saved();
        await expect(notice).toContainText("Completion pending");
        await shot("locate-reopened");
        await press("Review sync");
        await expect(dialog).toContainText("Reopen " + renamed);
        await press("Cancel");
        await press("Undo");
        await expect(task).toBeChecked();
        await saved();
        await expect(btn("Review sync")).toHaveCount(0);
        assert.equal(sent.length, requests);
        await page.goto(first);
        await saved();
        await press("Compare copies");
        await press(switchTo);
        const other = await context.newPage();
        await other.goto(linked);
        await other.locator("#labNotice").waitFor({ state: "attached" });
        await other.getByRole("textbox", { name: /^Edit source 2/ }).focus();
        await press("More", other);
        await press("Move bullet…", other);
        await press("Move to Check the weather on Jan 15, 2026", other);
        // The old revision still says Saved during the move's async preflight.
        await expect(other.locator("#labNotice")).toContainText("Move pending");
        await other.close();
        await press("Show bullet");
        await expect(dialog.getByRole("alert")).toContainText("changed");
        await expect(dialog).toContainText("viewing the previous copy");
        await expect(btn("Stay here")).toBeVisible();
        assert.equal(page.url(), first);
        await shot("locate-stale");
        await press("Compare again");
        await expect(card("Shared copy")).toContainText(
          "Under Check the weather",
        );
        await press("Close");
        await menu("Show completed");
        await expect(box(3)).toHaveCount(0);
        await press("Compare copies");
        await expect(side("Shared copy")).toHaveText(renamed);
        await expect(btn("Copy unsent text")).toHaveCount(0);
        await shot("locate-renamed");
        await press(switchTo);
        await next("Show bullet");
        assert.equal(page.url(), linked);
        await expect(focused).toBeFocused();
        await expect(focused).toBeInViewport();
        await expect(page.locator(".line[data-title] textarea")).toHaveValue(
          /Check the weather/,
        );
        await expect(box(3)).toHaveValue(renamed);
        await expect(task).toBeChecked();
        await expect(btn("Undo")).toBeDisabled();
        await expect(notice).toContainText("Move pending");
        await shot("locate-arrival");
        await press("Back");
        await expect(box(3)).toHaveCount(0);
        await reload();
        await expect(dialog).toHaveCount(0);
        await expect(box(3)).toHaveCount(0);
        // A lost selection cannot fall back to any other row, even a real
        // mirror in the same book. Only the identifier crosses the switch.
        await page.goto(first);
        await saved();
        await press("Compare copies");
        await press(switchTo);
        await page.addInitScript(() => {
          const key = "dotflowy:pilot:lab:selection",
            raw = sessionStorage.getItem(key);
          if (!raw) return;
          window.selectionRequest = JSON.parse(raw);
          sessionStorage.setItem(
            key,
            JSON.stringify({ ...window.selectionRequest, bullet: "alias" }),
          );
        });
        await next("Show bullet");
        await expect(dialog.getByRole("alert")).toContainText("Can’t find");
        const selection = await page.evaluate(() => window.selectionRequest);
        assert.equal(selection.bullet, "10");
        assert.doesNotMatch(
          JSON.stringify(selection),
          /atlas|telescope|weather/i,
        );
        await expect(dialog).toContainText("viewing the shared copy");
        await expect(btn("Compare again")).toBeVisible();
        await expect(page.locator(".line[data-title]")).toHaveCount(0);
        await shot("locate-missing");
        await press("Stay here");
        await expect(dialog).toHaveCount(0);
        assert.equal(page.url(), linked);
        await reload();
        await expect(dialog).toHaveCount(0);
        await expect(box(3)).toHaveCount(0);
        // The shared copy may already be open with real Undo history. Showing
        // the original must not consume that history or toggle the checkbox.
        await box(1).fill("Pending field notes");
        await saved();
        await press("Compare copies");
        await expect(card("Shared copy")).toContainText("Viewing");
        await expect(dialog.locator("button.primary")).toHaveAccessibleName(
          locate,
        );
        await expect(btn(locate, card("Shared copy"))).toBeVisible();
        await shot("locate-linked");
        await press(locate);
        await expect(focused).toBeFocused();
        await expect(task).toBeChecked();
        await expect(btn("Undo")).toBeEnabled();
        await press("Home");
        await press("Undo");
        await saved();
        await expect(box(1)).toHaveValue("Field notes 🌙");
        await expect(box(3)).toHaveCount(0);
        assert.equal(
          await page.evaluate(() =>
            localStorage.getItem("dotflowy:show-completed"),
          ),
          "false",
        );
        assert.equal(sent.length, requests);
        assert.deepEqual((await peer({ action: "open" })).nodes, remote.nodes);
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "locate after peer rename, stale move, hidden parent, Undo and no send passed",
        );
        return;
      }
      if (persistent) {
        const checkbox = () =>
          page.getByRole("checkbox", { name: /^Task source / });
        let task = checkbox(),
          child = box(4);
        const clickTask = () => (touch ? task.tap() : task.click());
        const original = answers[0].nodes;
        const relaunch = async () => {
          await context.close();
          page = await openBrowser();
          dialog = page.locator("#lab[open]");
          notice = page.locator("#labNotice");
          task = checkbox();
          child = box(4);
          await page.goto(first);
          await saved();
          await expect(btn("Undo")).toBeDisabled();
          if (touch)
            assert(
              await page.evaluate(() => matchMedia("(pointer:coarse)").matches),
            );
        };
        const complete = (id, completed) => ({
          kind: "complete",
          id,
          completed,
        });
        const completionCards = async (left, right) => {
          for (const [name, state, symbol] of [
            [left, "Completed", "☑"],
            [right, "Not completed", "☐"],
          ]) {
            const value = side(name);
            await expect(value).toHaveAccessibleName(
              new RegExp(` · ${state}$`),
            );
            // A static mark beside the words, not another editable task or part of the copied text.
            const mark = value.locator("..").getByText(symbol);
            await expect(mark).toBeVisible();
            await expect(mark.locator("..")).toContainText(state);
            await expect(mark.locator("..")).toBeInViewport({ ratio: 1 });
          }
          await expect(dialog.getByRole("checkbox")).toHaveCount(0);
        };
        const noChange = async (field) => {
          await field.press("ControlOrMeta+Enter");
          await press("More");
          for (const name of ["Complete", "Reopen"])
            await expect(btn(name)).toHaveCount(0);
          await press("Close");
        };
        const blocked = async () => {
          await expect(task).toBeDisabled();
          await task.evaluate((el) => el.click());
          await noChange(box(2));
          await noChange(child);
        };
        await expect(task).toBeEnabled();
        await expect(task).not.toBeChecked();
        if (journey === "conflict") {
          await clickTask();
          await expect(task).toBeChecked();
          await saved();
          await press("Review sync");
          await expect(dialog).toContainText(/Complete Pack the telescope/);
          loseReply = true;
          await press("Sync now");
          await expect(dialog).toContainText("No reply");
          assert.deepEqual(sent[1].commands, [complete("10", true)]);
          const theirs = await peer({ action: "open" });
          assert.equal(node(theirs.nodes, "10").completed, true);
          await peer({
            action: "sync",
            base: theirs.base,
            nodes: original,
            commands: [complete("10", false)],
          });
          await press("Close");
          await relaunch();
          await expect(task).toBeDisabled();
          await press("Review retry");
          await press("Retry same version");
          await expect(btn("Open shared copy")).toBeVisible();
          assert.equal(bodies[2], bodies[1]);
          assert.equal(answers[2].code, "reopen");
          for (const [label, state] of [
            ["This copy", "Completed"],
            ["Shared copy", "Not completed"],
          ]) {
            await expect(side(label)).toHaveAccessibleName(
              `${label} · Bullet 1: Pack the telescope · ${state}`,
            );
            await expect(card(label)).toContainText(state);
          }
          await completionCards("This copy", "Shared copy");
          await expect(
            dialog.locator("h2 + section > :first-child"),
          ).toContainText(/Recovery Center.*Saved copies/);
          await expect(dialog).toContainText(
            "Local edits that differ won’t carry over to the shared copy",
          );
          await expect(dialog.getByRole("alert")).toContainText(partial);
          await expect(dialog.locator("footer")).toContainText(
            /sends nothing.*clears Undo/,
          );
          await expect(dialog.getByRole("button")).toHaveCount(2);
          await shot("completion-conflict");
          await press("Close");
          await noChange(box(2));
          await expect(task).toBeDisabled();
          await expect(task).toBeChecked();
          await press("Compare with shared");
          await next("Open shared copy");
          await expect(task).toBeEnabled();
          await expect(task).not.toBeChecked();
          assert.deepEqual((await peer({ action: "open" })).nodes, original);
          assert(sent.slice(3).every((s) => s.action === "open"));
        } else {
          // Neither the paragraph nor the numbered legacy to-do is eligible.
          for (const field of [
            box(1),
            box(3),
            page.getByRole("textbox", { name: /Locked source 7/ }),
          ])
            await noChange(field);
          await expect(btn("Undo")).toBeDisabled();
          await box(2).focus();
          await menu("Outdent");
          await saved();
          await expect(task).toBeDisabled();
          await noChange(box(3));
          await press("Undo");
          await saved();
          await expect(task).toBeEnabled();
          await box(2).focus();
          await menu("Move bullet…");
          await press("Move to Home");
          await saved();
          await expect(task).toBeDisabled();
          await noChange(box(8));
          await press("Undo move");
          await saved();
          const draft = "North trail ||secret||",
            revised = "North trail at dusk",
            title = "Pack the compass";
          await box(2).fill(title);
          await clickTask();
          await expect(task).toBeChecked();
          await saved();
          await box(2).focus();
          await press("More");
          for (const name of ["Move bullet…", "Outdent"])
            await expect(btn(name)).toHaveCount(0);
          await press("Close");
          await box(1).focus();
          await menu("Quick add");
          await page.locator("#capture textarea").fill(draft);
          await press("Done");
          await expect(page.locator("#capture[open]")).toHaveCount(0);
          await expect(child).toHaveValue(draft);
          await child.focus();
          await expect(child).toBeFocused();
          await press("More");
          await expect(btn("Complete")).toBeVisible();
          await shot("completion-menu");
          await press("Complete");
          await expect(child).toHaveAccessibleDescription("Completed");
          await saved();
          await shot("completion-checked");
          await child.fill(revised);
          await box(2).press("ControlOrMeta+Enter");
          await expect(task).not.toBeChecked();
          await child.focus();
          await menu("Reopen");
          await expect(child).toHaveAccessibleDescription("");
          await saved();
          for (const dir of ["Undo", "Redo"]) {
            for (let i = 1; i <= 7; i++) {
              const step = dir === "Undo" ? 7 - i : i;
              await press(dir);
              await expect(task).toBeChecked({
                checked: step >= 2 && step < 6,
              });
              await expect(box(2)).toHaveValue(
                step ? title : node(original, "10").text,
              );
              if (step < 3) await expect(child).toHaveCount(0);
              else {
                await expect(child).toHaveValue(step >= 5 ? revised : draft);
                await expect(child).toHaveAccessibleDescription(
                  step >= 4 && step < 7 ? "Completed" : "",
                );
              }
              await saved();
            }
            if (dir === "Undo") await expect(notice).toBeHidden();
          }
          await expect(notice).toContainText(/completion/i);
          await press("Review sync");
          await dialog.locator(".moveSummary summary").click();
          const sequence = dialog.getByRole("listitem");
          await expect(sequence).toHaveCount(7);
          for (const [index, label] of [
            [1, "Complete " + title],
            [3, "Complete North trail [spoiler]"],
            [5, "Reopen " + title],
            [6, "Reopen " + revised],
          ]) {
            await expect(sequence.nth(index)).toHaveText(label);
            await expect(sequence.nth(index)).toHaveAccessibleName(label);
          }
          assert(!(await dialog.ariaSnapshot()).includes("secret"));
          await shot("completion-review");
          await press("Sync now");
          await expect(dialog).toContainText("Couldn’t confirm sync");
          const request = sent[1],
            { id, createdAt } = request.commands[2];
          assert.deepEqual(request.commands, [
            { kind: "text", id: "10", text: title },
            complete("10", true),
            { kind: "insert", id, parentId: "n_ab_12", text: draft, createdAt },
            complete(id, true),
            { kind: "text", id, text: revised },
            complete("10", false),
            complete(id, false),
          ]);
          const prefix = (await peer({ action: "open" })).nodes;
          assert.equal(node(prefix, "10").completed, true);
          assert.equal(node(prefix, id).completed, true);
          assert.equal(node(prefix, id).text, draft);
          assert.equal(node(prefix, id).isTask, false);
          await press("Close");
          await blocked();
          await press("Undo");
          await saved();
          await expect(child).toHaveAccessibleDescription("Completed");
          await press("Redo");
          await expect(page.locator("body")).toContainText(
            "can’t redo completion",
          );
          await relaunch();
          await blocked();
          await press("Review retry");
          await expect(side("This copy now")).toHaveAccessibleName(
            /North trail at dusk · Completed$/,
          );
          await expect(side("Version in retry")).toHaveAccessibleName(
            /North trail at dusk · Not completed$/,
          );
          await completionCards("This copy now", "Version in retry");
          await expect(dialog).toContainText(
            "Retry sends · may already have synced",
          );
          await expect(dialog).toContainText(/newer edits.*this copy.*Undo/i);
          await expect(
            dialog.getByRole("button", { name: /^Copy/ }),
          ).toHaveCount(0);
          await shot("completion-undo");
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          assert.equal(answers.at(-1).state, "ready");
          assert.equal(bodies[2], bodies[1]);
          await press("Close");
          await child.fill("Only here");
          await saved();
          await relaunch();
          await press("Review retry");
          await expect(side("Version in retry")).toHaveText(revised);
          await shot("completion-retry");
          await completionCards("This copy now", "Version in retry");
          await copyText(
            "This copy now",
            "Only here",
            "Copy text from this copy now",
          );
          await copyText(
            "Version in retry",
            revised,
            "Copy text from version in retry",
          );
          await press("Retry same version");
          await expect(side("Previous copy")).toHaveText("Only here");
          await expect(card("Previous copy")).toContainText(
            "Text and completion not sent",
          );
          await expect(btn("Add as new bullet…")).toBeVisible();
          await expect(btn("Show in shared copy…")).toBeVisible();
          await expect(dialog.locator("button.primary")).toHaveAccessibleName(
            "Add as new bullet…",
          );
          await expect(dialog).toContainText(
            /shared copy.*More → Complete.*Review sync/,
          );
          await shot("locate-and-add");
          assert.equal(bodies[3], bodies[1]);
          await press("Close");
          await blocked();
          await press("Compare copies");
          await next("Open shared copy");
          await expect(child).toHaveValue(revised);
          await press("Compare copies");
          await press("Show in shared copy");
          await expect(btn("Zoom in: " + revised)).toBeFocused();
          await expect(page.locator("#capture[open]")).toHaveCount(0);
          await expect(task).toBeEnabled();
          await expect(task).not.toBeChecked();
          await expect(child).toHaveAccessibleDescription("");
          const committed = (await peer({ action: "open" })).nodes;
          const expected = [
            ...original.map((n) => (n.id === "10" ? { ...n, text: title } : n)),
            {
              id,
              createdAt,
              updatedAt: createdAt,
              text: revised,
              parentId: "n_ab_12",
              prevSiblingId: "01",
              isTask: false,
              completed: false,
              collapsed: false,
              bookmarkedAt: null,
              locked: false,
              mirrorOf: null,
              origin: null,
              kind: null,
            },
          ];
          assert.deepEqual(byId(request.nodes), byId(expected));
          assert.deepEqual(
            byId(committed),
            byId(
              expected.map((n) =>
                [id, "10"].includes(n.id)
                  ? { ...n, updatedAt: node(committed, n.id).updatedAt }
                  : n,
              ),
            ),
          );
        }
        assert.deepEqual(errors, []);
        console.log(engine, journey, "passed");
        return;
      }
      if (journey === "salvage") {
        const original = "Pack the star chart",
          value = "  North trail 🧭\nMeet at sunset [[2026-01-15]]  ";
        const add = btn("Add as new bullet…", dialog),
          sheet = page.locator("#capture[open]"),
          draft = sheet.locator("textarea");
        await box(2).fill(original);
        await saved();
        await press("Review sync");
        loseReply = true;
        await press("Sync now");
        await expect(dialog).toContainText("No reply");
        await press("Close");
        await box(2).fill(value);
        await saved();
        await reload();
        await press("Review retry");
        await expect(side("This copy now")).toHaveText(value);
        await expect(add).toHaveCount(0);
        await press("Retry same version");
        await expect(side("Shared copy")).toHaveText(original);
        const baseline = await peer({ action: "open" });
        assert.deepEqual(sent[2], sent[1]);
        assert.equal(node(baseline.nodes, "10").text, original);
        await expect(add).toBeVisible();
        await expect(btn("Copy unsent text")).toBeVisible();
        await shot("salvage");
        await press("Add as new bullet…");
        await expect(btn("Switch and open Quick add")).toBeVisible();
        await shot("salvage-confirm");
        await page.keyboard.press("Escape");
        await expect(add).toBeVisible();
        assert.equal(page.url(), first);
        await press("Add as new bullet…");
        await next("Switch and open Quick add");
        await expect(draft).toHaveValue(value);
        await expect(sheet.locator("header")).toContainText(
          "Add to Field notes",
        );
        await shot("salvage-quick-add");
        await press("Cancel", sheet);
        await expect(sheet).toHaveCount(0);
        await expect(box(2)).toHaveValue(original);
        await expect(btn("Undo")).toBeDisabled();
        await press("Compare copies");
        await press("Add as new bullet…");
        await expect(draft).toHaveValue(value);
        await draft.fill("Already kept");
        await press("Keep draft");
        await press("Compare copies");
        await expect(side("Shared copy")).toHaveText(original);
        await expect(add).toHaveCount(0);
        await expect(btn("Copy unsent text")).toBeVisible();
        await shot("salvage-kept");
        await press("Close");
        await box(1).focus();
        await menu("Quick add");
        await expect(draft).toHaveValue("Already kept");
        await draft.fill("");
        await press("Close", sheet);
        await box(3).fill("Pending");
        await saved();
        await press("Compare copies");
        await expect(dialog).toContainText("pending edits");
        await expect(add).toHaveCount(0);
        await press("Close");
        await press("Undo");
        await saved();
        await press("Compare copies");
        await expect(add).toBeVisible();
        const other = await context.newPage();
        await other.goto(first);
        await other.locator("#labNotice").waitFor({ state: "attached" });
        await other.evaluate(() =>
          localStorage.setItem("dotflowy:pilot:scribble", "true"),
        );
        await expect(dialog).toHaveCount(0);
        await page.bringToFront();
        await press("Compare copies");
        await expect(dialog).toContainText("Scribble");
        await expect(add).toHaveCount(0);
        await press("Close");
        await other.evaluate(() =>
          localStorage.setItem("dotflowy:pilot:scribble", "false"),
        );
        await expect(page.locator("html")).not.toHaveClass(/scribble/);
        await press("Compare copies");
        await expect(add).toBeVisible();
        const edit = other.getByRole("textbox", { name: /^Edit source 2/ });
        await edit.fill("Changed in another tab");
        await other
          .locator("#localState[data-state=saved]")
          .waitFor({ state: "attached" });
        await press("Add as new bullet…");
        await expect(dialog.getByRole("alert")).toBeVisible();
        await expect(sheet).toHaveCount(0);
        await shot("salvage-stale");
        await press("Close");
        await press("Compare copies");
        await expect(side("Previous copy")).toHaveText(
          "Changed in another tab",
        );
        await expect(add).toHaveCount(0);
        await press("Close");
        await edit.fill(value);
        await other
          .locator("#localState[data-state=saved]")
          .waitFor({ state: "attached" });
        await press("Compare copies");
        await press("Add as new bullet…");
        await expect(draft).toHaveValue(value);
        await other.evaluate(() =>
          localStorage.setItem("dotflowy:pilot:scribble", "true"),
        );
        await expect(sheet).toHaveCount(0);
        await other.evaluate(() =>
          localStorage.setItem("dotflowy:pilot:scribble", "false"),
        );
        await expect(page.locator("html")).not.toHaveClass(/scribble/);
        await press("Compare copies");
        await press("Add as new bullet…");
        await expect(draft).toHaveValue(value);
        await edit.fill("Changed during Quick add");
        await other
          .locator("#localState[data-state=saved]")
          .waitFor({ state: "attached" });
        await press("Done", sheet);
        await expect(sheet).toContainText("Nothing added");
        await expect(draft).toHaveValue(value);
        await shot("salvage-refused");
        await press("Cancel", sheet);
        await expect(box(4)).toHaveCount(0);
        await edit.fill(value);
        await other
          .locator("#localState[data-state=saved]")
          .waitFor({ state: "attached" });
        await other.close();
        await box(3).focus();
        await press("Compare copies");
        await press("Add as new bullet…");
        await expect(draft).toHaveValue(value);
        // Done first verifies both heads asynchronously. The strip can still
        // say Saved for the prior revision until the insert actually starts.
        await press("Done", sheet);
        await expect(sheet).toHaveCount(0);
        await saved();
        await expect(notice).toContainText("Quick add pending");
        await expect(box(4)).toHaveValue(value);
        await expect(box(2)).toHaveValue(original);
        await reload();
        await expect(box(4)).toHaveValue(value);
        await shot("salvage-pending");
        assert.equal(sent.length, 3);
        assert.deepEqual(
          (await peer({ action: "open" })).nodes,
          baseline.nodes,
        );
        await press("Review sync");
        await next("Sync now");
        const [step] = sent[3].commands;
        assert.deepEqual(sent[3].commands, [
          {
            kind: "insert",
            parentId: "n_ab_12",
            id: step.id,
            createdAt: step.createdAt,
            text: value,
          },
        ]);
        const remote = await peer({ action: "open" }),
          added = node(remote.nodes, step.id);
        assert.equal(added.prevSiblingId, "01");
        assert.equal(added.parentId, "n_ab_12");
        assert.equal(added.text, value);
        assert.deepEqual(
          byId(remote.nodes.filter((n) => n.id !== step.id)),
          byId(baseline.nodes),
        );
        await expect(box(2)).toHaveValue(original);
        await expect(box(4)).toHaveValue(value);
        await shot("salvage-synced");
        await press("Compare copies");
        await expect(side("Previous copy").first()).toHaveText(value);
        await expect(add).toHaveCount(0);
        await page.goto(first);
        await saved();
        await expect(box(2)).toHaveValue(value);
        assert.equal(sent.length, 4);
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "guided salvage, kept draft, stale comparison, explicit add + sync passed",
        );
        return;
      }
      if (
        [
          "consecutive",
          "history",
          "insert",
          "collision",
          "stale",
          "frozen",
        ].includes(journey)
      ) {
        const original = answers[0].nodes,
          parentId = "n_ab_12";
        const before = "Field notes at dusk 🌙",
          value = "  North trail 🧭\nMeet at sunset  ",
          after = "North trail 🧭 · 7 pm";
        const sheet = page.locator("#capture[open]"),
          draft = sheet.locator("textarea");
        const capture = async () => {
          await box(1).focus();
          await menu("Quick add");
          await expect(draft).toBeVisible();
          await expect(sheet.locator("header")).toContainText(
            "Add to Field notes",
          );
          await expect(sheet.locator("header button")).toHaveCount(1);
          await expect(btn("Choose destination")).toHaveCount(0);
        };
        const child = ({ id, createdAt, text }) => ({
          id,
          parentId,
          prevSiblingId: "01",
          text,
          isTask: false,
          completed: false,
          collapsed: false,
          bookmarkedAt: null,
          locked: false,
          mirrorOf: null,
          createdAt,
          updatedAt: createdAt,
          origin: null,
          kind: null,
        });
        const restricted = async (canAdd = false) => {
          await box(1).focus();
          await press("More");
          await expect(btn("Quick add")).toHaveCount(canAdd ? 1 : 0);
          for (const name of ["Outdent", "Move bullet…"])
            await expect(btn(name)).toHaveCount(0);
          await press("Close");
        };
        if (journey === "consecutive") {
          const nested = "Camp",
            sibling = "South trail",
            deep = "Rations",
            final = "Camp at dusk";
          const addUnder = async (index, text) => {
            await box(index).focus();
            await menu("Quick add");
            await draft.fill(text);
            await press("Done");
            await expect(sheet).toHaveCount(0);
            await saved();
          };
          const history = async (action) => {
            await press(action);
            await saved();
          };
          // Observe the actual sealed revisions to compare original capture IDs
          // with Redo, the reloaded request and the second login's Worker tree.
          await page.evaluate(() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (record, key) {
              if (this.name === "books" && key?.[1] === "current")
                window.steps = structuredClone(record.journal.steps);
              return put.apply(this, arguments);
            };
          });
          await box(1).fill(before);
          await capture();
          await draft.fill(value);
          await press("Save & add another");
          await expect(draft).toHaveValue("");
          await expect(draft).toBeFocused();
          await draft.fill(value);
          await press("Done");
          await expect(sheet).toHaveCount(0);
          await saved();
          await restricted(true);
          await expect(box(4)).toHaveValue(value);
          await expect(box(5)).toHaveValue(value);
          await box(4).fill(after);
          await addUnder(4, nested);
          await box(6).fill(sibling);
          await addUnder(4, "Tent");
          await addUnder(5, deep);
          await box(5).fill(final);
          await box(4).fill("North trail final");
          await saved();
          const initial = await page.evaluate(() => window.steps);
          const adds = initial.filter((s) => s.kind === "insert"),
            [a, b, c, d, e] = adds;
          assert.equal(new Set(adds.map((s) => s.id)).size, 5);
          for (const { id, createdAt } of adds) {
            assert.match(
              id,
              /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
            );
            assert(Number.isSafeInteger(createdAt) && createdAt > 0);
          }
          const add = ({ id, createdAt }, parentId, text) => ({
            kind: "insert",
            id,
            createdAt,
            parentId,
            text,
          });
          const edit = (id, text) => ({ kind: "text", id, text });
          const expected = [
            edit(parentId, before),
            add(a, parentId, value),
            add(b, parentId, value),
            edit(a.id, after),
            add(c, a.id, nested),
            edit(b.id, sibling),
            add(d, a.id, "Tent"),
            add(e, c.id, deep),
            edit(c.id, final),
            edit(a.id, "North trail final"),
          ];
          for (let i = 0; i < expected.length; i++) await history("Undo");
          await expect(box(1)).toHaveValue(node(original, parentId).text);
          await expect(box(4)).toHaveCount(0);
          for (let i = 0; i < expected.length; i++) await history("Redo");
          assert.deepEqual(await page.evaluate(() => window.steps), initial);
          await reload();
          for (const [i, text] of [
            "North trail final",
            final,
            deep,
            "Tent",
            sibling,
          ].entries())
            await expect(box(4 + i)).toHaveValue(text);
          await press("Review sync");
          await dialog.locator(".moveSummary summary").click();
          const list = dialog.locator(".moveSummary li");
          await expect(list).toHaveCount(expected.length);
          for (const [i, text, parent] of [
            [1, value, before],
            [2, value, before],
            [4, nested, after],
            [6, "Tent", after],
            [7, deep, nested],
          ])
            await expect(list.nth(i)).toHaveText(
              `Add ${text} to the end of ${parent}`,
            );
          await press("Sync now");
          await expect(dialog).toContainText("Couldn’t confirm sync");
          const request = sent.at(-1);
          assert.deepEqual(request.commands, expected);
          const prefix = (await peer({ action: "open" })).nodes;
          assert.equal(prefix.length, original.length + 3);
          assert.equal(node(prefix, c.id).parentId, a.id);
          assert.equal(node(prefix, b.id).text, value);
          assert(!node(prefix, d.id));
          await press("Close");
          await restricted();
          await press("Review retry");
          loseReply = true;
          await press("Retry same version");
          await expect(dialog).toContainText("No reply");
          assert.equal(answers.at(-1).state, "ready");
          assert.deepEqual(sent.at(-1), request);
          const committed = (await peer({ action: "open" })).nodes;
          const rows = [
            ...original.map((n) =>
              n.id === parentId ? { ...n, text: before } : n,
            ),
            { ...child(a), text: "North trail final" },
            { ...child(b), prevSiblingId: a.id, text: sibling },
            { ...child(c), parentId: a.id, prevSiblingId: null, text: final },
            { ...child(d), parentId: a.id, prevSiblingId: c.id },
            { ...child(e), parentId: c.id, prevSiblingId: null },
          ];
          assert.deepEqual(byId(request.nodes), byId(rows));
          assert.deepEqual(
            byId(committed),
            byId(
              rows.map((n) =>
                [parentId, a.id, b.id, c.id].includes(n.id)
                  ? { ...n, updatedAt: node(committed, n.id).updatedAt }
                  : n,
              ),
            ),
          );
          await press("Close");
          await box(6).fill("Only in this tab");
          await saved();
          await reload();
          await press("Review retry");
          await expect(side("Version in retry")).toHaveText(deep);
          await press("Retry same version");
          await expect(side("Previous copy")).toHaveText("Only in this tab");
          assert.deepEqual(sent.at(-1), request);
          await next("Open shared copy");
          await expect(box(6)).toHaveValue(deep);
          assert.deepEqual((await peer({ action: "open" })).nodes, committed);
        } else if (journey === "history") {
          await box(1).fill(before);
          await saved();
          await capture();
          await draft.fill("Discard this capture");
          await press("Done");
          await saved();
          await expect(box(4)).toHaveValue("Discard this capture");
          const old = await box(4).elementHandle(),
            oldUndo = await btn("Undo capture").elementHandle();
          await press("Undo capture");
          await saved();
          await capture();
          await draft.fill(value);
          await press("Done");
          await saved();
          await old.evaluate((el) => {
            el.value = "Delayed input";
            el.dispatchEvent(new InputEvent("input", { bubbles: true }));
          });
          await oldUndo.evaluate((el) => el.click());
          await expect(box(4)).toHaveValue(value);
          await expect(btn("Redo")).toBeDisabled();
          // More than 64 caret hints, but a single coalesced Blood typing run.
          const run = "0123456789".repeat(7);
          await box(4).focus();
          await box(4).evaluate((el) =>
            el.setSelectionRange(el.value.length, el.value.length),
          );
          await box(4).pressSequentially(run);
          await saved();
          await expect(box(4)).toHaveValue(value + run);
          await press("Undo");
          await saved();
          await expect(box(4)).toHaveValue(value);
          await press("Undo");
          await saved();
          await expect(box(4)).toHaveCount(0);
          await press("Undo");
          await saved();
          await expect(box(1)).toHaveValue(node(original, parentId).text);
          await press("Redo");
          await saved();
          await expect(box(1)).toHaveValue(before);
          await press("Redo");
          await expect(box(4)).toHaveValue(value);
          await saved();
          await press("Redo");
          await saved();
          await expect(box(4)).toHaveValue(value + run);
          const fresh = await context.newPage();
          await page.close();
          await fresh.goto(first);
          await expect(
            fresh.getByRole("textbox", { name: /Edit source 4/ }),
          ).toHaveValue(value + run);
          await press("Review sync", fresh);
          await press("Sync now", fresh);
          await fresh.waitForURL(
            (url) => url.href !== first && url.searchParams.has("copy"),
          );
          const request = sent.at(-1),
            step = request.commands[1];
          assert.equal(step.kind, "insert");
          assert.equal(step.text, value);
          assert.equal(step.parentId, parentId);
          assert.deepEqual(request.commands, [
            { kind: "text", id: parentId, text: before },
            step,
            { kind: "text", id: step.id, text: value + run },
          ]);
          const expected = [
            ...original.map((n) =>
              n.id === parentId ? { ...n, text: before } : n,
            ),
            { ...child(step), text: value + run },
          ];
          assert.deepEqual(byId(request.nodes), byId(expected));
          assert.deepEqual(
            (await peer({ action: "open" })).nodes,
            answers.at(-1).nodes,
          );
        } else if (journey === "insert") {
          await box(1).fill(before);
          await saved();
          await capture();
          await draft.fill(" ");
          await expect(btn("Done")).toBeDisabled();
          await draft.fill("🌙".repeat(8193));
          await expect(btn("Done")).toBeDisabled();
          await draft.fill(value);
          await press("Keep draft");
          await reload();
          await press("Review sync");
          await expect(side("Quick add draft")).toHaveText(value);
          await expect(btn("Sync now")).toHaveCount(0);
          await shot("draft-guard");
          await copyText(
            "Quick add draft",
            value,
            "Copy text from quick add draft",
          );
          await press("Continue without draft");
          await expect(side("Pending text")).toHaveText(before);
          await page.keyboard.press("Escape");
          assert.equal(page.url(), first);
          assert.equal(sent.length, 1);
          await capture();
          await expect(draft).toHaveValue(value);
          await shot("draft");
          await page.evaluate(() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (record, key) {
              const result = put.apply(this, arguments);
              if (
                this.name === "books" &&
                key?.[1] === "current" &&
                record.journal?.steps.some((c) => c.kind === "insert")
              ) {
                window.aborted = record.journal.steps.at(-1);
                IDBObjectStore.prototype.put = put;
                this.transaction.abort();
              }
              return result;
            };
          });
          await press("Done");
          await expect(sheet).toContainText("Not saved");
          await expect(draft).toHaveValue(value);
          assert(await draft.evaluate((el) => el.readOnly));
          const inserted = await page.evaluate(() => window.aborted);
          const { id, createdAt } = inserted;
          assert.match(
            id,
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          );
          assert(Number.isSafeInteger(createdAt) && createdAt > 0);
          assert.deepEqual(inserted, {
            kind: "insert",
            id,
            parentId,
            createdAt,
            text: value,
          });
          await shot("failed-save");
          await press("Retry save");
          await saved();
          await expect(sheet).toHaveCount(0);
          assert.equal(
            await page.evaluate(() =>
              Object.keys(sessionStorage).some((k) => k.includes("labDraft:")),
            ),
            false,
          );
          await expect(box(4)).toHaveValue(value);
          await expect(notice).toContainText("Quick add pending");
          await restricted(true);
          await box(4).fill(after);
          await saved();
          await press("Undo");
          await saved();
          await expect(box(4)).toHaveValue(value);
          await press("Undo");
          await saved();
          await expect(box(4)).toHaveCount(0);
          await expect(notice).toContainText("Text pending");
          await press("Redo");
          await expect(box(4)).toHaveValue(value);
          await saved();
          await press("Redo");
          await saved();
          await expect(box(4)).toHaveValue(after);
          await reload();
          await expect(box(4)).toHaveValue(after);
          await expect(btn("Undo")).toBeDisabled();
          await shot("pending-child");
          await press("Review sync");
          await dialog.locator("summary").click();
          const addChild = `Add ${value} to the end of ${before}`;
          await sequence("Field notes 🌙", before, addChild, after, value);
          await dialog.locator("li").last().scrollIntoViewIfNeeded();
          await shot("review-child");
          const privacy = await context.newPage();
          await privacy.goto(first);
          await privacy.evaluate(() =>
            localStorage.setItem("dotflowy:pilot:scribble", "true"),
          );
          await expect(dialog).toHaveCount(0);
          await page.bringToFront();
          await press("Review sync");
          await expect(dialog).toContainText("Scribble");
          assert.doesNotMatch(
            await dialog.ariaSnapshot(),
            /North trail|Field notes/,
          );
          await shot("hidden-review");
          await press("Close");
          await privacy.evaluate(() =>
            localStorage.setItem("dotflowy:pilot:scribble", "false"),
          );
          await privacy.close();
          await expect(page.locator("html")).not.toHaveClass(/scribble/);
          await press("Review sync");
          loseReply = true;
          await press("Sync now");
          await expect(dialog).toContainText("No reply");
          const request = sent.at(-1);
          assert.equal(
            answers.at(-1).state,
            "ready",
            JSON.stringify(answers.at(-1)),
          );
          assert.deepEqual(request.commands, [
            { kind: "text", id: parentId, text: before },
            inserted,
            { kind: "text", id, text: after },
          ]);
          const expected = [
            ...original.map((n) =>
              n.id === parentId ? { ...n, text: before } : n,
            ),
            { ...child(inserted), text: after },
          ];
          assert.deepEqual(byId(request.nodes), byId(expected));
          const committed = await peer({ action: "open" });
          assert.deepEqual(
            byId(committed.nodes),
            byId(
              expected.map((n) =>
                [id, parentId].includes(n.id)
                  ? { ...n, updatedAt: node(committed.nodes, n.id).updatedAt }
                  : n,
              ),
            ),
          );
          await press("Close");
          await restricted();
          await box(4).fill("Later local wording");
          await saved();
          await reload();
          await press("Review retry");
          await expect(side("This copy now")).toHaveText("Later local wording");
          await expect(side("Version in retry")).toHaveText(after);
          await shot("retry-child");
          await dialog.locator("summary").click();
          await sequence("Field notes 🌙", before, addChild, after, value);
          await dialog.locator("li").last().scrollIntoViewIfNeeded();
          await shot("retry-steps");
          await press("Retry same version");
          await expect(side("Previous copy")).toHaveText("Later local wording");
          await expect(side("Shared copy")).toHaveText(after);
          await expect(dialog).toContainText("Text not sent");
          await expect(dialog).toContainText("Only the shared copy can sync");
          await shot("local-comparison");
          assert.deepEqual(sent.at(-1), request);
          await next("Open shared copy");
          await reload();
          await expect(box(4)).toHaveValue(after);
          await press("Compare copies");
          await expect(dialog).toContainText("Only the shared copy can sync");
          await shot("linked-comparison");
          await press("Close");
          await box(4).fill("Unsent linked draft");
          await saved();
          await press("Compare copies");
          await press("Open previous copy");
          await expect(btn("Switch copies")).toBeVisible();
          await shot("switch-guard");
          await page.keyboard.press("Escape");
          await expect(side("Shared copy")).toHaveText("Unsent linked draft");
          await press("Close");
          await press("Undo");
          await saved();
          await expect(box(4)).toHaveValue(after);
          await press("Compare copies");
          await next("Open previous copy");
          assert.equal(page.url(), first);
          await box(4).fill("Keep in the local copy");
          await saved();
          await press("Compare copies");
          await press("Open shared copy");
          await expect(btn("Switch copies")).toBeVisible();
          await shot("local-guard");
          await next("Switch copies");
          await expect(box(4)).toHaveValue(after);
          await press("Compare copies");
          await expect(side("Previous copy")).toHaveText(
            "Keep in the local copy",
          );
          assert.equal(sent.length, 3);
          assert.deepEqual(
            (await peer({ action: "open" })).nodes,
            committed.nodes,
          );
          const count = sent.length;
          await page.goto(origin + "/?pilot&local&expedition");
          if (touch) await menu("Quick add");
          else await press("Quick add");
          await expect(btn("Choose destination")).toContainText("Today");
          await expect(btn("Save & add another")).toBeVisible();
          await draft.fill("Ordinary daily control");
          await press("Done");
          await expect(sheet).toHaveCount(0);
          await expect(page.locator("#snapshotMoved")).toContainText(
            "Added to",
          );
          await press("Go there");
          await expect(
            page.locator('[data-value="Ordinary daily control"]'),
          ).toBeVisible();
          assert.equal(sent.length, count);
        } else {
          await capture();
          await draft.fill(value);
          await press("Done");
          await saved();
          await expect(box(4)).toHaveValue(value);
          if (journey === "collision") {
            await box(4).fill(after);
            await saved();
            await reload();
            await box(4).focus();
            await menu("Quick add");
            await draft.fill("Nested after reload");
            await press("Done");
            await saved();
            await expect(box(5)).toHaveValue("Nested after reload");
            const base = await peer({ action: "open" });
            const addition = {
              kind: "insert",
              parentId,
              id: crypto.randomUUID(),
              createdAt: Date.now(),
              text: "Peer at the same tail",
            };
            const rows = [...original, child(addition)];
            const committed = await peer({
              action: "sync",
              base: base.base,
              nodes: rows,
              commands: [addition],
            });
            assert.deepEqual(byId(committed.nodes), byId(rows));
            await press("Review sync");
            await press("Sync now");
            await expect(btn("Open shared copy")).toBeVisible();
            assert.equal(answers.at(-2).code, "reopen");
            await expect(
              dialog.getByText("Added here", { exact: true }),
            ).toHaveCount(2);
            await expect(dialog).not.toContainText("Moved here");
            await expect(side("This copy")).toHaveText([
              after,
              "Nested after reload",
            ]);
            await dialog.getByText(/Other differences/).click();
            await expect(dialog).toContainText(addition.text);
            await shot("collision");
            await next("Open shared copy");
            await expect(box(4)).toHaveValue(addition.text);
            await page.goto(first);
            await saved();
            await expect(box(4)).toHaveValue(after);
            await restricted();
            assert.deepEqual(
              (await peer({ action: "open" })).nodes,
              committed.nodes,
            );
          } else if (journey === "frozen") {
            await press("Review sync");
            loseReply = true;
            await press("Sync now");
            await expect(dialog).toContainText("No reply");
            const request = sent.at(-1),
              expected = [...original, child(request.commands[0])];
            assert.deepEqual(
              byId((await peer({ action: "open" })).nodes),
              byId(expected),
            );
            await press("Close");
            await press("Undo");
            await saved();
            await expect(box(4)).toHaveCount(0);
            await press("Redo");
            await expect(page.locator("body")).toContainText(
              "can’t redo Quick add",
            );
            await expect(box(4)).toHaveCount(0);
            await restricted();
            await reload();
            await press("Review retry");
            await expect(side("This copy now")).toHaveText(
              "Not in this version",
            );
            await expect(dialog).not.toContainText("Only on this device");
            await expect(dialog).toContainText(
              "Retry includes this Quick add even though you undid it here",
            );
            await expect(side("Version in retry")).toHaveText(value);
            await shot("retry-undone-add");
            await press("Retry same version");
            await expect(side("Previous copy")).toHaveText(
              "Not in this version",
            );
            await expect(side("Shared copy")).toHaveText(value);
            assert.deepEqual(sent.at(-1), request);
            await next("Open shared copy");
            await expect(box(4)).toHaveValue(value);
            assert.deepEqual(
              byId((await peer({ action: "open" })).nodes),
              byId(expected),
            );
          } else {
            await press("Undo capture");
            await saved();
            await expect(box(4)).toHaveCount(0);
            const tab = await context.newPage();
            await tab.goto(first);
            await tab
              .getByRole("textbox", { name: /Edit source 2/ })
              .fill("New tab");
            await tab
              .locator("#localState[data-state=saved]")
              .waitFor({ state: "attached" });
            await press("Redo");
            await expect(page.locator("body")).toContainText(
              "Check the saved copy before redoing Quick add",
            );
            await expect(box(4)).toHaveCount(0);
            await capture();
            await draft.fill("Stale draft");
            await press("Done");
            await expect(sheet).toContainText("Couldn’t verify");
            await expect(draft).toHaveValue("Stale draft");
            await press("Keep draft");
            await tab.close();
            await reload();
            await expect(box(2)).toHaveValue("New tab");
            await capture();
            await expect(draft).toHaveValue("Stale draft");
            assert.equal(sent.length, 1);
            assert.deepEqual((await peer({ action: "open" })).nodes, original);
          }
        }
        assert.deepEqual(errors, []);
        console.log(engine, journey, "passed");
        return;
      }
      if (journey === "ordered") {
        const original = answers[0].nodes;
        for (const field of [
          box(1),
          page.getByRole("textbox", { name: /source 8/ }),
        ]) {
          await field.focus();
          await press("More");
          await expect(btn("Outdent")).toHaveCount(0);
          await press("Close");
        }
        // Linked Tab nests Check the weather under Pack the telescope, keeps
        // the selection, and reserves the next Tab for a pending move.
        const edge = (n) =>
          box(n).evaluate((el) => el.getBoundingClientRect().left);
        const pack = await edge(2);
        const level = await edge(3);
        await box(3).focus();
        await box(3).evaluate((el) => el.setSelectionRange(4, 7));
        await box(3).press("Tab");
        await saved();
        await expect(box(3)).toBeFocused();
        assert.deepEqual(
          await box(3).evaluate((el) => [el.selectionStart, el.selectionEnd]),
          [4, 7],
        );
        await expect.poll(() => edge(3)).toBeGreaterThan(pack);
        await expect(notice).toContainText("Move pending");
        await box(3).press("Tab");
        await expect(box(3)).toBeFocused();
        await expect(page.locator("#status")).toContainText(
          "Sync before another move. Press Esc then Tab to move focus.",
        );
        await expect(notice).toContainText("Move pending");
        await box(3).press("Escape");
        await box(3).press("Tab");
        await expect(box(3)).not.toBeFocused();
        await press("Undo");
        await saved();
        await expect(notice).toBeHidden();
        assert.equal(await edge(3), level);
        await press("Redo");
        await expect.poll(() => edge(3)).toBeGreaterThan(pack);
        await saved();
        await expect(notice).toContainText("Move pending");
        await press("Undo");
        await saved();
        await expect(notice).toBeHidden();
        assert.equal(await edge(3), level);
        const before = "Weather check 🌙",
          after = "Weather check 🌙 at dawn";
        await box(3).fill(before);
        await saved();
        await box(3).press("Escape");
        await box(3).press("Shift+Tab");
        await expect(box(3)).not.toBeFocused();
        await box(3).focus();
        await box(3).evaluate((el) => el.setSelectionRange(4, 7));
        await box(3).press("Shift+Tab");
        await saved();
        await expect(notice).toContainText("Outdent pending");
        await expect(box(3)).toBeFocused();
        assert.deepEqual(
          await box(3).evaluate((el) => [el.selectionStart, el.selectionEnd]),
          [4, 7],
        );
        await box(3).fill(after);
        await saved();
        await press("Undo");
        await saved();
        await expect(box(3)).toHaveValue(before);
        await press("Undo");
        await saved();
        await expect(notice).toContainText("Text pending");
        await press("Redo");
        await saved();
        await expect(notice).toContainText("Outdent pending");
        await press("Redo");
        await saved();
        await expect(box(3)).toHaveValue(after);
        await shot("pending");
        await box(2).focus();
        await press("More");
        await expect(btn("Move bullet…")).toHaveCount(0);
        await expect(btn("Outdent")).toHaveCount(0);
        await expect(btn("Quick add")).toHaveCount(0);
        await press("Close");
        await press("Review sync");
        await expect(dialog).toContainText(/after Field notes/i);
        const outdent = "Outdent Weather check 🌙 after Field notes 🌙";
        await dialog.locator("summary").click();
        await sequence(
          "Check the weather on [[2026-01-15]]",
          before,
          outdent,
          after,
        );
        await shot("review");
        loseReply = true;
        await press("Sync now");
        await expect(dialog).toContainText("No reply");
        await expect(
          dialog.locator("h2 + section > :first-child"),
        ).toContainText(partial);
        await shot("dropped");
        assert.equal(
          answers.at(-1).state,
          "ready",
          JSON.stringify(answers.at(-1)),
        );
        const request = sent.at(-1);
        assert.deepEqual(request.commands, [
          { kind: "text", id: "01", text: before },
          { kind: "outdent", id: "01" },
          { kind: "text", id: "01", text: after },
        ]);
        const committed = await peer({ action: "open" });
        const expected = original.map((n) =>
          n.id === "01"
            ? { ...n, parentId: null, prevSiblingId: "n_ab_12", text: after }
            : n.id === "alias"
              ? { ...n, prevSiblingId: "01" }
              : n,
        );
        assert.deepEqual(byId(request.nodes), byId(expected));
        assert.deepEqual(
          byId(committed.nodes),
          byId(
            expected.map((n) =>
              n.id === "01"
                ? { ...n, updatedAt: node(committed.nodes, "01").updatedAt }
                : n,
            ),
          ),
        );
        await press("Close");
        await press("Undo");
        await saved();
        await press("Undo");
        await saved();
        // With no matching journal prefix, only the second rename has a known predecessor.
        await press("Undo");
        await saved();
        await press("Review retry");
        await dialog.locator("summary").click();
        await expect(dialog.locator(".moveSummary dt")).toHaveText([
          "After",
          "Before",
          "After",
        ]);
        await expect(dialog.locator(".moveSummary dd")).toHaveText([
          before,
          before,
          after,
        ]);
        await press("Cancel");
        await press("Redo");
        await saved();
        await reload();
        await expect(box(3)).toHaveValue(before);
        await press("Review retry");
        await expect(dialog).toContainText(
          "Retry sends · may already have synced",
        );
        await expect(dialog.locator("details")).toHaveCount(1);
        await expect(dialog.locator("details[open]")).toHaveCount(0);
        await expect(side("This copy now")).toHaveText(before);
        await expect(side("Version in retry")).toHaveText(after);
        await shot("retry");
        await dialog.locator("summary").click();
        await expect(dialog.locator("details")).toContainText(
          /after Field notes/i,
        );
        await sequence(
          "Check the weather on [[2026-01-15]]",
          before,
          outdent,
          after,
        );
        await press("Retry same version");
        await expect(side("Shared copy")).toHaveText(after);
        assert.deepEqual(sent.at(-1), request);
        await expect(side("Previous copy")).toHaveText(before);
        await expect(dialog).toContainText("Text and location not sent");
        // The linked bullet is followed by a mirror. A picker move back is
        // not a supported inverse, even though this was the last child.
        await expect(dialog).not.toContainText("More → Move bullet");
        await next("Open shared copy");
        await reload();
        await expect(box(3)).toHaveValue(after);
        assert.deepEqual(
          (await peer({ action: "open" })).nodes,
          committed.nodes,
        );
        // After the outdent, Check the weather sits before the mirror alias.
        // The shared planner refuses indenting it under Field notes.
        await box(3).focus();
        await press("More");
        await expect(btn("Indent")).toHaveCount(0);
        await expect(btn("Outdent")).toHaveCount(0);
        await press("Close");
        await box(3).focus();
        await box(3).evaluate((el) => el.setSelectionRange(2, 5));
        await box(3).press("Tab");
        await expect(box(3)).not.toBeFocused();
        await expect(notice).not.toContainText(/pending/i);
        await box(3).focus();
        await expect(box(3)).toHaveValue(after);
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "Shift+Tab selection, linked Tab indent, exact 01, text/outdent/text, Undo/Redo, reload, lost reply and identical retry passed",
        );
        return;
      }
      if (journey === "displaced") {
        // A stale splice cannot release its dependent suffix, even when
        // the only intervening edit was text on a positional follower.
        const initial = await peer({ action: "open" });
        const back = await peer({
          action: "sync",
          base: initial.base,
          nodes: initial.nodes.map((n) =>
            n.id === "01" ? { ...n, text: "Weather check 🌙" } : n,
          ),
        });
        await box(2).focus();
        await menu("Outdent");
        await saved();
        await box(3).fill("Local meeting point");
        await saved();
        await press("Review sync");
        await press("Sync now");
        await expect(btn("Open shared copy")).toBeVisible();
        await expect(side("This copy")).toHaveText("Local meeting point");
        await expect(dialog).not.toContainText(/unsent|not sent/i);
        await dialog.getByText(/Other differences/).click();
        await expect(side("Shared copy")).toHaveText([
          /Pack the telescope/,
          "Weather check 🌙",
        ]);
        const names = await dialog
          .locator("[role=region],header button")
          .evaluateAll((list) => list.map((el) => el.ariaLabel));
        assert.equal(names.length, 8);
        assert.equal(new Set(names).size, names.length);
        assert.equal(answers.at(-2).code, "reopen");
        assert.deepEqual((await peer({ action: "open" })).nodes, back.nodes);
        await next("Open shared copy");
        await press("Dismiss", notice);
        await box(2).focus();
        await press("More");
        await expect(btn("Outdent")).toBeVisible();
        await shot("menu");
        await press("Outdent");
        await saved();
        await expect(box(3)).toHaveValue(/Pack the telescope/);
        await press("Undo");
        await saved();
        await expect(box(2)).toHaveValue(/Pack the telescope/);
        await expect(notice).toBeHidden();
        await press("Redo");
        await saved();
        await reload();
        await expect(box(3)).toHaveValue(/Pack the telescope/);
        await press("Review sync");
        loseReply = true;
        await press("Sync now");
        await expect(dialog).toContainText("No reply");
        const lift = sent.at(-1),
          moved = await peer({ action: "open" });
        assert.deepEqual(lift.commands, [{ kind: "outdent", id: "10" }]);
        const splice = back.nodes.map((n) =>
          n.id === "10"
            ? { ...n, parentId: null, prevSiblingId: "n_ab_12" }
            : n.id === "01"
              ? { ...n, prevSiblingId: null }
              : n.id === "alias"
                ? { ...n, prevSiblingId: "10" }
                : n,
        );
        assert.deepEqual(byId(lift.nodes), byId(splice));
        assert.deepEqual(byId(moved.nodes), byId(splice));
        await press("Close");
        await box(3).fill("Later draft · Pack the telescope");
        await saved();
        await reload();
        // Only the predecessor changed for 10. Checking the parent alone
        // would falsely report that our promised location still matched.
        const displaced = await peer({
          action: "sync",
          base: moved.base,
          commands: [{ kind: "outdent", id: "01" }],
          nodes: moved.nodes.map((n) =>
            n.id === "01"
              ? { ...n, parentId: null, prevSiblingId: "n_ab_12" }
              : n.id === "10"
                ? { ...n, prevSiblingId: "01" }
                : n,
          ),
        });
        const local = page.url();
        await press("Review retry");
        await expect(side("This copy now")).toHaveText(/Later draft/);
        await shot("draft-retry");
        await press("Retry same version");
        await expect(btn("Open shared copy")).toBeVisible();
        assert.equal(page.url(), local);
        assert.deepEqual(sent.at(-2), lift);
        assert.equal(answers.at(-2).code, "reopen");
        await expect(dialog.getByRole("alert")).toContainText(partial);
        await expect(side("This copy")).toHaveText(
          "Later draft · Pack the telescope",
        );
        await expect(card("This copy")).toContainText("Edited here");
        await expect(dialog).not.toContainText(/unsent|not sent/i);
        await expect(dialog.locator("details:not([open]) summary")).toHaveText(
          "Other differences (1)",
        );
        await expect(
          dialog
            .locator(".pair")
            .filter({ hasText: "Pack the telescope" })
            .locator(".place"),
        ).toHaveText([/after Field notes/i, /after Weather check/i]);
        await expect(btn("Keep mine")).toHaveCount(0);
        await shot("displaced");
        const copyLocal = btn("Copy text from this copy", dialog);
        await expect(copyLocal).toHaveAccessibleName(/Later draft/);
        await expect(copyLocal).toBeInViewport({ ratio: 1 });
        if (touch) assert((await copyLocal.boundingBox()).height >= 44);
        await copyText(
          "This copy",
          "Later draft · Pack the telescope",
          "Copy text from this copy",
        );
        await separateNote();
        await dialog.getByText(/Other differences/).click();
        await expect(side("This copy")).toHaveText([
          /Later draft/,
          "Weather check 🌙",
        ]);
        await shot("other");
        await press("Close");
        await box(3).fill("Later draft · ||private text||");
        await saved();
        await press("Compare with shared", notice);
        await expect(side("This copy")).toHaveText("Later draft · [spoiler]");
        assert.doesNotMatch(await dialog.ariaSnapshot(), /private text/);
        await copyText(
          "This copy",
          "Later draft · [spoiler]",
          "Copy visible text from this copy",
        );
        await press("Close");
        await press("Undo");
        await saved();
        await press("Compare with shared", notice);
        await expect(side("This copy")).toHaveText(/Later draft/);
        await press("Close");
        await reload();
        await menuCheck();
        const stop = sent.length;
        await press("Compare with shared", notice);
        await next("Open shared copy");
        await reload();
        await press("Compare copies");
        await expect(dialog).toContainText(/after Weather check/i);
        await expect(side("Previous copy")).toHaveText(
          "Later draft · Pack the telescope",
        );
        await expect(dialog).not.toContainText(/unsent|not sent/i);
        await next("Open previous copy");
        assert.equal(page.url(), local);
        await expect(notice).toContainText("Local only");
        await expect(box(3)).toHaveValue("Later draft · Pack the telescope");
        assert.deepEqual(sent.slice(stop), [
          { client: "web", action: "open" },
          { client: "web", action: "open" },
        ]);
        assert.deepEqual(
          (await peer({ action: "open" })).nodes,
          displaced.nodes,
        );
        assert.deepEqual(errors, []);
        console.log(
          engine,
          "menu exact 10, stale suffix blocked, peer took position after commit, no replay or lost local copy passed",
        );
        return;
      }
      await box(2).fill("Take the compass");
      await saved();
      await expect(notice).toContainText("Text pending");
      await expect(box(2)).toBeFocused();
      assert.equal(await box(2).evaluate((el) => el.selectionStart), 16);
      await press("Undo");
      await saved();
      await expect(notice).toBeHidden();
      await press("Redo");
      await saved();
      await expect(notice).toContainText("Text pending");
      await box(2).focus();
      await press("More");
      for (const label of [
        "Add below",
        "Delete…",
        "Indent",
        "Bookmark",
        "Add child",
      ])
        await expect(btn(label)).toHaveCount(0);
      await expect(btn("Mirror to…")).toBeVisible();
      await expect(btn("Outdent")).toBeVisible();
      await press("Move bullet…");
      await expect(btn("Move to Home")).toBeVisible();
      await expect(page.locator("#destinationChoices button")).toHaveCount(2);
      await shot("picker");
      await press("Move to Home");
      await saved();
      await expect(box(8)).toHaveValue("Take the compass");
      await expect(notice).toContainText("Move pending");
      await press("Undo move");
      await saved();
      await expect(box(2)).toHaveValue("Take the compass");
      await expect(notice).toContainText("Text pending");
      await shot("undo-move");
      await press("Redo");
      await saved();
      await expect(notice).toContainText("Move pending");
      await press("Undo");
      await saved();
      await reload();
      await expect(notice).toContainText("Text pending");
      await press("Review sync");
      await expect(dialog).toContainText("Take the compass");
      await next("Sync now");
      assert.equal(sent.length, 2);
      assert(!("commands" in sent.at(-1)));
      assert.equal(node(sent.at(-1).nodes, "10").parentId, "n_ab_12");
      assert.equal(node(sent.at(-1).nodes, "10").text, "Take the compass");
      console.log(
        engine,
        "physical source guards, Undo/Redo, relaunch, text-only sync passed",
      );

      const working = page.url(),
        before = "Pack the star chart 🌙",
        after = "Meet at the summit";
      await box(2).fill(before);
      await saved();
      await reload();
      await box(2).focus();
      await menu("Move bullet…");
      await page.locator("#destinationChoices button").last().click();
      await saved();
      await expect(box(3)).toHaveValue(before);
      await expect(notice).toContainText("Move pending");
      await shot("pending");
      await press("More");
      await expect(btn("Move bullet…")).toHaveCount(0);
      await press("Close");
      await reload();
      await expect(box(3)).toHaveValue(before);
      await box(3).fill(after);
      await saved();
      await reload();
      await press("Review sync");
      await expect(dialog).toContainText("1 before");
      await shot("review");
      await dialog.locator("summary").click();
      await sequence(
        "Take the compass",
        before,
        "Move Pack the star chart 🌙 to the end of Check the weather on Jan 15, 2026",
        after,
      );
      await shot("edits");
      loseReply = true;
      await press("Sync now");
      await expect(dialog).toContainText("No reply");
      assert.equal(
        answers.at(-1).state,
        "ready",
        JSON.stringify(answers.at(-1)),
      );
      const mixed = sent.at(-1);
      assert.deepEqual(mixed.commands, [
        { kind: "text", id: "10", text: before },
        { kind: "move", id: "10", to: "01" },
        { kind: "text", id: "10", text: after },
      ]);
      const committed = await peer({ action: "open" });
      assert.equal(node(committed.nodes, "10").parentId, "01");
      assert.equal(node(committed.nodes, "10").text, after);
      const draft = "Newer local draft\nMeet at dawn [[2026-01-15]] 🌙";
      await press("Close");
      await box(3).fill(draft);
      await saved();
      await reload();
      // The retry returns this unrelated rename, but the previous wording
      // is identical to what we sent. It must not compete with the draft.
      const rename = "Summit log";
      await peer({
        action: "sync",
        base: committed.base,
        nodes: committed.nodes.map((n) =>
          n.id === "n_ab_12" ? { ...n, text: rename } : n,
        ),
      });
      await press("Review retry");
      await expect(side("Version in retry")).toHaveText(after);
      await expect(side("This copy now")).toHaveText(draft);
      await shot("retry");
      await press("Retry same version");
      await expect(side("Shared copy")).toHaveText(after);
      assert.deepEqual(sent.at(-1), mixed);
      assert.equal(page.url(), working);
      assert.equal(node(answers.at(-1).nodes, "n_ab_12").text, rename);
      await expect(card("Previous copy")).toContainText("Viewing");
      await expect(card("Previous copy")).toContainText("Text not sent");
      await expect(card("Shared copy")).not.toContainText(/Viewing|not sent/);
      await expect(dialog.locator(".place:visible")).toHaveText(
        Array(2).fill("Under Check the weather on Jan 15, 2026"),
      );
      await expect(dialog).not.toContainText("Review sync");
      await shot("after-retry");
      await copyText("Previous copy", draft, "Copy unsent text");
      await expect(dialog).toContainText(
        /Open the shared copy.*paste.*Review sync/i,
      );
      await shot("copied");
      await dialog.getByText(/Other differences/).click();
      await expect(side("Previous copy")).toHaveText([draft, "Field notes 🌙"]);
      await expect(side("Shared copy")).toHaveText([after, rename]);
      await expect(btn("Copy unsent text")).toHaveCount(1);
      await shot("other-differences");
      await next("Open shared copy");
      await expect(box(3)).toHaveValue(after);
      await reload();
      await expect(box(1)).toHaveValue(rename);
      const linked = page.url();
      await expect(btn("Dismiss", notice)).toHaveAccessibleDescription(
        /Both copies stay in Recovery Center/,
      );
      await shot("reminder");
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText(draft);
      await expect(card("Shared copy")).toContainText("Viewing");
      await expect(card("Previous copy")).not.toContainText("Viewing");
      await expect(dialog).not.toContainText("pending edits");
      await expect(btn("Copy unsent text")).toBeVisible();
      await shot("linked-review");
      await copyText("Previous copy", draft, "Copy unsent text");
      await expect(dialog).toContainText(
        /Close.*paste.*shared copy.*Review sync/i,
      );
      await shot("linked-copied");
      await copyText("Shared copy", after, "Copy shared text");
      await separateNote();
      await expect(dialog).not.toContainText("Review sync");
      await press("Close");
      await expect(box(3)).toHaveValue(after);
      assert.equal(page.url(), linked);
      await press("Compare copies");
      await next("Open previous copy");
      assert.equal(page.url(), working);
      await expect(box(3)).toHaveValue(draft);
      await menuCheck();
      // A return to the submitted wording leaves just the peer difference.
      await box(3).fill(after);
      await saved();
      await press("Compare copies");
      await expect(dialog).toContainText("No later edits differ");
      await expect(btn("Copy unsent text")).toHaveCount(0);
      await dialog.getByText(/Other differences/).click();
      await expect(side("Shared copy")).toHaveText(rename);
      await copyText("Previous copy", "Field notes 🌙", "Copy previous text");
      await separateNote();
      await expect(dialog).not.toContainText("Review sync");
      await press("Close");
      await press("Undo");
      await saved();
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText(draft);
      await expect(btn("Copy unsent text")).toBeVisible();
      await press("Open shared copy");
      await next("Switch copies");
      await press("Dismiss", notice);
      await expect(notice).toBeHidden();
      const reminderKey =
        "dotflowy:pilot:lab:recovery:from:" +
        new URL(working).searchParams.get("copy");
      const marker = await page.evaluate(
        (key) => localStorage.getItem(key),
        reminderKey,
      );
      assert(marker && marker.length < 180);
      assert.doesNotMatch(
        marker,
        /sentRows|previous|text|parentId|n_ab_12|Field notes|summit|dawn|weather/i,
      );
      await reload();
      await expect(notice).toBeHidden();
      await menu("Recovery Center");
      await press("Saved copies");
      await expect(page.locator("#recovery .savedCopy")).toHaveCount(3);
      await page.locator("#recovery .savedCopy").nth(1).click();
      await page.waitForURL(working);
      await saved();
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText(draft);
      await expect(btn("Copy unsent text")).toBeVisible();
      await expect(dialog).toContainText("Other differences (1)");
      await copyText("Previous copy", draft, "Copy unsent text");
      await separateNote();
      await expect(dialog).not.toContainText(
        /Paste over|Both versions changed/,
      );
      await shot("after-dismiss");
      await press("Close");
      // Keep the draft different, but change its owner's saved content. Stale
      // flags cannot authorize pasting over the linked wording. Undo restores proof.
      await box(1).fill(rename);
      await saved();
      await press("Compare copies");
      await copyText("Previous copy", draft, "Copy previous text");
      await separateNote();
      await expect(btn("Copy unsent text")).toHaveCount(0);
      await expect(dialog).not.toContainText("Review sync");
      await press("Close");
      await press("Undo");
      await saved();
      await press("Compare copies");
      await expect(btn("Copy unsent text")).toBeVisible();
      await press("Open shared copy");
      await next("Switch copies");
      await expect(notice).toBeHidden();
      console.log(
        engine,
        "ordered text/move/text, confirmed Worker commit, identical lost-reply retry, newer draft vs peer rename in both directions passed",
      );

      await box(3).focus();
      await menu("Move bullet…");
      await press("Move to Home");
      await saved();
      await expect(box(8)).toHaveValue(after);
      await press("Review sync");
      loseReply = true;
      await press("Sync now");
      await expect(dialog).toContainText("No reply");
      await press("Close");
      const homeRequest = sent.at(-1);
      assert.deepEqual(homeRequest.commands, [
        { kind: "move", id: "10", to: null },
      ]);
      await press("Undo");
      await saved();
      await expect(box(3)).toHaveValue(after);
      // A move-only retry accepts a peer's rename of that very bullet.
      const moved = await peer({ action: "open" }),
        renamed = "Peer changed the summit time";
      assert.equal(node(moved.nodes, "10").parentId, null);
      await peer({
        action: "sync",
        base: moved.base,
        nodes: moved.nodes.map((n) =>
          n.id === "10" ? { ...n, text: renamed } : n,
        ),
      });
      await reload();
      await press("Review retry");
      await expect(dialog.locator(".pair .place")).toHaveText([
        /Under Check the weather/,
        "Home",
      ]);
      await press("Retry same version");
      await expect(card("Previous copy")).toContainText("Location not sent");
      await expect(dialog).toContainText(
        /More → Move bullet….*Check the weather on Jan 15, 2026.*Review sync/,
      );
      await expect(side("Shared copy")).toHaveText(renamed);
      await expect(dialog).not.toContainText("pending edits");
      await copyText("Previous copy", after, "Copy previous text");
      await separateNote();
      await shot("peer-rename");
      await press("Close");
      await box(3).fill("Meet at first light");
      await saved();
      await press("Compare copies");
      await expect(dialog).toContainText("Text and location not sent");
      await expect(btn("Copy unsent text")).toBeVisible();
      await copyText(
        "Previous copy",
        "Meet at first light",
        "Copy unsent text",
      );
      await separateNote();
      await expect(dialog).toContainText("Both versions changed");
      await expect(dialog).toContainText(
        /select “Peer changed the summit time”/,
      );
      await shot("move-and-text");
      await press("Close");
      await press("Undo");
      await saved();
      await press("Compare copies");
      await press("Open shared copy");
      await next("Switch copies");
      assert.deepEqual(sent.at(-1), homeRequest);
      await box(8).fill(after);
      await saved();
      await press("Compare copies");
      await expect(dialog).toContainText("Location not sent · Same text");
      await expect(dialog.getByRole("button", { name: /^Copy/ })).toHaveCount(
        0,
      );
      await shot("move-only");
      await press("Close");
      await press("Undo");
      await saved();
      await expect(box(8)).toHaveValue(renamed);
      // A rename on the linked side doesn't make the previous copy's text unsent.
      await box(8).fill("Updated summit time");
      await saved();
      await press("Compare copies");
      await expect(dialog).toContainText("Location not sent");
      await expect(side("Shared copy")).toHaveText("Updated summit time");
      await expect(dialog).toContainText("shared copy has pending edits");
      await expect(card("Shared copy")).not.toContainText("not sent");
      await expect(btn("Copy unsent text")).toHaveCount(0);
      await copyText("Previous copy", after, "Copy previous text");
      await separateNote();
      await shot("move-and-rename");
      await press("Close");
      await press("Undo");
      await saved();
      await expect(box(8)).toHaveValue(renamed);
      await press("Dismiss", notice);
      await page.goto(linked);
      await saved();
      await press("Compare copies");
      await expect(card("Previous copy")).toContainText("Location not sent");
      await copyText("Previous copy", after, "Copy previous text");
      await separateNote();
      await shot("dismissed-move");
      await next("Open shared copy");
      await expect(notice).toBeHidden();
      console.log(
        engine,
        "same-bullet Worker rename during lost move reply, safe copy advice, dismissal and reopening passed",
      );
      const homeBook = await peer({ action: "open" });
      assert.equal(node(homeBook.nodes, "10").parentId, null);
      assert.equal(node(homeBook.nodes, "10").prevSiblingId, "field");
      const stale = page.url();
      // A peer moves 10 back into 01 after we open our copy. Our prefix can
      // still commit, but a stale move must not release its following text.
      await peer({
        action: "sync",
        base: homeBook.base,
        commands: [{ kind: "move", id: "10", to: "01" }],
        nodes: homeBook.nodes.map((n) =>
          n.id === "10" ? { ...n, parentId: "01", prevSiblingId: null } : n,
        ),
      });
      await box(1).fill("Expedition plans");
      await saved();
      await box(8).focus();
      await menu("Move bullet…");
      await expect(btn("Move to Home")).toHaveCount(0);
      await press("Move to Expedition plans");
      await saved();
      await box(3).fill("Unsent meeting point");
      await saved();
      await press("Review sync");
      await press("Sync now");
      await expect(dialog.getByRole("alert")).toContainText(partial);
      await shot("blocked");
      await expect(btn("Keep mine")).toHaveCount(0);
      await expect(side("Shared copy")).toHaveText(renamed);
      const left = await side("This copy").boundingBox(),
        right = await side("Shared copy").boundingBox();
      assert(
        touch
          ? left.y + left.height <= right.y && left.x === right.x
          : left.x + left.width <= right.x && left.y === right.y,
      );
      await copyText(
        "This copy",
        "Unsent meeting point",
        "Copy text from this copy",
      );
      await separateNote();
      await press("Close");
      assert.equal(page.url(), stale);
      await press("Undo");
      await saved();
      await expect(box(3)).toHaveValue(renamed);
      await press("Redo");
      await saved();
      await reload();
      await menuCheck();
      const stop = sent.length;
      await press("Compare with shared", notice);
      await expect(side("This copy")).toHaveText("Unsent meeting point");
      await next("Open shared copy", dialog);
      await expect(box(1)).toHaveValue("Expedition plans");
      await expect(box(3)).toHaveValue(renamed);
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText("Unsent meeting point");
      await expect(side("Shared copy")).toHaveText(renamed);
      await copyText(
        "Previous copy",
        "Unsent meeting point",
        "Copy previous text",
      );
      await separateNote();
      await expect(dialog).not.toContainText(/Review sync|not sent/);
      await shot("recovered");
      await next("Open previous copy");
      assert.equal(page.url(), stale);
      await expect(box(3)).toHaveValue("Unsent meeting point");
      await expect(notice).toContainText("Local only");
      assert.deepEqual(sent.slice(stop), [
        { client: "web", action: "open" },
        { client: "web", action: "open" },
      ]);
      const remote = await peer({ action: "open" });
      assert.equal(node(remote.nodes, "10").text, renamed);
      assert.equal(node(remote.nodes, "10").parentId, "01");
      assert.equal(node(remote.nodes, "n_ab_12").text, "Expedition plans");
      assert.notEqual(first, stale);
      assert.deepEqual(errors, []);
      console.log(
        engine,
        "Home tail, blocked suffix with saved prefix, terminal reopen without upload, previous copy recovery passed",
      );

      await press("Compare copies");
      await next("Open shared copy");
      await box(3).fill("Local edits on shared copy");
      await saved();
      await press("Compare copies");
      await expect(side("Shared copy")).toHaveText(
        "Local edits on shared copy",
      );
      await expect(dialog).toContainText("shared copy has pending edits");
      await shot("pending-linked");
      await press("Close");
      await press("Undo");
      await saved();
      await expect(box(3)).toHaveValue(renamed);
      const active = page.url(),
        count = sent.length;
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText("Unsent meeting point");
      await expect(dialog).not.toContainText("pending edits");
      const other = await context.newPage();
      async function editElsewhere(url, text) {
        await other.goto(url);
        await other.locator("#labNotice").waitFor({ state: "attached" });
        await other.getByRole("textbox", { name: /^Edit source 3/ }).fill(text);
        await other
          .locator("#localState[data-state=saved]")
          .waitFor({ state: "attached" });
        await page.bringToFront();
      }
      await editElsewhere(stale, "Later edit in previous copy");
      await press("Open previous copy");
      await expect(dialog.getByRole("alert")).toContainText("changed");
      assert.equal(page.url(), active);
      await press("Close");
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText(
        "Later edit in previous copy",
      );
      await editElsewhere(active, "Later edit in shared copy");
      await press("Open previous copy");
      await expect(dialog.getByRole("alert")).toContainText("changed");
      assert.equal(page.url(), active);
      await press("Close");
      await reload();
      await expect(box(3)).toHaveValue("Later edit in shared copy");
      await press("Compare copies");
      await expect(side("Previous copy")).toHaveText(
        "Later edit in previous copy",
      );
      await expect(side("Shared copy")).toHaveText("Later edit in shared copy");
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async () => {
              throw Error("denied");
            },
          },
        }),
      );
      await press("Copy previous text");
      await expect(dialog).toContainText("manually");
      assert.equal(
        await page.evaluate(() => getSelection().toString()),
        "Later edit in previous copy",
      );
      await separateNote();
      await expect(dialog).not.toContainText("Review sync");
      await shot("manual-copy");
      await other.evaluate(() =>
        localStorage.setItem("dotflowy:pilot:scribble", "true"),
      );
      await expect(dialog).toHaveCount(0);
      await press("Compare copies");
      await expect(dialog).toContainText("Scribble");
      await expect(dialog).not.toContainText("Later edit");
      await expect(dialog.getByRole("button", { name: /^Copy/ })).toHaveCount(
        0,
      );
      await shot("scribble");
      await press("Close");
      await other.evaluate(() =>
        localStorage.setItem("dotflowy:pilot:scribble", "false"),
      );
      await expect(page.locator("html")).not.toHaveClass(/scribble/);
      assert.equal(sent.length, count);
      assert.deepEqual(errors, []);
      console.log(
        engine,
        "both saved heads rechecked, Undo retained, manual copy, Scribble and no additional uploads passed",
      );

      // The Worker committed the submitted text, but the saved copy changed
      // in a second tab before the first tab received the acknowledgement.
      await press("Review sync");
      await expect(side("Pending text")).toHaveText(
        "Later edit in shared copy",
      );
      holdReply = Promise.withResolvers();
      try {
        await press("Sync now");
        await expect.poll(() => answers.length).toBe(count + 1);
        assert.equal(answers.at(-1).state, "ready");
        await editElsewhere(active, "Keep this newer wording");
      } finally {
        holdReply.resolve();
        holdReply = null;
      }
      await expect(dialog.getByRole("alert")).toContainText("changed");
      assert.equal(page.url(), active);
      await other.close();
      await reload();
      await expect(box(3)).toHaveValue("Keep this newer wording");
      await press("Review retry");
      await expect(side("This copy now")).toHaveText("Keep this newer wording");
      await expect(side("Version in retry")).toHaveText(
        "Later edit in shared copy",
      );
      await shot("text-retry");
      await copyText(
        "Version in retry",
        "Later edit in shared copy",
        "Copy text from version in retry",
      );
      await separateNote();
      await expect(dialog).not.toContainText("Review sync");
      const textRequest = sent.at(-1);
      assert(!("commands" in textRequest));
      await press("Retry same version");
      await expect(side("Shared copy")).toHaveText("Later edit in shared copy");
      assert.deepEqual(sent.at(-1), textRequest);
      assert.equal(page.url(), active);
      await expect(side("Previous copy")).toHaveText("Keep this newer wording");
      await expect(btn("Copy unsent text")).toBeVisible();
      assert.equal(
        node((await peer({ action: "open" })).nodes, "10").text,
        "Later edit in shared copy",
      );
      assert.deepEqual(errors, []);
      console.log(
        engine,
        "text-only retry after concurrent typing during a held acknowledgement passed",
      );
      async function menuCheck() {
        await press("More");
        await expect(btn("Move bullet…")).toHaveCount(0);
        await expect(btn("Outdent")).toHaveCount(0);
        await expect(btn("Sync test outline")).toHaveCount(0);
        await press("Close");
      }
    } catch (error) {
      const failed = page.isClosed() ? context.pages().at(-1) : page;
      console.error(
        failed.url(),
        await failed.locator("body").innerText(),
        answers.at(-1)?.message,
        errors,
      );
      throw error;
    }
  } finally {
    await (browser ?? context)?.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
