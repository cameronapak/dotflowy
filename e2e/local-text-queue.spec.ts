import type { AddressInfo } from "node:net";

import { expect, test, type Route } from "@playwright/test";
import { build } from "esbuild";
import { once } from "node:events";
import { createServer } from "node:http";

declare const harness: typeof import("./local-text-harness");

let script: string;
const html = '<!doctype html><script src="/harness.js"></script>';
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["e2e/local-text-harness.ts"],
    globalName: "harness",
    define: { "import.meta.env": JSON.stringify({ DEV: true }) },
    footer: { js: "globalThis.harness = harness;" },
    bundle: true,
    write: false,
  });
  const [file] = bundle.outputFiles;
  if (!file) throw new Error("missing browser harness");
  script = file.text;
});

test.beforeEach(async ({ context }) => {
  await context.route("**/queue-test", (route) =>
    route.fulfill({ contentType: "text/html", body: html }),
  );
  await context.route("**/harness.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: script }),
  );
});

const root = {
  id: "root",
  text: "Projects",
  parentId: null,
  prevSiblingId: null,
  isTask: false,
  completed: false,
  collapsed: false,
  bookmarkedAt: null,
  locked: false,
  mirrorOf: null,
  createdAt: 1,
  updatedAt: 2,
  origin: null,
  kind: null,
};
const child = {
  ...root,
  id: "n",
  text: "start",
  parentId: "root",
  isTask: true,
};
const snapshot = {
  timeline: "00000000-0000-4000-8000-000000000017",
  seq: 17,
  nodes: [
    root,
    child,
    {
      ...child,
      id: "sibling",
      prevSiblingId: "n",
      text: "next",
      completed: true,
    },
  ],
};

function withText(seq: number, text: string) {
  return {
    ...snapshot,
    seq,
    nodes: snapshot.nodes.map((node) =>
      node.id === "n" ? { ...node, text } : node,
    ),
  };
}

test("a cold tab reopens nested rows and pending text with the server gone", async ({
  context,
  page,
  browserName,
}) => {
  // Serve the static shell on a disposable origin. No init script, route
  // fulfillment or server remains when the second document starts offline.
  await context.unrouteAll();
  let current = snapshot;
  const server = createServer((req, res) => {
    if (req.url === "/")
      return res.writeHead(200, { "Content-Type": "text/html" }).end(html);
    if (req.url === "/harness.js")
      return res
        .writeHead(200, { "Content-Type": "text/javascript" })
        .end(script);
    if (req.url === "/sw.js")
      return res.writeHead(200, { "Content-Type": "text/javascript" }).end(`
      self.oninstall = event => event.waitUntil(caches.open('shell').then(cache => cache.addAll(['/', '/harness.js'])));
      self.onfetch = event => {
        if (['/', '/harness.js'].includes(new URL(event.request.url).pathname))
          event.respondWith(caches.match(event.request));
      };`);
    if (
      req.url === "/api/nodes" &&
      req.headers["x-dotflowy-account"] === "session-user"
    ) {
      if (req.method === "PATCH")
        current = {
          ...snapshot,
          seq: 18,
          nodes: [
            { ...root, text: "Active", updatedAt: 3 },
            ...snapshot.nodes.slice(1),
          ],
        };
      return res
        .writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify(req.method === "PATCH" ? { seq: 18 } : current));
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // SAFETY: the listening TCP server has a bound port, not a pipe name.
  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    await page.goto(url);
    const saved = await page.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const q = harness.queue();
      const { timeline, seq } = await q.sync("enable");
      await q.append("Projects", "Active", timeline, seq, "root");
      return q.deliver();
    });
    expect(saved).toEqual({ status: "acked", seq: 18 });
  } finally {
    server.close();
    await once(server, "close");
  }
  // Playwright WebKit's offline switch blocks navigation before the service
  // worker can answer. The origin itself is down in every engine.
  if (browserName !== "webkit") await context.setOffline(true);
  const edit = await page.evaluate(async () => {
    const q = harness.queue();
    const pending = await q.append("start", "offline", undefined, 18);
    await q.append("start", "draft", undefined, 18);
    return pending;
  });
  await page.close();
  const cold = await context.newPage();
  await cold.goto(url);
  expect(
    await cold.evaluate(() =>
      fetch("/api/nodes").then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false);
  expect(await cold.evaluate(() => harness.queue().reopen())).toEqual({
    ...snapshot,
    pendingText: {},
    seq: 18,
    nodes: [
      { ...root, text: "Active", updatedAt: 3 },
      { ...child, text: "offline", updatedAt: edit.updatedAt },
      snapshot.nodes[2],
    ],
  });
  expect(await cold.evaluate(() => harness.queue("other").reopen())).toBeNull();
  await cold.evaluate(async () =>
    (await harness.queue().reviewCleanup("signOut")).confirm(),
  );
  await cold.reload();
  expect(await cold.evaluate(() => harness.queue().reopen())).toBeNull();
});

