import { expect, test, type Locator, type Page } from "@playwright/test";
import { imageSize } from "image-size";

import {
  holdDailyClaims,
  openSeededOutline,
  seedOutline,
  STANDARD_TREE,
  waitForHistoryIdle,
} from "./fixtures";

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Quick add", exact: true });
const editor = (page: Page) =>
  page.getByRole("textbox", { name: "Quick add", exact: true });
const destChip = (page: Page) => page.locator("[data-quick-add-dest]");
const todayButton = (page: Page) =>
  page.getByRole("button", { name: "Today's daily note" });
const rowWithText = (page: Page, t: string) =>
  page.locator("li[data-node-id] > .outline-row", { hasText: t });

async function load(page: Page) {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  await expect(
    page.locator('li[data-node-id="alpha"] > .outline-row .node-text'),
  ).toBeVisible();
}

/** Press the global bare-"q" hotkey (Todoist parity). It's
 *  guarded on "not typing", so blur any focused bullet first -- otherwise the "q"
 *  just types into the outline. */
async function pressQuickAddKey(page: Page) {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.keyboard.press("q");
}

/** Open quick-add via the "q" hotkey, then wait for the destination to resolve to
 *  Today (a kv get-or-create round-trip) before returning -- typing before it
 *  settles would race the born-in-destination decision. */
async function openQuickAdd(page: Page) {
  await pressQuickAddKey(page);
  await expect(dialog(page)).toBeVisible();
  await expect(destChip(page)).toHaveAttribute("data-quick-add-dest", "Today");
  await expect(editor(page)).toBeFocused();
}

async function type(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.type(text);
}

// Cmd+Enter = commit & next (the rapid-fire burst key):
// commits the current node, clears the editor, keeps the overlay open, appends
// to the session list. Plain Enter now commits & CLOSES.
async function commitNext(page: Page) {
  await page.keyboard.press("ControlOrMeta+Enter");
}

const toastByText = (page: Page, text: string) =>
  page.locator("[data-sonner-toast]", { hasText: text });

/** The `data-parent-id` of the (first) row whose text matches, or null. */
async function parentIdOf(page: Page, text: string): Promise<string | null> {
  return rowWithText(page, text)
    .first()
    .evaluate(
      (el) =>
        el.closest("li[data-node-id]")?.getAttribute("data-parent-id") ?? null,
    );
}

test("native formatting edits the capture, not the outline, and undoes separately", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  await type(page, "Capture this");
  // Wait for the draft's asynchronous birth before checking separate edit undo.
  await expect(editor(page)).not.toHaveAttribute(
    "data-history-node-id",
    "__quick_add_draft__",
  );
  await editor(page).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  });
  const fire = (inputType: string) =>
    editor(page).evaluate(
      (el, type) =>
        !el.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: type,
            bubbles: true,
            cancelable: true,
          }),
        ),
      inputType,
    );
  expect(await fire("formatBold")).toBe(true);
  await expect(editor(page).locator("strong")).toHaveText("Capture this");
  expect(await fire("formatSuperscript")).toBe(true);
  await expect(editor(page).locator("sup")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toHaveText("Capture this");
  await expect(editor(page).locator("strong")).toHaveCount(0);
  await expect(page.locator('li[data-node-id="alpha"] .node-text')).toHaveText(
    "Alpha",
  );
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
});

test("Quick add does not resubmit a rejected file name with the next keystroke", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  await type(page, "Plan");
  await page.route("**/api/images", (route) =>
    route.fulfill({
      json: {
        name: "00000000-1234-1234-1234-000000000001.csv",
        warning: false,
      },
    }),
  );
  const picker = page.waitForEvent("filechooser");
  await dialog(page).getByRole("button", { name: "Attach file" }).click();
  await (
    await picker
  ).setFiles({
    name: "Budget.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("a,b"),
  });
  await dialog(page)
    .getByRole("button", { name: "File actions for Budget.csv" })
    .click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const input = page.getByRole("textbox", { name: "File name" });
  await input.fill("Rejected");
  await page.route("**/api/nodes", (route) =>
    route.request().postData()?.includes("Rejected.csv")
      ? route.fulfill({ status: 400, json: { error: "Rejected" } })
      : route.fallback(),
  );
  await input.press("Enter");
  await expect(dialog(page).getByText("Resume rename")).toBeVisible();
  const patch = page.waitForRequest(
    (r) => r.method() === "PATCH" && !!r.postData()?.includes("X"),
  );
  await type(page, "X");
  expect((await patch).postDataJSON().updates[0].changes.text).toContain(
    "[Budget.csv]",
  );
});

