/**
 * The MCP endpoint (worker/mcp.ts + worker/mcp-tools.ts) against an in-memory
 * `OutlineStore` fake — the same seam the DO stub satisfies in production.
 * Unit-tested here because the whole surface is request/response-pure below
 * auth: JSON-RPC dispatch, the Effect-Schema tool-input gate (the
 * published schema and the enforcing decoder are one value), and the tool
 * handlers' plan->applyBatch flow. e2e can't reach any of it (`seedOutline`
 * mocks the Worker, and MCP has no browser caller).
 */

import { expect, test } from "bun:test";
import { Clock, Effect, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { TestClock } from "effect/testing";

import type { ChangeOp, Node } from "../src/data/wire-schema";
import type { AfterTextWrite, OutlineStore, McpContext } from "./mcp-tools";

import { permissionsFor } from "../src/data/permissions";
import { createNode } from "../src/data/tree";
import { isAdminSession } from "./identity";
import { handleMcp } from "./mcp";
import { makeStore } from "./mcp-store-fixture";
import { SearchPage } from "./search";

test("text-authoring MCP tools notify after commit with old and new source", async () => {
  const { store, nodes } = makeStore();
  const writes: Parameters<AfterTextWrite>[0] = [];
  const notify: AfterTextWrite = (batch) => {
    for (const write of batch)
      expect(nodes.get(write.nodeId)?.text).toBe(write.text);
    writes.push(...batch);
  };
  for (const [name, args] of [
    ["add_node", { text: "https://first.test" }],
    [
      "add_subtree",
      {
        nodes: [
          {
            text: "https://second.test",
            children: [{ text: "https://child.test" }],
          },
        ],
      },
    ],
    ["add_to_today", { date: "2026-10-08", text: "https://today.test" }],
    [
      "add_subtree",
      { date: "2026-10-09", nodes: [{ text: "https://daily-forest.test" }] },
    ],
  ] satisfies Array<[string, RpcParams]>) {
    const response = await rpc(
      store,
      "tools/call",
      { name, arguments: withSourceApp(args) },
      1,
      true,
      undefined,
      notify,
    );
    expect(await response.text()).not.toContain('"isError":true');
  }
  expect(
    writes
      .filter((write) => write.text.startsWith("https://"))
      .map((write) => write.text),
  ).toEqual([
    "https://first.test",
    "https://second.test",
    "https://child.test",
    "https://today.test",
    "https://daily-forest.test",
  ]);
  const first = writes[0]!;
  writes.length = 0;
  await rpc(
    store,
    "tools/call",
    {
      name: "update_node",
      arguments: {
        nodeId: first.nodeId,
        text: first.text + " https://new.test",
      },
    },
    1,
    true,
    undefined,
    notify,
  );
  expect(writes).toEqual([
    {
      nodeId: first.nodeId,
      before: first.text,
      text: first.text + " https://new.test",
    },
  ]);
  writes.length = 0;
  await rpc(
    store,
    "tools/call",
    {
      name: "update_node",
      arguments: { nodeId: first.nodeId, completed: true },
    },
    1,
    true,
    undefined,
    notify,
  );
  expect(writes).toEqual([]);
});

test("Embed writes normalize URLs, preserve kind and child notes, and never schedule title lookup", async () => {
  const { store, nodes } = makeStore();
  const writes: Parameters<AfterTextWrite>[0] = [];
  const url = "https://www.youtube.com/watch?v=M7lc1UVf-VE&t=90";
  for (const [name, args] of [
    ["add_node", { text: `[Video](${url})`, kind: "embed", isTask: true }],
    [
      "add_subtree",
      {
        nodes: [{ text: url, kind: "embed", children: [{ text: "My notes" }] }],
      },
    ],
    ["add_to_today", { date: "2026-10-08", text: url, kind: "embed" }],
  ] satisfies Array<[string, RpcParams]>) {
    const response = await rpc(
      store,
      "tools/call",
      { name, arguments: withSourceApp(args) },
      1,
      true,
      undefined,
      (batch) => writes.push(...batch),
    );
    expect(await response.text()).not.toContain('"isError":true');
  }
  const embeds = [...nodes.values()].filter((node) => node.kind === "embed");
  expect(embeds).toHaveLength(3);
  expect(embeds.every((node) => node.text === url && !node.isTask)).toBe(true);
  expect(writes.some((write) => write.text.includes(url))).toBe(false);
  const child = [...nodes.values()].find((node) => node.text === "My notes")!;
  expect(nodes.get(child.parentId!)?.kind).toBe("embed");
  const invalid = await callTool(store, "update_node", {
    nodeId: child.id,
    kind: "embed",
    text: "prose https://example.com",
  });
  expect(invalid.result?.isError).toBe(true);
  expect(nodes.get(child.id)?.text).toBe("My notes");
  const converted = await callTool(store, "update_node", {
    nodeId: child.id,
    kind: "embed",
    text: url,
  });
  expect(converted.result?.isError).not.toBe(true);
  expect(nodes.get(child.id)?.kind).toBe("embed");
  expect(toolText(await callTool(store, "get_outline", {}))).toContain("embed");
  expect(
    [...nodes.values()].filter((node) => node.kind === "embed"),
  ).toHaveLength(4);
});

test("numbered kinds survive all authoring tools, updates, outline and structured search", async () => {
  const { store, nodes } = makeStore();
  for (const [name, args] of [
    ["add_node", { text: "numbered root", kind: "numbered", isTask: true }],
    [
      "add_subtree",
      {
        nodes: [
          {
            text: "numbered parent",
            kind: "numbered",
            children: [
              { text: "numbered child", kind: "numbered", isTask: true },
            ],
          },
        ],
      },
    ],
    [
      "add_to_today",
      {
        date: "2026-11-09",
        text: "numbered today",
        kind: "numbered",
        isTask: true,
      },
    ],
  ] satisfies Array<[string, RpcParams]>) {
    const response = await callTool(store, name, args);
    expect(response.error).toBeUndefined();
    expect(response.result?.isError).not.toBe(true);
  }
  const numbered = [...nodes.values()].filter(
    (node) => node.kind === "numbered",
  );
  expect(numbered).toHaveLength(4);
  expect(numbered.every((node) => !node.isTask)).toBe(true);
  const root = numbered.find((node) => node.text === "numbered root")!;
  for (const kind of ["bullet", "numbered"] as const) {
    const response = await callTool(store, "update_node", {
      nodeId: root.id,
      kind,
      isTask: true,
    });
    expect(response.result?.isError).not.toBe(true);
    expect(nodes.get(root.id)?.kind).toBe(
      kind === "bullet" ? null : "numbered",
    );
  }
  expect(nodes.get(root.id)?.isTask).toBe(false);
  expect(toolText(await callTool(store, "get_outline", {}))).toContain(
    "numbered",
  );
  const search = await callTool(store, "search_nodes", {
    query: "is:numbered",
  });
  expect(search.result?.structuredContent?.nodes).toHaveLength(4);
  expect(
    search.result?.structuredContent?.nodes.every((node) => node.kind === null),
  ).toBe(true);
  const modernSearch = await callTool(store, "search_nodes", {
    query: "is:numbered",
    numbered: true,
  });
  expect(
    modernSearch.result?.structuredContent?.nodes.every(
      (node) => node.kind === "numbered" && !node.isTask,
    ),
  ).toBe(true);
});

// --- Request plumbing -----------------------------------------------------------

/** A JSON-RPC params payload the tests send (raw JSON shapes). */
type RpcParams = { readonly [key: string]: Schema.Json };

/** The JSON-RPC request body the tests serialize. */
interface RpcRequestBody {
  jsonrpc: "2.0";
  method: string;
  id?: number | null;
  params?: RpcParams;
}

/** Every node-creating tool requires `sourceApp`. Tool calls in
 *  these tests name a fixed test app, so the stamping assertions have something
 *  to check. The requirement itself is tested
 *  through `raw`, which sends arguments untouched. */
const withSourceApp = (args: RpcParams) => ({
  sourceApp: "TestAgent",
  ...args,
});

// Each test request is its own stateless HTTP exchange, so a fixed id is fine.
async function rpc(
  store: OutlineStore,
  method: string,
  params?: RpcParams,
  id: number | null = 1,
  agentAccess = true,
  // Pins "now" through Effect's TestClock; omit for the real clock.
  now?: number,
  afterTextWrite?: AfterTextWrite,
) {
  const body: RpcRequestBody = { jsonrpc: "2.0", method };
  if (id !== null) body.id = id;
  if (params !== undefined) body.params = params;
  const request = new Request("http://test/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const program = handleMcp(
    request,
    store,
    permissionsFor({
      plan: agentAccess ? "unlimited" : "free",
      admin: false,
      scope: "write",
      legacyLeaf: false,
    }),
    afterTextWrite,
  );
  if (now === undefined) return Effect.runPromise(program);
  return Effect.runPromise(
    Effect.gen(function* () {
      const clock = yield* TestClock.make();
      yield* clock.setTime(now);
      return yield* program.pipe(Effect.provideService(Clock.Clock, clock));
    }).pipe(Effect.scoped),
  );
}

async function callTool(
  store: OutlineStore,
  name: string,
  args: RpcParams,
  now?: number,
) {
  const res = await rpc(
    store,
    "tools/call",
    {
      name,
      arguments:
        name.startsWith("add_") ||
        name.startsWith("mirror_") ||
        name === "import_opml"
          ? withSourceApp(args)
          : args,
    },
    1,
    true,
    now,
  );
  // SAFETY: parsed from the JSON-RPC body our own handleMcp serializes; fields verified by the expects below.
  const json = (await res.json()) as {
    result?: {
      content: Array<{ type: string; text: string }>;
      structuredContent?: SearchPage;
      isError?: boolean;
    };
    error?: { code: number; message: string };
  };
  return json;
}

function toolText(json: Awaited<ReturnType<typeof callTool>>): string {
  return json.result?.content[0]?.text ?? "";
}

function inserts(ops: ChangeOp[]): Node[] {
  return ops.flatMap((op) => (op.op === "insert" ? [op.value] : []));
}

/** a -> b (top level), a1 under a. */
function fixture(): Node[] {
  return [
    createNode({ id: "a", text: "alpha" }),
    createNode({ id: "b", text: "bravo", prevSiblingId: "a" }),
    createNode({ id: "a1", text: "alpha one", parentId: "a" }),
  ];
}

// --- Protocol level -------------------------------------------------------------

/** POST (or any method) a raw body straight at the handler. */
function raw(store: OutlineStore, init: RequestInit) {
  return Effect.runPromise(
    handleMcp(
      new Request("http://test/api/mcp", init),
      store,
      permissionsFor({
        plan: "unlimited",
        admin: false,
        scope: "write",
        legacyLeaf: false,
      }),
    ),
  );
}

test("the handshake negotiates a version, acknowledges notifications, and pongs", async () => {
  const { store } = makeStore();
  // SAFETY: parsed from the initialize response our own handler serializes; fields checked by the expects below.
  const init = (await (
    await rpc(store, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    })
  ).json()) as any;
  expect(init.result.protocolVersion).toBe("2025-03-26");
  expect(init.result.capabilities.tools).toBeDefined();
  expect(init.result.serverInfo.name).toBe("dotflowy");
  expect(init.result.serverInfo.icons).toEqual([
    {
      src: "https://app.dotflowy.com/icon-192.png",
      mimeType: "image/png",
      sizes: ["192x192"],
    },
  ]);

  // An unknown requested version is countered with the latest supported one.
  // SAFETY: parsed from the initialize response our own handler serializes; field checked by the expect below.
  const counter = (await (
    await rpc(store, "initialize", { protocolVersion: "1999-01-01" })
  ).json()) as any;
  expect(counter.result.protocolVersion).toBe("2025-06-18");

  const note = await rpc(store, "notifications/initialized", undefined, null);
  expect(note.status).toBe(202);
  expect(await note.text()).toBe("");

  // SAFETY: parsed from the ping response our own handler serializes; field checked by the expect below.
  const ping = (await (await rpc(store, "ping")).json()) as any;
  expect(ping.result).toEqual({});
});

