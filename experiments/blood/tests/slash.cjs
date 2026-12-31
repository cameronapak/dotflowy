// node slash.cjs [--capture] [chromium|webkit]
// Like actions.cjs, all requests are fulfilled from this copy or aborted.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const origin = "https://actions.test",
  url = origin + "/?pilot&local&expedition";
const dist = join(__dirname, "../web");

async function check(engine) {
  const touch = engine === webkit,
    name = engine.name();
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      ...(touch
        ? devices["iPhone 14"]
        : { viewport: { width: 1128, height: 657 } }),
      timezoneId: "America/Los_Angeles",
      deviceScaleFactor: 2,
      serviceWorkers: "block",
    });
    const errors = [];
    context.on("weberror", (e) => {
      errors.push(e.error());
      console.error(e.error());
    });
    context.setDefaultTimeout(4000);
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url()),
        file = u.pathname.slice(1) || "index.html";
      const path = join(dist, file);
      return u.origin === origin &&
        /^[\w.-]+$/.test(file) &&
        existsSync(path) &&
        route.request().method() === "GET"
        ? route.fulfill({ path })
        : route.abort();
    });
    const p = await context.newPage();
    await p.clock.setFixedTime(new Date("2031-08-13T03:00:00Z"));
    await p.goto(url);
    const ready = () =>
      expect(p.locator("#localState")).toHaveAttribute("data-state", "saved");
    const press = (el) => (touch ? el.tap() : el.click());
    const key = (k) => p.keyboard.press(k),
      type = (text) => p.keyboard.insertText(text);
    const source = (n) =>
      p.getByRole("textbox", { name: new RegExp(`^Edit source ${n}\\b`) });
    const torch = source(12),
      hike = source(11),
      list = p.locator("#commands");
    const selected = list.locator("[aria-selected=true]");
    const option = (name) => list.getByRole("option", { name, exact: true });
    const shot = async (tag) => {
      await p.evaluate(() => document.fonts.ready);
      await expect(list).toBeInViewport({ ratio: 0.99 });
      await expect(selected).toBeInViewport({ ratio: 0.99 });
      expect(
        await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBeTruthy();
      if (process.argv.includes("--capture"))
        await p.screenshot({ path: join(__dirname, `${name}-${tag}.png`) });
    };
    const caret = async (el, at) => {
      await expect(el).toBeFocused();
      expect(
        await el.evaluate((field) => {
          const s = getSelection(),
            r = document.createRange();
          if (!s.isCollapsed || !field.contains(s.anchorNode)) return null;
          r.selectNodeContents(field);
          r.setEnd(s.anchorNode, s.anchorOffset);
          return r.toString().length;
        }),
      ).toBe(at);
    };
    const atEnd = async (el) => {
      await el.focus();
      await el.evaluate((field) => {
        const s = getSelection();
        s.selectAllChildren(field);
        s.collapseToEnd();
      });
    };
    await expect(torch).toHaveText("Red torch");
    await ready();
    if (touch)
      expect(
        await p.evaluate(() => matchMedia("(pointer:coarse)").matches),
      ).toBe(true);
    await atEnd(torch);
    await p.keyboard.type(" /");
    await expect(list).toHaveAccessibleName("Slash commands");
    const first = "To-do";
    await expect(selected).toHaveAccessibleName(first);
    await expect(torch).toHaveAttribute("aria-controls", "commands");
    await expect(torch).toHaveAttribute(
      "aria-activedescendant",
      await selected.getAttribute("id"),
    );
    await shot("commands");
    await key("ArrowUp");
    await expect(selected).toHaveAccessibleName("Delete");
    await shot("wrap");
    await key("ArrowDown");
    await expect(selected).toHaveAccessibleName(first);
    if (!touch) {
      await option("Bold").hover();
      await expect(selected).toHaveAccessibleName("Bold");
    }
    await key("Escape");
    await expect(list).toBeHidden();
    await expect(torch).toHaveText("Red torch /");
    await caret(torch, 11);
    await expect(torch).not.toHaveAttribute("aria-controls", "commands");
    await type("bo");
    const old = await option("Bold").elementHandle();
    await atEnd(hike);
    await type(" /bo");
    await expect(selected).toHaveAccessibleName("Bold");
    await old.evaluate((el) => el.click());
    await expect(hike).toHaveText("Night hike /bo");
    await expect(torch).toHaveText("Red torch /bo");
    await expect(list).toBeVisible();
    await hike.dispatchEvent("compositionstart");
    await expect(list).toBeHidden();
    await hike.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await hike.dispatchEvent("compositionend");
    await expect(selected).toHaveAccessibleName("Bold");
    await key("Tab");
    await expect(hike).toHaveText("Night hike ****");
    await caret(hike, 13);
    await key("Control+z");
    await expect(hike).toHaveText("Night hike /bo");
    await key("Control+Shift+z");
    await expect(hike).toHaveText("Night hike ****");
    await caret(hike, 13);
    await type("stars");
    await expect(hike).toHaveText("Night hike **stars**");
    console.log(
      name,
      "navigation, Escape, detached click, IME, Tab, Bold and history passed",
    );

    const original = "Plan 🌙 [sky](https://example.com/a/b?x=3) [[n_ab_12]] ";
    await torch.fill(original + "tail");
    await atEnd(torch);
    for (let n = 0; n < 4; n++) await key("ArrowLeft");
    await type("/link");
    await expect(selected).toHaveAccessibleName("Link");
    await press(selected);
    const dest = p.locator("#url");
    await expect(dest).toBeFocused();
    await expect(dest).toHaveValue("");
    await press(p.locator("#cancel"));
    await expect(torch).toHaveText(original + "/linktail");
    await caret(torch, original.length + 5);
    await key("Backspace");
    await key("Enter");
    await expect(dest).toBeFocused();
    await dest.fill("https://example.org/docs/path");
    await p.locator("#label").fill("Guide");
    await press(p.locator("#save"));
    const linked = original + "[Guide](https://example.org/docs/path)tail";
    await expect(torch).toHaveText(linked);
    await caret(torch, linked.length - 4);
    await key("Control+z");
    await expect(torch).toHaveText(original + "/lintail");
    await key("Control+Shift+z");
    await expect(torch).toHaveText(linked);
    for (const [query, label, syntax, at] of [
      ["italic", "Italic", "**", 1],
      ["strike", "Strikethrough", "~~~~", 2],
      ["underline", "Underline", "~~", 1],
      ["highlight", "Highlight", "====", 2],
      ["spoiler", "Spoiler", "||||", 2],
      ["cite", "Quote", "> ", 2],
    ]) {
      await torch.fill("/" + query);
      await expect(selected).toHaveAccessibleName(label);
      await press(selected);
      expect(await torch.textContent()).toBe(syntax);
      await caret(torch, at);
    }
    for (const literal of [
      "https://example.org/bold",
      "folder/todo",
      "/notacommand",
    ]) {
      await torch.fill(literal);
      await expect(list).toBeHidden();
      await expect(torch).toHaveText(literal);
    }
    await torch.fill("[Visible title](https://example.org/a)");
    await torch.evaluate((field) => {
      const run = [...field.children].find(
        (el) => el.textContent === "Visible title",
      );
      getSelection().collapse(run.firstChild, 8);
    });
    await type("/bold");
    await expect(list).toBeHidden();
    await expect(torch).toHaveText(
      "[Visible /boldtitle](https://example.org/a)",
    );
    await torch.fill("See https://example.org/a/b /date");
    await expect(selected).toHaveAccessibleName("Date");
    await press(selected);
    await expect(torch).toHaveText("See https://example.org/a/b @");
    await type("tomorrow");
    await expect(selected).toContainText("Tomorrow");
    await key("Enter");
    await expect(torch).toHaveText(
      "See https://example.org/a/b [[2031-08-13]] ",
    );
    await type("/wiki");
    await expect(selected).toHaveAccessibleName("Link to node");
    await key("Enter");
    await type("Field notes");
    await expect(list).toHaveAccessibleName("Note suggestions");
    await press(selected);
    await expect(torch).toHaveText(
      "See https://example.org/a/b [[2031-08-13]] [[n_ab_12]] ",
    );
    console.log(
      name,
      "all text commands, Link Cancel/Save/Undo/Redo, URL, date and note passed",
    );

    await hike.fill(
      "Visit #Camp #Campfire #cAMP #Tokyo `#Camper` [#Camera](https://example.org) ||#Camouflage||",
    );
    await torch.fill("Hike 🌙 #Cabin /tag");
    await expect(selected).toHaveAccessibleName("Tag");
    await key("Enter");
    await expect(torch).toHaveText("Hike 🌙 #Cabin #");
    await expect(list).toHaveAccessibleName("Tag suggestions");
    await type("CA");
    await expect(list.getByRole("option")).toHaveText([
      "Keep#CA",
      "#Camp",
      "#Campfire",
      "#Cabin",
    ]);
    await expect(selected).toHaveAccessibleName("Keep #CA");
    await key("ArrowDown");
    await expect(selected).toHaveAccessibleName("#Camp");
    await shot("tags");
    await press(selected);
    expect(await torch.textContent()).toBe("Hike 🌙 #Cabin #Camp ");
    await caret(torch, "Hike 🌙 #Cabin #Camp ".length);
    await key("Control+z");
    await expect(torch).toHaveText("Hike 🌙 #Cabin #CA");
    await key("Control+Shift+z");
    await expect(torch).toHaveText("Hike 🌙 #Cabin #Camp ");
    await torch.fill("Hike #camp");
    await expect(list.getByRole("option")).toHaveText([
      "Keep#camp",
      "#Campfire",
    ]);
    await key("Enter");
    expect(await torch.textContent()).toBe("Hike #camp ");
    await torch.fill("Hike #camp");
    await expect(selected).toHaveAccessibleName("Keep #camp");
    const oldTag = await selected.elementHandle();
    await torch.dispatchEvent("compositionstart");
    await expect(list).toBeHidden();
    await torch.dispatchEvent("compositionend");
    await expect(selected).toHaveAccessibleName("Keep #camp");
    await key("Escape");
    await oldTag.evaluate((el) => el.click());
    await expect(torch).toHaveText("Hike #camp");
    await torch.fill("Hike #fire");
    await key("Enter");
    expect(await torch.textContent()).toBe("Hike #fire ");
    await torch.fill("Light 🌙 tail");
    await atEnd(torch);
    for (let i = 0; i < 4; i++) await key("ArrowLeft");
    await type("#FIRE");
    await key("ArrowDown");
    await key("Tab");
    await expect(torch).toHaveText("Light 🌙 #Campfire tail");
    await caret(torch, "Light 🌙 #Campfire ".length);
    await torch.fill("Bring #NewTag");
    await expect(list).toBeHidden();
    await hike.fill("No more tags");
    await torch.fill("Trip #ca");
    await expect(list).toBeHidden();
    if (touch) {
      await p.evaluate(() => {
        Object.defineProperty(visualViewport, "height", {
          configurable: true,
          value: 422,
        });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      const command = p.locator('#editingBar [aria-label="Command menu"]');
      await expect(command).toBeVisible();
      if (process.argv.includes("--capture"))
        await p.screenshot({
          path: join(__dirname, "webkit-toolbar.png"),
          clip: { x: 0, y: 0, width: p.viewportSize().width, height: 422 },
        });
      await hike.fill("Plan #Cabin #Camp #Campfire #California");
      await torch.fill("Trip #ca");
      await expect(selected).toHaveAccessibleName("Keep #ca");
      await expect(p.locator("#editingBar")).toBeHidden();
      const [popup, line] = await p.evaluate(() =>
        ["#commands", '[aria-label="Edit source 12"]'].map((selector) =>
          document.querySelector(selector).getBoundingClientRect().toJSON(),
        ),
      );
      console.log(
        "keyboard bounds",
        popup.y,
        popup.bottom,
        line.y,
        line.bottom,
      );
      expect(popup.y + popup.height).toBeLessThanOrEqual(422);
      if (process.argv.includes("--capture"))
        await p.screenshot({
          path: join(__dirname, "webkit-short-tags.png"),
          clip: { x: 0, y: 0, width: p.viewportSize().width, height: 422 },
        });
      expect(popup.bottom <= line.y || popup.y >= line.bottom).toBeTruthy();
      await key("Escape");
      await expect(command).toBeVisible();
      await press(command);
      await expect(list).toHaveAccessibleName("Slash commands");
      await key("Escape");
      await torch.evaluate((el) => getSelection().selectAllChildren(el));
      await expect(command).toBeHidden();
      await p.evaluate(() => {
        delete visualViewport.height;
        visualViewport.dispatchEvent(new Event("resize"));
      });
    }
    console.log(
      name,
      "tags, same-row reuse, concealed text, middle insertion, IME, stale picks and history passed",
    );

    {
      const line = torch.locator("xpath=../.."),
        check = line.locator(".taskCheck");
      await torch.fill("Pack spare batteries /task");
      await expect(selected).toHaveAccessibleName("To-do");
      await shot("task");
      // Virtual keyboards can deliver Return as beforeinput without a keydown.
      await torch.evaluate((field) =>
        field.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: "insertParagraph",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await expect(check).toBeVisible();
      await expect(torch).toHaveText("Pack spare batteries ");
      await key("Control+z");
      await expect(check).toHaveCount(0);
      await expect(torch).toHaveText("Pack spare batteries /task");
      await torch.fill(original + "tail");
      await atEnd(torch);
      for (let n = 0; n < 4; n++) await key("ArrowLeft");
      await type("/task");
      await expect(selected).toHaveAccessibleName("To-do");
      await key("Enter");
      await expect(check).toBeVisible();
      await expect(torch).toHaveText(original + "tail");
      await caret(torch, original.length);
      await key("Control+z");
      await expect(check).toHaveCount(0);
      await expect(torch).toHaveText(original + "/tasktail");
      await caret(torch, original.length + 5);
      await key("Control+Shift+z");
      await expect(check).toBeVisible();
      await caret(torch, original.length);
      await type("/");
      await expect(option("To-do")).toHaveCount(0);
      await expect(selected).toHaveAccessibleName("Bullet");
      await press(selected);
      await expect(check).toHaveCount(0);
      await caret(torch, original.length);
      await type("/para");
      await press(option("Paragraph"));
      await expect(line).toHaveAttribute("data-marker", "paragraph");
      await type("/");
      await expect(option("Paragraph")).toHaveCount(0);
      await press(option("Numbered list"));
      await expect(line).toHaveAttribute("data-marker", "numbered");
      await expect(torch).toHaveText(original + "tail");
      await ready();
      await p.reload();
      await ready();
      await expect(line).toHaveAttribute("data-marker", "numbered");
      await expect(torch).toHaveText(original + "tail");
      console.log(
        name,
        "four contextual marker transitions, UTF-16 caret, Undo/Redo and reload passed",
      );
    }
    const modal = p.locator("dialog[open]");
    const button = (name) => modal.getByRole("button", { name, exact: true });
    const undo = () => key("Control+z");
    const id = await torch.evaluate((el) => el.closest(".line").dataset.id);
    const line = p.locator(`.line[data-id="${id}"]`),
      places = p.locator(`.line[data-source="${id}"]`);
    await atEnd(torch);
    for (let n = 0; n < 4; n++) await key("ArrowLeft");
    await type("/move");
    await expect(selected).toHaveAccessibleName("Move");
    await expect(option("Delete")).toHaveCount(0);
    await shot("structural");
    await key("Enter");
    await expect(modal).toHaveAccessibleName("Move bullet");
    await expect(torch).toHaveText(original + "tail");
    await press(button("Cancel"));
    await expect(modal).toHaveCount(0);
    await undo();
    await expect(torch).toHaveText(original + "/movetail");
    await caret(torch, original.length + 5);
    await key("Control+Shift+z");
    await expect(torch).toHaveText(original + "tail");
    await caret(torch, original.length);

    await hike.fill("Night hike");
    for (const [query, label, index] of [
      ["up", "Move up", 11],
      ["down", "Move down", 13],
      ["top", "Move to top", 1],
      ["bottom", "Move to bottom", 14],
    ]) {
      await torch.fill("Red torch /" + query);
      await press(option(label));
      await expect(source(index)).toHaveText("Red torch");
      await expect(line.getByRole("textbox")).toHaveAccessibleName(
        "Edit source " + index,
      );
      await undo();
      await expect(torch).toHaveText("Red torch");
      await caret(torch, 10);
      if (query === "top") {
        await key("Control+Shift+z");
        await expect(source(1)).toHaveText("Red torch");
        await undo();
        await expect(torch).toHaveText("Red torch");
      }
      await undo();
      await expect(torch).toHaveText("Red torch /" + query);
    }
    // Lose and regain focus after dispatch but before the revision check
    // resolves. Only the text splice belongs in history, not the move.
    await torch.fill("Red torch /up");
    await expect(selected).toHaveAccessibleName("Move up");
    await torch.evaluate((el) =>
      document.addEventListener(
        "keydown",
        () => {
          el.blur();
          el.focus();
        },
        { once: true },
      ),
    );
    await key("Enter");
    await ready();
    await expect(torch).toHaveText("Red torch");
    await undo();
    await expect(torch).toHaveText("Red torch /up");
    await expect(hike).toHaveText("Night hike");
    await torch.fill("Red torch /move");
    await press(option("Move"));
    await press(button("Move to Night hike"));
    await expect(line).toHaveAttribute("data-depth", "1");
    await undo();
    await expect(line).toHaveAttribute("data-depth", "0");
    await torch.fill("Red torch /mirror");
    await expect(selected).toHaveAccessibleName("Mirror to");
    await key("Tab");
    await press(button("Mirror to Night hike"));
    await expect(places).toHaveCount(2);
    await expect(places.locator("[role=textbox]")).toHaveText([
      "Red torch",
      "Red torch",
    ]);
    await undo();
    await expect(places).toHaveCount(1);
    await expect(torch).toHaveText("Red torch");
    console.log(
      name,
      "Move cancel, exact mid-source splice, sibling and edge positions, Move and Mirror destinations and Undo passed",
    );

    const notes = source(1),
      mirror = p.getByRole("textbox", { name: /^Edit mirror 4\b/ });
    await atEnd(notes);
    await type(" /");
    for (const label of ["Move up", "Move to top", "Expand", "Delete"])
      await expect(option(label)).toHaveCount(0);
    await press(option("Collapse"));
    await expect(source(3)).toHaveCount(0);
    await atEnd(notes);
    await type("/expand");
    await key("Enter");
    await expect(source(3)).toHaveText("Dust cover");
    await atEnd(mirror);
    await type(" /select");
    await press(selected);
    await expect(
      modal.getByRole("checkbox", { checked: true }),
    ).toHaveAccessibleName("Field notes 🌙, Mirror");
    await press(button("Done"));
    await atEnd(mirror);
    await type("/delete");
    await press(selected);
    await expect(button("Remove this mirror")).toBeVisible();
    await expect(notes).toHaveText("Field notes 🌙");
    await press(button("Remove this mirror"));
    await expect(mirror).toHaveCount(0);
    await expect(notes).toHaveText("Field notes 🌙");
    await undo();
    await expect(mirror).toHaveText("Field notes 🌙");
    await atEnd(mirror);
    await type("/zoom");
    await key("Enter");
    await expect(mirror).toHaveCount(0);
    await atEnd(notes);
    await type("/");
    await expect(list).toBeVisible();
    for (const label of [
      "Move",
      "Move down",
      "Move to bottom",
      "Zoom in",
      "Collapse",
      "Delete",
      "Send to Today",
    ])
      await expect(option(label)).toHaveCount(0);
    await key("Escape");
    await undo();
    await expect(notes).toHaveText("Field notes 🌙");
    await press(p.getByRole("button", { name: "Back", exact: true }));
    await expect(mirror).toHaveText("Field notes 🌙");
    console.log(
      name,
      "folding, shared source protection, physical mirror selection, confirmed mirror removal, Undo and zoom guards passed",
    );

    await torch.fill("Safe /lock");
    await key("Enter");
    await expect(button("Lock")).toBeVisible();
    await press(button("Cancel"));
    await expect(torch).toHaveText("Safe");
    await undo();
    await expect(torch).toHaveText("Safe /lock");
    await torch.fill("Safe /lock");
    await press(selected);
    await press(button("Lock"));
    await expect(line.getByRole("textbox")).toHaveAttribute(
      "aria-readonly",
      "true",
    );
    await expect(torch).toHaveCount(0);
    await undo();
    await expect(torch).toHaveText("Safe");
    await torch.fill("Safe /delete");
    await key("Enter");
    await expect(button("Delete 1 bullet")).toBeVisible();
    await expect(button("Cancel")).toBeFocused();
    await expect(torch).toHaveText("Safe");
    await press(button("Cancel"));
    await undo();
    await expect(torch).toHaveText("Safe /delete");
    await torch.fill("Safe /delete");
    await press(selected);
    await press(button("Delete 1 bullet"));
    await expect(line).toHaveCount(0);
    await undo();
    await expect(line.getByRole("textbox")).toHaveText("Safe");
    await undo();
    await expect(torch).toHaveText("Safe /delete");
    // A real click on a stale offer must neither strip the query nor open a prompt.
    await torch.fill("Safe /delete");
    await selected.evaluate((el) =>
      el.addEventListener(
        "click",
        () => history.replaceState({}, "", location.href + "&sync"),
        { capture: true, once: true },
      ),
    );
    await press(selected);
    await expect(modal).toHaveCount(0);
    await expect(torch).toHaveText("Safe /delete");
    await p.evaluate((url) => history.replaceState({}, "", url), url);
    // Return on a stale command must not fall through to splitting the row.
    await torch.fill("Safe /move");
    await expect(selected).toHaveAccessibleName("Move");
    await torch.evaluate((el) =>
      el.addEventListener(
        "keydown",
        () => history.replaceState({}, "", location.href + "&sync"),
        { capture: true, once: true },
      ),
    );
    await key("Enter");
    await expect(modal).toHaveCount(0);
    await expect(torch).toHaveText("Safe /move");
    await expect(source(13)).toHaveText("**Spare**");
    await p.evaluate((url) => history.replaceState({}, "", url), url);
    await torch.fill("Safe /delete");
    await press(selected);
    await expect(button("Delete 1 bullet")).toBeVisible();
    await p.evaluate(() =>
      history.replaceState({}, "", location.href + "&sync"),
    );
    await press(button("Delete 1 bullet"));
    await expect(modal.getByRole("alert")).toContainText("Nothing deleted");
    await press(button("Close"));
    await expect(torch).toHaveText("Safe");
    await p.evaluate((url) => history.replaceState({}, "", url), url);
    console.log(
      name,
      "Lock and Delete prompt cancel, confirmation, protection, Undo, stale pick and stale confirmation passed",
    );

    const notice = p.locator("#snapshotMoved");
    await torch.fill("Red torch /today");
    await expect(selected).toHaveAccessibleName("Send to Today");
    await key("Enter");
    await expect(notice).toContainText("Moved to Today");
    await expect(line).toHaveAttribute("data-depth", "5");
    await undo();
    await expect(line).toHaveAttribute("data-depth", "0");
    await expect(torch).toHaveText("Red torch");
    await torch.fill("Red torch /today");
    await press(option("Mirror to Today"));
    await expect(notice).toContainText("Mirrored to Today");
    await expect(places).toHaveCount(2);
    await undo();
    await expect(places).toHaveCount(1);
    await expect(torch).toHaveText("Red torch");
    console.log(
      name,
      "Today move and mirror, physical identity and Undo passed",
    );

    await torch.fill("Safe /bold");
    await expect(selected).toHaveAccessibleName("Bold");
    // Click in the same turn, before WebKit's selectionchange dismisses it.
    await selected.evaluate((el) => {
      history.replaceState({}, "", location.href + "&sync");
      el.click();
    });
    await expect(torch).toHaveText("Safe /bold");
    await expect(list).toBeHidden();
    await torch.fill("Safe /");
    await expect(list).toBeHidden();
    await p.evaluate((url) => history.replaceState({}, "", url), url);
    await press(
      p.getByRole("button", { name: "Show mirror children" }).first(),
    );
    const child = p
      .getByRole("group", { name: "Mirror children" })
      .getByRole("textbox")
      .filter({ hasText: "Dust cover" });
    await atEnd(child);
    await type(" /bold");
    await expect(list).toBeHidden();
    await p.evaluate(() => document.documentElement.classList.add("scribble"));
    await torch.fill("Hidden /bold");
    await expect(list).toBeHidden();
    await ready();
    await p.goto(url + "&daily=off");
    await ready();
    await torch.fill("Day /date");
    await expect(list).toBeHidden();
    await torch.fill("Day /today");
    await expect(list).toBeHidden();
    await torch.fill("Day /node");
    await expect(selected).toHaveAccessibleName("Link to node");
    console.log(
      name,
      "stale route, sync, mirror preview, hidden text and Daily off passed",
    );

    // An approved preview is not permission to delete a newer saved row.
    await torch.fill("Safe /delete");
    await press(selected);
    await expect(button("Delete 1 bullet")).toBeVisible();
    const peer = await context.newPage();
    await peer.goto(url);
    const same = peer.getByRole("textbox", {
      name: "Edit source 12",
      exact: true,
    });
    await expect(same).toHaveText("Safe");
    await same.fill("Edited by another tab");
    await expect(peer.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await press(button("Delete 1 bullet"));
    await expect(modal.getByRole("alert")).toContainText("Nothing deleted");
    await expect(torch).toHaveText("Safe");
    await peer.reload();
    await expect(same).toHaveText("Edited by another tab");
    expect(errors).toEqual([]);
    console.log(
      name,
      "Delete rejected after another tab saved; peer edit survived reload",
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
