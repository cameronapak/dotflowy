import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Predicate, type Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

import type { OutlineSnapshot } from "../../worker/backup";

import { createNode } from "../../src/data/tree";
import { placeCaret } from "../fixtures";
import { startBackend } from "./backend";

let backend: Awaited<ReturnType<typeof startBackend>>;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  backend = await startBackend();
});
test.afterAll(async () => {
  await backend?.dispose();
});

// The contentEditable rows have no accessible name; address the stable node ID.
const editor = (page: Page, id: string) =>
  page.locator(`li[data-node-id="${id}"] > .outline-row .node-text`);

test("only built fingerprinted assets opt into immutable browser caching", async ({
  request,
}) => {
  const { origin, provenance } = backend;
  const immutable = "public, max-age=31536000, immutable";
  const revalidate = "public, max-age=0, must-revalidate";

  for (const path of ["/", "/today", "/manifest.webmanifest", "/icon.svg"]) {
    const response = await request.get(`${origin}${path}`);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["cache-control"], path).toBe(revalidate);
  }

  for (const [suffix, mime] of [
    [".js", "text/javascript"],
    [".css", "text/css"],
    [".woff2", "font/woff2"],
  ] as const) {
    const path = Object.keys(provenance.assets).find(
      (name) => name.startsWith("assets/") && name.endsWith(suffix),
    );
    expect(path).toBeDefined();
    const url = `${origin}/${path}`;
    const response = await request.get(url);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"]?.split(";")[0], path).toBe(mime);
    expect(response.headers()["cache-control"], path).toBe(immutable);

    const etag = response.headers().etag!;
    expect(etag, path).toBeTruthy();
    const validated = await request.get(url, {
      headers: { "If-None-Match": etag },
    });
    expect(validated.status(), path).toBe(304);
    expect(validated.headers().etag, path).toBe(etag);
    expect(validated.headers()["cache-control"], path).toBe(immutable);

    if (suffix === ".js") {
      const head = await request.head(url);
      expect(head.status(), path).toBe(200);
      expect(head.headers()["cache-control"], path).toBe(immutable);
      for (const [name, value] of [
        ["Authorization", "Bearer fixture"],
        ["Range", "bytes=0-9"],
      ] as const) {
        const special = await request.get(url, { headers: { [name]: value } });
        expect(special.headers()["cache-control"]).toBeUndefined();
      }
    }
  }

  // A stale lazy import can get an HTTP 200 with the SPA shell, not script bytes.
  const missingUrl = `${origin}/assets/missing-chunk-AbCd12_-.js`;
  const missing = await request.get(missingUrl);
  expect(missing.status()).toBe(200);
  expect(missing.headers()["content-type"]).toContain("text/html");
  expect(missing.headers()["cache-control"]).toBe(revalidate);
  const fallbackETag = missing.headers().etag!;
  expect(fallbackETag).toBeTruthy();
  const validatedFallback = await request.get(missingUrl, {
    headers: { "If-None-Match": fallbackETag },
  });
  expect(validatedFallback.status()).toBe(304);
  expect(validatedFallback.headers()["cache-control"]).toBe(revalidate);

  const session = await request.get(`${origin}/api/auth/get-session`);
  expect(session.headers()["cache-control"]).toContain("no-store");
  const outline = await request.get(`${origin}/api/nodes`);
  expect(outline.status()).toBe(401);
  expect(outline.headers()["cache-control"]).toBeUndefined();
});

