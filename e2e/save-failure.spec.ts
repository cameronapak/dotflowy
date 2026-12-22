import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

import { createNode } from "../src/data/tree";
import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  STANDARD_TREE,
  text,
} from "./fixtures";

// Every visible bullet's raw text in document order (empty new bullets show as
// ""), so a rolled-back insert is observable by the count returning to normal.
const orderedTexts = (page: Page) =>
  page.locator(".outline-row .node-text").allTextContents();

// A kept draft didn't sync; a rollback or tab-only draft wasn't saved.
const saveFailedToast = (page: Page, title = "Couldn’t sync your changes") =>
  page.locator("[data-sonner-toast]", { hasText: title });

const offlineStatus = (page: Page) =>
  page
    .locator(".outline-chrome")
    .getByRole("status")
    .filter({ hasText: "Offline" });

// Drop the caret at the end of a bullet before the structural Enter.
async function caretAtEnd(page: Page, id: string) {
  await placeCaret(text(page, id), "end");
}

const timeline = "00000000-0000-4000-8000-000000000024";

test("offline typing survives blur and replays against the authenticated base", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("dotflowy:local-text")) return;
    localStorage.setItem("dotflowy:local-text", "on");
    // Lose connectivity while the first delivery check still waits on a peer.
    void navigator.locks.request(
      "dotflowy-delivery:test-user",
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener("online", () => resolve(), { once: true });
        }),
    );
  });
  const server = await seedOutline(page, STANDARD_TREE, { timeline });
  const nodes = STANDARD_TREE.map((n) => createNode(n));
  const sent: unknown[] = [];
  let release!: () => void;
  const reply = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/nodes", async (route) => {
    const request = route.request();
    expect(request.headers()["x-dotflowy-account"]).toBe("test-user");
    if (request.method() === "GET")
      return route.fulfill({ json: { timeline, seq: sent.length, nodes } });
    sent.push(request.postDataJSON());
    const value = { ...nodes[0]!, text: "Alpha offline" };
    nodes[0] = value;
    await server.injectExternalChange([{ op: "update", value }]);
    await reply;
    return route.fulfill({ json: { seq: 1 } });
  });
  await openOffline(page);
  const status = offlineStatus(page);
  await expect(status).toContainText("save edits on this device");
  await expect(status).not.toContainText("Saved on this device");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await caretAtEnd(page, "alpha");
  const announcements = await status.evaluateHandle((element) => {
    const changes: string[] = [];
    const observer = new MutationObserver(() =>
      changes.push(element.textContent ?? ""),
    );
    observer.observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return changes;
  });
  await page.keyboard.type(" offline", { delay: 80 });
  await expect(status).toContainText("Saved on this device");
  expect(await announcements.jsonValue()).toHaveLength(1);
  await expect(status).toContainText("automatically");
  // Writing normally fades navigation to zero opacity, which Playwright
  // still considers visible. Keep the offline message readable while typing.
  await expect(page.locator(".outline-chrome")).toHaveCSS("opacity", "1");
  await expect(
    page.locator("[data-sonner-toast]", { hasText: "Saved on this device" }),
  ).toHaveCount(0);
  await text(page, "bravo").click();
  await expect(text(page, "alpha")).toHaveText("Alpha offline");
  // An unavailable action must not imply the earlier, durable typing failed.
  // Backspacing the bullet marker must not manufacture a draft of “-Bravo”.
  await placeCaret(text(page, "bravo"), 0);
  await page.keyboard.press("Backspace");
  await expect(page.getByText("This action needs a connection")).toBeVisible();
  await expect(text(page, "bravo")).toHaveText("Bravo");
  await expect(page.getByRole("button", { name: "Review text" })).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Shift+Backspace");
  await expect(page.getByText("This action needs a connection")).toBeVisible();
  await expect(text(page, "bravo")).toHaveText("Bravo");
  await expect(status).toContainText("Saved on this device");
  expect(sent).toEqual([]);
  await context.setOffline(false);
  await expect
    .poll(() => sent)
    .toEqual([
      expect.objectContaining({
        timeline,
        receipt: expect.objectContaining({ since: 0 }),
        storedText: expect.objectContaining({
          id: "alpha",
          expectedText: "Alpha",
          changes: expect.objectContaining({ text: "Alpha offline" }),
        }),
      }),
    ]);
  const progress = page.locator("[data-offline-status]");
  await expect(progress).toContainText("Syncing");
  release();
  await expect(progress).toContainText("Synced");
  await expect(progress).toBeHidden();
  await page.reload();
  await expect(text(page, "alpha")).toHaveText("Alpha offline");
  expect(sent).toHaveLength(1);
});

