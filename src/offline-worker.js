// vite.config.ts prepends version, manifest and shell for the opt-in build.
if (!self.isSecureContext)
  throw new Error("Offline shell requires a secure context");

const prefix = "dotflowy-dev-shell-";
const cacheName = prefix + version;
const assets = new Set(manifest.map(([path]) => path));

self.addEventListener("install", (event) => {
  // addAll commits atomically. Integrity also rejects a missing chunk served
  // as HTTP 200 SPA fallback, or a rebuild racing this installation.
  const requests = manifest.map(
    ([path, integrity]) =>
      new Request(path, {
        integrity,
        // Private deployments also require a cookie for static files. Keep
        // the request on this origin and accept only the build's exact bytes.
        mode: "same-origin",
        credentials: "same-origin",
        redirect: "error",
        cache: "reload",
      }),
  );
  event.waitUntil(
    caches.open(cacheName).then((cache) => cache.addAll(requests)),
  );
});

// Let old clients finish with their own chunks before retiring their build.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(prefix) && name !== cacheName)
            .map((name) => caches.delete(name)),
        ),
      ),
  );
});

// Only Home and generated node IDs (see data/node-links.ts), not every
// single-segment route. Never store a response to a visitor's request.
const editor =
  /^\/(?:(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|n_[\da-z]+_[\da-z]+)\/?)?$/i;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    if (request.destination !== "document" || !editor.test(url.pathname))
      return;
    // Bypass a fresh HTTP cache entry so the network decides. Even a 401
    // or 503 is a response, not permission to open the local projection.
    event.respondWith(
      fetch(request, { cache: "no-store" }).catch(
        () =>
          new Response(shell, {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              // A different account may own the cookies. The document has no
              // API access. Only its dedicated sync worker can deliver edits.
              "Content-Security-Policy":
                "connect-src 'none'; worker-src 'self'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'; img-src 'self' data: blob:; media-src 'none'",
            },
          }),
      ),
    );
  } else if (!url.search && assets.has(url.pathname)) {
    event.respondWith(
      caches.match(request, { cacheName }).then((hit) => hit ?? fetch(request)),
    );
  }
});
