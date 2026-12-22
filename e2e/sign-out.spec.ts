import { expect, test, type Page } from "@playwright/test";

import { createNode } from "../src/data/tree";
import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  type SeedNode,
} from "./fixtures";

// Sign-out must tear the page down with a FULL document navigation — the data
// layer is module singletons and the /api/sync socket authenticates only at
// upgrade, so an SPA-internal gate swap would leak the signed-out account's
// outline into the next sign-in (see signOutAndReload in src/lib/auth-client).
// These specs pin that contract: a marker stamped on `window` survives any
// SPA-internal swap but not a real navigation.

const TREE: SeedNode[] = [
  { id: "alpha", parentId: null, prevSiblingId: null, text: "alphabravo" },
];
const draftKey = "dotflowy:draft:test-user:alpha";

const text = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row .node-text`);

async function seedOffline(page: Page) {
  const timeline = "00000000-0000-4000-8000-000000000024";
  await seedOutline(page, TREE, { timeline });
  await page.addInitScript(() =>
    localStorage.setItem("dotflowy:local-text", "on"),
  );
  await page.route("**/api/nodes", (route) => {
    // Match recoverySnapshot: an unchanged refresh must not invalidate a
    // cleanup review by replacing the device snapshot during confirmation.
    const headers = route.request().headers();
    if (
      headers["x-dotflowy-timeline"] === timeline &&
      headers["x-dotflowy-since"] === "0"
    )
      return route.fulfill({ json: { timeline, seq: 0, changes: [] } });
    return route.fulfill({
      json: {
        timeline,
        seq: 0,
        nodes: TREE.map((node) => createNode(node)),
      },
    });
  });
}

async function load(page: Page, offline = false) {
  if (offline) await seedOffline(page);
  else await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  await expect(text(page, "alpha")).toBeVisible();
  await page.evaluate(() => {
    Object.assign(window, { __preNavMarker: true });
  });
}

async function clickSignOut(page: Page) {
  await page.getByRole("button", { name: /Account and help/ }).click();
  await page.getByRole("menuitem", { name: /sign out/i }).click();
}

async function expireSession(page: Page) {
  await page.route(
    "**/api/auth/get-session",
    (route) => route.fulfill({ json: null }),
    { times: 1 },
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(page.getByRole("button", { name: /^sign in$/i })).toBeVisible();
  expect(await hasMarker(page)).toBe(true);
}

const hasMarker = (page: Page) =>
  page
    .evaluate(
      () => "__preNavMarker" in window && window.__preNavMarker === true,
    )
    // Mid-navigation the execution context is destroyed — that's the very
    // reload under test, not a failure; report "unknown" and let poll retry.
    .catch(() => null);

test("a successful sign-out hard-navigates to / (new document, marker gone)", async ({
  page,
}) => {
  await page.route(
    (url) => url.pathname === "/api/auth/sign-out",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true }),
      }),
  );
  await load(page);
  await page.evaluate(
    (key) => localStorage.setItem(key, "not enrolled"),
    draftKey,
  );

  await clickSignOut(page);

  // The reload lands back on "/" and the fresh document has no marker — an
  // SPA-only gate swap would have kept it.
  await expect.poll(() => hasMarker(page)).toBe(false);
  await expect(page).toHaveURL("/");
  // The mocked get-session still answers, so the outline remounts fresh. This
  // is a whole new document on a dev server, so wait within the test budget
  // like openSeededOutline, not an interaction's 5s assertion budget.
  await text(page, "alpha").waitFor({ state: "visible" });
  expect(
    await page.evaluate((key) => localStorage.getItem(key), draftKey),
  ).toBe("not enrolled");
});

async function holdLivePatch(page: Page, suffix: string, status: 401 | 412) {
  // The socket can paint the outline before the device check finishes.
  // Typing then goes to Review instead of starting the PATCH we need to hold.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const path = "/src/data/editor-recovery.ts";
        const recovery: typeof import("../src/data/editor-recovery") =
          await import(path);
        const draftsPath = "/src/data/save-failure.ts";
        const drafts: typeof import("../src/data/save-failure") = await import(
          draftsPath
        );
        return (
          drafts.liveWriteAccount() !== null && !recovery.shouldQueueEdit()
        );
      }),
    )
    .toBe(true);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/nodes", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await pending;
    return route.fulfill({ status, json: { error: "unauthorized" } });
  });
  const sent = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" && request.url().endsWith("/api/nodes"),
  );
  await placeCaret(text(page, "alpha"), "end");
  await page.keyboard.insertText(suffix);
  return { release, headers: (await sent).headers() };
}

test("closing a seemingly online tab mid-PATCH leaves the newest text for review", async ({
  page,
  context,
}) => {
  await load(page, true);
  const { release } = await holdLivePatch(page, " on the way", 412);
  // The socket is still healthy. The next generation hasn't even been sent.
  await page.keyboard.insertText(" home");
  const peer = await context.newPage();
  await load(peer, true);
  const review = peer.getByRole("button", { name: "Review text" });
  await expect(review).toHaveCount(0);
  // Let an empty queue refresh reach the next frame, then release the
  // writer's lock before the peer paints again. A delayed dismissal from
  // the refresh must not remove the newly recovered text's Review button.
  const now = Date.now();
  await peer.clock.install({ time: now });
  await peer.clock.pauseAt(now + 1_600);
  await peer.evaluate(async () => {
    const path = "/src/data/save-failure.ts";
    const drafts: typeof import("../src/data/save-failure") = await import(
      path
    );
    drafts.showQueuedDrafts(new Map());
  });
  await peer.clock.runFor(16);
  await page.close();
  release();
  await expect
    .poll(async () => {
      await peer.clock.runFor(1);
      return review.isVisible();
    })
    .toBe(true);
  await peer.clock.runFor(1_000);
  await peer.clock.resume();
  await expect(text(peer, "alpha")).toHaveText("alphabravo");
  await expect(review).toBeVisible();
  await expect(
    peer.getByText("Couldn’t confirm your last edit synced"),
  ).toBeVisible();
  await review.click();
  const dialog = peer.getByRole("dialog", { name: "Recovered text" });
  await expect(dialog).toContainText("Check your outline");
  await expect(dialog).toContainText("alphabravo on the way home");
  await expect(dialog.getByRole("button", { name: "Copy" })).toHaveCount(1);
});

test("a full browser warns while the latest words are still waiting to send", async ({
  page,
}) => {
  await load(page, true);
  const { release } = await holdLivePatch(page, " on the way", 412);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("dotflowy:draft:"))
        throw new DOMException("Storage full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  await page.keyboard.insertText(" home");
  const warning = page.getByText("Keep this tab open until your text syncs.");
  await expect(warning).toBeVisible();
  release();
  await expect(warning).toBeHidden();
  await page.getByRole("button", { name: "Review text" }).click();
  const dialog = page.getByRole("dialog", { name: "Unsynced text" });
  await expect(dialog).toContainText("alphabravo on the way home");
  await expect(dialog).toContainText("only in this tab");
  await expect(dialog.getByRole("button", { name: "Copy" })).toHaveCount(1);
  page.once("dialog", (prompt) => prompt.accept());
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(text(page, "alpha")).toBeVisible();
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith("dotflowy:draft:"),
      ),
    ),
  ).toEqual([]);
});

test("a PATCH rejected after expiry keeps the original account’s text without offline enrollment", async ({
  page,
}) => {
  await load(page);
  const { release, headers } = await holdLivePatch(page, " before expiry", 401);
  expect(headers["x-dotflowy-expected-account"]).toBeUndefined();
  await expireSession(page);
  release();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.entries(localStorage).filter(([key]) =>
          key.startsWith("dotflowy:draft:"),
        ),
      ),
    )
    .toEqual([
      [
        expect.stringMatching(/^dotflowy:draft:test-user:/),
        "alphabravo before expiry",
      ],
    ]);
  const review = page.getByRole("button", { name: "Review text" });
  await expect(review).toBeHidden();
  await page.reload();
  await text(page, "alpha").waitFor({ state: "visible" });
  await review.click();
  await expect(
    page.getByRole("dialog", { name: "Unsynced text" }),
  ).toContainText("alphabravo before expiry");
});

function attemptLiveWrite(page: Page) {
  return page.evaluate(async () => {
    const apiPath = "/src/data/api.ts";
    const api: typeof import("../src/data/api") = await import(apiPath);
    await api.updateNodes([{ id: "alpha", changes: { text: "stale" } }]);
  });
}

test("a late opt-in or unreadable draft generation cannot send an unbound live write", async ({
  page,
  context,
}) => {
  await load(page);
  const peer = await context.newPage();
  await peer.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "dotflowy:draft-generation:test-user") {
        sessionStorage.setItem("generation-blocked", "yes");
        throw new DOMException("Storage blocked", "SecurityError");
      }
      return get.call(this, key);
    };
  });
  // The first tab mounted before this peer enabled the browser-wide flag.
  await seedOffline(peer);
  await peer.goto("/");
  await expect(peer.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(text(peer, "alpha")).toHaveCount(0);
  await expect
    .poll(() =>
      peer.evaluate(() => sessionStorage.getItem("generation-blocked")),
    )
    .toBe("yes");
  for (const tab of [page, peer]) {
    const sent: string[] = [];
    await tab.route("**/api/nodes", (route) => {
      sent.push(route.request().method());
      return route.fulfill({ json: { seq: 1 } });
    });
    await expect.soft(attemptLiveWrite(tab)).rejects.toThrow(/412/);
    expect.soft(sent).toEqual([]);
  }
});

test("offline sign-out waits for a peer’s live PATCH and reviews its fallback draft", async ({
  page,
  context,
}) => {
  await load(page, true);
  const peer = await context.newPage();
  await load(peer, true);
  const { release, headers } = await holdLivePatch(peer, " private", 412);
  let requests = 0;
  await page.route("**/api/auth/sign-out", (route) => {
    requests++;
    return route.fulfill({ status: 500, body: "unexpected sign-out" });
  });
  let warning = "";
  page.once("dialog", (dialog) => {
    warning = dialog.message();
    return dialog.dismiss();
  });
  await clickSignOut(page);
  // Either cleanup is waiting or it already reached the account request.
  await expect
    .poll(
      async () =>
        requests ||
        (await page.evaluate(async () =>
          (await navigator.locks.query()).pending?.some(
            (lock) =>
              lock.name === "dotflowy-recovery:test-user" &&
              lock.mode === "exclusive",
          ),
        )),
    )
    .toBeTruthy();
  release();
  expect(requests).toBe(0);
  expect(headers["x-dotflowy-expected-account"]).toBe("test-user");
  expect(headers["x-dotflowy-timeline"]).toBe(
    "00000000-0000-4000-8000-000000000024",
  );
  expect(headers["x-dotflowy-account"]).toBeUndefined();
  await expect.poll(() => warning).toMatch(/discard/i);
  expect(requests).toBe(0);
  await peer.getByRole("button", { name: "Review text" }).click();
  await expect(
    peer.getByRole("dialog", { name: "Unsynced text" }),
  ).toContainText("alphabravo private");
});

test("offline sign-out warns before discarding another tab’s memory-only draft", async ({
  page,
  context,
}) => {
  await load(page, true);
  const peer = await context.newPage();
  await load(peer, true);
  // Hold an empty review across a peer's failed write. A cleanup based on
  // that review must stop rather than revoke a previously unseen draft.
  const reviewCleanup = () =>
    page.evaluateHandle(async () => {
      const path = "/src/data/save-failure.ts";
      const drafts: typeof import("../src/data/save-failure") = await import(
        path
      );
      return drafts.reviewDraftCleanup();
    });
  const stale = await reviewCleanup();
  await peer.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Storage full", "QuotaExceededError");
    };
  });
  await peer.route("**/api/nodes", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 409, json: { error: "stale_outline" } })
      : route.fallback(),
  );
  await placeCaret(text(peer, "alpha"), "end");
  await peer.keyboard.insertText(" temporary");
  const review = peer.getByRole("button", { name: "Review text" });
  await review.click();
  const dialog = peer.getByRole("dialog", { name: "Unsynced text" });
  await expect(dialog).toContainText("alphabravo temporary");
  await expect(
    stale.evaluate((review) => review.revokePeers()),
  ).rejects.toThrow(/drafts changed/i);
  // Both snapshots now include a temporary draft in this same tab. A
  // boolean lock probe can't tell that the user wrote something else.
  const first = await reviewCleanup();
  await peer.keyboard.press("Escape");
  await expect(text(peer, "alpha")).toHaveText("alphabravo");
  await placeCaret(text(peer, "alpha"), "end");
  await peer.keyboard.insertText(" second");
  await expect(text(peer, "alpha")).toHaveText("alphabravo");
  await review.click();
  await expect(dialog).toContainText("alphabravo second");
  await expect(
    first.evaluate((review) => review.revokePeers()),
  ).rejects.toThrow(/drafts changed/i);
  await expireSession(peer);
  await expect(dialog).toBeHidden();
  await expect(review).toHaveCount(0);

  let requests = 0;
  await page.route("**/api/auth/sign-out", (route) => {
    requests++;
    return route.fulfill({ json: { success: true } });
  });
  let warning = "";
  page.once("dialog", (confirm) => {
    warning = confirm.message();
    return confirm.dismiss();
  });
  // Revalidate the expired tab while the other tab still holds the exclusive
  // cleanup lock. A canceled sign-out must not retire the original writer.
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/api/auth/get-session", async (route) => {
    await pending;
    await route.fallback();
  });
  await clickSignOut(page);
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await navigator.locks.query()).held?.some(
          (lock) =>
            lock.name === "dotflowy-recovery:test-user" &&
            lock.mode === "exclusive",
        ),
      ),
    )
    .toBe(true);
  await page.evaluate(() =>
    localStorage.setItem(
      "better-auth.message",
      JSON.stringify({ event: "session", data: { trigger: "getSession" } }),
    ),
  );
  await expect
    .poll(() =>
      peer.evaluate(async () =>
        (await navigator.locks.query()).pending?.some(
          (lock) =>
            lock.name === "dotflowy-recovery:test-user" &&
            lock.mode === "shared",
        ),
      ),
    )
    .toBe(true);
  await expect(text(peer, "alpha")).toHaveCount(0);
  resume();
  await expect
    .poll(() => [warning, requests])
    .toEqual([expect.stringMatching(/discard|delete|remove/i), 0]);
  await text(peer, "alpha").waitFor({ state: "visible" });
  await review.click();
  await expect(dialog).toContainText("alphabravo temporary");
  await expect(dialog).toContainText("alphabravo second");
  page.once("dialog", (confirm) => confirm.accept());
  await clickSignOut(page);
  await expect.poll(() => requests).toBe(1);
  await expect(dialog).toBeHidden();
  await expect(review).toHaveCount(0);
});

test("offline sign-out reviews drafts saved by another tab and clears only this account", async ({
  page,
  context,
}) => {
  let requests = 0;
  await page.route("**/api/auth/sign-out", (route) => {
    requests++;
    return route.fulfill({ json: { success: true } });
  });
  await load(page, true);
  // Neither key was in the editor's in-memory draft list at mount.
  await page.evaluate((key) => {
    localStorage.setItem(key, "private");
    localStorage.setItem("dotflowy:draft:test-user-2:alpha", "other");
  }, draftKey);
  const read = () =>
    page.evaluate(
      (key) => [
        localStorage.getItem(key),
        localStorage.getItem("dotflowy:draft:test-user-2:alpha"),
      ],
      draftKey,
    );
  const cancel = page.waitForEvent("dialog").then(async (dialog) => {
    await dialog.dismiss();
    return dialog.message();
  });
  await clickSignOut(page);
  expect(await cancel).toMatch(/discard|delete|remove/i);
  expect(await read()).toEqual(["private", "other"]);
  expect(requests).toBe(0);

  // Simulate a peer replacing the reviewed value before approval returns.
  await page.evaluate((key) => {
    const confirm = window.confirm;
    window.confirm = () => {
      window.confirm = confirm;
      localStorage.setItem(key, "changed");
      return true;
    };
  }, draftKey);
  await clickSignOut(page);
  await expect(page.getByText(/couldn’t clear this device/i)).toBeVisible();
  expect(await read()).toEqual(["changed", "other"]);
  expect(requests).toBe(0);

  const peer = await context.newPage();
  await load(peer, true);
  await peer.getByRole("button", { name: "Review text" }).click();
  const dialog = peer.getByRole("dialog", { name: "Unsynced text" });
  await expect(dialog).toContainText("changed");
  page.once("dialog", (dialog) => dialog.accept());
  await clickSignOut(page);
  await expect.poll(() => hasMarker(page)).toBe(false);
  expect(requests).toBe(1);
  await expect(dialog).toBeHidden();
  // A remount in the same stale document must not adopt the new generation.
  await peer.evaluate(async () => {
    const path = "/src/data/save-failure.ts";
    const drafts: typeof import("../src/data/save-failure") = await import(
      path
    );
    const stop = drafts.watchDrafts("test-user", () => {});
    drafts.keepDraft("alpha", "changed");
    stop?.();
    if (drafts.readDrafts().length) throw new Error("Revoked draft returned");
  });
  await expect(attemptLiveWrite(peer)).rejects.toThrow(/412/);
  expect(await read()).toEqual([null, "other"]);
});

test("retrying a failed sign-out cannot skip changes made in another tab", async ({
  page,
  context,
}) => {
  let requests = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/auth/sign-out", async (route) => {
    requests++;
    await pending;
    return route.fulfill({ status: 500, body: "nope" });
  });
  await load(page, true);
  await clickSignOut(page);
  await expect.poll(() => requests).toBe(1);

  // Another tab can still authenticate with the old cookie between local
  // cleanup and the server's reply. It must not rebuild the device copy.
  const peer = await context.newPage();
  await seedOffline(peer);
  await peer.goto("/");
  await expect
    .poll(() =>
      peer.evaluate(async () =>
        (await navigator.locks.query()).pending?.some(
          (lock) =>
            lock.name === "dotflowy-recovery:test-user" &&
            lock.mode === "shared",
        ),
      ),
    )
    .toBe(true);
  await expect(text(peer, "alpha")).toHaveCount(0);
  const enrolled = await peer.evaluate(async () => {
    const path = "/src/data/save-failure.ts";
    const drafts: typeof import("../src/data/save-failure") = await import(
      path
    );
    drafts.keepDraft("alpha", "late failure");
    return drafts.readDrafts();
  });
  release();
  expect(enrolled).toEqual([]);
  await expect(peer.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(text(peer, "alpha")).toHaveCount(0);
  await expect(page.getByText(/sign out failed/i)).toBeVisible();
  await expect(text(page, "alpha")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  expect(requests).toBe(1);

  // Local cleanup succeeded, but the cookie is still valid. A fresh tab can
  // legitimately start a new queue before the first tab retries sign-out.
  await peer.reload();
  await expect(text(peer, "alpha")).toBeVisible();
  await peer.evaluate((key) => localStorage.setItem(key, "new work"), draftKey);
  // Even a stale command handler cannot skip the next review.
  await page.evaluate(async () => {
    const path = "/src/lib/auth-client.ts";
    const auth: typeof import("../src/lib/auth-client") = await import(path);
    await auth.signOutAndReload();
  });
  await expect(page.getByText(/reload before signing out/i)).toBeVisible();
  expect(requests).toBe(1);
  expect(
    await peer.evaluate((key) => localStorage.getItem(key), draftKey),
  ).toBe("new work");

  // Interrupt draft removal after the IndexedDB commit. Don't make the
  // account request, or lose the surviving draft before the next review.
  await page.getByRole("button", { name: "Reload" }).click();
  await text(page, "alpha").waitFor({ state: "visible" });
  await page.evaluate((key) => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (name) {
      if (name === key)
        throw new DOMException("Storage blocked", "SecurityError");
      remove.call(this, name);
    };
  }, draftKey);
  page.once("dialog", (dialog) => dialog.accept());
  await clickSignOut(page);
  await expect(page.getByText(/couldn’t clear this device/i)).toBeVisible();
  await expect(text(page, "alpha")).toHaveCount(0);
  expect(requests).toBe(1);
  expect(
    await peer.evaluate((key) => localStorage.getItem(key), draftKey),
  ).toBe("new work");

  // A fresh authenticated document can finish the interrupted cleanup.
  await page.reload();
  await text(page, "alpha").waitFor({ state: "visible" });
  page.once("dialog", (dialog) => dialog.accept());
  await clickSignOut(page);
  await expect.poll(() => requests).toBe(2);
  expect(
    await peer.evaluate((key) => localStorage.getItem(key), draftKey),
  ).toBeNull();
});

test("a refused account deletion after device cleanup requires a fresh editor", async ({
  page,
}) => {
  await load(page, true);
  await page.route("**/api/auth/delete-user", (route) =>
    route.fulfill({ status: 400, json: { message: "Incorrect password" } }),
  );
  await page.getByRole("button", { name: /Account and help/ }).click();
  await page.getByRole("menuitem", { name: /^settings/i }).click();
  await page.getByRole("button", { name: /Delete account/ }).click();
  const dialog = page.getByRole("dialog", { name: /Delete your account/ });
  await dialog.getByLabel(/Enter your password/).fill("wrong");
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await expect(page.getByText("Incorrect password")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(text(page, "alpha")).toHaveCount(0);
});

test("a failed sign-out stays put and says so (no silent no-op)", async ({
  page,
}) => {
  await page.route(
    (url) => url.pathname === "/api/auth/sign-out",
    (route) => route.fulfill({ status: 500, body: "nope" }),
  );
  await load(page);

  await clickSignOut(page);

  // No navigation: the session cookie is still valid and no teardown ran,
  // so the editor stays (same document — marker intact) and the failure is
  // surfaced instead of swallowed.
  await expect(page.getByText(/sign out failed/i)).toBeVisible();
  expect(await hasMarker(page)).toBe(true);
  await expect(text(page, "alpha")).toBeVisible();
});

test("owner feedback loads once and session loss destroys its document without a sign-out click", async ({
  page,
}) => {
  await seedOffline(page);
  let scriptLoads = 0;
  await page.route("https://ampcode.com/w/client_TestReview.js", (route) => {
    scriptLoads++;
    return route.fulfill({
      contentType: "text/javascript",
      body: `
        window.__feedbackTestLoaded = true;
        window.__feedbackToggles = 0;
        window.addEventListener("keydown", (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "." &&
              !event.altKey && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            window.__feedbackToggles++;
          }
        }, true);
      `,
    });
  });
  await page.route("**/api/feedback-widget", (route) =>
    route.fulfill({
      json: { userId: "test-user", clientId: "client_TestReview" },
    }),
  );
  await page.route("**/api/auth-config", (route) =>
    route.fulfill({ json: { signupOpen: false, turnstileSiteKey: null } }),
  );
  await openSeededOutline(page, { anchorId: "alpha" });
  await page.evaluate(() => Object.assign(window, { __preNavMarker: true }));
  await expect
    .poll(() => page.evaluate(() => "__feedbackTestLoaded" in window))
    .toBe(true);
  // Amp's real widget consumes Mod+. in window capture, even when hidden.
  // Node zoom must win there without disabling feedback in other surfaces.
  await text(page, "alpha").click();
  await page.keyboard.press("ControlOrMeta+.");
  await expect(page).toHaveURL(/\/alpha$/);
  // The URL changes before the keyed destination editor mounts. Wait for its
  // focus landing so the account menu belongs to the destination, not the old view.
  await expect(
    page.getByRole("textbox", { name: "Title", exact: true }),
  ).toBeFocused();
  expect(
    await page.evaluate(() =>
      "__feedbackToggles" in window ? window.__feedbackToggles : null,
    ),
  ).toBe(0);
  // Ordinary SPA navigation must not request the script again.
  await page.getByRole("button", { name: /Account and help/ }).click();
  await page.getByRole("menuitem", { name: /^settings/i }).click();
  await expect(page).toHaveURL(/\/settings/);
  await page.keyboard.press("ControlOrMeta+.");
  expect(
    await page.evaluate(() =>
      "__feedbackToggles" in window ? window.__feedbackToggles : null,
    ),
  ).toBe(1);
  expect(scriptLoads).toBe(1);
  await page.evaluate(
    (key) => localStorage.setItem(key, "recover after expiry"),
    draftKey,
  );
  await page.route("**/api/auth/get-session", (route) =>
    route.fulfill({ json: null }),
  );
  const refreshed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/get-session",
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await refreshed;
  await expect.poll(() => hasMarker(page)).toBe(false);
  await expect(page.getByRole("button", { name: /^sign in$/i })).toBeVisible();
  expect(
    await page.evaluate((key) => localStorage.getItem(key), draftKey),
  ).toBe("recover after expiry");
  expect(await page.evaluate(() => "__feedbackTestLoaded" in window)).toBe(
    false,
  );
  expect(scriptLoads).toBe(1);
});

test("denied, malformed and mismatched feedback config never loads a widget script", async ({
  page,
}) => {
  const scriptRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.resourceType() === "script" &&
      new URL(request.url()).hostname === "ampcode.com"
    )
      scriptRequests.push(request.url());
  });
  await seedOutline(page, TREE);
  for (const config of [
    null,
    { userId: "test-user", clientId: "client_../../evil" },
    { userId: "different-user", clientId: "client_TestReview" },
  ]) {
    await page.route("**/api/feedback-widget", (route) =>
      route.fulfill({
        status: config === null ? 404 : 200,
        json: config,
      }),
    );
    const response = page.waitForResponse("**/api/feedback-widget");
    await openSeededOutline(page, { anchorId: "alpha", path: "/?amp" });
    await (await response).finished();
    await expect(text(page, "alpha")).toBeVisible();
    expect(scriptRequests).toEqual([]);
    await expect(
      page.locator('script[src^="https://ampcode.com/w/"]'),
    ).toHaveCount(0);
  }
});