async function openOffline(page: Page) {
  await openRecoveryReady(page);
  await page.context().setOffline(true);
}

async function openRecoveryReady(page: Page) {
  await openSeededOutline(page, { anchorId: "alpha" });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        if (
          !(await indexedDB.databases()).some(
            (db) => db.name === "dotflowy-local-text",
          )
        )
          return false;
        return new Promise<boolean>((resolve) => {
          const open = indexedDB.open("dotflowy-local-text");
          open.onsuccess = () => {
            const db = open.result;
            const store = db.transaction("accounts").objectStore("accounts");
            const read = store.get("test-user");
            const copy = store.get(["test-user"]);
            copy.onsuccess = () =>
              resolve(
                Boolean(read.result?.cursor) && copy.result === undefined,
              );
            db.close();
          };
        });
      }),
    )
    .toBe(true);
}

test("a refresh interrupted after an offline save keeps its confirmation", async ({
  page,
  context,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  const nodes = STANDARD_TREE.map((node) => createNode(node));
  const server = await seedOutline(page, nodes, { timeline });
  await page.route("**/api/nodes", (route) =>
    route.fulfill({ json: { timeline, seq: 0, nodes } }),
  );
  await openRecoveryReady(page);
  // A snapshot refresh can still be in flight when the network drops.
  let interrupt!: () => void;
  const held = new Promise<void>((resolve) => {
    interrupt = resolve;
  });
  await page.route("**/api/nodes", async (route) => {
    await held;
    await route.abort("internetdisconnected");
  });
  const refresh = page.waitForRequest("**/api/nodes");
  server.sendSnapshot();
  const request = await refresh;
  await context.setOffline(true);
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" offline");
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  const failed = page.waitForEvent("requestfailed", (r) => r === request);
  interrupt();
  await failed;
  await text(page, "bravo").click();
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await expect(page.getByText("Couldn’t sync this device")).toBeHidden();
});

function holdNextAppend(page: Page) {
  return page.evaluateHandle(() => {
    const key = "dotflowy-recovery:test-user";
    const request = navigator.locks.request.bind(navigator.locks);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let append: Promise<unknown> | undefined;
    navigator.locks.request = new Proxy(request, {
      apply(_, __, args: Parameters<typeof request>) {
        if (args[0] !== key) return request(...args);
        navigator.locks.request = request;
        append = gate.then(() => request(...args));
        return append;
      },
    });
    return async () => {
      if (!append) throw new Error("Edit never reached the recovery lock");
      release();
      await append;
    };
  });
}

