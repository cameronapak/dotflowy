import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

import { pull } from "./client.ts";
import { start } from "./local.ts";
import { serveLab } from "./server.ts";
const directory = await mkdtemp(import.meta.dir + "/fault171-");
const worker = await start(directory);
const phone = await worker.login(),
  web = await worker.login();
const race = process.argv.includes("--peer-removal");
const deletion = process.argv.includes("--peer-deletion");
let lost;
const ios = async (path, init) => {
  const reply = await phone(path, init);
  if (race && reply.ok && isString(init.body)) {
    const mirror = JSON.parse(init.body).ops?.find(
      (op) => op.op === "insert" && op.value.mirrorOf === "10",
    );
    if (mirror && !lost) {
      lost = init.body;
      throw Error("Lost committed mirror reply");
    }
    console.log(
      "phone write",
      reply.status,
      "replayed mirror receipt",
      init.body === lost,
    );
  }
  return reply;
};
let app = await serveLab(directory, worker.account, ios, web, 0);
let first,
  choiceLost = false,
  removed;
const edge = Bun.serve({
  hostname: "127.0.0.1",
  port: 4771,
  development: false,
  maxRequestBodySize: 2097152,
  async fetch(req) {
    const url = new URL(req.url),
      origin = "http://127.0.0.1:4771";
    if (
      url.origin !== origin ||
      req.headers.get("host") !== "127.0.0.1:4771" ||
      (req.headers.has("origin") && req.headers.get("origin") !== origin)
    )
      return new Response(null, { status: 403 });
    const headers = new Headers(req.headers);
    headers.delete("host");
    headers.delete("content-length");
    headers.set("origin", app.origin);
    const body = req.method === "POST" ? await req.text() : undefined;
    if (
      deletion &&
      first &&
      body &&
      !removed &&
      JSON.parse(body).action === "sync"
    ) {
      assert.deepEqual(JSON.parse(body), first);
      const before = await pull(web, worker.account);
      assert.equal(
        before.nodes.find((n) => n.id === "01").text,
        "Published wording",
      );
      const response = await web("/api/nodes", {
        method: "DELETE",
        headers: {
          "x-dotflowy-expected-account": worker.account,
          "x-dotflowy-timeline": before.timeline,
          "x-dotflowy-numbered": "true",
        },
        body: JSON.stringify({ ids: ["01"] }),
      });
      assert.equal(response.status, 200);
      removed = await pull(web, worker.account);
      assert.equal(removed.seq, before.seq + 1);
      assert.deepEqual(
        removed.nodes,
        before.nodes.filter((n) => n.id !== "01"),
      );
      console.log("peer deleted 01 before exact retry", removed.seq);
    }
    const res = await fetch(app.origin + url.pathname, {
      method: req.method,
      headers,
      body,
      redirect: "error",
    });
    if (!body || !res.ok) return res;
    const input = JSON.parse(body),
      result = await res.clone().json();
    const { seq, nodes } = await pull(web, worker.account);
    if (deletion && removed) {
      assert.deepEqual(nodes, removed.nodes);
      assert.equal(seq, removed.seq);
      assert(!body.includes("Private wording"));
      if (input.action === "sync" || input.action === "resolve")
        assert.deepEqual(input.nodes, first.nodes);
      console.log(
        "deleted original",
        input.action,
        result.state,
        result.canKeep,
        seq,
        "no private draft, no resurrection",
      );
    }
    console.log(
      "physical order links",
      JSON.stringify(nodes.map((n) => [n.id, n.prevSiblingId, n.parentId])),
    );
    console.log(
      input.client,
      input.action,
      result.state,
      seq,
      nodes.find((n) => n.id === "10")?.parentId,
      JSON.stringify(input.commands ?? []),
    );
    if (race && input.client === "ios" && input.action === "sync") {
      console.log(
        "race",
        JSON.stringify({
          seq,
          replay: first ? isDeepStrictEqual(input, first) : null,
          privateInBody: body.includes("Private route"),
          source: nodes.find((n) => n.id === "10")?.text,
          mirrors: nodes.filter((n) => n.mirrorOf === "10").length,
          code: result.code,
        }),
      );
      if (!first && lost) {
        first = input;
        await app.close();
        app = await serveLab(directory, worker.account, ios, web, 0);
      }
      return res;
    }
    if (input.client === "ios" && input.action === "resolve") {
      console.log(
        "choice probe",
        JSON.stringify({
          choice: input.choice,
          privateInBody: body.includes("Private wording"),
          sameNodes: isDeepStrictEqual(first?.nodes, input.nodes),
          revision: seq,
          stored: nodes.find((n) => n.id === "10")?.text,
        }),
      );
      if (
        !choiceLost &&
        result.state === "ready" &&
        process.argv.includes("--lose-choice")
      ) {
        choiceLost = true;
        return new Response(null, { status: 502 });
      }
    }
    if (
      (deletion || process.argv.includes("--text")) &&
      input.client === "ios" &&
      input.action === "sync" &&
      !input.commands
    ) {
      console.log(
        "text probe",
        JSON.stringify({
          revision: seq,
          privateInBody: body.includes("Private wording"),
          same: first ? isDeepStrictEqual(first, input) : null,
          stored: nodes.filter((n) => n.text === "Published wording").length,
        }),
      );
      if (!first && result.state === "ready") {
        first = input;
        return new Response(null, { status: 502 });
      }
    }
    if (input.client === "ios" && input.commands && result.state === "ready") {
      for (const id of new Set(input.commands.map((step) => step.id)))
        console.log(
          "committed",
          id,
          JSON.stringify(
            nodes.filter((n) => n.id === id).map((n) => [n.text, n.completed]),
          ),
        );
      for (const step of input.commands.filter((c) => c.kind === "mirror"))
        console.log(
          "mirror proof",
          JSON.stringify({
            seq,
            stored: nodes
              .filter((n) => n.id === step.id)
              .map((n) => [n.mirrorOf, n.parentId, n.prevSiblingId, n.text]),
            source: nodes.find((n) => n.id === step.sourceId)?.text,
            privateInBody: body.includes("Private wording"),
          }),
        );
      for (const insert of input.commands.filter((c) => c.kind === "insert"))
        console.log(
          "persisted child",
          JSON.stringify(nodes.filter((n) => n.id === insert.id)),
          nodes.length,
        );
      if (input.commands[0]?.kind === "removeMirror") {
        const step = input.commands[0];
        console.log(
          "removal proof",
          JSON.stringify({
            seq,
            removed: !nodes.some((n) => n.id === step.id),
            source: nodes.find((n) => n.id === step.sourceId)?.text,
            privateInBody: body.includes("Private wording"),
            same: removed ? isDeepStrictEqual(input, removed) : null,
          }),
        );
        if (removed) return res;
        removed = input;
        await app.close();
        app = await serveLab(directory, worker.account, ios, web, 0);
        return new Response(null, { status: 502 });
      }
      if (!first) {
        first = input;
        await app.close();
        app = await serveLab(directory, worker.account, ios, web, 0);
        console.log("cut ready reply and restarted adapter", seq);
        return new Response(null, { status: 502 });
      }
      console.log("identical replay", isDeepStrictEqual(input, first), seq);
    }
    return res;
  },
});
console.log("fault lab ready");
await new Promise((done) => {
  process.once("SIGTERM", done);
  process.once("SIGINT", done);
});
await edge.stop(true);
await app.close();
await worker.close();
await rm(directory, { recursive: true });