test("tools/list publishes the Effect Schema inputs agents rely on", async () => {
  const { store } = makeStore();
  // SAFETY: parsed from the tools/list response our own handler serializes; fields checked by the expects below.
  const json = (await (await rpc(store, "tools/list")).json()) as any;
  const tool = (name: string) =>
    json.result.tools.find((t: any) => t.name === name);

  // SDK clients such as Kody reject the whole list when one tool breaks the
  // MCP schema. OAuth callers also see the app-only tools, so check both.
  const oauth = await Effect.runPromise(
    handleMcp(
      new Request("http://test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      store,
      permissionsFor({
        plan: "unlimited",
        admin: false,
        scope: "write",
        legacyLeaf: false,
      }),
      undefined,
      {
        issueTicket: async () => "ticket",
        env: { DB: null!, ADMIN_USER_IDS: "", ADMIN_EMAILS: "" },
        session: null,
        executionCtx: { waitUntil() {} },
      },
    ),
  );
  // SAFETY: parsed from the tools/list response our own handler serializes; validated by Effect's MCP schema below.
  const oauthList = ((await oauth.json()) as any).result;
  expect(oauthList.tools.some((t: any) => t.name === "refresh_embed")).toBe(
    true,
  );
  // Effect's schema allows any output root; the 2025-06-18 spec requires an
  // object, so check outputs as strictly as inputs.
  for (const list of [json.result, oauthList]) {
    Schema.decodeUnknownSync(McpSchema.ListToolsResult)(list);
    for (const { name, outputSchema } of list.tools)
      if (outputSchema)
        expect({ name, type: outputSchema.type }).toEqual({
          name,
          type: "object",
        });
  }
  expect(tool("add_node").inputSchema.required).toEqual(["sourceApp", "text"]);
  expect(tool("show_outline").title).toBe("Dotflowy");
  expect(tool("show_outline").icons).toEqual(
    ["light", "dark"].map((theme) => ({
      src: `https://app.dotflowy.com/dotflowy-flat-${theme}.svg`,
      mimeType: "image/svg+xml",
      sizes: ["512x512"],
      theme,
    })),
  );
  expect(tool("show_outline")._meta["openai/ui"]).toEqual({
    entrypoints: [{ type: "global" }, { type: "thread" }],
  });
  expect(tool("show_search")._meta["openai/ui"]).toBeUndefined();
  expect(tool("show_today")._meta["openai/ui"]).toBeUndefined();
  const launch = await rpc(store, "tools/call", {
    name: "show_outline",
    arguments: {},
  });
  expect(await launch.json()).toMatchObject({
    result: { content: [{ type: "text" }] },
  });
  const uri = tool("show_outline")._meta.ui.resourceUri;
  expect(
    await (await rpc(store, "resources/read", { uri })).json(),
  ).toMatchObject({
    result: {
      contents: [
        {
          uri,
          _meta: {
            ui: {
              domain: "http://test",
              prefersBorder: true,
              csp: { frameDomains: ["http://test"] },
            },
            "openai/ui": {
              availableDisplayModes: ["inline", "fullscreen"],
              preferredDisplayMode: "inline",
            },
            // ChatGPT blocks the app frame unless one of these allows it.
            "openai/widgetCSP": { frame_domains: ["http://test"] },
          },
        },
      ],
    },
  });
  const expectedHints = {
    show_outline: [true, false],
    show_search: [true, false],
    show_today: [true, false],
    submit_feedback: [false, false],
    list_my_feedback: [true, false],
    get_pro_trial: [true, false],
    get_outline: [true, false],
    get_image: [true, false],
    list_sources: [true, false],
    search_nodes: [true, false],
    export_opml: [true, false],
    add_node: [false, false],
    add_subtree: [false, false],
    add_to_today: [false, false],
    mirror_node: [false, false],
    mirror_to_today: [false, false],
    import_opml: [false, false],
    update_node: [false, true],
    delete_node: [false, true],
    move_nodes: [false, true],
  };
  expect(json.result.tools).toHaveLength(Object.keys(expectedHints).length);
  for (const [name, [readOnlyHint, destructiveHint]] of Object.entries(
    expectedHints,
  )) {
    expect(tool(name).annotations.title).toEqual(expect.any(String));
    expect(tool(name).annotations.title.trim().length).toBeGreaterThan(0);
    expect(tool(name).annotations.readOnlyHint).toBe(readOnlyHint);
    expect(tool(name).annotations.destructiveHint).toBe(destructiveHint);
    expect(tool(name).annotations.openWorldHint).toBe(
      [
        "submit_feedback",
        "add_node",
        "add_subtree",
        "update_node",
        "add_to_today",
      ].includes(name),
    );
  }

  // Creation tools take `kind: "paragraph"`; none of them REQUIRE it.
  for (const name of ["add_node", "add_to_today"]) {
    expect(JSON.stringify(tool(name).inputSchema.properties.kind)).toContain(
      "paragraph",
    );
    expect(JSON.stringify(tool(name).inputSchema.properties.kind)).toContain(
      "numbered",
    );
    expect(tool(name).inputSchema.required).not.toContain("kind");
  }
  // update_node names the reset explicitly rather than overloading null.
  const updateKind = JSON.stringify(
    tool("update_node").inputSchema.properties.kind,
  );
  expect(updateKind).toContain("paragraph");
  expect(updateKind).toContain("numbered");
  expect(updateKind).toContain("bullet");

  // The recursive SubtreeNode shape is emitted as a referenced $def, and it
  // carries `kind` so a whole forest can land as prose.
  const addSubtree = tool("add_subtree").inputSchema;
  expect(addSubtree.required).toEqual(["sourceApp", "nodes"]);
  expect(JSON.stringify(addSubtree.$defs.SubtreeNode)).toContain("paragraph");
  expect(JSON.stringify(addSubtree.$defs.SubtreeNode)).toContain("numbered");
  expect(JSON.stringify(addSubtree)).toContain("#/$defs/SubtreeNode");

  // search_nodes publishes both its input bounds and its output contract.
  const search = tool("search_nodes");
  expect(search.inputSchema.additionalProperties).toBe(false);
  expect(tool("get_outline").inputSchema.additionalProperties).toBe(false);
  expect(tool("get_outline").inputSchema.properties.cursor).toBeDefined();
  expect(search.inputSchema.properties.startDate).toBeDefined();
  expect(search.inputSchema.properties.endDate).toBeDefined();
  expect(search.inputSchema.required).toEqual(["query"]);
  expect(search.inputSchema.properties.format.enum).toEqual([
    "full",
    "compact",
    "count",
  ]);
  expect(search.inputSchema.properties.limit).toMatchObject({
    minimum: 1,
    maximum: 500,
  });
  expect(search.inputSchema.properties.nodeId).toBeDefined();
  expect(search.inputSchema.properties.cursor).toBeDefined();
  expect(search.outputSchema.required).toEqual(["nodes", "nextCursor"]);
});

test("admin discovery and direct calls reuse the pinned policy and fail closed before touching feedback storage", async () => {
  const { store } = makeStore();
  const feedback: McpContext = {
    // No database is reachable: discovery and denied calls must not query it.
    env: {
      DB: null!,
      ADMIN_USER_IDS: "admin",
      ADMIN_EMAILS: "legacy@example.test",
    },
    session: { user: { id: "ordinary", email: "legacy@example.test" } },
    executionCtx: { waitUntil() {} },
  };
  const request = async (method: string, params = {}) => {
    const response = await Effect.runPromise(
      handleMcp(
        new Request("http://test/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
        store,
        // The Worker derives admin from this same pinned policy.
        permissionsFor({
          plan: "free",
          admin: isAdminSession(feedback.session, feedback.env),
          scope: "read",
          legacyLeaf: false,
        }),
        undefined,
        feedback,
      ),
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    return response.json();
  };
  expect(JSON.stringify(await request("tools/list"))).not.toContain(
    '"list_feedback"',
  );
  expect(
    await request("tools/call", {
      name: "list_feedback",
      arguments: { limit: "invalid", userId: "admin" },
    }),
  ).toMatchObject({
    error: { code: -32602, message: "unknown tool: list_feedback" },
  });
  feedback.session = {
    user: { id: "admin", email: "not-legacy@example.test" },
  };
  const discovery = JSON.stringify(await request("tools/list"));
  expect(discovery).toContain('"list_feedback"');
  expect(discovery).not.toContain('"submit_feedback"');
});

test("protocol faults map to their JSON-RPC codes and GET is declined", async () => {
  const { store } = makeStore();
  // SAFETY: parsed from the error body our own handler serializes; field checked by the expect below.
  expect(
    ((await (await rpc(store, "unknown/method")).json()) as any).error.code,
  ).toBe(-32601);
  expect((await callTool(store, "not_a_tool", {})).error?.code).toBe(-32602);
  expect((await callTool(store, "add_node", { text: 42 })).error?.code).toBe(
    -32602,
  );
  for (const args of [[], "not an object", 42, false]) {
    const response = await rpc(store, "tools/call", {
      name: "get_pro_trial",
      arguments: args,
    });
    expect(await response.json()).toHaveProperty("error.code", -32602);
  }

  const bad = await raw(store, { method: "POST", body: "{nope" });
  // SAFETY: parsed from the error body our own handler serializes; field checked by the expect below.
  expect(((await bad.json()) as any).error.code).toBe(-32700);

  const batch = await raw(store, { method: "POST", body: "[]" });
  // SAFETY: parsed from the error body our own handler serializes; field checked by the expect below.
  expect(((await batch.json()) as any).error.code).toBe(-32600);

  // Stateless: no server stream.
  expect((await raw(store, { method: "GET" })).status).toBe(405);
});

test("a free plan (no agent access) refuses tools/call but keeps discovery open (#170)", async () => {
  const { store, batches } = makeStore(fixture());
  const free = async (method: string, params: RpcParams) =>
    // SAFETY: parsed from the JSON-RPC body our own handler serializes; fields checked by the expects below.
    (await (await rpc(store, method, params, 1, false)).json()) as any;

  // tools/call, the only entitlement-gated method, is refused, and no write
  // reaches the store.
  for (const name of ["get_outline", "list_sources"]) {
    const read = await free("tools/call", { name, arguments: {} });
    expect(read.error.code).toBe(-32001);
    expect(read.result).toBeUndefined();
  }
  const write = await free("tools/call", {
    name: "add_node",
    arguments: { text: "nope" },
  });
  expect(write.error.code).toBe(-32001);
  expect(batches.length).toBe(0);
  const trialCalls: RpcParams[] = [
    { name: "get_pro_trial" },
    { name: "get_pro_trial", arguments: {} },
  ];
  for (const params of trialCalls) {
    const trial = await free("tools/call", params);
    expect(trial.error).toBeUndefined();
    expect(trial.result.content[0].text).toContain(
      "https://app.dotflowy.com/settings#billing",
    );
  }
  expect(batches.length).toBe(0);

  // initialize / ping / tools/list stay open, so a free connection can still
  // handshake and see WHY every call is refused.
  for (const method of ["initialize", "ping", "tools/list"]) {
    const ok = await free(method, {});
    expect(ok.result).toBeDefined();
    expect(ok.error).toBeUndefined();
  }
  // Bearer discovery still lists the paid tools, so the client can explain
  // the upgrade error instead of showing an empty connector.
  const listed = (await free("tools/list", {})).result.tools.map(
    (tool: { name: string }) => tool.name,
  );
  expect(listed).toEqual(
    expect.arrayContaining([
      "get_outline",
      "search_nodes",
      "add_node",
      "delete_node",
    ]),
  );
});

// --- Tools over the fake store ----------------------------------------------------

test("DQL search returns validated structured pages and explicit continuation", async () => {
  const fake = makeStore([
    createNode({
      id: "p",
      text: "Project ||hidden-parent||",
      collapsed: true,
    }),
    ...Array.from({ length: 3 }, (_, i) =>
      createNode({
        id: `t${i}`,
        parentId: "p",
        prevSiblingId: i === 0 ? null : `t${i - 1}`,
        text: `Ship ${i} #dotflowy ||secret-${i}||`,
        isTask: true,
      }),
    ),
    createNode({
      id: "done",
      parentId: "p",
      prevSiblingId: "t2",
      text: "Done #dotflowy",
      isTask: true,
      completed: true,
    }),
  ]);
  const input = {
    query: "is:todo -is:complete #dotflowy",
    nodeId: "p",
    limit: 2,
  };
  const first = await callTool(fake.store, "search_nodes", input);
  const view = await callTool(fake.store, "show_search", input);
  expect(view.result).toMatchObject({
    _meta: { query: input.query, nodeId: "p" },
  });
  expect(toolText(view)).toContain("Ship 0 #dotflowy [spoiler]");
  expect(JSON.stringify(view)).not.toContain("secret-");
  const data = Schema.decodeUnknownSync(SearchPage)(
    first.result?.structuredContent,
  );
  expect(first.error).toBeUndefined();
  expect(data.nodes.map((node) => node.id)).toEqual(["t0", "t1"]);
  expect(data.nodes[0]?.path).toEqual(["Project [spoiler]"]);
  expect(toolText(first)).toContain("Ship 0 #dotflowy [spoiler]");
  // A partial page carries a second, continuation content block.
  expect(first.result?.content).toHaveLength(2);
  expect(JSON.stringify(first)).not.toContain("secret-");
  expect(JSON.stringify(first)).not.toContain("hidden-parent");
  if (!data.nextCursor) throw new Error("Expected continuation");
  const changedMode = await callTool(fake.store, "search_nodes", {
    ...input,
    numbered: true,
    cursor: data.nextCursor,
  });
  expect(changedMode.result?.isError).toBe(true);
  const second = await callTool(fake.store, "search_nodes", {
    ...input,
    cursor: data.nextCursor,
  });
  expect(
    second.result?.structuredContent?.nodes.map((node) => node.id),
  ).toEqual(["t2"]);
  expect(second.result?.structuredContent?.nextCursor).toBeNull();
  expect(second.result?.content).toHaveLength(1);
  expect(fake.batches).toEqual([]);
});

test("unsupported read arguments never silently broaden the result", async () => {
  const { store } = makeStore(fixture());
  for (const [name, args, hint] of [
    ["get_outline", { depth: 1, maxNodes: 800 }, "maxDepth"],
    [
      "search_nodes",
      { query: "alpha", parentId: "a", completed: false, isTask: true },
      "is:todo -is:complete",
    ],
  ] satisfies Array<[string, RpcParams, string]>) {
    const reply = await callTool(store, name, args);
    expect(reply.error?.code).toBe(-32602);
    for (const key of Object.keys(args).filter((k) => k !== "query"))
      expect(reply.error?.message).toContain(key);
    expect(reply.error?.message).toContain(hint);
  }
});

test("outline continuation reaches unseen siblings and refuses changed views", async () => {
  const { store, nodes } = makeStore(
    Array.from({ length: 501 }, (_, i) =>
      createNode({ id: `n${i}`, prevSiblingId: i ? `n${i - 1}` : null }),
    ),
  );
  const first = await callTool(store, "get_outline", {});
  const cursor = first.result?.structuredContent?.nextCursor;
  if (!cursor) throw new Error("Missing outline continuation");
  expect(toolText(first)).toContain(cursor);
  expect(toolText(first)).toContain("id: n499)");
  expect(toolText(first)).not.toContain("id: n500)");
  const shifted = btoa(
    JSON.stringify({ ...JSON.parse(atob(cursor)), offset: 1 }),
  );
  expect(
    (await callTool(store, "get_outline", { cursor: shifted })).result?.isError,
  ).toBe(true);
  const last = await callTool(store, "get_outline", { cursor });
  expect(toolText(last)).toBe("- (empty) (id: n500)");
  expect(last.result?.structuredContent?.nextCursor).toBeNull();
  expect(
    (await callTool(store, "get_outline", { cursor, maxDepth: 1 })).result
      ?.isError,
  ).toBe(true);
  nodes.delete("n0");
  expect(
    (await callTool(store, "get_outline", { cursor })).result?.isError,
  ).toBe(true);
});

test("Daily search uses indexed calendar days across month folders, without creating missing days", async () => {
  const days = ["2026-06-28", "2026-06-29", "2026-07-01"] as const;
  const { store, kv, nodes } = makeStore(
    [
      createNode({ id: "June" }),
      createNode({ id: "July", prevSiblingId: "June" }),
      ...days.flatMap((id, i) => [
        createNode({
          id,
          // The user moved July 1 under June 29, which belongs to July's first week.
          parentId: i === 2 ? days[1] : i ? "July" : "June",
          prevSiblingId: i === 2 ? "task1" : null,
        }),
        createNode({ id: `task${i}`, parentId: id, isTask: true }),
      ]),
      createNode({
        id: "done",
        parentId: days[0],
        prevSiblingId: "task0",
        isTask: true,
        completed: true,
      }),
    ],
    days.map((key) => ({ key, nodeId: key })),
  );
  const args = {
    query: "is:todo -is:complete",
    startDate: "2026-06-01",
    endDate: "2026-06-30",
    limit: 1,
  };
  const first = await callTool(store, "search_nodes", args);
  expect(first.result?.structuredContent?.nodes.map((n) => n.id)).toEqual([
    "task0",
  ]);
  const cursor = first.result?.structuredContent?.nextCursor;
  if (!cursor) throw new Error("Missing search continuation");
  nodes.set(
    "task2",
    createNode({
      id: "task2",
      parentId: days[2],
      text: "Unrelated July edit",
      isTask: true,
    }),
  );
  const last = await callTool(store, "search_nodes", { ...args, cursor });
  expect(last.result?.structuredContent?.nodes.map((n) => n.id)).toEqual([
    "task1",
  ]);
  expect(last.result?.structuredContent?.nextCursor).toBeNull();
  for (const query of ["", args.query]) {
    const both = await callTool(store, "search_nodes", {
      ...args,
      query,
      limit: 100,
      endDate: "2026-07-01",
    });
    expect(
      both.result?.structuredContent?.nodes
        .filter((n) => n.id === "task2")
        .map((n) => n.path),
    ).toEqual([["2026-07-01"]]);
    const june = await callTool(store, "search_nodes", {
      ...args,
      query,
      limit: 100,
    });
    expect(june.result?.structuredContent?.nodes.map((n) => n.id)).toEqual(
      query ? ["task0", "task1"] : [days[0], "task0", "done", days[1], "task1"],
    );
  }
  expect(kv.size).toBe(3);
  const range = { startDate: args.startDate, endDate: args.endDate };
  const total = await callTool(store, "search_nodes", {
    ...range,
    query: args.query,
    format: "count",
  });
  expect(total.result?.structuredContent).toEqual({
    nodes: [],
    count: 2,
    nextCursor: null,
  });
  expect(toolText(total)).toBe("Matches: 2");
  const compact = await callTool(store, "search_nodes", {
    ...range,
    query: "",
    format: "compact",
  });
  expect(compact.result?.structuredContent).toEqual({
    nodes: [],
    text: "## 2026-06-28\n[ ] (empty)\n[x] (empty)\n## 2026-06-29\n[ ] (empty)",
    nextCursor: null,
  });
  const invalidCountOptions: RpcParams[] = [{ limit: 1 }, { cursor }];
  for (const options of invalidCountOptions) {
    expect(
      (
        await callTool(store, "search_nodes", {
          ...range,
          query: args.query,
          format: "count",
          ...options,
        })
      ).error?.code,
    ).toBe(-32602);
  }
  nodes.set(
    "alias",
    createNode({
      id: "alias",
      parentId: days[0],
      prevSiblingId: "done",
      mirrorOf: days[2],
    }),
  );
  const aliases = await callTool(store, "search_nodes", {
    ...range,
    query: "is:mirror",
    format: "count",
  });
  expect(aliases.result?.structuredContent?.count).toBe(1);
  const withMirror = await callTool(store, "search_nodes", {
    ...range,
    query: "",
  });
  expect(withMirror.result?.structuredContent?.nodes.map((n) => n.id)).toEqual([
    days[0],
    "task0",
    "done",
    "alias",
    days[1],
    "task1",
  ]);
  const extended = await callTool(store, "search_nodes", {
    ...range,
    endDate: days[2],
    query: args.query,
  });
  expect(extended.result?.structuredContent?.nodes.at(-1)?.path).toEqual([
    days[2],
  ]);
  nodes.delete("alias");
  kv.set("2026-06-29", { key: "2026-06-29", nodeId: "July" });
  expect(
    (await callTool(store, "search_nodes", { ...args, cursor })).result
      ?.isError,
  ).toBe(true);
  expect(
    (
      await callTool(store, "search_nodes", {
        ...args,
        cursor,
        endDate: "2026-07-01",
      })
    ).result?.isError,
  ).toBe(true);
  for (const invalid of [
    { ...args, nodeId: "June" },
    { ...args, endDate: "2026-06-31" },
    { query: "x", startDate: args.startDate },
  ]) {
    expect((await callTool(store, "search_nodes", invalid)).error?.code).toBe(
      -32602,
    );
  }
});

test("DQL search rejects invalid page bounds and reports empty and missing scopes", async () => {
  const { store } = makeStore(fixture());
  for (const limit of [0, 101, 2.5]) {
    expect(
      (await callTool(store, "search_nodes", { query: "alpha", limit })).error
        ?.code,
    ).toBe(-32602);
  }
  const empty = await callTool(store, "search_nodes", { query: "unmatched" });
  expect(empty.result?.structuredContent).toEqual({
    nodes: [],
    nextCursor: null,
  });
  const missing = await callTool(store, "search_nodes", {
    query: "alpha",
    nodeId: "missing",
  });
  expect(missing.result?.isError).toBe(true);
  expect(missing.result?.structuredContent).toBeUndefined();
});

test("add_node writes one atomic batch, stamps origin, and reports the new id", async () => {
  const fake = makeStore(fixture());
  const json = await callTool(fake.store, "add_node", {
    text: "new bullet",
    parentId: "a",
  });
  expect(json.result?.isError).toBeUndefined();
  expect(fake.batches).toHaveLength(1);
  const insert = inserts(fake.batches[0]!)[0]!;
  expect(insert.parentId).toBe("a");
  // Provenance: the caller's source app is stamped onto the created node, so
  // the editor can mark an agent's edit apart from the user's own (write-once).
  expect(insert.origin).toBe("TestAgent");
  expect(toolText(json)).toContain(insert.id);
});

test.each<[string, RpcParams]>([
  ["add_node", { text: "two", parentId: "a" }],
  ["add_subtree", { nodes: [{ text: "two" }], parentId: "a" }],
  [
    "import_opml",
    {
      parentId: "a",
      opml: '<opml version="2.0"><body><outline text="two"/></body></opml>',
    },
  ],
  ["move_nodes", { nodeIds: ["b"], newParentId: "a" }],
  ["delete_node", { nodeId: "a" }],
])(
  "overlapping add_node and %s preserve the parent and sibling chain",
  async (second, secondArgs) => {
    const fake = makeStore(fixture());
    // Commit an add after the other agent has planned but before it saves.
    let attempts = 0;
    const agent: OutlineStore = {
      ...fake.store,
      async applyBatch(...args) {
        if (++attempts === 1) {
          await callTool(fake.store, "add_node", {
            text: "one",
            parentId: "a",
          });
        }
        return fake.store.applyBatch(...args);
      },
    };
    const other = await callTool(agent, second, secondArgs);
    const children = [...fake.nodes.values()].filter((n) => n.parentId === "a");
    const one = children.find((n) => n.text === "one");
    expect(fake.nodes.has("a")).toBe(true);
    expect(fake.nodes.get("a1")?.parentId).toBe("a");
    expect(one?.prevSiblingId).toBe("a1");
    if (
      second === "add_node" ||
      second === "add_subtree" ||
      second === "import_opml"
    ) {
      // An add only creates content, so the stale one re-plans and lands.
      expect(other.result?.isError).toBeUndefined();
      expect(children).toHaveLength(3);
      expect(children.find((n) => n.text === "two")?.prevSiblingId).toBe(
        one?.id,
      );
    } else {
      // Replaying could move a bullet somewhere unexpected or delete the new child.
      expect(other.result?.isError).toBe(true);
      expect(attempts).toBe(1);
      expect(toolText(other)).toContain("outline changed");
      expect(fake.nodes.get("b")?.parentId).toBeNull();
      expect(children).toHaveLength(2);
    }
  },
);

test("source overrides replace the whole inherited item, before any daily claim", async () => {
  const { store, kv, batches, nodes } = makeStore();
  const mail = "https://mail.google.com/mail/u/1/#inbox/abcdef0123456789";
  const thread =
    "https://ampcode.com/threads/T-12345678-1234-4321-8765-123456789abc";
  const defaults = { sourceApp: "Amp", sourceUrl: thread, date: "2026-03-05" };
  for (const sourceUrl of [
    mail + "?share=1",
    mail.replace(".com/", ".com.example/"),
    mail.replace("inbox", "search"),
    mail.replace("https:", "http:"),
    mail,
  ]) {
    const result = await callTool(store, "add_subtree", {
      ...defaults,
      nodes: [
        {
          text: "root",
          children: [
            {
              text: "bad",
              sourceUrl,
              sourceService: sourceUrl === mail ? "Amp" : "Gmail",
            },
          ],
        },
      ],
    });
    expect(result.result?.isError).toBe(true);
    expect(toolText(result)).toContain("nodes[0].children[0]");
    expect(JSON.stringify(result)).not.toContain(sourceUrl);
  }
  expect(kv.size).toBe(0);
  expect(batches).toHaveLength(0);
  const added = await callTool(store, "add_subtree", {
    ...defaults,
    nodes: [
      {
        text: "email",
        sourceUrl: mail,
        children: [
          { text: "detail" },
          {
            text: "alone",
            sourceUrl: null,
            children: [{ text: "independent" }],
          },
          { text: "label", sourceService: "Gmail" },
        ],
      },
      { text: "conversation" },
      {
        text: "note",
        sourceUrl:
          "obsidian://open?vault=My%20Vault&file=Projects%2FBrief%23Scope",
      },
      {
        text: "channel",
        sourceUrl: "slack://channel?team=T12345&id=C123ABC456",
      },
      { text: "dm", sourceUrl: "slack://user?id=U12345&team=T12345" },
      { text: "file", sourceUrl: "slack://file?team=T12345&id=F12345" },
      {
        text: "issue",
        sourceUrl:
          "https://github.com/example/project/issues/42#issuecomment-12",
      },
    ],
  });
  expect(toolText(added)).toContain("8 linked, 1 service only");
  expect(JSON.stringify(added)).not.toContain(mail);
  const search = async (query: string) =>
    (
      await callTool(store, "search_nodes", { query })
    ).result?.structuredContent?.nodes.map((node) => node.text);
  expect(await search("source:Gmail has:source-link")).toEqual([
    "email",
    "detail",
  ]);
  expect(await search("source:gmail -has:source-link")).toEqual(["label"]);
  expect(await search("source:amp")).toEqual(["conversation"]);
  expect(await search("source:web has:source-link")).toEqual(["issue"]);
  expect(await search("source:obsidian")).toEqual(["note"]);
  expect(await search("source:slack")).toEqual(["channel", "dm", "file"]);
  expect(await search("from:amp -has:source-link -source:gmail")).toEqual([
    "alone",
    "independent",
  ]);
  const nodeId = [...nodes.values()].find((n) => n.text === "email")!.id;
  await callTool(store, "mirror_node", { nodeId, sourceApp: "Muse" });
  expect(
    await search("is:mirror from:amp source:gmail has:source-link"),
  ).toEqual(["email"]);
  await callTool(store, "add_node", { text: "separate", parentId: nodeId });
  expect(await search("source:gmail separate")).toEqual([]);
});

test("every node-creating tool requires sourceApp and stamps its canonical name", async () => {
  const { store } = makeStore();
  // SAFETY: parsed from the tools/list response our own handler serializes; fields checked by the expects below.
  const list = (await (await rpc(store, "tools/list")).json()) as any;
  const creating = [
    "add_node",
    "add_subtree",
    "add_to_today",
    "mirror_node",
    "mirror_to_today",
    "import_opml",
  ];
  for (const t of list.result.tools) {
    const required: string[] = t.inputSchema.required ?? [];
    expect(required.includes("sourceApp")).toBe(creating.includes(t.name));
    const original = creating.includes(t.name) && !t.name.startsWith("mirror");
    for (const field of ["sourceService", "sourceUrl"]) {
      const property = t.inputSchema.properties?.[field];
      expect(!!property).toBe(original);
      if (original && field === "sourceUrl")
        expect(property.description).toContain("any site");
    }
  }
  // Published as "a listed app, or any name": the enum offers the logos.
  const field = list.result.tools.find((t: any) => t.name === "add_node")
    .inputSchema.properties.sourceApp;
  expect(field.anyOf[0].enum).toContain("ChatGPT");
  expect(field.anyOf[1]).toMatchObject({ type: "string", minLength: 1 });

  const fake = makeStore(fixture());
  const send = async (args: Record<string, string>) => {
    const res = await raw(fake.store, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "add_node", arguments: args },
      }),
    });
    // SAFETY: parsed from the JSON-RPC body our own handler serializes; fields checked by the expects below.
    return (await res.json()) as any;
  };
  // Missing or blank is refused before anything is written.
  expect((await send({ text: "x" })).error.code).toBe(-32602);
  expect((await send({ text: "x", sourceApp: "  " })).error.code).toBe(-32602);
  // External capture names mark non-AI captures; an agent cannot
  // claim them in any casing.
  expect(
    (await send({ text: "x", sourceApp: "Sandbar Stream" })).error.code,
  ).toBe(-32602);
  expect(
    (await send({ text: "x", sourceApp: "apple shortcut" })).error.code,
  ).toBe(-32602);
  const url =
    "https://ampcode.com/threads/T-12345678-1234-4321-8765-123456789abc";
  for (const [sourceApp, sourceUrl] of [
    ["Claude", url],
    ["Amp", url + "?share=true"],
    ["Amp", url + "#message"],
    ["Amp", url.replace("https:", "http:")],
    ["Amp", url.replace("ampcode.com", "ampcode.com.example")],
    ["Amp", url.replace("ampcode.com", "user@ampcode.com")],
    ["Amp", url.slice(0, -1)],
    [
      "Muse",
      "https://mail.google.com.example/mail/u/0/#inbox/0123456789abcdef",
    ],
    ["Muse", "https://mail.google.com/mail/u/0/#search/0123456789abcdef"],
    ["Muse", "https://trusted.test@evil.test/item"],
    ["Muse", "https://trusted.test\\@evil.test/item"],
    ["Muse", "https://example.test/a\nb"],
    ["Muse", "javascript:alert(1)"],
    ["Muse", "data:text/html,hello"],
    ["Muse", "file:///etc/passwd"],
    ["Muse", "obsidian://new?vault=work&file=log&overwrite=true"],
    ["Muse", "obsidian://open?vault=work&file=log&x-success=evil%3A%2F%2Fgo"],
    ["Muse", "obsidian://open?vault=work&file=..%2Fsecret"],
    ["Muse", "obsidian://open?vault=work&file=log&file=other"],
    ["Muse", "obsidian://open?vault=work&file=%00"],
    ["Muse", "obsidian://open?path=%2Fetc%2Fpasswd"],
    ["Muse", "slack://share-file?team=T12345&id=F12345"],
    ["Muse", "slack://channel?team=T12345&id=C12345&text=send"],
    ["Muse", "slack://channel?team=T12345&id=F12345"],
    ["Muse", "slack://channel@evil?team=T12345&id=C12345"],
    ["Muse", "slack://channel?team=T12345&id=C12345#other"],
    ["Muse", "http://example.test/item"],
  ] as const) {
    const rejected = await send({ text: "x", sourceApp, sourceUrl });
    expect(rejected.result.isError).toBe(true);
    expect(JSON.stringify(rejected)).not.toContain(sourceUrl);
  }
  expect(fake.batches).toHaveLength(0);

  // A listed app is stored in its canonical spelling whatever the casing; an
  // unlisted app is stored as given.
  await send({ text: "listed", sourceApp: "claude code" });
  await send({ text: "unlisted", sourceApp: "Goose" });
  // The CLI's default stays accepted; the app shows it as non-AI.
  await send({ text: "cli", sourceApp: "dotflowy cli" });
  const origins = fake.batches.map((b) => inserts(b)[0]!.origin);
  expect(origins).toEqual(["Claude Code", "Goose", "Dotflowy CLI"]);
});

