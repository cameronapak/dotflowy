import { createHash, randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
// Local fault injector for the simulator. Hold one request until the client dies.
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";

const origin = "http://localhost:8787";
// The simulator's file origin cannot use the Worker's cookies. Give one
// document a temporary loopback path, never the Better Auth cookie itself.
const sessions = new Map();
const ttl = 30 * 60_000;
setInterval(() => {
  for (const [key, session] of sessions)
    if (session.until < Date.now()) sessions.delete(key);
}, 60_000).unref();

async function plugins(req, res) {
  const deny = () => res.writeHead(403).end();
  res.setHeader("cache-control", "no-store");
  const register = req.url === "/session";
  if (register && (req.method !== "POST" || req.headers.origin !== origin))
    return deny();
  const url = new URL(req.url, origin);
  const key = url.pathname.split("/")[1];
  const session = register
    ? {
        cookie: req.headers.cookie,
        account: req.headers["x-dotflowy-expected-account"],
      }
    : sessions.get(key);
  if (!session?.cookie || !session.account || session.until < Date.now())
    return deny();
  const { cookie, account } = session;
  const path = url.pathname.slice(key.length + 1);
  if (!register) {
    if (req.headers.origin && req.headers.origin !== "file://") return deny();
    res.setHeader("access-control-allow-origin", "file://");
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE");
    res.setHeader(
      "access-control-allow-headers",
      "b3, traceparent, content-type, x-dotflowy-expected-account, x-dotflowy-upload-id, x-dotflowy-filename",
    );
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    const allowed =
      (path === "/api/kv" && ["GET", "POST", "DELETE"].includes(req.method)) ||
      ([
        "/api/daily/week-start",
        "/api/version-history",
        "/api/version-history/restore",
      ].includes(path) &&
        req.method === "POST") ||
      (path === "/api/images" && ["GET", "POST"].includes(req.method)) ||
      (path === "/api/images/export.zip" &&
        req.method === "GET" &&
        url.searchParams.get("expectedAccount") === account) ||
      (["GET", "POST", "DELETE"].includes(req.method) &&
        /^\/api\/images\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(path)) ||
      (req.method === "GET" &&
        ["/api/membership", "/api/unfurl", "/api/embeds"].includes(path));
    if (!allowed) return deny();
  }
  // KV and week-start don't check an expected-account header. Validate and
  // forward the same immutable cookie, even during a native account switch.
  const check = await fetch(`${origin}/api/auth/get-session`, {
    headers: { cookie },
    redirect: "error",
  });
  if (!check.ok || (await check.json())?.user?.id !== account) {
    sessions.delete(key);
    return deny();
  }
  session.until = Date.now() + ttl;
  if (register) {
    for (const [id, previous] of sessions)
      if (previous.cookie === cookie) sessions.delete(id);
    const id = randomUUID();
    sessions.set(id, session);
    return res.end(id);
  }
  const headers = new Headers({
    cookie,
    origin,
    "x-dotflowy-expected-account": account,
  });
  for (const name of [
    "content-length",
    "content-type",
    "x-dotflowy-upload-id",
    "x-dotflowy-filename",
  ])
    if (req.headers[name]) headers.set(name, req.headers[name]);
  const reply = await fetch(origin + path + url.search, {
    headers,
    method: req.method,
    redirect: "error",
    body: req.method === "GET" ? undefined : req,
    duplex: "half",
  });
  console.log(req.method, path.split("/").slice(0, 3).join("/"), reply.status);
  res.writeHead(reply.status, {
    "content-type":
      reply.headers.get("content-type") ?? "application/octet-stream",
    "x-content-type-options": "nosniff",
  });
  if (reply.body) await pipeline(reply.body, res);
  else res.end();
}

createServer(async (req, res) => {
  if (req.url !== "/api/nodes")
    return plugins(req, res).catch(() => res.destroy());
  if (
    !["PATCH", "POST"].includes(req.method) ||
    req.headers.origin !== "http://localhost:8787"
  ) {
    res.writeHead(403).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 12);
  const stage = ["before", "after"].find((name) =>
    existsSync(`.amp/in/orb-backup/${name}`),
  );
  if (stage) unlinkSync(`.amp/in/orb-backup/${stage}`);
  console.log(req.method, hash, stage ?? "pass");
  if (stage === "before") return;
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (
      ["cookie", "origin", "content-type"].includes(name) ||
      name.startsWith("x-dotflowy-")
    )
      headers.set(name, value);
  }
  try {
    const reply = await fetch("http://localhost:8787/api/nodes", {
      method: req.method,
      headers,
      body,
    });
    const text = await reply.text();
    console.log(
      hash,
      reply.status,
      reply.ok ? JSON.parse(text).seq : "refused",
    );
    if (stage !== "after")
      res
        .writeHead(reply.status, { "content-type": "application/json" })
        .end(text);
  } catch {
    res.destroy();
  }
}).listen(8788, "127.0.0.1");