test.describe("native WebMCP", () => {
  type BrowserTool = { name: string; inputSchema: Schema.JsonObject | string };
  type TestingDocument = Document & {
    modelContext: {
      getTools(): Promise<BrowserTool[]>;
      executeTool(
        tool: BrowserTool,
        input: string | Schema.JsonObject,
      ): Promise<string>;
    };
  };
  const nativeTest = test.extend<{ webMcpPage: Page }>({
    webMcpPage: async ({ playwright, contextOptions }, use) => {
      const browser = await playwright.chromium.launch({
        args: ["--enable-features=WebMCP,WebMCPTesting"],
      });
      try {
        await use(await browser.newPage(contextOptions));
      } finally {
        await browser.close();
      }
    },
  });

  nativeTest(
    "lets a signed-in agent work with the outline and hands feedback back for review",
    async ({ webMcpPage: page }) => {
      const { origin } = backend;
      const context = page.context();
      const email = "webmcp@worker-browser.test";
      const password = "disposable-webmcp-password";
      const rpc = (
        method: string,
        params?: Schema.JsonObject,
        account = user.id,
        toolOrigin = origin,
      ) =>
        context.request.post(`${origin}/api/webmcp`, {
          headers: { origin: toolOrigin, "x-dotflowy-account": account },
          data: { jsonrpc: "2.0", id: 1, method, params },
        });
      expect((await rpc("tools/list", undefined, "anonymous")).status()).toBe(
        401,
      );
      const signup = await context.request.post(
        `${origin}/api/auth/sign-up/email`,
        {
          headers: { origin },
          data: { email, name: "Browser tool test", password },
        },
      );
      expect(signup.status()).toBe(200);
      const { user }: { user: { id: string } } = await signup.json();
      await backend.db
        .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
        .bind(user.id)
        .run();
      const signIn = await context.request.post(
        `${origin}/api/auth/sign-in/email`,
        {
          headers: { origin },
          data: { email, password },
        },
      );
      expect(signIn.status()).toBe(200);

      expect(
        (
          await rpc("tools/list", undefined, user.id, "https://other.test")
        ).status(),
      ).toBe(403);
      expect(
        (await rpc("tools/list", undefined, "previous-account")).status(),
      ).toBe(409);
      const freeTools = await rpc("tools/list");
      expect(
        freeTools.headers()["access-control-allow-origin"],
      ).toBeUndefined();
      expect(
        (await freeTools.json()).result.tools
          .map((tool: { name: string }) => tool.name)
          .sort(),
      ).toEqual(["get_pro_trial", "list_my_feedback"]);
      const freeRead = await rpc("tools/call", {
        name: "get_outline",
        arguments: {},
      });
      expect((await freeRead.json()).error.message).toMatch(/upgrade|pro/i);

      await backend.db
        .prepare(
          "INSERT INTO subscription (id, plan, referenceId, status) VALUES ('webmcp-test', 'unlimited', ?, 'active')",
        )
        .bind(user.id)
        .run();
      expect(
        (
          await context.request.post(`${origin}/api/nodes`, {
            data: {
              nodes: [
                createNode({
                  id: "parent",
                  text: "Projects ||ancestor secret||",
                }),
                createNode({
                  id: "branch",
                  parentId: "parent",
                  text: "Browser branch ||private payload||",
                }),
                createNode({
                  id: "other",
                  prevSiblingId: "parent",
                  text: "Other branch",
                }),
                createNode({
                  id: "branch-mirror",
                  prevSiblingId: "other",
                  mirrorOf: "branch",
                }),
              ],
            },
          })
        ).status(),
      ).toBe(200);
      const denied = await rpc("tools/call", {
        name: "delete_node",
        arguments: { nodeId: "branch" },
      });
      expect((await denied.json()).error.message).toContain(
        "not available in the browser",
      );

      await page.goto(`${origin}/#home`);
      const tools = () =>
        page.evaluate(async () => {
          // SAFETY: the test fixture launches Chromium with WebMCPTesting.
          return (document as TestingDocument).modelContext.getTools();
        });
      const names = async () => (await tools()).map((tool) => tool.name);
      await expect.poll(names).toContain("get_editor_context");
      expect(await names()).not.toContain("submit_feedback");
      expect(await names()).not.toContain("delete_node");

      const schema = (await tools()).find(
        ({ name }) => name === "add_node",
      )?.inputSchema;
      const addSchema = Predicate.isString(schema)
        ? JSON.parse(schema)
        : schema;
      expect(addSchema).toMatchObject({
        properties: {
          text: expect.any(Object),
          expectedBranchId: expect.any(Object),
        },
      });
      expect(addSchema.required).not.toContain("expectedBranchId");

      const execute = (name: string, args: Schema.JsonObject = {}) =>
        page.evaluate(
          async ({ name, args }) => {
            // SAFETY: the test fixture launches Chromium with WebMCPTesting.
            const registry = (document as TestingDocument).modelContext;
            const tool = (await registry.getTools()).find(
              (entry) => entry.name === name,
            );
            if (!tool) throw new Error(`Missing WebMCP tool ${name}`);
            // Chrome 153 took serialized arguments; newer builds take an object.
            const input = /Chrome\/153\./.test(navigator.userAgent)
              ? JSON.stringify(args)
              : args;
            return JSON.parse(await registry.executeTool(tool, input));
          },
          { name, args },
        );

      await expect(editor(page, "branch")).toBeVisible();
      await editor(page, "branch").evaluate((el) => {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
      });
      const home = await execute("get_editor_context");
      expect(home).toMatchObject({
        openBranch: { id: null, text: "Home", breadcrumbs: [] },
        focusedNodeId: "branch",
        focusedNode: { id: "branch", text: "Browser branch [spoiler]" },
        selectedText: null,
      });
      expect(JSON.stringify(home)).not.toContain("private payload");
      const outline = await execute("get_outline", { nodeId: "branch" });
      expect(JSON.stringify(outline)).toContain("Browser branch");
      expect(JSON.stringify(outline)).not.toContain("private payload");
      await execute("open_outline_node", { nodeId: "branch" });
      await expect(page).toHaveURL(`${origin}/branch`);
      const observed = await execute("get_editor_context");
      expect(observed).toMatchObject({
        editorOpen: true,
        rootId: "branch",
        openBranch: {
          id: "branch",
          text: "Browser branch [spoiler]",
          breadcrumbs: [{ id: "parent", text: "Projects [spoiler]" }],
        },
      });
      expect(JSON.stringify(observed)).not.toContain("ancestor secret");
      // Switch using the app, not by reloading: the same WebMCP registration
      // must check the live branch instead of the branch it last returned.
      await execute("open_outline_node", { nodeId: "other" });
      await expect(page).toHaveURL(`${origin}/other`);
      const inspect = (): Promise<OutlineSnapshot> =>
        backend.control("inspect", user.id);
      const before = (await inspect()).nodes;
      const stale = await execute("add_node", {
        expectedBranchId: observed.openBranch.id,
        text: "Must not land in either branch",
        sourceApp: "Codex",
      });
      expect(stale).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("The open branch changed") }],
      });
      expect((await inspect()).nodes).toEqual(before);

      const explicit = await execute("add_node", {
        parentId: "branch",
        text: "Explicit off-screen write",
        sourceApp: "Codex",
      });
      expect(explicit.content[0].text).toContain("Added");
      expect((await inspect()).nodes).toContainEqual(
        expect.objectContaining({
          parentId: "branch",
          text: "Explicit off-screen write",
        }),
      );

      await execute("open_outline_node", { nodeId: "branch" });
      await expect(page).toHaveURL(`${origin}/branch`);
      const sourceUrl =
        "https://notes.example.org/design?section=one%20two#intro";
      const write = await execute("add_node", {
        expectedBranchId: observed.openBranch.id,
        text: "Through browser tools",
        sourceApp: "Codex",
        sourceUrl,
      });
      expect(write.content[0].text).toContain("Added");
      expect(JSON.stringify(write)).not.toContain(sourceUrl);
      await expect(
        page.getByText("Through browser tools", { exact: true }),
      ).toBeVisible();
      const noteUrl =
        "obsidian://open?vault=My%20Vault&file=Projects%2FBrief%23Scope";
      const note = await execute("add_node", {
        parentId: "branch",
        text: "Review project notes",
        sourceApp: "Muse",
        sourceUrl: noteUrl,
      });
      expect(note.content[0].text).toContain("1 linked");
      expect(JSON.stringify(note)).not.toContain(noteUrl);
      await page.reload();
      await context.route("https://notes.example.org/**", (route) =>
        route.fulfill({ contentType: "text/html", body: "Original item" }),
      );
      await page.getByRole("button", { name: "Codex source actions" }).click();
      const popup = page.waitForEvent("popup");
      await page.getByRole("link", { name: "Open notes.example.org" }).click();
      const opened = await popup;
      await expect(opened).toHaveURL(sourceUrl);
      expect(await opened.evaluate(() => document.referrer)).toBe("");
      await opened.close();
      // Chromium requests external navigation even without an installed handler.
      const session = await context.newCDPSession(page);
      await session.send("Page.enable");
      const requests: string[] = [];
      session.on("Page.frameRequestedNavigation", ({ url }) =>
        requests.push(url),
      );
      await page.getByRole("button", { name: "Muse source actions" }).click();
      await page.getByRole("link", { name: "Open in Obsidian" }).click();
      await expect.poll(() => requests).toContain(noteUrl);
      await session.detach();
      await expect.poll(names).toContain("get_editor_context");
      await page.locator(".zoomed-title-text").focus();
      const beforeFocusedUpdate = (await inspect()).nodes;
      expect(
        await execute("update_node", {
          nodeId: "branch-mirror",
          text: "Must not replace the bullet being edited",
        }),
      ).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("currently focused") }],
      });
      expect((await inspect()).nodes).toEqual(beforeFocusedUpdate);

      await execute("set_outline_filter", { query: "private payload" });
      await expect(page).toHaveURL(/\/branch\?q=private(?:%20|\+)payload$/);
      const filtered = await execute("get_editor_context");
      expect(filtered).toMatchObject({ filterActive: true });
      expect(JSON.stringify(filtered)).not.toContain("private payload");
      await expect(
        page.getByText("Through browser tools", { exact: true }),
      ).toHaveCount(0);
      await execute("set_outline_filter", { query: "" });
      expect(await execute("get_editor_context")).toMatchObject({
        filterActive: false,
      });
      await expect(
        page.getByText("Through browser tools", { exact: true }),
      ).toBeVisible();

      expect(await execute("get_focus_session")).toEqual({ session: null });
      expect(await execute("open_focus_setup", { nodeId: null })).toEqual({
        opened: true,
        started: false,
      });
      const focusPicker = page.getByRole("dialog", { name: "Focus session" });
      await expect(focusPicker).toBeVisible();
      await focusPicker
        .getByRole("button", { name: "Start focus session" })
        .click();
      const { session: timer } = await execute("get_focus_session");
      expect(timer).toMatchObject({
        nodeId: "branch",
        phase: "focus",
        paused: false,
      });
      await expect(
        execute("control_focus_session", {
          sessionId: "stale",
          action: "pause",
        }),
      ).rejects.toThrow();
      await execute("control_focus_session", {
        sessionId: timer.id,
        action: "pause",
      });
      expect((await execute("get_focus_session")).session.paused).toBe(true);
      await execute("control_focus_session", {
        sessionId: timer.id,
        action: "resume",
      });
      expect((await execute("get_focus_session")).session.paused).toBe(false);
      await execute("control_focus_session", {
        sessionId: timer.id,
        action: "end",
      });
      expect((await execute("get_focus_session")).session.phase).toBe(
        "reflect",
      );

      const feedback = {
        kind: "idea",
        message: "A keyboard shortcut for my favorite branch.",
      };
      expect(await execute("draft_feedback", feedback)).toEqual({
        opened: true,
        submitted: false,
      });
      const dialog = page.getByRole("dialog", { name: "Send feedback" });
      await expect(dialog.getByRole("textbox")).toHaveValue(feedback.message);
      await expect(
        execute("draft_feedback", {
          ...feedback,
          message: "Do not replace the first draft.",
        }),
      ).rejects.toThrow();
      await expect(dialog.getByRole("textbox")).toHaveValue(feedback.message);
      await dialog.getByRole("button", { name: "Review feedback" }).click();
      await expect(page.getByTestId("feedback-review")).toHaveText(
        feedback.message,
      );
      await expect(
        page.getByRole("button", { name: "Send feedback", exact: true }),
      ).toBeVisible();
      expect(
        await backend.db
          .prepare("SELECT id FROM feedback_submissions WHERE user_id=?")
          .bind(user.id)
          .first(),
      ).toBeNull();
      const signOut = await context.request.post(
        `${origin}/api/auth/sign-out`,
        {
          headers: { origin },
        },
      );
      expect(signOut.status()).toBe(200);
      await expect(execute("get_editor_context")).rejects.toThrow();
      await page.reload();
      await expect(
        page.getByRole("button", { name: "Sign in", exact: true }),
      ).toBeVisible();
      expect(await names()).toEqual([]);
    },
  );
});