test("typing survives a late offline create and indent and reconnects as one creation", async ({
  page,
  context,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  const nodes = [createNode({ id: "alpha", text: "Trip" })];
  const server = await seedOutline(page, nodes, { timeline });
  const sent: unknown[] = [];
  await page.route("**/api/nodes", async (route) => {
    const req = route.request();
    if (req.method() === "GET")
      return route.fulfill({ json: { timeline, seq: sent.length, nodes } });
    const { storedAction } = req.postDataJSON();
    sent.push(storedAction);
    if (storedAction?.kind !== "create") return route.fulfill({ status: 409 });
    const value = createNode({
      id: storedAction.nodeId,
      parentId: storedAction.parentId,
      text: storedAction.text,
    });
    nodes.push(value);
    const seq = await server.injectExternalChange([{ op: "insert", value }]);
    return route.fulfill({ json: { seq } });
  });
  await openOffline(page);
  await caretAtEnd(page, "alpha");
  // Let the first keys race Enter, then finish the next key after Enter.
  const finishCreate = await holdNextAppend(page);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Bri");
  const finishKey = await holdNextAppend(page);
  await page.keyboard.press("n");
  await expect(offlineStatus(page)).not.toContainText("Saved on this device");
  await finishCreate.evaluate((finish) => finish());
  await finishKey.evaluate((finish) => finish());
  await page.keyboard.press("g");
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await expect(saveFailedToast(page)).toBeHidden();
  await expect.poll(() => orderedTexts(page)).toEqual(["Trip", "Bring"]);
  // Let Tab plan before the last word, but delay its append behind typing.
  const finishMove = await holdNextAppend(page);
  await page.keyboard.press("Tab");
  const nested = page.locator('li[data-parent-id="alpha"] .node-text');
  await expect(nested).toBeFocused();
  await page.keyboard.type(" film");
  await expect(offlineStatus(page)).not.toContainText("Saved on this device");
  await finishMove.evaluate((finish) => finish());
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await expect(nested).toHaveText("Bring film");
  await text(page, "alpha").click();
  await expect(nested).toHaveText("Bring film");
  expect(sent).toEqual([]);
  await context.setOffline(false);
  await expect(page.locator("[data-offline-status]")).toHaveText("Synced");
  expect(sent).toEqual([
    {
      kind: "create",
      nodeId: expect.any(String),
      parentId: "alpha",
      text: "Bring film",
    },
  ]);
  await page.reload();
  await expect(nested).toHaveText("Bring film");
  expect(await orderedTexts(page)).toEqual(["Trip", "Bring film"]);
  expect(sent).toHaveLength(1);
});

test("a full offline queue rolls back a new bullet and keeps rejected typing for review", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  const nodes = STANDARD_TREE.map((node) => createNode(node));
  await seedOutline(page, nodes, { timeline });
  await page.route("**/api/nodes", (route) =>
    route.fulfill({ json: { timeline, seq: 0, nodes } }),
  );
  await openRecoveryReady(page);
  const collection = await page.evaluateHandle(async () => {
    const path = "/src/data/collection.ts";
    const { nodesCollection }: typeof import("../src/data/collection") =
      await import(path);
    return nodesCollection;
  });
  await page.context().setOffline(true);
  // Alternate bullets so none of the 128 accepted edits can coalesce.
  await collection.evaluate(async (nodesCollection) => {
    for (let i = 0; i < 128; i++) {
      const id = i % 2 ? "bravo" : "alpha";
      await nodesCollection.update(id, (row) => {
        row.text = `${id} ${i}`;
      }).isPersisted.promise;
    }
  });
  await expect(text(page, "alpha")).toHaveText("alpha 126");
  await expect(text(page, "bravo")).toHaveText("bravo 127");
  const before = await orderedTexts(page);
  await caretAtEnd(page, "charlie");
  await page.keyboard.press("Enter");
  await expect(
    saveFailedToast(page, "Couldn’t save your changes"),
  ).toBeVisible();
  await expect.poll(() => orderedTexts(page)).toEqual(before);
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" extra");
  await expect(offlineStatus(page)).toHaveText("Offline");
  await saveFailedToast(page).getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("dialog")).toContainText("alpha 126 extra");
  await expect(text(page, "alpha")).toHaveText("alpha 126");
});

test("Retry reopens device storage and reconciles a restore during startup", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("dotflowy:local-text", "on");
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (name === "dotflowy-local-text")
        throw new DOMException("Storage unavailable", "UnknownError");
      return open(name, version);
    };
    window.addEventListener("storage-ready", () => {
      indexedDB.open = open;
    });
  });
  const old = createNode({ id: "alpha", text: "Original" });
  const restored = { ...old, text: "Restored" };
  const replacement = "00000000-0000-4000-8000-000000000025";
  await seedOutline(page, [old]);
  let replaced = false;
  await page.routeWebSocket(
    (url) => url.pathname === "/api/sync",
    (socket) => {
      socket.onMessage(() =>
        socket.send(
          JSON.stringify({
            type: "snapshot",
            seq: 17,
            timeline: replaced ? replacement : timeline,
            nodes: [replaced ? restored : old],
          }),
        ),
      );
    },
  );
  await page.route("**/api/nodes", (route) => {
    replaced = true;
    return route.fulfill({
      json: { timeline: replacement, seq: 17, nodes: [restored] },
    });
  });
  await openSeededOutline(page, { anchorId: "alpha" });
  await expect(text(page, "alpha")).toHaveText("Original");
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("storage-ready")));
  await retry.click();
  await expect(text(page, "alpha")).toHaveText("Restored");
  await expect(retry).toBeHidden();
});

