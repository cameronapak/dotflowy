// node check.cjs [chromium|webkit] — no server, requests served from ./dist.
const { chromium, webkit, devices, expect } = require("@playwright/test");
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const origin = "https://paste.test",
  dist = join(__dirname, "../web");

async function run(engine) {
  const touch = engine === webkit,
    name = touch ? "WebKit touch" : "Chromium";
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
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== origin ||
        !/^\/[\w.-]+$/.test(url.pathname) ||
        route.request().method() !== "GET"
      )
        return route.abort();
      return route.fulfill({ path: join(dist, url.pathname) });
    });
    if (!touch)
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin,
      });
    const p = await context.newPage();
    const capture = async (state) => {
      if (process.env.CAPTURE)
        await p.screenshot({
          path: join(__dirname, `${engine.name()}-paste-${state}.png`),
          animations: "disabled",
        });
    };
    const button = (name, area = p) =>
      area.getByRole("button", { name, exact: true });
    const press = (el) => (touch ? el.tap() : el.click());
    const go = (name) => press(button(name));
    const more = async (name) => {
      await go("More");
      await press(
        button(name, p.getByRole("dialog", { name: "More", exact: true })),
      );
    };
    const ready = async () => {
      await expect(button("More")).toBeVisible();
      await expect(p.locator("#localState")).toHaveAttribute(
        "data-state",
        "saved",
      );
    };
    const tree = p.locator("#tree"),
      fields = tree.getByRole("textbox"),
      first = fields.first();
    const rows = () =>
      tree
        .locator(".line")
        .evaluateAll((lines) =>
          lines.map((el) => [
            +el.dataset.depth,
            el.querySelector(".rowText").dataset.value,
          ]),
        );
    const json = async () => {
      await ready();
      await more("Export JSON…");
      const [file] = await Promise.all([
        p.waitForEvent("download"),
        go("Download .json"),
      ]);
      return JSON.parse(readFileSync(await file.path()));
    };
    const select = async (field, a, b = a) => {
      await press(field);
      await field.evaluate(
        (el, [a, b]) => {
          const text = document
            .createTreeWalker(el, NodeFilter.SHOW_TEXT)
            .nextNode();
          getSelection().setBaseAndExtent(text, a, text, b);
        },
        [a, b],
      );
    };
    const caret = async (text, a, b = a) => {
      const selection = await p.evaluate(() => {
        const field = document.activeElement,
          s = getSelection();
        function offset(node, n) {
          if (!field.contains(node)) return -1;
          const r = document.createRange();
          r.selectNodeContents(field);
          r.setEnd(node, n);
          return r.toString().length;
        }
        return [
          field.closest(".rowText")?.dataset.value,
          offset(s.anchorNode, s.anchorOffset),
          offset(s.focusNode, s.focusOffset),
        ];
      });
      assert.deepEqual(selection, [text, a, b]);
    };
    // Preserve mixed CR/LF and drive WebKit without OS clipboard permission.
    // The literal chord is real on both engines; Chromium also owns the paste.
    const paste = async (text, literal = false) => {
      if (literal && !touch) {
        await p.evaluate((text) => navigator.clipboard.writeText(text), text);
        // Playwright sends the Mac chord without its native edit command.
        // Ask Chromium to deliver the clipboard event on that same keydown.
        if (process.platform === "darwin") {
          const session = await context.newCDPSession(p);
          const key = {
            modifiers: 12,
            key: "V",
            code: "KeyV",
            windowsVirtualKeyCode: 86,
          };
          await session.send("Input.dispatchKeyEvent", {
            ...key,
            type: "rawKeyDown",
            commands: ["PasteAndMatchStyle"],
          });
          await session.send("Input.dispatchKeyEvent", {
            ...key,
            type: "keyUp",
          });
          await session.detach();
          return;
        }
        await p.keyboard.press("ControlOrMeta+Shift+v");
        return;
      }
      await p.evaluate(
        ({ text, literal }) => {
          function dispatch() {
            const e = new Event("paste", { bubbles: true, cancelable: true });
            const data = new DataTransfer();
            data.setData("text/plain", text);
            Object.defineProperty(e, "clipboardData", { value: data });
            document.activeElement.dispatchEvent(e);
          }
          if (!literal) return dispatch();
          document.addEventListener("keydown", function chord(e) {
            if (e.key.toLowerCase() !== "v") return;
            document.removeEventListener("keydown", chord);
            e.preventDefault();
            dispatch();
          });
        },
        { text, literal },
      );
      if (literal) await p.keyboard.press("Meta+Shift+v");
    };

    await p.goto(origin + "/index.html?pilot&local&expedition");
    await ready();
    assert.equal(
      await p.evaluate(() => matchMedia("(pointer: coarse)").matches),
      touch,
    );
    const mirror = tree.getByRole("textbox", { name: /^Edit mirror 4,/ });
    await select(mirror, 2);
    await paste("- wrong\n- place");
    await expect(p.locator("#status")).toContainText(/open the source/i);
    await press(
      button("Show mirror children", tree.locator(".line[aria-current=true]")),
    );
    const child = tree.getByRole("textbox", {
      name: "Edit child 2 of mirror 4",
    });
    await select(child, 2);
    await paste("one\ntwo");
    await expect(button("Open this bullet in source")).toBeVisible();
    await expect(child).toHaveText("Dust cover");
    await expect(button("Undo")).toBeDisabled();
    await go("Hide mirror children");

    const original = "🌙 keep OLD tail";
    const base = {
      isTask: false,
      completed: false,
      collapsed: false,
      bookmarkedAt: null,
      locked: false,
      mirrorOf: null,
      createdAt: 1,
      updatedAt: 1,
      origin: null,
      kind: null,
    };
    const fixture = [
      {
        ...base,
        id: "start",
        text: original,
        parentId: null,
        prevSiblingId: null,
      },
      {
        ...base,
        id: "child",
        text: "Existing",
        parentId: "start",
        prevSiblingId: null,
      },
      {
        ...base,
        id: "next",
        text: "Later",
        parentId: null,
        prevSiblingId: "start",
      },
    ];
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      more("Open synthetic JSON…"),
    ]);
    await chooser.setFiles({
      name: "Forest.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(fixture)),
    });
    await Promise.all([
      p.waitForURL((url) => url.searchParams.has("copy")),
      go("Open as copy"),
    ]);
    await ready();
    await expect(first).toHaveText(original);
    const before = [
      [0, original],
      [1, "Existing"],
      [0, "Later"],
    ];
    await select(first, 11, 8);
    await caret(original, 11, 8);
    await first.dispatchEvent("compositionstart");
    await paste("one\ntwo");
    await first.dispatchEvent("compositionend");
    assert.deepEqual(await rows(), before);
    await expect(button("Undo")).toBeDisabled();
    await select(first, 11, 8);
    await paste("- One\r\n");
    await caret("🌙 keep - One tail", 13);
    await go("Undo");
    await caret(original, 11, 8);
    await paste(" \n  ");
    await caret("🌙 keep  \n   tail", 12);
    await go("Undo");
    await caret(original, 11, 8);
    // The parser consumes its own terminator: only the anchor changes.
    await paste("- One\n\n");
    await caret("🌙 keep One tail", 11);
    await go("Undo");
    await caret(original, 11, 8);
    // A valid first line must not land if the final row is too long.
    await paste("- Partial\n- " + "x".repeat(16385));
    const warning = p.locator("#captureToast");
    await expect(warning).toContainText(
      /one line is too long.*nothing changed/i,
    );
    await capture("long");
    assert.deepEqual(await rows(), before);
    await caret(original, 11, 8);
    await paste("x\n".repeat(50001));
    await expect(warning).toContainText("50,000");
    await expect(warning).not.toContainText(/lock|long line/i);
    await capture("refused");
    assert.deepEqual(await rows(), before);
    await caret(original, 11, 8);
    await expect(button("Undo")).toBeDisabled();
    await expect(button("Redo")).toBeEnabled();
    console.log(
      name,
      "mirrors, IME, one trailing newline, blank lines and atomic refusal passed",
    );

    await go("Collapse");
    await select(first, 11, 8);
    await paste("Alpha\n  Beta");
    for (const action of ["paste", "redo", "after Today"]) {
      if (action === "redo") {
        await go("Zoom in: Later");
        await expect(warning).toBeHidden();
        await go("Redo");
      }
      if (action === "after Today") await go("Redo");
      const visible = await rows();
      assert.deepEqual(visible.slice(0, 2), [
        [0, "🌙 keep Alpha"],
        [0, "Later"],
      ]);
      await caret("🌙 keep Alpha", 13);
      await expect(warning).toBeVisible();
      await expect(warning).toContainText(/hidden in this view/i);
      if (action === "redo") {
        await select(fields.nth(1), 2);
        await more("Send to Today");
        await expect(p.locator("#snapshotMoved")).toBeVisible();
        await go("Undo");
        await expect(fields.nth(1)).toHaveText("Later");
      }
      await go("Undo");
      await caret(original, 11, 8);
    }
    await paste("Alpha\n  Beta\nGamma");
    await go("Undo");
    await go("Zoom in: Later");
    await go("Redo");
    assert.deepEqual(await rows(), [
      [0, "🌙 keep Alpha"],
      [0, "Gamma tail"],
      [0, "Later"],
    ]);
    await caret("Gamma tail", 5);
    await expect(warning).toBeHidden();
    await go("Expand");
    assert.deepEqual((await rows()).slice(1, 3), [
      [1, "Beta"],
      [1, "Existing"],
    ]);
    await go("Undo"); // Expand
    await go("Undo"); // Paste
    await go("Undo"); // Collapse
    await select(first, 11, 8);
    await paste("- A\r\n  - [x] First\r\n\r\n- B\r  1. Last🌲\n");
    const expected = [
      [0, "🌙 keep A"],
      [1, "First"],
      [1, "Existing"],
      [0, "B"],
      [1, "Last🌲 tail"],
      [0, "Later"],
    ];
    assert.deepEqual(await rows(), expected);
    await caret("Last🌲 tail", 6);
    await expect(warning).toBeHidden();
    await capture("inserted");
    await expect(button("Redo")).toBeDisabled();
    const exported = await json(),
      byText = (text) => exported.find((r) => r.text === text);
    const task = byText("First"),
      sibling = byText("B"),
      tail = byText("Last🌲 tail");
    const ids = [task.id, sibling.id, tail.id];
    assert.equal(new Set(ids).size, 3);
    for (const id of ids)
      assert.match(
        id,
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      );
    assert.deepEqual(
      [
        task.parentId,
        task.isTask,
        task.completed,
        byText("Existing").prevSiblingId,
      ],
      ["start", true, true, task.id],
    );
    assert.deepEqual(
      [
        sibling.prevSiblingId,
        tail.parentId,
        tail.kind,
        byText("Later").prevSiblingId,
      ],
      ["start", sibling.id, "numbered", sibling.id],
    );
    await go("Undo");
    assert.deepEqual(await rows(), before);
    await caret(original, 11, 8);
    await expect(button("Undo")).toBeDisabled();
    await go("Redo");
    assert.deepEqual(await rows(), expected);
    await caret("Last🌲 tail", 6);
    assert.deepEqual(await json(), exported);
    await p.reload();
    await ready();
    await expect(first).toHaveText("🌙 keep A");
    assert.deepEqual(await rows(), expected);
    assert.deepEqual(await json(), exported);
    console.log(
      name,
      "nested selection, tail, sibling chain, one-step Undo/Redo and reload UUIDs passed",
    );

    await go("Zoom in: B");
    await select(first, 1, 0);
    await paste("- Page\n  - Child\n- Second\n  - Leaf");
    assert.deepEqual(await rows(), [
      [0, "Page"],
      [0, "Child"],
      [0, "Second"],
      [1, "Leaf"],
      [0, "Last🌲 tail"],
    ]);
    await caret("Leaf", 4);
    await go("Undo");
    await caret("B", 1, 0);
    await paste("- Raw\n  - [x] Text\n\n", true);
    assert.deepEqual(await rows(), [
      [0, "- Raw"],
      [0, "  - [x] Text"],
      [0, "Last🌲 tail"],
    ]);
    await caret("  - [x] Text", 12);
    await go("Undo");
    await caret("B", 1, 0);
    await paste("- Parsed\n- Again");
    assert.deepEqual(await rows(), [
      [0, "Parsed"],
      [0, "Again"],
      [0, "Last🌲 tail"],
    ]);
    await go("Undo");
    await more("Show completed");
    await select(first, 1, 0);
    await paste("- Plan\n- Visible\n- [x] Hidden");
    assert.deepEqual(await rows(), [
      [0, "Plan"],
      [0, "Visible"],
      [0, "Last🌲 tail"],
    ]);
    await caret("Visible", 7);
    await go("Undo");
    await go("Redo");
    await caret("Visible", 7);
    await ready();
    assert.deepEqual(errors, []);
    console.log(
      name,
      "title placement, literal chord, double terminator, ordinary paste after chord and hidden tail passed",
    );
  } finally {
    await browser.close();
  }
}

(async () => {
  for (const engine of [chromium, webkit])
    if (!process.argv[2] || process.argv[2] === engine.name())
      await run(engine);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