test("the icon splash opens before the app bundle and hands off to sign-in", async ({
  page,
}) => {
  let release!: () => void;
  const bundleGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/assets/*.js", async (route) => {
    await bundleGate;
    await route.continue();
  });
  const splash = page.getByRole("status", { name: "Opening Dotflowy" });
  try {
    await page.goto(backend.origin, { waitUntil: "commit" });
    await expect(splash.locator("svg:visible")).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true }),
    ).toHaveCount(0);
  } finally {
    release();
  }
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(splash).toHaveCount(0);
});

test("a new account starts on Today and can choose Home for later launches", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  const credentials = {
    email: "daily@worker-browser.test",
    password: "disposable-browser-password",
  };
  const signup = await context.request.post(
    `${origin}/api/auth/sign-up/email`,
    {
      headers: { origin },
      data: { ...credentials, name: "Daily test" },
    },
  );
  expect(signup.status()).toBe(200);
  const { user } = await signup.json();
  await backend.db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(user.id)
    .run();
  const signIn = await context.request.post(
    `${origin}/api/auth/sign-in/email`,
    {
      headers: { origin },
      data: credentials,
    },
  );
  expect(signIn.status()).toBe(200);
  await page.goto(origin);
  await expect(
    page.locator("h2.zoomed-title [data-daily-today]"),
  ).toBeVisible();
  await expect(
    page.locator("li[data-node-id] > .outline-row .node-text"),
  ).toBeFocused();
  await page.goto(`${origin}/settings#daily`);
  const start = page.getByRole("switch", { name: "Start on Today" });
  await expect(start).toBeChecked();
  // Hold a refresh of the signup default until the opt-out has been saved.
  const prefs = `${origin}/api/kv?collection=account-prefs`;
  let markStale!: () => void;
  const stale = new Promise<void>((resolve) => {
    markStale = resolve;
  });
  const saved = page.waitForResponse(
    (response) =>
      response.url() === prefs && response.request().method() === "POST",
  );
  await page.route(
    prefs,
    async (route) => {
      const response = await route.fetch();
      markStale();
      await saved;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await stale;
  await start.click();
  expect((await saved).status()).toBe(200);
  await expect(start).toBeEnabled();
  await expect(start).not.toBeChecked();
  await page.goto(origin);
  await expect(
    page.getByRole("button", { name: "Today's daily note" }),
  ).toBeVisible();
  await expect(page).toHaveURL(`${origin}/`);
});

async function signInNewAccount(context: BrowserContext, email: string) {
  const { origin, db } = backend;
  const password = randomUUID();
  const signup = await context.request.post(
    `${origin}/api/auth/sign-up/email`,
    { headers: { origin }, data: { email, password, name: "Recovery test" } },
  );
  expect(signup.status()).toBe(200);
  const { user }: { user: { id: string } } = await signup.json();
  await db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(user.id)
    .run();
  const signIn = await context.request.post(
    `${origin}/api/auth/sign-in/email`,
    {
      headers: { origin },
      data: { email, password },
    },
  );
  expect(signIn.status()).toBe(200);
  return user.id;
}

// A mounted editor can still send through the shared device queue. Exercise
// the reconnect check before a test needs live writes and their echoes.
async function resumeLiveWrites(tab: Page) {
  const status = tab.locator("[data-offline-status]");
  await expect
    .poll(async () => {
      await tab.evaluate(() => window.dispatchEvent(new Event("offline")));
      return status.isVisible();
    })
    .toBe(true);
  await tab.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(status).toBeHidden();
}

test("a lost attachment reply preserves file order, actions and bytes after reload", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  await signInNewAccount(context, "files@worker-browser.test");
  const seeded = await context.request.post(`${origin}/api/nodes`, {
    data: { nodes: [createNode({ id: "trip", text: "Trip planning" })] },
  });
  expect(seeded.status()).toBe(200);
  await page.goto(`${origin}/#home`);
  await editor(page, "trip").waitFor();
  await resumeLiveWrites(page);
  await placeCaret(editor(page, "trip"), "end");
  const uploads: string[] = [];
  await page.route("**/api/images", async (route) => {
    const filename = await route.request().headerValue("x-dotflowy-filename");
    if (!filename) return route.continue();
    uploads.push(filename);
    if (filename !== "East.csv") return route.continue();
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await page.keyboard.type(" /file");
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /^Attach file/ }).click();
  const names = ["West.csv", "East.csv", "North.csv"];
  await (
    await picker
  ).setFiles(
    names.map((name) => ({
      name,
      mimeType: "text/csv",
      buffer: Buffer.from(`Route,Cost\n${name},25`),
    })),
  );
  const rows = page.locator("[data-file-row]");
  await expect(rows).toContainText(names);
  expect(uploads).toEqual(names);
  const actions = (name: string) =>
    page.getByRole("button", { name: `File actions for ${name}` });
  await actions("West.csv").click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(rows).toHaveCount(2);
  await actions("East.csv").click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(rows).toHaveCount(1);
  // Optimistic rows can render while history still blocks input awaiting the
  // echo. Probe a harmless key instead of racing or retrying Undo itself.
  const ready = () =>
    expect
      .poll(() =>
        editor(page, "trip").evaluate((el) =>
          el.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Shift",
              bubbles: true,
              cancelable: true,
            }),
          ),
        ),
      )
      .toBe(true);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText(["East.csv", "North.csv"]);
  await ready();
  // Toast Undo consumes the second removal. Keyboard Undo must now restore
  // West, not undo a new edit that reinserted East.
  await editor(page, "trip").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(rows).toContainText(names);
  await ready();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText(["East.csv", "North.csv"]);
  await ready();
  await actions("East.csv").click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const input = page.getByRole("textbox", { name: "File name" });
  await expect(input).toHaveValue("East");
  await input.fill("East budget");
  const saved = page.waitForResponse(
    (r) => r.request().postData()?.includes("East budget.csv") === true,
  );
  await input.press("Enter");
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText(["East budget.csv", "North.csv"]);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download East budget.csv" }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe("East budget.csv");
  expect(
    await (
      await download.createReadStream()
    )
      .toArray()
      .then((parts) => Buffer.concat(parts).toString()),
  ).toBe("Route,Cost\nEast.csv,25");
});

test("ordinary accounts recover unsynced edits and restore isolated version history without offline trust", async ({
  browser,
  context,
}) => {
  const { origin } = backend;
  const nodeId = "plan";
  const history = `${origin}/api/version-history`;
  const restore = `${history}/restore`;
  async function review(profile: BrowserContext, text: string) {
    const id = await signInNewAccount(profile, `${text}@worker-browser.test`);
    const seeded = await profile.request.post(`${origin}/api/nodes`, {
      data: { nodes: [createNode({ id: nodeId, text })] },
    });
    expect(seeded.status()).toBe(200);
    const first = await profile.newPage();
    const snapshot = first.waitForResponse(`${origin}/api/nodes`);
    await first.goto(`${origin}/#home`);
    await editor(first, nodeId).waitFor();
    const response = await snapshot;
    expect(response.status()).toBe(200);
    expect(await response.finished()).toBeNull();
    await profile.setOffline(true);
    const status = first.locator("[data-offline-status]");
    await expect(status).toContainText("Offline");
    await placeCaret(editor(first, nodeId), "end");
    await first.keyboard.insertText(" revised");
    await expect(status).toContainText("Saved on this device");
    // The queue lives at id; a full offline snapshot would also store [id].
    const keys = await first.evaluate(
      () =>
        new Promise<IDBValidKey[]>((resolve, reject) => {
          const open = indexedDB.open("dotflowy-local-text");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const read = db
              .transaction("accounts")
              .objectStore("accounts")
              .getAllKeys();
            read.onsuccess = () => resolve(read.result);
            read.onerror = () => reject(read.error);
            db.close();
          };
        }),
    );
    expect(keys).toEqual([id]);
    await first.close();
    const stored = async () => {
      const state: OutlineSnapshot = await backend.control("inspect", id);
      return state.nodes.find((node) => node.id === nodeId)?.text;
    };
    expect(await stored()).toBe(text);

    await profile.setOffline(false);
    const page = await profile.newPage();
    await page.goto(`${origin}/#home`);
    await editor(page, nodeId).waitFor();
    await expect.poll(stored).toBe(`${text} revised`);
    await expect(editor(page, nodeId)).toHaveText(`${text} revised`);
    await page.getByLabel(`More actions for ${text} revised`).click();
    await page.getByRole("menuitem", { name: "Version history" }).click();
    const dialog = page.getByRole("dialog", { name: "Version history" });
    await expect(
      dialog.getByRole("region", { name: "Earlier text" }),
    ).toContainText(text);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    const button = dialog.getByRole("button", { name: "Restore this version" });
    return { page, button, id, stored };
  }

  const second = await browser.newContext();
  try {
    const [a, b] = await Promise.all([
      review(context, "Paris"),
      review(second, "Tokyo"),
    ]);
    const snapshot = await second.request.get(`${origin}/api/nodes`, {
      headers: { "x-dotflowy-account": a.id },
    });
    expect(snapshot.status()).toBe(412);
    const headers = { origin, "x-dotflowy-expected-account": a.id };
    const foreign = await second.request.post(history, {
      headers,
      data: { nodeId },
    });
    expect(foreign.status()).toBe(412);
    const restored = a.page.waitForResponse(restore);
    await a.button.click();
    const response = await restored;
    expect(response.status()).toBe(200);
    await expect(editor(a.page, nodeId)).toHaveText("Paris");

    // Both outlines have the same node and revision numbers. Neither a stale
    // account header nor rebinding a real review to the new session may work.
    const data = response.request().postDataJSON();
    const switched = await second.request.post(restore, { headers, data });
    expect(switched.status()).toBe(412);
    const replay = await second.request.post(restore, {
      headers: { origin, "x-dotflowy-expected-account": b.id },
      data,
    });
    expect(replay.status()).toBe(409);
    expect(await b.stored()).toBe("Tokyo revised");
    const own = b.page.waitForResponse(restore);
    await b.button.click();
    const allowed = await own;
    expect(allowed.status()).toBe(200);
    const ownData = allowed.request().postDataJSON();
    expect(ownData.timeline).not.toBe(data.timeline);
    expect(ownData).toEqual({ ...data, timeline: ownData.timeline });
    await expect(editor(b.page, nodeId)).toHaveText("Tokyo");
    expect(await a.stored()).toBe("Paris");
    expect(await b.stored()).toBe("Tokyo");
    for (const { page } of [a, b]) {
      await page.goto(`${origin}/settings#account`);
      const trust = page.getByRole("switch", {
        name: "Available offline",
      });
      await expect(trust).toBeVisible();
      await expect(trust).not.toBeChecked();
    }
  } finally {
    await second.close();
  }
});

