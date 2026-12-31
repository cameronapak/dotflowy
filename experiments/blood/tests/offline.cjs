// node offline.cjs - local Chromium against a disposable loopback fixture.
// Build first: node experiments/blood/build.mjs. No live services are used.
const { chromium, expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { extname, join, normalize, sep } = require("node:path");

const ORIGIN = "http://127.0.0.1:4768";
const START_QUERY = "?pilot&local&home";
const OPT_IN_QUERY = "?offline&pilot&local&home";
const START = "/" + START_QUERY;
const OPT_IN = "/" + OPT_IN_QUERY;
const dist = join(__dirname, "..", "web");
const viewport = { width: 1128, height: 657 };
const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
};

for (const file of [
  "index.html",
  "editor.wasm",
  "manifest.webmanifest",
  "offline-worker.js",
]) {
  if (!existsSync(join(dist, file))) {
    console.error(
      "Run node experiments/blood/build.mjs before tests/offline.cjs.",
    );
    process.exit(1);
  }
}

// Disposable static fixture for web/: loopback only, plain files, and one
// virtual uncached endpoint. It records every request it receives.
function createFixture() {
  const log = [];
  const sockets = new Set();
  let server = null;
  let mixedBuild = false;
  const send = (res, status, type, body, extra = {}) => {
    res.writeHead(status, {
      "content-type": type,
      "content-length": Buffer.byteLength(body),
      ...extra,
    });
    res.end(body);
  };
  const handle = (req, res) => {
    const url = new URL(req.url, ORIGIN);
    log.push({ method: req.method, path: url.pathname, search: url.search });
    if (req.headers.host !== "127.0.0.1:4768")
      return send(res, 403, "text/plain", "wrong host");
    if (url.pathname === "/uncached-probe")
      return send(
        res,
        200,
        "text/plain; charset=utf-8",
        `probe:${req.method.toLowerCase()}`,
        {
          "cache-control": "no-store",
        },
      );
    if (req.method !== "GET" && req.method !== "HEAD")
      return send(res, 405, "text/plain", "method not allowed");
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const path = normalize(join(dist, file));
    if (
      !path.startsWith(dist + sep) ||
      !existsSync(path) ||
      !statSync(path).isFile()
    )
      return send(res, 404, "text/plain", "not found");
    const body = readFileSync(path);
    if (mixedBuild && file === "icon-192.png") body[0] ^= 1;
    res.writeHead(200, {
      "content-type": contentTypes[extname(path)] ?? "application/octet-stream",
      "content-length": body.length,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  return {
    log,
    mixBuilds() {
      mixedBuild = true;
    },
    async start() {
      assert.equal(server, null, "fixture already listening");
      server = createServer(handle);
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(4768, "127.0.0.1", resolve);
      });
    },
    async close() {
      const current = server;
      if (!current) return;
      server = null;
      await new Promise((resolve) => {
        current.close(resolve);
        for (const socket of sockets) socket.destroy();
      });
      sockets.clear();
    },
  };
}

async function openContext(profile, errors) {
  const context = await chromium.launchPersistentContext(profile, {
    viewport,
    deviceScaleFactor: 2,
  });
  context.setDefaultTimeout(10000);
  context.on("weberror", (error) => errors.push(String(error.error())));
  return context;
}

async function cachePaths(page) {
  return page.evaluate(async () => {
    const names = (await caches.keys()).sort();
    const paths = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const url = new URL(request.url);
        paths.push(url.pathname + url.search);
      }
    }
    return { names, paths: paths.sort() };
  });
}

async function fetchInPage(page, path) {
  return page.evaluate(async (path) => {
    try {
      const response = await fetch(path);
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { failed: error.name };
    }
  }, path);
}

// The same opt-in query on another local origin must not install anything.
async function wrongOrigin(browser) {
  const origin = "http://127.0.0.1:4769";
  const context = await browser.newContext({
    viewport,
    serviceWorkers: "allow",
  });
  try {
    const requests = [];
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const file = url.pathname.slice(1) || "index.html";
      if (file === "offline-worker.js" || file === "manifest.webmanifest")
        requests.push(file);
      const path = join(dist, file);
      if (!/^[\w.-]+$/.test(file) || !existsSync(path)) return route.abort();
      return route.fulfill({ path });
    });
    const page = await context.newPage();
    await page.goto(origin + OPT_IN);
    await expect(page.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    assert.equal(await page.evaluate(() => location.search), OPT_IN_QUERY);
    assert.equal(await page.locator('link[rel="manifest"]').count(), 0);
    assert.equal(await page.locator("#offlineState").count(), 0);
    assert.equal(
      await page.evaluate(
        async () => (await navigator.serviceWorker.getRegistrations()).length,
      ),
      0,
    );
    assert.deepEqual(requests, []);
  } finally {
    await context.close();
  }
}

