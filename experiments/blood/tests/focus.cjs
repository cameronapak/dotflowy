// node focus.cjs    (no server or network; all requests fulfilled from ./dist)
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { readFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const dist = join(__dirname, "../web"),
  shots = join(__dirname, "opus56");
mkdirSync(shots, { recursive: true });
const site = "https://focus.test",
  url = site + "/index.html?pilot&local&expedition";

async function run(engine) {
  const touch = engine === webkit,
    name = engine.name();
  const browser = await engine.launch();
  const errors = [];
  try {
    const context = await browser.newContext({
      serviceWorkers: "block",
      timezoneId: "America/Los_Angeles",
      deviceScaleFactor: 2,
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
    });
    context.setDefaultTimeout(5000);
    context.on("weberror", (error) => {
      errors.push(error.error());
      console.error(error.error());
    });
    await context.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (
        u.origin !== site ||
        !/^\/[\w.-]+$/.test(u.pathname) ||
        r.request().method() !== "GET"
      ) {
        errors.push(u.href);
        return r.abort();
      }
      return r.fulfill({ path: join(dist, u.pathname) });
    });
    const p = await context.newPage();
    let time = Date.parse("2026-12-31T07:59:40Z"); // Dec 30 locally. Pause over midnight.
    const advance = (seconds) => p.clock.setFixedTime((time += seconds * 1000));
    await advance(0);
    const button = (name, area = p) =>
      area.getByRole("button", { name, exact: true });
    const press = (item) => (touch ? item.tap() : item.click());
    // macOS WebKit skips buttons on Tab unless full keyboard access is on.
    const tabKey =
      engine === webkit && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const go = (name, area) => press(button(name, area));
    const menu = async (name) => {
      await go("More");
      await go(name);
    };
    const box = (label) => p.getByRole("textbox", { name: label, exact: true });
    const band = p.getByRole("region", { name: "Focus session" }),
      dialog = p.getByRole("dialog", { name: "Focus session", exact: true });
    const timer = band.getByRole("timer"),
      draft = box("How did it go?"),
      save = button("Save", band);
    const end = button("End session", band),
      complete = button("Complete task and end", band);
    const back = band.locator("button.subject"),
      copyText = button("Copy text", band);
    const alert = p.getByRole("alert").filter({ hasText: "Time is up" });
    const long =
      "Draft the quarterly planning summary for the engineering leadership group and send it to Priya, Marcus and the finance team before Thursday afternoon";
    const subject = async (label) => {
      await expect(back).toHaveText(label);
      await expect(back).toHaveAttribute("title", label);
      await expect(back).toHaveAccessibleName(label);
      await expect(back).toHaveAccessibleDescription("Back to focus");
    };
    const fits = async (stage) => {
      await p.evaluate(() => document.fonts.ready);
      await expect
        .poll(() => draft.evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeLessThanOrEqual(1);
      const size = await draft.evaluate((el) => [
        el.clientHeight,
        el.scrollHeight,
      ]);
      assert(size[0] > 42);
      console.log(name, stage, "client/scroll", size.join("/"));
    };
    const saved = async () => {
      await expect(button("More")).toBeVisible();
      await expect(p.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const reload = async () => {
      await p.reload();
      await saved();
    };
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      const overflow = await p.evaluate(() =>
        [
          ...document.querySelectorAll(
            "main,main>header,dialog[open],#focusBand:not([hidden])",
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.id || el.tagName),
      );
      await p.screenshot({ path: join(shots, name + "-" + tag + ".png") });
      assert.deepEqual(overflow, [], tag);
    };
    const bothThemes = async (tag, percent) => {
      await expect(back).toBeVisible();
      await p.evaluate(() => document.fonts.ready);
      const [width, full, height, lines] = await back.evaluate((el) => [
        el.clientWidth,
        el.scrollWidth,
        el.clientHeight,
        el.scrollHeight,
      ]);
      assert(
        width >= 120 && full <= width + 1 && lines <= height + 1,
        `${tag} clipped subject: ${width}/${full} × ${height}/${lines}`,
      );
      if (tag.startsWith("task-")) {
        await subject(long);
        const [shown, line] = await back
          .locator("span")
          .evaluate((el) => [
            el.getBoundingClientRect().height,
            parseFloat(getComputedStyle(el).lineHeight),
          ]);
        assert(
          height === 44 && Math.abs(shown - 2 * line) < 1,
          `${tag} subject: ${shown}/${line}px, button ${height}px`,
        );
      }
      await expect
        .poll(() =>
          band.evaluate((el) =>
            parseFloat(getComputedStyle(el).backgroundSize),
          ),
        )
        .toBe(percent);
      for (const colorScheme of ["dark", "light"]) {
        await p.emulateMedia({ colorScheme });
        const dark = colorScheme === "dark";
        const ink = dark ? "oklch(0.205 0 0)" : "oklch(0.985 0 0)";
        await expect(band).toHaveCSS(
          "background-color",
          dark ? "oklch(0.922 0 0)" : "oklch(0.205 0 0)",
        );
        await expect(back).toHaveCSS("color", ink);
        await expect(timer).toHaveCSS("color", ink);
        await expect(band.locator("small")).toHaveCSS("color", ink);
        await expect(band).toHaveCSS("background-image", /linear-gradient/);
        await shot(`${tag}-${colorScheme}`);
      }
      console.log(name, tag, `title ${width}px, wash ${percent}%`);
    };
    const rows = async () => {
      await menu("Export JSON…");
      const [file] = await Promise.all([
        p.waitForEvent("download"),
        go("Download .json"),
      ]);
      return JSON.parse(readFileSync(await file.path()));
    };
    const start = () => go("Start focus session", dialog);
    const skip = async () => {
      await go("Skip", band);
      await go("Discard");
      await expect(band).toBeHidden();
    };
    const begin = async (field) => {
      await press(field);
      await menu("Focus session…");
      await start();
    };
    const mirror = box("Edit mirror 4, 2 places");
    await p.goto(url);
    await saved();
    if (touch)
      assert(await p.evaluate(() => matchMedia("(pointer:coarse)").matches));
    await expect(
      p.locator('#deck,[data-origin],[aria-label="Find by source"]'),
    ).toHaveCount(0);
    const tasks = await rows();
    await press(mirror);
    if (touch) await go("More");
    else await mirror.press("Control+Shift+.");
    await expect(button("Focus session…")).toBeVisible();
    await shot("actions");
    await go("Focus session…");
    await expect(dialog).toContainText("Field notes 🌙");
    await go("Clock tick", dialog);
    await go("15 min", dialog);
    await shot("picker");
    await start();
    await expect(timer).toHaveText("15:00");
    await expect(button("Pause Clock tick", band)).toBeVisible();
    await subject("Field notes 🌙");
    await expect(complete).toHaveCount(0);
    await expect(p.locator(".line:not([data-mirror]) .focusPie")).toHaveCount(
      1,
    );
    // Safari on macOS doesn't focus a tapped button, so closing the picker
    // leaves focus on the page. Start from the control before End session.
    await button("Pause", band).focus();
    await p.keyboard.press(tabKey);
    await expect(end).toBeFocused();
    await expect(end).toHaveCSS("outline-color", "oklch(0.985 0 0)");
    await expect(end).toHaveCSS("outline-width", "2px");
    await p.emulateMedia({ colorScheme: "dark" });
    await expect(end).toHaveCSS("outline-color", "oklch(0.205 0 0)");
    await p.emulateMedia({ colorScheme: "light" });
    await expect(p.locator(".line[data-mirror] .focusPie")).toHaveCount(1);
    await shot("running");
    const viewport = p.viewportSize();
    if (touch) {
      await p.setViewportSize({ width: 466, height: 288 });
      await press(box("Edit source 1, 2 places"));
      await expect(button("Pause", band)).toBeInViewport({ ratio: 1 });
      await shot("editing");
    }
    await advance(24);
    await go("Pause", band);
    await advance(90);
    if (touch) await p.setViewportSize(viewport);
    await reload();
    await expect(p.locator(".line .focusPie")).toHaveCount(2);
    await expect(timer).toHaveText("14:36");
    await go("Resume", band);
    await expect(button("Play Clock tick", band)).toBeVisible();
    await go("Zoom in: Night hike");
    await go("Field notes 🌙", band);
    await expect(
      p.locator(".line[data-mirror][aria-current=true]"),
    ).toHaveCount(1);
    await advance(39);
    await press(end);
    await expect(p.locator(".focusPie")).toHaveCount(0);
    const paragraph = "x".repeat(130);
    await draft.fill(paragraph);
    await fits("typed");
    await reload();
    await expect(draft).toHaveValue(paragraph);
    await fits("restored");
    await shot("wrapped");
    await p.setViewportSize({ width: 320, height: 568 });
    await fits("320");
    await shot("wrapped-320");
    await p.setViewportSize(viewport);
    await fits("resized");
    await draft.fill(
      "The weather cleared just before sunset. Next time I’ll check the route earlier and pack a spare set of batteries for the red torch.",
    );
    await fits("paragraph");
    await shot("paragraph");
    await draft.fill("a");
    // One line again: the 44px touch row, or 17px/1.45 text plus padding and
    // border with a fine pointer, where rows are 36px.
    await expect
      .poll(() => draft.evaluate((el) => el.offsetHeight))
      .toBe(touch ? 44 : 43);
    const raw = "  Check  **route**  \n  🌙  ",
      formatted = "Focus session, Dec 30, 1.1 min: Check  **route** 🌙";
    await draft.fill(raw);
    await reload();
    await expect(draft).toHaveValue(raw);
    await shot("reflection");
    if (touch) {
      await p.setViewportSize({ width: 320, height: 568 });
      await expect(save).toBeInViewport({ ratio: 1 });
      await shot("narrow");
      await p.setViewportSize(viewport);
    }
    await go("Skip", band);
    await go("Keep draft");
    await expect(draft).toHaveValue(raw);
    await p.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name !== "books") return put.apply(this, args);
        IDBObjectStore.prototype.put = put;
        throw new DOMException(
          "Simulated aborted checkpoint",
          "QuotaExceededError",
        );
      };
    });
    await press(save);
    await expect(button("Retry")).toBeVisible();
    await expect(draft).toHaveValue(raw);
    await expect(draft).not.toBeEditable();
    await expect(copyText).toBeVisible();
    await shot("retry");
    await p.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async (v) => (window.copied = v) },
        configurable: true,
      }),
    );
    await press(copyText);
    await expect(button("Copied", band)).toBeVisible();
    assert.equal(await p.evaluate(() => window.copied), raw);
    const sessionKey = "dotflowy:pilot:expedition:focus";
    const pending = await p.evaluate(
      (key) => localStorage.getItem(key),
      sessionKey,
    );
    await go("Retry save", band);
    await saved();
    await expect(band).toBeHidden();
    const highlight = p.locator(".line.arrived");
    await expect(highlight).toContainText("route");
    await shot("saved");
    await go("Go there");
    await expect(highlight).toHaveAttribute("aria-current", "true");
    await expect(highlight).toContainText("route");
    await expect(highlight).toBeInViewport();
    await shot("go-there");
    const inserted = (await rows()).filter((row) =>
      row.text.includes("Check  **route**"),
    );
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].text, formatted);
    assert.equal(inserted[0].parentId, "n_ab_12");
    assert.equal(
      inserted[0].prevSiblingId,
      "80f7f2e6-26d7-43c0-8846-88b638805fb0",
    ); // Dust cover, not first child
    await go("Undo");
    await saved();
    assert.equal((await rows()).length, 14);
    await go("Redo");
    await saved();
    // Simulate a reload after the IDB commit but before the draft receipt clears.
    await p.evaluate(
      ([key, value]) => localStorage.setItem(key, value),
      [sessionKey, pending],
    );
    await reload();
    await expect(band).toBeHidden();
    assert.deepEqual(
      (await rows()).filter((row) => row.text === formatted),
      inserted,
    );
    console.log(
      name,
      "mirror, paused reload, audio, local midnight, IDB abort → retry, exact exported last child, undo/redo and receipt passed",
    );

    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      menu("Open backup as a copy…"),
    ]);
    await chooser.setFiles(join(dist, "Expedition.dfo"));
    await Promise.all([p.waitForURL(/copy=/), go("Open as copy")]);
    await saved();
    await go("Zoom in: Pack the telescope + lens");
    await press(box("Edit source 10"));
    await menu("Focus on this page…");
    await expect(dialog).toContainText("Pack the telescope");
    await go("Off", dialog);
    await go("Pomodoro", dialog);
    await dialog.getByLabel("Focus time", { exact: true }).fill("1");
    await shot("schedule");
    await start();
    await advance(60);
    await expect(band).toContainText("Short break");
    await shot("break");
    await advance(150);
    await expect(timer).toHaveText("2:30");
    await bothThemes("break-half", 50);
    await expect(complete).toBeVisible();
    await press(end);
    await draft.fill("Draw a map");
    await draft.press("Enter");
    await expect(band).toBeHidden();
    await saved();
    const exported = await rows();
    assert.equal(exported.find((row) => row.id === "10").completed, false);
    const added = exported.filter(
      (row) => row.text === "Focus session, Dec 31, 1 min: Draw a map",
    );
    assert.equal(added.length, 1);
    assert.equal(added[0].parentId, "10");
    assert.equal(
      added[0].prevSiblingId,
      "82d6b93d-3104-4cbf-a863-ea2bfffbb35e",
    );
    await reload();
    await begin(box("Edit source 9"));
    await expect(complete).toBeVisible();
    await shot("task");
    await p.setViewportSize({ width: 320, height: 568 });
    await expect(complete).toBeInViewport({ ratio: 1 });
    await expect(end).toBeInViewport({ ratio: 1 });
    await shot("task-320");
    await p.setViewportSize(viewport);
    await go("Zoom in: Night hike");
    await expect(box("Edit source 9")).toHaveCount(0);
    await press(complete);
    await expect(draft).toBeVisible();
    await saved();
    await go("Skip", band);
    assert.equal((await rows()).find((row) => row.id === "10").completed, true);
    await go("Undo");
    await saved();
    assert.equal(
      (await rows()).find((row) => row.id === "10").completed,
      false,
    );
    await reload();
    console.log(
      name,
      "Go there, End without completing, off-page completion and Undo passed",
    );
    await menu("Scribble");
    await press(box("Locked mirror 6, 2 places"));
    await menu("Focus session…");
    await expect(dialog).not.toContainText("Shared itinerary");
    await expect(button("Pomodoro", dialog)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await start();
    await expect(complete).toHaveCount(0);
    await press(end);
    await draft.fill("Preserve this draft");
    await reload();
    await expect(draft).toHaveValue("Preserve this draft");
    await expect(save).toBeDisabled();
    await expect(band).toContainText("locked");
    await expect(band).not.toContainText("Shared itinerary");
    assert(!/Shared itinerary|Preserve this draft/.test(await p.title()));
    await subject("Hidden bullet");
    await shot("scribble");
    await press(copyText);
    await expect(band).toContainText("Turn off Scribble");
    await menu(/^Scribble/);
    await expect(band).toContainText("Shared itinerary");
    await shot("locked");
    await p.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: undefined,
        configurable: true,
      }),
    );
    await press(copyText);
    await expect(band).toContainText("Text selected");
    assert(
      await draft.evaluate(
        (el) => el.selectionStart === 0 && el.selectionEnd === el.value.length,
      ),
    );
    await skip();
    await go("Add bullet");
    await saved();
    const last = p.locator(".line[aria-current=true]");
    const slot = await last.getAttribute("data-id");
    await menu("Focus session…");
    await start();
    await subject("Untitled");
    await press(end);
    await draft.fill("Keep with the original");
    await go("Undo");
    await saved();
    await expect(save).toBeDisabled();
    await go("Redo");
    await saved();
    await expect(save).toBeEnabled();
    await go("Undo");
    await saved();
    await go("Add bullet");
    await saved();
    await expect(last).toHaveAttribute("data-id", slot);
    await last.getByRole("textbox").fill("Replacement");
    await saved();
    await reload();
    await expect(save).toBeDisabled();
    await expect(back).toBeDisabled();
    await subject("Missing bullet");
    await expect(draft).toHaveValue("Keep with the original");
    await expect(copyText).toBeVisible();
    await expect(band).toContainText("unavailable");
    await shot("reused");
    await skip();
    assert(
      !(await rows()).some((row) =>
        row.text.includes("Keep with the original"),
      ),
    );
    console.log(
      name,
      "imported page, Pomodoro, locked mirror, Scribble and real Undo slot reuse passed",
    );

    await go("Show mirror children", p.locator(".line[data-mirror]").first());
    await begin(p.locator(".inlineChildren").getByRole("textbox").last());
    await subject("Dust cover");
    await press(end);
    const limit = "🌙".repeat(1024);
    await draft.fill(limit);
    assert(
      await draft.evaluate(
        (el) => el.offsetHeight <= 224 && el.scrollHeight > el.clientHeight,
      ),
    );
    await press(save);
    await saved();
    await expect(band).toBeHidden();
    const projected = (await rows()).filter(
      (r) => r.text === "Focus session, Dec 31, 0 min: " + limit,
    );
    assert.equal(projected.length, 1);
    assert.equal(projected[0].parentId, "80f7f2e6-26d7-43c0-8846-88b638805fb0");
    await go("Undo");
    await saved();
    await reload();
    await begin(mirror);
    await press(end);
    await p.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (!key.endsWith(":focus")) return set.call(this, key, value);
        Storage.prototype.setItem = set;
        throw new DOMException("No draft storage", "QuotaExceededError");
      };
    });
    await draft.fill("Tab only");
    await expect(copyText).toBeVisible();
    await expect(band).toContainText("only in this tab");
    await shot("volatile");
    await draft.fill("Only in the import");
    await expect(copyText).toBeHidden();
    const copyURL = p.url();
    await p.goto(url);
    await saved();
    await expect(band).toBeHidden();
    await p.goto(copyURL);
    await saved();
    await expect(draft).toHaveValue("Only in the import");
    const peer = await context.newPage();
    await peer.goto(copyURL);
    await peer
      .getByRole("textbox", { name: "Edit source 3", exact: true })
      .fill("Edited elsewhere");
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await press(save);
    await expect(band).toContainText("verify");
    await expect(draft).toHaveValue("Only in the import");
    await peer.close();
    await reload();
    await expect(draft).toHaveValue("Only in the import");
    assert(
      !(await rows()).some((row) => row.text.includes("Only in the import")),
    );
    const copy = new URL(copyURL).searchParams.get("copy"),
      key = `expedition:copy:${copy}`;
    await p.evaluate(
      (key) =>
        localStorage.setItem("dotflowy:pilot:lab:recovery:" + key, "null"),
      copy,
    );
    await reload();
    await go("More");
    await expect(p.locator("#focusBand,#focusPicker")).toHaveCount(0);
    await expect(button("Focus session…")).toHaveCount(0);
    await go("Close");
    await p.evaluate(
      (copy) => localStorage.removeItem("dotflowy:pilot:lab:recovery:" + copy),
      copy,
    );
    // In this disposable context, damage only the imported current head to open its read-only fallback.
    await p.evaluate(
      (key) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open("blood-outline-preview");
          open.onsuccess = () => {
            const tx = open.result.transaction("books", "readwrite");
            tx.objectStore("books").put({ invalid: true }, [key, "current"]);
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
            tx.onabort = () => reject(tx.error);
          };
        }),
      key,
    );
    await p.reload();
    await expect(p.locator("#localState")).toHaveAttribute(
      "data-state",
      "recovered",
    );
    await go("More");
    await expect(p.locator("#focusBand,#focusPicker")).toHaveCount(0);
    await expect(button("Focus session…")).toHaveCount(0);
    assert.equal(
      await p.evaluate(
        (key) =>
          JSON.parse(localStorage.getItem(`dotflowy:pilot:${key}:focus`)).draft,
        key,
      ),
      "Only in the import",
    );
    console.log(
      name,
      "copy isolation, peer revision race, retired lab and read-only exclusion passed",
    );

    // The seed has no mirrored task. Import a disposable JSON copy with both
    // an editable task and one locked through its other occurrence.
    await p.goto(url);
    await saved();
    for (const r of tasks)
      if (["field", "n_ab_12"].includes(r.id)) {
        r.kind = null;
        r.isTask = true;
      }
    const [json] = await Promise.all([
      p.waitForEvent("filechooser"),
      menu("Open synthetic JSON…"),
    ]);
    await json.setFiles({
      name: "Tasks.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(tasks)),
    });
    await Promise.all([p.waitForURL(/copy=/), go("Open as copy")]);
    await saved();
    await begin(box("Locked mirror 6, 2 places"));
    await expect(end).toBeVisible();
    await expect(complete).toHaveCount(0);
    await press(end);
    await go("Skip", band);
    await press(mirror);
    await menu("Focus session…");
    await go("Timer", dialog);
    await go("15 min", dialog);
    await start();
    await p.setViewportSize({ width: 320, height: 568 });
    await advance(910);
    await expect(band).toContainText("Time is up");
    await shot("expired");
    await press(box("Edit source 1, 2 places"));
    await shot("expired-edit");
    await expect(complete).toBeInViewport({ ratio: 1 });
    await press(complete);
    await expect(draft).toBeVisible();
    await saved();
    await p.setViewportSize(viewport);
    await reload();
    await expect(draft).toBeVisible();
    for (const row of ["source 1", "mirror 4"])
      await expect(
        p.getByRole("checkbox", { name: `Task ${row}, 2 places` }),
      ).toBeChecked();
    await go("Skip", band);
    const checked = await rows();
    assert.equal(checked.find((r) => r.id === "n_ab_12").completed, true);
    assert.equal(checked.find((r) => r.id === "field").completed, false);
    console.log(
      name,
      "locked and editable mirrored tasks, 320px overtime while editing, shared completion after reload passed",
    );

    for (const task of [true, false]) {
      const kind = task ? "task" : "ordinary";
      const source = box(task ? "Edit source 9" : "Edit source 3");
      await press(source);
      await source.fill(
        task
          ? "**Draft** the quarterly planning summary for the engineering leadership group\n  and send it to Priya, Marcus and the [finance team](https://example.test/) before Thursday afternoon"
          : "Read [[n_ab_12]]\nthen ||private|| and `||secret||`",
      );
      await saved();
      await menu("Focus session…");
      const label = task ? long : "Read Field notes 🌙 then … and …";
      await expect(dialog.locator("#focusSubject")).toHaveAttribute(
        "title",
        label,
      );
      await start();
      await subject(label);
      if (task) {
        await menu("Scribble");
        await subject("Hidden bullet");
        await expect(p.locator("#focusSubject")).not.toHaveAttribute(
          "title",
          long,
        );
        await menu(/^Scribble/);
        await subject(long);
      }
      await expect(timer).toHaveText("15:00");
      await advance(450);
      await expect(timer).toHaveText("7:30");
      await expect(complete).toHaveCount(task ? 1 : 0);
      if (task) {
        await expect(complete).toHaveAttribute(
          "title",
          "Complete task and end",
        );
        assert(
          await complete.evaluate(
            (el) =>
              el.offsetWidth === 44 &&
              el.offsetHeight === 44 &&
              el.nextElementSibling.matches(".subject"),
          ),
        );
      }
      await bothThemes(`${kind}-half`, 50);
      await p.setViewportSize({ width: 320, height: 568 });
      await bothThemes(`${kind}-half-320`, 50);
      await p.setViewportSize(viewport);
      await press(back);
      await expect(timer).toBeVisible();
      await go("Pause", band);
      await advance(30);
      await expect(timer).toHaveText("7:30");
      await go("Resume", band);
      await button("Pause", band).focus();
      await p.evaluate(() => {
        window.announcements = [];
        const region = document.querySelector("#focusAlert");
        new MutationObserver(() => {
          if (region.textContent) window.announcements.push(region.textContent);
        }).observe(region, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      });
      await advance(460);
      await expect(timer).toHaveText("+0:10");
      await expect(band.locator("small")).toHaveText("Time is up");
      await expect(alert).toHaveText("Time is up");
      await expect(timer).toHaveAttribute("aria-live", "off");
      await expect(button("Pause", band)).toHaveCount(0);
      await expect(button("+5 min", band)).toBeFocused();
      await expect(complete).toHaveCount(task ? 1 : 0);
      if (task) await expect(complete).toHaveText("Complete task");
      await bothThemes(`${kind}-up`, 100);
      await p.setViewportSize({ width: 320, height: 568 });
      await bothThemes(`${kind}-up-320`, 100);
      const editor = box("Edit source 2");
      await press(editor);
      await bothThemes(`${kind}-up-edit`, 100);
      await expect(editor).toBeFocused();
      // Typing can scroll the caret back into view and hide the resize bug.
      const editorVisible = () =>
        expect
          .poll(() =>
            editor.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              return (
                rect.top >=
                  document.querySelector("main>header").getBoundingClientRect()
                    .bottom &&
                rect.bottom <=
                  document.querySelector("main").getBoundingClientRect().bottom
              );
            }),
          )
          .toBe(true);
      await p.setViewportSize({ width: 466, height: 288 });
      await editorVisible();
      await shot(`${kind}-short-before-typing`);
      await p.keyboard.type("x");
      await bothThemes(`${kind}-up-short`, 100);
      await expect(editor).toBeFocused();
      await expect(end).toBeInViewport({ ratio: 1 });
      if (task) await expect(complete).toBeInViewport({ ratio: 1 });
      const compact = await band.evaluate((el) => ({
        height: el.offsetHeight,
        targets: [...el.querySelectorAll("button")]
          .filter((b) => b.offsetHeight)
          .map((b) => [b.offsetWidth, b.offsetHeight]),
      }));
      assert(
        compact.height <= 56 &&
          compact.targets.length === (task ? 4 : 3) &&
          compact.targets.every(([w, h]) => w >= 44 && h >= 44),
        JSON.stringify(compact),
      );
      console.log(name, kind, "466×288 editing", compact);
      await advance(3);
      await expect(timer).toHaveText("+0:13");
      assert.deepEqual(await p.evaluate(() => window.announcements), [
        "Time is up",
      ]);
      await go("+5 min", band);
      await expect(timer).toHaveText("5:00");
      await expect(complete).toHaveCount(task ? 1 : 0);
      await expect(alert).toHaveCount(0);
      await expect(button("Pause", band)).toBeVisible();
      await p.setViewportSize({ width: 320, height: 568 });
      await advance(150);
      await expect(timer).toHaveText("2:30");
      await bothThemes(`${kind}-extended`, 50);
      await p.setViewportSize({ width: 466, height: 288 });
      await editorVisible();
      await advance(151);
      await expect(timer).toHaveText("+0:01");
      await expect(editor).toBeFocused();
      await editorVisible();
      assert.deepEqual(await p.evaluate(() => window.announcements), [
        "Time is up",
        "Time is up",
      ]);
      await shot(`${kind}-expired-while-editing`);
      if (task) {
        // Rewrapping siblings above the reader must not substitute a later row.
        await p.setViewportSize({ width: 320, height: 568 });
        await box("Edit source 3").fill(
          "Watch the trail for snow. ".repeat(14),
        );
        await p.evaluate(() => document.activeElement.blur());
        await saved();
        const reading = p
          .locator("#tree .line")
          .filter({ has: box("Locked mirror 6, 2 places") });
        const offset = () =>
          reading.evaluate(
            (el) =>
              el.getBoundingClientRect().top -
              document.querySelector("main>header").getBoundingClientRect()
                .bottom,
          );
        // A saved edit doesn't mean the virtual rows have been remeasured.
        // Scroll once after their resize delivery, measuring in the same task.
        const layout = (scroll) =>
          reading.evaluate(
            (el, scroll) =>
              new Promise((resolve) => {
                const observer = new ResizeObserver(() => {
                  observer.disconnect();
                  const main = el.closest("main");
                  if (scroll)
                    main.scrollBy(
                      0,
                      el.getBoundingClientRect().top -
                        main.querySelector("header").getBoundingClientRect()
                          .bottom +
                        5,
                    );
                  // Check the settled result, not a transient pre-restore position.
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  );
                });
                observer.observe(el);
              }),
            scroll,
          );
        await layout(true);
        await expect
          .poll(async () => Math.abs((await offset()) + 5))
          .toBeLessThanOrEqual(1);
        await shot("reading-320");
        await p.setViewportSize({ width: 466, height: 288 });
        await layout(false);
        await expect
          .poll(async () => Math.abs((await offset()) + 5))
          .toBeLessThanOrEqual(1);
        await shot("reading-short");
      }
      await press(end);
      await subject(label);
      await go("Skip", band);
      await p.setViewportSize(viewport);
      await reload();
      assert.equal((await rows()).find((r) => r.id === "10").completed, false);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv[2] || process.argv[2] === engine.name())
      await run(engine);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