test("a fresh browser denied local storage can still save online without bypassing an existing queue", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  const id = await signInNewAccount(context, "restricted@worker-browser.test");
  const nodes = `${origin}/api/nodes`;
  const seed = await context.request.post(nodes, {
    data: { nodes: [createNode({ id: "note", text: "Trail" })] },
  });
  expect(seed.status()).toBe(200);
  await page.addInitScript(() => {
    indexedDB.open = () => {
      throw new DOMException("Blocked by browser policy", "SecurityError");
    };
  });
  const home = `${origin}/#home`;
  await page.goto(home);
  const note = editor(page, "note");
  await placeCaret(note, "end");
  const patch = page.waitForResponse(
    (r) => r.url() === nodes && r.request().method() === "PATCH",
  );
  await page.keyboard.insertText(" map");
  const saved = await patch;
  expect(saved.request().headers()["x-dotflowy-expected-account"]).toBe(id);
  expect(saved.status()).toBe(200);
  await page.reload();
  await expect(note).toHaveText("Trail map");

  // Without Web Locks there's no queue startup to delay the first socket.
  // It must still reject a cookie that switched to another account.
  const online = await context.newPage();
  await online.addInitScript(() => {
    Object.defineProperty(navigator, "locks", { value: undefined });
  });
  const socket = online.waitForEvent("websocket");
  await online.goto(home);
  expect(
    new URL((await socket).url()).searchParams.get("expectedAccount"),
  ).toBe(id);
  await expect(editor(online, "note")).toHaveText("Trail map");
  await online.close();

  // A second tab with working storage has a pending edit. The first tab
  // must not assume a failed open means the queue is still empty.
  const peer = await context.newPage();
  // The first socket frame can render the note before the recovery read.
  const snapshot = peer.waitForResponse(nodes);
  await peer.goto(home);
  await expect(editor(peer, "note")).toHaveText("Trail map");
  const response = await snapshot;
  expect(response.status()).toBe(200);
  expect(await response.finished()).toBeNull();
  await context.setOffline(true);
  await expect(peer.locator("[data-offline-status]")).toContainText("Offline");
  await placeCaret(editor(peer, "note"), "end");
  await peer.keyboard.insertText(" draft");
  await expect(peer.locator("[data-offline-status]")).toContainText(
    "Saved on this device",
  );
  await peer.close();
  await context.setOffline(false);
  await page.reload();
  await expect(page.getByText("Couldn’t sync this device")).toBeVisible();
  const fresh = await context.newPage();
  await fresh.goto(home);
  await expect(editor(fresh, "note")).toHaveText("Trail map draft");
});

// A final visibility assertion misses a warning that appeared for one frame.
async function watchConnectionNotices(page: Page) {
  await page.addInitScript(() => {
    const notices = new Set<string>();
    new MutationObserver(() => {
      const status = document.querySelector("[data-offline-status]");
      if (status) notices.add(status.querySelector("span")?.textContent ?? "");
    }).observe(document, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    Object.assign(window, { notices });
  });
  return () =>
    page.evaluate(() => {
      const observed: Window & { notices?: Set<string> } = window;
      return observed.notices && [...observed.notices];
    });
}

test("an installed app prepares offline access once and respects turning it off", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  await signInNewAccount(context, "installed@worker-browser.test");
  const seeded = await context.request.post(`${origin}/api/nodes`, {
    data: { nodes: [createNode({ id: "plan", text: "Weekend trip" })] },
  });
  expect(seeded.status()).toBe(200);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
  });
  const settings = `${origin}/settings#account`;
  await page.goto(`${origin}/#home`);
  const notice = page.getByText("Your outline is available offline");
  await expect(notice).toBeVisible({ timeout: 15000 });
  await page
    .locator("[data-sonner-toast]")
    .filter({ has: notice })
    .getByRole("button", { name: "Settings" })
    .click();
  await expect(page).toHaveURL(settings);
  const trust = page.getByRole("switch", {
    name: "Available offline",
  });
  await expect(trust).toBeChecked({ timeout: 15000 });
  await page.reload();
  await expect(trust).toBeChecked();
  await expect(notice).toBeHidden();
  // A checked switch must mean a new document can actually open the copy.
  await context.route(`${origin}/`, (route) =>
    route.request().serviceWorker()
      ? route.abort("internetdisconnected")
      : route.continue(),
  );
  const offline = await context.newPage();
  await context.setOffline(true);
  // iOS can still report a network when the origin is unreachable. A fast
  // failed check should put the notice above the rows on their first paint.
  // Hold timers so the real worker can answer even on slow CI. The clock
  // also controls Settings, including its session check on the next reload.
  await context.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await context.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await offline.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { value: true });
    const observer = new MutationObserver(() => {
      if (!document.querySelector(".outline-row .node-text")) return;
      observer.disconnect();
      if (!document.querySelector("[data-offline-status]"))
        performance.mark("rows-before-notice");
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await offline.goto(`${origin}/#home`);
  await expect(editor(offline, "plan")).toHaveText("Weekend trip");
  await expect(offline.locator("[data-offline-status]")).toContainText(
    "Offline",
  );
  expect(
    await offline.evaluate(
      () => performance.getEntriesByName("rows-before-notice").length,
    ),
  ).toBe(0);
  await offline.close();
  await context.clock.resume();
  await context.setOffline(false);
  await context.unroute(`${origin}/`);
  await trust.click();
  await expect(trust).not.toBeChecked();
  await expect(trust).toBeEnabled();
  // Reconnecting can leave an old read in flight. Its headers can arrive
  // during reload even though navigation discards the body.
  const snapshot = page.waitForRequest(`${origin}/api/nodes`);
  await page.reload();
  const response = await (await snapshot).response();
  expect(response?.status()).toBe(200);
  expect(await response?.finished()).toBeNull();
  await expect(trust).toBeEnabled();
  await expect(trust).not.toBeChecked();
  await trust.click();
  await expect(trust).toBeChecked();
  await expect(notice).toBeHidden();
});

test("turning on offline access during startup keeps the new copy", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  const id = await signInNewAccount(context, "setup@worker-browser.test");
  const nodes = `${origin}/api/nodes`;
  const seed = await context.request.post(nodes, {
    data: { nodes: [createNode({ id: "plan", text: "Trip" })] },
  });
  expect(seed.status()).toBe(200);
  // Both requests start at the same revision. Finish the startup read first,
  // after Settings has already asked for the full offline copy.
  await page.addInitScript((account) => {
    let start!: () => void;
    const setup = new Promise<void>((resolve) => {
      start = resolve;
    });
    let commit!: () => void;
    const startup = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === account && value?.cursor)
        this.transaction.addEventListener("complete", commit, { once: true });
      return put.call(this, value, key);
    };
    const fetch = window.fetch;
    let reads = 0;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (new URL(response.url).pathname === "/api/nodes") {
        if (++reads === 1) {
          performance.mark("startup-read");
          await setup;
        } else {
          start();
          await startup;
        }
      }
      return response;
    };
  }, id);
  await page.goto(`${origin}/settings#account`);
  await page.waitForFunction(
    () => performance.getEntriesByName("startup-read").length,
  );
  const access = page.getByRole("switch", { name: "Available offline" });
  await access.click();
  await expect(access).toBeChecked();
  const next = await context.newPage();
  await next.goto(`${origin}/settings#account`);
  await expect(
    next.getByRole("switch", { name: "Available offline" }),
  ).toBeChecked();
});

test("a locked offline tab keeps memory-only text private until the original account returns", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  await signInNewAccount(context, "writer@worker-browser.test");
  const writer = await context.cookies();
  const seed = await context.request.post(`${origin}/api/nodes`, {
    data: { nodes: [createNode({ id: "plan", text: "Trip" })] },
  });
  expect(seed.status()).toBe(200);
  const enable = async () => {
    const settings = await context.newPage();
    await settings.goto(`${origin}/settings#account`);
    const access = settings.getByRole("switch", { name: "Available offline" });
    await access.click();
    await expect(access).toBeChecked();
    await settings.close();
  };
  await enable();
  await context.route(`${origin}/`, (route) =>
    route.request().serviceWorker()
      ? route.abort("internetdisconnected")
      : route.continue(),
  );
  await context.setOffline(true);
  await page.goto(`${origin}/#home`);
  await placeCaret(editor(page, "plan"), "end");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      IDBObjectStore.prototype.put = put;
      throw new DOMException("Full", "QuotaExceededError");
    };
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("dotflowy:draft:"))
        throw new DOMException("Full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  await page.keyboard.insertText(" private");
  const review = page.getByRole("button", { name: "Review text" });
  await review.click();
  await expect(page.getByRole("dialog")).toContainText("Trip private");
  await context.clearCookies();
  await context.setOffline(false);
  const locked = page.getByRole("heading", { name: "Keep this tab open" });
  await expect(locked).toBeFocused();
  await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0);
  await context.unroute(`${origin}/`);
  await signInNewAccount(context, "other@worker-browser.test");
  const other = await context.request.post(`${origin}/api/nodes`, {
    data: { nodes: [createNode({ id: "plan", text: "Other trip" })] },
  });
  expect(other.status()).toBe(200);
  await enable();
  await expect(locked).toBeVisible();
  await expect(page.getByText("Trip private")).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await context.clearCookies();
  await context.addCookies(writer);
  await enable();
  await review.click();
  await expect(page.getByRole("dialog")).toContainText("Trip private");
  await expect(
    page.getByRole("button", { name: "Copy", exact: true }),
  ).toBeEnabled();
});