test("a replacement file keeps its place after the next upload is removed", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  await type(page, "Routes");
  const names = ["A.csv", "B.csv", "C.csv", "D.csv", "New.csv"];
  await page.route("**/api/images", async (route) => {
    const name = await route.request().headerValue("x-dotflowy-filename");
    if (name === "B.csv")
      return route.fulfill({ status: 415, json: { error: "Invalid file" } });
    return route.fulfill({
      json: {
        name: `00000000-1234-1234-1234-00000000000${names.indexOf(name!)}.csv`,
        warning: false,
      },
    });
  });
  async function choose(label: string, files: string[]) {
    const picker = page.waitForEvent("filechooser");
    await dialog(page).getByRole("button", { name: label }).click();
    await (
      await picker
    ).setFiles(
      files.map((name) => ({
        name,
        mimeType: "text/csv",
        buffer: Buffer.from(name),
      })),
    );
  }
  await choose("Attach file", names.slice(0, 4));
  const rows = dialog(page).locator("[data-file-row]");
  await expect(rows).toHaveCount(3);
  await dialog(page)
    .getByRole("button", { name: "File actions for C.csv" })
    .click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(rows).toHaveCount(2);
  await choose("Choose another", ["New.csv"]);
  await expect(rows).toContainText(["A.csv", "New.csv", "D.csv"]);
  await editor(page).focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expect(editor(page)).toHaveText("Route");
  await expect(rows).toContainText(["A.csv", "New.csv", "D.csv"]);
  await page.keyboard.type("s");
  await dialog(page)
    .getByRole("button", { name: "File actions for New.csv" })
    .click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText(["A.csv", "D.csv"]);

  await choose("Attach file", ["B.csv"]);
  await expect(
    dialog(page).getByRole("button", { name: "Choose another" }),
  ).toBeVisible();
  await editor(page).focus();
  await commitNext(page);
  await expect(dialog(page).getByRole("listitem")).toContainText(
    "Routes · A.csv · D.csv",
  );
  await expect(editor(page)).toBeEmpty();
});

test("Quick add keeps a failed download local while previewing another file", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  await type(page, "Trail files");
  await page.route("**/api/images", async (route) => {
    const filename = await route.request().headerValue("x-dotflowy-filename");
    return route.fulfill({
      json: {
        name: `00000000-1234-1234-1234-000000000001.${filename?.split(".").pop()}`,
        warning: false,
      },
    });
  });
  await page.route("**/api/images/*.*", (route) =>
    route.fulfill({ status: 503 }),
  );
  const picker = page.waitForEvent("filechooser");
  await dialog(page).getByRole("button", { name: "Attach file" }).click();
  await (
    await picker
  ).setFiles(
    ["Budget.csv", "Route.pdf"].map((name) => ({
      name,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(name),
    })),
  );
  await expect(dialog(page).locator("[data-file-row]")).toHaveCount(2);
  await dialog(page)
    .getByRole("button", { name: "Download Budget.csv" })
    .click();
  await expect(dialog(page).getByText("Couldn’t download file.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Preview Route.pdf" }).click();
  const viewer = page.getByRole("dialog", { name: "Route.pdf" });
  await viewer.getByRole("button", { name: "Download", exact: true }).click();
  await expect(viewer.getByText("Couldn’t download file.")).toBeVisible();
  await viewer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    dialog(page).getByRole("button", { name: "Preview Route.pdf" }),
  ).toBeFocused();
  await expect(dialog(page).getByText("Couldn’t download file.")).toHaveCount(
    2,
  );
  const budget = dialog(page)
    .locator("[data-file-row]")
    .filter({ hasText: "Budget.csv" });
  await budget.getByRole("button", { name: "Dismiss" }).press("Enter");
  await expect(
    budget.getByRole("button", { name: "Download Budget.csv" }),
  ).toBeFocused();
  await expect(dialog(page).getByText("Couldn’t download file.")).toHaveCount(
    1,
  );
});

test("unsupported files never upload or swallow clipboard text", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  let sent = false;
  await page.route("**/api/images", (route) => {
    sent = true;
    return route.abort();
  });
  await editor(page).evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(
      new File(["private"], "notes.exe", { type: "application/octet-stream" }),
    );
    data.setData("text/plain", "Keep this");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
    el.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(editor(page)).toHaveText("Keep this");
  await expect(
    dialog(page).getByText("Dotflowy can’t attach .exe files."),
  ).toHaveCount(1);
  await editor(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(rowWithText(page, "Keep this")).toBeVisible();
  await openQuickAdd(page);
  await editor(page).evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["private"], "notes.exe"));
    el.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true }));
  });
  await expect(
    dialog(page).getByText("Dotflowy can’t attach .exe files."),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toBe(false);
});

