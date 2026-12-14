import { expect, test } from "bun:test";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { JsonObject } from "../src/core.js";

import { connect, rpc } from "../src/mcp.js";
import { updateNotice } from "../src/update.js";

const executable = resolve(import.meta.dir, "../dist/main.js");
const cli = async (
  server: string,
  args: string[],
  input?: string,
  token = "test-token",
) => {
  const child = Bun.spawn(["node", executable, "--server", server, ...args], {
    env: { ...process.env, DOTFLOWY_TOKEN: token, NO_COLOR: "1" },
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
};

test("Node executable supports JSON/stdin, future tools, and distinct refusal/plan exit codes", async () => {
  let calls = 0;
  let received: unknown;
  let receivedTool: string | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const authorization = request.headers.get("authorization");
      expect(authorization?.startsWith("Bearer ")).toBe(true);
      const token = authorization?.slice("Bearer ".length) ?? "missing";
      const body = await request.json();
      const result = (value: JsonObject) =>
        Response.json({ jsonrpc: "2.0", id: body.id, result: value });
      if (body.method === "initialize")
        return result({
          protocolVersion: "2025-06-18",
          serverInfo: { name: "fixture" },
        });
      if (body.method === "tools/list")
        return result({
          tools: [
            "future_tool",
            "delete_node",
            "refuse",
            "plan",
            "add_node",
            "submit_feedback",
            "list_my_feedback",
            "list_feedback",
          ].map((name) => ({ name, inputSchema: { type: "object" } })),
        });
      calls++;
      received = body.params.arguments;
      receivedTool = body.params.name;
      if (body.params.name === "refuse")
        return result({
          content: [
            {
              type: "text",
              text: `Rejected bearer ${token} and "${token}"`,
            },
          ],
          structuredContent: {
            authorization: `Bearer ${token}`,
            [token]: "must redact keys too",
            expiresAt: 1234,
            nested: [
              null,
              false,
              17,
              { text: `secret ${token}` },
              [`Bearer ${token}`],
            ],
          },
          isError: true,
        });
      if (body.params.name === "plan")
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32001, message: "Paid plan required" },
        });
      return result({
        content: [{ type: "text", text: "created" }],
        structuredContent: { id: "future-id" },
        extra: "preserved",
      });
    },
  });
  try {
    const args = { nested: [null, false, { text: "hello" }] };
    const result = await cli(
      server.url.origin,
      ["call", "future_tool", "--input", "-", "--json"],
      JSON.stringify(args),
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(received).toEqual(args);
    expect(JSON.parse(result.stdout)).toEqual({
      content: [{ type: "text", text: "created" }],
      structuredContent: { id: "future-id" },
      extra: "preserved",
    });
    for (const args of [
      ["delete", "node"],
      ["call", "delete_node", "--args", '{"nodeId":"node"}'],
    ]) {
      const rejected = await cli(server.url.origin, args);
      expect(rejected.code).toBe(2);
      expect(rejected.stdout).toBe("");
      expect(rejected.stderr).toContain("--yes");
    }
    expect(calls).toBe(1);
    // Node sees a terminal while the parent can still assert on both streams.
    const directory = mkdtempSync(join(tmpdir(), "dotflowy-terminal-"));
    try {
      const terminal = async (args: string[], stdout: boolean) => {
        const preload = `process.stdout.isTTY=${stdout}; process.stderr.isTTY=true;
          const send = globalThis.fetch;
          globalThis.fetch = async (url, options) => String(url) === 'https://registry.npmjs.org/dotflowy/latest'
            ? Response.json({version:'99.0.0'}) : send(url, options);`;
        const child = Bun.spawn(
          [
            "node",
            "--import",
            `data:text/javascript,${encodeURIComponent(preload)}`,
            executable,
            ...args,
          ],
          {
            env: {
              ...process.env,
              CI: "",
              DOTFLOWY_NO_UPDATE_NOTIFIER: "",
              DOTFLOWY_TOKEN: "test-token",
              DOTFLOWY_SERVER: server.url.origin,
              DOTFLOWY_CONFIG_DIR: directory,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        return {
          code: await child.exited,
          stderr: await new Response(child.stderr).text(),
        };
      };
      expect(await terminal(["status"], false)).toEqual({
        code: 0,
        stderr: "",
      });
      expect(await terminal(["status", "--json"], true)).toEqual({
        code: 0,
        stderr: "",
      });
      const refusal = await terminal(["call", "refuse"], true);
      expect(refusal.code).toBe(4);
      expect(refusal.stderr).not.toContain("is available");
      expect(readdirSync(directory)).toEqual([]);
      expect((await terminal(["status"], true)).stderr).toContain(
        "dotflowy 99.0.0 is available",
      );
      expect(await terminal(["status"], true)).toEqual({ code: 0, stderr: "" });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    expect(
      (await cli(server.url.origin, ["delete", "node", "--yes"])).code,
    ).toBe(0);
    const refused = await cli(server.url.origin, ["call", "refuse", "--json"]);
    expect(refused.code).toBe(4);
    expect(refused.stdout).not.toContain("test-token");
    expect(JSON.parse(refused.stdout)).toEqual({
      content: [
        {
          type: "text",
          text: 'Rejected bearer [redacted] and "[redacted]"',
        },
      ],
      structuredContent: {
        authorization: "Bearer [redacted]",
        "[redacted]": "must redact keys too",
        expiresAt: 1234,
        nested: [
          null,
          false,
          17,
          { text: "secret [redacted]" },
          ["Bearer [redacted]"],
        ],
      },
      isError: true,
    });
    const numericRefusal = await cli(
      server.url.origin,
      ["call", "refuse", "--json"],
      undefined,
      "123",
    );
    expect(numericRefusal.code).toBe(4);
    expect(numericRefusal.stdout).not.toContain('"123"');
    expect(JSON.parse(numericRefusal.stdout)).toEqual(
      JSON.parse(refused.stdout),
    );
    const plan = await cli(server.url.origin, ["call", "plan", "--json"]);
    expect(plan.code).toBe(5);
    expect(plan.stdout).toBe("");
    expect(JSON.parse(plan.stderr).error.exitCode).toBe(5);
    const invalid = await cli(server.url.origin, ["add", "a", "b", "--json"]);
    expect(invalid.code).toBe(2);
    expect(invalid.stdout).toBe("");
    expect(
      (await cli(server.url.origin, ["add", "--text-file", "-"], "α\nbeta"))
        .code,
    ).toBe(0);
    expect(received).toEqual({ text: "α\nbeta", sourceApp: "Dotflowy CLI" });
    const numbered = await cli(server.url.origin, [
      "add",
      "step",
      "--kind",
      "numbered",
    ]);
    expect(numbered.code).toBe(0);
    expect(received).toEqual({
      text: "step",
      kind: "numbered",
      sourceApp: "Dotflowy CLI",
    });
    expect(
      (
        await cli(server.url.origin, [
          "feedback",
          "Reviewed report",
          "--kind",
          "bug",
          "--id",
          "feedback-fixture-123",
        ])
      ).code,
    ).toBe(0);
    expect(received).toEqual({
      message: "Reviewed report",
      kind: "bug",
      id: "feedback-fixture-123",
    });
    expect(
      (
        await cli(server.url.origin, [
          "feedback-history",
          "--id",
          "feedback-fixture-123",
          "--kind",
          "bug",
          "--limit",
          "1",
        ])
      ).code,
    ).toBe(0);
    expect(receivedTool).toBe("list_my_feedback");
    expect(received).toEqual({
      id: "feedback-fixture-123",
      kind: "bug",
      limit: 1,
    });
    expect(
      (
        await cli(server.url.origin, [
          "feedback-inbox",
          "--status",
          "open",
          "--limit",
          "17",
        ])
      ).code,
    ).toBe(0);
    expect(received).toEqual({ status: "open", limit: 17 });
  } finally {
    server.stop(true);
  }
}, 30_000);

test("failed writes are never retried and redirects never receive bearer credentials", async () => {
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return new Response("bad", { status: 503 });
    },
  });
  try {
    await expect(
      Effect.runPromise(
        rpc(server.url.origin, "test-token", "tools/call", {}, undefined, true),
      ),
    ).rejects.toThrow("unknown");
    expect(requests).toBe(1);
    const feedbackError = await Effect.runPromise(
      rpc(
        server.url.origin,
        "test-token",
        "tools/call",
        {},
        undefined,
        "feedback",
      ).pipe(Effect.flip),
    );
    expect(feedbackError.message).toContain("same id, kind, and message");
    expect(feedbackError.message).not.toContain("outline");
    expect(requests).toBe(2);
  } finally {
    server.stop(true);
  }
  let leaked = 0;
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      leaked++;
      return Response.json({});
    },
  });
  const redirect = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.redirect(target.url.href, 307);
    },
  });
  try {
    await expect(
      Effect.runPromise(
        rpc(redirect.url.origin, "test-token", "tools/list", {}),
      ),
    ).rejects.toThrow();
    expect(leaked).toBe(0);
  } finally {
    target.stop(true);
    redirect.stop(true);
  }
});