test("write receipts redact spoilers without changing stored text", async () => {
  const parent = createNode({
    id: "secret-parent",
    text: "parent ||answer||",
    prevSiblingId: "b",
  });
  const unclosed = createNode({
    id: "unmatched-parent",
    text: "parent ||",
    prevSiblingId: parent.id,
  });
  const fake = makeStore([...fixture(), parent, unclosed]);
  const stored = (text: string) =>
    [...fake.nodes.values()].find((n) => n.text === text)?.text;

  const added = toolText(
    await callTool(fake.store, "add_node", {
      text: "child ||twist||",
      parentId: parent.id,
    }),
  );
  expect(added).toContain("child [spoiler]");
  expect(added).toContain("parent [spoiler]");
  expect(added).not.toContain("answer");
  expect(added).not.toContain("twist");
  expect(stored("child ||twist||")).toBe("child ||twist||");

  // Child and parent redact independently: two unclosed fences must not pair
  // up across the receipt into one spoiler run.
  const unmatched = toolText(
    await callTool(fake.store, "add_node", {
      text: "child ||",
      parentId: unclosed.id,
    }),
  );
  expect(unmatched).toContain("child ||");
  expect(unmatched).toContain("parent ||");
  expect(unmatched).not.toContain("[spoiler]");

  const mirrored = toolText(
    await callTool(fake.store, "mirror_node", {
      nodeId: "a1",
      parentId: parent.id,
    }),
  );
  expect(mirrored).toContain("parent [spoiler]");
  expect(mirrored).not.toContain("answer");

  const subtree = toolText(
    await callTool(fake.store, "add_subtree", {
      nodes: [{ text: "root ||hidden||" }],
    }),
  );
  expect(subtree).toContain("root [spoiler]");
  expect(subtree).not.toContain("hidden");

  const moved = toolText(
    await callTool(fake.store, "move_nodes", {
      nodeIds: ["b"],
      newParentId: parent.id,
    }),
  );
  expect(moved).toContain("parent [spoiler]");
  expect(moved).not.toContain("answer");

  const today = toolText(
    await callTool(fake.store, "add_to_today", {
      text: "today ||private||",
      date: "2026-07-03",
    }),
  );
  expect(today).toContain("today [spoiler]");
  expect(today).not.toContain("private");
  expect(stored("today ||private||")).toBe("today ||private||");

  const imported = toolText(
    await callTool(fake.store, "import_opml", {
      opml: '<opml version="2.0"><body><outline text="import ||secret||"/></body></opml>',
    }),
  );
  expect(imported).toContain("import [spoiler]");
  expect(imported).not.toContain("secret");
});