test("a new bullet keeps its placement and typing across a lost reply", async ({
  context,
  page,
}) => {
  await page.goto("/queue-test");
  const requests: unknown[] = [];
  const created = {
    ...root,
    id: "new",
    parentId: "root",
    prevSiblingId: "sibling",
    text: "Bring film",
  };
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        json: requests.length
          ? { ...snapshot, seq: 19, nodes: [...snapshot.nodes, created] }
          : snapshot,
      });
    }
    requests.push(route.request().postDataJSON());
    return requests.length === 2
      ? route.fulfill({ json: { seq: 18 } })
      : route.fulfill({ status: 200, body: "truncated" });
  });
  await page.evaluate(async () => {
    const q = harness.queue();
    await q.sync("enable");
    await q.append("", "", undefined, 17, "new", {
      kind: "create",
      nodeId: "new",
      parentId: null,
      text: "",
    });
    await q.append("", "Bring film", undefined, 17, "new");
    // The move was planned from the empty row, before typing was published.
    await q.append("", "", undefined, 17, "new", {
      kind: "move",
      nodeId: "new",
      fromParentId: null,
      parentId: "root",
    });
  });
  expect(await page.evaluate(() => harness.queue().deliver())).toBe("unknown");
  await page.reload();
  const q = await page.evaluateHandle(() => harness.queue());
  const rows = await q.evaluate((q) => q.list());
  expect(rows).toMatchObject([{ text: "Bring film" }]);
  expect(
    await q.evaluate(async (q) => (await q.reopen())?.nodes.at(-1)),
  ).toMatchObject({
    id: "new",
    parentId: "root",
    prevSiblingId: "sibling",
    text: "Bring film",
  });
  const peer = await context.newPage();
  await peer.goto("/queue-test");
  const offline = await peer.evaluateHandle(() => harness.queue());
  expect(await offline.evaluate(async (q) => (await q.reopen())?.seq)).toBe(17);
  expect(await q.evaluate((q) => q.deliver())).toEqual({
    status: "acked",
    seq: 18,
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]).toMatchObject({
    storedAction: { kind: "create", text: "Bring film" },
  });
  expect(await q.evaluate((q) => q.list())).toEqual([]);

  // Another tab still sees the optimistic creation, but hasn't applied its
  // socket echo. Neither the covering GET nor removing the trusted snapshot
  // should erase its proof that this tab created the bullet.
  await q.evaluate((q) => q.forgetCopy());
  expect(await q.evaluate((q) => q.reopen())).toBeNull();
  await offline.evaluate((q) =>
    q.append("Bring film", "Bring lens", undefined, 17, "new"),
  );
  expect(await q.evaluate((q) => q.deliver())).toBe("unknown");
  expect(requests[2]).toMatchObject({
    storedText: { id: "new", changes: { text: "Bring lens" } },
    receipt: {
      since: 17,
      creates: [{ nodeId: "new", receiptId: rows[0]?.receipt.id }],
    },
  });
  const echoed = await q.evaluate((q) =>
    q.append("Bring lens", "Bring camera", undefined, 18, "new"),
  );
  expect(echoed.receipt).toEqual({ id: expect.any(String), since: 18 });
  const restored = {
    ...snapshot,
    timeline: crypto.randomUUID(),
    nodes: [...snapshot.nodes, created],
  };
  await page.route("**/api/nodes", (route) =>
    route.fulfill({ json: restored }),
  );
  const fresh = await q.evaluate(async (q) => {
    const { timeline, seq } = await q.sync();
    return q.append("Bring film", "Another film", timeline, seq, "new");
  });
  expect(fresh.receipt).toEqual({ id: expect.any(String), since: 17 });
});

test("a socket echo ahead of the creation reply only satisfies later bases", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const q = await page.evaluateHandle(() => harness.queue());
  const trip = await q.evaluate((q) =>
    q.append("", "Trip", undefined, 17, "trip", {
      kind: "create",
      nodeId: "trip",
      parentId: null,
      text: "Trip",
    }),
  );
  const added = { ...root, id: "trip", text: "Trip", prevSiblingId: "root" };
  const sent: unknown[] = [];
  await page.route("**/api/nodes", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: { ...snapshot, seq: 19, nodes: [...snapshot.nodes, added] },
      });
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) {
      // The collection reached the insertion at 18 and an unrelated echo at
      // 19. Neither has been fetched into the device copy yet.
      await q.evaluate(async (q) => {
        await q.append("Trip", "Weekend", undefined, 18, "trip");
        for (const [id, since] of [
          ["bag", 19],
          ["lens", 17],
        ] as const) {
          await q.append("", id, undefined, since, id, {
            kind: "create",
            nodeId: id,
            parentId: "trip",
            text: id,
          });
        }
      });
      return route.fulfill({ json: { seq: 18 } });
    }
    return route.fulfill({ body: "lost" });
  });
  expect(await q.evaluate((q) => q.deliver())).toEqual({
    status: "acked",
    seq: 18,
  });
  await page.reload();
  const rows = await page.evaluate(() => harness.queue().list());
  expect(rows.map((row) => row.receipt)).toEqual([
    { id: expect.any(String), since: 18 },
    { id: expect.any(String), since: 19 },
    {
      id: expect.any(String),
      since: 17,
      creates: [{ nodeId: "trip", receiptId: trip.receipt.id }],
    },
  ]);
  expect(await page.evaluate(() => harness.queue().deliver())).toBe("unknown");
  expect(await page.evaluate(() => harness.queue().deliver())).toBe("unknown");
  expect(sent[1]).toMatchObject({ receipt: rows[0]?.receipt });
  expect(sent[2]).toEqual(sent[1]);
});

