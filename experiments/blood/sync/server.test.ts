import { test } from "bun:test";
import { Schema } from "effect";
import { isString } from "effect/Predicate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { NodeSchema, type Node } from "../../../src/data/wire-schema";
import { editor } from "./blood";
import { pull, type Transport } from "./client";
import { start } from "./local";
import { serveLab, type LabFixture } from "./server";

const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("ready"),
    base: Schema.NonEmptyString,
    nodes: Schema.Array(NodeSchema),
  }),
);
const conflict = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("conflict"),
    note: Schema.NonEmptyString,
    review: Schema.NonEmptyString,
    mine: Schema.String,
    server: Schema.NullOr(Schema.String),
    canKeep: Schema.Boolean,
  }),
);
const failed = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literal("error"),
    message: Schema.NonEmptyString,
  }),
  { onExcessProperty: "error" },
);
const retired = {
  state: "error",
  code: "reopen",
  message:
    "These edits match an earlier sync. Keep your copy and open the shared test outline again.",
};
const text = (nodes: readonly Node[], id: string) =>
  nodes.find((n) => n.id === id)?.text;
type Payload = {
  action: string;
  base?: string;
  nodes?: readonly Node[];
  review?: string;
  choice?: string;
};

test("check observes the original ticket without publishing, rebasing or returning notes", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "check-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const requests: RequestInit[] = [];
      let fault: Response | undefined;
      const observe =
        (send: Transport): Transport =>
        async (url, init) => {
          requests.push(init);
          return fault ?? send(url, init);
        };
      const startAdapter = () =>
        serveLab(dir, worker.account, observe(ios), observe(web));
      let app = await startAdapter();
      try {
        const post = async (data: LabFixture, status = 200) => {
          const res = await fetch(app.origin + "/lab", {
            method: "POST",
            headers: { "content-type": "application/json", "x-blood-lab": "1" },
            body: JSON.stringify(data),
          });
          assert.equal(res.status, status);
          return status === 503 ? res.text() : res.json();
        };
        const phone = ready(await post({ client: "ios", action: "open" }));
        const browser = ready(await post({ client: "web", action: "open" }));
        const original = await pull(ios, worker.account);
        const check = { client: "ios", action: "check", base: phone.base };
        requests.length = 0;
        for (const extra of [
          { nodes: phone.nodes },
          { commands: [] },
          { text: "private" },
          { base: "bad" },
        ])
          failed(await post({ ...check, ...extra }, 400));
        assert.deepEqual(await post({ ...check, client: "web" }), {
          state: "expired",
        });
        assert.equal(requests.length, 0);
        assert.deepEqual(await post(check), { state: "unchanged" });
        assert.equal(requests.length, 1);
        const headers = new Headers(requests[0]?.headers);
        assert.equal(headers.get("x-dotflowy-account"), worker.account);
        assert.equal(headers.get("x-dotflowy-timeline"), original.timeline);
        assert.equal(headers.get("x-dotflowy-since"), String(original.seq));
        // A restore can reuse the sequence. A failed read proves nothing.
        fault = Response.json({ ...original, timeline: crypto.randomUUID() });
        assert.deepEqual(await post(check), { state: "changed" });
        fault = new Response(null, { status: 503 });
        assert.equal(await post(check, 503), "");
        fault = undefined;
        assert.deepEqual(await post(check), { state: "unchanged" });
        assert(requests.every((r) => r.method === "GET" && r.body == null));

        const edit = (text: string) =>
          phone.nodes.map((n) => (n.id === "10" ? { ...n, text } : n));
        const saved = ready(
          await post({
            client: "web",
            action: "sync",
            base: browser.base,
            nodes: edit("peer"),
          }),
        );
        requests.length = 0;
        assert.deepEqual(await post(check), { state: "changed" });
        assert.deepEqual(await post(check), { state: "changed" });
        assert.deepEqual(
          await post({ ...check, client: "web", base: saved.base }),
          { state: "unchanged" },
        );
        assert.equal(requests.length, 3);
        assert(requests.every((r) => r.method === "GET" && r.body == null));
        const review = conflict(
          await post({ ...check, action: "sync", nodes: edit("mine") }),
        );
        assert.equal(review.server, "peer");
        assert.equal(review.mine, "mine");
        const latest = await pull(web, worker.account);
        assert.equal(latest.seq, original.seq + 1);
        await app.close();
        app = await startAdapter();
        requests.length = 0;
        assert.deepEqual(
          await post({ ...check, client: "web", base: saved.base }),
          { state: "expired" },
        );
        assert.equal(requests.length, 0);
        assert.deepEqual(await pull(web, worker.account), latest);
      } finally {
        await app.close();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true });
  }
}, 60_000);