test("a short socket interruption while online stays quiet", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  await signInNewAccount(context, "resume@worker-browser.test");
  const nodes = `${origin}/api/nodes`;
  const seeded = await context.request.post(nodes, {
    data: { nodes: [createNode({ id: "plan", text: "Weekend trip" })] },
  });
  expect(seeded.status()).toBe(200);
  const notices = await watchConnectionNotices(page);
  let drop!: () => Promise<void>;
  await page.routeWebSocket("**/api/sync*", (socket) => {
    socket.connectToServer();
    drop = () => socket.close();
  });
  const read = () =>
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/nodes");
  const initial = read();
  await page.goto(`${origin}/#home`);
  await expect(editor(page, "plan")).toHaveText("Weekend trip");
  expect(await (await initial).finished()).toBeNull();
  await drop();
  const resumed = read();
  const peer = await context.request.patch(nodes, {
    data: {
      clientId: "peer",
      updates: [{ id: "plan", changes: { text: "Sunday trip" } }],
    },
  });
  expect(peer.status()).toBe(200);
  await expect(editor(page, "plan")).toHaveText("Sunday trip");
  expect(await (await resumed).finished()).toBeNull();
  expect(await notices()).toEqual([]);
});

test("a trusted cold offline launch reconnects without replacing the document or moving the caret", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  const id = await signInNewAccount(context, "offline@worker-browser.test");
  const nodes = `${origin}/api/nodes`;
  const seeded = await context.request.post(nodes, {
    data: {
      nodes: [
        createNode({ id: "pack", text: "Pack camera" }),
        createNode({ id: "trip", text: "Weekend trip", prevSiblingId: "pack" }),
      ],
    },
  });
  expect(seeded.status()).toBe(200);
  await page.goto(`${origin}/settings#account`);
  const trust = page.getByRole("switch", {
    name: "Available offline",
  });
  await trust.click();
  await expect(trust).toBeChecked();
  await page.close();

  // Chromium can leave the service worker online. Fail its network fetch,
  // not the navigation it answers with the installed fallback document.
  await context.route(`${origin}/`, (route) =>
    route.request().serviceWorker()
      ? route.abort("internetdisconnected")
      : route.continue(),
  );
  // One navigation fails while the authenticated sync endpoint still works.
  await peerEdit("trip", "Saturday trip");
  const transient = await context.newPage();
  const notices = await watchConnectionNotices(transient);
  await transient.goto(`${origin}/#home`);
  await expect(
    transient.locator('meta[name="dotflowy-offline-shell"]'),
  ).toHaveCount(1);
  await expect(editor(transient, "trip")).toHaveText("Saturday trip");
  expect(await notices()).toEqual([]);
  await transient.close();

  await context.setOffline(true);
  const cold = await context.newPage();
  await cold.goto(`${origin}/#home`);
  await expect(cold.locator('meta[name="dotflowy-offline-shell"]')).toHaveCount(
    1,
  );
  const opened = await cold.evaluate(() => performance.timeOrigin);
  const pack = editor(cold, "pack");
  const trip = editor(cold, "trip");
  await pack.waitFor();
  await expect(trip).toHaveText("Saturday trip");
  await expect(cold.locator("[data-offline-status]")).toContainText("Offline");
  await placeCaret(pack, 5);
  await cold.keyboard.insertText("red ");
  await expect(
    cold.getByRole("status").filter({ hasText: "Saved on this device" }),
  ).toBeVisible();

  // The API client shares the session but not the browser's network outage.
  async function peerEdit(nodeId: string, text: string) {
    const peer = await context.request.patch(nodes, {
      data: {
        clientId: "peer",
        updates: [{ id: nodeId, changes: { text } }],
      },
    });
    expect(peer.status()).toBe(200);
  }
  await peerEdit("trip", "Sunday trip");
  const stored = async () => {
    const snapshot: OutlineSnapshot = await backend.control("inspect", id);
    return snapshot.nodes.find((node) => node.id === "pack")?.text;
  };
  expect(await stored()).toBe("Pack camera");
  const position = () =>
    pack.evaluate((row) => row.getBoundingClientRect().top);
  const top = await position();
  await context.unroute(`${origin}/`);
  await context.setOffline(false);
  await expect.poll(stored).toBe("Pack red camera");
  await expect(trip).toHaveText("Sunday trip");
  const status = cold.locator("[data-offline-status]");
  await expect(status).toHaveText("Synced");
  expect(await position()).toBeCloseTo(top, 0);
  expect(
    await cold.evaluate(() => performance.timeOrigin),
    "reconnect replaced the document",
  ).toBe(opened);
  await expect(pack).toBeFocused();
  // Keep typing without refocusing or resetting the selection.
  await cold.keyboard.insertText("film ");
  await expect(pack).toHaveText("Pack red film camera");
  // The first edit must clear the previous receipt before its timer expires.
  await expect(status).toBeHidden({ timeout: 1000 });
  await expect.poll(stored).toBe("Pack red film camera");
  expect(await position()).toBeCloseTo(top, 0);
  await peerEdit("trip", "Monday trip");
  await expect(trip).toHaveText("Monday trip");
  // Only the worker gets network access, even after the editor reconnects.
  expect(
    await cold.evaluate(() =>
      fetch("/api/nodes").then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false);

  await context.setOffline(true);
  await cold.keyboard.insertText("and ");
  await expect(cold.getByText("Saved on this device.")).toBeVisible();
  await peerEdit("pack", "Pack binoculars");
  await context.setOffline(false);
  const review = cold.getByRole("button", { name: "Review text" });
  await expect(review).toBeVisible();
  await cold.keyboard.insertText("spare ");
  await expect(pack).toHaveText("Pack red film and spare camera");
  await review.click();
  await expect(cold.getByRole("dialog")).toContainText(
    "Pack red film and spare camera",
  );
  await expect(cold.getByRole("dialog")).toBeFocused();
  await expect(pack).toHaveText("Pack binoculars");
  expect(await stored()).toBe("Pack binoculars");
  await cold.keyboard.press("Escape");
  await expect(review).toBeFocused();
  expect(await cold.evaluate(() => performance.timeOrigin)).toBe(opened);
});

