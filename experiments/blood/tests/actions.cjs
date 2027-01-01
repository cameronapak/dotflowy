// node actions.cjs [--moves|--today|--batch|--groups|--complete|--edges|--format|--nest|--steps|--range|--locks|--trash] [--capture] [chromium|webkit] — private, routed Expedition fixture.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync, readFileSync } = require("node:fs");
const dist = join(__dirname, "../web"),
  origin = "https://actions.test";

function observe() {
  if (location.protocol !== "https:") return;
  const probe = (window.probe = {
    folds: [],
    writes: [],
    markdown: [],
    moves: [],
    batches: [],
    groups: [],
    completions: [],
    edges: [],
    formats: [],
    nests: [],
    steps: [],
    locks: [],
    saves: 0,
  });
  const instantiate = WebAssembly.instantiateStreaming;
  WebAssembly.instantiateStreaming = async (...args) => {
    const result = await instantiate(...args),
      w = result.instance.exports;
    probe.offers = [];
    probe.trashes = [];
    probe.restores = [];
    return {
      instance: {
        exports: {
          ...w,
          blood_ios_restore_group:
            w.blood_ios_restore_group &&
            function (book, ptr, n, commit) {
              const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
              const key =
                commit && probe.refuseRestore
                  ? 0
                  : w.blood_ios_restore_group(book, ptr, n, commit);
              probe.restores.push({ keys, key, commit });
              return key;
            },
          blood_ios_group_trash(book, ptr, n, view, filtered, out, len) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const status = w.blood_ios_group_trash(
              book,
              ptr,
              n,
              view,
              filtered,
              out,
              len,
            );
            const info = new Uint32Array(w.memory.buffer, out, len);
            probe.offers.push({
              keys,
              view,
              filtered,
              status,
              info: Array.from(info),
            });
            // The caller must retain its own seven words across the confirmation.
            queueMicrotask(() =>
              new Uint32Array(w.memory.buffer, out, len).fill(0),
            );
            return status;
          },
          blood_ios_trash_group(book, ptr, n, view, filtered, out, len) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const info = Array.from(new Uint32Array(w.memory.buffer, out, len));
            if (probe.expire)
              w.blood_ios_group_trash(book, ptr, n, view, 1, out, len);
            const key = w.blood_ios_trash_group(
              book,
              ptr,
              n,
              view,
              filtered,
              out,
              len,
            );
            probe.trashes.push({ keys, view, filtered, info, key });
            return key;
          },
          blood_ios_step_parent(book, ptr, n, action, hideCompleted, viewRoot) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = w.blood_ios_step_parent(
              book,
              ptr,
              n,
              action,
              hideCompleted,
              viewRoot,
            );
            if (key) probe.hint = { keys, after: probe.destinations, key };
            return key;
          },
          blood_ios_step_group(book, ptr, n, action, hideCompleted, viewRoot) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = w.blood_ios_step_group(
              book,
              ptr,
              n,
              action,
              hideCompleted,
              viewRoot,
            );
            probe.steps.push({ keys, key, action, hideCompleted, viewRoot });
            return key;
          },
          blood_ios_lock_group(book, ptr, n, action) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = w.blood_ios_lock_group(book, ptr, n, action);
            probe.locks.push({ keys, key, action });
            return key;
          },
          blood_ios_nest_group(book, ptr, n, action, hideCompleted, viewRoot) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = probe.refuseNest
              ? 0
              : w.blood_ios_nest_group(
                  book,
                  ptr,
                  n,
                  action,
                  hideCompleted,
                  viewRoot,
                );
            probe.nests.push({ keys, key, action, hideCompleted, viewRoot });
            return key;
          },
          blood_ios_format_group(book, ptr, n, action) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = w.blood_ios_format_group(book, ptr, n, action);
            probe.formats.push({ keys, key, action });
            return key;
          },
          blood_ios_move_edge(book, ptr, n, action, hideCompleted, caret) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = w.blood_ios_move_edge(
              book,
              ptr,
              n,
              action,
              hideCompleted,
              caret,
            );
            probe.edges.push({ keys, key, action, hideCompleted });
            return key;
          },
          blood_ios_complete_group(book, ptr, n, action) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const key = w.blood_ios_complete_group(book, ptr, n, action);
            probe.completions.push({ keys, key, action });
            return key;
          },
          blood_ios_group_destinations(book, ptr, n, mirror, out, size) {
            probe.destinations = Array.from(
              new Uint32Array(w.memory.buffer, ptr, n),
            );
            const length = w.blood_ios_group_destinations(
              book,
              ptr,
              n,
              mirror,
              out,
              size,
            );
            if (probe.noTargets)
              new Uint8Array(w.memory.buffer, out, length).fill(0);
            return length;
          },
          blood_ios_place_group(
            book,
            ptr,
            n,
            target,
            mirror,
            ids,
            bytes,
            stamp,
          ) {
            const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
            const uuid = new TextDecoder().decode(
              new Uint8Array(w.memory.buffer, ids, bytes),
            );
            probe.groups.push({
              keys,
              target,
              mirror,
              bytes,
              unique: new Set(uuid.match(/.{36}/g)).size,
            });
            return w.blood_ios_place_group(
              book,
              ptr,
              n,
              target,
              mirror,
              ids,
              bytes,
              stamp,
            );
          },
          blood_ios_today_batch:
            w.blood_ios_today_batch &&
            function (
              book,
              ptr,
              n,
              day,
              mirror,
              label,
              length,
              ids,
              bytes,
              stamp,
            ) {
              const keys = Array.from(new Uint32Array(w.memory.buffer, ptr, n));
              const uuid = new TextDecoder().decode(
                new Uint8Array(w.memory.buffer, ids, bytes),
              );
              probe.batches.push({
                keys,
                day,
                mirror,
                bytes,
                unique: new Set(uuid.match(/.{36}/g)).size,
              });
              return w.blood_ios_today_batch(
                book,
                ptr,
                n,
                day,
                mirror,
                label,
                length,
                ids,
                bytes,
                stamp,
              );
            },
          blood_ios_move(book, first, last, target, place) {
            probe.moves.push([first, last, target, place]);
            return w.blood_ios_move(book, first, last, target, place);
          },
          blood_ios_fold_view(book, root, collapse) {
            probe.folds.push([root, collapse]);
            return probe.refuse
              ? 0
              : w.blood_ios_fold_view(book, root, collapse);
          },
          blood_ios_markdown(book, root, ptr, size) {
            probe.markdown.push(root);
            return w.blood_ios_markdown(book, root, ptr, size);
          },
        },
      },
    };
  };
  let gesture;
  for (const type of ["click", "keydown"])
    document.addEventListener(type, (event) => (gesture = event), true);
  const write = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = (text) => {
    probe.writes.push({
      text,
      gesture: gesture.key || gesture.type,
      trusted: gesture.isTrusted && !!gesture.eventPhase,
    });
    if (probe.deny === "later")
      return new Promise(
        (_, reject) =>
          (probe.reject = () =>
            reject(new DOMException("Denied", "NotAllowedError"))),
      );
    if (probe.deny)
      return Promise.reject(new DOMException("Denied", "NotAllowedError"));
    return write(text);
  };
  const writeItems = navigator.clipboard.write?.bind(navigator.clipboard);
  if (writeItems)
    navigator.clipboard.write = (items) => {
      const trusted = gesture.isTrusted && !!gesture.eventPhase;
      if (probe.deny === "later")
        return new Promise(
          (_, reject) =>
            (probe.reject = () =>
              reject(new DOMException("Denied", "NotAllowedError"))),
        );
      if (probe.deny)
        return Promise.reject(new DOMException("Denied", "NotAllowedError"));
      const written = writeItems(items);
      return Promise.all([
        written,
        items[0].getType("text/plain").then((blob) => blob.text()),
      ]).then(
        ([, text]) => {
          probe.writes.push({ text, trusted });
        },
        (error) => {
          probe.rejected = true;
          throw error;
        },
      );
    };
  // Pause just the completion of the next saved-head read, not the IDB
  // transaction. Releasing it must not revive a canceled Find intent.
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    const read = get.call(this, key);
    if (key[1] === "current" && this.transaction.mode === "readwrite")
      probe.saves++;
    if (
      probe.abortSave &&
      key[1] === "current" &&
      this.transaction.mode === "readwrite"
    ) {
      probe.abortSave = false;
      this.transaction.abort();
    }
    if (probe.hold && key[1] === "current") {
      probe.hold = false;
      const tx = this.transaction;
      tx.addEventListener("complete", (event) => {
        event.stopImmediatePropagation();
        probe.release = () => {
          delete probe.release;
          tx.oncomplete();
        };
      });
    }
    return read;
  };
}