test("a failed image keeps the remaining files in the same draft until retry", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  const uploads: Buffer[] = [];
  const ids: (string | null)[] = [];
  await page.route("**/api/images", async (route) => {
    ids.push(await route.request().headerValue("x-dotflowy-upload-id"));
    uploads.push(route.request().postDataBuffer()!);
    if (uploads.length === 1)
      return route.fulfill({
        status: 429,
        json: { error: "Attachment storage is full.", storageFull: true },
      });
    return route.fulfill({
      json: {
        name: `00000000-1234-1234-1234-00000000000${uploads.length}.png`,
        width: 16,
        height: 16,
        warning: false,
      },
    });
  });
  await page.route("**/api/images/*.png", (route) =>
    route.fulfill({ path: "public/favicon-16.png" }),
  );
  const firstPreview = "**/api/images/00000000-1234-1234-1234-000000000002.png";
  await page.route(firstPreview, (route) => route.fulfill({ status: 404 }));
  const transparent = await editor(page).evaluate(async (el) => {
    const data = new DataTransfer();
    const canvas = document.createElement("canvas");
    canvas.width = 3200;
    canvas.height = 800;
    const ctx = canvas.getContext("2d")!;
    ctx.fillRect(0, 0, 3200, 800);
    const png = () =>
      new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    data.items.add(new File([await png()], "first.png", { type: "image/png" }));
    ctx.clearRect(3199, 799, 1, 1);
    const second = await png();
    data.items.add(new File([second], "second.png", { type: "image/png" }));
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
    return Array.from(new Uint8Array(await second.arrayBuffer()));
  });
  await expect(
    dialog(page).getByRole("button", { name: "Manage storage" }),
  ).toBeVisible();
  await commitNext(page);
  await type(page, "Trail");
  const prompts: string[] = [];
  page.on("dialog", async (prompt) => {
    prompts.push(prompt.message());
    await prompt.dismiss();
  });
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await expect(editor(page)).toHaveText("Trail");
  expect(prompts).toEqual([
    expect.stringMatching(/discard/i),
    expect.stringMatching(/discard/i),
  ]);
  // Simulate an encoder falling back to PNG for WebP. Re-encoding the first
  // image would now produce JPEG, and would lose the second image's alpha.
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      encode.call(
        this,
        callback,
        type === "image/webp" ? "image/png" : type,
        quality,
      );
    };
  });
  await dialog(page).getByRole("button", { name: "Retry" }).click();
  await expect(dialog(page).getByText(/^Image 1\b/)).toBeVisible();
  await expect(
    dialog(page).getByRole("img", { name: "Image 2" }),
  ).toBeVisible();
  await expect(editor(page)).toHaveText("Trail");
  expect(imageSize(uploads[0]!)).toMatchObject({
    type: "webp",
    width: 2560,
    height: 640,
  });
  expect(uploads[1]?.equals(uploads[0]!)).toBe(true);
  expect(uploads[2]?.equals(Buffer.from(transparent))).toBe(true);
  for (const id of ids)
    expect(id).toMatch(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[0]);
  const options = (number: number) =>
    dialog(page).getByRole("button", {
      name: `Options for Image ${number}`,
      exact: true,
    });
  await expect(options(2)).toBeVisible();
  await options(1).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(options(2)).toHaveCount(0);
  await expect(
    dialog(page).getByRole("img", { name: "Image 1" }),
  ).toBeVisible();
  await expect(editor(page)).toBeFocused();
  await page.unroute(firstPreview);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(options(2)).toBeVisible();
  // The optimistic image and focus return before Undo accepts keystrokes.
  await waitForHistoryIdle(page);
  await expect(editor(page)).toBeFocused();
  await commitNext(page);
  await expect(editor(page)).toHaveText("");
  await expect(
    rowWithText(page, "Trail").locator("[data-node-body] img"),
  ).toHaveCount(2);
});

