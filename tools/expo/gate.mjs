import { createHash } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
// Local fault injector for the simulator. Hold one request until the client dies.
import { createServer } from "node:http";
createServer(async (req, res) => {
  if (
    req.url !== "/api/nodes" ||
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