test("a refusal stays reviewable while another edit cannot sync", async ({
  page,
  context,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  const nodes = STANDARD_TREE.map((node) => createNode(node));
  await seedOutline(page, nodes, { timeline });
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { timeline, seq: 0, nodes } });
    return route.fulfill({
      status:
        route.request().postDataJSON().storedText.id === "alpha" ? 409 : 503,
    });
  });
  await openOffline(page);
  for (const id of ["alpha", "bravo"]) {
    await caretAtEnd(page, id);
    await page.keyboard.insertText(" from phone");
    await expect(offlineStatus(page)).toContainText("Saved on this device");
  }
  await context.setOffline(false);
  for (const reload of [false, true]) {
    if (reload) {
      // This time even the first read fails. The refusal already lives here.
      await page.route("**/api/nodes", (route) =>
        route.fulfill({ status: 503 }),
      );
      await page.reload();
    }
    await expect(page.getByText("Couldn’t sync this device")).toBeVisible();
    await saveFailedToast(page)
      .getByRole("button", { name: "Review text" })
      .click();
    await expect(page.getByRole("dialog")).toContainText("Alpha from phone");
    await expect(page.getByRole("dialog")).not.toContainText(
      "Bravo from phone",
    );
  }
});

test("an empty reconnect cannot let a new task edit overtake the offline one", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  let task = createNode({
    id: "alpha",
    text: "Reserve campsite",
    isTask: true,
  });
  await seedOutline(page, [task]);
  let socket!: WebSocketRoute;
  let seq = 0;
  let currentTimeline = timeline;
  let resume!: () => void;
  const handshake = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let reconnecting = false;
  await page.routeWebSocket(
    (url) => url.pathname === "/api/sync",
    (ws) => {
      socket = ws;
      ws.onMessage(async (raw) => {
        const hello = JSON.parse(String(raw));
        if (hello.since !== null) {
          reconnecting = true;
          await handshake;
        }
        ws.send(
          JSON.stringify(
            hello.since === null
              ? {
                  type: "snapshot",
                  timeline: currentTimeline,
                  seq,
                  nodes: [task],
                }
              : { type: "resume", timeline: currentTimeline, seq, changes: [] },
          ),
        );
      });
    },
  );
  const sent: unknown[] = [];
  let reading = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/nodes", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      if (reconnecting) {
        reading = true;
        await held;
      }
      return route.fulfill({
        json: {
          timeline: currentTimeline,
          seq,
          nodes: [task],
        },
      });
    }
    const body = req.postDataJSON();
    sent.push(body.storedAction ?? "live");
    task = {
      ...task,
      completed:
        body.storedAction?.completed ?? body.updates[0].changes.completed,
    };
    socket.send(
      JSON.stringify({
        type: "change",
        seq: ++seq,
        ops: [{ op: "update", value: task }],
      }),
    );
    return route.fulfill({ json: { seq } });
  });
  await openSeededOutline(page, { anchorId: "alpha" });
  await socket.close();
  await expect.poll(() => reconnecting).toBe(true);
  await expect(offlineStatus(page)).toContainText("save edits on this device");
  const checkbox = page.locator(".outline-row .checkbox");
  await checkbox.click();
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  resume();
  await expect.poll(() => reading).toBe(true);
  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
  const progress = page.locator("[data-offline-status]");
  await expect(progress).toHaveText("Syncing…");
  release();
  await expect
    .poll(() => sent)
    .toEqual([
      expect.objectContaining({ expectedCompleted: false, completed: true }),
      expect.objectContaining({ expectedCompleted: true, completed: false }),
    ]);
  await expect(progress).toHaveText("Synced");
  expect(task.completed).toBe(false);
  // The restore reuses the same cursor. An empty resume cannot prove the
  // old rows belong to the new timeline, even when the node ID matches.
  currentTimeline = "00000000-0000-4000-8000-000000000025";
  task = { ...task, text: "Restored campsite" };
  await socket.close();
  await expect(text(page, "alpha")).toHaveText("Restored campsite", {
    timeout: 10000,
  });
});

