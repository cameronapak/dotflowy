// Run with `node compare.mjs <preview origin>` against the built comparison.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const mobile = engine === webkit;
    const page = await browser.newPage({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1160, height: 640 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.argv[2]);
    await page.waitForSelector("#candidate strong");
    await page.evaluate(() => document.fonts.ready);
    await page.locator("footer input[type=checkbox]").check();
    for (const [index, id] of ["reference", "candidate"].entries()) {
      const editor = page.locator("#" + id);
      const source = () => page.locator("output").nth(index).textContent();
      const initial = await source();
      assert.equal(initial, "Take a **quiet** walk before sunset.");
      await editor.locator("strong").first().click();
      await editor.locator(".marker, .md-punct").first().waitFor();
      await page.keyboard.type("X");
      const changed = await source();
      assert.equal(changed.replace("X", ""), initial);
      assert.notEqual(changed, initial);
      if (id === "candidate") assert.match(changed, /\*\*\w+X\w+\*\*/);
      await page.keyboard.press("Meta+z");
      assert.equal(await source(), initial);
      await page.keyboard.press("Meta+Shift+z");
      assert.equal(await source(), changed);
      await page.keyboard.press("Meta+a");
      await page.keyboard.insertText("Café 🌿 **green** tea");
      await editor.blur();
      assert.equal(await editor.locator("strong").textContent(), "green");
      assert.equal(await source(), "Café 🌿 **green** tea");
      await page.locator("#reset").click();
    }
    const reference = page.locator("#reference");
    await reference.click();
    await page.keyboard.press("Meta+a");
    await page.keyboard.insertText("Hello");
    await page.keyboard.press("Meta+b");
    await page.keyboard.press("Meta+z");
    assert.equal(await reference.textContent(), "Hello");
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Meta+e");
    await page.keyboard.press("Meta+Shift+z");
    assert.equal(
      await page.locator("output").first().textContent(),
      "Hello****",
    );
    await page.locator("#reset").click();
    await page.locator("footer input[type=checkbox]").uncheck();
    const candidate = page.locator("#candidate");
    await candidate.locator("strong").click();
    await candidate.locator(".marker").first().waitFor();
    await page.keyboard.press("Shift+ArrowRight");
    await candidate.locator(".marker").first().waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() => getSelection().toString().length),
      1,
    );
    await page.keyboard.press("Meta+a");
    assert.equal(
      await page.evaluate(() => getSelection().toString()),
      await candidate.textContent(),
    );
    // Walk both directions before the reveal transition has time to finish.
    await candidate.evaluate((editor) => {
      editor.focus();
      getSelection().collapse(editor.firstChild.firstChild, 6);
    });
    let position = 6;
    for (const direction of [1, -1, 1, -1]) {
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press(direction > 0 ? "ArrowRight" : "ArrowLeft");
        position += direction;
        const { offset, height } = await candidate.evaluate((editor) => {
          const caret = getSelection().getRangeAt(0);
          const prefix = caret.cloneRange();
          prefix.setStart(editor, 0);
          return {
            offset: prefix.toString().length,
            height: caret.getBoundingClientRect().height,
          };
        });
        assert.equal(offset, position);
        assert.ok(height >= 17, `Caret shrank to ${height}px at ${position}`);
      }
    }
    await page.keyboard.type("X");
    assert.equal(
      await candidate.textContent(),
      "Take aX **quiet** walk before sunset.",
    );
    await page.locator("#reset").click();
    await page.click("#examples");
    assert.equal(
      await candidate.locator("strong.italic").textContent(),
      "morning",
    );
    assert.deepEqual(await candidate.locator(".tag").allTextContents(), [
      "#outside",
      "#morning",
    ]);
    if (mobile) {
      await page.tap('[data-action="tag"]');
      await page.tap("#suggestions button");
      assert.ok(
        (await candidate.textContent()).endsWith(" #morning #outside "),
      );
    }
    await candidate.focus();
    await page.keyboard.press("Meta+a");
    await page.keyboard.insertText(
      "#café #123 #ff5733 `#skip` [#label](https://example.org) #ca",
    );
    assert.deepEqual(await candidate.locator(".tag").allTextContents(), [
      "#café",
      "#ca",
    ]);
    await page.keyboard.press("Enter");
    assert.ok((await candidate.textContent()).endsWith(" #café "));
    await page.keyboard.press("Meta+a");
    await page.keyboard.insertText("walk");
    await candidate.evaluate((editor) =>
      getSelection().setBaseAndExtent(
        editor.firstChild.firstChild,
        4,
        editor.firstChild.firstChild,
        0,
      ),
    );
    await page.keyboard.press("Meta+b");
    await page.click('[data-action="i"]');
    assert.equal(await candidate.textContent(), "***walk***");
    await page.click('[data-action="undo"]');
    await page.keyboard.press("Meta+z");
    assert.equal(
      await candidate.evaluate(() => getSelection().anchorOffset),
      4,
    );
    await candidate.evaluate((editor) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "https://example.org");
      editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true }),
      );
    });
    assert.equal(await candidate.textContent(), "[walk](https://example.org)");
    const pencil = candidate.getByRole("button", { name: "Edit link" });
    await pencil.waitFor();
    for (const [key, offsets] of [
      ["ArrowLeft", [26, 7, 6, 5]],
      ["ArrowRight", [6, 7, 26, 27]],
    ]) {
      for (const expected of offsets) {
        await page.keyboard.press(key);
        assert.equal(
          await candidate.evaluate((editor) => {
            const s = getSelection(),
              range = document.createRange();
            range.setStart(editor, 0);
            range.setEnd(s.focusNode, s.focusOffset);
            return range.toString().length;
          }),
          expected,
        );
      }
    }
    await pencil.click();
    assert.equal(
      await page.inputValue("[name=address]"),
      "https://example.org",
    );
    await page.fill("[name=address]", "https://example.net/new");
    await page.click("[type=submit]");
    assert.equal(
      await candidate.textContent(),
      "[walk](https://example.net/new)",
    );
    await page.keyboard.press("Meta+z");
    assert.equal(await candidate.textContent(), "[walk](https://example.org)");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" X");
    assert.equal(
      await candidate.textContent(),
      "[walk](https://example.org) X",
    );
    await candidate.locator(".link").click();
    assert.equal(
      await page.getAttribute("#link-actions a", "href"),
      "https://example.org/",
    );
    await page.keyboard.press("Meta+k");
    assert.equal(
      await page.inputValue("[name=address]"),
      "https://example.org",
    );
    await page.click("#remove");
    assert.equal(await candidate.textContent(), "walk X");
    await page.keyboard.press("Meta+z");
    assert.equal(
      await candidate.textContent(),
      "[walk](https://example.org) X",
    );
    await candidate.locator(".link").click();
    await page.click("#edit-link");
    await page.fill("[name=address]", "javascript:alert(1)");
    assert.equal(await page.locator("dialog a").isVisible(), false);
    await page.fill("[name=address]", "https://example.net/path");
    await page.check("[name=plain]");
    await page.click("[type=submit]");
    assert.equal(await candidate.textContent(), "https://example.net/path X");
    await candidate.locator(".link").click();
    await page.click("#edit-link");
    await page.uncheck("[name=plain]");
    await page.fill("[name=label]", "hike");
    await page.click("[type=submit]");
    assert.equal(
      await candidate.textContent(),
      "[hike](https://example.net/path) X",
    );
    await page.click("#unlink");
    assert.equal(await candidate.textContent(), "hike X");
    await page.keyboard.press("Meta+a");
    await page.keyboard.insertText(
      "See [a [nested] title](https://example.org) here.",
    );
    await candidate.blur();
    assert.equal(
      await candidate.locator(".link").textContent(),
      "a [nested] title",
    );
    await candidate.locator(".link").click();
    await page.click("#edit-link");
    assert.equal(await page.inputValue("[name=label]"), "a [nested] title");
    await page.click("#cancel");
    async function enter(text) {
      await candidate.focus();
      await page.keyboard.press("Meta+a");
      await page.keyboard.insertText(text);
    }
    for (const [source, expected] of [
      ["**walk**", "walk"],
      ["__walk__", "walk"],
      ["***walk***", "*walk*"],
      ["> ***walk***", "> *walk*"],
      ["**one** and *two*", "**one and *two***"],
      ["**one** and **two**", "**one and two**"],
    ]) {
      await enter(source);
      await page.keyboard.press("Meta+a");
      await page.keyboard.press("Meta+b");
      assert.equal(await candidate.textContent(), expected);
      await page.keyboard.press("Meta+z");
      assert.equal(await candidate.textContent(), source);
    }
    await enter("#outside");
    await candidate
      .locator(".tag")
      .evaluate((tag) => getSelection().collapse(tag.firstChild, 2));
    await page.click('[data-action="tag"]');
    await page.keyboard.type("X");
    assert.equal(await candidate.textContent(), "oXutside");
    await enter("`plain`");
    await candidate.locator(".inline-code").click();
    await page.keyboard.press("Meta+i");
    assert.equal(await candidate.textContent(), "`plain`");
    await enter("Review tomorrow");
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Meta+Shift+h");
    await page.click('#palette [title="Highlight green"]');
    assert.equal(await candidate.textContent(), "==🟢Review tomorrow==");
    assert.equal(
      await page.evaluate(() => getSelection().toString()),
      "Review tomorrow",
    );
    await page.keyboard.press("Meta+Shift+h");
    assert.equal(await candidate.textContent(), "Review tomorrow");
    await enter("==**nested**==");
    await page.keyboard.press("Meta+a");
    await page.click('#palette [title="Highlight green"]');
    assert.equal(await candidate.textContent(), "==🟢**nested**==");
    await enter("/bold");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Hello");
    assert.equal(await candidate.textContent(), "**Hello**");
    await page.keyboard.press("Meta+z");
    assert.equal(await candidate.textContent(), "****");
    await page.keyboard.press("Meta+z");
    assert.equal(await candidate.textContent(), "/bold");
    const linked = "[walk](https://example.org)";
    await enter("**https://example.org:8443**");
    await candidate.locator("strong.link").click();
    assert.equal(
      await page.getAttribute("#link-actions a", "href"),
      "https://example.org:8443/",
    );
    await enter("***https://example.org/a*b*c***");
    await candidate.locator("strong.italic.link").click();
    assert.equal(
      await page.getAttribute("#link-actions a", "href"),
      "https://example.org/a*b*c",
    );
    const path = "https://example.org/*https://other.org/x*/tail";
    await enter(`**${path}**`);
    await candidate.locator("strong.link").click();
    assert.equal(await page.getAttribute("#link-actions a", "href"), path);
    await page.click("#edit-link");
    await page.fill("[name=address]", "https://example.net/new");
    await page.click("[type=submit]");
    assert.equal(await candidate.textContent(), "**https://example.net/new**");
    await enter("one walk two");
    await candidate.evaluate((editor) =>
      getSelection().setBaseAndExtent(
        editor.firstChild.firstChild,
        4,
        editor.firstChild.firstChild,
        9,
      ),
    );
    await page.keyboard.press("Meta+k");
    await page.fill("[name=address]", "https://example.org");
    await page.click("[type=submit]");
    assert.equal(await candidate.textContent(), `one ${linked} two`);
    await page.keyboard.press("Meta+z");
    assert.equal(await page.evaluate(() => getSelection().toString()), "walk ");
    await enter(`${linked} next`);
    for (let i = 0; i < 7; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Meta+k");
    assert.equal(await page.locator("dialog").isVisible(), false);
    await enter(`||${linked}||`);
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
    await pencil.waitFor();
    await page.keyboard.press("Shift+ArrowLeft");
    await candidate.locator(".concealed").waitFor();
    await page.keyboard.type("X");
    assert.equal(await candidate.textContent(), `||${linked}||`);
    await page.keyboard.press("Backspace");
    assert.equal(await candidate.textContent(), "||walk||");
    await enter(linked);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Meta+b");
    await page.keyboard.type("X");
    assert.equal(await candidate.textContent(), linked);
    await page.keyboard.press("Backspace");
    assert.equal(await candidate.textContent(), "walk");
    await page.keyboard.press("Meta+z");
    assert.equal(await candidate.textContent(), linked);
    await page.keyboard.press("Shift+ArrowLeft");
    await pencil.waitFor();
    await page.keyboard.type("Y");
    assert.equal(await candidate.textContent(), linked);
    await candidate.evaluate((editor) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "https://example.net/a_(b)");
      editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true }),
      );
    });
    assert.equal(
      await candidate.textContent(),
      "[walk](https://example.net/a_%28b%29)",
    );
    await page.keyboard.press("Meta+z");
    for (const action of ["copy", "cut"]) {
      const copied = await candidate.evaluate((editor, type) => {
        const clipboardData = new DataTransfer();
        editor.dispatchEvent(
          new ClipboardEvent(type, { clipboardData, cancelable: true }),
        );
        return clipboardData.getData("text/plain");
      }, action);
      assert.equal(copied, "https://example.org");
      assert.equal(
        await candidate.textContent(),
        action === "cut" ? "walk" : linked,
      );
    }
    await enter(linked);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("X");
    assert.equal(await candidate.textContent(), linked);
    await enter("[walk]()");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("X");
    assert.equal(await candidate.textContent(), "[walk]X()");
    await enter("||[hidden](https://example.org) #secret|| after");
    await candidate.blur();
    assert.equal(await candidate.locator(".link, .tag, button").count(), 0);
    assert.equal(
      await candidate.locator(".concealed").textContent(),
      "[hidden](https://example.org) #secret",
    );
    await enter("original");
    await page.keyboard.press("Meta+a");
    await page.keyboard.type("Tomorrow");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
    assert.equal(await candidate.textContent(), "Tomor");
    await page.keyboard.press("Meta+z");
    assert.equal(await candidate.textContent(), "Tomorrow");
    await page.keyboard.press("Meta+z");
    assert.equal(await candidate.textContent(), "original");
    if (engine === chromium) {
      // Use the browser's IME so the DOM changes between composition events.
      const ime = await page.context().newCDPSession(page);
      const mark = (text) =>
        ime.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      await mark("にほ");
      await mark("");
      assert.equal(await candidate.textContent(), "original");
      await page.keyboard.press("Meta+Shift+z");
      assert.equal(await candidate.textContent(), "Tomorrow");
      await enter(linked);
      await page.keyboard.press("ArrowLeft");
      await mark("にほ");
      await ime.send("Input.insertText", { text: "日本" });
      assert.equal(await candidate.textContent(), linked);
      await page.keyboard.press("Alt+Backspace");
      assert.equal(await candidate.textContent(), "walk");
      await enter("**quiet**");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await mark("に");
      await mark("にほ");
      await ime.send("Input.insertText", { text: "日本" });
      assert.equal(await candidate.textContent(), "**quiet日本**");
      await page.keyboard.press("Meta+z");
      assert.equal(await candidate.textContent(), "**quiet**");
    }
    assert.deepEqual(errors, []);
    console.log(`${engine.name()}: editor checks passed`);
  } finally {
    await browser.close();
  }
}