test("loopback lab: two real sessions, immutable bases, conflict replay, retry and remote deletion", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "http-test-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const snapshot = () => pull(web, worker.account);
      const attempts: string[] = [];
      let loseAck = false;
      const app = await serveLab(
        dir,
        worker.account,
        async (url, init) => {
          const res = await ios(url, init);
          if (init.method === "PATCH") {
            attempts.push(Schema.decodeUnknownSync(Schema.String)(init.body));
            if (res.ok && loseAck) {
              loseAck = false;
              return new Response(null, { status: 200 });
            }
          }
          return res;
        },
        web,
        0,
      );
      try {
        const { origin } = app;
        assert.notEqual(origin, "http://127.0.0.1:4767");
        const endpoint = origin + "/lab";
        const headers = {
          "content-type": "application/json; charset=utf-8",
          "X-Blood-Lab": "1",
        };
        async function post(client: "ios" | "web", payload: Payload) {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: client === "web" ? { ...headers, origin } : headers,
            body: JSON.stringify({ client, ...payload }),
          });
          assert.equal(res.status, 200, await res.clone().text());
          return res.json();
        }
        const open = async (client: "ios" | "web") =>
          ready(await post(client, { action: "open" }));
        const page = await fetch(origin + "/?pilot&local");
        assert.equal(page.status, 200);
        assert.match(
          page.headers.get("content-security-policy") ?? "",
          /connect-src 'self'/,
        );
        assert.match(await page.text(), /editor\.wasm/);
        const wasm = await fetch(origin + "/editor.wasm");
        assert.equal(wasm.headers.get("content-type"), "application/wasm");
        assert(WebAssembly.validate(await wasm.arrayBuffer()));
        assert.equal((await fetch(origin + "/lab.js")).status, 200);
        assert.equal((await fetch(origin + "/server.ts")).status, 404);
        assert.equal((await fetch(origin + "/api/nodes")).status, 404);
        assert.equal((await fetch(endpoint)).status, 405);
        const body = JSON.stringify({ client: "web", action: "open" });
        for (const [override, status] of [
          [{ origin: "http://localhost:4767" }, 403],
          [{ origin: "null" }, 403],
          [{ "X-Blood-Lab": "" }, 403],
          [{ "content-type": "text/plain" }, 415],
        ] as const) {
          const denied = await fetch(endpoint, {
            method: "POST",
            body,
            headers: { ...headers, ...override },
          });
          assert.equal(denied.status, status);
          failed(await denied.json());
        }
        const bad = await fetch(endpoint, {
          method: "POST",
          headers,
          body: "{}",
        });
        assert.equal(bad.status, 400);
        failed(await bad.json());

        const [phone, browser] = await Promise.all([open("ios"), open("web")]);
        assert.notEqual(phone.base, browser.base);
        assert.deepEqual(phone.nodes, browser.nodes);
        assert.equal(phone.nodes.length, 8);
        const source = "n_ab_12";
        assert.equal(
          phone.nodes.find((n) => n.id === "alias")?.mirrorOf,
          source,
        );
        assert.equal(phone.nodes.find((n) => n.id === "archive")?.locked, true);
        assert.equal(phone.nodes.find((n) => n.id === "10")?.parentId, source);
        assert.equal(text(phone.nodes, "child-☁"), "Read [[n_ab_12]] here");
        const type = editor();
        const local = type(phone.nodes, source, " phone");
        const other = type(browser.nodes, "10", " browser");
        assert(local && other);
        const submit = { action: "sync", base: phone.base, nodes: local };
        const initial = await snapshot();
        // Another session's base, like one from before a restart, is unknown.
        assert.deepEqual(await post("web", submit), {
          state: "error",
          code: "reopen",
          message:
            "This copy can no longer sync. Keep your edits and open the shared test outline again.",
        });
        for (const id of ["alias", "archive", "field", "child-☁"]) {
          failed(
            await post("ios", {
              ...submit,
              nodes: local.map((n) =>
                n.id === id ? { ...n, text: "not writable" } : n,
              ),
            }),
          );
        }
        failed(await post("ios", { ...submit, nodes: local.slice(1) }));
        failed(
          await post("ios", {
            ...submit,
            nodes: local.map((n) => ({ ...n, collapsed: true })),
          }),
        );
        assert.deepEqual(await snapshot(), initial);

        const browserSaved = ready(
          await post("web", {
            action: "sync",
            base: browser.base,
            nodes: other,
          }),
        );
        loseAck = true;
        failed(await post("ios", submit));
        const committed = await snapshot();
        assert.equal(committed.seq, initial.seq + 2);
        assert.equal(text(committed.nodes, source), "Field notes 🌙 phone");
        const sends = attempts.length;
        assert.deepEqual(
          await post("ios", { action: "check", base: phone.base }),
          { state: "changed" },
        );
        assert.equal(
          attempts.length,
          sends,
          "checking must not drain the outbox",
        );
        const merged = ready(
          await post("ios", { ...submit, nodes: [...local].reverse() }),
        );
        assert.equal(
          text(merged.nodes, "10"),
          "Pack the telescope\n東京 · café browser",
        );
        assert.equal(text(merged.nodes, source), "Field notes 🌙 phone");
        assert.equal(attempts.at(-1), attempts.at(-2));
        ready(await post("ios", submit));
        assert.deepEqual(await snapshot(), committed);
        console.log(
          "Loopback, static assets, session-bound snapshots, locked and mirror rows, independent merge and exact lost-ack retry passed",
        );

        const peer = type(browserSaved.nodes, source, " remote");
        assert(peer);
        const stale = { action: "sync", base: browserSaved.base, nodes: peer };
        const preview = conflict(await post("web", stale));
        assert.equal(preview.server, "Field notes 🌙 phone");
        assert.equal(preview.mine, "Field notes 🌙 remote");
        assert(preview.canKeep);
        const resolve = {
          ...stale,
          action: "resolve",
          review: preview.review,
          choice: "keep-mine",
        };
        failed(await post("web", { ...resolve, nodes: browserSaved.nodes }));
        const newer = type(merged.nodes, source, " again");
        assert(newer);
        ready(
          await post("ios", {
            action: "sync",
            base: merged.base,
            nodes: newer,
          }),
        );
        const renewed = conflict(await post("web", resolve));
        assert.notEqual(renewed.review, preview.review);
        assert.equal(renewed.server, "Field notes 🌙 phone again");
        assert.deepEqual(await post("web", resolve), {
          state: "error",
          message:
            "This review is out of date. Sync the shared test outline again to compare the latest versions.",
        });
        const resumed = conflict(await post("web", stale));
        const keep = { ...resolve, review: resumed.review };
        const kept = ready(await post("web", keep));
        assert.equal(text(kept.nodes, source), "Field notes 🌙 remote");
        const afterKeep = await snapshot();
        ready(await post("web", keep));
        ready(await post("web", stale));
        assert.deepEqual(await snapshot(), afterKeep);
        failed(await post("web", { ...keep, choice: "use-server" }));

        // If iOS lost the ready response from the lab itself, retrying must
        // not replay the retired write or silently discard its local text.
        const superseded = conflict(await post("ios", submit));
        assert.equal(superseded.mine, "Field notes 🌙 phone");
        assert.equal(superseded.server, "Field notes 🌙 remote");
        assert.deepEqual(await snapshot(), afterKeep);

        const left = await open("ios");
        const right = await open("web");
        function pair(nodes: readonly Node[], suffix: string) {
          const one = type(nodes, source, suffix);
          assert(one);
          const two = type(one, "10", suffix);
          assert(two);
          return two;
        }
        const theirs = ready(
          await post("web", {
            action: "sync",
            base: right.base,
            nodes: pair(right.nodes, " W"),
          }),
        );
        const mine = {
          action: "sync",
          base: left.base,
          nodes: left.nodes.map((n) =>
            n.id === source || n.id === "10" ? { ...n, text: "Same text" } : n,
          ),
        };
        const c1 = conflict(await post("ios", mine));
        const choose = { ...mine, action: "resolve", choice: "use-server" };
        const c2 = conflict(
          await post("ios", { ...choose, review: c1.review }),
        );
        assert.equal(c1.mine, "Same text");
        assert.equal(c2.mine, "Same text");
        assert.deepEqual([c1.note, c2.note].sort(), ["10", source]);
        assert.equal(c1.server, text(theirs.nodes, c1.note));
        assert.equal(c2.server, text(theirs.nodes, c2.note));
        const end = ready(await post("ios", { ...choose, review: c2.review }));
        assert.deepEqual(end.nodes, theirs.nodes);
        assert.deepEqual(ready(await post("ios", mine)).nodes, theirs.nodes);
        const different = conflict(
          await post("ios", {
            ...submit,
            action: "resolve",
            review: superseded.review,
            choice: "use-server",
          }),
        );
        assert.equal(different.server, "Field notes 🌙 remote W");
        ready(
          await post("ios", {
            ...submit,
            action: "resolve",
            review: different.review,
            choice: "use-server",
          }),
        );
        console.log(
          "Stale review refreshed, Keep mine replayed safely, consecutive Use server decisions survived re-sync",
        );

        // Cancel is local: the next sync carries a revised book, not a choice.
        const copy = await open("ios");
        async function peerEdit(suffix: string) {
          const book = await open("web");
          const nodes = type(book.nodes, source, suffix);
          assert(nodes);
          return ready(
            await post("web", { action: "sync", base: book.base, nodes }),
          );
        }
        await peerEdit(" peer");
        const draft = {
          action: "sync",
          base: copy.base,
          nodes: pair(copy.nodes, " draft"),
        };
        const canceled = conflict(await post("ios", draft));
        const sibling = text(copy.nodes, "10") + " draft";
        assert.equal(text((await snapshot()).nodes, "10"), sibling);
        const sent = attempts.length;
        const newerPeer = await peerEdit(" newer");
        const beforeReview = await snapshot();
        const revisedNodes = type(draft.nodes, source, " revised");
        assert(revisedNodes);
        const revised = { ...draft, nodes: revisedNodes };
        const revision = conflict(await post("ios", revised));
        assert.equal(canceled.note, source);
        assert.equal(revision.note, source);
        assert.notEqual(revision.review, canceled.review);
        assert.equal(revision.mine, canceled.mine + " revised");
        assert.equal(revision.server, text(newerPeer.nodes, source));
        const obsolete = {
          ...draft,
          action: "resolve",
          review: canceled.review,
          choice: "keep-mine",
        };
        failed(await post("ios", obsolete));
        failed(await post("ios", { ...obsolete, nodes: revisedNodes }));
        assert.deepEqual(await post("ios", draft), retired);
        assert.deepEqual(await snapshot(), beforeReview);
        assert.equal(attempts.length, sent);

        // An explicit revert to the original text is still an edit relative
        // to the canceled draft. Don't drop it or restore it over a peer.
        const revertedNodes = type(copy.nodes, "10", " draft");
        assert(revertedNodes);
        const reverted = { ...draft, nodes: revertedNodes };
        const undo = conflict(await post("ios", reverted));
        assert.equal(undo.mine, text(copy.nodes, source));
        assert.equal(undo.server, revision.server);
        failed(
          await post("ios", {
            ...obsolete,
            nodes: revisedNodes,
            review: revision.review,
          }),
        );
        assert.deepEqual(await post("ios", revised), retired);
        assert.equal(attempts.length, sent);
        assert.deepEqual(await snapshot(), beforeReview);

        const finalNodes = type(revertedNodes, source, " final");
        assert(finalNodes);
        const finalDraft = { ...draft, nodes: finalNodes };
        const finalReview = conflict(await post("ios", finalDraft));
        assert.equal(finalReview.mine, text(copy.nodes, source) + " final");
        const accept = {
          ...obsolete,
          nodes: finalNodes,
          review: finalReview.review,
        };
        loseAck = true;
        failed(await post("ios", accept));
        const saved = await snapshot();
        assert.equal(saved.seq, beforeReview.seq + 1);
        assert.equal(text(saved.nodes, source), finalReview.mine);
        assert.equal(text(saved.nodes, "10"), sibling);
        assert.equal(attempts.length, sent + 1);
        const tooSoon = type(finalNodes, source, " unconfirmed");
        assert(tooSoon);
        assert.deepEqual(await post("ios", { ...draft, nodes: tooSoon }), {
          state: "error",
          code: "reopen",
          message:
            "Retry sync with the same edits you last sent to the shared test outline.",
        });
        await peerEdit(" after commit");
        const afterLoss = await snapshot();
        const recovered = conflict(await post("ios", finalDraft));
        assert.equal(recovered.note, source);
        assert.equal(recovered.mine, finalReview.mine);
        assert.equal(recovered.server, finalReview.mine + " after commit");
        assert.equal(attempts.length, sent + 2);
        assert.equal(attempts.at(-1), attempts.at(-2));
        const latest = ready(
          await post("ios", {
            ...accept,
            review: recovered.review,
            choice: "use-server",
          }),
        );
        assert.deepEqual(latest.nodes, afterLoss.nodes);
        ready(await post("ios", accept));
        assert.deepEqual(await post("ios", draft), retired);
        assert.deepEqual(await post("ios", reverted), retired);
        assert.equal(attempts.length, sent + 2);
        assert.deepEqual(await snapshot(), afterLoss);
        console.log(
          "Canceled review: changed and reverted drafts, stale requests, saved sibling and exact Keep mine lost-ack replay passed",
        );

        // Delete the last child directly through the private Worker fixture.
        // There is intentionally no public delete or reset endpoint.
        const edited = type(end.nodes, "01", " local");
        assert(edited);
        const removed = await web("/api/nodes", {
          method: "DELETE",
          headers: {
            "x-dotflowy-expected-account": worker.account,
            "x-dotflowy-timeline": initial.timeline,
            "x-dotflowy-numbered": "true",
          },
          body: JSON.stringify({ ids: ["01"] }),
        });
        assert.equal(removed.status, 200);
        const gone = { action: "sync", base: end.base, nodes: edited };
        const deletion = conflict(await post("ios", gone));
        assert.equal(deletion.note, "01");
        assert.equal(deletion.server, null);
        assert.equal(deletion.canKeep, false);
        const decide = { ...gone, action: "resolve", review: deletion.review };
        failed(await post("ios", { ...decide, choice: "keep-mine" }));
        const last = ready(
          await post("ios", { ...decide, choice: "use-server" }),
        );
        assert.equal(text(last.nodes, "01"), undefined);
        assert.deepEqual((await snapshot()).nodes, last.nodes);
        console.log(
          "Remote deletion: preserved local text, no resurrection, explicit discard returned fresh outline",
        );
      } finally {
        await app.close();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true });
  }
}, 60_000);

