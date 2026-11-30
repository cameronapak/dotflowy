import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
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
  let recoveryHeld = false;
  let recoverySnapshots = 0;
  let deliveredSnapshots = 0;
  let releaseSnapshot!: () => void;
  const snapshotGate = new Promise<void>((resolve) => {
    releaseSnapshot = resolve;
  });
  // All frames originate in the real Worker. Only this client's delivery is held.
  await page.routeWebSocket("**/api/sync", (socket) => {
    const server = socket.connectToServer();
    server.onMessage(async (raw) => {
      const frame = JSON.parse(String(raw));
      protocol.push(frame);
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
      if (dropChanges && frame.type === "snapshot") deliveredSnapshots++;
    });
  });
  try {
    await page.goto(origin);
    await expect(editor(page, "a")).toHaveText("ABCDEF");
    const peer = await context.newPage();
    await peer.goto(origin);
    await expect(editor(peer, "a")).toHaveText("ABCDEF");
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

    // A later peer update must become visible: an overlay retained forever is wrong too.
    await placeCaret(editor(peer, split.id), "end");
    await peer.keyboard.type("-peer");
    await editor(page, "rapid").click();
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
    await writeFile(
      info.outputPath("committed-outline.json"),
      JSON.stringify(committed, null, 2),
    );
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
  await page.goto(origin);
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
  await expect(page.getByPlaceholder("Email")).toBeVisible();
  // The shared text left the address bar before the sign-in screen rendered.
  expect(new URL(page.url()).hash).toBe("");
  expect(new URL(page.url()).pathname).toBe("/share");
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(password);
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
  await expect(page.getByPlaceholder("Email")).toBeVisible();
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(password);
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
    page.getByText("Send feedback when you ask and view what you've sent."),
  ).toBeVisible();
  await expect(
    page.getByText("This admin connection can also read the feedback inbox."),
  ).toHaveCount(0);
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
    .getByRole("button", { name: "Revoke Local review client" })
    .click();
  await expect(
    connections.getByRole("button", { name: "Revoke Local review client" }),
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
  const keyNotice = "This admin key can also read the feedback inbox.";
  const openKeys = async () => {
    await page.goto(`${origin}/settings#capture-keys`);
    await page.getByRole("button", { name: "Manage", exact: true }).click();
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
    page.getByText("This admin connection can also read the feedback inbox."),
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
  await expect(page.getByText(keyNotice)).toBeVisible();
  await page.screenshot({
    path: info.outputPath("keys-admin-read.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Read and write", exact: true })
    .click();
  await expect(page.getByText(keyNotice)).toBeVisible();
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