test("a second tab cannot apply a discarded creation when capacity returns", async ({
  context,
  page,
}) => {
  const peer = await context.newPage();
  await Promise.all([page.goto("/queue-test"), peer.goto("/queue-test")]);
  const edit = await page.evaluate(() =>
    harness.queue().append("", "Trip", undefined, 17, "trip", {
      kind: "create",
      nodeId: "trip",
      parentId: null,
      text: "Trip",
    }),
  );
  const posts: Route[] = [];
  await context.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { ...snapshot, seq: 18 } });
    posts.push(route);
  });
  const first = page.evaluate(() => harness.queue().deliver());
  await expect.poll(() => posts.length).toBe(1);
  const second = peer.evaluate(() => harness.queue().deliver());
  // Wait until the second sender either queues for the lock or hits the wire.
  await expect
    .poll(
      async () =>
        posts.length === 2 ||
        peer.evaluate(
          async () => (await navigator.locks.query()).pending?.length === 1,
        ),
    )
    .toBe(true);
  await posts[0]?.fulfill({
    status: 403,
    json: { error: "node_limit", limit: 3 },
  });
  expect(await first).toEqual({ status: "draft" });
  await page.evaluate(
    (id) => harness.queue().releaseDraft(id),
    edit.receipt.id,
  );
  // Capacity becomes available. An already dispatched second POST would win.
  await posts[1]?.fulfill({ json: { seq: 18 } });
  expect(await second).toEqual({ status: "empty" });
  expect(posts).toHaveLength(1);
  expect(await peer.evaluate(() => harness.queue().list())).toEqual([]);
});

test("interrupting lock wait and in-flight delivery leaves a retry for another tab", async ({
  context,
  page,
}) => {
  const peer = await context.newPage();
  await Promise.all([page.goto("/queue-test"), peer.goto("/queue-test")]);
  const saved = await page.evaluate(() =>
    harness.queue().append("start", "typed"),
  );
  const sent: unknown[] = [];
  await context.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: withText(18, "typed") });
    sent.push(route.request().postDataJSON());
    if (sent.length > 1) return route.fulfill({ json: { seq: 18 } });
  });
  const start = () => {
    const controller = new AbortController();
    const result = harness
      .queue()
      .deliver(controller.signal)
      .catch(() => "interrupted");
    return {
      interrupt: () => {
        controller.abort();
        return result;
      },
    };
  };
  const sender = await page.evaluateHandle(start);
  await expect.poll(() => sent.length).toBe(1);
  const waiter = await peer.evaluateHandle(start);
  const waiting = () =>
    peer.evaluate(async () => (await navigator.locks.query()).pending?.length);
  await expect.poll(waiting).toBe(1);
  expect(await waiter.evaluate((w) => w.interrupt())).toBe("interrupted");
  await expect.poll(waiting).toBe(0);
  expect(await sender.evaluate((s) => s.interrupt())).toBe("interrupted");
  expect(await peer.evaluate(() => harness.queue().list())).toEqual([saved]);
  expect(await peer.evaluate(() => harness.queue().deliver())).toEqual({
    status: "acked",
    seq: 18,
  });
  expect(sent).toEqual([sent[0], sent[0]]);
});

test("offline descendants follow their exact creation and survive a refused branch", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const rows = await page.evaluate(async () => {
    const q = harness.queue();
    const add = (nodeId: string, parentId: string) =>
      q.append("", nodeId, undefined, 17, nodeId, {
        kind: "create",
        nodeId,
        parentId,
        text: nodeId,
      });
    await add("trip", "root");
    await add("bag", "root");
    await q.append("bag", "bag", undefined, 17, "bag", {
      kind: "move",
      nodeId: "bag",
      fromParentId: "root",
      parentId: "trip",
    });
    await q.append("bag", "Camera bag", undefined, 17, "bag");
    await add("lens", "bag");
    await q.append("trip", "Weekend", undefined, 17, "trip");
    await q.append("start", "Independent");
    return q.list();
  });
  const [trip, bag] = rows;
  if (!trip || !bag) throw new Error("missing creations");
  const parent = [{ nodeId: "trip", receiptId: trip.receipt.id }];
  expect(bag).toMatchObject({
    action: { kind: "create", parentId: "trip", text: "Camera bag" },
    receipt: { since: 17, creates: parent },
  });
  expect(rows[2]?.receipt).toMatchObject({
    creates: [{ nodeId: "bag", receiptId: bag.receipt.id }],
  });
  expect(rows[3]?.receipt).toMatchObject({ creates: parent });
  await page.reload();
  const sent: unknown[] = [];
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: withText(18, "Independent") });
    sent.push(route.request().postDataJSON());
    return sent.length === 1
      ? route.fulfill({ status: 409 })
      : route.fulfill({ json: { seq: 18 } });
  });
  const q = await page.evaluateHandle(() => harness.queue());
  expect(await q.evaluate((q) => q.deliver())).toEqual({ status: "draft" });
  expect(await q.evaluate((q) => q.deliver())).toEqual({
    status: "acked",
    seq: 18,
  });
  expect(sent[1]).toMatchObject({ storedText: { id: "n" } });
  expect(await q.evaluate((q) => q.list())).toEqual(
    rows.slice(0, 4).map((row) => ({ ...row, state: "draft" })),
  );
});