test("the image menu saves new alt text and outline width", async ({
  page,
}) => {
  const name = "00000000-1234-1234-1234-000000000021.png";
  await seedOutline(page, [
    {
      id: "alpha",
      parentId: null,
      prevSiblingId: null,
      text: `Photo ![Sun](images/${name} "60%")`,
    },
  ]);
  await page.route(`**/api/images/${name}`, (route) =>
    route.fulfill({ path: "public/favicon-16.png" }),
  );
  await openSeededOutline(page, { anchorId: "alpha" });
  await expect(page.getByRole("img", { name: "Sun" })).toBeVisible();

  await page
    .getByRole("button", { name: "Options for Image 1: Sun", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Edit alt text" }).click();
  const altDialog = page.getByRole("dialog", { name: "Edit alt text" });
  await altDialog.getByRole("textbox", { name: "Alt text" }).fill("Peak");
  const altSaved = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      request.postData()?.includes("Peak") === true,
  );
  await altDialog.getByRole("button", { name: "Done" }).click();
  expect((await altSaved).postDataJSON().updates[0].changes.text).toContain(
    `![Peak](images/${name})`,
  );
  await expect(page.getByRole("img", { name: "Peak" })).toBeVisible();

  await page
    .getByRole("button", { name: "Options for Image 1: Peak", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Resize" }).click();
  const resizeDialog = page.getByRole("dialog", { name: "Resize image" });
  await resizeDialog.getByRole("slider").evaluate((el, value) => {
    if (!(el instanceof HTMLInputElement)) throw new Error("Expected a range");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, "80");
  await expect(resizeDialog.getByText("Outline width · 80%")).toBeVisible();
  const resizeSaved = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      request.postData()?.includes("80%") === true,
  );
  await resizeDialog.getByRole("button", { name: "Done" }).click();
  expect((await resizeSaved).postDataJSON().updates[0].changes.text).toContain(
    `![Peak](images/${name} "80%")`,
  );
});

test("the attachment storage list restores and permanently deletes a removed file", async ({
  page,
}) => {
  await seedOutline(page, STANDARD_TREE);
  const image = "00000000-1234-1234-1234-000000000011.png";
  const file = "00000000-1234-1234-1234-000000000012.csv";
  const since = Date.now() - 2 * 86_400_000;
  let usage = {
    live: 1_000_000,
    retained: 2_000_000,
    limit: 250_000_000,
    removed: [
      { name: image, size: 500_000, since },
      { name: file, filename: "Budget.csv", size: 1_500_000, since },
    ],
  };
  await page.route(
    (url) =>
      url.pathname === "/api/images" || url.pathname.startsWith("/api/images/"),
    async (route) => {
      const request = route.request();
      const name = new URL(request.url()).pathname.replace(
        /^\/api\/images\/?/,
        "",
      );
      if (!name && request.method() === "GET")
        return route.fulfill({ json: usage });
      if (request.method() === "GET")
        return route.fulfill({ path: "public/favicon-16.png" });
      const index = usage.removed.findIndex((item) => item.name === name);
      const item = usage.removed[index];
      if (!item) return route.fulfill({ status: 404, json: { error: "gone" } });
      if (request.method() === "DELETE") {
        usage = {
          ...usage,
          retained: usage.retained - item.size,
          removed: usage.removed.filter((entry) => entry.name !== name),
        };
        return route.fulfill({ json: usage });
      }
      if (request.method() === "POST") {
        usage = {
          ...usage,
          live: usage.live + item.size,
          retained: usage.retained - item.size,
          removed: usage.removed.filter((entry) => entry.name !== name),
        };
        return route.fulfill({ json: { restored: true, seq: 0 } });
      }
      return route.fallback();
    },
  );
  await page.goto("/settings#attachment-storage");
  const dialog = page.getByRole("dialog", { name: "Attachment storage" });
  await expect(dialog.getByText("Removed files · 2 MB")).toBeVisible();
  const rows = dialog.locator("[data-removed-file]");
  await expect(rows).toHaveCount(2);
  const fileRow = dialog.locator(`[data-removed-file="${file}"]`);
  await expect(fileRow).toContainText("Budget.csv");
  await expect(fileRow).toContainText("1.5 MB");
  const imageRow = dialog.locator(`[data-removed-file="${image}"]`);
  await expect(imageRow).toContainText("500 KB");

  const confirmations: string[] = [];
  page.once("dialog", async (confirm) => {
    confirmations.push(confirm.message());
    await confirm.accept();
  });
  await fileRow.getByRole("button", { name: "Delete now" }).click();
  await expect(rows).toHaveCount(1);
  expect(confirmations).toEqual([
    expect.stringContaining("Permanently delete Budget.csv?"),
  ]);
  await imageRow.getByRole("button", { name: "Restore to Home" }).click();
  await expect(rows).toHaveCount(0);
  await expect(
    dialog.getByText("Restored to the bottom of Home."),
  ).toBeVisible();
});

test("a replacement in Quick Add supersedes a refresh queued before creation", async ({
  page,
}) => {
  const url = "https://one.test";
  const link = `[Mine](${url})`;
  const requests: string[] = [];
  await page.route("**/api/unfurl?*", async (route) => {
    const target = new URL(route.request().url()).searchParams.get("url")!;
    requests.push(target);
    await route.fulfill({
      json: { title: target === url ? "Stale" : "Control" },
    });
  });
  await load(page);
  await openQuickAdd(page);
  const gate = await holdDailyClaims(page);
  const paste = (plain: string, replace = false) =>
    editor(page).evaluate(
      (el, data) => {
        if (data.replace) window.getSelection()?.selectAllChildren(el);
        const dt = new DataTransfer();
        dt.setData("text/plain", data.plain);
        el.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { plain, replace },
    );
  await paste(`${link} old`);
  await gate.seen;
  await paste(url);
  // Two refresh-only pastes do not replace each other's links.
  await paste(
    `${link} ${link} [B](https://two.test) [C](https://three.test) new`,
    true,
  );
  await paste("https://two.test");
  await paste("https://three.test");
  await commitNext(page);
  gate.release();
  await expect(
    dialog(page).getByText(
      `${link} ${link} [Control](https://two.test) [Control](https://three.test) new`,
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  expect(requests.sort()).toEqual(["https://three.test", "https://two.test"]);
});

test("first-paste unfurl stays with its saved draft across a rapid next capture", async ({
  page,
}) => {
  let release!: () => void;
  const unfurl = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/unfurl?*", async (route) => {
    await unfurl;
    await route.fulfill({ json: { title: "Captured article" } });
  });
  await load(page);
  await openQuickAdd(page);
  const gate = await holdDailyClaims(page);
  await editor(page).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "https://captured.test");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await gate.seen;
  await commitNext(page);
  await expect(editor(page)).toHaveText("");
  await type(page, "My second thought");
  await expect(editor(page)).toHaveText("My second thought");
  gate.release();
  release();
  await expect(
    dialog(page).getByText("[Captured article](https://captured.test)", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(editor(page)).toHaveText("My second thought");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();
  await todayButton(page).click();
  await expect(rowWithText(page, "Captured article")).toHaveCount(1);
  await expect(rowWithText(page, "My second thought")).toHaveCount(1);
});

test("'q' while typing in a bullet does NOT open the overlay", async ({
  page,
}) => {
  await load(page);
  // Focus a bullet and type a word containing "q" -- the guard must let it
  // through to the contentEditable rather than summoning quick-add.
  const alpha = page.locator('li[data-node-id="alpha"] .node-text');
  await alpha.click();
  await page.keyboard.type("quick");
  await expect(dialog(page)).toBeHidden();
  await expect(alpha).toContainText("quick");
});

test("rapid-fire Cmd+Enter commits each capture as a sibling at the bottom of Today", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  await type(page, "first-capture");
  await commitNext(page);
  // Wait for the first capture to land in the session list (and the editor to
  // clear) before typing the next -- otherwise the second type() races the
  // post-commit re-render and drops keystrokes under parallel load.
  await expect(dialog(page)).toContainText("first-capture");
  await expect(editor(page)).toHaveText("");

  await type(page, "second-capture");
  await commitNext(page);

  // Cmd+Enter keeps the overlay open; the running session list proves both
  // landed without peeking at Today.
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText("first-capture");
  await expect(dialog(page)).toContainText("second-capture");

  // Close, then open Today and confirm both are children, in capture order.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);

  const firstRow = rowWithText(page, "first-capture");
  const secondRow = rowWithText(page, "second-capture");
  // Capture -> Today get-or-create -> WS echo -> nav is a longer async chain
  // than a synchronous outline edit, so allow for it under parallel contention.
  await expect(firstRow).toBeVisible({ timeout: 10_000 });
  await expect(secondRow).toBeVisible({ timeout: 10_000 });

  // Read both captures from one live DOM snapshot: virtualized rows can
  // remount between separate locator evaluations while navigation settles.
  await expect
    .poll(async () => {
      const texts = await page
        .locator("li[data-node-id] > .outline-row .node-text")
        .allTextContents();
      return texts.filter(
        (text) => text === "first-capture" || text === "second-capture",
      );
    })
    .toEqual(["first-capture", "second-capture"]);
});

test("Enter commits and closes; the off-page toast's 'Go there' opens the captured node", async ({
  page,
}) => {
  await load(page);
  // We're on the top-level home view, NOT on Today -- so a capture to Today is
  // off-page and must announce itself.
  await openQuickAdd(page);
  await type(page, "toasted-note");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();

  const toast = toastByText(page, "Added to Today");
  await expect(toast).toBeVisible({ timeout: 10_000 });

  // "Go there" zooms to Today, where the capture is waiting.
  await toast.getByRole("button", { name: "Go there" }).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(rowWithText(page, "toasted-note")).toBeVisible({
    timeout: 10_000,
  });
});

for (const surface of ["Quick-add", "title"]) {
  test(`${surface} releases caret listeners when the focused editor unmounts`, async ({
    page,
  }) => {
    await load(page);
    const cdp = await page.context().newCDPSession(page);
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "document",
    });
    const listenerCount = async () => {
      const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
        objectId: result.objectId!,
      });
      return listeners.filter((listener) => listener.type === "selectionchange")
        .length;
    };
    const blur = () =>
      page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
      });
    await blur();
    const baseline = await listenerCount();

    for (let cycle = 0; cycle < 3; cycle++) {
      if (surface === "Quick-add") {
        await openQuickAdd(page);
        await type(page, `capture ${cycle}`);
        await expect.poll(listenerCount).toBeGreaterThan(baseline);
        await page.keyboard.press("Enter");
        await expect(dialog(page)).toBeHidden();
      } else {
        await page
          .locator('li[data-node-id="alpha"]')
          .getByRole("button", { name: "Zoom in" })
          .click();
        await expect(page).toHaveURL(/\/alpha$/);
        await page.getByLabel("Title", { exact: true }).focus();
        await expect.poll(listenerCount).toBeGreaterThan(baseline);
        // Same-document history navigation removes the focused title without
        // first blurring it by clicking another control.
        await page.goBack();
        await expect(page).toHaveURL(/\/$/);
        await expect(page.getByLabel("Title", { exact: true })).toHaveCount(0);
      }
      // Navigation may focus a row; it is not an orphaned editor listener.
      await blur();
      await expect.poll(listenerCount).toBe(baseline);
    }
    await cdp.detach();
  });
}