for (const resolution of ["Discard", "Save as new bullet"]) {
  test(`${resolution} retires a refused edit even when localStorage is full`, async ({
    page,
    context,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("dotflowy:local-text", "on");
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("dotflowy:draft:"))
          throw new DOMException("Full", "QuotaExceededError");
        set.call(this, key, value);
      };
    });
    const server = await seedOutline(page, STANDARD_TREE, { timeline });
    const nodes = STANDARD_TREE.map((node) => createNode(node));
    let account: string | undefined;
    let refused = false;
    let resume!: () => void;
    const refresh = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await page.route("**/api/nodes", async (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        if (refused) await refresh;
        return route.fulfill({ json: { timeline, seq: 0, nodes } });
      }
      if (request.method() === "PATCH") {
        refused = true;
        return route.fulfill({ status: 409 });
      }
      account = request.headers()["x-dotflowy-expected-account"];
      return route.fallback();
    });
    await openOffline(page);
    await caretAtEnd(page, "alpha");
    await page.keyboard.insertText(" from phone");
    await expect(offlineStatus(page)).toContainText("Saved on this device");
    await context.setOffline(false);
    await expect(offlineStatus(page)).toBeHidden();
    await saveFailedToast(page).getByRole("button", { name: "Review" }).click();
    const dialog = page.getByRole("dialog", { name: "Unsynced text" });
    await expect(dialog).toContainText("Alpha from phone");
    await expect(dialog).not.toContainText("only in this tab");
    // Review is available before the replacement snapshot permits live writes.
    await expect(dialog.getByRole("button", { name: "Copy" })).toBeEnabled();
    await expect(
      dialog.getByRole("button", { name: "Save as new bullet" }),
    ).toBeDisabled();
    resume();
    await expect(page.locator("[data-offline-status]")).toBeHidden();
    const count = () =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const open = indexedDB.open("dotflowy-local-text");
            open.onsuccess = () => {
              const db = open.result;
              const read = db
                .transaction("accounts")
                .objectStore("accounts")
                .get("test-user");
              read.onsuccess = () => resolve(read.result.rows.length);
              db.close();
            };
          }),
      );
    const button = dialog.getByRole("button", { name: resolution });
    if (resolution === "Discard") {
      page.once("dialog", (prompt) => prompt.accept());
      await button.click();
    } else {
      server.holdChanges();
      const save = async () => {
        const reply = page.waitForResponse(
          (r) =>
            r.url().endsWith("/api/nodes") && r.request().method() === "POST",
        );
        await button.click();
        expect((await reply).ok()).toBe(true);
      };
      // Neither a snapshot reusing the acknowledged seq nor a rewind to
      // before the write contains the copy. Keep the only durable draft.
      for (const restoredSeq of [1, 0]) {
        await save();
        server.sendSnapshot(nodes, 0, restoredSeq);
        await expect(dialog.getByRole("alert")).toBeVisible();
        expect(await count()).toBe(1);
      }
      await save();
      server.sendSnapshot();
      await expect.poll(() => orderedTexts(page)).toContain("Alpha from phone");
    }
    await expect(dialog).toBeHidden();
    expect(account).toBe(resolution === "Discard" ? undefined : "test-user");
    expect(await count()).toBe(0);
  });
}

test("a peer's refusal removes the local insertion before live editing resumes", async ({
  page,
  context,
}) => {
  const nodes = [createNode({ id: "alpha", text: "Campsite" })];
  async function setup(tab: Page) {
    await tab.addInitScript(() =>
      localStorage.setItem("dotflowy:local-text", "on"),
    );
    await seedOutline(tab, nodes, { timeline });
    await tab.route("**/api/nodes", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { timeline, seq: 0, nodes } })
        : route.fulfill({ status: 409 }),
    );
  }
  await setup(page);
  await openOffline(page);
  await caretAtEnd(page, "alpha");
  await page.keyboard.press("Enter");
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await expect.poll(() => orderedTexts(page)).toEqual(["Campsite", ""]);
  // Keep only the first tab offline while the peer settles its receipt.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
  });
  await context.setOffline(false);
  const peer = await context.newPage();
  await setup(peer);
  await openSeededOutline(peer, { anchorId: "alpha" });
  await expect(saveFailedToast(peer)).toBeVisible();
  await page.bringToFront();
  await page.evaluate(() => {
    Reflect.deleteProperty(navigator, "onLine");
    window.dispatchEvent(new Event("online"));
  });
  await expect.poll(() => orderedTexts(page)).toEqual(["Campsite"]);
  await expect(saveFailedToast(page)).toBeVisible();
});