test("a refused split preserves the original cut and later edits on both sides", async ({
  page,
}) => {
  await page.goto("/queue-test");
  await page.route("**/api/nodes", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: snapshot })
      : route.fulfill({ status: 409 }),
  );
  const rows = await page.evaluate(async () => {
    const q = harness.queue();
    await q.sync("enable");
    await q.append("ects", "ects", undefined, 17, "right", {
      kind: "split",
      sourceId: "root",
      nodeId: "right",
      parentId: null,
      followerId: null,
      leftText: "Proj",
      text: "ects",
    });
    await q.append("ects", "ects A", undefined, 17, "right");
    await q.append("Proj", "Project B", undefined, 17, "root");
    return q.list();
  });
  expect(rows.map((row) => row.text)).toEqual(["ects", "ects A", "Project B"]);
  expect(rows[1]?.receipt.creates).toEqual([
    { nodeId: "right", receiptId: rows[0]?.receipt.id },
  ]);
  await page.reload();
  const q = await page.evaluateHandle(() => harness.queue());
  expect(await q.evaluate(async (q) => (await q.reopen())?.nodes)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "root", text: "Project B" }),
      expect.objectContaining({
        id: "right",
        prevSiblingId: "root",
        text: "ects A",
      }),
    ]),
  );
  // The IDs survive, but a peer rename breaks the split's precondition.
  const renamed = { ...root, text: "Renamed" };
  await page.route(
    "**/api/nodes",
    (route) =>
      route.fulfill({
        json: {
          timeline: snapshot.timeline,
          seq: 18,
          changes: [{ seq: 18, ops: [{ op: "update", value: renamed }] }],
        },
      }),
    { times: 1 },
  );
  await q.evaluate((q) => q.sync());
  const reopened = await q.evaluate((q) => q.reopen());
  const nodes = [renamed, ...snapshot.nodes.slice(1)];
  expect(reopened?.nodes).toEqual(nodes);
  expect(Object.values(reopened?.pendingText ?? {})).toEqual([
    "Proj\nects",
    "ects A",
    "Project B",
  ]);
  expect(await q.evaluate((q) => q.deliver())).toEqual({ status: "draft" });
  expect(await q.evaluate((q) => q.list())).toEqual(
    rows.map((row) => ({ ...row, visibleThrough: 18, state: "draft" })),
  );
  expect(await q.evaluate((q) => q.reopen())).toEqual({
    ...snapshot,
    seq: 18,
    nodes,
    pendingText: {},
  });
});

test("an interrupted refresh keeps pending children only on the proven parent", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const q = await page.evaluateHandle(() => harness.queue());
  const reply = (response: Parameters<Route["fulfill"]>[0]) =>
    page.route("**/api/nodes", (route) => route.fulfill(response), {
      times: 1,
    });
  await reply({ json: snapshot });
  await q.evaluate((q) => q.sync("enable"));
  const parent = await q.evaluate(async (q) => {
    const parent = await q.append("", "Trip", undefined, 17, "trip", {
      kind: "create",
      nodeId: "trip",
      parentId: null,
      text: "Trip",
    });
    await q.append("", "Camera", undefined, 17, "camera", {
      kind: "create",
      nodeId: "camera",
      parentId: "trip",
      text: "Camera",
    });
    return parent;
  });
  const added = { ...root, id: "trip", text: "Trip", prevSiblingId: "root" };
  const insert = { op: "insert", value: added };
  await reply({
    json: {
      timeline: snapshot.timeline,
      seq: 19,
      changes: [
        { seq: 18, createdBy: parent.receipt.id, ops: [insert] },
        { seq: 19, ops: [{ op: "update", value: child }] },
      ],
    },
  });
  await q.evaluate((q) => q.sync());
  await page.reload();
  const cold = await page.evaluateHandle(() => harness.queue());
  expect(
    await cold.evaluate(async (q) => (await q.reopen())?.nodes.at(-1)),
  ).toMatchObject({
    text: "Camera",
    parentId: "trip",
  });
  // The insertion is at 18, not the end of the refresh at 19.
  const continuation = await cold.evaluate((q) =>
    q.append("Trip", "Weekend", undefined, 18, "trip"),
  );
  expect(continuation.receipt).toEqual({ id: expect.any(String), since: 18 });
  await reply({
    json: {
      timeline: snapshot.timeline,
      seq: 21,
      changes: [
        { seq: 20, ops: [{ op: "delete", key: "trip" }] },
        { seq: 21, ops: [insert] },
      ],
    },
  });
  await cold.evaluate((q) => q.sync());
  const reopened = await cold.evaluate((q) => q.reopen());
  expect(reopened?.nodes).toEqual([...snapshot.nodes, added]);
  expect(Object.values(reopened?.pendingText ?? {})).toEqual([
    "Trip",
    "Camera",
    "Weekend",
  ]);
  expect(
    await cold.evaluate(async (q) => (await q.list())[1]?.receipt),
  ).toMatchObject({
    since: 17,
    creates: [{ nodeId: "trip", receiptId: parent.receipt.id }],
  });
  // The original creation committed, but a restore beats the covering GET.
  // Keep the whole branch for review, even when the new seq is lower.
  const restored = { ...snapshot, timeline: crypto.randomUUID() };
  await reply({ json: restored });
  await reply({ json: { seq: 18 } });
  expect(await cold.evaluate((q) => q.deliver())).toEqual({ status: "draft" });
  await page.reload();
  expect(await page.evaluate(() => harness.queue().list())).toMatchObject([
    { text: "Trip", state: "draft" },
    { text: "Camera", state: "draft" },
    { text: "Weekend", state: "draft" },
  ]);
  expect(await page.evaluate(() => harness.queue().reopen())).toEqual({
    ...restored,
    pendingText: {},
  });
});