test("validates response IDs and paginates tool discovery", async () => {
  let pages = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.json();
      const envelope = (result: JsonObject) =>
        Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize")
        return envelope({ protocolVersion: "2025-06-18", serverInfo: {} });
      if (body.method === "tools/list") {
        pages++;
        const result: JsonObject = {
          tools: [{ name: `tool${pages}`, inputSchema: {} }],
        };
        if (pages === 1) result.nextCursor = "second";
        return envelope(result);
      }
      return Response.json({ jsonrpc: "2.0", id: "wrong", result: {} });
    },
  });
  try {
    const client = await Effect.runPromise(
      connect(server.url.origin, "test-token"),
    );
    expect((await Effect.runPromise(client.list())).map((t) => t.name)).toEqual(
      ["tool1", "tool2"],
    );
    await expect(
      Effect.runPromise(client.invoke("tool1", {}, false)),
    ).rejects.toThrow("envelope");
    await expect(
      Effect.runPromise(client.invoke("tool1", {}, true)),
    ).rejects.toThrow("outcome may be unknown");
  } finally {
    server.stop(true);
  }
});

test("uncertain-write guidance appears exactly once on writes, whatever the server says, and never on reads", async () => {
  let mode: "rpc" | "http" = "rpc";
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.json();
      if (body.method === "initialize")
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-06-18", serverInfo: {} },
        });
      calls++;
      if (mode === "http") return new Response("bad", { status: 503 });
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        error: {
          code: -32603,
          message: "Write outcome is unknown: unknown node for test-token",
        },
      });
    },
  });
  const guidance = /outcome (may be|is) unknown;/g;
  try {
    const client = await Effect.runPromise(
      connect(server.url.origin, "test-token"),
    );
    const failure = (name: string, write: boolean) =>
      Effect.runPromise(client.invoke(name, {}, write).pipe(Effect.flip));

    const write = await failure("add_node", true);
    expect(write.exitCode).toBe(1);
    expect(write.message).not.toContain("test-token");
    expect(write.message.match(guidance)).toHaveLength(1);
    expect(write.message).toContain("inspect the outline before retrying.");
    expect(write.message).toContain("Nothing was retried.");

    const feedback = await failure("submit_feedback", true);
    expect(feedback.message.match(guidance)).toHaveLength(1);
    expect(feedback.message).toContain("same id, kind, and message");
    expect(feedback.message).not.toContain("outline");

    const read = await failure("search_nodes", false);
    expect(read.exitCode).toBe(1);
    expect(read.message).toBe(
      "Write outcome is unknown: unknown node for [redacted]",
    );

    mode = "http";
    const httpWrite = await failure("add_node", true);
    expect(httpWrite.exitCode).toBe(1);
    expect(httpWrite.message.match(guidance)).toHaveLength(1);
    const httpRead = await failure("search_nodes", false);
    expect(httpRead.message).toBe("Server returned HTTP 503.");
    expect(calls).toBe(5);
  } finally {
    server.stop(true);
  }
});