test("a peer lock replacing an offline edit clears Undo snapshots of that edit", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  const original = createNode({ id: "alpha", text: "Campsite" });
  const nodes = [
    original,
    createNode({
      id: "bravo",
      prevSiblingId: "alpha",
      text: "Pack",
      isTask: true,
    }),
  ];
  const server = await seedOutline(page, nodes, { timeline });
  await page.route("**/api/nodes", (route) =>
    route.fulfill({ json: { timeline, seq: 0, nodes } }),
  );
  await openRecoveryReady(page);
  // The mock socket can still deliver a frame already in flight.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { value: false });
  });
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" by the lake");
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await page.locator(".outline-row .checkbox").click();
  const undo = () =>
    page.evaluate(async () => {
      const path = "/src/data/history.ts";
      return (await import(path)).getHistoryState().undoLabel;
    });
  await expect.poll(undo).toBe("Undo completion");
  await server.injectExternalChange([
    { op: "update", value: { ...original, locked: true } },
  ]);
  await expect(text(page, "alpha")).toHaveText("Campsite");
  await expect.poll(undo).toBe("Undo");
});

test("a live tab cannot send ahead of a peer's pending text or publish a divergent draft", async ({
  page,
  context,
}) => {
  const peer = await context.newPage();
  const nodes = [createNode({ id: "alpha", text: "Campsite" })];
  const sent: string[] = [];
  for (const tab of [peer, page]) {
    await tab.addInitScript(() =>
      localStorage.setItem("dotflowy:local-text", "on"),
    );
    await seedOutline(tab, nodes, { timeline });
    await tab.route("**/api/nodes", (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { timeline, seq: 0, nodes } });
      sent.push(route.request().method());
      return route.fulfill({ status: 409 });
    });
    await openSeededOutline(tab, { anchorId: "alpha" });
  }
  await context.setOffline(true);
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" by the river");
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  // This tab still has a live socket. It never receives an online event.
  await peer.evaluate(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });
  await caretAtEnd(peer, "alpha");
  await peer.keyboard.press("Enter");
  await expect(
    saveFailedToast(peer, "Couldn’t save your changes"),
  ).toBeVisible();
  expect.soft(sent).toEqual([]);
  await peer.evaluate(() => Reflect.deleteProperty(navigator, "onLine"));
  await caretAtEnd(peer, "alpha");
  await peer.keyboard.insertText(" near the lake");
  await saveFailedToast(peer).getByRole("button", { name: "Review" }).click();
  await expect(peer.getByRole("dialog")).toContainText(
    "Campsite near the lake",
  );
  await expect(text(peer, "alpha")).toHaveText("Campsite");
});

test("an offline edit cannot change a peer's cleanup review", async ({
  page,
  context,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  await seedOutline(page, STANDARD_TREE, { timeline });
  const nodes = STANDARD_TREE.map((node) => createNode(node));
  await page.route("**/api/nodes", (route) =>
    route.fulfill({ json: { timeline, seq: 0, nodes } }),
  );
  const peer = await context.newPage();
  await peer.goto("/favicon.ico");
  await openOffline(page);
  const release = await peer.evaluateHandle(
    () =>
      new Promise<() => void>((acquired) => {
        void navigator.locks.request(
          "dotflowy-recovery:test-user",
          () => new Promise<void>((unlock) => acquired(unlock)),
        );
      }),
  );
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" during cleanup");
  await expect(
    saveFailedToast(page, "Couldn’t save your changes"),
  ).toBeVisible();
  await expect(offlineStatus(page)).toHaveText("Offline");
  await expect(text(page, "alpha")).toHaveText("Alpha");
  await release.evaluate((done) => done());
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" after cleanup");
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await expect(text(page, "alpha")).toHaveText("Alpha after cleanup");
});

test("a browser opted into recovery can still edit an unenrolled account", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  await seedOutline(page, STANDARD_TREE);
  await page.route("**/api/nodes", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 403, json: { error: "not enrolled" } })
      : route.fallback(),
  );
  const unavailable = page.waitForResponse(
    (response) =>
      response.status() === 403 && response.url().endsWith("/api/nodes"),
  );
  await openSeededOutline(page, { anchorId: "alpha" });
  await unavailable;
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" on desktop");
  await text(page, "bravo").click();
  await expect(text(page, "alpha")).toHaveText("Alpha on desktop");
  await page.reload();
  await expect(text(page, "alpha")).toHaveText("Alpha on desktop");
});