test("add_subtree inserts a nested forest as ONE atomic batch, stamping origin on all", async () => {
  const fake = makeStore(fixture());
  const json = await callTool(fake.store, "add_subtree", {
    parentId: "a",
    nodes: [
      { text: "one", children: [{ text: "one-a" }, { text: "one-b" }] },
      { text: "two" },
    ],
  });
  expect(json.result?.isError).toBeUndefined();
  expect(fake.batches).toHaveLength(1);
  const created = inserts(fake.batches[0]!);
  // 2 roots + 2 grandchildren = 4 fresh nodes, all agent-stamped.
  expect(created).toHaveLength(4);
  expect(created.every((n) => n.origin === "TestAgent")).toBe(true);
  const roots = created.filter((n) => n.parentId === "a");
  expect(roots).toHaveLength(2);
  // The reply names the created bullets by id.
  expect(toolText(json)).toContain(roots[0]!.id);
});

test("add_subtree onto the daily note claims the day and appends the forest", async () => {
  const fake = makeStore(fixture());
  const json = await callTool(fake.store, "add_subtree", {
    date: "2026-07-03",
    nodes: [{ text: "research", children: [{ text: "finding" }] }],
  });
  expect(json.result?.isError).toBeUndefined();
  expect(fake.batches).toHaveLength(1);
  expect(fake.kv.has("container")).toBe(true);
  const dayId = fake.kv.get("2026-07-03")!.nodeId;
  const research = [...fake.nodes.values()].find((n) => n.text === "research");
  expect(research?.parentId).toBe(dayId);
});