test("a device reopens a continuous gap and rejects partial or foreign changes", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const q = await page.evaluateHandle(() => harness.queue());
  const updated = { ...child, text: "peer" };
  const added = { ...child, id: "another", prevSiblingId: "n" };
  const changes = [
    { seq: 18, ops: [{ op: "update", value: updated }] },
    {
      seq: 19,
      ops: [
        { op: "delete", key: "sibling" },
        { op: "insert", value: added },
      ],
    },
  ];
  const gap = { timeline: snapshot.timeline, seq: 19, changes };
  let response: typeof snapshot | typeof gap = snapshot;
  let headers: Record<string, string> = {};
  await page.route("**/api/nodes", (route) => {
    headers = route.request().headers();
    return route.fulfill({ json: response });
  });
  await q.evaluate((q) => q.sync("enable"));
  for (response of [
    { ...gap, changes: changes.slice(1) },
    { ...gap, timeline: "00000000-0000-4000-8000-000000000099" },
  ]) {
    expect(await q.evaluate((q) => q.sync().catch((e) => e.reason))).toBe(
      "staleSnapshot",
    );
    expect(await q.evaluate((q) => q.reopen())).toEqual({
      ...snapshot,
      pendingText: {},
    });
  }
  response = gap;
  await q.evaluate((q) => q.sync());
  expect(headers["x-dotflowy-since"]).toBe("17");
  expect(headers["x-dotflowy-timeline"]).toBe(snapshot.timeline);
  await page.reload();
  const cold = await page.evaluateHandle(() => harness.queue());
  expect(await cold.evaluate((q) => q.reopen())).toEqual({
    ...snapshot,
    pendingText: {},
    seq: 19,
    nodes: [root, updated, added],
  });
  response = { ...snapshot, seq: 20 };
  await cold.evaluate((q) => q.sync());
  expect(await cold.evaluate((q) => q.reopen())).toEqual({
    ...response,
    pendingText: {},
  });
});

test("a delayed PATCH cannot retire text restored away in the same tab", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const q = await page.evaluateHandle(() => harness.queue());
  const restored = { ...snapshot, timeline: crypto.randomUUID() };
  let current = snapshot;
  await page.route("**/api/nodes", async (route) => {
    const request = route.request();
    expect(request.headers()["x-dotflowy-account"]).toBe("session-user");
    if (request.method() === "GET") return route.fulfill({ json: current });
    // The PATCH committed at 18, but the restored outline is now at 17.
    // No peer tab can refresh the device cursor before the drain returns.
    current = restored;
    await q.evaluate((q) => q.append("first", "later", undefined, 18));
    await route.fulfill({ json: { seq: 18 } });
  });
  await q.evaluate((q) => q.sync("enable"));
  await q.evaluate((q) => q.append("start", "first"));
  expect(await q.evaluate((q) => q.deliver())).toEqual({ status: "draft" });
  await page.reload();
  expect(await page.evaluate(() => harness.queue().list())).toMatchObject([
    { text: "first", state: "draft" },
    { text: "later", state: "draft" },
  ]);
  expect(await page.evaluate(() => harness.queue().reopen())).toEqual({
    ...restored,
    pendingText: {},
  });
});

test("stale sync replies cannot replace a newer snapshot or cross a restore", async ({
  context,
  page,
}) => {
  await page.goto("/queue-test");
  const q = await page.evaluateHandle(() => harness.queue());
  let base = snapshot;
  await page.route("**/api/nodes", (route) => route.fulfill({ json: base }));
  await q.evaluate((q) => q.sync());
  expect(await q.evaluate((q) => q.reopen())).toBeNull();
  await q.evaluate((q) => q.sync("enable"));
  const local = await q.evaluate((q) => q.append("start", "local"));
  base = { ...snapshot, seq: 16 };
  expect(await q.evaluate((q) => q.sync().catch((e) => e.reason))).toBe(
    "staleSnapshot",
  );
  expect(
    await q.evaluate(async (q) => (await q.reopen())?.nodes[1]?.text),
  ).toBe("local");
  base = { ...snapshot, seq: 19 };
  await q.evaluate((q) => q.sync());
  expect(await page.evaluate(() => harness.queue().reopen())).toEqual({
    ...base,
    pendingText: { [local.receipt.id]: "local" },
  });
  expect(await q.evaluate((q) => q.list())).toEqual([local]);
  await page.route(
    "**/api/nodes",
    (route) => route.fulfill({ json: { seq: 18 } }),
    { times: 1 },
  );
  expect(await q.evaluate((q) => q.deliver())).toEqual({
    status: "acked",
    seq: 18,
  });
  expect(await q.evaluate((q) => q.list())).toEqual([]);
  expect(await q.evaluate((q) => q.reopen())).toEqual({
    ...base,
    pendingText: {},
  });
  const second = await q.evaluate((q) =>
    q.append("start", "second", undefined, 19),
  );
  const retries: unknown[] = [];
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET") return route.fallback();
    retries.push(route.request().postDataJSON());
    return route.fulfill({ json: { seq: 20 } });
  });
  // A repeated snapshot at 19 doesn't yet cover the acknowledged text.
  expect(await q.evaluate((q) => q.deliver().catch((e) => e.reason))).toBe(
    "staleSnapshot",
  );
  expect(
    await q.evaluate(async (q) => (await q.reopen())?.nodes[1]?.text),
  ).toBe("second");
  expect(await q.evaluate((q) => q.list())).toEqual([second]);
  base = { ...snapshot, seq: 21 };
  expect(await q.evaluate((q) => q.deliver())).toEqual({
    status: "acked",
    seq: 20,
  });
  expect(retries).toEqual([retries[0], retries[0]]);
  expect(await q.evaluate((q) => q.reopen())).toEqual({
    ...base,
    pendingText: {},
  });
  await q.evaluate((q) => q.append("start", "third", undefined, 21));

  let hold!: (route: Route) => void;
  const arrived = new Promise<Route>((resolve) => {
    hold = resolve;
  });
  await page.route("**/api/nodes", hold, { times: 1 });
  const late = q.evaluate((q) => q.sync().catch((e) => e.reason));
  const held = await arrived;
  const peer = await context.newPage();
  await peer.goto("/queue-test");
  await peer.route("**/api/nodes", (route) => route.fulfill({ json: base }));
  await page.route(
    "**/api/nodes",
    async (route) => {
      expect(route.request().method()).toBe("PATCH");
      base = { ...base, seq: 23, timeline: crypto.randomUUID() };
      await peer.evaluate(async () => {
        const q = harness.queue();
        const { timeline, seq } = await q.sync();
        // Same ID, but this edit isn't a continuation of the old one.
        await q.append("start", "after restore", timeline, seq);
      });
      await route.fulfill({ json: { seq: 22 } });
    },
    { times: 1 },
  );
  const result = await q.evaluate((q) => q.deliver());
  await held.fulfill({ json: { ...snapshot, seq: 22 } });
  expect(await late).toBe("staleSnapshot");
  expect(result).toEqual({ status: "draft" });
  expect(await peer.evaluate(() => harness.queue().list())).toMatchObject([
    { text: "third", state: "draft" },
    { text: "after restore", state: "pending" },
  ]);
  expect(await q.evaluate((q) => q.reopen())).toMatchObject({
    ...base,
    nodes: [
      root,
      { ...child, text: "after restore", updatedAt: expect.any(Number) },
      base.nodes[2],
    ],
  });
  const next = new Promise<Route>((resolve) => {
    hold = resolve;
  });
  await page.route("**/api/nodes", hold, { times: 1 });
  const refresh = q.evaluate((q) => q.sync().catch((e) => e.reason));
  const pending = await next;
  await page.evaluate(() => harness.queue().forgetCopy());
  await pending.fulfill({ json: base });
  expect(await refresh).toBe("staleSnapshot");
  await q.evaluate((q) => q.sync());
  expect(await q.evaluate((q) => q.reopen())).toBeNull();
  expect(await q.evaluate((q) => q.list())).toHaveLength(2);
  await page.route("**/api/nodes", (route) => route.fulfill({ status: 412 }));
  expect(await q.evaluate((q) => q.sync().catch((e) => e.status))).toBe(412);
  expect(
    await page.evaluate(() =>
      harness
        .queue()
        .reopen()
        .catch((e) => e.reason),
    ),
  ).toBe("paused");
});