test("Enter fires no toast when you're already viewing the destination", async ({
  page,
}) => {
  await load(page);
  // Zoom into Today FIRST, so the capture lands in the view we're already on.
  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  // Let navigation focus its new empty entry before the hotkey helper blurs it.
  await expect(page.locator(".outline-row .node-text:focus")).toHaveText("");

  await openQuickAdd(page);
  await type(page, "silent-note");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();

  // On-page: the node is already on screen, so no toast interrupts.
  await expect(rowWithText(page, "silent-note")).toBeVisible({
    timeout: 10_000,
  });
  await expect(toastByText(page, "Added to")).toHaveCount(0);
});

test("/todo shows the checkbox inline once the capture is born", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  await type(page, "grab coffee");
  // Turn the born capture into a to-do via the slash palette.
  await page.keyboard.type(" /todo");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter");

  // The Seam-F checkbox now renders inline in the mini-editor (flow 3), just
  // like a normal node -- proving the third render path wires the node slots.
  await expect(dialog(page).getByRole("checkbox")).toBeVisible();
});

test("progressive Escape: the first press closes an open menu, the next closes the dialog", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  // Open the `/` palette, then Escape once -- the menu closes but the dialog
  // stays (Base UI's document Escape listener is stopped while a listbox is up).
  await type(page, "note ");
  await page.keyboard.type("/");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(dialog(page)).toBeVisible();

  // A second Escape now closes the whole overlay.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
});