test("search --all validates and buffers real pages while raw search stays single-page", async () => {
  type Mode =
    | "success"
    | "empty"
    | "stale"
    | "malformed"
    | "repeat"
    | "duplicate";
  let mode: Mode = "success";
  const searchCalls: JsonObject[] = [];
  const node = (id: string) => ({
    id,
    text: `text ${id}`,
    kind: id === "a" ? "numbered" : null,
    isTask: false,
    completed: false,
    locked: false,
    mirrorOf: null,
    path: ["Root", `text ${id}`],
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.json();
      const result = (value: JsonObject) =>
        Response.json({ jsonrpc: "2.0", id: body.id, result: value });
      if (body.method === "initialize")
        return result({ protocolVersion: "2025-06-18", serverInfo: {} });
      if (body.method === "tools/list")
        return result({
          tools: [
            {
              name: "search_nodes",
              inputSchema: {},
              annotations: { readOnlyHint: true },
            },
          ],
        });
      const args: JsonObject = body.params.arguments;
      searchCalls.push(args);
      if (mode === "empty")
        return result({
          content: [{ type: "text", text: 'No nodes match "project".' }],
          structuredContent: { nodes: [], nextCursor: null },
        });
      if (args.cursor === undefined)
        return result({
          content: [
            { type: "text", text: "first body" },
            { type: "text", text: "Continue with cursor second" },
          ],
          structuredContent: { nodes: [node("a")], nextCursor: "second" },
        });
      if (mode === "stale")
        return result({
          content: [
            {
              type: "text",
              text: "Search changed. Restart without the cursor. test-token",
            },
          ],
          isError: true,
        });
      if (mode === "malformed")
        return result({
          content: [{ type: "text", text: "bad" }],
          structuredContent: { nodes: [{ id: "b" }], nextCursor: null },
        });
      return result({
        content: [{ type: "text", text: "second body" }],
        structuredContent: {
          nodes: [node(mode === "duplicate" ? "a" : "b")],
          nextCursor: mode === "repeat" ? "second" : null,
        },
      });
    },
  });
  try {
    const success = await cli(server.url.origin, [
      "search",
      "project",
      "--node",
      "root",
      "--limit",
      "1",
      "--all",
      "--json",
    ]);
    expect(success.code).toBe(0);
    expect(success.stderr).toBe("");
    expect(JSON.parse(success.stdout)).toEqual({
      content: [{ type: "text", text: "first body\nsecond body" }],
      structuredContent: { nodes: [node("a"), node("b")], nextCursor: null },
    });
    expect(searchCalls).toEqual([
      { query: "project", nodeId: "root", limit: 1, numbered: true },
      {
        query: "project",
        nodeId: "root",
        limit: 1,
        cursor: "second",
        numbered: true,
      },
    ]);

    searchCalls.length = 0;
    const raw = await cli(server.url.origin, [
      "call",
      "search_nodes",
      "--args",
      '{"query":"project"}',
      "--json",
    ]);
    expect(raw.code).toBe(0);
    expect(searchCalls).toHaveLength(1);
    expect(JSON.parse(raw.stdout).structuredContent.nextCursor).toBe("second");

    mode = "empty";
    const empty = await cli(server.url.origin, ["search", "project", "--all"]);
    expect(empty.code).toBe(0);
    expect(empty.stdout.trim()).toBe('No nodes match "project".');

    // Only the server's own message is asserted; CLI-authored wording is free to change.
    for (const [failureMode, message] of [
      ["stale", "Restart without the cursor."],
      ["malformed", undefined],
      ["repeat", undefined],
      ["duplicate", undefined],
    ] as const) {
      mode = failureMode;
      searchCalls.length = 0;
      const failed = await cli(server.url.origin, [
        "search",
        "project",
        "--all",
      ]);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toBe("");
      if (message) expect(failed.stderr).toContain(message);
      else expect(failed.stderr).not.toBe("");
      expect(failed.stderr).not.toContain("test-token");
      expect(searchCalls).toHaveLength(2);
    }
  } finally {
    server.stop(true);
  }
}, 30_000);