async function check(engine) {
  const touch = engine === webkit,
    name = engine.name();
  const browser = await engine.launch();
  try {
    const groups = process.argv.includes("--groups");
    const completion = process.argv.includes("--complete");
    const edges = process.argv.includes("--edges");
    const format = process.argv.includes("--format");
    const nesting = process.argv.includes("--nest");
    const steps = process.argv.includes("--steps"),
      locks = process.argv.includes("--locks");
    const trash = process.argv.includes("--trash"),
      range = process.argv.includes("--range");
    const batch =
      range ||
      trash ||
      steps ||
      locks ||
      nesting ||
      format ||
      edges ||
      completion ||
      groups ||
      process.argv.includes("--batch");
    const today = batch || process.argv.includes("--today");
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      deviceScaleFactor: 2,
      serviceWorkers: "block",
      timezoneId: today ? "America/Los_Angeles" : undefined,
    });
    // Installed Chromium denies clipboard writes without this grant; WebKit
    // rejects the permission name and needs no grant.
    if (engine === chromium)
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    context.setDefaultTimeout(4000);
    await context.addInitScript(observe);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const file = url.pathname.slice(1) || "index.html";
      return url.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(join(dist, file)) &&
        route.request().method() === "GET"
        ? route.fulfill({ path: join(dist, file) })
        : route.abort();
    });
    const p = await context.newPage();
    if (today) await p.clock.setFixedTime(new Date("2031-08-13T03:00:00Z")); // Tuesday evening locally, Wednesday UTC.
    const url = origin + "/?pilot&local&expedition";
    const press = (el) => (touch ? el.tap() : el.click());
    const button = (name, scope = p) =>
      scope.getByRole("button", { name, exact: true });
    const dialog = (name) => p.getByRole("dialog", { name, exact: true });
    const find = dialog("Find"),
      input = find.getByRole("combobox");
    const open = async () => {
      await press(button("Find"));
      await expect(input).toBeFocused();
    };
    const choose = async (query) => {
      await input.fill(query);
      await input.press("Enter");
    };
    const selected = find.locator("[role=option][aria-selected=true]");
    const actions = find.locator("[data-action]");
    const action = (name) => find.getByRole("option", { name, exact: true });
    const editor = (text) =>
      p.locator("#tree").getByRole("textbox").filter({ hasText: text }).first();
    const dust = editor("Dust cover"),
      archive = editor("Locked archive");
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      expect(
        await p.evaluate(() =>
          [
            ...document.querySelectorAll(
              'dialog[open],#find[open] #matches,#find[open] #filterBar,#find[open] [data-action],#find[open] [data-action="9"] small',
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id),
        ),
      ).toEqual([]);
      if (process.argv.includes("--capture"))
        await p.screenshot({
          path: range
            ? join(__dirname, "captures", `${name}-${tag}.png`)
            : join(
                __dirname,
                "captures",
                `${name}-feedback223-${tag.replace("batch193-", "")}.png`,
              ),
        });
    };
    if (process.argv.includes("--home")) {
      const home = origin + "/?pilot&local&home";
      const saved = () =>
        expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
      await p.goto(origin + "/");
      await saved();
      const fields = p.locator("#tree").getByRole("textbox");
      await expect(fields).toHaveCount(1);
      await expect(fields.first()).toHaveText("");
      await shot("home-empty");
      await fields.first().fill("Saturday plans");
      await fields.first().press("End");
      await fields.first().press("Enter");
      await expect(fields).toHaveCount(2);
      await p.keyboard.press("ArrowUp");
      await expect(fields.first()).toBeFocused();
      await p.keyboard.press("ArrowRight");
      await expect(fields.last()).toBeFocused();
      await fields.last().fill("Pack the camera");
      await fields.last().press("Tab");
      await saved();
      await expect(fields).toHaveText(["Saturday plans", "Pack the camera"]);
      await shot("home-edited");
      const undo = await button("Undo").boundingBox();
      for (let i = 0; i < 2; i++)
        await p.mouse.click(undo.x + undo.width / 2, undo.y + undo.height / 2);
      await expect(fields.last()).toHaveText("");
      await press(button("Redo"));
      await press(button("Redo"));
      await saved();
      await p.goto(url);
      await expect(dust).toBeVisible();
      await p.goto(home);
      await saved();
      await expect(fields).toHaveText(["Saturday plans", "Pack the camera"]);
      await expect(p.locator('.line[data-depth="1"]')).toHaveText(
        /Pack the camera/,
      );
      await press(button("More"));
      await press(button("Bookmarks", dialog("More")));
      await press(button("Done", dialog("Bookmarks")));
      await fields.first().evaluate((field) => {
        field.focus();
        getSelection().selectAllChildren(field);
        getSelection().collapseToEnd();
      });
      await p.keyboard.press("ArrowRight");
      await expect(fields.last()).toBeFocused();
      await p.keyboard.press("ArrowLeft");
      await expect(fields.first()).toBeFocused();
      for (let i = 0; i < 6; i++) await p.keyboard.press("ArrowLeft");
      const column = () =>
        p.evaluate(
          () => getSelection().getRangeAt(0).getBoundingClientRect().left,
        );
      const x = await column();
      await p.keyboard.press("ArrowUp");
      expect(await column()).toBe(x);
      await p.keyboard.press("ArrowDown");
      await expect(fields.last()).toBeFocused();
      expect(Math.abs((await column()) - x)).toBeLessThan(8);
      await p.keyboard.press("ArrowUp");
      await expect(fields.first()).toBeFocused();
      expect(Math.abs((await column()) - x)).toBeLessThan(8);
      await fields.last().press("Shift+Tab");
      await fields.last().evaluate((field) => {
        field.focus();
        getSelection().selectAllChildren(field);
        getSelection().collapseToEnd();
      });
      await fields.last().press("Enter");
      await expect(fields).toHaveText([
        "Saturday plans",
        "Pack the camera",
        "",
      ]);
      await fields.last().fill("Leave early");
      await saved();
      await p.reload();
      const three = ["Saturday plans", "Pack the camera", "Leave early"];
      await expect(fields).toHaveText(three);
      const ids = () =>
        fields.evaluateAll((nodes) =>
          nodes.map((node) => node.closest(".line").dataset.id),
        );
      const before = await ids();
      const startOf = (row) =>
        row.evaluate((field) => {
          field.focus();
          getSelection().selectAllChildren(field);
          getSelection().collapseToStart();
        });
      await fields.nth(1).press("Tab");
      await saved();
      await p.reload();
      await expect(fields).toHaveText(three);
      await startOf(fields.first());
      await p.keyboard.press("Control+Shift+Backspace");
      const deletion = dialog("Delete 2 bullets?");
      await press(button("Cancel", deletion));
      await expect(fields).toHaveText(three);
      await startOf(fields.first());
      await p.keyboard.press("Meta+Shift+Delete");
      await press(button("Delete 2 bullets", deletion));
      await expect(fields).toHaveText([three[2]]);
      await press(button("Undo"));
      await expect(fields).toHaveText(three);
      await startOf(fields.last());
      for (let i = 0; i < 3; i++) await p.keyboard.press("Backspace");
      await expect(fields).toHaveText([three[0], "Pack the cameraLeave early"]);
      await press(button("Undo"));
      await expect(fields).toHaveText(three);
      await press(button("Collapse"));
      await expect(fields).toHaveText([three[0], three[2]]);
      await open();
      await choose("Pack the camera");
      await expect(fields).toHaveText(three);
      await startOf(fields.last());
      await p.keyboard.press("Backspace");
      await expect(fields).toHaveText([three[0], "Pack the cameraLeave early"]);
      await press(button("Undo"));
      await expect(fields).toHaveText(three);
      await press(button("Collapse"));
      await expect(fields).toHaveText([three[0], three[2]]);
      await startOf(fields.last());
      await p.keyboard.press("Backspace");
      await expect(fields).toHaveText(["Saturday plansLeave early"]);
      await press(button("Undo"));
      await press(button("Expand"));
      await expect(fields).toHaveText(three);
      await startOf(fields.nth(1));
      for (let i = 0; i < 3; i++) await p.keyboard.press("Backspace");
      await expect(fields).toHaveText([
        "Saturday plansPack the camera",
        three[2],
      ]);
      await press(button("Undo"));
      await expect(fields).toHaveText(three);
      await press(button("Undo"));
      await press(button("Undo"));
      await fields.nth(1).press("Shift+Tab");
      await saved();
      await p.reload();
      await startOf(fields.nth(1));
      for (const middle of ["-Pack the camera", "Pack the camera"]) {
        await p.keyboard.press("Backspace");
        await expect(fields.nth(1)).toHaveText(middle);
      }
      await p.keyboard.press("Backspace");
      const joined = ["Saturday plansPack the camera", "Leave early"];
      await expect(fields).toHaveText(joined);
      expect(await ids()).toEqual([before[0], before[2]]);
      await p.keyboard.insertText(": ");
      const edited = ["Saturday plans: Pack the camera", "Leave early"];
      await expect(fields).toHaveText(edited);
      await press(button("Undo"));
      await expect(fields).toHaveText(joined);
      await press(button("Undo"));
      await expect(fields).toHaveText(three);
      expect(await ids()).toEqual(before);
      await press(button("Redo"));
      await expect(fields).toHaveText(joined);
      await press(button("Redo"));
      await saved();
      await p.reload();
      await expect(fields).toHaveText(edited);
      await shot("home-joined");
      await fields.first().evaluate((field) => {
        field.focus();
        getSelection().selectAllChildren(field);
        getSelection().collapseToEnd();
      });
      await p.keyboard.press("Enter");
      await expect(fields).toHaveText([edited[0], "", edited[1]]);
      await saved();
      await p.reload();
      await expect(fields).toHaveCount(3);
      await startOf(fields.nth(1));
      await p.keyboard.press("Backspace");
      await expect(fields.nth(1)).toHaveText("-");
      await p.keyboard.press("Backspace");
      await expect(fields.nth(1)).toHaveText("");
      await p.keyboard.press("Backspace");
      await expect(fields).toHaveText(edited);
      await expect(fields.first()).toBeFocused();
      await press(button("Undo"));
      await expect(fields).toHaveText([edited[0], "", edited[1]]);
      await press(button("Redo"));
      await saved();
      await p.reload();
      await expect(fields).toHaveText(edited);
      await fields.last().press("Tab");
      if (!touch) {
        await fields.first().click();
        await fields.last().hover();
        await button("Bullet actions").last().click();
        await press(button("Turn into", dialog("Bullet actions")));
        await press(button("To-do", dialog("Turn into")));
        await expect(
          p.locator('.line[data-depth="1"] .taskCheck'),
        ).toBeVisible();
      }
      await saved();
      await press(button("More"));
      const [picker] = await Promise.all([
        p.waitForEvent("filechooser"),
        press(dialog("More").locator('[aria-label="Import OPML…"]')),
      ]);
      await picker.setFiles({
        name: "Forest.opml",
        mimeType: "text/x-opml",
        buffer: Buffer.from(
          '<opml><body><outline _mirror="tree" text="Old"><outline text="Duplicate"/></outline><outline id="tree" text="Birch"/></body></opml>',
        ),
      });
      await expect(p.locator("#transfer")).toContainText(
        "1 mirror will stay linked",
      );
      await shot("home-import");
      await press(button("Import 2 bullets"));
      await expect(fields).toHaveText(["Imported · Forest", "Birch", "Birch"]);
      await fields.nth(1).fill("Cedar");
      await saved();
      await p.reload();
      await p
        .locator("#tree .line")
        .filter({ hasText: "Imported · Forest" })
        .locator("button.bullet")
        .click();
      await expect(fields).toHaveText(["Imported · Forest", "Cedar", "Cedar"]);
      await shot("home-mirrors");
      await open();
      await expect(button("Actions", find)).toBeVisible();
      expect(errors).toEqual([]);
      console.log(
        name,
        "blank Home, Return, local persistence and sample isolation passed",
      );
      return;
    }
    await p.goto(url);
    await expect(dust).toBeVisible();
    expect(
      await p.evaluate(() => [
        matchMedia("(pointer: coarse)").matches,
        devicePixelRatio,
      ]),
    ).toEqual([touch, 2]);
    if (today) {
      const send = "Send to Today",
        mirror = "Mirror to Today";
      const ready = () =>
        expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
      const tree = p.locator("#tree"),
        receipt = p.locator("#snapshotMoved"),
        more = dialog("More");
      const go = button("Show", receipt),
        day = button("Today's daily note");
      const torch = editor("Red torch"),
        hike = editor("Night hike");
      const key = (field) =>
        field.evaluate((el) => el.closest(".line").dataset.id);
      const original = await key(torch),
        shared = await key(hike);
      const atHome = () => expect(tree).toHaveAttribute("data-root", "0");
      const select = button("Select bullets…", more);
      if (batch) {
        const sheet = dialog("Select bullets"),
          count = sheet.getByRole("status");
        const check = (name) => sheet.getByRole("checkbox", { name });
        const arrange = button("Arrange", sheet),
          allActions = button("Actions", sheet);
        const parked = async () => {
          const panel = sheet.getByRole("group", { name: "Arrange bullets" });
          await expect(panel).toBeFocused();
          const before = await p.evaluate(() => probe.saves),
            size = await count.textContent();
          await p.keyboard.press("Enter");
          await p.keyboard.press("Space");
          await expect(panel).toBeFocused();
          await expect(count).toHaveText(size);
          expect(await p.evaluate(() => probe.saves)).toBe(before);
        };
        const start = async (field, capture = false) => {
          await press(field);
          await press(button("More"));
          if (capture) {
            await expect(select).toBeInViewport();
            await shot("batch193-more");
          }
          await press(select);
          await expect(count).toHaveText("1 selected");
          if (edges) await press(arrange);
        };
        const sendAll = button(send, sheet),
          mirrorAll = button(mirror, sheet),
          cancel = button("Done", sheet);
        const moveTo = button("Move to…", sheet),
          mirrorTo = button("Mirror to…", sheet);
        const extra = button("More", sheet),
          back = button("Back", sheet);
        const backInPlace = async (box) => {
          const actual = await back.boundingBox();
          // The two grid layouts can round a track by 1/64 of a CSS pixel.
          for (const key of ["x", "y", "width", "height"])
            expect(actual[key], key).toBeCloseTo(box[key], 1);
        };
        const copy = button("Copy as Markdown", sheet),
          manual = dialog("Copy Markdown manually");
        const writes = () => p.evaluate(() => probe.writes);
        const copied = async (text, keyboard = false) => {
          const prior = await writes();
          if (keyboard) await copy.press("Enter");
          else await press(copy);
          await expect(sheet.locator("header span")).toHaveText("✓ Copied");
          expect(await writes()).toEqual([...prior, { text, trusted: true }]);
        };
        const calls = () => p.evaluate(() => probe.batches);
        const row = (id) => tree.locator(`.line[data-id="${id}"]`);
        const fields = tree.locator(".line > .rowText > [role=textbox]");
        const pack = editor("Pack the telescope"),
          clean = editor("Clean the lens");
        const packId = await key(pack),
          cleanId = await key(clean);
        const live = tree
          .getByRole("textbox", { name: /^Edit mirror / })
          .filter({ hasText: "Field notes" })
          .first();
        const alias = await key(live),
          source = await key(editor("Field notes"));
        const complete = button("Complete", sheet),
          incomplete = button("Mark incomplete", sheet);
        const turn = button("Turn into", sheet);
        const reachable = async (items) => {
          for (const item of items) {
            await expect(item).toBeInViewport({ ratio: 1 });
            expect(
              await item.evaluate(
                (el) =>
                  el.clientHeight >= 44 &&
                  el.scrollWidth <= el.clientWidth + 1 &&
                  el.scrollHeight <= el.clientHeight + 1,
              ),
            ).toBe(true);
          }
        };
        const mutations = () =>
          p.evaluate(() => ({
            steps: probe.steps,
            locks: probe.locks,
            saves: probe.saves,
          }));
        const stale = async (item) => {
          const before = await mutations();
          const peer = await context.newPage();
          await peer.goto(url);
          await peer
            .getByRole("textbox")
            .filter({ hasText: "Red torch" })
            .fill("Blue torch");
          await expect(peer.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
          await peer.close();
          await p.bringToFront();
          await press(item);
          await expect(p.locator("#captureToast")).toContainText(
            "saved outline changed",
          );
          await expect(sheet).toBeHidden();
          expect(await mutations()).toEqual(before);
        };
        if (range) {
          const all = button("Select all on page", sheet),
            undo = button("Undo selection move", sheet);
          const night = check("Night hike"),
            red = check("Red torch"),
            spare = check("Spare");
          const last = check("batteries"),
            parent = check("Pack the telescope"),
            child = check("Clean the lens");
          const viewport = p.viewportSize();
          const focused = async (item, n) => {
            await expect(count).toHaveText(`${n} selected`);
            await expect(item).toBeChecked();
            await expect(item).toBeFocused();
            await expect(item).toBeInViewport({ ratio: 1 });
            await expect(
              sheet.locator('[role=checkbox][tabindex="0"]'),
            ).toHaveCount(1);
          };
          const keypress = async (key, item, n) => {
            await p.keyboard.press(key);
            await focused(item, n);
          };
          const caret = (field, at) =>
            field.evaluate((el, at) => {
              el.focus();
              getSelection().collapse(
                document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(),
                at,
              );
            }, at);
          const textSelection = () => p.evaluate(() => String(getSelection()));
          const escape = async (field) => {
            await p.keyboard.press("Escape");
            await expect(sheet).toBeHidden();
            await expect(field).toBeFocused();
            expect(await textSelection()).toBe("");
          };
          const appendAfterEscape = async (field, title) => {
            await p.keyboard.press("Escape");
            await p.keyboard.type("!");
            await expect(field).toHaveText(title + "!");
            await expect(field).toBeFocused();
            await ready();
            await p.keyboard.press("Control+z");
            await expect(field).toHaveText(title);
            await ready();
          };
          const nativeKeys = async (field) => {
            await press(field);
            for (const key of [
              "Shift+ArrowUp",
              "ControlOrMeta+a",
              "ControlOrMeta+a",
            ]) {
              await p.keyboard.press(key);
              await expect(sheet).toBeHidden();
              await expect(field).toBeFocused();
            }
            expect(await textSelection()).toBe(await field.textContent());
          };
          await ready();
          await caret(torch, 4);
          await p.keyboard.press("Meta+a");
          await keypress("Meta+a", red, 1);
          await appendAfterEscape(torch, "Red torch");
          for (const mod of ["Control", "Meta"]) {
            await caret(torch, 4);
            await p.keyboard.press(mod + "+a");
            await expect(torch).toBeFocused();
            expect(await textSelection()).toBe("Red torch");
            await keypress(mod + "+a", red, 1);
            await keypress(mod + "+a", last, 9);
            await escape(editor("batteries"));
          }
          await caret(torch, 4);
          await keypress("Shift+ArrowUp", red, 1);
          await keypress("Shift+ArrowUp", night, 2);
          await appendAfterEscape(hike, "Night hike");
          await expect(torch).toHaveText("Red torch");
          await caret(torch, 4);
          await torch.dispatchEvent("compositionstart");
          await p.keyboard.press("Shift+ArrowDown");
          await p.keyboard.press("Control+a");
          await p.keyboard.press("Control+a");
          await expect(sheet).toBeHidden();
          await torch.dispatchEvent("compositionend");
          await caret(live, 2);
          await keypress("Shift+ArrowDown", check(/Field notes.*Mirror/), 1);
          await escape(live);
          await press(button("Show mirror children").first());
          const firstChild = p
            .getByRole("group", { name: "Mirror children" })
            .getByRole("textbox")
            .first();
          await caret(firstChild, 0);
          await p.keyboard.press("ArrowLeft");
          await expect(live).toBeFocused();
          await p.keyboard.press("ArrowRight");
          await expect(firstChild).toBeFocused();
          await nativeKeys(
            p
              .getByRole("group", { name: "Mirror children" })
              .getByRole("textbox")
              .filter({ hasText: "Dust cover" }),
          );
          await press(button("Hide mirror children"));
          await caret(live, 2);
          await p.keyboard.press("ArrowDown");
          await expect(archive).toBeFocused();
          await p.keyboard.press("ArrowUp");
          await expect(live).toBeFocused();
          await caret(clean, 2);
          await keypress("Shift+ArrowDown", child, 1);
          await check("Dust cover").click({ modifiers: ["Shift"] });
          await focused(check(/Field notes.*Source/), 5);
          await expect(parent).toBeChecked();
          await expect(child).toBeDisabled();
          await expect(check("Dust cover")).toBeDisabled();
          await expect(night).not.toBeChecked();
          await keypress("Shift+ArrowDown", check(/Field notes.*Mirror/), 4);
          await escape(live);
          const archiveId = await key(archive);
          await caret(live, 2);
          await keypress("Shift+ArrowDown", check(/Field notes.*Mirror/), 1);
          await keypress("Shift+ArrowDown", check("Locked archive"), 2);
          await escape(row(archiveId).locator(".bullet"));
          await start(hike);
          await focused(night, 1);
          const before = await mutations();
          await keypress("Shift+ArrowUp", parent, 2);
          await expect(child).toBeDisabled();
          await expect(sheet.getByText("3 with children")).toBeVisible();
          await keypress("Shift+ArrowDown", night, 1);
          await expect(child).toBeEnabled();
          await expect(sheet.getByText("3 with children")).toBeHidden();
          await keypress("Shift+ArrowDown", red, 2);
          if (!touch) await p.mouse.move(0, 0);
          await reachable([all]);
          await shot("range-pair");
          await press(spare);
          await press(red);
          await p.keyboard.press("Shift+ArrowDown");
          await expect(count).toHaveText("2 selected");
          await expect(night).toBeChecked();
          await expect(spare).toBeChecked();
          await expect(red).not.toBeChecked();
          await expect(sheet.getByRole("alert")).toContainText(/Shift/);
          // Restore a consecutive pair manually, picking its first row last.
          await press(night);
          await press(red);
          await keypress("Shift+ArrowDown", spare, 1);
          await keypress("Shift+ArrowUp", red, 2);
          await keypress("Control+a", last, 9);
          await expect(child).toBeDisabled();
          await expect(check(/Field notes.*Mirror/)).toBeChecked();
          await expect(check("Locked archive")).toBeChecked();
          await expect(all).toBeDisabled();
          await keypress("Shift+ArrowUp", spare, 8);
          await expect(all).toBeEnabled();
          await press(last);
          await expect(all).toBeDisabled();
          await press(last);
          await expect(all).toBeEnabled();
          await keypress("Meta+a", last, 9);
          await expect(all).toBeDisabled();
          await expect(sheet.getByText("14 with children")).toBeVisible();
          await expect(moveTo).toBeDisabled();
          await expect(moveTo).toHaveAccessibleDescription(
            /destination outside/,
          );
          await expect(sheet.locator("#selectBulletsHelp")).toContainText(
            "destination outside",
          );
          await shot("range-all");
          await p.setViewportSize({ width: 466, height: 288 });
          await reachable([all, cancel]);
          await focused(last, 9);
          await p.setViewportSize({ width: 320, height: 568 });
          await reachable([all, cancel, extra, copy, moveTo, complete]);
          const fourVisible = () =>
            expect
              .poll(() =>
                sheet.getByRole("checkbox").evaluateAll((items) => {
                  const list = items[0].parentNode.getBoundingClientRect();
                  return items.filter((item) => {
                    const box = item.getBoundingClientRect();
                    return box.top >= list.top && box.bottom <= list.bottom;
                  }).length;
                }),
              )
              .toBeGreaterThanOrEqual(4);
          await fourVisible();
          await shot("range-narrow");
          const moreBox = await extra.boundingBox();
          await press(extra);
          await reachable([turn, mirrorTo, sendAll, mirrorAll, back]);
          await backInPlace(moreBox);
          await fourVisible();
          await shot("range-more");
          await press(back);
          await p.setViewportSize(viewport);
          await press(cancel);
          await expect(row(shared).locator(".bullet")).toBeFocused();
          await start(clean);
          await keypress("Shift+ArrowUp", parent, 1);
          await expect(child).toBeDisabled();
          await press(cancel);
          expect(await mutations()).toEqual(before);
          await start(hike);
          await keypress("Shift+ArrowDown", red, 2);
          await p.keyboard.press("Control+Shift+ArrowUp");
          await expect(undo).toBeEnabled();
          await ready();
          await focused(red, 2);
          await expect(night).toBeChecked();
          await press(button("Move to bottom", sheet));
          await expect(sheet.locator("header span")).toHaveText(
            "Moved to bottom",
          );
          await ready();
          await p.setViewportSize({ width: 320, height: 568 });
          await reachable([all, undo, cancel]);
          await shot("range-moved");
          await p.setViewportSize(viewport);
          await p.keyboard.press("Shift+ArrowDown");
          await expect(undo).toBeEnabled();
          await p.keyboard.press("Meta+z");
          await expect(sheet.locator("header span")).toHaveText("Move undone");
          await ready();
          await focused(red, 2);
          await keypress("Shift+ArrowUp", night, 1);
          await expect(undo).toBeHidden();
          await press(cancel);
          const text = row(original)
            .locator('[contenteditable="plaintext-only"]')
            .first();
          const wrapped = "Long passage ".repeat(48) + "end";
          await text.fill(wrapped);
          await ready();
          for (const direction of ["Up", "Down"]) {
            await caret(text, 300);
            await p.keyboard.press("Arrow" + direction);
            await expect(text).toBeFocused();
            await caret(text, 300);
            await p.keyboard.press("Shift+Arrow" + direction);
            await expect(text).toBeFocused();
            expect((await textSelection()).length).toBeGreaterThan(0);
            await caret(text, direction === "Up" ? 3 : wrapped.length - 2);
            await keypress(
              "Shift+Arrow" + direction,
              check(/^Long passage/),
              1,
            );
            await escape(text);
          }
          await text.fill("");
          await ready();
          await keypress("Control+a", check("Untitled"), 1);
          await escape(text);
          await p.keyboard.type("[[");
          await expect(text).toHaveAttribute(
            "aria-activedescendant",
            /choice-/,
          );
          await p.keyboard.press("Shift+ArrowDown");
          await expect(text).toBeFocused();
          await expect(sheet).toBeHidden();
          await p.keyboard.press("Escape");
          await ready();
          // Use a real imported outline. The title occupies slot 0, so #78
          // and #79 are on opposite sides of the first 80-row window.
          await press(button("More"));
          const [file] = await Promise.all([
            p.waitForEvent("filechooser"),
            press(button("Open synthetic JSON…", more)),
          ]);
          const seed = JSON.parse(
            readFileSync(join(dist, "Expedition.dfo")).subarray(8),
          ).find((row) => row.text === "Night hike");
          const many = Array.from({ length: 201 }, (_, i) => ({
            ...seed,
            parentId: "page",
            id: "r" + i,
            prevSiblingId: i ? "r" + (i - 1) : null,
            text: "Row " + i,
            completed: i === 199,
          }));
          many.unshift({
            ...seed,
            id: "page",
            prevSiblingId: null,
            text: "Notebook",
          });
          await file.setFiles({
            name: "Range.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(many)),
          });
          await Promise.all([
            p.waitForURL(/copy=/),
            press(button("Open as copy")),
          ]);
          await ready();
          const numbered = (i) => check(new RegExp(`^Row ${i}$`));
          await start(editor("Notebook"));
          await keypress("Shift+ArrowDown", numbered(0), 1);
          await press(cancel);
          await press(tree.locator(".line .bullet").first());
          await expect(tree).not.toHaveAttribute("data-root", "0");
          await nativeKeys(editor("Notebook"));
          await start(editor(/^Row 0$/));
          await keypress("Shift+ArrowUp", numbered(0), 1);
          await press(numbered(0));
          await press(numbered(78));
          await keypress("Shift+ArrowDown", numbered(79), 2);
          await expect(sheet.getByRole("checkbox")).toHaveCount(80);
          await press(all);
          await expect(sheet.getByRole("alert")).toContainText("200");
          await expect(count).toHaveText("2 selected");
          await keypress("Shift+ArrowUp", numbered(78), 1);
          await press(cancel);
          await press(button("More"));
          await press(button("Show completed", more));
          await start(editor(/^Row 0$/));
          await press(all);
          await focused(numbered(200), 200);
          await expect(all).toBeDisabled();
          await expect(numbered(199)).toHaveCount(0);
          await keypress("Shift+ArrowUp", numbered(198), 199);
          await expect(all).toBeEnabled();
          await expect(numbered(200)).not.toBeChecked();
          await press(cancel);
          await caret(editor(/^Row 0$/), 2);
          await keypress("Shift+ArrowDown", numbered(0), 1);
          await keypress("Control+a", numbered(200), 200);
          await escape(editor(/^Row 200$/));
          await expect(editor(/^Row 200$/)).toBeInViewport();
          await p.reload();
          await ready();
          const refuseCaret = async () => {
            await p.keyboard.press("Escape");
            await expect(p.locator("#selectBullets")).toHaveCount(0);
            await expect(tree.locator("[contenteditable]:focus")).toHaveCount(
              0,
            );
            expect(await textSelection()).toBe("");
          };
          // An input arriving after blur advances the real local revision
          // without changing the anchor's DOM, URL or physical identity.
          const other = row(await key(editor(/^Row 1$/)))
            .locator("[contenteditable]")
            .first();
          await caret(editor(/^Row 0$/), 2);
          await keypress("Shift+ArrowDown", numbered(0), 1);
          await other.evaluate((el) => {
            el.textContent = "Late input";
            el.dispatchEvent(
              new InputEvent("input", {
                inputType: "insertText",
                bubbles: true,
              }),
            );
          });
          await ready();
          await refuseCaret();
          await p.reload();
          await ready();
          await expect(editor("Late input")).toBeVisible();
          // The preference can change in another tab while a modal defers
          // the physical projection. Do not pin an about-to-be-hidden row.
          await press(button("More"));
          await press(button("Show completed", more));
          await caret(editor(/^Row 0$/), 2);
          await keypress("Shift+ArrowDown", numbered(0), 1);
          await press(button("Next bullets", sheet));
          await press(button("Next bullets", sheet));
          await numbered(199).click({ modifiers: ["Shift"] });
          await focused(numbered(199), 200);
          const peer = await context.newPage();
          await peer.goto(url);
          await press(button("More", peer));
          await press(button("Show completed", peer));
          await peer.close();
          await p.bringToFront();
          await refuseCaret();
          await caret(editor(/^Row 0$/), 2);
          await keypress("Shift+ArrowUp", numbered(0), 1);
          await p.evaluate(() =>
            history.replaceState({}, "", location.href + "&sync"),
          );
          await refuseCaret();
          await p.goto(url + "&sync");
          await nativeKeys(dust);
          expect(errors).toEqual([]);
          console.log(
            name,
            "selection ladder, caret return, visual edges, IME, suggestions, Shift-click across parents, manual gaps, movement, paging, zoom, mirrors, sync guard and touch passed",
          );
          return;
        }
        if (trash) {
          const remove = button("Move to Trash…", sheet),
            prompt = dialog("Move to Trash?");
          const confirm = button("Move to Trash", prompt),
            stop = button("Cancel", prompt);
          const feedback = sheet.getByRole("alert"),
            state = p.locator("#localState"),
            bin = dialog("Trash");
          const viewport = p.viewportSize();
          const log = () =>
            p.evaluate(() => ({
              offers: probe.offers,
              commits: probe.trashes,
              saves: probe.saves,
            }));
          const openBin = async () => {
            await press(button("More"));
            await press(button("Trash…", more));
          };
          const chooseBranches = button("Select branches", bin),
            together = button("Restore together", bin);
          const branch = (name) =>
              bin.getByRole("checkbox", { name, exact: true }),
            summary = bin.getByRole("status");
          const restores = () =>
            p.evaluate(() => ({ calls: probe.restores, saves: probe.saves }));
          const visibility = async () => {
            await press(button("More"));
            await press(button("Show completed", more));
          };
          const preview = async () => {
            await press(remove);
            await expect(confirm).toBeEnabled();
            await expect(stop).toBeFocused();
          };
          const denied = async (pattern) => {
            await press(remove);
            await expect(feedback).toContainText(pattern);
            await expect(prompt).toBeHidden();
            await expect(remove).toBeFocused();
            await expect(count).toHaveText("1 selected");
          };
          const imported = async (nodes) => {
            await p.goto(url);
            await ready();
            await press(button("More"));
            const [file] = await Promise.all([
              p.waitForEvent("filechooser"),
              press(button("Open synthetic JSON…", more)),
            ]);
            await file.setFiles({
              name: "Camp.json",
              mimeType: "application/json",
              buffer: Buffer.from(JSON.stringify(nodes)),
            });
            await Promise.all([
              p.waitForURL(/copy=/),
              press(button("Open as copy")),
            ]);
            await ready();
          };
          const seed = JSON.parse(
            readFileSync(join(dist, "Expedition.dfo")).subarray(8),
          ).find((n) => n.text === "Night hike");
          const node = (
            id,
            text,
            parentId = null,
            prevSiblingId = null,
            collapsed = false,
          ) => ({ ...seed, id, text, parentId, prevSiblingId, collapsed });
          await ready();
          await visibility();
          await start(hike);
          await expect(remove).toHaveCount(0);
          const hidden = sheet.getByText(
            "For Trash: Done → More → Show completed.",
          );
          await expect(hidden).toBeInViewport({ ratio: 1 });
          await p.setViewportSize({ width: 466, height: 288 });
          await press(extra);
          await expect(hidden).toBeInViewport({ ratio: 1 });
          await expect(remove).toHaveCount(0);
          await shot("trash-hidden-completed");
          expect((await log()).offers).toEqual([]);
          await press(cancel);
          await p.setViewportSize(viewport);
          await visibility();
          await start(archive);
          await denied("Unlock");
          await shot("trash-protected");
          await press(cancel);
          await start(live);
          await denied("Unlock");
          await shot("trash-mirror");
          await press(cancel);
          expect((await log()).commits).toEqual([]);
          await imported([
            node("a", "Camp"),
            node("b", "Tent", "a", null, true),
            node("c", "Canvas", "b", null, true),
            node("d", "Pole", "c"),
            node("e", "Lantern", "a", "b"),
            node("f", "Compass", "a", "e"),
            node("g", "String", null, "a"),
          ]);
          const tent = editor("Tent"),
            lantern = editor("Lantern"),
            camp = editor("Camp"),
            compass = editor("Compass");
          const campId = await key(camp),
            tentId = await key(tent),
            lanternId = await key(lantern),
            compassId = await key(compass);
          await start(camp);
          await press(check("String"));
          await press(remove);
          await expect(feedback).toContainText("Leave at least one bullet");
          await expect(count).toHaveText("2 selected");
          await press(cancel);
          await press(row(campId).locator(".bullet"));
          await expect(tree).toHaveAttribute("data-root", campId);
          await start(camp);
          await denied("below the page title");
          await press(cancel);
          await start(lantern);
          await press(check("Tent"));
          await expect(check("Canvas")).toHaveCount(0);
          await expect(count).toHaveText("2 selected");
          await expect(sheet.getByText("4 with children")).toBeVisible();
          const before = await log();
          await remove.dispatchEvent("click");
          await expect(prompt).toBeHidden();
          expect(await log()).toEqual(before);
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            await expect(remove).toBeHidden();
            await expect(extra).toBeInViewport();
            const box = await extra.boundingBox(),
              offers = (await log()).offers;
            const x = box.x + box.width / 2,
              y = box.y + box.height / 2;
            const tapAgain = () =>
              touch ? p.touchscreen.tap(x, y) : p.mouse.click(x, y);
            await tapAgain();
            await tapAgain();
            await expect(prompt).toBeHidden();
            await expect(extra).toBeVisible();
            expect((await log()).offers).toEqual(offers);
            await press(extra);
            await expect(back).toBeInViewport();
            await backInPlace(box);
            await reachable([remove, cancel]);
            await expect(sheet.getByRole("button").last()).toHaveAccessibleName(
              "Move to Trash…",
            );
            for (const name of ["Tent", "Lantern"])
              await expect(check(name)).toBeInViewport({ ratio: 1 });
            await shot("trash-selection-" + tag);
            await preview();
            await reachable([stop, confirm]);
            await expect(prompt).toHaveAccessibleDescription(
              /2 selected · 4 bullets.*2 bullets are hidden in folded branches.*restore branches/,
            );
            await shot("trash-confirm-" + tag);
            await confirm.dispatchEvent("click");
            await expect(prompt).toBeVisible();
            if (height < 360) await press(stop);
            else await p.keyboard.press("Enter");
            await expect(remove).toBeFocused();
            await expect(count).toHaveText("2 selected");
            await press(back);
          }
          await p.setViewportSize(viewport);
          await preview();
          await p.evaluate(() => (probe.hold = true));
          await press(confirm);
          await p.waitForFunction(() => !!probe.release);
          await press(stop);
          await expect(remove).toBeFocused();
          await preview();
          await p.evaluate(() => probe.release());
          await expect(confirm).toBeEnabled();
          expect((await log()).commits).toEqual([]);
          expect((await log()).saves).toBe(before.saves);
          await p.evaluate(() => (probe.expire = true));
          await press(confirm);
          await expect(feedback).toContainText("preview expired");
          await expect(count).toHaveText("2 selected");
          expect((await log()).saves).toBe(before.saves);
          await p.evaluate(() => (probe.expire = false));
          await preview();
          const previewed = await log(),
            offer = previewed.offers.at(-1);
          expect(offer).toMatchObject({
            status: 1,
            view: +campId,
            filtered: 0,
            keys: [+tentId, +lanternId],
          });
          expect(offer.info).toHaveLength(7);
          expect(offer.info.slice(0, 4)).toEqual([2, 4, 2, +compassId]);
          if (touch) await press(confirm);
          else await confirm.press("Enter");
          const removed = async () => {
            await expect(receipt).toContainText("Moved 4 bullets to Trash");
            await ready();
            await expect(row(compassId)).toBeFocused();
            await expect(tent).toHaveCount(0);
            await expect(lantern).toHaveCount(0);
            await expect(row(compassId)).toHaveAccessibleDescription(
              "Moved 4 bullets to Trash",
            );
            await expect(tree).toHaveAttribute("data-root", campId);
          };
          await removed();
          const committed = await log();
          expect(committed.offers).toEqual(previewed.offers);
          expect(committed.commits).toHaveLength(2);
          expect(committed.commits.at(-1)).toEqual({
            keys: [+tentId, +lanternId],
            view: +campId,
            filtered: 0,
            info: offer.info,
            key: +compassId,
          });
          expect(committed.saves).toBe(before.saves + 1);
          await shot("trash-receipt");
          await p.keyboard.press("Enter");
          await removed();
          await press(button("Undo removal", receipt));
          await expect(row(tentId).locator(".bullet")).toBeFocused();
          await ready();
          await expect(button("Undo")).toBeDisabled();
          await expect(editor("Canvas")).toHaveCount(0);
          await expect(lantern).toBeVisible();
          await visibility();
          await press(button("Redo"));
          await expect(p.locator("#captureToast")).toContainText(
            "Show completed on",
          );
          await expect(tent).toBeVisible();
          await visibility();
          await press(button("Redo"));
          await removed();
          expect((await log()).commits).toEqual(committed.commits);
          await press(button("View Trash", receipt));
          await expect(bin).toContainText("2 branches · 4 removed bullets");
          await press(button("Cancel", bin));
          await p.reload();
          await ready();
          await expect(tent).toHaveCount(0);
          await expect(lantern).toHaveCount(0);
          await expect(compass).toBeVisible();
          await press(button("More"));
          await press(button("Trash…", more));
          await expect(bin.locator("article strong")).toHaveText([
            "Lantern",
            "Tent",
          ]);
          await shot("trash-reopened");
          await expect(bin.locator("article").last()).toContainText(
            /Lantern first.*select both/i,
          );
          await expect(bin).not.toContainText("The order changed");
          await expect(bin.locator("article").first()).not.toContainText(
            /select both/i,
          );
          const initial = await restores();
          await p.setViewportSize({ width: 320, height: 568 });
          if (touch) await press(chooseBranches);
          else await chooseBranches.press("Enter");
          await expect(branch("Lantern")).toBeFocused();
          await expect(
            bin.getByRole("checkbox", { checked: true }),
          ).toHaveCount(0);
          await expect(button("Add to end of list", bin)).toHaveCount(0);
          await expect(together).toBeDisabled();
          await branch("Tent").dispatchEvent("click");
          await expect(branch("Tent")).not.toBeChecked();
          if (touch) await press(branch("Lantern"));
          else await p.keyboard.press("Space");
          await expect(together).toBeDisabled();
          expect(await restores()).toEqual(initial);
          if (touch) await press(branch("Tent"));
          else {
            await p.keyboard.press("Tab");
            await expect(branch("Tent")).toBeFocused();
            await p.keyboard.press("Space");
          }
          await expect(summary).toContainText(
            /2 selected · 4 bullets.*original positions/i,
          );
          await expect(together).toBeEnabled();
          await reachable([branch("Tent"), together, button("Cancel", bin)]);
          await shot("trash-together");
          const offered = await restores();
          expect(offered.saves).toBe(initial.saves);
          expect(offered.calls).toEqual([
            { keys: [+lanternId, +tentId], key: +tentId, commit: 0 },
          ]);
          await together.dispatchEvent("click");
          await expect(bin).toBeVisible();
          expect(await restores()).toEqual(offered);
          await p.evaluate(() => (probe.hold = true));
          await press(together);
          await p.waitForFunction(() => !!probe.release);
          await press(button("Cancel", bin));
          await p.evaluate(() => probe.release());
          await openBin();
          await press(chooseBranches);
          await expect(
            bin.getByRole("checkbox", { checked: true }),
          ).toHaveCount(0);
          expect(await restores()).toEqual(offered);
          await press(branch("Tent"));
          await press(branch("Lantern"));
          await p.evaluate(() => (probe.hold = true));
          await press(together);
          await p.waitForFunction(() => !!probe.release);
          await press(branch("Lantern"));
          await p.evaluate(() => probe.release());
          await expect(together).toBeDisabled();
          expect((await restores()).calls.some((call) => call.commit)).toBe(
            false,
          );
          await press(branch("Lantern"));
          await p.setViewportSize({ width: 466, height: 288 });
          await reachable([
            branch("Lantern"),
            branch("Tent"),
            together,
            button("Cancel", bin),
          ]);
          await shot("trash-together-short");
          if (touch) await press(together);
          else await together.press("Enter");
          await expect(bin).toBeHidden();
          await p.setViewportSize(viewport);
          await ready();
          await expect(fields).toHaveText([
            "Camp",
            "Tent",
            "Lantern",
            "Compass",
            "String",
          ]);
          await expect(receipt).toContainText("Restored 2 branches");
          const restored = await restores();
          expect(restored.saves).toBe(initial.saves + 1);
          expect(restored.calls.filter((call) => call.commit)).toEqual([
            { keys: [+tentId, +lanternId], key: +tentId, commit: 1 },
          ]);
          await press(button("Undo restore", receipt));
          await expect(fields).toHaveText(["Camp", "Compass", "String"]);
          await ready();
          await expect(row(await key(camp)).locator(".bullet")).toBeFocused();
          await expect(button("Undo")).toBeDisabled();
          await press(button("Redo"));
          await expect(fields).toHaveText([
            "Camp",
            "Tent",
            "Lantern",
            "Compass",
            "String",
          ]);
          await ready();
          await press(button("Undo"));
          await expect(fields).toHaveText(["Camp", "Compass", "String"]);
          await ready();
          await openBin();
          await expect(bin.locator("article strong")).toHaveText([
            "Lantern",
            "Tent",
          ]);
          await press(button("Restore", bin).first());
          await expect(lantern).toBeVisible();
          await ready();
          await press(button("More"));
          await press(button("Trash…", more));
          await press(button("Restore", bin));
          await ready();
          await expect(fields).toHaveText([
            "Camp",
            "Tent",
            "Lantern",
            "Compass",
            "String",
          ]);
          await expect(editor("Canvas")).toHaveCount(0);
          await press(
            row(await key(tent)).getByRole("button", {
              name: "Expand",
              exact: true,
            }),
          );
          await expect(editor("Canvas")).toBeVisible();
          await expect(editor("Pole")).toHaveCount(0);
          await ready();
          await imported([
            node("a", "Camp"),
            node("b", "Tent", "a"),
            node("c", "Lantern", "a", "b"),
            node("d", "Compass", "a", "c"),
            node("e", "Tail", null, "a"),
          ]);
          await start(tent);
          await press(check("Lantern"));
          await press(check("Compass"));
          await preview();
          await press(confirm);
          await ready();
          await openBin();
          await expect(bin.locator("article").last()).toContainText(
            /Lantern.*missing neighbors/i,
          );
          await press(chooseBranches);
          await press(branch("Tent"));
          await expect(summary).toContainText("Also select Lantern");
          await press(branch("Lantern"));
          await expect(summary).toContainText("Also select Compass");
          await expect(together).toBeDisabled();
          await shot("trash-chain");
          await press(branch("Lantern"));
          const needed = button("Select 2 needed branches", bin);
          await expect(needed).toBeVisible();
          await shot("trash-needed");
          const fill = (el) =>
            el.evaluate((node) => getComputedStyle(node).backgroundColor);
          expect(await fill(branch("Lantern"))).not.toBe(
            await fill(branch("Tent")),
          );
          await p.setViewportSize({ width: 466, height: 288 });
          await reachable([needed, button("Cancel", bin)]);
          await shot("trash-needed-short");
          await needed.dispatchEvent("click");
          await expect(branch("Compass")).not.toBeChecked();
          await press(needed);
          await expect(
            bin.getByRole("checkbox", { checked: true }),
          ).toHaveCount(3);
          await p.setViewportSize(viewport);
          await expect(together).toBeEnabled();
          await expect(together).not.toBeFocused();
          await expect(summary).not.toContainText("Also select");
          await expect(bin.getByText(/missing neighbors/)).toBeHidden();
          await press(together);
          await ready();
          await expect(fields).toHaveText([
            "Camp",
            "Tent",
            "Lantern",
            "Compass",
            "Tail",
          ]);
          const many = [
            node("a", "Folded", null, null, true),
            node("z", "Survivor", null, "a"),
          ];
          for (let i = 0; i < 29; i++)
            many.push(
              node("x" + i, "Child " + i, "a", i ? "x" + (i - 1) : null),
            );
          await imported(many);
          await start(editor("Folded"));
          await denied("30 total");
          await press(cancel);
          await imported([
            node("a", "Home base"),
            node("b", "Night hike", null, "a"),
            node("c", "Red torch", null, "b"),
            node("d", "Tail", null, "c"),
          ]);
          const pick = async () => {
            await start(torch);
            await press(check("Night hike"));
            await preview();
          };
          const reload = button("Reload"),
            backup = button("Back up…", state),
            retry = button("Retry", state);
          const failed = async (race, action = "Move to Trash") => {
            await expect(state).toHaveAttribute(
              "data-state",
              race ? "stale" : "error",
            );
            await expect(receipt).toBeHidden();
            await expect(state).toContainText(`${action} didn’t save.`);
            await expect(state).toContainText(
              race
                ? "Back up this tab before reloading. Reloading opens the other tab’s copy and discards this tab’s edits."
                : "Retry or Back up before leaving",
            );
            for (const item of ["Undo", "Redo"])
              await expect(button(item)).toBeDisabled();
            const before = await log();
            await p.keyboard.press("Control+z");
            await p.keyboard.press("Control+Shift+z");
            expect(await log()).toEqual(before);
            await expect(p.locator("#captureToast")).toBeHidden();
            await expect(reload).toHaveCount(0);
            await reachable(race ? [backup] : [retry, backup]);
            if (race) await expect(retry).toHaveCount(0);
            await press(backup);
            const dialogBackup = dialog("Back up outline");
            await expect(dialogBackup).toBeVisible();
            await press(button("Cancel", dialogBackup));
          };
          await pick();
          await p.evaluate(() => (probe.abortSave = true));
          await press(confirm);
          await failed(false);
          await shot("trash-save-error");
          await p.evaluate(() => (probe.abortSave = true));
          await press(retry);
          await failed(false);
          await press(retry);
          await ready();
          await expect(receipt).toContainText("Moved 2 bullets to Trash");
          await expect(state).not.toContainText("Trash");
          expect((await log()).commits).toHaveLength(1);
          await expect(button("Undo")).toBeEnabled();
          await p.evaluate(() => (probe.abortSave = true));
          await press(button("Undo removal", receipt));
          await expect(torch).toBeVisible();
          await failed(false, "Undo");
          await shot("trash-undo-error");
          await press(retry);
          await ready();
          await expect(button("Redo")).toBeEnabled();
          await p.evaluate(() => (probe.abortSave = true));
          await press(button("Redo"));
          await failed(false);
          await press(retry);
          await ready();
          await press(button("Undo removal", receipt));
          await expect(torch).toBeVisible();
          await ready();
          // An unrelated dirty checkpoint must never acquire a destructive reload path or Trash-specific failure text.
          await p.evaluate(() => (probe.abortSave = true));
          await editor("Tail").fill("Tail draft");
          await expect(state).toHaveAttribute("data-state", "error");
          await expect(state).not.toContainText("Trash");
          await expect(button("Undo")).toBeEnabled();
          await start(torch);
          await press(remove);
          await expect(feedback).toContainText("Unsaved edits");
          await expect(reload).toHaveCount(0);
          await press(cancel);
          await expect(editor("Tail draft")).toBeVisible();
          await press(retry);
          await ready();
          const write = async (text) => {
            const peer = await context.newPage();
            await peer.goto(p.url());
            await peer
              .getByRole("textbox")
              .filter({ hasText: "Tail" })
              .fill(text);
            await expect(peer.locator("#localState")).toHaveAttribute(
              "data-state",
              "saved",
            );
            await peer.close();
            await p.bringToFront();
          };
          await pick();
          const prior = await log();
          await write("Tail revised");
          await press(confirm);
          const outdated = dialog("Nothing moved to Trash"),
            dismiss = button("Cancel", outdated);
          await expect(outdated).toContainText("saved outline changed");
          await expect(outdated).not.toContainText("Close this preview");
          await expect(dismiss).toBeFocused();
          await expect(confirm).toHaveCount(0);
          await reachable([reload, dismiss]);
          expect(await log()).toEqual(prior);
          await shot("trash-stale");
          await reload.dispatchEvent("click");
          await expect(outdated).toBeVisible();
          await p.keyboard.press("Enter");
          await expect(count).toHaveText("2 selected");
          await expect(remove).toBeFocused();
          await press(remove);
          await expect(outdated).toBeVisible();
          expect(await log()).toEqual(prior);
          const location = p.url();
          await p.evaluate(() =>
            history.replaceState({}, "", location.href + "&sync"),
          );
          await press(reload);
          await expect(reload).toHaveCount(0);
          await expect(outdated).toContainText("Keep this tab open");
          await p.evaluate(
            (url) => history.replaceState({}, "", url),
            location,
          );
          await press(dismiss);
          await press(cancel);
          // A saved head with no dirty book can still have a pending Quick add draft.
          const quick = dialog("Quick add"),
            draft = quick.getByRole("textbox");
          await p.keyboard.press("q");
          await draft.fill("Keep this unsaved draft");
          await press(button("Keep draft", quick));
          await start(torch);
          await press(remove);
          await expect(feedback).toContainText(
            "Copy your Quick add draft separately.",
          );
          await expect(reload).toHaveCount(0);
          await shot("trash-draft");
          await press(cancel);
          await p.keyboard.press("q");
          await expect(draft).toHaveValue("Keep this unsaved draft");
          await draft.fill("");
          await press(button("Close", quick));
          await press(day);
          const entry = p.locator("#emptyDay textarea");
          await entry.fill("Daily draft only");
          await press(button("Keep draft & go Home"));
          await start(torch);
          await press(remove);
          await expect(feedback).toContainText(
            "Copy your daily drafts separately.",
          );
          await expect(reload).toHaveCount(0);
          await shot("trash-daily-draft");
          await press(cancel);
          await press(button("Review entry"));
          await expect(entry).toHaveValue("Daily draft only");
          await entry.fill("");
          await press(button("Back"));
          await start(torch);
          await press(remove);
          await Promise.all([p.waitForEvent("load"), press(reload)]);
          await ready();
          await expect(editor("Tail revised")).toBeVisible();
          // A peer wins after our final head read but before the write lock.
          await p.keyboard.press("q");
          await draft.fill("Separate from the backup");
          await press(button("Keep draft", quick));
          await pick();
          await p.evaluate(() => (probe.hold = true));
          await press(confirm);
          await p.waitForFunction(() => !!probe.release);
          await write("Tail wins");
          await p.evaluate(() => probe.release());
          await expect(state).toHaveAttribute("data-state", "stale");
          await failed(true);
          await expect(state).toContainText(
            "Copy your Quick add draft separately.",
          );
          await shot("trash-race");
          for (const size of [
            { width: 320, height: 568 },
            { width: 466, height: 288 },
          ]) {
            await p.setViewportSize(size);
            await reachable([backup]);
            await shot("trash-race-" + size.width);
          }
          await p.setViewportSize(viewport);
          // Typing still works locally. Undo it, then only the blocked removal is behind us.
          await editor("Tail revised").fill("Tail in this tab");
          await press(button("Undo"));
          await expect(editor("Tail revised")).toBeVisible();
          await expect(button("Undo")).toBeDisabled();
          await press(button("Redo"));
          await expect(editor("Tail in this tab")).toBeVisible();
          await expect(state).toHaveAttribute("data-state", "stale");
          await expect(reload).toHaveCount(0);
          await p.reload();
          await ready();
          await expect(editor("Tail wins")).toBeVisible();
          await expect(hike).toBeVisible();
          await expect(torch).toBeVisible();
          await press(button("More"));
          await press(button("Trash…", more));
          await expect(bin).toContainText("Trash is empty.");
          await press(button("Cancel", bin));
          // An older removal depends on a later one on its left. The unrelated
          // folded branch is a real choice too, never a substitute for its neighbor.
          await imported([
            node("base", "Base"),
            node("walk", "Night hike", null, "base"),
            node("lamp", "Red torch", null, "walk"),
            node("end", "Tail", null, "lamp"),
            node("a", "Folded", null, "end", true),
            ...many.slice(2, 29),
          ]);
          await start(torch);
          await press(check("Folded"));
          await preview();
          await press(confirm);
          await expect(torch).toHaveCount(0);
          await ready();
          await start(hike);
          await preview();
          await press(confirm);
          await expect(hike).toHaveCount(0);
          await ready();
          await press(button("More"));
          await press(button("Scribble", more));
          await openBin();
          const dependency = bin
            .locator("article")
            .filter({ hasText: "Red torch" });
          await expect(dependency).toContainText(
            /Night hike first.*select both/i,
          );
          await expect(
            dependency.locator("small bdi").filter({ hasText: "Night hike" }),
          ).toHaveCSS("font-family", /Redacted Script/);
          await press(button("Cancel", bin));
          await press(button("More"));
          await press(
            more.getByRole("button", { name: /^Scribble/, pressed: true }),
          );
          await openBin();
          await press(chooseBranches);
          await press(branch("Red torch"));
          await press(branch("Folded"));
          await expect(together).toBeDisabled();
          await expect(summary).toContainText(/29 bullets.*limit/);
          await expect(branch("Night hike")).not.toBeChecked();
          expect((await restores()).calls.at(-1).key).toBe(0);
          await press(branch("Night hike"));
          await expect(together).toBeDisabled();
          await expect(summary).toContainText(/30 bullets.*29/);
          await press(branch("Folded"));
          await expect(together).toBeEnabled();
          const valid = await restores();
          await p.evaluate(() => (probe.refuseRestore = true));
          await press(together);
          await expect(summary).toContainText(
            /Nothing restored.*one at a time/,
          );
          await expect(together).toBeDisabled();
          expect((await restores()).saves).toBe(valid.saves);
          await expect(
            bin.getByRole("checkbox", { checked: true }),
          ).toHaveCount(2);
          await press(branch("Night hike"));
          await press(branch("Night hike"));
          await expect(together).toBeEnabled();
          const fresh = await restores();
          await write("Tail changed");
          await press(together);
          await expect(bin.getByRole("alert")).toContainText(
            "saved outline changed",
          );
          expect(await restores()).toEqual(fresh);
          await press(button("Cancel", bin));
          await p.reload();
          await ready();
          await openBin();
          await press(chooseBranches);
          await press(branch("Night hike"));
          await press(branch("Red torch"));
          await p.evaluate(() => (probe.hold = true));
          await press(together);
          await p.waitForFunction(() => !!probe.release);
          await write("Tail saved elsewhere");
          await p.evaluate(() => probe.release());
          await failed(true, "Restore");
          await shot("trash-restore-race");
          await p.reload();
          await ready();
          await expect(fields).toHaveText(["Base", "Tail saved elsewhere"]);
          await openBin();
          await press(chooseBranches);
          await press(branch("Night hike"));
          await press(branch("Red torch"));
          await p.evaluate(() => (probe.abortSave = true));
          await press(together);
          await failed(false, "Restore");
          await shot("trash-restore-error");
          await press(retry);
          await ready();
          await expect(receipt).toContainText("Restored 2 branches");
          await expect(button("Undo")).toBeEnabled();
          await p.reload();
          await ready();
          await expect(fields).toHaveText([
            "Base",
            "Night hike",
            "Red torch",
            "Tail saved elsewhere",
          ]);
          await openBin();
          await expect(bin.locator("article strong")).toHaveText(["Folded"]);
          await expect(chooseBranches).toHaveCount(0);
          await p.evaluate(() => (probe.hold = true));
          await press(button("Restore", bin));
          await p.waitForFunction(() => !!probe.release);
          await write("Tail newer");
          await p.evaluate(() => probe.release());
          await failed(true, "Restore");
          await shot("trash-single-restore-race");
          await p.reload();
          await ready();
          await expect(editor("Tail newer")).toBeVisible();
          await expect(editor("Folded")).toHaveCount(0);
          await imported([
            node("a", "Base"),
            { ...node("m", "Old title", null, "a"), mirrorOf: "s" },
            node("b", "Tent", null, "m"),
            node("s", "Headlamp", null, "b"),
            node("kid", "Battery", "s"),
          ]);
          const mirrored = tree
            .getByRole("textbox", { name: /^Edit mirror / })
            .first();
          await start(mirrored);
          await press(check("Tent"));
          await preview();
          await expect(prompt).toContainText(
            "Includes one mirror. Its source stays.",
          );
          await shot("trash-mixed");
          await press(confirm);
          await expect(receipt).toContainText("Moved 2 bullets");
          await ready();
          await expect(fields).toHaveText(["Base", "Headlamp", "Battery"]);
          await p.reload();
          await ready();
          await editor("Headlamp").fill("New headlamp");
          await ready();
          await openBin();
          await press(chooseBranches);
          await press(branch("New headlamp"));
          await press(branch("Tent"));
          await shot("trash-live-source");
          await press(together);
          await expect(receipt).toContainText("Restored 2 branches");
          await ready();
          await expect(fields).toHaveText([
            "Base",
            "New headlamp",
            "Tent",
            "New headlamp",
            "Battery",
          ]);
          await expect(mirrored).toHaveText("New headlamp");
          await press(button("Undo restore", receipt));
          await expect(fields).toHaveText(["Base", "New headlamp", "Battery"]);
          expect(errors).toEqual([]);
          console.log(
            name,
            "group Trash, explicit exact recovery, both neighbor hints, Scribble, folded limits, keyboard/touch, refusal, cancellation, Undo/Redo, reopen, single restore, Retry and competing writer passed",
          );
          return;
        }
        if (locks) {
          const openLocks = button("Locks…", sheet),
            confirm = dialog("Change locks?"),
            stop = button("Cancel", confirm);
          const lock = button("Lock 2 sources", confirm),
            unlock = button("Unlock 1 source", confirm);
          const undo = async () => {
            await press(button("Undo lock change", receipt));
            await expect(receipt).toBeHidden();
            await ready();
          };
          const originalField = editor("Shared itinerary"),
            mirror = check(/Field notes.*Mirror/);
          const field = (id) => row(id).getByRole("textbox").first();
          const viewport = p.viewportSize();
          await ready();
          await start(originalField);
          await press(openLocks);
          await expect(confirm).toContainText("No locks can be changed");
          await expect(confirm.getByRole("button")).toHaveCount(1);
          await press(stop);
          await press(cancel);
          await start(live);
          await press(check("Locked archive"));
          await press(check("Pack the telescope"));
          const before = await mutations();
          await openLocks.dispatchEvent("click");
          await expect(confirm).toBeHidden();
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            await press(extra);
            await reachable([turn, mirrorTo, sendAll, mirrorAll, back]);
            await reachable([openLocks, cancel]);
            await shot("locks-actions-" + tag);
            await press(openLocks);
            await expect(stop).toBeFocused();
            await expect(confirm).toHaveAccessibleDescription(
              /3 selected.*hidden children and mirrors/,
            );
            await expect(lock).toHaveAccessibleDescription(
              "Skip 1 source. Also lock 3 bullets outside selected branches through mirrors.",
            );
            await expect(unlock).toHaveAccessibleDescription(
              "Skip 2 sources. Also unlock 2 bullets outside selected branches through mirrors.",
            );
            await reachable([lock, unlock, stop]);
            await shot("locks-confirm-" + tag);
            await lock.dispatchEvent("click");
            await expect(confirm).toBeVisible();
            await press(stop);
            await expect(openLocks).toBeFocused();
            await expect(count).toHaveText("3 selected");
            await press(back);
          }
          await p.setViewportSize(viewport);
          await press(check(/Field notes.*Source/));
          await press(openLocks);
          await expect(confirm).toHaveAccessibleDescription(/^4 selected/);
          await expect(lock).toHaveAccessibleDescription(
            "Skip 1 source. No changes outside selected branches.",
          );
          await shot("locks-deduplicated");
          await p.keyboard.press("Escape");
          await expect(openLocks).toBeFocused();
          await press(check(/Field notes.*Source/));
          await press(openLocks);
          await p.evaluate(() => (probe.hold = true));
          await press(lock);
          await p.waitForFunction(() => !!probe.release);
          await press(stop);
          await expect(openLocks).toBeFocused();
          await press(openLocks);
          await p.evaluate(() => probe.release());
          await expect(confirm).toBeVisible();
          expect(await mutations()).toEqual(before);
          await press(lock);
          await expect(receipt).toContainText(
            "Locked 2 sources. 3 bullets outside selected branches changed. Skipped 1.",
          );
          await ready();
          expect((await mutations()).locks).toEqual([
            {
              keys: [+alias, +(await key(archive)), +packId],
              key: +alias,
              action: 1,
            },
          ]);
          for (const item of [
            field(alias),
            field(source),
            dust,
            pack,
            clean,
            archive,
          ])
            await expect(item).not.toBeEditable();
          await expect(hike).toBeEditable();
          await shot("locks-receipt");
          await undo();
          for (const item of [field(alias), field(source), dust, pack, clean])
            await expect(item).toBeEditable();
          await expect(archive).not.toBeEditable();
          await expect(button("Undo")).toBeDisabled();
          await press(button("Redo"));
          await expect(receipt).toContainText("Locked 2 sources");
          await expect(clean).not.toBeEditable();
          await undo();
          await start(archive);
          await press(mirror);
          await press(check("Pack the telescope"));
          await press(openLocks);
          if (touch) await press(unlock);
          else await unlock.press("Enter");
          await expect(receipt).toContainText(
            "Unlocked 1 source. 2 bullets outside selected branches changed. Skipped 2.",
          );
          await ready();
          await expect(originalField).toBeEditable();
          await expect(archive).toBeEditable();
          await shot("locks-unlocked");
          await undo();
          await expect(originalField).not.toBeEditable();
          await expect(archive).not.toBeEditable();
          await press(button("Redo"));
          await expect(originalField).toBeEditable();
          await ready();
          await p.reload();
          await ready();
          await expect(archive).toBeEditable();
          await expect(originalField).toBeEditable();
          await start(live);
          await press(check("Pack the telescope"));
          await press(openLocks);
          await stale(lock);
          await expect(confirm).toBeHidden();
          expect(errors).toEqual([]);
          console.log(
            name,
            "lock scope, outside mirrors, skips, inherited protection, cancellation, Undo/Redo, reload, stale guards and touch passed",
          );
          return;
        }
        if (steps) {
          const up = button("Move up", sheet),
            down = button("Move down", sheet);
          const indent = button("Indent", sheet),
            outdent = button("Outdent", sheet);
          const top = button("Move to top", sheet),
            bottom = button("Move to bottom", sheet);
          const undo = button("Undo selection move", sheet),
            redo = button("Redo selection move", sheet);
          const night = check("Night hike"),
            red = check("Red torch"),
            spare = await key(editor("Spare"));
          const viewport = p.viewportSize();
          const order = () =>
            tree
              .locator(".line")
              .evaluateAll((lines) =>
                lines.map((el) => [el.dataset.id, +el.dataset.depth]),
              );
          const before = await order(),
            rest = before.filter(([id]) => id !== shared && id !== original);
          const at = (id, depth) => {
            const result = rest.slice();
            result.splice(
              result.findIndex(([key]) => key === id),
              0,
              [shared, depth],
              [original, depth],
            );
            return result;
          };
          const raised = at(packId, 0),
            nested = at(spare, 1),
            first = at(cleanId, 1),
            crossed = at(await key(editor("batteries")), 1);
          const state = async (expected) => {
            await expect.poll(order).toEqual(expected);
            await ready();
            await expect(count).toHaveText("2 selected");
            for (const item of [night, red]) {
              await expect(item).toBeChecked();
              await expect(item).toBeInViewport({ ratio: 1 });
            }
          };
          // A tap in the editor can follow its inline note link. Check the
          // physical bullet from inside the selection sheet on both engines.
          await ready();
          await start(hike);
          await press(night);
          await press(check("Read Field notes"));
          await press(arrange);
          await atHome();
          await expect(check("Read Field notes")).toBeChecked();
          await expect(sheet.getByRole("alert")).toHaveText(
            "Unlock the parent first.",
          );
          const guidance = sheet.getByRole("alert"),
            neutral = await sheet
              .locator("p")
              .first()
              .evaluate((el) => getComputedStyle(el).color);
          await expect(guidance).toHaveCSS("color", neutral);
          await expect(up).toHaveAccessibleDescription(
            "Unlock the parent first.",
          );
          await shot("steps-locked-parent");
          await press(cancel);
          await start(hike);
          await press(check("Dust cover"));
          await press(arrange);
          await expect(sheet.getByRole("alert")).toHaveText(
            "Choose bullets with the same parent.",
          );
          await press(check("Dust cover"));
          await press(check("Spare"));
          for (const item of [up, down, indent, outdent, top, bottom])
            await expect(item).toHaveAccessibleDescription(
              "Select the bullets in between, too.",
            );
          await expect(sheet.getByRole("alert")).toHaveText(
            "Select the bullets in between, too.",
          );
          await shot("steps-gap");
          await expect(up).toBeDisabled();
          await expect(down).toBeDisabled();
          await p.keyboard.press("Meta+Shift+ArrowDown");
          await expect(guidance).not.toHaveCSS("color", neutral);
          await expect(sheet.getByRole("alert")).toHaveText(
            "Move down: Select the bullets in between, too.",
          );
          await press(check("Spare"));
          await press(red);
          await expect(up).toHaveAttribute(
            "aria-keyshortcuts",
            /Control\+Shift\+ArrowUp/,
          );
          const prior = await mutations();
          await up.dispatchEvent("click");
          await sheet.dispatchEvent("keydown", {
            ctrlKey: true,
            shiftKey: true,
            key: "ArrowUp",
          });
          await p.evaluate(() => (probe.hold = true));
          await press(up);
          await p.waitForFunction(() => !!probe.release);
          await press(red);
          await press(red);
          await p.evaluate(() => probe.release());
          await state(before);
          expect(await mutations()).toEqual(prior);
          await press(allActions);
          await p.keyboard.press("Control+Shift+ArrowUp");
          await state(raised);
          await expect(night).toBeFocused();
          expect((await mutations()).steps).toEqual([
            {
              keys: [+shared, +original],
              key: +shared,
              action: 1,
              hideCompleted: 0,
              viewRoot: 0,
            },
          ]);
          await p.keyboard.press("Meta+Shift+ArrowDown");
          await state(before);
          await expect(night).toBeFocused();
          await press(indent);
          await state(nested);
          await press(top);
          await state(first);
          if (touch) await press(down);
          else await down.press("Space");
          await state(nested);
          await expect(down).toBeFocused();
          await expect(down).toHaveAccessibleDescription(
            "Down moves under “Spare”.",
          );
          expect(await p.evaluate(() => probe.hint)).toEqual({
            keys: [+shared, +original],
            after: [+shared, +original],
            key: +spare,
          });
          await shot("steps-before-crossing");
          await p.keyboard.press("Space");
          await state(crossed);
          await expect(sheet.locator("p")).toHaveText(
            "Now under “Spare”. Up moves under “Pack the telescope + lens”. Down moves under “batteries”.",
          );
          await shot("steps-across-parent");
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            await press(up);
            await state(nested);
            await expect(up).toBeFocused();
            await reachable([
              up,
              down,
              indent,
              outdent,
              top,
              bottom,
              allActions,
              undo,
              redo,
              cancel,
            ]);
            await shot("steps-" + tag);
            await press(undo);
            await state(crossed);
          }
          await p.setViewportSize(viewport);
          for (const expected of [
            nested,
            first,
            nested,
            before,
            raised,
            before,
          ]) {
            await press(undo);
            await state(expected);
          }
          await expect(undo).toBeDisabled();
          for (const expected of [
            raised,
            before,
            nested,
            first,
            nested,
            crossed,
          ]) {
            await press(redo);
            await state(expected);
          }
          await press(cancel);
          await press(button("Undo"));
          await expect.poll(order).toEqual(nested);
          await ready();
          await p.reload();
          await ready();
          await expect.poll(order).toEqual(nested);
          await press(row(packId).locator(".bullet"));
          await expect(tree).toHaveAttribute("data-root", packId);
          await start(hike);
          await press(red);
          await press(arrange);
          await expect(down).toBeDisabled();
          await expect(down).toHaveAccessibleDescription(
            "Zoom out to move beyond this page.",
          );
          await press(up);
          await expect(up).toBeDisabled();
          await expect(up).toHaveAccessibleDescription(
            "Zoom out to move beyond this page.",
          );
          await ready();
          await parked();
          expect((await mutations()).steps.at(-1).viewRoot).toBe(+packId);
          await shot("steps-zoom");
          await press(undo);
          await ready();
          await press(cancel);
          await press(button("Back"));
          await atHome();
          await press(button("More"));
          await press(button("Show completed", more));
          await expect(editor("Check the weather")).toHaveCount(0);
          await start(dust);
          await press(arrange);
          await expect(up).toBeDisabled();
          await expect(up).toHaveAccessibleDescription("No earlier position.");
          await expect(down).toHaveAccessibleDescription(
            "A mirror can’t be a parent. Try Actions → Move to…",
          );
          await expect(guidance).toHaveCSS("color", neutral);
          await shot("steps-mirror");
          await press(allActions);
          await expect(moveTo).toBeEnabled();
          await press(cancel);
          await start(hike);
          await press(red);
          await press(arrange);
          await press(up);
          await expect(up).toBeDisabled();
          expect((await mutations()).steps.at(-1).hideCompleted).toBe(1);
          await ready();
          await stale(down);
          expect(errors).toEqual([]);
          console.log(
            name,
            "steps, keyboard, mixed history, parent crossing, zoom, hidden sibling, cancellation, persistence, stale guards and touch passed",
          );
          return;
        }
        if (format) {
          const marker = dialog("Turn into"),
            stop = button("Cancel", marker);
          const task = button("To-do", marker),
            paragraph = button("Paragraph", marker),
            numbered = button("Numbered list", marker);
          const changes = () => p.evaluate(() => probe.formats);
          const undo = async () => {
            await press(button("Undo formatting", receipt));
            await expect(receipt).toBeHidden();
            await ready();
          };
          const redo = async () => {
            await press(button("Redo"));
            await expect(receipt).toBeVisible();
            await ready();
          };
          const summary = async (item, detail, enabled = true) => {
            await expect(item).toHaveAccessibleDescription(detail);
            await expect(item).toBeEnabled({ enabled });
          };
          await ready();
          await press(torch);
          await press(button("More"));
          await press(button("Turn into", more));
          await expect(button("Bullet", marker)).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          await press(stop);
          await start(archive);
          await press(turn);
          await expect(button("Bullet", marker)).toHaveCount(0);
          await expect(marker).toHaveAccessibleDescription("1 selected.");
          for (const item of [task, paragraph, numbered])
            await summary(item, "Skip 1 locked", false);
          await press(stop);
          await expect(count).toHaveText("1 selected");
          await press(check("Locked archive"));
          await expect(turn).toBeDisabled();
          await press(check("Locked archive"));
          await press(check("Night hike"));
          await press(check("Pack the telescope"));
          const child = check("Clean the lens");
          await expect(child).toBeDisabled();
          await expect(child).toHaveAccessibleDescription(
            /not Complete or Turn into/,
          );
          await expect(child.getByText("With parent")).toBeVisible();
          await expect(count).toHaveText("3 selected");
          await shot("format-selection");
          await press(turn);
          await expect(marker).toHaveAccessibleDescription("3 selected.");
          await summary(task, "Change 1 · 1 already a to-do · Skip 1 locked");
          for (const item of [numbered, paragraph])
            await summary(item, "Change 2 · Skip 1 locked");
          await shot("format-plan");
          await numbered.dispatchEvent("click");
          expect(await changes()).toEqual([]);
          await p.evaluate(() => (probe.hold = true));
          await press(numbered);
          await p.waitForFunction(() => !!probe.release);
          await press(stop);
          await expect(turn).toBeFocused();
          await press(turn);
          await p.evaluate(() => probe.release());
          await expect(marker).toBeVisible();
          expect(await changes()).toEqual([]);
          await p.keyboard.press("Escape");
          const viewport = p.viewportSize();
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            await press(extra);
            await reachable([mirrorTo, sendAll, mirrorAll, back]);
            await reachable([turn, cancel]);
            await shot("format-" + tag);
            await press(turn);
            await reachable([task, paragraph, numbered, stop]);
            await shot("format-choices-" + tag);
            await press(stop);
            await expect(count).toHaveText("3 selected");
            await press(back);
          }
          await p.setViewportSize(viewport);
          await press(turn);
          if (touch) await press(numbered);
          else {
            await task.press("ArrowUp");
            await expect(numbered).toBeFocused();
            await numbered.press("Enter");
          }
          await expect(receipt).toContainText(
            "Changed 2 bullets to Numbered list. Skipped 1 protected bullet.",
          );
          await ready();
          expect(await changes()).toEqual([
            {
              keys: [+(await key(archive)), +shared, +packId],
              key: +packId,
              action: 4,
            },
          ]);
          await expect(row(packId).locator(".bullet")).toHaveText("1.");
          await expect(row(shared).locator(".bullet")).toHaveText("2.");
          await expect(row(cleanId).locator(".bullet")).toHaveText("");
          await expect(archive).not.toBeEditable();
          await shot("format-receipt");
          await undo();
          await expect(button("Undo")).toBeDisabled();
          await expect(row(packId).locator(".taskCheck")).toHaveCount(1);
          await expect(row(shared).locator(".bullet")).toHaveText("");
          await redo();
          await expect(row(shared).locator(".bullet")).toHaveText("2.");
          await undo();
          await start(live);
          await press(check(/Field notes.*Source/));
          await press(check("Night hike"));
          await press(check("Locked archive"));
          await press(check("Pack the telescope"));
          await press(turn);
          await expect(marker).toHaveAccessibleDescription(
            "5 selected. Mirrors update together and count once.",
          );
          await summary(
            task,
            "Change 2 + mirrors · 1 already a to-do · Skip 1 locked",
          );
          await summary(
            paragraph,
            "Change 2 · 1 already a paragraph · Skip 1 locked",
          );
          await summary(numbered, "Change 3 + mirrors · Skip 1 locked");
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            await reachable([task, paragraph, numbered, stop]);
            await shot("format-locked-mirror-" + tag);
          }
          await p.setViewportSize(viewport);
          await press(stop);
          await press(check("Locked archive"));
          await press(check("Pack the telescope"));
          await press(turn);
          await summary(paragraph, "Change 1 · 1 already a paragraph");
          await summary(task, "Change 2 + mirrors");
          await shot("format-mirrors");
          await press(task);
          await expect(receipt).toContainText(
            "Changed 2 bullets to To-do. Mirrors updated.",
          );
          for (const id of [alias, source, shared])
            await expect(row(id).locator(".taskCheck")).toHaveCount(1);
          await expect(row(await key(dust)).locator(".taskCheck")).toHaveCount(
            0,
          );
          await undo();
          await expect(row(source)).toHaveAttribute("data-marker", "paragraph");
          await expect(row(alias)).toHaveAttribute("data-marker", "paragraph");
          await start(pack);
          await press(turn);
          await summary(task, "1 already a to-do", false);
          await numbered.press("ArrowDown");
          await expect(paragraph).toBeFocused();
          await press(paragraph);
          await expect(receipt).toContainText("Changed 1 bullet to Paragraph");
          await ready();
          await p.reload();
          await ready();
          await expect(row(packId)).toHaveAttribute("data-marker", "paragraph");
          await expect(row(packId).locator(".taskCheck")).toHaveCount(0);
          // Floating selection formatting: Bold keeps the selection through
          // Undo, Link cancel restores it, and touch gets 44px hit targets.
          const bar = p.getByRole("toolbar", { name: "Format selection" }),
            selected = () => p.evaluate(() => String(getSelection()));
          await press(torch);
          if (touch)
            await p.evaluate(() => {
              Object.defineProperty(visualViewport, "height", {
                configurable: true,
                value: 422,
              });
              visualViewport.dispatchEvent(new Event("resize"));
            });
          await p.keyboard.press("ControlOrMeta+a");
          await expect(bar).toBeVisible();
          expect(await selected()).toBe("Red torch");
          if (touch) {
            const boxes = await bar.getByRole("button").evaluateAll((els) =>
              els.map((el) => {
                const box = el.getBoundingClientRect();
                return [box.width, box.height];
              }),
            );
            expect(boxes).toHaveLength(7);
            expect(boxes.every(([w, h]) => w >= 44 && h >= 44)).toBe(true);
          }
          await shot("selection-format");
          await press(button("Bold", bar));
          await expect(torch).toHaveText("**Red torch**");
          await expect(button("Bold", bar)).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          expect(await selected()).toBe("Red torch");
          await ready();
          await press(button("Undo"));
          await expect(torch).toHaveText("Red torch");
          await expect(button("Bold", bar)).toHaveAttribute(
            "aria-pressed",
            "false",
          );
          expect(await selected()).toBe("Red torch");
          await press(button("Link", bar));
          await expect(p.locator("#url")).toBeVisible();
          await expect(p.locator("#label")).toHaveValue("Red torch");
          await press(p.locator("#cancel"));
          await expect(bar).toBeVisible();
          await expect(torch).toHaveText("Red torch");
          expect(await selected()).toBe("Red torch");
          await p.evaluate(() => getSelection().collapseToEnd());
          await expect(bar).toBeHidden();
          if (touch)
            await p.evaluate(() => {
              delete visualViewport.height;
              visualViewport.dispatchEvent(new Event("resize"));
            });
          await start(torch);
          await press(check("Night hike"));
          await press(turn);
          const prior = await changes();
          const peer = await context.newPage();
          await peer.goto(url);
          await peer
            .getByRole("textbox")
            .filter({ hasText: "Red torch" })
            .fill("Blue torch");
          await expect(peer.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
          await peer.close();
          await p.bringToFront();
          await press(task);
          await expect(p.locator("#captureToast")).toContainText(
            "saved outline changed",
          );
          await expect(marker).toBeHidden();
          await expect(sheet).toBeHidden();
          expect(await changes()).toEqual(prior);
          expect(errors).toEqual([]);
          console.log(
            name,
            "grouped Turn into, counts, skips, mirror deduplication, covered child, cancellation, Undo/Redo, persistence, stale protection and touch passed",
          );
          return;
        }
        if (nesting) {
          const indent = button("Indent", sheet),
            outdent = button("Outdent", sheet);
          const top = button("Move to top", sheet),
            bottom = button("Move to bottom", sheet);
          const undo = button("Undo selection move", sheet),
            redo = button("Redo selection move", sheet);
          const night = check("Night hike"),
            red = check("Red torch");
          const calls = () => p.evaluate(() => probe.nests);
          const viewport = p.viewportSize();
          const order = () =>
            tree
              .locator(".line")
              .evaluateAll((lines) =>
                lines.map((el) => [el.dataset.id, +el.dataset.depth]),
              );
          const before = await order();
          const under = before.map(([id, depth]) => [
            id,
            [shared, original].includes(id) ? 1 : depth,
          ]);
          const atTop = under.filter(([id]) => id !== cleanId);
          atTop.splice(atTop.findIndex(([id]) => id === original) + 1, 0, [
            cleanId,
            1,
          ]);
          const state = async (expected) => {
            await expect.poll(order).toEqual(expected);
            await ready();
            await expect(count).toHaveText("2 selected");
            for (const item of [night, red]) {
              await expect(item).toBeChecked();
              await expect(item).toBeInViewport({ ratio: 1 });
            }
          };
          await ready();
          await start(live);
          await press(arrange);
          await expect(indent).toBeDisabled();
          await expect(outdent).toBeDisabled();
          await expect(indent).toHaveAccessibleDescription(
            "Deselect mirrors to change levels.",
          );
          await expect(sheet.getByRole("alert")).toHaveText(
            "Indent: Deselect mirrors to change levels.",
          );
          await expect(outdent).toHaveAccessibleDescription(
            "Already at the top level.",
          );
          await shot("nest-mirror");
          await press(cancel);
          await start(hike);
          await p.keyboard.press("Tab");
          await expect(copy).toBeFocused();
          await p.keyboard.press("Shift+Tab");
          await expect(night).toBeFocused();
          await press(check("Spare"));
          await press(arrange);
          await expect(indent).toBeDisabled();
          await expect(outdent).toBeDisabled();
          await press(check("Spare"));
          await press(red);
          await expect(indent).toBeEnabled();
          await expect(outdent).toBeDisabled();
          await expect(indent).toHaveAttribute(
            "aria-keyshortcuts",
            /Control\+\]/,
          );
          await indent.dispatchEvent("click");
          await sheet.dispatchEvent("keydown", { key: "]", ctrlKey: true });
          await p.keyboard.press("Control+[");
          await expect(sheet.getByRole("alert")).toHaveText(
            "Outdent: Already at the top level.",
          );
          expect(await calls()).toEqual([]);
          for (const reason of ["toggle", "escape"]) {
            await p.evaluate(() => (probe.hold = true));
            await press(indent);
            await p.waitForFunction(() => !!probe.release);
            if (reason === "toggle") {
              await press(red);
              await press(red);
            } else {
              await p.keyboard.press("Escape");
              await expect(arrange).toBeFocused();
            }
            await p.evaluate(() => probe.release());
            await state(before);
            expect(await calls()).toEqual([]);
          }
          await press(arrange);
          await p.evaluate(() => (probe.refuseNest = true));
          await press(indent);
          await expect(sheet.getByRole("alert")).toContainText("Nothing moved");
          await state(before);
          await expect(undo).toHaveCount(0);
          await p.evaluate(() => (probe.refuseNest = false));
          await press(allActions);
          await shot("nest-start");
          if (touch) {
            await press(arrange);
            await press(indent);
          } else await p.keyboard.press("Control+]");
          await state(under);
          await expect(touch ? indent : night).toBeFocused();
          await expect(outdent).toBeEnabled();
          await shot("nest-indented");
          expect((await calls()).at(-1)).toEqual({
            keys: [+shared, +original],
            key: +shared,
            action: 1,
            hideCompleted: 0,
            viewRoot: 0,
          });
          await press(top);
          await state(atTop);
          await expect(indent).toBeDisabled();
          await expect(outdent).toBeEnabled();
          if (touch) await press(outdent);
          else await p.keyboard.press("Meta+[");
          await state(before);
          await expect(outdent).toBeDisabled();
          if (touch) await parked();
          else await expect(night).toBeFocused();
          await press(undo);
          await state(atTop);
          await expect(undo).toBeFocused();
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            await state(atTop);
            await reachable([
              indent,
              outdent,
              top,
              bottom,
              allActions,
              undo,
              redo,
              cancel,
            ]);
            await shot("nest-" + tag);
            await press(outdent);
            await state(before);
            await parked();
            await expect(redo).toBeDisabled();
            await press(undo);
            await state(atTop);
          }
          await p.setViewportSize(viewport);
          await p.keyboard.press("Control+z");
          await state(under);
          await press(undo);
          await state(before);
          await expect(undo).toBeDisabled();
          await expect(redo).toBeFocused();
          await p.keyboard.press("Control+Shift+z");
          await state(under);
          await press(redo);
          await state(atTop);
          await press(redo);
          await state(before);
          await expect(redo).toBeDisabled();
          await press(undo);
          await state(atTop);
          await press(red);
          await expect(undo).toHaveCount(0);
          await p.keyboard.press("Control+z");
          await expect(sheet.getByRole("alert")).toContainText("Choose Done");
          expect(await order()).toEqual(atTop);
          await press(cancel);
          await expect(row(shared).locator(".bullet")).toBeFocused();
          await press(button("Undo"));
          await expect.poll(order).toEqual(under);
          await press(button("Undo"));
          await expect.poll(order).toEqual(before);
          await expect(button("Undo")).toBeDisabled();
          await press(button("Redo"));
          await expect.poll(order).toEqual(under);
          await ready();
          await p.reload();
          await ready();
          await expect.poll(order).toEqual(under);
          await shot("nest-reloaded");
          await press(row(packId).locator(".bullet"));
          await expect(tree).toHaveAttribute("data-root", packId);
          await start(hike);
          await press(red);
          await press(arrange);
          await expect(outdent).toBeDisabled();
          await expect(indent).toBeEnabled();
          await p.keyboard.press("Meta+[");
          await expect(tree).toHaveAttribute("data-root", packId);
          expect(await calls()).toEqual([]);
          await expect(sheet.getByRole("alert")).toHaveText(
            "Outdent: Zoom out to move beyond this page.",
          );
          await press(indent);
          await expect(row(shared)).toHaveAttribute("data-depth", "1");
          await expect(outdent).toBeEnabled();
          await ready();
          await parked();
          expect((await calls()).at(-1).viewRoot).toBe(+packId);
          await shot("nest-zoom");
          await press(outdent);
          await expect(row(shared)).toHaveAttribute("data-depth", "0");
          await expect(outdent).toBeDisabled();
          await expect(tree).toHaveAttribute("data-root", packId);
          await ready();
          await press(cancel);
          await press(button("Back"));
          await atHome();
          await press(button("More"));
          await press(button("Show completed", more));
          await expect(editor("Check the weather")).toHaveCount(0);
          await start(dust);
          await press(arrange);
          await expect(indent).toBeDisabled();
          await expect(outdent).toBeEnabled();
          await expect(indent).toHaveAccessibleDescription(
            "Turn on Show completed to see the destination.",
          );
          await p.keyboard.press("Control+]");
          await expect(sheet.getByRole("alert")).toHaveText(
            "Indent: Turn on Show completed to see the destination.",
          );
          await shot("nest-hidden-target");
          await press(outdent);
          await expect(row(await key(dust))).toHaveAttribute("data-depth", "0");
          expect((await calls()).at(-1).hideCompleted).toBe(1);
          await press(undo);
          await expect(row(await key(dust))).toHaveAttribute("data-depth", "1");
          await ready();
          await press(cancel);
          await start(hike);
          await press(red);
          await press(arrange);
          await expect(outdent).toBeEnabled();
          const prior = await calls();
          await p.evaluate(() => (probe.hold = true));
          await press(outdent);
          await p.waitForFunction(() => !!probe.release);
          await p.evaluate(() => {
            history.replaceState({}, "", location.href + "&sync");
            probe.release();
          });
          await expect(sheet).toBeHidden();
          expect(await calls()).toEqual(prior);
          await p.evaluate((url) => history.replaceState({}, "", url), url);
          await start(hike);
          await press(red);
          await press(arrange);
          const peer = await context.newPage();
          await peer.goto(url);
          await peer
            .getByRole("textbox")
            .filter({ hasText: "Red torch" })
            .fill("Blue torch");
          await expect(peer.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
          await peer.close();
          await p.bringToFront();
          await press(outdent);
          await expect(p.locator("#captureToast")).toContainText(
            "saved outline changed",
          );
          await expect(sheet).toBeHidden();
          expect(await calls()).toEqual(prior);
          await expect(row(shared)).toHaveAttribute("data-depth", "1");
          expect(errors).toEqual([]);
          console.log(
            name,
            "nesting, mixed history, zoom, refusal, cancellation, persistence, shortcuts, stale guard and touch passed",
          );
          return;
        }
        if (edges) {
          const top = button("Move to top", sheet),
            bottom = button("Move to bottom", sheet);
          const changes = () => p.evaluate(() => probe.edges);
          const parent = check("Pack the telescope"),
            child = check("Clean the lens"),
            night = check("Night hike");
          const viewport = p.viewportSize();
          const mask = async (a, b) => {
            await expect(top).toBeEnabled({ enabled: a });
            await expect(bottom).toBeEnabled({ enabled: b });
          };
          const positions = () =>
            tree
              .locator(".line")
              .evaluateAll((lines) => lines.map((line) => line.dataset.id));
          const order = async (ids) => {
            await expect.poll(positions).toEqual(ids);
            await ready();
          };
          const before = await positions(),
            run = [packId, cleanId, shared];
          const rest = before.filter((id) => !run.includes(id)),
            first = [...run, ...rest],
            last = [...rest, ...run];
          const kept = async (atTop) => {
            await expect(sheet.locator("header span")).toHaveText(
              atTop ? "Moved to top" : "Moved to bottom",
            );
            await expect(count).toHaveText("2 selected");
            await mask(!atTop, atTop);
            await ready();
            await parked();
            for (const item of [parent, child, night]) {
              await expect(item).toBeChecked();
              await expect(item).toBeInViewport({ ratio: 1 });
            }
            await expect(child).toBeDisabled();
            await order(atTop ? first : last);
          };
          await ready();
          await press(row(source).locator(".bullet"));
          await expect(tree).toHaveAttribute("data-root", source);
          await start(dust);
          await press(check("Check the weather"));
          await mask(false, false);
          await expect(sheet.getByRole("alert")).toHaveText(
            "Zoom out to move beyond this page.",
          );
          await expect(top).toHaveAccessibleDescription(
            "No available position in this list.",
          );
          await shot("edges-entire-list");
          await press(cancel);
          await press(button("Back"));
          await atHome();
          await start(hike);
          await press(night);
          await mask(false, false);
          await press(check("Dust cover"));
          await press(night);
          await mask(false, false);
          await press(check("Dust cover"));
          await press(check("Spare"));
          await mask(false, false);
          await shot("edges-gap");
          await press(check("Spare"));
          await press(child);
          await press(parent);
          await mask(true, true);
          await top.dispatchEvent("click");
          expect(await changes()).toEqual([]);
          for (const reason of ["toggle", "cancel"]) {
            await p.evaluate(() => (probe.hold = true));
            await press(top);
            await p.waitForFunction(() => !!probe.release);
            if (reason === "toggle") {
              await press(night);
              await press(night);
            } else {
              await press(cancel);
              await start(hike);
              await press(parent);
            }
            await p.evaluate(() => probe.release());
            expect(await changes()).toEqual([]);
            await order(before);
          }
          await shot("edges-before");
          if (touch) await press(top);
          else await top.press("Enter");
          await kept(true);
          await shot("edges-top");
          const back = button("Undo selection move", sheet),
            forward = button("Redo selection move", sheet);
          await press(back);
          await order(before);
          await expect(parent).toBeChecked();
          await expect(night).toBeChecked();
          await shot("edges-undo");
          await press(forward);
          await order(first);
          await mask(false, true);
          await p.keyboard.press("Control+z");
          await order(before);
          await expect(forward).toBeVisible();
          await p.keyboard.press("Control+Shift+z");
          await order(first);
          await expect(back).toBeVisible();
          await press(allActions);
          await copied(
            "- [ ] Pack the telescope + lens\n東京 · café\n  - Clean the lens 🌙 · bring wipes\n- Night hike",
          );
          await press(arrange);
          await p.setViewportSize({ width: 320, height: 568 });
          await press(bottom);
          await kept(false);
          await shot("edges-bottom-narrow");
          await press(back);
          await order(first);
          await expect(back).toBeEnabled();
          await expect(forward).toBeEnabled();
          if (!touch) await expect(back).toBeFocused();
          await shot("edges-middle");
          await press(back);
          await order(before);
          await expect(back).toBeDisabled();
          await press(forward);
          await order(first);
          await press(forward);
          await order(last);
          await expect(forward).toBeDisabled();
          for (const [width, height] of [
            [320, 568],
            [466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            for (const item of [top, bottom, cancel]) {
              await expect(item).toBeInViewport({ ratio: 1 });
              expect(
                await item.evaluate(
                  (el) =>
                    el.offsetHeight >= 44 &&
                    el.offsetWidth >= 44 &&
                    el.scrollWidth <= el.clientWidth + 1,
                ),
              ).toBe(true);
            }
            for (const item of [parent, child, night])
              await expect(item).toBeInViewport({ ratio: 1 });
          }
          await shot("edges-bottom-short");
          await p.setViewportSize(viewport);
          await mask(true, false);
          await order(last);
          await press(cancel);
          await expect(row(packId).locator(".bullet")).toBeFocused();
          await expect(pack).toBeInViewport();
          expect(await changes()).toEqual([
            {
              keys: [+shared, +packId],
              key: +packId,
              action: 1,
              hideCompleted: 0,
            },
            {
              keys: [+packId, +shared],
              key: +packId,
              action: 2,
              hideCompleted: 0,
            },
          ]);
          await press(button("Undo"));
          await order(first);
          await press(button("Undo"));
          await order(before);
          await expect(button("Undo")).toBeDisabled();
          await press(button("Redo"));
          await order(first);
          await press(button("Redo"));
          await order(last);
          await expect(receipt).toBeHidden();
          await p.reload();
          await order(last);
          const weather = editor("Check the weather"),
            weatherId = await key(weather),
            dustId = await key(dust);
          const visibility = async () => {
            await press(button("More"));
            await press(button("Show completed", more));
          };
          await visibility();
          await expect(weather).toHaveCount(0);
          await start(dust);
          await mask(true, false);
          await shot("edges-hidden");
          await press(top);
          await mask(false, true);
          await ready();
          await press(cancel);
          await visibility();
          const swapped = last.map((id) =>
            id === weatherId ? dustId : id === dustId ? weatherId : id,
          );
          await order(swapped);
          await press(button("Undo"));
          await order(last);
          await press(button("Redo"));
          await order(swapped);
          await start(hike);
          await press(parent);
          await mask(true, false);
          const prior = await changes();
          const peer = await context.newPage();
          await peer.goto(url);
          await peer
            .getByRole("textbox")
            .filter({ hasText: "Red torch" })
            .fill("Blue torch");
          await expect(peer.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
          await peer.close();
          await p.bringToFront();
          await press(top);
          await expect(p.locator("#captureToast")).toContainText(
            "saved outline changed",
          );
          expect(await changes()).toEqual(prior);
          expect(await positions()).toEqual(swapped);
          await p.goto(url + "&daily=off");
          await ready();
          await press(button("More"));
          const [file] = await Promise.all([
            p.waitForEvent("filechooser"),
            press(button("Open synthetic JSON…", more)),
          ]);
          const nodes = JSON.parse(
            readFileSync(join(dist, "Expedition.dfo")).subarray(8),
          );
          nodes.find((row) => row.text === "Red torch").completed = true;
          await file.setFiles({
            name: "Edges.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(nodes)),
          });
          await Promise.all([
            p.waitForURL(/copy=/),
            press(button("Open as copy")),
          ]);
          await ready();
          await visibility();
          const spare = await key(editor("Spare"));
          await expect(torch).toHaveCount(0);
          await start(hike);
          await press(check("Spare"));
          await mask(true, true);
          await shot("edges-hidden-gap");
          await expect(sendAll).toHaveCount(0);
          await press(top);
          await mask(false, true);
          await ready();
          await expect(count).toHaveText("2 selected");
          await shot("edges-hidden-moved");
          await press(cancel);
          expect((await changes()).at(-1)).toEqual({
            keys: [+shared, +spare],
            key: +shared,
            action: 1,
            hideCompleted: 1,
          });
          await visibility();
          await order([
            shared,
            spare,
            ...before.filter((id) => id !== shared && id !== spare),
          ]);
          await shot("edges-hidden-revealed");
          await press(button("Undo"));
          await order(before);
          await expect(button("Undo")).toBeDisabled();
          await start(hike);
          await press(check("Spare"));
          await mask(false, false);
          await expect(sheet.getByRole("alert")).toHaveText(
            "Select the bullets in between, too.",
          );
          await shot("edges-visible-gap");
          await press(cancel);
          // The last two siblings would straddle the original picker page boundary.
          await p.goto(url);
          await ready();
          await press(button("More"));
          const [large] = await Promise.all([
            p.waitForEvent("filechooser"),
            press(button("Open synthetic JSON…", more)),
          ]);
          const seed = nodes.find((row) => row.text === "Night hike");
          const many = Array.from({ length: 81 }, (_, i) => ({
            ...seed,
            id: "r" + i,
            prevSiblingId: i ? "r" + (i - 1) : null,
            text: "Row " + i,
          }));
          await large.setFiles({
            name: "Long.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(many)),
          });
          await Promise.all([
            p.waitForURL(/copy=/),
            press(button("Open as copy")),
          ]);
          await ready();
          await start(editor(/^Row 1$/));
          await press(check(/^Row 2$/));
          await press(bottom);
          await mask(true, false);
          for (const item of [check(/^Row 1$/), check(/^Row 2$/)]) {
            await expect(item).toBeChecked();
            await expect(item).toBeInViewport({ ratio: 1 });
          }
          await press(top);
          await mask(false, true);
          await press(cancel);
          await expect(fields.first()).toHaveText("Row 1");
          expect(errors).toEqual([]);
          console.log(
            name,
            "visible sibling edges, hidden gaps, coverage, retained selection, stale guards, copy, Undo/Redo, persistence and touch passed",
          );
          return;
        }
        if (completion) {
          const weather = editor("Check the weather"),
            weatherId = await key(weather),
            dustId = await key(dust);
          const changes = () => p.evaluate(() => probe.completions);
          const finished = async (...ids) => {
            await expect(tree.locator(".line[data-completed]")).toHaveCount(
              ids.length,
            );
            for (const id of ids)
              await expect(row(id)).toHaveAttribute("data-completed", "");
          };
          const undo = async () => {
            await press(button("Undo completion", receipt));
            await expect(receipt).toBeHidden();
            await ready();
          };
          const redo = async () => {
            await p.keyboard.press("Control+Shift+z");
            await expect(receipt).toBeVisible();
            await ready();
          };
          const resize = async (tag, action) => {
            const before = p.viewportSize();
            for (const [size, width, height] of [
              ["narrow", 320, 568],
              ["short", 466, 288],
              ["landscape", 568, 320],
            ]) {
              await p.setViewportSize({ width, height });
              await reachable([cancel, copy, action, moveTo, extra]);
              await shot(tag + "-" + size);
              await expect(copy).toHaveText("Copy");
              await expect(sendAll).toBeHidden();
              expect(
                await sheet.locator("footer").evaluate((el) => el.clientHeight),
              ).toBeLessThan(55);
              expect(
                await sheet
                  .locator("section")
                  .evaluate((el) => el.clientHeight),
              ).toBeGreaterThanOrEqual(80);
              await press(extra);
              await reachable([turn, mirrorTo, sendAll, mirrorAll, back]);
              await expect(action).toBeHidden();
              if (tag === "complete" && size === "short") {
                await shot("more-short");
                await press(mirrorTo);
                await press(button("Cancel", dialog("Mirror to")));
                await expect(count).toHaveText("2 selected");
                await p.keyboard.press("Escape");
                await expect(extra).toBeFocused();
              } else await press(back);
              await expect(action).toBeVisible();
            }
            await p.setViewportSize(before);
          };
          await ready();
          await finished(weatherId);
          await start(archive);
          await expect(complete).toBeDisabled();
          await expect(complete).toHaveAccessibleDescription(
            /Complete skips 1 protected bullet/,
          );
          await press(check("Red torch"));
          await expect(count).toHaveText("2 selected");
          await expect(sheet.getByRole("alert")).toHaveText(
            "1 locked. Complete skips 1 protected bullet.",
          );
          await expect(complete).toBeEnabled();
          await expect(moveTo).toBeEnabled();
          await expect(mirrorTo).toBeEnabled();
          await press(check("Shared itinerary").last());
          await expect(sheet.getByRole("alert")).toHaveText(
            "2 locked. Complete skips 2 protected bullets.",
          );
          await resize("locked-count", complete);
          // Two locked occurrences of the same source are one completion skip.
          await press(check("Locked archive"));
          await press(check("Shared itinerary").first());
          await expect(count).toHaveText("3 selected");
          await expect(sheet.getByRole("alert")).toHaveText(
            "2 locked. Complete skips 1 protected bullet.",
          );
          await expect(moveTo).toBeDisabled();
          await expect(sendAll).toBeDisabled();
          await expect(mirrorAll).toBeEnabled();
          await shot("skip-before");
          await press(complete);
          await ready();
          await finished(weatherId, original);
          await expect(receipt).toContainText(
            "Completed 1 bullet. Skipped 1 protected bullet.",
          );
          await shot("skip-after");
          await undo();
          await finished(weatherId);
          await redo();
          await expect(receipt).toContainText("Skipped 1 protected bullet.");
          await undo();
          await finished(weatherId);
          await p.reload();
          await ready();
          await p.evaluate(() => (probe.noTargets = true));
          await start(torch);
          await expect(moveTo).toBeDisabled();
          await expect(mirrorTo).toBeDisabled();
          await p.evaluate(() => (probe.noTargets = false));
          await press(check("Night hike"));
          await expect(moveTo).toBeEnabled();
          await expect(mirrorTo).toBeEnabled();
          await complete.dispatchEvent("click");
          expect(await changes()).toEqual([]);
          await p.evaluate(() => (probe.hold = true));
          await press(complete);
          await p.waitForFunction(() => !!probe.release);
          await press(check("Night hike"));
          await press(check("Night hike"));
          await p.evaluate(() => probe.release());
          await press(cancel);
          expect(await changes()).toEqual([]);
          await expect(button("Undo")).toBeDisabled();
          await start(weather);
          await expect(incomplete).toBeEnabled();
          await press(check("Clean the lens"));
          await press(check("Pack the telescope"));
          await expect(count).toHaveText("2 selected");
          await expect(check("Clean the lens")).toBeDisabled();
          await expect(complete).toBeEnabled();
          await expect(complete).toHaveAccessibleDescription(
            /checked bullets and mirrors only/,
          );
          await shot("complete-mixed");
          await resize("complete", complete);
          await press(complete);
          await expect(receipt).toContainText("Completed 1 bullet");
          await ready();
          await finished(weatherId, packId);
          await expect(row(cleanId)).toHaveAttribute("data-dimmed", "");
          expect(await changes()).toEqual([
            { keys: [+weatherId, +packId], key: +packId, action: 1 },
          ]);
          await undo();
          await finished(weatherId);
          await expect(button("Undo")).toBeDisabled();
          await redo();
          await finished(weatherId, packId);
          await start(pack);
          await press(check("Check the weather"));
          await expect(incomplete).toBeEnabled();
          await resize("incomplete", incomplete);
          await incomplete.press("Enter");
          await expect(receipt).toContainText("Marked 2 bullets incomplete");
          await ready();
          await finished();
          await undo();
          await finished(weatherId, packId);
          await redo();
          await finished();
          await undo();
          await p.keyboard.press("Control+z");
          await finished(weatherId);
          await ready();
          await start(live);
          await press(check(/Field notes.*Source/));
          await press(check("Night hike"));
          await expect(count).toHaveText("3 selected");
          await press(complete);
          await expect(receipt).toContainText("Completed 2 bullets");
          await ready();
          await finished(weatherId, source, alias, shared);
          await expect(row(dustId)).toHaveAttribute("data-dimmed", "");
          await shot("complete-mirrors");
          await undo();
          await finished(weatherId);
          await redo();
          await finished(weatherId, source, alias, shared);
          await undo();
          await press(button("More"));
          await press(button("Show completed", more));
          await expect(weather).toHaveCount(0);
          await start(live);
          await press(check("Night hike"));
          await expect(sheet).toContainText("With Show completed off");
          await press(complete);
          await ready();
          await expect(receipt).toContainText("Completed 2 bullets");
          await expect(row(alias)).toHaveCount(0);
          await expect(row(source)).toHaveCount(0);
          await expect(row(dustId)).toHaveCount(0);
          await expect(row(shared)).toHaveCount(0);
          await shot("complete-hidden");
          await undo();
          await expect(live).toBeVisible();
          await expect(hike).toBeVisible();
          await expect(dust).toBeVisible();
          await expect(weather).toHaveCount(0);
          await redo();
          await expect(live).toHaveCount(0);
          await expect(hike).toHaveCount(0);
          await p.reload();
          await ready();
          await expect(live).toHaveCount(0);
          await expect(hike).toHaveCount(0);
          await press(button("More"));
          await press(button("Show completed", more));
          await finished(weatherId, source, alias, shared);
          await p.goto(url + "&daily=off");
          await ready();
          await start(live);
          await press(check("Night hike"));
          await expect(sendAll).toHaveCount(0);
          await expect(incomplete).toBeEnabled();
          await press(incomplete);
          await finished(weatherId);
          await ready();
          await start(torch);
          await press(check("Night hike"));
          const before = await changes();
          const peer = await context.newPage();
          await peer.goto(url);
          await peer
            .getByRole("textbox")
            .filter({ hasText: "Red torch" })
            .fill("Blue torch");
          await expect(peer.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
          await peer.close();
          await p.bringToFront();
          await press(complete);
          await expect(p.locator("#captureToast")).toContainText(
            "saved outline changed",
          );
          await finished(weatherId);
          expect(await changes()).toEqual(before);
          await shot("complete-stale");
          // Moving the parent intact and completing just the parent leave a locked child untouched.
          // A locked, already completed source in the same selection stays put.
          await p.goto(url);
          await ready();
          await press(button("More"));
          const [file] = await Promise.all([
            p.waitForEvent("filechooser"),
            press(button("Open synthetic JSON…", more)),
          ]);
          const nodes = JSON.parse(
            readFileSync(join(dist, "Expedition.dfo")).subarray(8),
          );
          for (const row of nodes)
            if (row.id === "01" || row.parentId === "10") row.locked = true;
          await file.setFiles({
            name: "Locks.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(nodes)),
          });
          await Promise.all([
            p.waitForURL(/copy=/),
            press(button("Open as copy")),
          ]);
          await ready();
          await start(pack);
          await expect(moveTo).toBeEnabled();
          await expect(mirrorTo).toBeEnabled();
          await expect(complete).toBeEnabled();
          await press(check("Check the weather"));
          await expect(sheet.getByRole("alert")).toHaveText(
            "1 locked bullet is read-only.",
          );
          await press(complete);
          await expect(receipt.getByRole("status")).toHaveText(
            "Completed 1 bullet",
          );
          await ready();
          await finished(weatherId, packId);
          await start(weather);
          await expect(incomplete).toBeDisabled();
          await press(check("Pack the telescope"));
          await expect(incomplete).toBeEnabled();
          await expect(incomplete).toHaveAccessibleDescription(
            /Mark incomplete skips 1 protected bullet/,
          );
          await press(incomplete);
          await expect(receipt).toContainText(
            "Marked 1 bullet incomplete. Skipped 1 protected bullet.",
          );
          await ready();
          await finished(weatherId);
          await undo();
          await finished(weatherId, packId);
          expect(errors).toEqual([]);
          console.log(
            name,
            "mixed and locked completion, mirror identity, visibility, Undo/Redo, persistence, stale refusal, masks and touch sizes passed",
          );
          return;
        }
        if (groups) {
          const placed = () => p.evaluate(() => probe.groups);
          const picker = p.locator("#snapshotMove[open]"),
            destination = picker.getByRole("textbox", { name: "Destination" });
          const stop = button("Cancel", picker),
            notes = button("Move to Field notes 🌙", picker);
          const undo = async () => {
            await p.keyboard.press("Control+z");
            await atHome();
            await ready();
            await expect(button("Undo")).toBeDisabled();
          };
          const redo = () => p.keyboard.press("Control+Shift+z");
          const spare = await key(editor("Spare"));
          await ready();
          await start(torch);
          await press(check("Clean the lens"));
          await press(check("Pack the telescope"));
          await expect(count).toHaveText("2 selected");
          await press(moveTo);
          await expect(picker).toContainText("Move 2 bullets to");
          await expect(notes).toHaveAccessibleDescription(/Bookmarked/);
          await expect(
            picker.getByRole("button", {
              name: /Red torch|Pack the telescope|Clean the lens|Locked archive/,
            }),
          ).toHaveCount(0);
          if (touch) await expect(destination).not.toBeFocused();
          else await expect(destination).toBeFocused();
          await shot("move-picker");
          await press(stop);
          await expect(count).toHaveText("2 selected");
          await expect(check("Pack the telescope")).toBeChecked();
          await expect(check("Clean the lens")).toBeDisabled();
          await expect(check("Red torch")).toBeChecked();
          await press(moveTo);
          for (const reason of ["search", "cancel"]) {
            await destination.fill("Night hike");
            await p.evaluate(() => (probe.hold = true));
            await destination.press("Enter");
            await p.waitForFunction(() => !!probe.release);
            if (reason === "search") await destination.fill("Spare");
            else await press(stop);
            await p.evaluate(() => probe.release());
            expect(await placed()).toEqual([]);
          }
          await expect(count).toHaveText("2 selected");
          await press(moveTo);
          await destination.fill("Night hike");
          await button("Move to Night hike", picker).dispatchEvent("click");
          expect(await placed()).toEqual([]);
          const viewport = p.viewportSize();
          for (const [tag, width, height] of [
            ["narrow", 320, 568],
            ["short", 466, 288],
          ]) {
            await p.setViewportSize({ width, height });
            for (const item of [
              stop,
              destination,
              button("Move to Night hike", picker),
            ])
              await expect(item).toBeInViewport({ ratio: 1 });
            await shot("picker-" + tag);
          }
          await p.setViewportSize(viewport);
          await shot("move-search");
          await destination.press("Enter");
          await expect(receipt).toContainText("Moved 2 to Night hike");
          await ready();
          await shot("moved");
          expect(await placed()).toEqual([
            {
              keys: [+packId, +original],
              target: +shared,
              mirror: 0,
              bytes: 0,
              unique: 0,
            },
          ]);
          await press(go);
          await expect(fields).toHaveText([
            "Night hike",
            /Pack the telescope/,
            /Clean the lens/,
            "Red torch",
          ]);
          expect([await key(pack), await key(clean), await key(torch)]).toEqual(
            [packId, cleanId, original],
          );
          await undo();
          await redo();
          await expect(receipt).toContainText("Moved 2 to Night hike");
          await ready();
          await press(button("Undo move", receipt));
          await expect(receipt).toBeHidden();
          await ready();
          await start(torch);
          await press(check("Dust cover"));
          await press(moveTo);
          await expect(
            picker
              .locator("h3")
              .filter({ hasText: "Recently moved to" })
              .locator("+ button"),
          ).toHaveAccessibleName("Move to Night hike");
          await shot("move-recent");
          await press(notes);
          await expect(receipt).toContainText("Moved 1 to Field notes");
          await ready();
          await undo();
          await start(hike);
          await press(check(/Field notes.*Mirror/));
          await press(mirrorTo);
          await expect(picker).toContainText("Mirror 2 bullets to");
          await shot("mirror-picker");
          await press(button("Mirror to Spare", picker));
          await expect(receipt).toContainText("Mirrored 2 to Spare");
          await ready();
          expect((await placed()).at(-1)).toEqual({
            keys: [+alias, +shared],
            target: +spare,
            mirror: 1,
            bytes: 72,
            unique: 2,
          });
          await press(go);
          await expect(fields).toHaveText([
            /Spare/,
            /Field notes/,
            "Night hike",
          ]);
          const fresh = [await key(live), await key(hike)];
          expect(fresh[0]).not.toBe(alias);
          await expect(row(fresh[0])).toHaveAttribute("data-source", source);
          await expect(row(fresh[1])).toHaveAttribute("data-source", shared);
          await shot("mirror-show");
          await undo();
          await redo();
          await expect(receipt).toContainText("Mirrored 2 to Spare");
          await ready();
          await press(go);
          expect([await key(live), await key(hike)]).toEqual(fresh);
          await undo();
          await start(archive);
          await press(check("Red torch"));
          await press(moveTo);
          await press(button("Move to Spare", picker));
          await expect(receipt).toContainText("Moved 2 to Spare");
          await ready();
          await press(go);
          await expect(archive).not.toBeEditable();
          await expect(torch).toBeEditable();
          await start(torch);
          await press(check("Shared itinerary").first());
          await expect(moveTo).toBeDisabled();
          await expect(sendAll).toBeDisabled();
          await expect(mirrorAll).toBeEnabled();
          await press(cancel);
          await undo();
          await start(archive);
          await press(check("Red torch"));
          await press(mirrorTo);
          await expect(
            picker
              .locator("h3")
              .filter({ hasText: "Recently mirrored to" })
              .locator("+ button"),
          ).toHaveAccessibleName("Mirror to Spare");
          await p.keyboard.press("Escape");
          await expect(count).toHaveText("2 selected");
          await press(mirrorTo);
          await press(button("Mirror to Spare", picker));
          await expect(receipt).toContainText("Mirrored 2 to Spare");
          await ready();
          await press(go);
          await expect(archive).not.toBeEditable();
          await expect(torch).toBeEditable();
          await undo();
          await start(torch);
          await press(check("Night hike"));
          await press(moveTo);
          await press(button("Move to Home", picker));
          await expect(receipt).toContainText("Moved 2 to Home");
          await ready();
          expect((await placed()).at(-1).target).toBe(0);
          await expect(fields.last()).toHaveText("Red torch");
          await start(torch);
          await press(check("Night hike"));
          await press(moveTo);
          await expect(button("Move to Home", picker)).toHaveCount(0);
          await press(stop);
          await press(cancel);
          await undo();
          await p.goto(url + "&daily=off");
          await ready();
          await start(torch);
          await press(check("Night hike"));
          await press(moveTo);
          const peer = await context.newPage();
          await peer.goto(url);
          await peer.evaluate(() =>
            localStorage.setItem("dotflowy:pilot:scribble", "true"),
          );
          await expect(picker).toBeHidden();
          await expect(sheet).toBeHidden();
          expect(await placed()).toEqual([]);
          await peer.evaluate(() =>
            localStorage.removeItem("dotflowy:pilot:scribble"),
          );
          await expect(p.locator("html")).not.toHaveClass(/scribble/);
          await p.bringToFront();
          await start(torch);
          await press(check("Night hike"));
          await press(moveTo);
          await peer
            .getByRole("textbox")
            .filter({ hasText: "Red torch" })
            .fill("Blue torch");
          await expect(peer.locator("#localState")).toHaveAttribute(
            "data-state",
            "saved",
          );
          await peer.close();
          await p.bringToFront();
          await press(notes);
          await expect(picker.getByRole("alert")).toContainText(
            "Nothing moved",
          );
          await expect(destination).toBeDisabled();
          expect(await placed()).toEqual([]);
          await shot("group-stale");
          await press(stop);
          await expect(count).toHaveText("2 selected");
          await press(cancel);
          await expect(torch).toHaveText("Red torch");
          expect(errors).toEqual([]);
          console.log(
            name,
            "grouped move and mirror, cancel, search, bookmarks, recents, order, receipts, Undo/Redo and peer refusal passed",
          );
          return;
        }
        await ready();
        await start(torch, true);
        await expect(check("Red torch")).toBeChecked();
        await expect(check("Red torch")).toBeFocused();
        await expect(check("Locked archive")).toBeEnabled();
        await expect(sheet).not.toContainText("fallback");
        await expect(copy).toHaveAccessibleDescription(
          /Copy and Move include hidden children. Copy includes spoilers/,
        );
        await expect(check("Read Field notes 🌙 here")).toBeVisible();
        await p.keyboard.press("Space");
        await expect(sendAll).toBeDisabled();
        await expect(mirrorAll).toBeDisabled();
        await expect(copy).toBeDisabled();
        await p.keyboard.press("ArrowUp");
        await expect(check("Night hike")).toBeFocused();
        await expect(check("Night hike")).toHaveAttribute("tabindex", "0");
        await expect(check("Red torch")).toHaveAttribute("tabindex", "-1");
        await p.keyboard.press("Enter");
        await expect(check("Night hike")).toBeChecked();
        await p.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
        await expect(row(original).locator(".bullet")).toBeFocused();
        expect(await writes()).toEqual([]);
        await press(torch);
        await torch.dispatchEvent("compositionstart");
        await press(button("More"));
        await expect(more).toBeHidden();
        await torch.dispatchEvent("compositionend");
        await start(archive);
        await press(check("Red torch"));
        await expect(sendAll).toBeEnabled();
        await expect(mirrorAll).toBeEnabled();
        await expect(moveTo).toBeEnabled();
        await expect(mirrorTo).toBeEnabled();
        await expect(sheet.getByRole("alert")).toContainText(
          "1 locked. Complete skips 1 protected bullet.",
        );
        await copy.dispatchEvent("click");
        expect(await writes()).toEqual([]);
        const lockedText =
          "- Locked archive\n  - Shared itinerary\n    - Read Field notes 🌙 here\n- Red torch";
        await copied(lockedText, true);
        await expect(count).toHaveText("2 selected");
        await shot("batch193-locked");
        await p.evaluate(() => (probe.deny = true));
        await press(copy);
        const preview = manual.getByRole("textbox", { name: "Markdown" });
        await expect(preview).toHaveValue(lockedText);
        await expect(preview).not.toBeEditable();
        expect(
          await preview.evaluate((el) => [el.selectionStart, el.selectionEnd]),
        ).toEqual([0, lockedText.length]);
        await shot("batch193-manual");
        await press(button("Done", manual));
        await expect(count).toHaveText("2 selected");
        await p.evaluate(() => (probe.deny = "later"));
        await press(copy);
        await p.waitForFunction(() => !!probe.reject);
        await press(cancel);
        await start(torch);
        await p.evaluate(() => {
          probe.deny = false;
          probe.reject();
        });
        await p.evaluate(() => (probe.hold = true));
        await press(copy);
        await p.waitForFunction(() => !!probe.release);
        await press(check("Night hike"));
        await p.evaluate(() => probe.release());
        await p.waitForFunction(() => probe.rejected);
        await expect(manual).toHaveCount(0);
        expect(await writes()).toEqual([{ text: lockedText, trusted: true }]);
        await press(cancel);
        await expect(button("Undo")).toBeDisabled();
        await start(torch);
        await press(check("Night hike"));
        await sendAll.dispatchEvent("click");
        await expect(sheet).toBeVisible();
        for (const change of ["toggle", "cancel", "route"]) {
          await p.evaluate(() => (probe.hold = true));
          await press(sendAll);
          await p.waitForFunction(() => !!probe.release);
          if (change === "toggle") {
            await press(check("Night hike"));
            await press(check("Night hike"));
          }
          if (change === "cancel") {
            await press(cancel);
            await start(torch);
          }
          if (change === "route")
            await p.evaluate(() =>
              history.replaceState({}, "", location.href + "&sync"),
            );
          await p.evaluate(() => probe.release());
          if (change === "route") {
            await expect(sheet).toBeHidden();
            await p.evaluate((url) => history.replaceState({}, "", url), url);
          }
          expect(await calls()).toEqual([]);
        }
        await press(button("Show mirror children").first());
        const projected = p
          .getByRole("group", { name: "Mirror children" })
          .getByRole("textbox")
          .filter({ hasText: "Dust cover" });
        await press(projected);
        await press(button("More"));
        await expect(select).toHaveCount(0);
        await press(button("Close", more));
        await press(button("Hide mirror children"));
        await open();
        await input.fill("Red torch");
        await press(button("Show in outline", find));
        await press(torch);
        await press(button("More"));
        await expect(select).toHaveCount(0);
        await press(button("Close", more));
        await press(button("Clear outline filter"));
        await press(button("More"));
        await press(button("Show completed", more));
        await expect(editor("Check the weather")).toHaveCount(0);
        const parent = check("Pack the telescope"),
          child = check("Clean the lens");
        await start(torch);
        await press(child);
        await press(parent);
        await expect(check("Check the weather")).toHaveCount(0);
        await expect(count).toHaveText("2 selected");
        await expect(child).toBeDisabled();
        await expect(child).toBeChecked();
        await press(parent);
        await expect(count).toHaveText("1 selected");
        await expect(child).toBeEnabled();
        await expect(child).not.toBeChecked();
        await press(parent);
        await expect(count).toHaveText("2 selected");
        await expect(child).toBeChecked();
        await expect(child).toBeDisabled();
        await expect(child.getByText("With parent")).toBeVisible();
        await expect(sendAll).toBeInViewport();
        await expect(mirrorAll).toBeInViewport();
        await shot("batch193-select");
        const viewport = p.viewportSize();
        for (const [tag, width, height] of [
          ["narrow", 320, 568],
          ["short", 466, 288],
        ]) {
          await p.setViewportSize({ width, height });
          for (const item of [
            parent,
            copy,
            complete,
            moveTo,
            sheet.locator("#selectBulletsHelp"),
            extra,
          ])
            await expect(item).toBeInViewport({ ratio: 1 });
          await shot("batch193-" + tag);
        }
        await p.setViewportSize(viewport);
        await copied(
          "- [ ] Pack the telescope + lens\n東京 · café\n  - Clean the lens 🌙 · bring wipes\n- Red torch",
        );
        await expect(count).toHaveText("2 selected");
        await expect(child).toBeDisabled();
        await shot("batch193-copied");
        await press(sendAll);
        await expect(receipt).toContainText("Moved 2 to Today");
        await ready();
        await atHome();
        expect(await calls()).toEqual([
          {
            keys: [+original, +packId],
            mirror: 0,
            day: 20310812,
            bytes: 252,
            unique: 7,
          },
        ]);
        await press(go);
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Pack the telescope/,
          /Clean the lens/,
          "Red torch",
        ]);
        expect([await key(pack), await key(clean), await key(torch)]).toEqual([
          packId,
          cleanId,
          original,
        ]);
        await start(torch);
        await press(check("Pack the telescope"));
        await expect(sendAll).toBeDisabled();
        await expect(mirrorAll).toBeEnabled();
        await expect(sheet.getByRole("alert")).toContainText(
          "Already at the end of Today",
        );
        await shot("batch193-disabled");
        await press(check("Tuesday, August 12"));
        await expect(count).toHaveText("1 selected");
        await expect(sendAll).toBeDisabled();
        await expect(mirrorAll).toBeDisabled();
        await copied(
          "- Tuesday, August 12, 2031\n  - [ ] Pack the telescope + lens\n東京 · café\n    - Clean the lens 🌙 · bring wipes\n  - Red torch",
        );
        await press(cancel);
        await p.keyboard.press("Control+z");
        await atHome();
        await ready();
        await expect(row(original).getByRole("textbox")).toHaveAccessibleName(
          /^Edit source 12\b/,
        );
        await expect(editor("Tuesday, August 12")).toBeVisible();
        await expect(button("Undo")).toBeDisabled();
        await p.keyboard.press("Control+Shift+z");
        await expect(receipt).toContainText("Moved 2 to Today");
        await press(go);
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Pack the telescope/,
          /Clean the lens/,
          "Red torch",
        ]);
        await p.keyboard.press("Control+z");
        await atHome();
        await ready();
        // Neither a fold nor Hide completed is permission to drop children.
        await press(button("Collapse", row(source)));
        await ready();
        await start(hike);
        await expect(check("Dust cover")).toHaveCount(0);
        await press(check(/Field notes.*Source/));
        const notes =
          "Field notes 🌙\n  1. Check the weather on [[2026-01-15]]\n  - Dust cover";
        await copied(notes + "\n- Night hike");
        await press(sendAll);
        await press(go);
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Field notes/,
          "Night hike",
        ]);
        // Expand all changes only the view. A single Expand is its own Undo step.
        await expect(button("Expand", row(source))).toBeVisible();
        await press(button("More"));
        await press(button("Expand all", more));
        await expect(dust).toBeVisible();
        await press(button("More"));
        await press(button("Show completed", more));
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Field notes/,
          /Check the weather/,
          "Dust cover",
          "Night hike",
        ]);
        await p.keyboard.press("Control+z");
        await atHome();
        await ready();
        await press(button("More"));
        await press(button("Show completed", more));
        // Send an existing mirror as an occurrence, never its canonical row.
        await start(hike);
        await press(check(/Field notes.*Mirror/));
        await press(sendAll);
        await press(go);
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Field notes/,
          "Night hike",
        ]);
        await expect(row(alias)).toHaveAttribute("data-source", source);
        await expect(row(source)).toHaveCount(0);
        await p.keyboard.press("Control+z");
        await atHome();
        await ready();
        await start(hike);
        await press(check(/Field notes.*Mirror/));
        await copied(notes + "\n- Night hike");
        await press(mirrorAll);
        await expect(receipt).toContainText("Mirrored 2 to Today");
        await ready();
        await shot("batch193-mirrored");
        expect((await calls()).at(-1)).toEqual({
          keys: [+shared, +alias],
          mirror: 1,
          day: 20310812,
          bytes: 252,
          unique: 7,
        });
        await press(button("Undo mirror", receipt));
        await expect(receipt).toBeHidden();
        await ready();
        await press(day);
        await expect(p.locator("#emptyDay")).toBeVisible();
        await p.keyboard.press("Control+Shift+z");
        await expect(receipt).toContainText("Mirrored 2 to Today");
        await expect(p.locator("#emptyDay")).toBeHidden();
        await press(go);
        await ready();
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Field notes/,
          "Night hike",
        ]);
        expect(await key(live)).not.toBe(alias);
        await expect(row(await key(live))).toHaveAttribute(
          "data-source",
          source,
        );
        await expect(row(await key(hike))).toHaveAttribute(
          "data-source",
          shared,
        );
        await shot("batch193-show");
        await hike.fill("Revised night hike");
        await ready();
        await p.reload();
        await ready();
        await expect(row(shared).getByRole("textbox")).toHaveText(
          "Revised night hike",
        );
        await press(day);
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          /Field notes/,
          "Revised night hike",
        ]);
        await press(button("Back"));
        await start(torch);
        await p.evaluate(() => (probe.deny = true));
        await press(copy);
        await expect(manual).toBeVisible();
        const peer = await context.newPage();
        await peer.goto(url);
        await peer.evaluate(() =>
          localStorage.setItem("dotflowy:pilot:scribble", "true"),
        );
        await expect(manual).toHaveCount(0);
        await p.evaluate(() => (probe.deny = false));
        await expect(sheet).toBeHidden();
        await press(button("More"));
        await expect(select).toHaveCount(0);
        await press(button("Close", more));
        await peer.evaluate(() =>
          localStorage.removeItem("dotflowy:pilot:scribble"),
        );
        await expect(p.locator("html")).not.toHaveClass(/scribble/);
        await start(torch);
        await peer
          .getByRole("textbox")
          .filter({ hasText: "Red torch" })
          .fill("Blue torch");
        await expect(peer.locator("#localState")).toHaveAttribute(
          "data-state",
          "saved",
        );
        await peer.close();
        await p.bringToFront();
        await press(copy);
        await expect(sheet.getByRole("alert")).toContainText(
          "saved outline changed",
        );
        expect(await writes()).toEqual([]);
        await expect(manual).toHaveCount(0);
        await press(sendAll);
        await expect(p.locator("#captureToast")).toContainText(
          "saved outline changed",
        );
        expect(await calls()).toEqual([]);
        await expect(torch).toHaveText("Red torch");
        await p.goto(url + "&daily=off");
        await ready();
        await start(archive);
        await expect(sendAll).toHaveCount(0);
        await expect(mirrorAll).toHaveCount(0);
        await press(check("Blue torch"));
        await copied(lockedText.replace("Red torch", "Blue torch"));
        await shot("batch193-copy-only");
        await press(cancel);
        await start(editor("Tuesday, August 12"));
        await expect(sendAll).toHaveCount(0);
        await copied(
          "- Tuesday, August 12, 2031\n  " +
            notes.replaceAll("\n", "\n  ") +
            "\n  - Revised night hike",
        );
        await press(cancel);
        await p.goto(url + "&sync");
        await expect(dust).toBeVisible();
        await press(dust);
        await press(button("More"));
        await expect(select).toHaveCount(0);
        await p.goto(url);
        await ready();
        await press(button("More"));
        const [file] = await Promise.all([
          p.waitForEvent("filechooser"),
          press(button("Open synthetic JSON…", more)),
        ]);
        const nodes = JSON.parse(
          readFileSync(join(dist, "Expedition.dfo")).subarray(8),
        );
        nodes.find((row) => row.id === "n_ab_12").text += " ||concealed||";
        await file.setFiles({
          name: "Restored.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(nodes)),
        });
        await Promise.all([
          p.waitForURL(/copy=/),
          press(button("Open as copy")),
        ]);
        await ready();
        await start(torch);
        await expect(check("Read Field notes 🌙 •••• here")).toBeVisible();
        await expect(sheet).not.toContainText("concealed");
        await press(check(/Field notes.*Source/));
        await copied(notes.replace("🌙", "🌙 ||concealed||") + "\n- Red torch");
        await press(check(/Field notes.*Source/));
        await press(check("Night hike"));
        await press(sendAll);
        await expect(receipt).toContainText("Moved 2 to Today");
        await ready();
        await press(go);
        await expect(fields).toHaveText([
          /Tuesday, August 12/,
          "Night hike",
          "Red torch",
        ]);
        if (!touch) {
          // Cross two page boundaries and exercise the full 7,380-byte ID span.
          await p.goto(url);
          await ready();
          const blue = editor("Blue torch");
          await press(blue);
          await blue.evaluate((el) => {
            getSelection().selectAllChildren(el);
            const data = new DataTransfer();
            data.setData(
              "text/plain",
              Array.from({ length: 201 }, (_, i) => "- Limit " + (i + 1)).join(
                "\n",
              ),
            );
            el.dispatchEvent(
              new ClipboardEvent("paste", {
                bubbles: true,
                cancelable: true,
                clipboardData: data,
              }),
            );
          });
          await ready();
          await start(editor(/^Limit 201$/));
          for (let i = 200; i >= 1; i--) {
            const item = check(new RegExp(`^Limit ${i}$`));
            if (!(await item.count()))
              await press(button("Previous bullets", sheet));
            await item.press("Space");
          }
          await expect(sheet.getByRole("alert")).toContainText("200");
          await expect(count).toHaveText("200 selected");
          await press(mirrorAll);
          await expect(receipt).toContainText("Mirrored 200 to Today");
          await ready();
          const [record] = await calls();
          expect([record.keys.length, record.bytes, record.unique]).toEqual([
            200, 7380, 205,
          ]);
          await press(go);
          await expect(tree).toHaveAttribute("data-visible", "203");
          await expect(editor(/^Limit 2$/)).toBeVisible();
          await p.keyboard.press("Control+z");
          await atHome();
          await ready();
          await p.keyboard.press("Control+Shift+z");
          await expect(receipt).toContainText("Mirrored 200 to Today");
          await ready();
        }
        expect(errors).toEqual([]);
        console.log(
          name,
          "grouped Markdown, fallback and cancellation, locked and Daily selection, batch Send/Mirror, Undo/Redo, live edit, stale peer and Daily off passed",
        );
        return;
      }
      const checkDay = async () => {
        await expect(p.locator("#week [aria-pressed=true]")).toHaveAttribute(
          "data-day-key",
          "2031-08-12",
        );
        await expect(editor("Tuesday, August 12, 2031")).toBeVisible();
        await expect(torch).toBeVisible();
        expect(await key(torch)).toBe(original);
      };
      const disabled = async () => {
        await expect(day).toBeHidden();
        await open();
        await input.fill(">send to today");
        await expect(find.getByRole("status")).not.toContainText(
          "tap a bullet",
        );
        await input.press("Escape");
        await press(hike);
        await open();
        await input.fill(">");
        await expect(action("Move to…")).toBeVisible();
        for (const label of [send, mirror])
          await expect(action(label)).toHaveCount(0);
        await input.press("Escape");
        await press(hike);
        await press(button("More"));
        await expect(button("Move bullet…", more)).toBeVisible();
        for (const label of [send, mirror])
          await expect(button(label, more)).toHaveCount(0);
        await expect(select).toBeVisible();
        await press(button("Close", more));
      };
      await ready();
      await open();
      await input.fill(">today");
      await expect(actions).toHaveCount(1);
      await expect(selected).toHaveAccessibleName("Today");
      await input.press("Escape");
      await press(torch);
      await open();
      await input.fill("send to today");
      await expect(actions).toHaveCount(0);
      await input.fill(">today");
      await expect(action(send)).toHaveAccessibleDescription("On Red torch");
      await expect(action(mirror)).toHaveAccessibleDescription("On Red torch");
      await shot("today-find");
      // Changing the query during the saved-head check must cancel the write.
      await p.evaluate(() => (probe.hold = true));
      await press(action(send));
      await p.waitForFunction(() => !!probe.release);
      await input.fill(">mirror to today");
      await p.evaluate(() => probe.release());
      await expect(find).toBeVisible();
      await expect(receipt).toBeHidden();
      await choose(">send to today");
      await expect(receipt).toContainText("Moved to Today");
      await atHome();
      await ready();
      await press(button("Undo move", receipt));
      await ready();
      await expect(receipt).toBeHidden();
      await expect(
        tree.getByRole("textbox", { name: /^Edit source 12\b/ }),
      ).toHaveText("Red torch");
      // Undo leaves the ensured day, not a second no-op history step.
      await expect(editor("Tuesday, August 12, 2031")).toBeVisible();
      await p.keyboard.press("Control+Shift+z");
      await expect(go).toBeVisible();
      await press(go);
      await checkDay();
      const root = await tree.getAttribute("data-root");
      // The final child can still be mirrored. Neither action can target the day itself.
      await press(torch);
      await press(button("More"));
      await expect(button(send, more)).toHaveCount(0);
      await expect(button(mirror, more)).toBeVisible();
      await press(button("Close", more));
      await press(editor("Tuesday, August 12, 2031"));
      await open();
      await input.fill(">today");
      for (const label of [send, mirror])
        await expect(action(label)).toHaveCount(0);
      await input.press("Escape");
      await expect(receipt).toBeHidden();
      await expect(tree.getByRole("textbox")).toHaveCount(2);
      await p.keyboard.press("Control+z");
      await atHome();
      await expect(torch).toBeVisible();
      await p.keyboard.press("Control+Shift+z");
      await expect(go).toBeVisible();
      await ready();
      await p.reload();
      await ready();
      await press(day);
      await checkDay();
      await expect(tree).toHaveAttribute("data-root", root);
      await press(button("Back"));
      await press(hike);
      await press(button("More"));
      await expect(button(send, more)).toBeInViewport();
      await expect(button(mirror, more)).toBeInViewport();
      await expect(button(mirror, more)).toHaveAccessibleDescription(
        "Keep it here and edit it in both places",
      );
      await shot("today-menu");
      await press(button(mirror, more));
      await expect(receipt).toContainText("Mirrored to Today");
      await atHome();
      await press(button("Undo mirror", receipt));
      await ready();
      await expect(hike).toBeVisible();
      await press(day);
      await expect(tree.getByRole("textbox")).toHaveCount(2);
      await press(button("Back"));
      await p.keyboard.press("Control+Shift+z");
      await expect(go).toBeVisible();
      await press(go);
      await checkDay();
      await expect(tree).toHaveAttribute("data-root", root);
      const live = tree.getByRole("textbox", { name: /^Edit mirror / });
      await expect(live).toHaveText("Night hike");
      expect(await key(live)).not.toBe(shared);
      await expect(tree.getByRole("textbox")).toHaveText([
        "Tuesday, August 12, 2031",
        "Red torch",
        "Night hike",
      ]);
      await live.fill("Moonlight hike");
      await ready();
      await press(button("Back"));
      const source = tree
        .locator(`.line[data-id="${shared}"]`)
        .getByRole("textbox");
      await expect(source).toHaveText("Moonlight hike");
      await source.fill("Night hike revised");
      await ready();
      await p.reload();
      await ready();
      await press(day);
      await checkDay();
      await expect(live).toHaveText("Night hike revised");
      // On a new day, undoing the only mirror leaves a real, empty date.
      // Redo must retire the temporary writing line without leaving that date.
      await press(button("Back"));
      await p.clock.setFixedTime(new Date("2031-08-14T03:00:00Z"));
      await press(source);
      await open();
      await choose(">mirror to today");
      await press(go);
      await expect(p.locator("#week [aria-pressed=true]")).toHaveAttribute(
        "data-day-key",
        "2031-08-13",
      );
      await p.keyboard.press("Control+z");
      await atHome();
      await press(day);
      await expect(live).toHaveCount(0);
      await expect(p.locator("#emptyDay")).toBeVisible();
      await p.keyboard.press("Control+Shift+z");
      await expect(live).toHaveText("Night hike revised");
      await expect(p.locator("#emptyDay")).toBeHidden();
      await ready();
      await press(button("Back"));
      await press(button("More"));
      await press(button("Plugins", more));
      await press(p.getByRole("switch", { name: "Daily notes", exact: true }));
      await press(button("Done", p.locator("#plugins")));
      await disabled();
      await p.reload();
      await ready();
      await disabled();
      expect(errors).toEqual([]);
      console.log(
        name,
        "local Today, current target, canceled query, Send/Mirror, Show, eligibility, Undo/Redo, reload, live edits and Daily off passed",
      );
      return;
    }
    if (process.argv.includes("--moves")) {
      const ready = () =>
        expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
      const calls = () => p.evaluate(() => probe.moves);
      const key = (field) =>
        field.evaluate((el) => +el.closest(".line").dataset.id);
      const source = (n) =>
        p.getByRole("textbox", { name: new RegExp(`^Edit source ${n}\\b`) });
      const hike = editor("Night hike"),
        torch = editor("Red torch"),
        spare = editor("Spare");
      const up = "Control+Shift+ArrowUp",
        down = "Meta+Shift+ArrowDown";
      const a = await key(hike),
        b = await key(torch),
        c = await key(spare);
      const check = async (slot, moves) => {
        await expect(source(slot)).toHaveText("Red torch");
        await ready();
        await expect(torch).toBeFocused();
        expect(await key(torch)).toBe(b);
        expect(
          await p.evaluate(() => [
            String(getSelection()),
            getSelection().anchorOffset,
            getSelection().focusOffset,
          ]),
        ).toEqual(["torch", 9, 4]);
        expect(await calls()).toEqual(moves);
      };
      const hold = () => p.evaluate(() => (probe.hold = true));
      const held = () => p.waitForFunction(() => !!probe.release);
      const release = () => p.evaluate(() => probe.release());
      await ready();
      await open();
      await input.fill(">reorder");
      await expect(find.getByRole("status")).toContainText("tap a bullet");
      await input.press("Escape");
      await torch.focus();
      await torch.dispatchEvent("compositionstart");
      await p.keyboard.press(up);
      await torch.dispatchEvent("compositionend");
      await ready();
      await torch.evaluate((el) => {
        const text = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode();
        getSelection().setBaseAndExtent(text, 9, text, 4);
      });
      await check(12, []);
      await shot("move-before");
      await p.keyboard.press(up);
      await check(11, [[b, b, a, 1]]);
      await shot("move-up");
      // The locked predecessor blocks another move up. Never substitute a
      // different move, a picker, or native select-to-start.
      await p.keyboard.press(up);
      await expect(p.locator("#captureToast")).toContainText("Can’t move");
      await check(11, [[b, b, a, 1]]);
      await p.keyboard.press("Control+z");
      await check(12, [[b, b, a, 1]]);
      expect(await p.locator("#captureToast").isHidden()).toBe(true);
      await p.keyboard.press("Control+Shift+z");
      await check(11, [[b, b, a, 1]]);
      await p.keyboard.press(down);
      const moves = [
        [b, b, a, 1],
        [a, a, b, 1],
      ];
      await check(12, moves);
      await p.keyboard.press("Control+z");
      await check(11, moves);
      await p.keyboard.press("Control+Shift+z");
      await check(12, moves);
      if (!touch)
        await p.evaluate(() =>
          Object.defineProperty(navigator, "platform", {
            value: "Win32",
            configurable: true,
          }),
        );
      await p.keyboard.press("Control+f");
      await choose("move down");
      await expect(actions).toHaveCount(0);
      await input.fill(">move");
      await expect(selected).toHaveAccessibleName("Move to…");
      await expect(action("Move up")).toHaveAccessibleDescription(
        "On Red torch",
      );
      await expect(action("Move down")).toHaveAttribute(
        "aria-keyshortcuts",
        /Meta\+Shift\+ArrowDown/,
      );
      const hint = action("Move down").locator("kbd");
      if (touch) await expect(hint).toBeHidden();
      else {
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText("Ctrl+Shift+↓");
      }
      await input.press("ArrowDown");
      await expect(selected).toHaveAccessibleName("Move up");
      await shot("move-find");
      await selected.dispatchEvent("click");
      await input.dispatchEvent("compositionstart");
      await input.press("Enter");
      await input.dispatchEvent("compositionend");
      await expect(find).toBeVisible();
      expect(await calls()).toEqual(moves);
      if (!touch)
        await p.evaluate(() =>
          Object.defineProperty(navigator, "platform", {
            value: "MacIntel",
            configurable: true,
          }),
        );
      await input.fill(">reorder");
      await input.press("ArrowDown");
      await expect(selected).toHaveAccessibleName("Move down");
      if (!touch) {
        await expect(hint).toHaveText("⇧⌘↓");
        await shot("move-mac");
      }
      await input.press("Enter");
      moves.push([c, c, b, 1]);
      await check(13, moves);
      await shot("move-down");
      await open();
      await input.fill(">move up");
      await press(selected);
      moves.push([b, b, c, 1]);
      await check(12, moves);
      await open();
      await choose(">undo");
      await check(13, moves);
      await open();
      await choose(">redo");
      await check(12, moves);
      await press(button("More"));
      await expect(button("Move up")).toHaveAttribute(
        "aria-keyshortcuts",
        /Control\+Shift\+ArrowUp/,
      );
      if (!touch)
        await expect(button("Move up").locator("kbd")).toHaveText("⇧⌘↑");
      await press(button("Move up"));
      moves.push([b, b, a, 1]);
      await check(11, moves);
      await p.keyboard.press("Control+z");
      await check(12, moves);
      // Indent Red torch into Night hike. The previous sibling of Spare is
      // now the entire Night hike branch, not its last visible descendant.
      await p.keyboard.press("Tab");
      await ready();
      await spare.focus();
      await p.keyboard.press(up);
      await expect(source(11)).toContainText("Spare");
      await expect(source(12)).toHaveText("Night hike");
      await expect(source(13)).toHaveText("Red torch");
      await expect(spare).toBeFocused();
      moves.push([c, c, a, 1]);
      expect(await calls()).toEqual(moves);
      await p.keyboard.press("Control+z");
      await p.keyboard.press("Control+z");
      await ready();
      await expect(source(12)).toHaveText("Red torch");
      console.log(
        name,
        "both modifiers, physical pair and branch, locked predecessor, backward selection, IME, Move to priority, More, Find Enter/tap and history passed",
      );

      for (const cancel of ["focus", "range", "composition", "route"]) {
        await torch.focus();
        await hold();
        await p.keyboard.press(up);
        await held();
        if (cancel === "focus") {
          await hike.focus();
          await torch.focus();
        }
        if (cancel === "range")
          await torch.evaluate((el) => getSelection().selectAllChildren(el));
        if (cancel === "composition") {
          await torch.dispatchEvent("compositionstart");
          await torch.dispatchEvent("compositionend");
        }
        if (cancel === "route")
          await p.evaluate(() =>
            history.replaceState({}, "", location.href + "&sync"),
          );
        await release();
        expect(await calls()).toEqual(moves);
        if (cancel === "route")
          await p.evaluate((url) => history.replaceState({}, "", url), url);
      }
      for (const cancel of ["query", "selection", "close"]) {
        await torch.focus();
        await open();
        await hold();
        await choose(">reorder");
        await held();
        if (cancel === "query") await input.fill(">move down");
        if (cancel === "selection") await input.press("ArrowDown");
        if (cancel === "close") await input.press("Escape");
        await release();
        expect(await calls()).toEqual(moves);
        if (cancel !== "close") await input.press("Escape");
      }
      await press(button("Show mirror children").first());
      const preview = p
        .getByRole("group", { name: "Mirror children" })
        .getByRole("textbox")
        .filter({ hasText: "Dust cover" });
      await preview.focus();
      await p.keyboard.press(up);
      await open();
      await input.fill(">reorder");
      await expect(actions).toHaveCount(0);
      await input.press("Escape");
      await press(button("Hide mirror children"));
      await torch.focus();
      await open();
      await input.fill("Night OR Spare");
      await press(button("Show in outline", find));
      await expect(torch).toHaveCount(0);
      await hike.focus();
      await p.keyboard.press(down);
      await expect(p.locator("#captureToast")).toContainText("down");
      await open();
      await input.fill(">reorder");
      await expect(action("Move down")).toHaveCount(0);
      await input.press("Escape");
      await press(button("Clear outline filter"));
      // Delay this tab's save acknowledgement until the peer has committed a newer revision.
      await hold();
      await torch.fill("Red torch ready");
      await held();
      await open();
      await input.fill(">move down");
      const peer = await context.newPage();
      await peer.goto(url);
      await expect(
        peer.getByRole("textbox").filter({ hasText: "Red torch ready" }),
      ).toBeVisible();
      await peer
        .getByRole("textbox")
        .filter({ hasText: "Night hike" })
        .fill("Moon walk");
      await expect(peer.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
      await peer.close();
      await p.bringToFront();
      const reload = button("Reload", find),
        state = p.locator("#localState");
      await input.press("Enter");
      await expect(state).toHaveAttribute("data-state", "pending");
      await expect(reload).toHaveCount(0);
      await release();
      await expect(find.getByRole("status")).toContainText("Nothing moved");
      await expect(reload).toBeInViewport();
      await expect(actions).toHaveCount(0);
      await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/);
      await expect(button("Run", find)).toHaveCount(0);
      await expect(state).not.toContainText("Saved locally");
      await shot("move-stale");
      await p.keyboard.press("ArrowDown");
      await p.keyboard.press("Enter");
      await expect(reload).toBeVisible();
      await expect(selected).toHaveCount(0);
      await p.evaluate(() =>
        history.replaceState({}, "", location.href + "&sync"),
      );
      await press(reload);
      await expect(find.getByRole("status")).toContainText(
        "Keep this tab open",
      );
      await p.evaluate((url) => history.replaceState({}, "", url), url);
      await input.press("Escape");
      await torch.focus();
      await p.keyboard.press(up);
      await expect(p.locator("#status")).toContainText("Nothing moved");
      await expect(torch).toBeFocused();
      expect(await calls()).toEqual(moves);
      await open();
      await input.fill(">reorder");
      await press(action("Move up"));
      await expect(reload).toBeVisible();
      expect(await calls()).toEqual(moves);
      await press(reload);
      await expect(source(11)).toHaveText("Moon walk");
      await ready();
      await expect(source(12)).toHaveText("Red torch ready");
      await expect(source(13)).toContainText("Spare");
      await torch.focus();
      await shot("move-reloaded");
      console.log(
        name,
        "delayed focus/range/composition/route/query/selection/close, projected child, hidden sibling, stale peer, canceled and explicit reload passed",
      );

      // A failed checkpoint is not a clean but outdated copy. Never offer a reload over it.
      await p.evaluate(() => (probe.abortSave = true));
      await torch.fill("Red torch draft");
      await expect(state).toHaveAttribute("data-state", "error");
      await open();
      await choose(">move down");
      await expect(find.getByRole("status")).toContainText("Unsaved edits");
      await expect(reload).toHaveCount(0);
      await expect(actions).toHaveCount(0);
      await input.press("Escape");
      await expect(torch).toHaveText("Red torch draft");
      await press(button("Retry"));
      await ready();
      await p.reload();
      await expect(source(12)).toHaveText("Red torch draft");
      expect(await calls()).toEqual([]);
      console.log(name, "unsaved draft kept, Retry and reload passed");

      // Install the private lab entirely in memory: no service and no writes
      // outside this new browser context. Read-only checks carry only the base.
      const sent = [];
      await p.route("**/*", (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === "/lab") {
          const body = route.request().postDataJSON();
          if (body.action === "check") {
            expect(body).toEqual({
              client: "web",
              action: "check",
              base: "local-test",
            });
            return route.fulfill({ json: { state: "unchanged" } });
          }
          sent.push(body);
          const nodes = ["One", "Two", "Three"].map((text, i) => ({
            text,
            id: String(i + 1),
            parentId: null,
            prevSiblingId: i ? String(i) : null,
            isTask: false,
            completed: false,
            locked: false,
            collapsed: false,
            bookmarkedAt: null,
            mirrorOf: null,
            createdAt: 1,
            updatedAt: 1,
            origin: null,
            kind: null,
          }));
          return route.fulfill({
            json: { state: "ready", base: "local-test", nodes },
          });
        }
        if (pathname !== "/" && pathname !== "/lab.js") return route.fallback();
        return route.fulfill({
          contentType:
            pathname === "/" ? "text/html; charset=utf-8" : "text/javascript",
          body: readFileSync(
            join(dist, pathname === "/" ? "index.html" : "lab.js"),
            "utf8",
          ).replace("http://127.0.0.1:4767", origin),
        });
      });
      await p.goto(origin + "/?pilot&local&lab");
      await ready();
      await press(button("More"));
      await press(button("Open shared test outline"));
      await press(button("Open as copy"));
      await p.waitForURL(/copy=/);
      await ready();
      await expect(source(2)).toHaveValue("Two");
      await expect(button("Find")).toHaveCount(0);
      await source(1).focus();
      await p.keyboard.press("Shift+ArrowDown");
      await p.keyboard.press("Control+a");
      await p.keyboard.press("Control+a");
      await expect(source(1)).toBeFocused();
      await expect(dialog("Select bullets")).toHaveCount(0);
      expect(
        await source(1).evaluate((el) => [el.selectionStart, el.selectionEnd]),
      ).toEqual([0, 3]);
      await press(button("More"));
      await expect(button("Move down")).toBeVisible();
      for (const label of ["Send to Today", "Mirror to Today"])
        await expect(button(label)).toHaveCount(0);
      await press(button("Close", dialog("More")));
      const one = await key(source(1)),
        two = await key(source(2));
      await source(1).focus();
      await source(1).evaluate((el) => el.setSelectionRange(1, 3, "backward"));
      await p.keyboard.press(down);
      await expect(source(2)).toHaveValue("One");
      await ready();
      await expect(source(2)).toBeFocused();
      expect(
        await source(2).evaluate((el) => [
          el.selectionStart,
          el.selectionEnd,
          el.selectionDirection,
        ]),
      ).toEqual([1, 3, "backward"]);
      await p.keyboard.press("Control+z");
      await expect(source(1)).toHaveValue("One");
      await ready();
      await p.keyboard.press("Control+Shift+z");
      await expect(source(2)).toHaveValue("One");
      await ready();
      await press(button("Review sync"));
      await expect(p.locator("#lab .moveSummary li")).toHaveText([
        "New order: Two then One",
      ]);
      await shot("move-lab");
      await p.keyboard.press("Escape");
      await source(2).focus();
      await hold();
      await p.keyboard.press(up);
      await held();
      await p.evaluate(() => {
        const key = "dotflowy:pilot:lab:current";
        localStorage.setItem(
          key,
          JSON.stringify({
            ...JSON.parse(localStorage.getItem(key)),
            frozen: [],
          }),
        );
      });
      await release();
      await p.keyboard.press(up);
      await expect(source(2)).toHaveValue("One");
      expect(await calls()).toEqual([[two, two, one, 1]]);
      expect(sent).toEqual([{ client: "web", action: "open" }]);
      expect(errors).toEqual([]);
      console.log(
        name,
        "ordered textarea, original selection, Undo/Redo, exact journal, frozen pair refusal and no sync passed",
      );
      return;
    }
    if (process.argv.includes("--files")) {
      const ready = () =>
        expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
      await ready();
      const row = editor("Dust cover");
      const id = await row.evaluate((el) => el.closest(".line").dataset.id);
      const field = p
        .locator(`#tree .line[data-id="${id}"] .rowText`)
        .getByRole("textbox");
      const atom = p.locator(
        `#tree .line[data-id="${id}"] .atom[data-kind="1"]`,
      );
      const missing =
        '[Map.pdf](files/12345678-1234-1234-1234-123456789012.pdf "42")';
      const twice = `${missing} and ${missing}`;
      await row.fill(twice);
      await ready();
      await expect(atom).toHaveCount(2);
      await expect(atom.first()).toHaveAttribute(
        "data-unavailable",
        "File unavailable · Map.pdf",
      );
      await expect(atom.first()).toHaveAttribute("data-repair", "Replace…");
      await expect(atom.first()).toHaveAccessibleName(
        "File unavailable · Map.pdf · Replace…",
      );
      await shot("file-missing");
      await press(atom.first());
      const sheet = dialog("Map.pdf");
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("status")).toHaveText(
        "42 B · This file is missing. Choose a document up to 10 MB. It stays in this browser copy only.",
      );
      const choose = button("Replace file…", sheet);
      await expect(choose).toBeVisible();
      await expect(button("Rename", sheet)).toBeVisible();
      await expect(button("Remove from note", sheet)).toBeVisible();
      await expect(button("Close", sheet)).toBeVisible();
      await shot("file-missing-panel");
      if (process.argv.includes("--capture")) {
        await p.emulateMedia({ colorScheme: "dark" });
        await expect(p.locator("html")).toHaveClass(/dark/);
        await shot("file-dark");
        await p.emulateMedia({ colorScheme: "light" });
      }
      await press(button("Rename", sheet));
      await expect(dialog("Rename file").getByRole("textbox")).toHaveValue(
        "Map",
      );
      await expect(button("Replace file…")).toHaveCount(0);
      await press(button("Cancel rename"));
      await press(atom.first());
      const pick = async () => {
        const pending = p.waitForEvent("filechooser");
        await press(choose);
        return pending;
      };
      await (
        await pick()
      ).setFiles({
        name: "photo.png",
        mimeType: "image/png",
        buffer: Buffer.from("not an image"),
      });
      await expect(sheet.getByRole("alert")).toHaveText(
        "File not replaced. Choose a document, not an image.",
      );
      await expect(atom.first()).toHaveText(missing);
      await expect(sheet).toBeVisible();
      await (
        await pick()
      ).setFiles({
        name: "installer.exe",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("not a document"),
      });
      await expect(sheet.getByRole("alert")).toHaveText(
        "File not replaced. Unsupported file type. Choose a document.",
      );
      await expect(atom.first()).toHaveText(missing);
      const notes = {
        name: "Route notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Trail notes\n"),
      };
      await (await pick()).setFiles(notes);
      await expect(sheet).toHaveCount(0);
      await ready();
      const replaced = await field.textContent();
      expect(replaced).toMatch(
        /^\[Route notes\.txt\]\(files\/[a-f0-9-]{36}\.txt "12"\) and \[Map\.pdf\]\(files\/12345678-1234-1234-1234-123456789012\.pdf "42"\)$/,
      );
      await expect(atom).toHaveCount(2);
      expect(await atom.first().getAttribute("data-unavailable")).toBeNull();
      await expect(atom.first()).toHaveAccessibleName(
        "File actions for Route notes.txt",
      );
      await expect(atom.nth(1)).toHaveText(missing);
      await expect(atom.first()).toBeFocused();
      await expect(p.locator("#plugin")).not.toHaveClass(/file/);
      await shot("file-replaced");
      await p.keyboard.press("Control+z");
      await ready();
      await expect(field).toHaveText(twice);
      await expect(atom).toHaveCount(2);
      await expect(atom.first()).toHaveAttribute(
        "data-unavailable",
        "File unavailable · Map.pdf",
      );
      await expect(atom.first()).toHaveAttribute("data-repair", "Replace…");
      await shot("file-undo");
      await p.keyboard.press("Control+Shift+z");
      await ready();
      await expect(field).toHaveText(replaced);
      await p.reload();
      await ready();
      await expect(field).toHaveText(replaced);
      const stored = p
        .locator(`#tree .line[data-id="${id}"] .atom[data-kind="1"]`)
        .first();
      await expect(stored).toHaveAccessibleName(
        "File actions for Route notes.txt",
      );
      await press(stored);
      const saved = dialog("Route notes.txt");
      await expect(saved.getByRole("status")).toHaveText(
        "12 B · Saved in this browser. Only a .dfpack backup includes files.",
      );
      await expect(button("Download", saved)).toBeVisible();
      await expect(button("Replace file…", saved)).toHaveCount(0);
      await press(button("Close", saved));
      await press(atom.nth(1));
      const chooser = await pick();
      const peer = await context.newPage();
      await peer.goto(url);
      await peer
        .getByRole("textbox")
        .filter({ hasText: "Red torch" })
        .fill("Blue torch");
      await expect(peer.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
      await peer.close();
      await p.bringToFront();
      await chooser.setFiles(notes);
      await expect(sheet.getByRole("alert")).toContainText(
        "File not replaced. This copy is no longer current.",
      );
      await expect(choose).toBeHidden();
      await shot("file-conflict");
      await press(button("Back up this tab…", sheet));
      await expect(dialog("Back up outline")).toBeVisible();
      await p.reload();
      await ready();
      await expect(editor("Blue torch")).toBeVisible();
      await expect(field).toHaveText(replaced);
      expect(errors).toEqual([]);
      console.log(
        name,
        "missing document picker, file validation, occurrence scope, Undo/Redo and reload passed",
      );
      return;
    }
    await open();
    await expect(button("Actions", find)).toBeInViewport();
    await shot("discover");
    await press(button("Actions", find));
    await expect(input).toHaveValue("> ");
    await expect(actions).toHaveText([
      "Quick add",
      "Today",
      "Collapse allEntire outline",
      "Expand allEntire outline",
      "Hide completed",
      "Turn on Spotlight",
      "Copy as MarkdownEntire outline, including hidden bullets",
      "Appearance",
      "Trash…",
      "Plugins",
      "Recovery Center",
    ]);
    await expect(selected).toHaveAccessibleName("Quick add");
    await shot("home");
    await input.press("ArrowUp");
    await expect(selected).toHaveAccessibleName("Recovery Center");
    await input.press("ArrowDown");
    await expect(selected).toHaveAccessibleName("Quick add");
    await input.fill(">lock");
    await expect(find.getByRole("status")).toContainText("tap a bullet");
    await shot("missing");
    await input.fill("  >  daily  ");
    await expect(selected).toHaveAccessibleName("Today");
    await expect(button("Filters", find)).toBeHidden();
    await expect(button("Show in outline", find)).toBeHidden();
    await input.press("Shift+Enter");
    await expect(input).toBeFocused();
    await input.dispatchEvent("compositionstart");
    await input.press("Enter");
    await press(selected);
    await expect(find).toBeVisible();
    await input.dispatchEvent("compositionend");
    await input.fill("> is:todo");
    await expect(find.getByRole("option")).toHaveCount(0);
    await expect(button("Clear filters", find)).toBeHidden();
    await shot("none");
    await press(button("Find notes", find));
    await expect(input).toHaveValue("is:todo");
    await expect(actions).toHaveCount(0);
    await expect(selected).toContainText("Pack the telescope");
    await input.fill("note");
    await expect(selected).toContainText("Field notes");
    await expect(find.getByRole("group", { name: "Notes" })).toContainText(
      "Notes · 2 matches",
    );
    await expect(find.getByRole("option").first()).toHaveAccessibleName(
      "Quick add",
    );
    await expect(actions).toHaveText(["Quick add", "Today"]);
    await shot("mixed");
    await input.press("Enter");
    await press(button("Back to search"));
    await expect(input).toHaveValue("note");
    await expect(selected).toContainText("Field notes");
    await input.press("ArrowUp");
    await expect(selected).toHaveAccessibleName("Today");
    await input.press("ArrowUp");
    await expect(selected).toHaveAccessibleName("Quick add");
    await input.press("Enter");
    await expect(dialog("Quick add").getByRole("textbox")).toBeFocused();
    await press(button("Choose destination"));
    const dest = dialog("Choose destination");
    await dest.getByRole("combobox").fill("> daily");
    await expect(dest.locator("[data-action],#browseActions")).toHaveCount(0);
    await dest.getByRole("combobox").press("Escape");
    await press(button("Close", dialog("Quick add")));
    await open();
    await choose(">hide completed");
    await expect(find).toBeHidden();
    await open();
    await input.fill("done");
    await expect(selected).toHaveAccessibleName("Show completed");
    await press(selected);
    await open();
    await choose(">theme");
    await expect(p.locator("#appearance")).toBeInViewport();
    await expect(
      p.locator("#appearance [name=appearance]:checked"),
    ).toBeFocused();
    await p.keyboard.press("Escape");
    await open();
    await choose("> daily");
    await expect(p.locator("#week")).toBeVisible();
    await press(button("Back"));
    console.log(
      name,
      "Home, Actions, aliases, IME, scope-free mode, first note, Back, Quick add, destinations, display, Appearance and Today passed",
    );

    await press(dust);
    await p.keyboard.press("Control+f");
    await input.fill("> zen");
    await input.press("Enter");
    await expect(dust).toBeFocused();
    await expect(p.locator("main")).toHaveClass(/spotlight-on/);
    await open();
    await input.fill(">");
    await expect(action("Turn off Spotlight")).toBeVisible();
    await expect(selected).toHaveAccessibleName("Zoom in");
    await expect(
      find
        .getByRole("group", { name: "On: Dust cover" })
        .getByRole("option")
        .first(),
    ).toBeInViewport();
    await expect(action("Zoom in")).toHaveAccessibleDescription(
      "On Dust cover",
    );
    await shot("target");
    await press(action("Turn off Spotlight"));
    await expect(dust).toBeFocused();
    await dust.evaluate((el) => getSelection().selectAllChildren(el));
    await p.keyboard.press("Meta+k");
    await expect(p.locator("#label")).toHaveValue("Dust cover");
    await expect(find).toBeHidden();
    await press(p.locator("#cancel"));
    await open();
    await input.fill("lock");
    await expect(selected).toContainText("Locked archive");
    await expect(action("Lock branch…")).toHaveAccessibleDescription(
      "On Dust cover",
    );
    await shot("mixed-target");
    await input.press("ArrowUp");
    await input.press("Enter");
    const lock = dialog("Lock this branch?");
    await expect(lock).toContainText("Dust cover");
    await expect(button("Cancel", lock)).toBeFocused();
    await shot("confirm");
    await press(button("Cancel", lock));
    await expect(dust).toBeEditable();
    await open();
    await input.fill(">");
    await expect(action("Lock branch…")).toHaveCount(0);
    await expect(action("Zoom in")).toHaveCount(0);
    await input.press("Escape");
    for (const [query, title] of [
      [">move", "Move bullet"],
      [">mirror", "Mirror to"],
    ]) {
      await press(dust);
      await open();
      await choose(query);
      await expect(dialog(title)).toContainText("Dust cover");
      await expect(
        dialog(title).locator("#browseActions,[data-action]"),
      ).toHaveCount(0);
      await press(button("Cancel", dialog(title)));
    }
    await press(archive);
    await open();
    await input.fill(">");
    await expect(action("Unlock branch…")).toHaveAccessibleDescription(
      "On Locked archive",
    );
    await expect(action("Move to…")).toHaveAccessibleDescription(
      "On Locked archive",
    );
    await input.press("Escape");
    await press(dust);
    await open();
    await choose(">zoom");
    await expect(button("Back")).toBeVisible();
    await open();
    await input.fill(">");
    await expect(action("Zoom in")).toHaveCount(0);
    await expect(action("Lock branch…")).toHaveAccessibleDescription(
      "On Dust cover",
    );
    await press(action("Lock branch…"));
    await expect(dialog("Lock this page?")).toContainText("Dust cover");
    await press(button("Cancel"));
    await press(button("Back"));
    await press(button("Zoom in: Field notes 🌙").first());
    await press(dust);
    await open();
    await press(button("Home", find));
    await input.fill(">lock");
    await expect(selected).toHaveAccessibleDescription("On Dust cover");
    await press(button("Find notes", find));
    await expect(button("Home", find)).toHaveAttribute("aria-pressed", "true");
    await expect(selected).toContainText("Locked archive");
    await input.press("Escape");
    await open();
    await input.fill(">lock");
    await expect(selected).toHaveAccessibleDescription("On Field notes 🌙");
    await input.press("Escape");
    await press(button("Back"));
    console.log(
      name,
      "Spotlight resume, selected-text Mod+K, pointer and keyboard targets, Move, Mirror, locks, zoom root, scope and no Home fallback passed",
    );

    await press(dust);
    await p.keyboard.press("Control+f");
    await choose(">protect");
    await press(button("Lock", lock));
    await expect(dust).not.toBeEditable();
    await expect(dust).toBeFocused();
    await open();
    await input.fill(">");
    await expect(action("Unlock branch…")).toHaveAccessibleDescription(
      "On Dust cover",
    );
    await p.emulateMedia({ colorScheme: "dark" });
    await expect(p.locator("html")).toHaveClass(/dark/);
    await shot("dark");
    await press(action("Unlock branch…"));
    await press(button("Unlock", dialog("Unlock this branch?")));
    await expect(dust).toBeEditable();
    await p.emulateMedia({ colorScheme: "light" });
    await press(button("Show mirror children").first());
    const preview = p
      .getByRole("group", { name: "Mirror children" })
      .getByRole("textbox")
      .filter({ hasText: "Dust cover" });
    await press(preview);
    await open();
    await input.fill(">");
    await expect(action("Zoom in")).toHaveCount(0);
    await expect(action("Lock branch…")).toHaveCount(0);
    await input.press("Escape");
    await press(button("Hide mirror children"));
    await p.evaluate(() => {
      const key = "dotflowy:pilot:saved-queries";
      localStorage.setItem(
        key,
        JSON.stringify([
          { id: "one", name: "Theme", query: ">today", createdAt: 1 },
        ]),
      );
      dispatchEvent(new StorageEvent("storage", { key }));
    });
    await open();
    await input.fill("theme");
    await expect(button("Theme", find)).toBeVisible();
    await input.press("Enter");
    await expect(input).toHaveValue(">today");
    await expect(actions).toHaveCount(0);
    await expect(button("Show in outline", find)).toBeVisible();
    await input.fill(">theme");
    await expect(selected).toHaveAccessibleName("Appearance");
    await expect(button("Theme", find)).toBeHidden();
    await input.press("Escape");
    console.log(
      name,
      "confirmed lock and unlock, projected child exclusion and saved-filter priority passed",
    );

    const tree = p.locator("#tree"),
      toast = p.locator("#captureToast");
    const ready = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    const calls = () =>
      p.evaluate(() => [probe.folds, probe.markdown, probe.writes.length]);
    const copy = action("Copy as Markdown");
    await open();
    await choose("markdown");
    await expect(find).toBeVisible();
    await expect(copy).toHaveCount(0);
    for (const query of [">collapse", ">expand", ">markdown"]) {
      await input.fill(query);
      await expect(selected).toBeVisible();
      await selected.dispatchEvent("click");
      await input.dispatchEvent("keydown", { key: "Enter" });
      await expect(find).toBeVisible();
    }
    await input.dispatchEvent("compositionstart");
    await input.press("Enter");
    await press(copy);
    await expect(find).toBeVisible();
    await input.dispatchEvent("compositionend");
    await input.press("Escape");
    await press(button("More"));
    await press(button("Scribble"));
    await expect(p.locator("html")).toHaveClass(/scribble/);
    await open();
    await choose(">markdown");
    await expect(copy).toHaveCount(0);
    await input.press("Escape");
    await press(button("More"));
    await press(
      dialog("More").getByRole("button", { name: /^Scribble/, pressed: true }),
    );
    await press(button("Today's daily note"));
    await expect(p.locator("#emptyDay")).toBeVisible();
    await open();
    await input.fill(">");
    await expect(
      find.locator('[data-action="3"],[data-action="4"],[data-action="9"]'),
    ).toHaveCount(0);
    await input.press("Escape");
    await press(button("Back"));
    await open();
    await input.fill("Dust");
    await press(button("Show in outline", find));
    await expect(tree).toHaveAttribute("data-filtered", "");
    await open();
    await input.fill(">");
    await expect(action("Collapse all")).toHaveCount(0);
    await expect(action("Expand all")).toHaveCount(0);
    await input.press("Escape");
    await press(button("Clear outline filter"));
    await ready();
    await open();
    for (const cancel of ["reopen", "query", "route", "root"]) {
      await p.evaluate(() => (probe.hold = true));
      await choose(">collapse");
      await p.waitForFunction(() => !!probe.release);
      await expect(find).toBeVisible();
      if (cancel === "reopen") {
        await input.press("Escape");
        await open();
        await input.fill(">collapse");
      }
      if (cancel === "query") await input.fill(">expand");
      if (cancel === "route")
        await p.evaluate(() =>
          history.replaceState({}, "", location.href + "&sync"),
        );
      if (cancel === "root")
        await tree.evaluate((el) => (el.dataset.root = "99"));
      await p.evaluate(() => probe.release());
      await expect(find).toBeVisible();
      if (cancel === "route")
        await p.evaluate((url) => history.replaceState({}, "", url), url);
      if (cancel === "root")
        await tree.evaluate((el) => (el.dataset.root = "0"));
      expect(await calls()).toEqual([[], [], 0]);
    }
    await input.press("Escape");
    console.log(
      name,
      "untrusted gestures, plain unmatched Return, IME, Scribble, empty date, filtered folds and delayed cancellation passed",
    );

    await press(dust);
    await dust.evaluate((el) => getSelection().selectAllChildren(el));
    await open();
    await input.fill(">collapse");
    await expect(selected).toHaveAccessibleDescription("Entire outline");
    await input.press("Enter");
    await expect(find).toBeHidden();
    await ready();
    await expect(dust).toHaveCount(0);
    expect(await calls()).toEqual([[[0, true]], [], 0]);
    await open();
    await input.fill(">markdown");
    await expect(copy).toHaveAccessibleDescription(
      "Entire outline, including hidden bullets",
    );
    await shot("markdown");
    await input.press("Enter");
    await expect(toast).toContainText("Outline copied as Markdown");
    const home = await p.evaluate(() => probe.writes[0]);
    expect(home).toMatchObject({ trusted: true, gesture: "Enter" });
    expect(home.text).toContain("Dust cover");
    expect(home.text).toContain("Locked archive");
    await open();
    await input.fill(">");
    await press(action("Expand all"));
    await expect(find).toBeHidden();
    await ready();
    await expect(dust).toBeFocused();
    expect(await p.evaluate(() => String(getSelection()))).toBe("Dust cover");
    expect(await calls()).toEqual([
      [
        [0, true],
        [0, false],
      ],
      [0, 0],
      1,
    ]);
    await p.evaluate(() => (probe.refuse = true));
    await open();
    await choose(">collapse");
    await expect(toast).toContainText("Couldn’t change this view");
    await expect(dust).toBeFocused();
    await p.evaluate(() => (probe.refuse = false));
    await press(button("Zoom in: Field notes 🌙").first());
    await press(dust);
    const root = Number(await tree.getAttribute("data-root"));
    expect(root).toBeGreaterThan(0);
    await open();
    await input.fill(">slides");
    await selected.dispatchEvent("click");
    await expect(find).toBeVisible();
    await input.press("Enter");
    await expect(dialog("Presentation")).toContainText("Field notes");
    await press(button("Exit presentation"));
    await press(dust);
    await open();
    await press(button("Home", find));
    await input.fill(">");
    await expect(action("Collapse all")).toHaveAccessibleDescription(
      "This page",
    );
    await expect(copy).toHaveAccessibleDescription(
      "This page, including hidden bullets",
    );
    await shot("page-actions");
    await press(copy);
    await expect(toast).toContainText("Page copied as Markdown");
    await expect(dust).toBeFocused();
    const page = await p.evaluate(() => probe.writes[1]);
    expect(page).toMatchObject({ trusted: true, gesture: "click" });
    expect(page.text).toMatch(/^Field notes 🌙\n[^]*Dust cover$/);
    expect(page.text).not.toContain("Locked archive");
    await p.evaluate(() => (probe.deny = true));
    await open();
    await input.fill(">markdown");
    if (touch) {
      await p.setViewportSize({ width: 466, height: 288 });
      await press(button("Run", find));
      await p.setViewportSize({ width: 390, height: 844 });
    } else await input.press("Enter");
    const manual = dialog("Copy Markdown manually"),
      text = manual.getByRole("textbox", { name: "Markdown" });
    await expect(text).not.toBeEditable();
    await expect(text).toHaveValue(page.text);
    expect(
      await text.evaluate((el) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([0, page.text.length]);
    await shot("manual");
    await press(button("Done", manual));
    await p.evaluate(() => (probe.deny = false));
    await open();
    await input.fill(">");
    await press(action("Collapse all"));
    await expect(find).toBeHidden();
    await ready();
    await open();
    await choose(">expand");
    await expect(find).toBeHidden();
    await ready();
    expect(await calls()).toEqual([
      [
        [0, true],
        [0, false],
        [0, true],
        [root, true],
        [root, false],
      ],
      [0, 0, root, root, root, root],
      3,
    ]);
    await p.evaluate(() => (probe.deny = "later"));
    await open();
    await choose(">markdown");
    await open();
    await input.fill(">");
    await expect(copy).toHaveCount(0);
    await input.press("Escape");
    await press(button("Back"));
    await expect(tree).toHaveAttribute("data-root", "0");
    await p.evaluate(() => {
      probe.deny = false;
      probe.reject();
    });
    await expect(toast).toContainText("Nothing copied");
    await expect(manual).toHaveCount(0);
    console.log(
      name,
      "trusted click and Enter, page vs Home, folded Markdown, selection resume, fold refusal, manual fallback and late denial after navigation passed",
    );

    const checkBookmark = async (saved) => {
      await press(button("Bookmarks"));
      await expect(button("Open Dust cover", dialog("Bookmarks"))).toHaveCount(
        Number(saved),
      );
      await press(button("Done", dialog("Bookmarks")));
    };
    await checkBookmark(false);
    await press(dust);
    await open();
    await choose(">bookmark");
    await ready();
    await checkBookmark(true);
    await open();
    await choose(">undo");
    await ready();
    await checkBookmark(false);
    await open();
    await choose(">redo");
    await ready();
    await checkBookmark(true);
    await press(dust);
    await open();
    await choose(">remove bookmark");
    await ready();
    await checkBookmark(false);
    await press(dust);
    await open();
    await choose(">timer");
    await expect(dialog("Focus session")).toContainText("Dust cover");
    await shot("timer");
    await press(button("Cancel", dialog("Focus session")));
    for (const [q, title] of [
      [">trash", "Trash"],
      [">plugins", "Plugins"],
      [">versions", "Recovery Center"],
    ]) {
      await open();
      await choose(q);
      await expect(dialog(title)).toBeVisible();
      await p.keyboard.press("Escape");
    }
    console.log(
      name,
      "bookmark, Undo and Redo, explicit removal, timer target, Trash and Recovery Center passed",
    );

    if (touch) {
      await press(editor("Pack the telescope"));
      await open();
      await p.setViewportSize({ width: 320, height: 568 });
      await input.fill(">");
      await input.press("ArrowUp");
      await input.press("ArrowUp");
      await expect(selected).toBeInViewport({ ratio: 0.99 });
      await shot("narrow");
      await p.setViewportSize({ width: 466, height: 288 });
      await input.fill(">zoom");
      await expect(selected).toBeInViewport({ ratio: 0.99 });
      await shot("short");
      await p.setViewportSize({ width: 390, height: 844 });
      await input.press("Escape");
    }
    await press(dust);
    await open();
    await input.fill(">lock");
    const old = await selected.elementHandle();
    await input.fill(">move");
    await old.evaluate((el) => el.click());
    await expect(selected).toHaveAccessibleName("Move to…");
    await p.evaluate(() =>
      history.replaceState({}, "", location.href + "&sync"),
    );
    await input.press("Enter");
    await expect(find).toBeVisible();
    await expect(actions).toHaveCount(0);
    await p.goto(url + "&daily=off");
    await open();
    await input.fill(">");
    await expect(action("Today")).toHaveCount(0);
    await input.press("Escape");
    await press(dust);
    await open();
    await choose(">lock");
    await expect(lock).toBeVisible();
    const peer = await context.newPage();
    await peer.goto(url);
    await peer
      .getByRole("textbox")
      .filter({ hasText: "Red torch" })
      .fill("Blue torch");
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await peer.close();
    await p.bringToFront();
    await press(button("Lock", lock));
    await expect(lock.getByRole("alert")).toContainText(
      "saved outline changed",
    );
    await shot("stale");
    await press(button("Close", lock));
    await expect(dust).toBeEditable();
    await open();
    await choose(">collapse");
    await expect(toast).toContainText("saved outline changed");
    await expect(dust).toBeVisible();
    expect(await calls()).toEqual([[], [], 0]);
    await shot("stale-fold");
    await p.goto(url + "&sync");
    await expect(p.locator("#tree .line").first()).toBeVisible();
    await open();
    await input.fill(">");
    await expect(find.locator("#browseActions,[data-action]")).toHaveCount(0);
    expect(errors).toEqual([]);
    console.log(
      name,
      "detached command, changed route, Daily disabled and stale peer lock and fold refusal passed",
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
