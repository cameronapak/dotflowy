/**
 * The real Worker MCP handler serves the built CLI over loopback. CLI-only
 * negative cases stay in cli/test/process.test.ts against fixtures.
 */

import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { permissionsFor } from "../src/data/permissions";
import { buildTreeIndex, childrenOf, createNode } from "../src/data/tree";
import { handleMcp } from "../worker/mcp";
import { type FakeStore, makeStore } from "../worker/mcp-store-fixture";

const executable = resolve(import.meta.dir, "../cli/dist/main.js");
const token = "contract-token-7f3a";

function loopback(
  fake: FakeStore,
  scope: "read" | "write",
  options: { beforeCall?: (count: number) => void; loseReceipt?: boolean } = {},
) {
  if (!existsSync(executable))
    throw new Error("Build the CLI first: bun run test:contract");
  const calls: unknown[] = [];
  let lostReceipt: unknown;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${token}`);
      const body = Schema.decodeUnknownSync(
        Schema.Struct({
          method: Schema.String,
          params: Schema.optional(Schema.Json),
        }),
      )(await request.clone().json());
      if (body.method === "tools/call") {
        calls.push(body.params);
        options.beforeCall?.(calls.length);
      }
      const response = await Effect.runPromise(
        handleMcp(
          request,
          fake.store,
          permissionsFor({
            plan: "unlimited",
            admin: false,
            scope,
            legacyLeaf: false,
          }),
        ),
      );
      // Lose the first tool response body only. Keep listening for replays:
      // a repeated move can be a no-op and leave the batch count unchanged.
      if (
        options.loseReceipt &&
        body.method === "tools/call" &&
        calls.length === 1
      ) {
        lostReceipt = await response.json();
        return new Response(null, { status: response.status });
      }
      return response;
    },
  });
  const run = async (...args: string[]) => {
    const child = Bun.spawn(
      ["node", executable, "--server", server.url.origin, ...args, "--json"],
      {
        env: {
          ...process.env,
          DOTFLOWY_TOKEN: token,
          DOTFLOWY_NO_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr, lostReceipt };
  };
  return { server, calls, run };
}

test("the built CLI separates the creating app from the original service", async () => {
  const { server, run } = loopback(makeStore(), "write");
  try {
    const saved = await run(
      "add",
      "Receipt",
      "--source-app",
      "Muse",
      "--source-service",
      "Gmail",
      "--yes",
    );
    expect(saved.stdout).toContain("1 service only");
    const found = await run(
      "search",
      "from:muse source:gmail -has:source-link",
    );
    expect(JSON.parse(found.stdout).structuredContent.nodes).toMatchObject([
      { text: "Receipt" },
    ]);
    const url = "https://team.slack.com/archives/C123/p1234567890123456";
    const linked = await run("add", "Decision", "--source-url", url, "--yes");
    expect(linked.stdout).toContain("1 linked");
    expect(linked.stdout).not.toContain(url);
    const web = await run("search", "source:web has:source-link");
    expect(JSON.parse(web.stdout).structuredContent.nodes).toMatchObject([
      { text: "Decision" },
    ]);
    expect(web.stdout).not.toContain(url);
  } finally {
    server.stop(true);
  }
});

test("read-only CLI sources returns reusable queries for distinct creators, not mirror authors", async () => {
  const fake = makeStore([
    createNode({ id: "a", origin: "dots", collapsed: true }),
    createNode({ id: "b", parentId: "a", origin: "My Assistant" }),
    createNode({
      id: "c",
      parentId: "a",
      prevSiblingId: "b",
      origin: "my assistant",
    }),
    createNode({ id: "d", prevSiblingId: "a", origin: "Muse", mirrorOf: "a" }),
    createNode({ id: "e", prevSiblingId: "d", origin: "Apple Shortcut" }),
    createNode({ id: "f", prevSiblingId: "e" }),
  ]);
  const { server, run } = loopback(fake, "read");
  try {
    const listed = await run("sources");
    expect(listed.code).toBe(0);
    const { sources } = JSON.parse(listed.stdout).structuredContent;
    expect(sources).toEqual([
      { name: "Dots", query: "from:dots" },
      { name: "My Assistant", query: 'from:"my assistant"' },
      { name: "Apple Shortcut", query: "from:shortcut" },
    ]);
    const found = await run("search", sources[1].query);
    expect(JSON.parse(found.stdout).structuredContent.nodes).toMatchObject([
      { id: "b" },
      { id: "c" },
    ]);
    expect(fake.batches).toHaveLength(0);
  } finally {
    server.stop(true);
  }
});

test("built CLI continues a scoped outline through --args after an unrelated edit", async () => {
  const fake = makeStore([
    createNode({ id: "branch" }),
    ...Array.from({ length: 500 }, (_, i) =>
      createNode({
        id: `child${i}`,
        parentId: "branch",
        prevSiblingId: i ? `child${i - 1}` : null,
      }),
    ),
  ]);
  const { server, run } = loopback(fake, "read");
  try {
    const first = await run("outline", "branch");
    const cursor = JSON.parse(first.stdout).structuredContent.nextCursor;
    expect(cursor).toBeString();
    fake.nodes.set(
      "other",
      createNode({ id: "other", prevSiblingId: "branch" }),
    );
    const last = await run(
      "outline",
      "branch",
      "--args",
      JSON.stringify({ cursor }),
    );
    expect(last.code).toBe(0);
    expect(JSON.parse(last.stdout).structuredContent).toEqual({
      text: "  - (empty) (id: child499)",
      nextCursor: null,
    });
  } finally {
    server.stop(true);
  }
});

test("built CLI search --all reads every real search_nodes page", async () => {
  const fake = makeStore([
    createNode({ id: "p", text: "Project ||hidden-parent||" }),
    createNode({ id: "other", text: "Ship elsewhere", prevSiblingId: "p" }),
    ...[0, 1, 2].map((i) =>
      createNode({
        id: `t${i}`,
        parentId: "p",
        prevSiblingId: i === 0 ? null : `t${i - 1}`,
        text: `Ship ${i} ||secret-${i}||`,
        origin: i === 1 ? "Amp" : null,
        // A numbered node is never a task.
        isTask: i !== 1,
        kind: i === 1 ? "numbered" : null,
      }),
    ),
  ]);
  let changeAfterFirstPage = false;
  const { server, calls, run } = loopback(fake, "read", {
    beforeCall(count) {
      if (changeAfterFirstPage && count === 2)
        fake.nodes.set(
          "late",
          createNode({
            id: "late",
            text: "Ship late",
            parentId: "p",
            prevSiblingId: "t2",
          }),
        );
    },
  });
  const search = () =>
    run("search", "ship", "--node", "p", "--limit", "2", "--all");
  const row = (id: string, text: string, kind: "numbered" | null) => ({
    id,
    text,
    kind,
    isTask: kind === null,
    completed: false,
    locked: false,
    mirrorOf: null,
    path: ["Project [spoiler]"],
  });
  try {
    const all = await search();
    expect(all.stderr).toBe("");
    expect(all.code).toBe(0);
    expect(JSON.parse(all.stdout)).toEqual({
      content: [
        {
          type: "text",
          text: [
            '- [ ] "Ship 0 [spoiler]" (id: t0) — in: Project [spoiler]',
            '- "Ship 1 [spoiler]" (id: t1, numbered) — in: Project [spoiler]',
            '- [ ] "Ship 2 [spoiler]" (id: t2) — in: Project [spoiler]',
          ].join("\n"),
        },
      ],
      structuredContent: {
        nodes: [
          row("t0", "Ship 0 [spoiler]", null),
          row("t1", "Ship 1 [spoiler]", "numbered"),
          row("t2", "Ship 2 [spoiler]", null),
        ],
        nextCursor: null,
      },
    });
    expect(all.stdout).not.toMatch(/secret-|hidden-parent/);
    // Two real pages: the second repeats the scope with the server's cursor.
    expect(calls).toEqual([
      {
        name: "search_nodes",
        arguments: { query: "ship", nodeId: "p", limit: 2, numbered: true },
      },
      {
        name: "search_nodes",
        arguments: {
          query: "ship",
          nodeId: "p",
          limit: 2,
          cursor: expect.any(String),
          numbered: true,
        },
      },
    ]);

    const amp = await run("search", "from:AMP ship");
    expect(JSON.parse(amp.stdout).structuredContent.nodes).toEqual([
      row("t1", "Ship 1 [spoiler]", "numbered"),
    ]);

    fake.kv.set("2026-06-29", { key: "2026-06-29", nodeId: "p" });
    const dated = await run(
      "search",
      "is:todo -is:complete",
      "--args",
      '{"startDate":"2026-06-01","endDate":"2026-06-30"}',
      "--limit",
      "1",
      "--all",
    );
    expect(dated.code).toBe(0);
    expect(JSON.parse(dated.stdout).structuredContent.nodes).toEqual([
      expect.objectContaining({ id: "t0", path: ["2026-06-29"] }),
      expect.objectContaining({ id: "t2", path: ["2026-06-29"] }),
    ]);

    const range = '{"startDate":"2026-06-01","endDate":"2026-06-30"}';
    const compact = await run(
      "search",
      "",
      "--args",
      range,
      "--format",
      "compact",
      "--limit",
      "2",
      "--all",
    );
    expect(compact.code).toBe(0);
    const text =
      "## 2026-06-29: Project [spoiler]\n[ ] Ship 0 [spoiler]\n## 2026-06-29\n- Ship 1 [spoiler]\n[ ] Ship 2 [spoiler]";
    expect(JSON.parse(compact.stdout)).toEqual({
      content: [{ type: "text", text }],
      structuredContent: { text, nodes: [], nextCursor: null },
    });
    const count = await run(
      "search",
      "is:todo",
      "--args",
      range,
      "--format",
      "count",
      "--all",
    );
    expect(JSON.parse(count.stdout).structuredContent).toEqual({
      count: 2,
      nodes: [],
      nextCursor: null,
    });

    // The real server's stale-cursor refusal reaches the user unchanged.
    calls.length = 0;
    changeAfterFirstPage = true;
    const stale = await search();
    expect(stale.code).toBe(1);
    expect(stale.stdout).toBe("");
    expect(stale.stderr).toContain("Restart without the cursor.");
    expect(stale.stderr).not.toContain(token);
    expect(calls).toHaveLength(2);
  } finally {
    server.stop(true);
  }
}, 30_000);

test.each(["delivered", "lost"])(
  "built CLI moves siblings once in input order with a %s receipt",
  async (receipt) => {
    const fake = makeStore([
      createNode({ id: "source" }),
      createNode({ id: "dest", prevSiblingId: "source" }),
      createNode({ id: "a", parentId: "source" }),
      createNode({ id: "b", parentId: "source", prevSiblingId: "a" }),
    ]);
    const { server, calls, run } = loopback(fake, "write", {
      loseReceipt: receipt === "lost",
    });
    try {
      const result = await run("move", "b", "a", "--parent", "dest", "--yes");
      expect(calls).toEqual([
        {
          name: "move_nodes",
          arguments: { nodeIds: ["b", "a"], newParentId: "dest" },
        },
      ]);
      expect(fake.batches).toHaveLength(1);
      const tree = buildTreeIndex(await fake.store.getNodes());
      expect(childrenOf(tree, "dest").map((node) => node.id)).toEqual([
        "b",
        "a",
      ]);
      expect(childrenOf(tree, "source")).toEqual([]);
      const content = [{ type: "text", text: expect.stringContaining("dest") }];
      if (receipt === "lost") {
        expect(result.lostReceipt).toMatchObject({ result: { content } });
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toMatch(
          /outcome (may be|is) unknown; inspect the outline before retrying/i,
        );
      } else {
        expect(result.stderr).toBe("");
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout).content).toEqual(content);
      }
    } finally {
      server.stop(true);
    }
  },
  30_000,
);