test("acknowledged splits survive missing echoes, resync, peer edits and reload", async ({
  page,
  context,
}, info) => {
  const { origin } = backend;
  const password = "disposable-browser-password";
  const email = "persistence@worker-browser.test";
  const signup = await context.request.post(
    `${origin}/api/auth/sign-up/email`,
    {
      headers: { origin },
      data: { email, name: "Persistence test", password },
    },
  );
  expect(signup.status()).toBe(200);
  const { user } = await signup.json();
  // Only mailbox verification is fixture setup. Sessions and writes use real auth.
  await backend.db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(user.id)
    .run();
  const signIn = await context.request.post(
    `${origin}/api/auth/sign-in/email`,
    {
      headers: { origin },
      data: { email, password },
    },
  );
  expect(signIn.status()).toBe(200);
  const seeded = await context.request.post(`${origin}/api/nodes`, {
    data: {
      nodes: [
        createNode({ id: "a", text: "ABCDEF" }),
        createNode({
          id: "rapid",
          text: "Before **guide** after",
          prevSiblingId: "a",
        }),
        createNode({
          id: "sentinel",
          text: "Peer sentinel",
          prevSiblingId: "rapid",
        }),
      ],
    },
  });
  expect(seeded.status()).toBe(200);
  const inspect = async (): Promise<OutlineSnapshot> =>
    backend.control("inspect", user.id);
  const protocol: unknown[] = [];
  let dropChanges = false;
  let offline: Promise<void> | undefined;
  let snapshots = 0;
  let recoveryHeld = false;
  let recoverySnapshots = 0;
  let deliveredSnapshots = 0;
  let peerEditDelivered = false;
  let releaseSnapshot!: () => void;
  const snapshotGate = new Promise<void>((resolve) => {
    releaseSnapshot = resolve;
  });
  // All frames originate in the real Worker. Only this client's delivery is held.
  await page.routeWebSocket("**/api/sync*", (socket) => {
    const server = socket.connectToServer();
    server.onMessage(async (raw) => {
      const frame = JSON.parse(String(raw));
      protocol.push(frame);
      if (offline) await offline;
      if (
        dropChanges &&
        frame.type === "change" &&
        !frame.ops.every(
          (op: { value?: { id: string } }) => op.value?.id === "sentinel",
        )
      )
        return;
      if (dropChanges && frame.type === "snapshot") {
        recoveryHeld = true;
        recoverySnapshots++;
        await snapshotGate;
      }
      socket.send(raw);
      if (frame.type === "snapshot") snapshots++;
      if (
        frame.type === "change" &&
        frame.ops.some(
          (op: { value?: { text: string } }) =>
            op.value?.text === "Peer sentinel!?",
        )
      )
        peerEditDelivered = true;
      if (dropChanges && frame.type === "snapshot") deliveredSnapshots++;
    });
  });
  try {
    await page.goto(`${origin}/#home`);
    await expect(editor(page, "a")).toHaveText("ABCDEF");
    const peer = await context.newPage();
    await peer.goto(`${origin}/#home`);
    await expect(editor(peer, "a")).toHaveText("ABCDEF");
    await Promise.all([resumeLiveWrites(page), resumeLiveWrites(peer)]);
    dropChanges = true;
    await placeCaret(editor(page, "a"), 3);
    const acknowledgement = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/nodes") &&
        response.request().method() === "POST",
    );
    await page.keyboard.press("Enter");
    expect((await acknowledgement).status()).toBe(200);
    const acknowledgedAt = Date.now();
    const split = (await inspect()).nodes.find((node) => node.text === "DEF")!;
    expect(split.prevSiblingId).toBe("a");
    await expect(editor(peer, "a")).toHaveText("ABC");
    await expect(editor(peer, split.id)).toHaveText("DEF");

    // Cross the actual eight-second deadline, with both echo and recovery held.
    await expect
      .poll(() => Date.now() - acknowledgedAt, { timeout: 12_000 })
      .toBeGreaterThan(9_000);
    console.log("After echo deadline", {
      origin: await editor(page, "a").textContent(),
      stored: (await inspect()).nodes
        .filter((node) => ["a", split.id].includes(node.id))
        .map((node) => node.text),
      recoveryHeld,
    });
    await expect(editor(page, "a")).toHaveText("ABC");
    await expect(editor(page, split.id)).toHaveText("DEF");
    await expect.poll(() => recoveryHeld).toBe(true);

    // The held snapshot predates this next acknowledged split. It must not
    // release this newer overlay just because it is a full snapshot.
    await placeCaret(editor(page, split.id), 1);
    const nextAck = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/nodes") &&
        response.request().method() === "POST",
    );
    await page.keyboard.press("Enter");
    expect((await nextAck).status()).toBe(200);
    const newer = (await inspect()).nodes.find((node) => node.text === "EF")!;
    await expect(editor(page, newer.id)).toHaveText("EF");
    await page.evaluate((id) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector(`li[data-node-id="${id}"]`)) {
          document.documentElement.dataset.lostAcknowledgedSplit = "true";
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, newer.id);
    releaseSnapshot();
    await expect.poll(() => deliveredSnapshots).toBeGreaterThanOrEqual(1);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    // The snapshot covers the first split, not the second. Deliver an unrelated
    // later delta across that hole: its higher sequence must not release the
    // unobserved split. Recovery must fetch the missing state instead.
    await placeCaret(editor(peer, "sentinel"), "end");
    await peer.keyboard.type("!");
    await expect
      .poll(() => recoverySnapshots, { timeout: 12_000 })
      .toBeGreaterThanOrEqual(2);
    await expect(editor(page, split.id)).toHaveText("D");
    await expect(editor(page, newer.id)).toHaveText("EF");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-lost-acknowledged-split",
      "true",
    );
    dropChanges = false;

    // Peer text must replace a stale focused value before the next keystroke.
    await placeCaret(editor(page, split.id), "end");
    await placeCaret(editor(peer, split.id), "end");
    await peer.keyboard.type("-peer");
    await expect(editor(page, split.id)).toHaveText("D-peer");

    // No readiness/focus waits between these native edits. Field generations
    // must not cross either structural boundary or overtake their insert.
    await placeCaret(editor(page, "rapid"), "end");
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    await page.keyboard.type("X");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Y");
    await expect
      .poll(async () => {
        const nodes = (await inspect()).nodes;
        const first = nodes.find((node) => node.prevSiblingId === "rapid");
        const second = nodes.find((node) => node.prevSiblingId === first?.id);
        return [
          nodes.find((node) => node.id === "rapid")?.text,
          first?.text,
          second?.text,
        ];
      })
      .toEqual(["Before **guide** ", "X", "Yafter"]);
    // An ordinary split is undoable once the peer has seen it.
    await placeCaret(editor(page, "a"), 1);
    await page.keyboard.press("Enter");
    await expect(editor(peer, "a")).toHaveText("A");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor(peer, "a")).toHaveText("ABC");
    await expect(editor(page, "a")).toHaveText("ABC");
    const committed = await inspect();
    for (const node of committed.nodes)
      await expect(editor(peer, node.id)).toHaveText(
        node.text.replaceAll("**", ""),
      );
    await page.reload();
    for (const node of committed.nodes)
      await expect(editor(page, node.id)).toHaveText(
        node.text.replaceAll("**", ""),
      );
    expect((await inspect()).nodes).toEqual(committed.nodes);

    // Hold the HTTP acknowledgement, not the echo. TanStack can queue a peer
    // frame behind the persisting split even after the socket delivered it.
    await resumeLiveWrites(page);
    let acknowledge!: () => void;
    const held = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    let posts = 0;
    await page.route("**/api/nodes", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      if (posts !== 1) return route.continue();
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    try {
      await placeCaret(editor(page, "a"), 1);
      await page.keyboard.press("Enter");
      await expect(editor(peer, "a")).toHaveText("A");
      await page.keyboard.press("ControlOrMeta+z");
      await placeCaret(editor(peer, "sentinel"), "end");
      await peer.keyboard.type("?");
      await expect.poll(() => peerEditDelivered).toBe(true);
    } finally {
      acknowledge();
    }
    await expect(
      page.getByText("History cleared", { exact: true }),
    ).toBeVisible();
    await expect(editor(page, "sentinel")).toHaveText("Peer sentinel!?");
    const afterUndo = await inspect();
    const suffix = afterUndo.nodes.find((node) => node.prevSiblingId === "a")!;
    expect(suffix.text).toBe("BC");
    for (const tab of [peer, page]) {
      await expect(editor(tab, "a")).toHaveText("A");
      await expect(editor(tab, suffix.id)).toHaveText("BC");
    }
    await page.reload();
    await expect(editor(page, "sentinel")).toHaveText("Peer sentinel!?");
    await expect(editor(page, suffix.id)).toHaveText("BC");
    expect(posts).toBe(1);
    expect((await inspect()).nodes).toEqual(afterUndo.nodes);
    await writeFile(
      info.outputPath("committed-outline.json"),
      JSON.stringify(afterUndo, null, 2),
    );

    // Lose the first send, then reconnect. Both the text
    // retry and the queued split were planned against the unsplit BC.
    await resumeLiveWrites(page);
    let reconnect!: () => void;
    offline = new Promise<void>((resolve) => {
      reconnect = resolve;
    });
    let attempts = 0;
    await page.route("**/api/nodes", async (route) => {
      if (route.request().method() === "GET") return route.continue();
      if (++attempts === 1) return route.abort("internetdisconnected");
      await offline;
      await route.continue();
    });
    const patch = page.waitForResponse(
      (r) => r.url().endsWith("/api/nodes") && r.request().method() === "PATCH",
    );
    const batch = page.waitForResponse(
      (r) => r.url().endsWith("/api/nodes") && r.request().method() === "POST",
    );
    await placeCaret(editor(page, suffix.id), 1);
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    await expect(editor(page, suffix.id)).toHaveText("Bx");
    await placeCaret(editor(peer, suffix.id), 1);
    await peer.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await inspect()).nodes.find((n) => n.id === suffix.id)?.text,
      )
      .toBe("B");
    const saved = await inspect();
    const tail = saved.nodes.find((n) => n.prevSiblingId === suffix.id)!;
    expect(tail.text).toBe("C");
    reconnect();
    await page.keyboard.press("ControlOrMeta+z");
    expect([(await patch).status(), (await batch).status()]).toEqual([
      409, 409,
    ]);
    await expect(editor(page, tail.id)).toHaveText("C");
    await page.reload();
    await expect(editor(page, suffix.id)).toHaveText("B");
    await expect(editor(page, tail.id)).toHaveText("C");
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith("dotflowy:draft:"))
          .map((key) => localStorage.getItem(key)),
      ),
    ).toContain("BxC");
    expect((await inspect()).nodes).toEqual(saved.nodes);

    // Splitting D-peer only needs to relink EF, not rewrite its text.
    await resumeLiveWrites(page);
    offline = new Promise<void>((resolve) => {
      reconnect = resolve;
    });
    await placeCaret(editor(page, split.id), 1);
    await page.keyboard.press("Enter");
    await expect(editor(page, split.id)).toHaveText("D");
    await placeCaret(editor(peer, newer.id), "end");
    await peer.keyboard.type("!");
    await expect
      .poll(
        async () =>
          (await inspect()).nodes.find((n) => n.id === newer.id)?.text,
      )
      .toBe("EF!");
    reconnect();
    await expect(editor(peer, split.id)).toHaveText("D");
    const merged = (await inspect()).nodes;
    const right = merged.find((n) => n.prevSiblingId === split.id)!;
    expect(right.text).toBe("-peer");
    expect(merged.find((n) => n.id === newer.id)).toMatchObject({
      text: "EF!",
      prevSiblingId: right.id,
    });
    await expect(editor(page, newer.id)).toHaveText("EF!");

    // Miss our echo and a peer edit. A third tab restores our exact text,
    // so the gap snapshot alone cannot identify who last edited the row.
    const third = await context.newPage();
    await third.goto(`${origin}/#home`);
    await expect(editor(third, "a")).toHaveText("A");
    await resumeLiveWrites(third);
    dropChanges = true;
    await placeCaret(editor(page, "a"), "end");
    await page.keyboard.type("b");
    await expect(editor(peer, "a")).toHaveText("Ab");
    await placeCaret(editor(peer, "a"), "end");
    await peer.keyboard.type("c");
    await expect(editor(third, "a")).toHaveText("Abc");
    dropChanges = false;
    const beforeRecovery = snapshots;
    await placeCaret(editor(third, "a"), "end");
    await third.keyboard.press("Backspace");
    await expect.poll(() => snapshots).toBeGreaterThan(beforeRecovery);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(
      page.getByText("History cleared", { exact: true }),
    ).toBeVisible();
    await expect(editor(page, "a")).toHaveText("Ab");

    // Lose the split response after a peer has joined the halves back together.
    let releaseReply!: () => void;
    const joined = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    let splitHeld = false;
    await third.route("**/api/nodes", async (route) => {
      if (route.request().method() !== "POST" || splitHeld)
        return route.continue();
      splitHeld = true;
      await route.fetch();
      await joined;
      await route.abort("failed");
    });
    await placeCaret(editor(third, "a"), 1);
    await third.keyboard.press("Enter");
    try {
      await expect(editor(peer, "a")).toHaveText("A");
      const half = (await inspect()).nodes.find(
        (node) => node.prevSiblingId === "a",
      )!;
      await placeCaret(editor(peer, half.id), 0);
      // Demote the bullet, delete the marker, then join the text.
      for (let i = 0; i < 3; i++) await peer.keyboard.press("Backspace");
      await expect(editor(page, "a")).toHaveText("Ab");
    } finally {
      releaseReply();
    }
    const retry = await third.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/api/nodes"),
    );
    expect(retry.status()).toBe(200);
    await third.reload();
    await expect(editor(third, "a")).toHaveText("Ab");
    expect(
      (await inspect()).nodes.find((node) => node.prevSiblingId === "a")?.id,
    ).toBe(suffix.id);
  } finally {
    releaseSnapshot();
    await writeFile(
      info.outputPath("provenance.json"),
      JSON.stringify(backend.provenance, null, 2),
    );
    await writeFile(
      info.outputPath("protocol.json"),
      JSON.stringify(protocol, null, 2),
    );
  }
});