test("open + abandon (no keystroke) leaves no today note (lazy resolve)", async ({
  page,
}) => {
  await load(page);
  await pressQuickAddKey(page);
  await expect(dialog(page)).toBeVisible();
  // The chip reads Today immediately (label is known without creating anything).
  await expect(destChip(page)).toHaveAttribute("data-quick-add-dest", "Today");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  // Nothing was typed, so today's note was never minted -- no Daily container.
  await expect(rowWithText(page, "Daily")).toHaveCount(0);
});

test("discard-if-empty: a typed-then-cleared capture leaves nothing", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  await type(page, "ephemeral");
  // Clear it back to empty, then close.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();

  // Open Today: the cleared capture must not be there.
  await todayButton(page).click();
  await expect(page).toHaveURL(/\/[^/]+$/);
  await expect(rowWithText(page, "ephemeral")).toHaveCount(0);
});

test("a captured node survives closing (commit-immediately)", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);
  await type(page, "kept-on-close");
  // No Enter -- just close. A non-empty draft is already live in Today.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();

  await todayButton(page).click();
  await expect(rowWithText(page, "kept-on-close")).toBeVisible();
});

test("the Today chip retargets the current capture", async ({ page }) => {
  await load(page);
  await openQuickAdd(page);
  await type(page, "moved-capture");

  // Open the retarget picker (an anchored popover over the chip) and choose
  // Bravo -- the picker input is portaled but reachable by its placeholder.
  await destChip(page).click();
  const picker = page.getByPlaceholder("Capture into…");
  await expect(picker).toBeVisible();
  await picker.fill("Bravo");
  await page.getByRole("option", { name: "Bravo" }).click();

  // The chip now reads Bravo, and the node lives under Bravo (not Today).
  await expect(destChip(page)).toHaveAttribute("data-quick-add-dest", "Bravo");
  await page.keyboard.press("Escape");

  const moved = rowWithText(page, "moved-capture");
  await expect(moved).toBeVisible();
  const parentId = await moved.evaluate(
    (el) =>
      el.closest("li[data-node-id]")?.getAttribute("data-parent-id") ?? null,
  );
  expect(parentId).toBe("bravo");
});

test("tags and the slash palette work inside the mini-editor", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  // A #tag folds into a chip live while composing.
  await type(page, "read #books");
  await expect(dialog(page).locator('.tag[data-tag="books"]')).toBeVisible();

  // "/" opens the curated command palette; the structural verbs are absent.
  await page.keyboard.type(" /");
  const palette = page.getByRole("listbox");
  await expect(palette).toBeVisible();
  await expect(palette).toContainText("Paragraph");
  await expect(palette).not.toContainText("Move");
  await expect(palette).not.toContainText("Delete");
});

// The async-born lifecycle: with the daily claim resolving in a microtask (the
// Map mock), the in-flight-born window never happens, hiding a cluster of race
// bugs. These specs HOLD the real daily claim request open, drive
// the interfering action, then release -- so each race is actually exercised.
test("clear during an in-flight born, then retype: the retype still lands (bug 1)", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  const gate = await holdDailyClaims(page);
  await type(page, "aaa"); // born starts, blocked on the held resolve
  await gate.seen;
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace"); // cleared while borning
  gate.release(); // born settles against empty text -> creates nothing
  // History's drain barrier includes the durable scaffold echo and empty born,
  // unlike the optimistic Daily row. Retype only after that capture finishes.
  await page.evaluate(async () => {
    const historyPath = "/src/data/history.ts";
    const runtimePath = "/src/data/runtime.ts";
    const [{ waitForPendingCapturesE }, { appRuntime }] = await Promise.all([
      import(historyPath),
      import(runtimePath),
    ]);
    await appRuntime.runPromise(waitForPendingCapturesE);
  });
  // The now-idle draft must accept a fresh keystroke (no poisoned dead promise).
  await type(page, "bbb");
  await commitNext(page);

  await expect(dialog(page)).toContainText("bbb");
  await page.keyboard.press("Escape");
  await todayButton(page).click();
  await expect(rowWithText(page, "bbb")).toBeVisible({ timeout: 10_000 });
  await expect(rowWithText(page, "aaa")).toHaveCount(0);
});