(async () => {
  const profile = mkdtempSync(join(tmpdir(), "blood-offline-"));
  const fixture = createFixture();
  let context, gateBrowser;
  try {
    await fixture.start();

    const manifest = JSON.parse(
      readFileSync(join(dist, "manifest.webmanifest"), "utf8"),
    );
    assert.equal(manifest.start_url, "./?pilot&local&home");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.display, "standalone");
    assert.deepEqual(
      manifest.icons.map((icon) => [
        icon.src,
        icon.sizes,
        icon.purpose ?? "any",
      ]),
      [
        ["/icon.svg", "any", "any"],
        ["/icon-192.png", "192x192", "any"],
        ["/icon-512.png", "512x512", "any"],
        ["/icon-maskable-512.png", "512x512", "maskable"],
      ],
    );

    // First launch: opt-in injects install metadata, installs the worker and
    // strips `offline` so the editor only sees saved Home.
    const errors = [];
    context = await openContext(profile, errors);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(ORIGIN + OPT_IN);
    const fields = page.locator("#tree").getByRole("textbox");
    await expect(page.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await expect(fields).toHaveCount(1);
    await expect(fields.first()).toHaveText("");
    assert.equal(page.url(), ORIGIN + START);
    assert.equal(await page.evaluate(() => location.search), START_QUERY);
    await expect(page.locator("#offlineState")).toHaveAttribute(
      "data-state",
      "ready",
      {
        timeout: 15000,
      },
    );
    assert.equal(
      await page.locator('link[rel="manifest"]').getAttribute("href"),
      "/manifest.webmanifest",
    );
    const cdp = await context.newCDPSession(page);
    const installability = await cdp.send("Page.getInstallabilityErrors");
    assert.deepEqual(installability.installabilityErrors, []);
    await cdp.detach();
    assert.equal(
      await page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration("/"))?.scope,
      ),
      ORIGIN + "/",
    );

    const shell = await cachePaths(page);
    assert.equal(shell.names.length, 1);
    assert.ok(shell.paths.includes("/editor.wasm"));
    assert.ok(!shell.paths.includes("/lab.js"));
    assert.ok(!shell.paths.includes("/Expedition.dfo"));

    // Edit saved Home and let the local write commit.
    await fields.first().fill("Saturday plans");
    await fields.first().press("End");
    await fields.first().press("Enter");
    await expect(fields).toHaveCount(2);
    await fields.last().fill("Pack the camera");
    await fields.last().press("Tab");
    await expect(fields).toHaveText(["Saturday plans", "Pack the camera"]);
    await expect(page.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    await context.close();
    context = null;

    // Offline restart at the installed start URL: the fixture is closed, so
    // the shell comes from the worker and the edit from IndexedDB.
    await fixture.close();
    context = await openContext(profile, errors);
    const offlinePage = await context.newPage();
    offlinePage.on("pageerror", (error) => errors.push(String(error)));
    await offlinePage.goto(ORIGIN + START);
    const offlineFields = offlinePage.locator("#tree").getByRole("textbox");
    await expect(offlineFields).toHaveText([
      "Saturday plans",
      "Pack the camera",
    ]);
    await expect(offlinePage.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    assert.equal(offlinePage.url(), ORIGIN + START);
    assert.deepEqual(
      await offlinePage.evaluate(() => ({
        controller: new URL(navigator.serviceWorker.controller.scriptURL)
          .pathname,
        search: location.search,
      })),
      { controller: "/offline-worker.js", search: START_QUERY },
    );
    assert.deepEqual(await cachePaths(offlinePage), shell);

    await offlinePage.goto(ORIGIN + "/");
    await expect(offlineFields).toHaveText([
      "Saturday plans",
      "Pack the camera",
    ]);

    // Uncached requests fail offline and never enter the cache.
    assert.equal(
      (await fetchInPage(offlinePage, "/uncached-probe")).failed,
      "TypeError",
    );
    assert.equal(
      (await fetchInPage(offlinePage, "/lab.js")).failed,
      "TypeError",
    );
    assert.deepEqual(await cachePaths(offlinePage), shell);

    // Back online, unrelated requests pass through without caching.
    await fixture.start();
    assert.deepEqual(await fetchInPage(offlinePage, "/uncached-probe"), {
      status: 200,
      text: "probe:get",
    });
    assert.ok(fixture.log.some((entry) => entry.path === "/uncached-probe"));
    assert.deepEqual(await cachePaths(offlinePage), shell);
    await context.close();
    context = null;

    // The opt-in query does nothing on any other origin.
    gateBrowser = await chromium.launch();
    await wrongOrigin(gateBrowser);
    // A rebuild between loading the worker and caching its files must not
    // leave the editor promising offline access or preparing indefinitely.
    fixture.mixBuilds();
    const interrupted = await gateBrowser.newPage();
    await interrupted.goto(ORIGIN + OPT_IN);
    await expect(interrupted.locator("#offlineState")).toHaveAttribute(
      "data-state",
      "error",
    );
    await expect(interrupted.locator("#localState")).toHaveAttribute(
      "data-state",
      "saved",
    );
    assert.deepEqual((await cachePaths(interrupted)).paths, []);
    await gateBrowser.close();
    gateBrowser = null;

    assert.deepEqual(errors, []);
    console.log("offline home ok");
  } finally {
    if (context) await context.close().catch(() => {});
    if (gateBrowser) await gateBrowser.close().catch(() => {});
    await fixture.close();
    rmSync(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