test("legacy clients read numbered nodes without losing their Kind through writes or undo", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  const email = "numbered-compat@worker-browser.test";
  const password = "disposable-numbered-password";
  const signup = await context.request.post(
    `${origin}/api/auth/sign-up/email`,
    {
      headers: { origin },
      data: { email, name: "Numbered compatibility", password },
    },
  );
  expect(signup.status()).toBe(200);
  const { user } = await signup.json();
  await backend.db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(user.id)
    .run();
  expect(
    (
      await context.request.post(`${origin}/api/auth/sign-in/email`, {
        headers: { origin },
        data: { email, password },
      })
    ).status(),
  ).toBe(200);
  const numbered = createNode({
    id: "numbered",
    text: "First step",
    kind: "numbered",
  });
  const plain = createNode({
    id: "plain",
    text: "Unchanged",
    prevSiblingId: "numbered",
  });
  const headers = { "x-dotflowy-numbered": "true" };
  expect(
    (
      await context.request.post(`${origin}/api/nodes`, {
        headers,
        data: { nodes: [numbered, plain] },
      })
    ).status(),
  ).toBe(200);
  const frames: Array<{
    modern: boolean;
    frame: import("../../src/data/wire-schema").ServerMessage;
  }> = [];
  page.on("websocket", (socket) => {
    if (!socket.url().includes("compat=")) return;
    socket.on("framereceived", ({ payload }) =>
      frames.push({
        modern: socket.url().endsWith("compat=modern"),
        frame: JSON.parse(String(payload)),
      }),
    );
  });
  await page.goto(`${origin}/#home`);
  await expect(editor(page, "numbered")).toHaveText("First step");
  for (const modern of [false, true]) {
    await page.evaluate(
      (modern) =>
        new Promise<void>((resolve) => {
          const socket = new WebSocket(
            `ws://${location.host}/api/sync?compat=${modern ? "modern" : "legacy"}`,
          );
          const hello = modern
            ? { type: "hello", since: null, numbered: true }
            : { type: "hello", since: null };
          socket.onopen = () => socket.send(JSON.stringify(hello));
          socket.onmessage = () => resolve();
        }),
      modern,
    );
  }
  const snapshot = frames.find(
    (entry) => !entry.modern && entry.frame.type === "snapshot",
  )!.frame;
  expect(snapshot.type).toBe("snapshot");
  if (snapshot.type !== "snapshot") throw new Error("missing snapshot");
  expect(
    snapshot.nodes.find((node) => node.id === "numbered")?.kind,
  ).toBeNull();
  expect(snapshot.serverVersion).toBeTruthy();
  expect(snapshot.calendar).toBeDefined();
  const modernSnapshot = frames.find(
    (entry) => entry.modern && entry.frame.type === "snapshot",
  )!.frame;
  expect(
    modernSnapshot.type === "snapshot" &&
      modernSnapshot.nodes.find((node) => node.id === "numbered")?.kind,
  ).toBe("numbered");
  const legacyRead = await (
    await context.request.get(`${origin}/api/nodes`)
  ).json();
  expect(
    legacyRead.find((node: { id: string }) => node.id === "numbered").kind,
  ).toBeNull();
  const edited = await context.request.patch(`${origin}/api/nodes`, {
    data: {
      updates: [{ id: "numbered", changes: { text: "Legacy text edit" } }],
      clientId: "legacy-client",
    },
  });
  expect(edited.status()).toBe(200);
  const { seq } = await edited.json();
  await expect
    .poll(
      () =>
        frames.filter(
          (entry) => entry.frame.type === "change" && entry.frame.seq === seq,
        ).length,
    )
    .toBe(2);
  for (const { modern, frame } of frames.filter(
    (entry) => entry.frame.type === "change" && entry.frame.seq === seq,
  )) {
    if (frame.type !== "change") throw new Error("missing change");
    expect(frame.clientId).toBe("legacy-client");
    const op = frame.ops[0]!;
    expect(op.op !== "delete" && op.value.kind).toBe(
      modern ? "numbered" : null,
    );
  }
  const resume = await page.evaluate(
    (since) =>
      new Promise<import("../../src/data/wire-schema").ServerMessage>(
        (resolve) => {
          const socket = new WebSocket(`ws://${location.host}/api/sync`);
          socket.onopen = () =>
            socket.send(JSON.stringify({ type: "hello", since }));
          socket.onmessage = (event) => {
            socket.close();
            resolve(JSON.parse(event.data));
          };
        },
      ),
    snapshot.seq,
  );
  expect(resume.type).toBe("resume");
  if (resume.type !== "resume") throw new Error("missing resume");
  expect(resume.seq).toBe(seq);
  expect(resume.changes[0]?.clientId).toBe("legacy-client");
  expect(
    resume.changes[0]?.ops[0]?.op !== "delete" &&
      resume.changes[0]?.ops[0]?.value.kind,
  ).toBeNull();
  const inspect = async (): Promise<OutlineSnapshot> =>
    backend.control("inspect", user.id);
  const baseline = (await inspect()).nodes;
  // A stale paragraph undo and a delete/undo cycle must not erase numbered Kind.
  for (const body of [
    {
      ops: [
        { op: "update", value: { ...plain, text: "Must roll back" } },
        { op: "update", value: { ...numbered, kind: "paragraph" } },
      ],
      expectedSeq: seq,
    },
    { nodes: [{ ...numbered, kind: null }] },
    {
      ops: [
        { op: "delete", key: "numbered" },
        { op: "update", value: { ...plain, prevSiblingId: null } },
      ],
    },
  ]) {
    const response = await context.request.post(`${origin}/api/nodes`, {
      data: body,
    });
    expect(response.status()).toBe(409);
    expect((await response.json()).error).toBe("client_upgrade_required");
    expect((await inspect()).nodes).toEqual(baseline);
  }
  for (const changes of [
    { kind: null, isTask: true },
    { kind: "paragraph", text: "Must not be coupled" },
  ]) {
    const response = await context.request.patch(`${origin}/api/nodes`, {
      data: {
        updates: [
          { id: "plain", changes: { text: "Must roll back" } },
          { id: "numbered", changes },
        ],
      },
    });
    expect(response.status()).toBe(409);
    expect((await inspect()).nodes).toEqual(baseline);
  }
  expect(
    (
      await context.request.delete(`${origin}/api/nodes`, {
        data: { ids: ["plain", "numbered"] },
      })
    ).status(),
  ).toBe(409);
  expect((await inspect()).nodes).toEqual(baseline);
  expect(
    (
      await context.request.patch(`${origin}/api/nodes`, {
        headers,
        data: {
          updates: [{ id: "numbered", changes: { kind: null, isTask: true } }],
        },
      })
    ).status(),
  ).toBe(200);
  const converted = (await inspect()).nodes.find(
    (node) => node.id === "numbered",
  );
  expect(converted?.kind).toBeNull();
  expect(converted?.isTask).toBe(true);
  expect(converted?.text).toBe("Legacy text edit");
});