test("retarget then Enter: the NEXT capture resets to Today (bug 2)", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  await type(page, "note-one");
  await destChip(page).click();
  await page.getByPlaceholder("Capture into…").fill("Bravo");
  await page.getByRole("option", { name: "Bravo" }).click();
  await expect(destChip(page)).toHaveAttribute("data-quick-add-dest", "Bravo");
  await commitNext(page); // files note-one under Bravo, keeps the overlay open

  // The fresh draft must be back on Today, not still Bravo.
  await expect(destChip(page)).toHaveAttribute("data-quick-add-dest", "Today");
  await type(page, "note-two");
  await commitNext(page);

  await expect(dialog(page)).toContainText("note-two");
  await page.keyboard.press("Escape");

  await expect(rowWithText(page, "note-one")).toBeVisible({
    timeout: 10_000,
  });
  await expect(rowWithText(page, "note-two")).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(() => parentIdOf(page, "note-one")).toBe("bravo");
  // note-two must NOT have inherited Bravo -- it belongs to today's note.
  await expect.poll(() => parentIdOf(page, "note-two")).not.toBe("bravo");
});

test("retarget DURING an in-flight born lands under the pick (bug 3)", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  const gate = await holdDailyClaims(page);
  await type(page, "relocated"); // born starts, blocked
  await gate.seen;
  await destChip(page).click(); // retarget while borning
  await page.getByPlaceholder("Capture into…").fill("Charlie");
  await page.getByRole("option", { name: "Charlie" }).click();
  gate.release(); // born resolves under the NEW target

  await commitNext(page);
  await expect(dialog(page)).toContainText("relocated");
  await page.keyboard.press("Escape");

  await expect(rowWithText(page, "relocated")).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(() => parentIdOf(page, "relocated")).toBe("charlie");
});

test("/todo during an in-flight born makes a task, not a throw (bug 4)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await load(page);
  await openQuickAdd(page);

  const gate = await holdDailyClaims(page);
  await type(page, "buy milk"); // born starts, blocked; node id is the placeholder
  await gate.seen;
  await page.keyboard.type(" /todo");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter"); // selects To-do -> intent queued, not applied to placeholder
  gate.release(); // born creates the node + applies the queued task intent

  await commitNext(page); // commit, keep the overlay open to read the session list
  await expect(dialog(page)).toContainText("buy milk");
  await page.keyboard.press("Escape");
  await todayButton(page).click();

  const row = rowWithText(page, "buy milk");
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row.getByRole("checkbox")).toBeVisible();
  expect(errors).toEqual([]);
});

test("rapid-fire Cmd+Enter preserves order under a slow resolve (bug 6)", async ({
  page,
}) => {
  await load(page);
  await openQuickAdd(page);

  const gate = await holdDailyClaims(page);
  await type(page, "alpha-cap");
  await gate.seen;
  await commitNext(page);
  // resetDraft clears the editor synchronously even while the born is held;
  // wait for that before the next type so keystrokes aren't dropped by the
  // post-commit re-render under load.
  await expect(editor(page)).toHaveText("");
  await type(page, "beta-cap");
  await commitNext(page);
  gate.release(); // both borns unblock; creates must run in order

  await expect(dialog(page)).toContainText("alpha-cap");
  await expect(dialog(page)).toContainText("beta-cap");
  await page.keyboard.press("Escape");
  await todayButton(page).click();

  const first = rowWithText(page, "alpha-cap");
  const second = rowWithText(page, "beta-cap");
  await expect(first).toBeVisible({ timeout: 10_000 });
  await expect(second).toBeVisible({ timeout: 10_000 });
  // Compare a single live snapshot, not row handles that can detach while
  // the virtualized Today view settles.
  await expect
    .poll(async () => {
      const texts = await page
        .locator("li[data-node-id] > .outline-row .node-text")
        .allTextContents();
      return texts.filter(
        (text) => text === "alpha-cap" || text === "beta-cap",
      );
    })
    .toEqual(["alpha-cap", "beta-cap"]);
});