test("add_subtree and import_opml refuse bad targets without writing or claiming", async () => {
  const fake = makeStore(fixture());
  const opml = '<opml version="2.0"><body><outline text="x" /></body></opml>';
  const refusals = [
    // Both selectors at once.
    callTool(fake.store, "add_subtree", {
      parentId: "a",
      date: "2026-07-03",
      nodes: [{ text: "x" }],
    }),
    callTool(fake.store, "import_opml", {
      opml,
      parentId: "a",
      date: "2026-07-03",
    }),
    // A missing parent.
    callTool(fake.store, "add_subtree", {
      parentId: "ghost",
      nodes: [{ text: "x" }],
    }),
    callTool(fake.store, "import_opml", { opml, parentId: "ghost" }),
    // An empty forest onto a day: the size guard runs before the kv claims,
    // so no orphan container/day mapping is left behind.
    callTool(fake.store, "add_subtree", { date: "2026-07-03", nodes: [] }),
    // A truncated document.
    callTool(fake.store, "import_opml", {
      opml: '<opml version="2.0"><body><outline text="x"',
    }),
  ];
  for (const json of await Promise.all(refusals)) {
    expect(json.error).toBeUndefined();
    expect(json.result?.isError).toBe(true);
  }
  expect(fake.batches).toHaveLength(0);
  expect(fake.kv.size).toBe(0);
});