test("a share survives sign-in, saves only on Add to Today, and a cross-site post or link never saves", async ({
  page,
  context,
}) => {
  const { origin } = backend;
  const email = "share-target@worker-browser.test";
  const password = "disposable-share-password";
  const signup = await context.request.post(
    `${origin}/api/auth/sign-up/email`,
    { headers: { origin }, data: { email, name: "Share target", password } },
  );
  expect(signup.status()).toBe(200);
  const { user } = await signup.json();
  await backend.db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(user.id)
    .run();
  const inspect = async (): Promise<OutlineSnapshot> =>
    backend.control("inspect", user.id);

  // Signed out: the share sheet's POST, as a top-level form submission from
  // this origin (what Chrome 156+ reports for a share launch).
  await page.goto(`${origin}/terms`);
  await page.evaluate(() => {
    const form = document.createElement("form");
    form.method = "POST";
    form.action = "/share";
    form.enctype = "multipart/form-data";
    for (const [name, value] of [
      ["title", "Shared page"],
      ["text", "- [ ] follow up on the shared page\n  - with a note"],
    ] as const) {
      const input = document.createElement("textarea");
      input.name = name;
      input.value = value;
      form.append(input);
    }
    document.body.append(form);
    form.submit();
  });
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
  // The shared text left the address bar before the sign-in screen rendered.
  expect(new URL(page.url()).hash).toBe("");
  expect(new URL(page.url()).pathname).toBe("/share");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  const preview = page.getByRole("figure", { name: "Shared content" });
  await expect(preview).toContainText("follow up on the shared page");
  await expect(
    page.getByRole("button", { name: "Add to Today" }),
  ).toBeVisible();
  // Loading the page, signed in, saved nothing.
  expect((await inspect()).nodes).toEqual([]);
  await page.getByRole("button", { name: "Add to Today" }).click();
  await expect(page.getByRole("status")).toHaveText("Added to Today.");
  const saved = await inspect();
  const task = saved.nodes.find(
    (node) => node.text === "follow up on the shared page",
  );
  expect(task?.isTask).toBe(true);
  expect(
    saved.nodes.filter((node) => node.parentId === task!.id),
  ).toMatchObject([{ text: "with a note" }]);
  await page.getByRole("button", { name: "Open Today" }).click();
  await expect(
    page.locator(`li[data-node-id="${task!.id}"] .node-text`),
  ).toHaveText("follow up on the shared page");
  const after = saved.nodes.length;

  // Signed in, another site posts a form to /share: refused before the page.
  const hostile = await context.newPage();
  await hostile.goto("about:blank");
  await hostile.setContent(
    `<form method="POST" action="${origin}/share" enctype="multipart/form-data"><textarea name="text">planted</textarea></form>`,
  );
  await hostile.evaluate(() => document.forms[0]!.submit());
  await expect(hostile.getByText("ignored it")).toBeVisible();
  await expect(
    hostile.getByRole("button", { name: "Add to Today" }),
  ).toHaveCount(0);
  // A plain link can carry text in the fragment; it still waits for a tap.
  await hostile.goto("about:blank");
  await hostile.goto(`${origin}/share#text=planted%20by%20a%20link`);
  await expect(
    hostile.getByRole("figure", { name: "Shared content" }),
  ).toHaveText("planted by a link");
  expect((await inspect()).nodes).toHaveLength(after);
});

test("MCP sign-in requires consent and Settings revokes the issued grant", async ({
  page,
  context,
}, info) => {
  const { origin } = backend;
  const email = "oauth@worker-browser.test";
  const password = "disposable-browser-password";
  const signup = await context.request.post(
    `${origin}/api/auth/sign-up/email`,
    {
      headers: { origin },
      data: { email, name: "OAuth review", password },
    },
  );
  expect(signup.status()).toBe(200);
  const { user } = await signup.json();
  await backend.db
    .prepare('UPDATE "user" SET emailVerified=1 WHERE id=?')
    .bind(user.id)
    .run();
  const registered = await context.request.post(
    `${origin}/api/auth/mcp/register`,
    {
      data: {
        client_name: "Local review client",
        redirect_uris: [`${origin}/privacy`],
        token_endpoint_auth_method: "none",
      },
    },
  );
  expect(registered.status()).toBe(201);
  const { client_id } = await registered.json();
  const verifier = "disposable-browser-verifier-012345678901234567890123456789";
  const query = new URLSearchParams({
    client_id,
    response_type: "code",
    redirect_uri: `${origin}/privacy`,
    scope: "openid offline_access",
    state: "browser-review",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${origin}/mcp`,
  });
  const authorizeUrl = `${origin}/api/auth/mcp/authorize?${query}`;
  await page.goto(authorizeUrl);
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Connect to Dotflowy" }),
  ).toBeVisible();
  await expect(
    page.getByText("Local review client", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(new URL(origin).host, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Keep access through refresh tokens when you are away."),
  ).toBeVisible();
  await expect(
    page.getByText("Send feedback when you ask and view what you’ve sent."),
  ).toBeVisible();
  await expect(page.getByText("This admin connection")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("consent.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "Allow access" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("consent-narrow.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Deny", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/privacy");
  expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");
  expect(new URL(page.url()).searchParams.get("state")).toBe("browser-review");
  await page.goto(authorizeUrl);
  await expect(
    page.getByRole("button", { name: "Allow access" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Allow access" }).click();
  await page.waitForURL((url) => url.pathname === "/privacy");
  const code = new URL(page.url()).searchParams.get("code");
  expect(code).toBeTruthy();
  const granted = await context.request.post(`${origin}/api/auth/mcp/token`, {
    headers: { origin },
    form: {
      client_id,
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: `${origin}/privacy`,
      code_verifier: verifier,
    },
  });
  expect(granted.status()).toBe(200);
  const { access_token, refresh_token } = await granted.json();
  await page.goto(`${origin}/settings#authorized-apps`);
  const connections = page.locator("#authorized-apps");
  await expect(
    connections.getByText("Local review client", { exact: true }),
  ).toBeVisible();
  await connections.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("authorized-apps.png") });
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Revoke access for Local review client" })
    .click();
  await expect(
    connections.getByRole("button", {
      name: "Revoke access for Local review client",
    }),
  ).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("revoked.png") });
  expect(
    (
      await context.request.post(`${origin}/mcp`, {
        headers: { authorization: `Bearer ${access_token}` },
        data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await context.request.post(`${origin}/api/auth/mcp/token`, {
        headers: { origin },
        form: { client_id, grant_type: "refresh_token", refresh_token },
      })
    ).status(),
  ).toBe(401);
  await page.goto(`${origin}/mcp-consent?consent_code=expired`);
  await expect(page.getByRole("alert")).toContainText("expired");
  await expect(page.getByRole("button", { name: "Allow access" })).toHaveCount(
    0,
  );
  await page.screenshot({ path: info.outputPath("consent-expired.png") });
  const keyNotice = "This admin key can also read the feedback inbox";
  const openKeys = async () => {
    await page.goto(`${origin}/settings#capture-keys`);
    await page
      .getByRole("button", { name: "Manage API keys", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "API keys" })).toBeVisible();
  };
  await openKeys();
  await page
    .getByRole("button", { name: "Read and write", exact: true })
    .click();
  await expect(page.getByText(keyNotice)).toHaveCount(0);
  await expect(page.getByText(/send feedback when you ask/)).toBeVisible();
  await page.screenshot({
    path: info.outputPath("keys-ordinary-write.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Read-only", exact: true }).click();
  await expect(page.getByText(keyNotice)).toHaveCount(0);
  await expect(page.getByText(/View feedback you've sent/)).toBeVisible();
  await page.screenshot({
    path: info.outputPath("keys-ordinary-read.png"),
    animations: "disabled",
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  // Only the test-owned account changes role, using the same legacy policy
  // exercised by production. No response mocking or browser-side admin flag.
  await backend.db
    .prepare('UPDATE "user" SET email = ? WHERE id = ?')
    .bind("feedback-admin@worker-browser.test", user.id)
    .run();
  await page.goto(authorizeUrl);
  await expect(
    page.getByText(
      "This admin connection can also read the feedback inbox, mark reports complete, and reopen them.",
    ),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("consent-admin.png") });
  const created = await context.request.post(`${origin}/api/keys`, {
    headers: { origin },
    data: { name: "Admin review key", permission: "read", expiry: "30d" },
  });
  expect(created.status()).toBe(201);
  await openKeys();
  await expect(page.getByText(keyNotice)).toHaveCount(0);
  await page.getByRole("button", { name: "Read-only", exact: true }).click();
  await expect(page.getByText(keyNotice)).toHaveText(`${keyNotice}.`);
  await page.screenshot({
    path: info.outputPath("keys-admin-read.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Read and write", exact: true })
    .click();
  await expect(page.getByText(keyNotice)).toContainText(
    "mark reports complete, and reopen them",
  );
  await page.screenshot({
    path: info.outputPath("keys-admin-write.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Capture only", exact: true }).click();
  await expect(page.getByText(keyNotice)).toHaveCount(0);
  await page
    .getByRole("button", { name: "Rotate Admin review key", exact: true })
    .click();
  await expect(page.getByText(keyNotice)).toBeVisible();
  await page.screenshot({
    path: info.outputPath("keys-admin-rotate.png"),
    animations: "disabled",
  });
  await page.goto(`${origin}/privacy`);
  const feedbackPolicy = page.locator("p").filter({
    has: page.getByText("Feedback.", { exact: true }),
  });
  await expect(feedbackPolicy).toContainText(
    "Other users cannot access your reports.",
  );
  await feedbackPolicy.screenshot({
    path: info.outputPath("feedback-privacy.png"),
  });
});