// Chromium and WebKit emulate touch with a coarse pointer. The
// overlay's geometry is checked with synthetic visualViewport events; real
// keyboard animation remains on the manual iPhone checklist.
test.describe("quick-add on touch (coarse pointer)", () => {
  test.use({ hasTouch: true, isMobile: true });

  async function tapIntoDraft(page: Page, trigger: Locator) {
    // Eventual DOM focus alone cannot catch iOS's keyboard activation boundary.
    await page.evaluate(() => {
      delete document.body.dataset.quickAddFocusedInTap;
      document.addEventListener(
        "click",
        () => {
          document.body.dataset.quickAddFocusedInTap = String(
            document.activeElement?.matches(
              '[role="textbox"][aria-label="Quick add"]',
            ) ?? false,
          );
        },
        { once: true },
      );
    });
    await trigger.tap();
    await expect(page.locator("body")).toHaveAttribute(
      "data-quick-add-focused-in-tap",
      "true",
    );
    await expect(editor(page)).toBeFocused();
  }

  test("More → Quick add focuses the draft synchronously without a floating button", async ({
    page,
  }) => {
    await load(page);
    const quickAdd = page.getByRole("button", {
      name: "Quick add",
      exact: true,
    });
    // A wide touch screen has no Quick-add button at all: no floating one.
    await page.setViewportSize({ width: 820, height: 900 });
    await expect(page.locator(".outline-list")).toBeVisible();
    await expect(quickAdd).toHaveCount(0);
    {
      const width = 390;
      await page.setViewportSize({ width, height: 900 });
      await expect(quickAdd).toHaveCount(0);
      await page.getByRole("button", { name: /^More/ }).tap();
      const trigger = page.getByRole("menuitem", {
        name: "Quick add",
        exact: true,
      });
      await expect(trigger).toBeVisible();
      await tapIntoDraft(page, trigger);
      await page.keyboard.type(`Thought at ${width}`);
      await expect(editor(page)).toHaveText(`Thought at ${width}`);
      await destChip(page).tap();
      await page.getByPlaceholder("Capture into…").fill("Bravo");
      await tapIntoDraft(page, page.getByRole("option", { name: "Bravo" }));
      await page.keyboard.type(" continued");
      await expect(editor(page)).toHaveText(`Thought at ${width} continued`);
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toBeHidden();
    }
  });

  test("the overlay follows keyboard resize and pan, then restores its bottom anchor", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 900 });
    await load(page);
    await page.getByRole("button", { name: /^More/ }).tap();
    await page.getByRole("menuitem", { name: "Quick add", exact: true }).tap();
    await expect(dialog(page)).toBeVisible();

    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperties(vv, {
        height: { configurable: true, value: 537 },
        offsetTop: { configurable: true, value: 103 },
      });
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    });
    await expect
      .poll(() =>
        dialog(page).evaluate((el) => el.getBoundingClientRect().bottom),
      )
      .toBe(632); // 103 + 537 visible bottom, minus the sheet's 8px inset.

    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperties(vv, {
        height: { configurable: true, value: 900 },
        offsetTop: { configurable: true, value: 0 },
      });
      vv.dispatchEvent(new Event("resize"));
    });
    await expect
      .poll(() =>
        dialog(page).evaluate((el) => el.getBoundingClientRect().bottom),
      )
      .toBe(892);
  });

  test("save another keeps focus on a small screen and dismissal keeps the last note", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await load(page);
    await page.getByRole("button", { name: /^More/ }).tap();
    await page.getByRole("menuitem", { name: "Quick add", exact: true }).tap();
    await expect(editor(page)).toBeFocused();
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, "height", { configurable: true, value: 260 });
      vv.dispatchEvent(new Event("resize"));
    });
    const another = dialog(page).getByRole("button", {
      name: "Save & add another",
    });
    const gate = await holdDailyClaims(page);
    for (const note of ["Buy lemons", "Call Lou"]) {
      await page.keyboard.type(note);
      await expect(editor(page)).toHaveText(note);
      await expect
        .poll(() => another.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(252);
      await tapIntoDraft(page, another);
      await expect(editor(page)).toHaveText("");
    }
    await page.keyboard.type("Pack lunch");
    await expect(editor(page)).toHaveText("Pack lunch");
    gate.release();
    // With only the 8px gutter exposed, touch hit testing snaps to the
    // handle. Retract the keyboard before tapping the backdrop.
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Reflect.deleteProperty(vv, "height");
      vv.dispatchEvent(new Event("resize"));
    });
    await expect
      .poll(() => dialog(page).evaluate((el) => el.getBoundingClientRect().top))
      .toBeGreaterThan(100);
    await page.touchscreen.tap(160, 60);
    await expect(dialog(page)).toBeHidden();
    await todayButton(page).tap();
    for (const note of ["Buy lemons", "Call Lou", "Pack lunch"])
      await expect(rowWithText(page, note)).toHaveCount(1);
  });

  test("a rejected capture stays in Review text after Done", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedOutline(page, STANDARD_TREE, { failStructuralWrites: true });
    await openSeededOutline(page, { anchorId: "alpha" });
    const gate = await holdDailyClaims(page);
    await page.getByRole("button", { name: /^More/ }).tap();
    await page.getByRole("menuitem", { name: "Quick add", exact: true }).tap();
    await page.keyboard.type("Reserve the campsite");
    await gate.seen;
    await dialog(page).getByRole("button", { name: "Done" }).tap();
    await expect(dialog(page)).toBeHidden();
    gate.release();
    await expect(
      page.getByRole("button", { name: "Review text" }),
    ).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Review text" }).tap();
    await expect(page.getByRole("dialog")).toContainText(
      "Reserve the campsite",
    );
  });
});
