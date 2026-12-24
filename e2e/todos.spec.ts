import { expect, test, type Page } from "@playwright/test";

import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  text,
  type SeedNode,
} from "./fixtures";

// Completion is now the todos plugin: the checkbox (Seam F), the
// `[]` autoformat (Seam I), Mod+Enter/Mod+D (Seam D), and `/todo` (Seam C) all
// flow through plugin registrations rather than core branches. This spec is the
// end-to-end lock on those surfaces -- nothing else covered them before.

const TREE: SeedNode[] = [
  // Empty plain bullets we type into.
  { id: "a", parentId: null, prevSiblingId: null, text: "" },
  { id: "b", parentId: null, prevSiblingId: "a", text: "" },
  // A pre-made task, for the checkbox-click path.
  {
    id: "c",
    parentId: null,
    prevSiblingId: "b",
    text: "buy milk",
    isTask: true,
  },
];

const checkbox = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row .checkbox`);

async function load(page: Page, tree: SeedNode[] = TREE) {
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "c" });
}

// Software keyboards can deliver deletion intent without a Backspace keydown.
// Dispatch the native event, not a React callback or a keyboard shortcut.
async function deleteBackward(page: Page, isComposing = false) {
  return text(page, "c").evaluate((el, composing) => {
    const event = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "deleteContentBackward",
      isComposing: composing,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }, isComposing);
}

test("`[]` autoformat turns a plain bullet into a task (Seam I + F)", async ({
  page,
}) => {
  await load(page);

  await text(page, "a").click();
  await page.keyboard.type("[]");

  // The checkbox appears (the slot renders once isTask flips)...
  await expect(checkbox(page, "a")).toBeVisible();
  // ...the marker is stripped...
  await expect(text(page, "a")).toHaveText("");
  // ...and it's a fresh task, not completed.
  await expect(text(page, "a")).toHaveAttribute("data-completed", "false");
});

// Typing `[` sends a PATCH; `]` then sends the task change. When the `[` echo
// lands after that second PATCH's ack, it must not roll the row back to a
// plain bullet until the newer echo arrives (acknowledged fields).
test("older echoes preserve the `[]` checkbox and the next task's text", async ({
  page,
}) => {
  // Hold each change frame until the test releases its seq, so the `[` echo
  // deterministically lands after both PATCHes are acknowledged.
  await page.addInitScript(() => {
    const dispatch = EventTarget.prototype.dispatchEvent;
    const held = new Map<number, () => void>();
    let released = 0;
    document.addEventListener("release-echo", () => {
      released += 1;
      held.get(released)?.();
    });
    EventTarget.prototype.dispatchEvent = function (event) {
      if (this instanceof WebSocket && event instanceof MessageEvent) {
        const frame = JSON.parse(event.data);
        if (frame.type === "change" && frame.seq > released) {
          held.set(frame.seq, () => {
            dispatch.call(this, event);
            document.documentElement.dataset.echoSeq = String(frame.seq);
          });
          return true;
        }
      }
      return dispatch.call(this, event);
    };
  });
  await seedOutline(page, [
    { id: "a", parentId: null, prevSiblingId: null, text: "existing words" },
  ]);
  await openSeededOutline(page, { anchorId: "a" });
  await placeCaret(text(page, "a"), 0);

  const acked = () =>
    page.waitForResponse(
      (r) => r.url().endsWith("/api/nodes") && r.request().method() === "PATCH",
    );
  let ack = acked();
  await page.keyboard.type("[");
  await ack;
  ack = acked();
  await page.keyboard.type("]");
  await ack;
  await expect(checkbox(page, "a")).toBeVisible();

  const release = async (seq: number) => {
    await page.evaluate(() =>
      document.dispatchEvent(new Event("release-echo")),
    );
    await expect(page.locator("html")).toHaveAttribute(
      "data-echo-seq",
      String(seq),
    );
  };
  // The `[` echo still says plain bullet with the marker in its text.
  await release(1);
  await expect(checkbox(page, "a")).toBeVisible();
  await expect(text(page, "a")).toHaveText("existing words");

  await release(2);
  await expect(checkbox(page, "a")).toBeVisible();
  await expect(text(page, "a")).toHaveText("existing words");

  // Move focus away so the editor cannot mask a stale empty insert.
  await placeCaret(text(page, "a"), "end");
  await page.keyboard.press("Enter");
  const rows = page.locator(".outline-row .node-text");
  const sibling = rows.nth(1);
  await expect(sibling).toBeFocused();
  ack = acked();
  const url = "https://example.com/QA-104";
  await page.keyboard.insertText(url);
  await (await ack).finished();
  await release(3);
  await page.keyboard.press("Enter");
  const child = rows.nth(2);
  await expect(child).toBeFocused();
  await expect(sibling).toHaveText(url);
  await release(4);
  await expect(sibling).toHaveText(url);

  // The pending indent carries the empty text. Repainting it would reset
  // the caret and make Enter insert a blank above the URL.
  await page.keyboard.press("Tab");
  ack = acked();
  await page.keyboard.insertText(url);
  await (await ack).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(child).toHaveText(url);
  await release(5);
  await release(6);
  await expect(child).toHaveText(url);
  await page.keyboard.press("Enter");
  await expect(rows.nth(3)).toBeFocused();
  await expect(child).toHaveText(url);
  await expect(rows.nth(3)).toHaveText("");
  await release(7);
  await release(8);
});

test("checkboxes toggle completion in both the row and zoomed title", async ({
  page,
}) => {
  await load(page);

  await checkbox(page, "c").click();
  await expect(text(page, "c")).toHaveAttribute("data-completed", "true");

  await checkbox(page, "c").click();
  await expect(text(page, "c")).toHaveAttribute("data-completed", "false");

  // Zoom into the task so it becomes the page title (h2), not a list bullet.
  // The checkbox is a title slot (`title:before-text`), so it must render here
  // too -- and stay interactive.
  await page.locator('li[data-node-id="c"] > .outline-row .bullet').click();
  const title = page.locator("h2.zoomed-title");
  await expect(title.locator(".node-text")).toContainText("buy milk");

  const titleCheckbox = title.locator(".checkbox");
  await expect(titleCheckbox).toBeVisible();

  // Clicking it completes the zoomed node (same handler as the row checkbox).
  await titleCheckbox.click();
  await expect(title.locator(".node-text")).toHaveAttribute(
    "data-completed",
    "true",
  );
});

test("Mod+Enter toggles completion on any bullet (Seam D)", async ({
  page,
}) => {
  await load(page);

  await text(page, "a").click();
  await page.keyboard.type("ship it");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(text(page, "a")).toHaveAttribute("data-completed", "true");

  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(text(page, "a")).toHaveAttribute("data-completed", "false");
});

test("`/todo` makes a task and `/bullet` reverts it (Seam C)", async ({
  page,
}) => {
  await load(page);

  // `/` at the start of an empty bullet opens the palette; "todo" matches the
  // plugin command (the only available match), Enter runs it.
  await text(page, "b").click();
  await page.keyboard.type("/todo");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(checkbox(page, "b")).toBeVisible();

  // The bullet is still focused with the "/todo" stripped, so `/bullet` runs
  // the reverse command and the checkbox disappears.
  await page.keyboard.type("/bullet");
  await page.keyboard.press("Enter");
  await expect(checkbox(page, "b")).toHaveCount(0);
});

test("desktop Backspace deletes task and bullet markers one character at a time", async ({
  page,
}) => {
  await load(
    page,
    TREE.map((n) =>
      n.id === "c"
        ? { ...n, text: " TASK" }
        : n.id === "b"
          ? { ...n, text: "] TASK", isTask: true }
          : n,
    ),
  );
  await placeCaret(text(page, "c"), 0);

  // Restoring the missing bracket must preserve the original leading space.
  await page.keyboard.press("Backspace");
  await expect
    .poll(() => text(page, "c").allTextContents())
    .toEqual(["[  TASK"]);
  console.log("TYPE]", Date.now() % 100000);
  await page.keyboard.type("]");
  await expect(checkbox(page, "c")).toBeVisible();
  await expect.poll(() => text(page, "c").allTextContents()).toEqual([" TASK"]);

  for (const state of [
    { source: "[  TASK", caret: 2, kind: null },
    { source: "[ TASK", caret: 1, kind: null },
    { source: " TASK", caret: 0, kind: null },
    { source: "- TASK", caret: 1, kind: "paragraph" },
    { source: " TASK", caret: 0, kind: "paragraph" },
  ]) {
    await page.keyboard.press("Backspace");
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect(text(page, "c")).toBeFocused();
    await expect
      .poll(() => text(page, "c").allTextContents())
      .toEqual([state.source]);
    if (state.kind)
      await expect(text(page, "c")).toHaveAttribute("data-kind", state.kind);
    else await expect(text(page, "c")).not.toHaveAttribute("data-kind");
    await expect
      .poll(() =>
        text(page, "c").evaluate((el) => {
          const selection = window.getSelection()!;
          const range = document.createRange();
          range.selectNodeContents(el);
          range.setEnd(selection.anchorNode!, selection.anchorOffset);
          return range.toString().length;
        }),
      )
      .toBe(state.caret);
  }
  await page.reload();
  await text(page, "c").waitFor({ state: "visible" });
  await expect(text(page, "c")).toHaveAttribute("data-kind", "paragraph");
  await expect.poll(() => text(page, "c").allTextContents()).toEqual([" TASK"]);

  // A literal closing bracket can resemble a complete marker after demotion.
  await placeCaret(text(page, "b"), 0);
  await page.keyboard.press("Backspace");
  await expect(text(page, "b")).toHaveText("[ ] TASK");
  await page.keyboard.press("Backspace");
  await expect(checkbox(page, "b")).toHaveCount(0);
  await expect(text(page, "b")).toHaveText("[] TASK");
  await placeCaret(text(page, "b"), "end");
  await page.keyboard.type("!");
  await expect(checkbox(page, "b")).toHaveCount(0);
  await expect(text(page, "b")).toHaveText("[] TASK!");
});

test.describe("software-keyboard deletion", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("Backspace alone works immediately on focus, without beforeinput", async ({
    page,
  }) => {
    await load(
      page,
      TREE.map((n) => (n.id === "c" ? { ...n, text: "" } : n)),
    );
    const prevented = await text(page, "c").evaluate((el: HTMLElement) => {
      // Keep focus and keydown in the same turn: waiting after focus would
      // hide a handler that depends on React's focus registration catching up.
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      // The iPhone trace contains only keydown/keyup on an empty editor.
      const event = new KeyboardEvent("keydown", {
        key: "Backspace",
        code: "Backspace",
        keyCode: 8,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect(text(page, "c")).toBeFocused();
    await expect(page.locator("li[data-node-id]")).toHaveCount(3);

    // Undo restores the checkbox on the same node.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(checkbox(page, "c")).toBeVisible();
  });

  test("Shift+Backspace demotes once, but modified or composing keydowns do not", async ({
    page,
  }) => {
    await load(page);
    await text(page, "c").click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(text(page, "c")).toHaveAttribute("data-completed", "true");
    await placeCaret(text(page, "c"), 0);
    const prevented = await text(page, "c").evaluate((el) =>
      [
        { ctrlKey: true },
        { altKey: true },
        { metaKey: true },
        { isComposing: true },
      ].map((modifiers) => {
        const event = new KeyboardEvent("keydown", {
          key: "Backspace",
          bubbles: true,
          cancelable: true,
          ...modifiers,
        });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      }),
    );
    expect(prevented).toEqual([false, false, false, false]);
    await expect(checkbox(page, "c")).toBeVisible();

    await page.keyboard.press("Shift+Backspace");
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect(text(page, "c")).toHaveText("[xbuy milk");
    await expect(text(page, "c")).toHaveAttribute("data-completed", "true");
    await expect(text(page, "c")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(checkbox(page, "c")).toBeVisible();
    await expect(text(page, "c")).toHaveText("buy milk");
  });

  test("an empty task becomes a bullet, keeps focus, and undo restores its checkbox", async ({
    page,
  }) => {
    await load(
      page,
      TREE.map((n) => (n.id === "c" ? { ...n, text: "" } : n)),
    );
    await placeCaret(text(page, "c"), 0);

    expect(await deleteBackward(page)).toBe(true);
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect(text(page, "c")).toBeFocused();
    await expect.poll(() => text(page, "c").allTextContents()).toEqual(["[ "]);

    await page.keyboard.press("ControlOrMeta+z");
    await expect(checkbox(page, "c")).toBeVisible();
    await expect(text(page, "c")).toHaveText("");
  });

  test("Gboard's silent Backspace deletes an empty row, but a typed key does not", async ({
    page,
  }) => {
    await load(
      page,
      TREE.map((n) =>
        n.id === "b"
          ? { ...n, text: "keep" }
          : n.id === "c"
            ? { ...n, text: "", isTask: false, kind: "paragraph" }
            : n,
      ),
    );
    // Replays an Android Chrome + Gboard trace: a key with nothing before the
    // caret is only keydown/keyup "Unidentified" (229); a typed key inputs.
    const press = (typed: string | null) =>
      text(page, "c").evaluate((el, typed) => {
        const key = (type: string) =>
          el.dispatchEvent(
            new KeyboardEvent(type, {
              key: "Unidentified",
              keyCode: 229,
              bubbles: true,
              cancelable: true,
            }),
          );
        key("keydown");
        if (typed !== null)
          el.dispatchEvent(
            new InputEvent("beforeinput", {
              bubbles: true,
              cancelable: true,
              inputType: "insertText",
              data: typed,
            }),
          );
        key("keyup");
      }, typed);

    await placeCaret(text(page, "c"), 0);
    await press("x");
    await expect(page.locator('li[data-node-id="c"]')).toHaveCount(1);

    await placeCaret(text(page, "c"), 0);
    await press(null);
    await expect(page.locator('li[data-node-id="c"]')).toHaveCount(0);
    await expect(text(page, "b")).toHaveText("keep");
    await expect(text(page, "b")).toBeFocused();
  });

  test("deleting the last character leaves a task until the next deletion intent", async ({
    page,
  }) => {
    await load(
      page,
      TREE.map((n) => (n.id === "c" ? { ...n, text: "x" } : n)),
    );
    await placeCaret(text(page, "c"), 1);

    // A real browser deletion exercises beforeinput + input together. It
    // must delete the character without converting the now-empty task.
    await page.keyboard.press("Backspace");
    await expect(text(page, "c")).toHaveText("");
    await expect(checkbox(page, "c")).toBeVisible();

    expect(await deleteBackward(page)).toBe(true);
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect(text(page, "c")).toBeFocused();
    await page.reload();
    await page.locator(".outline-list").waitFor({ state: "visible" });
    await expect(text(page, "c")).toBeVisible();
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect.poll(() => text(page, "c").allTextContents()).toEqual(["[ "]);
  });

  test("only a collapsed caret at the start converts, never a selection or composition", async ({
    page,
  }) => {
    await load(page);
    await placeCaret(text(page, "c"), 3);
    expect(await deleteBackward(page)).toBe(false);
    await expect(checkbox(page, "c")).toBeVisible();

    await text(page, "c").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    expect(await deleteBackward(page)).toBe(false);
    await expect(checkbox(page, "c")).toBeVisible();

    await placeCaret(text(page, "c"), 0);
    expect(await deleteBackward(page, true)).toBe(false);
    await expect(checkbox(page, "c")).toBeVisible();

    // Match desktop behavior for a nonempty task at the start, too. Text
    // remains intact, rather than joining this row into its predecessor.
    expect(await deleteBackward(page)).toBe(true);
    await expect(checkbox(page, "c")).toHaveCount(0);
    await expect(text(page, "c")).toHaveText("[ buy milk");
    await expect(text(page, "c")).toBeFocused();
  });
});

test("the checkbox hitbox does not reach into the text", async ({ page }) => {
  // Regression guard: shadcn's vendored ui/checkbox.tsx ships an invisible
  // `after:-inset-x-3` that inflates the 16px box to 40px wide. The checkbox
  // only has 6px of clearance to the text, so that arm overshoots by 6px and
  // hit-tests ABOVE the static text span (it's positioned, the span isn't) --
  // clicking the first character toggled the task instead of placing a caret.
  // Asserted by asking the browser what it would actually hit, rather than by
  // reading back the CSS we just wrote.
  await load(page);
  // The first character's own rect. NOT `.node-text`'s box: the checkbox
  // `float: left`s inside `.row-body`, so it's out of flow and the span's box
  // starts UNDERNEATH it -- only the text visually flows around it. A click at
  // the span's own x=0 legitimately hits the checkbox and proves nothing.
  const hit = await page.evaluate(() => {
    const li = document.querySelector('li[data-node-id="c"]')!;
    // SAFETY: load waits for this row's .node-text, which renders as an HTML span.
    const span = li.querySelector(".node-text")! as HTMLElement;
    const range = document.createRange();
    range.setStart(span.firstChild!, 0);
    range.setEnd(span.firstChild!, 1);
    const r = range.getBoundingClientRect();
    const x = r.left + 1;
    const y = r.top + r.height / 2;
    const el = document.elementFromPoint(x, y);
    return {
      x,
      y,
      insideText: !!el?.closest(".node-text"),
      onCheckbox: !!el?.closest(".checkbox"),
    };
  });
  expect(hit.onCheckbox).toBe(false);
  expect(hit.insideText).toBe(true);

  // And the click that follows from it places a caret rather than completing.
  await page.mouse.click(hit.x, hit.y);
  await expect(text(page, "c")).not.toHaveAttribute("data-completed", "true");
  await expect
    .poll(() =>
      text(page, "c").evaluate((el) => {
        const sel = window.getSelection();
        return !!sel && sel.rangeCount > 0 && el.contains(sel.anchorNode);
      }),
    )
    .toBe(true);
});