test("upgrade prints the npm command without a server or credentials", async () => {
  const human = await cli("http://127.0.0.1:9", ["upgrade"], undefined, "");
  expect(human.code).toBe(0);
  expect(human.stdout).toContain("npm install --global dotflowy@latest");
  const json = await cli("http://127.0.0.1:9", ["upgrade", "--json"]);
  expect(JSON.parse(json.stdout)).toEqual({
    version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    command: "npm install --global dotflowy@latest",
  });
});

test("update notice checks npm once a day, compares versions numerically, and survives outages", async () => {
  let requests = 0;
  let available = true;
  const registry = Object.assign(
    async () => {
      requests++;
      return available
        ? Response.json({ version: "0.10.0" })
        : new Response("down", { status: 503 });
    },
    { preconnect: fetch.preconnect },
  );
  const directory = mkdtempSync(join(tmpdir(), "dotflowy-update-"));
  const check = (current = "0.9.1") =>
    Effect.runPromise(
      updateNotice(directory, current).pipe(
        Effect.provideService(FetchHttpClient.Fetch, registry),
      ),
    );
  const age = (hours: number) => {
    const cache = join(directory, "update-check");
    const date = new Date(Date.now() - hours * 3600000);
    for (const file of readdirSync(cache))
      utimesSync(join(cache, file), date, date);
  };
  try {
    const notices = await Promise.all([check(), check()]);
    expect(notices.filter(Boolean)).toEqual([
      expect.stringContaining("dotflowy 0.10.0 is available"),
    ]);
    age(23);
    expect(await check()).toBeUndefined();
    expect(requests).toBe(1);
    age(25);
    expect(await check()).toContain("0.10.0");
    age(25);
    expect(await check("0.11.0")).toBeUndefined();
    age(25);
    available = false;
    expect(await check()).toBeUndefined();
    expect(await check()).toBeUndefined();
    expect(requests).toBe(4);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