test("ordered sync: mixed replay, explicit append, competing placements and blocked suffixes", async () => {
  const dir = await mkdtemp(join(import.meta.dir, "mixed-"));
  try {
    const worker = await start(dir);
    try {
      const [ios, web] = await Promise.all([worker.login(), worker.login()]);
      const read = () => pull(web, worker.account);
      const writes: { method: string; body: string; status: number }[] = [];
      let drop = false;
      const track =
        (request: Transport): Transport =>
        async (url, init) => {
          const res = await request(url, init);
          if (init.method && init.method !== "GET") {
            assert(isString(init.body));
            writes.push({
              method: init.method,
              body: init.body,
              status: res.status,
            });
            if (drop && init.method === "POST" && res.ok) {
              drop = false;
              throw new Error("Lost POST reply after Worker commit");
            }
          }
          return res;
        };
      const app = await serveLab(
        dir,
        worker.account,
        track(ios),
        track(web),
        0,
      );
      try {
        writes.length = 0;
        const send = async (
          client: "ios" | "web",
          data: LabFixture,
          status = 200,
        ) => {
          const res = await fetch(app.origin + "/lab", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Blood-Lab": "1",
              origin: app.origin,
            },
            body: JSON.stringify({ client, ...data }),
          });
          assert.equal(res.status, status, await res.clone().text());
          return res.json();
        };
        const open = async (client: "ios" | "web") =>
          ready(await send(client, { action: "open" }));
        const reopen = Schema.decodeUnknownSync(
          Schema.Struct({
            state: Schema.Literal("error"),
            code: Schema.Literal("reopen"),
            message: Schema.NonEmptyString,
          }),
        );
        const [a, b, c, d] = await Promise.all([
          open("ios"),
          open("web"),
          open("web"),
          open("web"),
        ]);
        const base = await read();
        const first = { kind: "text", id: "10", text: "offline α" };
        const move = { kind: "move", id: "10", to: "01" };
        const last = { ...first, text: "finished ⚡" };
        const nodes = a.nodes.map((n) =>
          n.id === "10"
            ? { ...n, text: last.text, parentId: "01" }
            : n.id === "01"
              ? { ...n, prevSiblingId: null }
              : n,
        );
        const batch = {
          action: "sync",
          base: a.base,
          commands: [first, move, last],
          nodes,
        };
        reopen(await send("web", batch));
        failed(
          await send(
            "ios",
            { ...batch, commands: [{ ...move, place: "before" }] },
            400,
          ),
        );
        failed(
          await send(
            "ios",
            { ...batch, commands: [{ kind: "move", id: "10" }] },
            400,
          ),
        );
        failed(await send("ios", { action: "sync", base: a.base, nodes }));
        reopen(
          await send("ios", {
            action: "sync",
            base: a.base,
            commands: [{ kind: "move", id: "alias", to: "01" }],
            nodes: a.nodes.map((n) =>
              n.id === "alias"
                ? { ...n, parentId: "01", prevSiblingId: null }
                : n.id === "archive"
                  ? { ...n, prevSiblingId: "n_ab_12" }
                  : n,
            ),
          }),
        );
        for (const to of [
          "n_ab_12",
          "archive",
          "field",
          "alias",
          "10",
          "missing",
        ]) {
          reopen(
            await send("ios", {
              ...batch,
              commands: [first, { ...move, to }, last],
            }),
          );
        }
        for (const wrong of [
          nodes.slice(1),
          [...nodes, ...nodes],
          nodes.map((n) => (n.id === "01" ? { ...n, prevSiblingId: "10" } : n)),
          nodes.map((n) => (n.id === "alias" ? { ...n, text: "hidden" } : n)),
          nodes.map((n) => (n.id === "10" ? { ...n, completed: true } : n)),
        ])
          reopen(await send("ios", { ...batch, nodes: wrong }));
        assert.equal(writes.length, 0);
        assert.deepEqual(await read(), base);

        drop = true;
        failed(await send("ios", batch));
        const moved = await read();
        assert.equal(moved.seq, base.seq + 2);
        assert.equal(text(moved.nodes, "10"), first.text);
        assert.equal(moved.nodes.find((n) => n.id === "10")?.parentId, "01");
        assert.equal(
          moved.nodes.find((n) => n.id === "01")?.prevSiblingId,
          null,
        );
        // Same final book, different history. Nor can the old text route
        // drain or bypass an unconfirmed structural request.
        reopen(await send("ios", { ...batch, commands: [move, last] }));
        reopen(
          await send("ios", { action: "sync", base: a.base, nodes: a.nodes }),
        );
        assert.equal(writes.length, 2);
        const peer = {
          action: "sync",
          base: b.base,
          commands: [
            { kind: "text", id: "01", text: "peer follower" },
            { kind: "move", id: "01", to: null },
          ],
          nodes: b.nodes.map((n) =>
            n.id === "01"
              ? {
                  ...n,
                  text: "peer follower",
                  parentId: null,
                  prevSiblingId: "field",
                }
              : n,
          ),
        };
        const remote = ready(await send("web", peer));
        assert.equal(
          remote.nodes.find((n) => n.id === "01")?.prevSiblingId,
          "field",
        );
        assert.equal(remote.nodes.find((n) => n.id === "10")?.parentId, "01");
        const merged = ready(
          await send("ios", { ...batch, nodes: [...nodes].reverse() }),
        );
        const saved = await read();
        assert.equal(saved.seq, base.seq + 5);
        assert.deepEqual(merged.nodes, saved.nodes);
        assert.equal(text(saved.nodes, "10"), last.text);
        assert.equal(text(saved.nodes, "01"), "peer follower");
        assert.deepEqual(
          writes.map((w) => w.method),
          ["PATCH", "POST", "PATCH", "POST", "POST", "PATCH"],
        );
        assert.deepEqual(writes[1], writes[4]);
        assert.deepEqual(ready(await send("ios", batch)).nodes, saved.nodes);
        assert.equal(writes.length, 6);

        // The original web snapshots predate the iOS move. The Worker
        // refuses that old placement even though the requested tail exists.
        const stale = {
          action: "sync",
          base: c.base,
          commands: [
            { kind: "text", id: "n_ab_12", text: "saved prefix" },
            { ...move, to: null },
            { ...last, text: "blocked suffix" },
          ],
          nodes: c.nodes.map((n) =>
            n.id === "n_ab_12"
              ? { ...n, text: "saved prefix" }
              : n.id === "10"
                ? {
                    ...n,
                    parentId: null,
                    prevSiblingId: "field",
                    text: "blocked suffix",
                  }
                : n.id === "01"
                  ? { ...n, prevSiblingId: null }
                  : n,
          ),
        };
        reopen(await send("web", stale));
        reopen(await send("web", stale));
        assert.deepEqual(
          writes.slice(6).map((w) => [w.method, w.status]),
          [
            ["PATCH", 200],
            ["POST", 409],
          ],
        );
        const stopped = await read();
        assert.equal(stopped.seq, saved.seq + 1);
        assert.equal(text(stopped.nodes, "n_ab_12"), "saved prefix");
        assert.equal(text(stopped.nodes, "10"), last.text);
        assert.equal(stopped.nodes.find((n) => n.id === "10")?.parentId, "01");
        const textConflict = { ...batch, base: d.base };
        reopen(await send("web", textConflict));
        reopen(await send("web", textConflict));
        assert.deepEqual(
          writes.slice(8).map((w) => [w.method, w.status]),
          [["PATCH", 409]],
        );
        assert.deepEqual(await read(), stopped);

        // A new base remains usable. A lost ready reply on the original
        // base cannot hide a later peer relocation or issue another POST.
        const fresh = await open("web");
        const returned = ready(
          await send("web", {
            action: "sync",
            base: fresh.base,
            commands: [{ ...move, to: "n_ab_12" }],
            nodes: fresh.nodes.map((n) =>
              n.id === "10" ? { ...n, parentId: "n_ab_12" } : n,
            ),
          }),
        );
        reopen(await send("ios", batch));
        assert.deepEqual((await read()).nodes, returned.nodes);
        assert.equal(writes.length, 10);
        console.log(
          `Mixed POST lost at ${moved.seq}; exactly one replay, merged at ${saved.seq}; stale move saved only its prefix at ${stopped.seq}`,
        );
      } finally {
        await app.close();
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("a restarted lab rejects the previous account's frozen move; a refused lock cannot be retried after unlock", async () => {
  let frozen: LabFixture | undefined;
  for (const restarting of [false, true]) {
    const dir = await mkdtemp(join(import.meta.dir, "restart-"));
    try {
      const worker = await start(dir);
      try {
        const [ios, web] = await Promise.all([worker.login(), worker.login()]);
        const statuses: number[] = [];
        const app = await serveLab(
          dir,
          worker.account,
          ios,
          async (url, init) => {
            if (init.method !== "POST") return web(url, init);
            const headers = new Headers(init.headers);
            assert.equal(headers.get("x-dotflowy-account"), worker.account);
            if (!restarting)
              headers.set("x-dotflowy-account", crypto.randomUUID());
            const result = await web(url, { ...init, headers });
            statuses.push(result.status);
            return result;
          },
          0,
        );
        try {
          const post = async (data: LabFixture) => {
            const res = await fetch(app.origin + "/lab", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-blood-lab": "1",
              },
              body: JSON.stringify({ client: "web", ...data }),
            });
            assert.equal(res.status, 200);
            return res.json();
          };
          const rejected = Schema.decodeUnknownSync(
            Schema.Struct({
              state: Schema.Literal("error"),
              code: Schema.Literal("reopen"),
            }),
          );
          const book = ready(await post({ action: "open" }));
          const initial = await pull(ios, worker.account);
          const batch = {
            action: "sync",
            base: book.base,
            commands: [{ kind: "move", id: "01", to: "10" }],
            nodes: book.nodes.map((n) =>
              n.id === "01" ? { ...n, parentId: "10", prevSiblingId: null } : n,
            ),
          };
          if (!restarting) {
            failed(await post(batch));
            assert.deepEqual(statuses, [412]);
            assert.deepEqual(await pull(ios, worker.account), initial);
            frozen = batch;
            continue;
          }
          assert(frozen);
          rejected(await post(frozen));
          assert.deepEqual(statuses, []);
          const lock = async (locked: boolean) => {
            const result = await ios("/api/nodes", {
              method: "PATCH",
              headers: {
                "x-dotflowy-expected-account": worker.account,
                "x-dotflowy-timeline": initial.timeline,
                "x-dotflowy-numbered": "true",
              },
              body: JSON.stringify({
                updates: [{ id: "n_ab_12", changes: { locked } }],
              }),
            });
            assert.equal(result.status, 200);
          };
          await lock(true);
          rejected(await post(batch));
          await lock(false);
          rejected(await post(batch));
          assert.deepEqual(statuses, [423]);
          const current = await pull(ios, worker.account);
          assert.equal(current.seq, initial.seq + 2);
          assert.equal(
            current.nodes.find((n) => n.id === "01")?.parentId,
            "n_ab_12",
          );
        } finally {
          await app.close();
        }
      } finally {
        await worker.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}, 60_000);