test("update_node and delete_node edit, cascade, and refuse as tool errors", async () => {
  const fake = makeStore([
    ...fixture(),
    createNode({
      id: "m",
      text: "alpha",
      mirrorOf: "a1",
      prevSiblingId: "b",
    }),
  ]);
  await callTool(fake.store, "update_node", {
    nodeId: "a1",
    completed: true,
  });
  expect(fake.nodes.get("a1")?.completed).toBe(true);

  // No fields to change, and a missing node, are tool errors, not crashes or
  // protocol errors.
  const noop = await callTool(fake.store, "update_node", { nodeId: "a1" });
  expect(noop.result?.isError).toBe(true);
  const ghost = await callTool(fake.store, "delete_node", {
    nodeId: "ghost",
  });
  expect(ghost.error).toBeUndefined();
  expect(ghost.result?.isError).toBe(true);

  // Deleting an ancestor of a surviving mirror is refused.
  const orphan = await callTool(fake.store, "delete_node", { nodeId: "a" });
  expect(orphan.result?.isError).toBe(true);
  expect(fake.nodes.has("a")).toBe(true);

  // Once the mirror is gone, the delete cascades.
  await callTool(fake.store, "delete_node", { nodeId: "m" });
  const json = await callTool(fake.store, "delete_node", { nodeId: "a" });
  expect(json.result?.isError).toBeUndefined();
  expect(fake.nodes.has("a")).toBe(false);
  expect(fake.nodes.has("a1")).toBe(false);
  expect(fake.nodes.has("b")).toBe(true);
});

test("agents bookmark a mirror independently, preserve its pin on retry, and unbookmark explicitly", async () => {
  const fake = makeStore([
    createNode({ id: "source", text: "Private ||secret||", locked: true }),
    createNode({
      id: "mirror",
      text: "Private ||secret||",
      mirrorOf: "source",
      prevSiblingId: "source",
    }),
  ]);
  const pin = await callTool(fake.store, "update_node", {
    nodeId: "mirror",
    bookmarked: true,
  });
  expect(pin.result?.isError).toBeUndefined();
  const pinnedAt = fake.nodes.get("mirror")?.bookmarkedAt;
  expect(pinnedAt).toBeNumber();
  expect(fake.nodes.get("source")?.bookmarkedAt).toBeNull();
  const outline = await callTool(fake.store, "get_outline", {});
  expect(JSON.stringify(outline)).toContain("mirror of source, bookmarked");
  expect(JSON.stringify(outline)).not.toContain("secret");

  await callTool(fake.store, "update_node", {
    nodeId: "mirror",
    bookmarked: true,
  });
  await callTool(fake.store, "update_node", {
    nodeId: "mirror",
    collapsed: true,
    bookmarked: null,
  });
  expect(fake.nodes.get("mirror")?.bookmarkedAt).toBe(pinnedAt);
  const invalid = await callTool(fake.store, "update_node", {
    nodeId: "mirror",
    bookmarked: "false",
  });
  expect(invalid.error?.code).toBe(-32602);
  const unpin = await callTool(fake.store, "update_node", {
    nodeId: "mirror",
    bookmarked: false,
  });
  expect(unpin.result?.isError).toBeUndefined();
  expect(fake.nodes.get("mirror")?.bookmarkedAt).toBeNull();
  expect(fake.nodes.get("mirror")?.collapsed).toBe(true);
  expect(fake.nodes.get("source")?.locked).toBe(true);
  expect(fake.nodes.get("source")?.text).toBe("Private ||secret||");
});

test("a stale bookmark does not restore a deleted bullet", async () => {
  const fake = makeStore([createNode({ id: "target" })]);
  const result = await callTool(
    {
      ...fake.store,
      getKv: (collection) => {
        // The outline snapshot has returned. A second client deletes the row
        // while the tool is fetching scaffold protection before committing.
        fake.store.applyBatch([{ op: "delete", key: "target" }]);
        return fake.store.getKv(collection);
      },
    },
    "update_node",
    { nodeId: "target", bookmarked: true },
  );
  expect(result.result?.isError).toBe(true);
  expect(toolText(result)).toContain("outline changed");
  expect(fake.nodes.has("target")).toBe(false);
});

test("move_nodes reparents in one batch and refuses a move into its own subtree", async () => {
  const fake = makeStore(fixture());
  const json = await callTool(fake.store, "move_nodes", {
    nodeIds: ["b"],
    newParentId: "a",
  });
  expect(json.result?.isError).toBeUndefined();
  expect(fake.batches).toHaveLength(1);
  expect(fake.nodes.get("b")?.parentId).toBe("a");

  const cycle = await callTool(fake.store, "move_nodes", {
    nodeIds: ["a"],
    newParentId: "a1",
  });
  expect(cycle.error).toBeUndefined();
  expect(cycle.result?.isError).toBe(true);
  expect(fake.batches).toHaveLength(1);
  expect(fake.nodes.get("a")?.parentId).toBeNull();
});

test("add_to_today claims every calendar level, files entries under the day, and reuses it", async () => {
  const fake = makeStore(fixture());
  const json = await callTool(fake.store, "add_to_today", {
    text: "first",
    date: "2026-07-03",
  });
  expect(json.result?.isError).toBeUndefined();
  // The whole chain + entry lands as ONE batch.
  expect(fake.batches).toHaveLength(1);
  // Every calendar level is claimed in the kv index (issue #271), and the
  // claimed ids are the ones the batch wired together.
  const id = (key: string) => fake.kv.get(key)!.nodeId;
  expect(fake.nodes.get(id("2026"))?.parentId).toBe(id("container"));
  expect(fake.nodes.get(id("2026-07"))?.parentId).toBe(id("2026"));
  expect(fake.nodes.get(id("week:2026-06-29"))?.parentId).toBe(id("2026-07"));
  expect(fake.nodes.get(id("2026-07-03"))?.parentId).toBe(
    id("week:2026-06-29"),
  );
  const dayId = id("2026-07-03");

  // A second capture reuses the claimed day (the kv claim is authoritative).
  await callTool(fake.store, "add_to_today", {
    text: "second",
    date: "2026-07-03",
  });
  expect(id("2026-07-03")).toBe(dayId);
  const entries = [...fake.nodes.values()].filter((n) => n.parentId === dayId);
  expect(entries.map((n) => n.text).sort()).toEqual(["first", "second"]);

  const malformed = await callTool(fake.store, "add_to_today", {
    text: "x",
    date: "07/03/2026",
  });
  expect(malformed.result?.isError).toBe(true);
  expect(fake.batches).toHaveLength(2);
});

test("add_to_today files under the account's Sunday-start Calendar week", async () => {
  const fake = makeStore(fixture(), [], "sunday");
  const json = await callTool(fake.store, "add_to_today", {
    text: "Sunday capture",
    date: "2026-07-05",
  });

  expect(json.result?.isError).toBeUndefined();
  expect(fake.kv.get("week:2026-07-05")).toBeDefined();
  expect(fake.kv.get("week:2026-06-29")).toBeUndefined();
  // The commit carries the Week start the plan was built against.
  expect(fake.expectedWeekStarts).toEqual(["sunday"]);
});

test.each<[string, RpcParams]>([
  ["add_to_today", { text: "second" }],
  ["add_subtree", { nodes: [{ text: "second" }] }],
  [
    "import_opml",
    {
      opml: '<opml version="2.0"><body><outline text="second"/></body></opml>',
    },
  ],
])("%s appends after a concurrent first capture", async (name, args) => {
  const fake = makeStore();
  const date = "2026-07-03";
  const agent: OutlineStore = {
    ...fake.store,
    async applyBatch(...batch) {
      if (!fake.batches.length) {
        await callTool(fake.store, "add_to_today", { date, text: "first" });
      }
      return fake.store.applyBatch(...batch);
    },
  };
  await callTool(agent, name, { ...args, date });
  const dayId = fake.kv.get(date)!.nodeId;
  const entries = [...fake.nodes.values()].filter((n) => n.parentId === dayId);
  expect(entries).toHaveLength(2);
  expect(entries.find((n) => n.text === "second")?.prevSiblingId).toBe(
    entries.find((n) => n.text === "first")!.id,
  );
});

test("days stay chronological when a later day appears during a claim", async () => {
  const fake = makeStore();
  const agent: OutlineStore = {
    ...fake.store,
    async getOrCreateKv(collection, key, value) {
      const claim = await fake.store.getOrCreateKv(collection, key, value);
      if (key === "2026-07-03") {
        await callTool(fake.store, "add_to_today", {
          date: "2026-07-04",
          text: "later",
        });
      }
      return claim;
    },
  };
  await callTool(agent, "add_to_today", {
    date: "2026-07-03",
    text: "earlier",
  });
  const later = fake.nodes.get(fake.kv.get("2026-07-04")!.nodeId);
  expect(later?.prevSiblingId).toBe(fake.kv.get("2026-07-03")!.nodeId);
});