test("a refused offline task change can be deferred and dismissed without replay", async ({
  page,
  context,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  const nodes = [
    createNode({ id: "alpha", text: "Buy ||gift||", isTask: true }),
  ];
  await seedOutline(page, nodes, { timeline });
  const sent: unknown[] = [];
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { timeline, seq: 0, nodes } });
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: "stale_outline" } });
  });
  await openOffline(page);
  const checkbox = page.locator(".outline-row .checkbox");
  await checkbox.click();
  await expect(offlineStatus(page)).toContainText("Saved on this device");
  await expect(checkbox).toBeChecked();
  await context.setOffline(false);
  const review = page.getByRole("button", { name: "Review changes" });
  await review.click();
  const dialog = page.getByRole("dialog", { name: "Offline changes" });
  await expect(dialog).toContainText("Buy [spoiler]");
  await expect(dialog).not.toContainText("gift");
  await expect(dialog).toContainText("Mark as complete");
  await dialog.getByRole("button", { name: "Review later" }).click();
  await expect(checkbox).not.toBeChecked();
  await review.click();
  await expect(dialog).toBeVisible();
  // Another tab starts cleanup but the queue transaction does not commit.
  // Close the stale review. A fresh authenticated page still has the action.
  const peer = await context.newPage();
  await peer.goto("/favicon.ico");
  await peer.evaluate(() =>
    localStorage.setItem(
      "dotflowy:draft-generation:test-user",
      crypto.randomUUID(),
    ),
  );
  await expect(dialog).toBeHidden();
  await expect(review).toBeHidden();
  await peer.close();
  await page.reload();
  await review.click();
  const keep = dialog.getByRole("button", { name: "Keep current version" });
  page.once("dialog", (confirm) => confirm.dismiss());
  await keep.click();
  await expect(dialog).toBeVisible();
  page.once("dialog", (confirm) => confirm.accept());
  await keep.click();
  await expect(dialog).toBeHidden();
  await expect(review).toBeHidden();
  await expect(checkbox).not.toBeChecked();
  expect(sent).toEqual([
    expect.objectContaining({
      storedAction: expect.objectContaining({
        kind: "complete",
        completed: true,
      }),
    }),
  ]);
});

test("a failed structural write toasts and reverts the optimistic bullet", async ({
  page,
}) => {
  // Seed loads normally; only structural-batch POSTs fail from here on.
  await seedOutline(page, STANDARD_TREE, { failStructuralWrites: true });
  await openSeededOutline(page, { anchorId: "alpha" });

  const before = await orderedTexts(page);

  // Enter at the end of "Alpha" is a structural insert (new sibling bullet) —
  // it routes through runStructural, whose batch POST the mock now 500s.
  await caretAtEnd(page, "alpha");
  await page.keyboard.press("Enter");

  // The failure toast appears...
  await expect(saveFailedToast(page, "Couldn’t save your changes")).toBeVisible(
    { timeout: 10_000 },
  );

  // ...and the optimistic new bullet rolls back: the visible order returns to
  // exactly what it was before the Enter (no stray empty bullet survives).
  await expect
    .poll(() => orderedTexts(page), { timeout: 10_000 })
    .toEqual(before);
});

test("failed text survives closing the tab and can be saved separately from a peer edit", async ({
  page,
  context,
}) => {
  await seedOutline(page, STANDARD_TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  await page.route("**/api/nodes", (route) =>
    route.fulfill({ status: 409, json: { error: "stale_outline" } }),
  );
  await caretAtEnd(page, "alpha");
  await page.keyboard.insertText(" from phone");
  await expect(
    saveFailedToast(page).getByRole("button", { name: "Review" }),
  ).toBeVisible();
  await page.close();

  const reopened = await context.newPage();
  const server = await seedOutline(
    reopened,
    STANDARD_TREE.map((n) =>
      n.id === "alpha" ? { ...n, text: "Alpha from desktop" } : n,
    ),
  );
  await openSeededOutline(reopened, { anchorId: "alpha" });
  const review = reopened.getByRole("button", { name: "Review text" });
  await review.click();
  const dialog = reopened.getByRole("dialog");
  await expect(dialog).toContainText("Alpha from phone");
  // Closing immediately must leave a keyboard route back to the only copy.
  await reopened.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await reopened.keyboard.press("Enter");
  const save = dialog.getByRole("button", { name: "Save as new bullet" });
  server.failNextWrite();
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Your draft is still here",
  );
  await save.click();
  await expect(dialog).toBeHidden();
  await reopened.reload();
  await expect(text(reopened, "alpha")).toHaveText("Alpha from desktop");
  await expect(
    reopened.locator(".node-text").filter({ hasText: /^Alpha from phone$/ }),
  ).toHaveCount(1);
  await expect(review).toHaveCount(0);
});