test("IndexedDB keeps concurrent versions and retries the original PATCH after restart", async ({
  context,
  page,
}) => {
  const sent: unknown[] = [];
  let committed = snapshot;
  await context.route("**/api/nodes", async (route) => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: committed });
    sent.push({
      method: req.method(),
      account: req.headers()["x-dotflowy-account"],
      body: req.postDataJSON(),
    });
    switch (sent.length) {
      case 1:
        return route.fulfill({ status: 200, body: "truncated" });
      case 2:
        return route.fulfill({ status: 412 });
      case 3:
        committed = withText(23, req.postDataJSON().storedText.changes.text);
        return route.fulfill({ json: { seq: 23 } });
      default:
        // A new edit arrives while its predecessor is awaiting a decision.
        await page.evaluate(() => harness.queue().append("", "while sending"));
        return route.fulfill({ status: 409, json: { error: "stale_outline" } });
    }
  });

  const peer = await context.newPage();
  await Promise.all([page.goto("/queue-test"), peer.goto("/queue-test")]);
  await Promise.all([
    page.evaluate(() => harness.queue().append("original", "one")),
    peer.evaluate(() => harness.queue().append("original", "two")),
  ]);
  const rows = await page.evaluate(() => harness.queue().list());
  expect(rows.map((row) => row.text).sort()).toEqual(["one", "two"]);
  expect(rows.map((row) => row.state)).toEqual(["pending", "draft"]);
  expect(await peer.evaluate(() => harness.queue("other").list())).toEqual([]);
  expect(
    await peer.evaluate(() =>
      harness
        .queue()
        .append("", "x".repeat(2_000_001))
        .catch((error) => error._tag),
    ),
  ).toBe("TextQueueFull");
  const [first, divergent] = rows;
  if (!first || !divergent) throw new Error("missing edit");
  expect(await page.evaluate(() => harness.queue().deliver())).toBe("unknown");
  const continuation = await peer.evaluate(
    (base) => harness.queue().append(base, ""),
    first.text,
  );
  expect(continuation.receipt.id).not.toBe(first.receipt.id);
  await peer.close();
  await page.reload();
  expect(await page.evaluate(() => harness.queue().deliver())).toBe(412);
  expect(
    await page.evaluate(() =>
      harness
        .queue()
        .deliver()
        .catch((error) => error.reason),
    ),
  ).toBe("paused");
  await page.evaluate(() => harness.queue().setSession("session-user"));
  expect(await page.evaluate(() => harness.queue().list())).toEqual([
    ...rows,
    continuation,
  ]);
  expect(await page.evaluate(() => harness.queue().deliver())).toEqual({
    status: "acked",
    seq: 23,
  });
  const original = {
    method: "PATCH",
    account: "session-user",
    body: {
      timeline: "00000000-0000-4000-8000-000000000017",
      storedText: {
        id: "n",
        expectedText: "original",
        changes: { text: first.text, updatedAt: first.updatedAt },
      },
      clientId: first.clientId,
      receipt: { id: first.receipt.id, since: 17 },
    },
  };
  expect(sent).toEqual([original, original, original]);
  expect(await page.evaluate(() => harness.queue().deliver())).toEqual({
    status: "draft",
  });
  await page.reload();
  expect(await page.evaluate(() => harness.queue().list())).toEqual([
    divergent,
    { ...continuation, state: "draft" },
    expect.objectContaining({
      expectedText: "",
      text: "while sending",
      state: "draft",
    }),
  ]);
  expect(await page.evaluate(() => harness.queue().deliver())).toEqual({
    status: "empty",
  });
  expect(sent).toHaveLength(4);
});