test.each<[string, RpcParams]>([
  ["mirror_node", { parentId: "b" }],
  ["mirror_to_today", { date: "2026-07-03" }],
])(
  "%s refuses a mirror whose source disappeared before save",
  async (name, args) => {
    const fake = makeStore(fixture());
    const agent: OutlineStore = {
      ...fake.store,
      async applyBatch(...batch) {
        await callTool(fake.store, "delete_node", { nodeId: "a1" });
        return fake.store.applyBatch(...batch);
      },
    };
    const result = await callTool(agent, name, { ...args, nodeId: "a1" });
    expect(fake.nodes.has("a1")).toBe(false);
    expect(result.result?.isError).toBe(true);
    expect(fake.batches).toHaveLength(1); // Only the deletion landed.
  },
);

test("add_to_today refuses a plan when Week start changes before commit", async () => {
  const fake = makeStore(fixture(), [], "monday");
  fake.store.applyBatch = (_ops, expectedWeekStart) => {
    expect(expectedWeekStart).toBe("monday");
    throw new Error("CALENDAR_CHANGED: retry against the current Week start");
  };

  const json = await callTool(fake.store, "add_to_today", {
    text: "Stale capture",
    date: "2026-07-05",
  });

  expect(json.result?.isError).toBe(true);
  expect(toolText(json)).toContain("CALENDAR_CHANGED");
  expect(
    [...fake.nodes.values()].some((node) => node.text === "Stale capture"),
  ).toBe(false);
});

test("mirror_node mirrors with a live pointer, mirror_to_today onto the day; a cycle is refused", async () => {
  const fake = makeStore(fixture());
  const json = await callTool(fake.store, "mirror_node", {
    nodeId: "a1",
    parentId: "b",
  });
  expect(json.result?.isError).toBeUndefined();
  const mirror = [...fake.nodes.values()].find((n) => n.mirrorOf === "a1");
  expect(mirror?.parentId).toBe("b");

  const cycle = await callTool(fake.store, "mirror_node", {
    nodeId: "a",
    parentId: "a1",
  });
  expect(cycle.result?.isError).toBe(true);

  const today = await callTool(fake.store, "mirror_to_today", {
    nodeId: "a",
    date: "2026-07-03",
  });
  expect(today.result?.isError).toBeUndefined();
  const dayId = fake.kv.get("2026-07-03")!.nodeId;
  const dayMirror = [...fake.nodes.values()].find((n) => n.mirrorOf === "a");
  expect(dayMirror?.parentId).toBe(dayId);
});

test("timeZone steers the omitted-date default and is validated even when date wins (issue #336)", async () => {
  const now = Date.parse("2026-08-10T00:30:00Z");
  // 00:30 UTC is already 08-10 in UTC but still 08-09 in
  // America/Los_Angeles: the capture belongs on the user's calendar day,
  // not UTC's. (23:30Z on the 9th would leave UTC on the 9th too, so it
  // could never detect a UTC fallback.)
  const west = makeStore(fixture());
  const westJson = await callTool(
    west.store,
    "add_to_today",
    {
      text: "captured",
      timeZone: "America/Los_Angeles",
    },
    now,
  );
  expect(westJson.result?.isError).toBeUndefined();
  expect(west.kv.has("2026-08-09")).toBe(true);
  expect(west.kv.has("2026-08-10")).toBe(false);

  // East of UTC the same instant is already tomorrow.
  const east = makeStore(fixture());
  await callTool(
    east.store,
    "add_to_today",
    {
      text: "captured",
      timeZone: "Asia/Tokyo",
    },
    now,
  );
  expect(east.kv.has("2026-08-10")).toBe(true);
  expect(east.kv.has("2026-08-09")).toBe(false);

  // mirror_to_today defaults "today" the same way.
  const mir = makeStore(fixture());
  await callTool(
    mir.store,
    "mirror_to_today",
    {
      nodeId: "a1",
      timeZone: "America/Los_Angeles",
    },
    now,
  );
  expect(mir.kv.has("2026-08-09")).toBe(true);
  expect(mir.kv.has("2026-08-10")).toBe(false);

  // An explicit date wins over timeZone on every daily tool. add_subtree
  // and import_opml use `date` as a target selector, so timeZone is
  // validated there and otherwise ignored.
  const opml = '<opml version="2.0"><body><outline text="one" /></body></opml>';
  for (const [name, args] of [
    ["add_to_today", { text: "x" }],
    ["add_subtree", { nodes: [{ text: "x" }] }],
    ["import_opml", { opml }],
  ] as const) {
    const ok = makeStore(fixture());
    const okJson = await callTool(
      ok.store,
      name,
      {
        ...args,
        date: "2026-07-03",
        timeZone: "America/Los_Angeles",
      },
      now,
    );
    expect(okJson.result?.isError).toBeUndefined();
    expect(ok.kv.has("2026-07-03")).toBe(true);

    // A malformed timeZone is refused, nothing written or claimed, even
    // when `date` would have won.
    const bad = makeStore(fixture());
    const badJson = await callTool(
      bad.store,
      name,
      {
        ...args,
        date: "2026-07-03",
        timeZone: "bogus",
      },
      now,
    );
    expect(badJson.result?.isError).toBe(true);
    expect(bad.batches).toHaveLength(0);
    expect(bad.kv.size).toBe(0);
  }

  // And on the omitted-date path, where it would have steered the day.
  const invalid = makeStore(fixture());
  const invalidJson = await callTool(
    invalid.store,
    "add_to_today",
    {
      text: "x",
      timeZone: "Not/AZone",
    },
    now,
  );
  expect(invalidJson.result?.isError).toBe(true);
  expect(invalid.batches).toHaveLength(0);
  expect(invalid.kv.size).toBe(0);
});

test("daily capture sees a day materialized while its claim response is pending", async () => {
  const fake = makeStore();
  const claimStarted = Promise.withResolvers<void>();
  const releaseClaim = Promise.withResolvers<void>();
  const store: OutlineStore = {
    ...fake.store,
    getOrCreateKv: async (collection, key, value) => {
      const claimed = await fake.store.getOrCreateKv(collection, key, value);
      if (key === "2026-07-03") {
        claimStarted.resolve();
        await releaseClaim.promise;
      }
      return claimed;
    },
  };
  const capture = callTool(store, "add_to_today", {
    date: "2026-07-03",
    text: "second capture",
  });
  await claimStarted.promise;
  // Another client materializes the same winning IDs before this response
  // arrives. Preserve its title and task state, as well as its first entry.
  const containerId = fake.kv.get("container")!.nodeId;
  const dayId = fake.kv.get("2026-07-03")!.nodeId;
  const day = createNode({
    id: dayId,
    parentId: containerId,
    text: "My day",
    isTask: true,
  });
  fake.nodes.set(containerId, createNode({ id: containerId, text: "Daily" }));
  fake.nodes.set(dayId, day);
  fake.nodes.set(
    "first",
    createNode({
      id: "first",
      parentId: dayId,
      text: "first capture",
    }),
  );
  releaseClaim.resolve();
  const result = await capture;
  expect(result.result?.isError).toBeUndefined();
  expect(fake.nodes.get(dayId)).toEqual(day);
  const second = [...fake.nodes.values()].find(
    (node) => node.text === "second capture",
  );
  expect(second).toMatchObject({ parentId: dayId, prevSiblingId: "first" });
  expect(
    [...fake.nodes.values()].filter(
      (node) => node.parentId === dayId && node.prevSiblingId === null,
    ),
  ).toHaveLength(1);
});

test.each([
  ["update_node", { nodeId: "year", isTask: true }],
  ["delete_node", { nodeId: "year" }],
] satisfies Array<[string, RpcParams]>)(
  "%s protects a scaffold adopted while its node response is pending",
  async (name, args) => {
    const seed = [
      createNode({ id: "container", text: "Daily" }),
      createNode({ id: "year", parentId: "container", text: "2026" }),
      createNode({
        id: "day",
        parentId: "container",
        prevSiblingId: "year",
        text: "Friday, July 3, 2026",
      }),
    ];
    const fake = makeStore(seed, [
      { key: "container", nodeId: "container" },
      { key: "2026-07-03", nodeId: "day" },
    ]);
    const nodesStarted = Promise.withResolvers<void>();
    const releaseNodes = Promise.withResolvers<void>();
    const holdSnapshot = async <T>(read: T | Promise<T>): Promise<T> => {
      const snapshot = await read;
      nodesStarted.resolve();
      await releaseNodes.promise;
      return snapshot;
    };
    const operation = callTool(
      {
        ...fake.store,
        getNodes: () => holdSnapshot(fake.store.getNodes()),
        getNodesWithSeq: () => holdSnapshot(fake.store.getNodesWithSeq()),
      },
      name,
      args,
    );
    await nodesStarted.promise;
    // Let any concurrent map read finish while the node response is held.
    await new Promise<void>((resolve) => setImmediate(resolve));
    // Browser migration adopts a same-label existing child for this year.
    // Its claim protects the node before the later structural migration.
    await fake.store.getOrCreateKv("daily-index", "2026", {
      key: "2026",
      nodeId: "year",
    });
    releaseNodes.resolve();
    const result = await operation;
    expect([...fake.nodes.values()]).toEqual(seed);
    expect(result.result?.isError).toBe(true);
    expect(toolText(result)).toContain("protected");
    expect(fake.batches).toHaveLength(0);
  },
);

test("the daily container and calendar scaffold are protected; a day stays content (#271)", async () => {
  const fake = makeStore(fixture());
  await callTool(fake.store, "add_to_today", {
    text: "x",
    date: "2026-07-03",
  });
  // Delete cascades, so every rule applies to every scaffold level.
  for (const key of ["container", "2026", "2026-07", "week:2026-06-29"]) {
    const nodeId = fake.kv.get(key)!.nodeId;
    const text = fake.nodes.get(nodeId)!.text;

    const del = await callTool(fake.store, "delete_node", { nodeId });
    expect(del.result?.isError).toBe(true);
    expect(fake.nodes.has(nodeId)).toBe(true);

    const changes: RpcParams[] = [
      { text: "  " },
      { isTask: true },
      { completed: true },
    ];
    for (const change of changes) {
      const json = await callTool(fake.store, "update_node", {
        nodeId,
        ...change,
      });
      expect(json.result?.isError).toBe(true);
    }
    expect(fake.nodes.get(nodeId)?.text).toBe(text);
    expect(fake.nodes.get(nodeId)?.completed).toBe(false);
  }

  // Collapse is a position-local field and stays allowed.
  const collapse = await callTool(fake.store, "update_node", {
    nodeId: fake.kv.get("container")!.nodeId,
    collapsed: true,
  });
  expect(collapse.result?.isError).toBeUndefined();

  // A DAY node is content, not scaffold, so it stays freely editable.
  const day = await callTool(fake.store, "update_node", {
    nodeId: fake.kv.get("2026-07-03")!.nodeId,
    completed: true,
  });
  expect(day.result?.isError).toBeUndefined();
});

test("import_opml lands the forest as ONE atomic batch with origin stamped, and a compact receipt", async () => {
  const fake = makeStore(fixture());
  const opml = [
    '<?xml version="1.0"?>',
    '<opml version="2.0"><head><title>t</title></head><body>',
    '<outline text="one" _note="a note line"><outline text="one-a" _complete="true" /></outline>',
    '<outline text="two" _task="true" />',
    "</body></opml>",
  ].join("\n");
  const json = await callTool(fake.store, "import_opml", {
    opml,
    parentId: "a",
  });
  expect(json.result?.isError).toBeUndefined();
  expect(fake.batches).toHaveLength(1);
  const created = inserts(fake.batches[0]!);
  // 2 roots + 1 child + 1 note-derived bullet = 4 fresh nodes, all
  // provenance-stamped.
  expect(created).toHaveLength(4);
  expect(created.every((n) => n.origin === "TestAgent")).toBe(true);
  const roots = created.filter((n) => n.parentId === "a");
  expect(roots.map((n) => n.text)).toEqual(["one", "two"]);
  expect(created.find((n) => n.text === "two")?.isTask).toBe(true);
  expect(created.find((n) => n.text === "one-a")?.completed).toBe(true);
  // The receipt names the root ids and never echoes the whole forest.
  const text = toolText(json);
  expect(text).toContain(roots[0]!.id);
  expect(text).toContain(roots[1]!.id);
  expect(text).not.toContain("one-a");
});

test("import_opml dryRun writes and claims nothing; the real import lands under the day", async () => {
  const fake = makeStore(fixture());
  const opml =
    '<opml version="2.0"><body><outline text="from-agent" /></body></opml>';

  const targets: RpcParams[] = [{ date: "2026-07-03" }, { parentId: "a" }];
  for (const target of targets) {
    const dry = await callTool(fake.store, "import_opml", {
      opml,
      ...target,
      dryRun: true,
    });
    expect(dry.result?.isError).toBeUndefined();
  }
  expect(fake.batches).toHaveLength(0);
  expect(fake.nodes.size).toBe(3);
  // A dry run must not claim daily-index ids either: a kv claim IS a write.
  expect(fake.kv.size).toBe(0);

  const real = await callTool(fake.store, "import_opml", {
    opml,
    date: "2026-07-03",
  });
  expect(real.result?.isError).toBeUndefined();
  expect(fake.batches).toHaveLength(1);
  const dayId = fake.kv.get("2026-07-03")!.nodeId;
  const imported = [...fake.nodes.values()].find(
    (n) => n.text === "from-agent",
  );
  expect(imported?.parentId).toBe(dayId);
});

test("import_opml over the 5,000-node ceiling is refused, nothing written", async () => {
  const fake = makeStore(fixture());
  const opml = `<opml version="2.0"><body>${'<outline text="x" />'.repeat(5001)}</body></opml>`;
  const json = await callTool(fake.store, "import_opml", { opml });
  expect(json.result?.isError).toBe(true);
  expect(fake.batches).toHaveLength(0);
});

test("reads an outline, exports its scoped OPML, and imports it under another node", async () => {
  const fake = makeStore(fixture());
  const outline = toolText(await callTool(fake.store, "get_outline", {}));
  expect(outline).toContain("- alpha (id: a)");
  expect(outline).toContain("  - alpha one (id: a1)");
  const whole = toolText(await callTool(fake.store, "export_opml", {}));
  // No preamble: the text is the document itself.
  expect(whole.startsWith('<?xml version="1.0"?>')).toBe(true);
  expect(whole).toContain("alpha");
  expect(whole).toContain("bravo");

  // Scope mirrors get_outline: the root is included, siblings are not.
  const scoped = toolText(
    await callTool(fake.store, "export_opml", { nodeId: "a" }),
  );
  expect(scoped).toContain("alpha one");
  expect(scoped).not.toContain("bravo");

  const json = await callTool(fake.store, "import_opml", {
    opml: scoped,
    parentId: "b",
  });
  expect(json.result?.isError).toBeUndefined();
  const created = inserts(fake.batches[0]!);
  expect(created.map((n) => n.text)).toEqual(["alpha", "alpha one"]);
  expect(created[0]!.parentId).toBe("b");
  expect(created[1]!.parentId).toBe(created[0]!.id);
});

test("export_opml over the 5,000-node ceiling rejects, never truncates", async () => {
  const seed: Node[] = [createNode({ id: "root", text: "root" })];
  let prev: string | null = null;
  for (let i = 0; i < 5001; i++) {
    const id = `c${i}`;
    seed.push(
      createNode({
        id,
        text: `child ${i}`,
        parentId: "root",
        prevSiblingId: prev,
      }),
    );
    prev = id;
  }
  const { store } = makeStore(seed);
  const json = await callTool(store, "export_opml", { nodeId: "root" });
  expect(json.result?.isError).toBe(true);

  // Scoping down to a subtree under the ceiling still works.
  const scoped = await callTool(store, "export_opml", { nodeId: "c0" });
  expect(scoped.result?.isError).toBeUndefined();
  expect(toolText(scoped)).toContain("child 0");
});

test("a store fault surfaces as a tool error with the real message", async () => {
  // Store faults used to become protocol-level -32603 "internal error",
  // which hid a compound-SELECT failure behind a generic
  // message. They now match commit(): an isError tool result carrying the
  // store's own diagnostic (the caller is the shard owner's own agent).
  const broken: OutlineStore = {
    ...makeStore([]).store,
    getNodes: () => {
      throw new Error("too many terms in compound SELECT: SQLITE_ERROR");
    },
  };
  const json = await callTool(broken, "get_outline", {});
  expect(json.result?.isError).toBe(true);
  expect(toolText(json)).toContain("too many terms in compound SELECT");
});

test("get_image returns only images an agent can already see in outline text", async () => {
  const shown = "11111111-1111-4111-8111-111111111111.png";
  const hidden = "22222222-2222-4222-8222-222222222222.jpg";
  const orphan = "33333333-3333-4333-8333-333333333333.png";
  const huge = "44444444-4444-4444-8444-444444444444.webp";
  const forged = "55555555-5555-4555-8555-555555555555.gif";
  const { store } = makeStore([
    createNode({ id: "a", text: `Rail ![](images/${shown} "60% 1383x2034")` }),
    createNode({
      id: "b",
      // Redaction turns the last part into `![spoiler](images/…)`.
      text: `Private ||![](images/${hidden})|| ![](images/${huge}) !||x||(images/${forged})`,
      prevSiblingId: "a",
    }),
    // No read can reach a note whose parent is gone.
    createNode({ id: "c", text: `![](images/${orphan})`, parentId: "gone" }),
  ]);
  const bytes = new Uint8Array([137, 80, 78, 71, 0, 255]);
  const reads: string[] = [];
  let loaded = 0;
  const call = async (name: string) => {
    const response = await Effect.runPromise(
      handleMcp(
        new Request("http://test/api/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_image", arguments: { name } },
          }),
        }),
        store,
        permissionsFor({
          plan: "unlimited",
          admin: false,
          scope: "read",
          legacyLeaf: false,
        }),
        undefined,
        {
          // SAFETY: get_image reads no environment bindings.
          env: {} as McpContext["env"],
          session: null,
          executionCtx: { waitUntil() {} },
          readImage: async (file) => {
            reads.push(file);
            return {
              size: file === huge ? 3_750_001 : bytes.byteLength,
              arrayBuffer: async () => {
                loaded++;
                return bytes.buffer;
              },
            };
          },
        },
      ),
    );
    // SAFETY: parsed from the JSON-RPC body our own handleMcp serializes.
    return (await response.json()) as {
      result: {
        content: Array<Record<string, string>>;
        isError?: boolean;
      };
    };
  };

  // The name is accepted as written in the Markdown or bare.
  for (const name of [shown, `images/${shown}`])
    expect((await call(name)).result).toEqual({
      content: [{ type: "image", data: "iVBORwD/", mimeType: "image/png" }],
    });
  expect(reads).toEqual([shown, shown]);

  // Inside a spoiler, made to look like an image only by redaction, or in no
  // note a read can reach: refused before storage is read.
  for (const name of [hidden, forged, orphan]) {
    const refused = (await call(name)).result;
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain("Image not found");
  }
  expect(reads).toEqual([shown, shown]);

  // Too large: refused from its size, without loading the bytes.
  loaded = 0;
  const large = (await call(huge)).result;
  expect(large.isError).toBe(true);
  expect(large.content[0]?.text).toContain("larger than 3.75 MB");
  expect(loaded).toBe(0);
});