test("at capacity, offline edits survive refused work and drain in order after reopening", async ({
  context,
  page,
}) => {
  const items = Array.from({ length: 128 }, (_, i) => ({
    ...child,
    id: String(100 + i),
    prevSiblingId: i ? String(99 + i) : null,
    text: "before",
  }));
  let current = { ...snapshot, nodes: [root, ...items] };
  const sent: unknown[] = [];
  await page.route("**/api/nodes", (route) => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: current });
    const { storedText } = req.postDataJSON();
    sent.push(storedText);
    if (!storedText) return route.fulfill({ status: 409 });
    current = {
      ...current,
      seq: current.seq + 1,
      nodes: current.nodes.map((node) =>
        node.id === storedText.id ? { ...node, ...storedText.changes } : node,
      ),
    };
    return route.fulfill({ json: { seq: current.seq } });
  });
  await page.goto("/queue-test");
  await page.evaluate(() => harness.queue().sync("enable"));
  await context.setOffline(true);
  const overflow = await page.evaluate(async (items) => {
    const q = harness.queue();
    for (const { id, text } of items)
      await q.append(text, id, undefined, 17, id);
    const extra = await q
      .append("", "new", undefined, 17, "extra", {
        kind: "create",
        nodeId: "extra",
        parentId: "root",
        text: "new",
      })
      .catch((e) => e._tag);
    // 128 × (3 ID + 6 original + 3 new) units, then two UTF-16 units per leaf.
    const full = "227" + "🌿".repeat((2_000_000 - 128 * 12) / 2);
    const tail = await q.append("227", full, undefined, 17, "227");
    const larger = await q
      .append(full, full + "!", undefined, 17, "227")
      .catch((e) => e._tag);
    const kept = (await q.list()).at(-1);
    const intact = kept?.text === full && kept.receipt.id === tail.receipt.id;
    await q.append(full, "final", undefined, 17, "227");
    return { extra, larger, intact };
  }, items);
  expect(overflow).toEqual({
    extra: "TextQueueFull",
    larger: "TextQueueFull",
    intact: true,
  });
  // WebKit and Firefox need a connection to load the test harness itself.
  // The cold-start test covers loading a cached shell without a server.
  await context.setOffline(false);
  await page.reload();
  await context.setOffline(true);
  const q = await page.evaluateHandle(() => harness.queue());
  const texts = items.map(({ id }) => (id === "227" ? "final" : id));
  expect(
    await q.evaluate(async (q) => (await q.reopen())?.nodes.map((n) => n.text)),
  ).toEqual(["Projects", ...texts]);
  expect(sent).toEqual([]);

  await context.setOffline(false);
  expect(
    await q.evaluate(async (q) => {
      const replies = [];
      for (let i = 0; i < 128; i++) replies.push(await q.deliver());
      return replies;
    }),
  ).toEqual(items.map((_, i) => ({ status: "acked", seq: 18 + i })));
  expect(sent).toMatchObject(
    items.map(({ id }, i) => ({
      id,
      expectedText: "before",
      changes: { text: texts[i] },
    })),
  );
  expect(await q.evaluate((q) => q.list())).toEqual([]);
  await q.evaluate((q) => q.append("100", "resumed", undefined, 145, "100"));
  expect(await q.evaluate((q) => q.deliver())).toEqual({
    status: "acked",
    seq: 146,
  });
  expect(await q.evaluate((q) => q.deliver())).toEqual({ status: "empty" });
  expect(
    await q.evaluate(async (q) => (await q.reopen())?.nodes[1]?.text),
  ).toBe("resumed");
});

test("a long offline typing burst stays small without replacing a lost reply", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const sent: unknown[] = [];
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET")
      return sent.length === 2
        ? route.abort()
        : route.fulfill({ json: withText(18, typed) });
    sent.push(route.request().postDataJSON());
    return sent.length === 1
      ? route.fulfill({ body: "lost" })
      : route.fulfill({ json: { seq: 18 } });
  });
  const burst = await page.evaluate(async () => {
    const q = harness.queue();
    let text = "start";
    for (let i = 0; i < 200; i++) {
      await q.append(text, text + "x");
      text += "x";
    }
    return q.list();
  });
  const typed = "start" + "x".repeat(200);
  expect(burst).toEqual([
    expect.objectContaining({ expectedText: "start", text: typed }),
  ]);
  expect(await page.evaluate(() => harness.queue().deliver())).toBe("unknown");
  await page.evaluate(
    (text) => harness.queue().append(text, "continued"),
    typed,
  );
  // The retry receives its PATCH receipt but loses the covering GET.
  expect(await page.evaluate(() => harness.queue().deliver())).toBe("unknown");
  await page.reload();
  expect((await page.evaluate(() => harness.queue().list()))[0]).toEqual(
    burst[0],
  );
  expect(await page.evaluate(() => harness.queue().deliver())).toEqual({
    status: "acked",
    seq: 18,
  });
  expect(sent).toEqual([sent[0], sent[0], sent[0]]);
  expect(await page.evaluate(() => harness.queue().list())).toEqual([
    expect.objectContaining({ expectedText: typed, text: "continued" }),
  ]);
});

test("replay separates live field generations and participates in the Undo barrier", async ({
  page,
}) => {
  await page.goto("/queue-test");
  await page.evaluate(() => harness.queue().append("old", "offline"));
  const requests: unknown[] = [];
  await page.route("**/api/nodes", (route) => {
    if (route.request().method() === "GET") {
      requests.push("cover");
      return route.fulfill({ json: withText(30, "offline") });
    }
    const body = route.request().postDataJSON();
    requests.push(
      body.storedText?.changes.text ?? body.updates[0].changes.text,
    );
    return route.fulfill({ json: { seq: body.storedText ? 30 : 20 } });
  });
  const result = await page.evaluate(async () => {
    const q = harness.queue();
    await q.list();
    const write = (text: string) =>
      harness.updateNodes([{ id: "other", changes: { text } }]);
    const [, replay, , barrier] = await Promise.all([
      write("before"),
      q.deliver(),
      write("after"),
      harness.waitForPendingWrites(),
    ]);
    return { replay, barrier };
  });
  expect(requests).toEqual(["before", "offline", "cover", "after"]);
  expect(result).toEqual({ replay: { status: "acked", seq: 30 }, barrier: 30 });
});

test("session loss pauses all tabs and cleanup discards only the work reviewed", async ({
  context,
  page,
}) => {
  const peer = await context.newPage();
  await Promise.all([page.goto("/queue-test"), peer.goto("/queue-test")]);
  let requests = 0;
  await context.route("**/api/nodes", (route) => {
    requests++;
    return route.fulfill({ status: 401 });
  });
  const old = await peer.evaluateHandle(() => harness.queue());
  const first = await old.evaluate((q) => q.append("base", "first"));
  await page.evaluate(() => harness.queue("other").append("", "unrelated"));
  expect(await page.evaluate(() => harness.queue().deliver())).toBe(401);
  await page.reload();
  expect(await old.evaluate((q) => q.deliver().catch((e) => e.reason))).toBe(
    "paused",
  );
  await page.evaluate(() => harness.queue().setSession("session-user"));
  await page.evaluate(() => harness.queue().setSession("other"));
  expect(
    await page.evaluate(() =>
      harness
        .queue()
        .list()
        .catch((e) => e.reason),
    ),
  ).toBe("paused");
  await page.evaluate(() => harness.queue().setSession("session-user"));
  expect(await old.evaluate((q) => q.list())).toEqual([first]);
  await old.evaluate((q) => q.setSession(null));
  expect(
    await page.evaluate(() =>
      harness
        .queue()
        .deliver()
        .catch((e) => e.reason),
    ),
  ).toBe("paused");
  expect(requests).toBe(1);
  await old.evaluate((q) => q.setSession("session-user"));

  const review = await page.evaluateHandle(() =>
    harness.queue().reviewCleanup("signOut"),
  );
  expect(await review.evaluate((r) => r.rows)).toEqual([first]);
  const draft = await old.evaluate((q) => q.append("base", "concurrent"));
  expect(draft.state).toBe("draft");
  expect(await review.evaluate((r) => r.confirm().catch((e) => e.reason))).toBe(
    "reviewChanged",
  );
  const revised = await page.evaluateHandle(() =>
    harness.queue().reviewCleanup("signOut"),
  );
  expect(await revised.evaluate((r) => r.rows)).toEqual([first, draft]);
  // Hold one reply across cleanup. A second replay already waiting in the
  // same tab must recheck its handle before sending anything.
  let hold!: (route: Route) => void;
  const arrived = new Promise<Route>((resolve) => {
    hold = resolve;
  });
  await peer.route("**/api/nodes", hold, { times: 1 });
  const deliveries = old.evaluate((q) =>
    Promise.all(
      [q.deliver(), q.deliver()].map((p) => p.catch((e) => e.reason)),
    ),
  );
  const held = await arrived;
  await revised.evaluate((r) => r.confirm());
  expect(
    await old.evaluate((q) => q.append("", "late").catch((e) => e.reason)),
  ).toBe("revoked");
  expect(await page.evaluate(() => harness.queue().list())).toEqual([]);
  await page.evaluate(() => harness.queue().append("", "new session"));
  await held.fulfill({ json: { seq: 42 } });
  expect(await deliveries).toEqual(["revoked", "revoked"]);
  expect(requests).toBe(1);
  expect(await old.evaluate((q) => q.list().catch((e) => e.reason))).toBe(
    "revoked",
  );
  const disable = await page.evaluateHandle(() =>
    harness.queue().reviewCleanup("disable"),
  );
  expect(await disable.evaluate((r) => r.rows.map((row) => row.text))).toEqual([
    "new session",
  ]);
  await disable.evaluate((r) => r.confirm());
  await page.reload();
  expect(
    await page.evaluate(() =>
      harness
        .queue()
        .append("", "late")
        .catch((e) => e.reason),
    ),
  ).toBe("disabled");
  expect(
    await page.evaluate(async () =>
      (await harness.queue("other").list()).map((row) => row.text),
    ),
  ).toEqual(["unrelated"]);
});

test("a successful IndexedDB request followed by rollback never reports a save or cleanup", async ({
  page,
}) => {
  await page.goto("/queue-test");
  const saved = await page.evaluate(() => harness.queue().append("", "keep"));
  const failures = await page.evaluate(async () => {
    const queue = harness.queue();
    const review = await queue.reviewCleanup("disable");
    const invalid = await queue
      .append("keep", "invalid", "not-a-uuid")
      .catch((e) => e._tag);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      request.onsuccess = () => this.transaction.abort();
      return request;
    };
    try {
      return [
        invalid,
        await queue.append("keep", "lost").catch((e) => e._tag),
        await review.confirm().catch((e) => e._tag),
      ];
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  });
  expect(failures).toEqual([
    "SchemaError",
    "TextQueueStorageError",
    "TextQueueStorageError",
  ]);
  await page.reload();
  expect(await page.evaluate(() => harness.queue().list())).toEqual([saved]);
});
