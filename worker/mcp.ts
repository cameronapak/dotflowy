/**
 * The MCP endpoint: Model Context Protocol over stateless Streamable HTTP.
 *
 * Deliberately hand-rolled as one Effect pipeline instead of Effect's own
 * `McpServer.layerHttp` or the official SDK: both keep per-client session state
 * in isolate memory, and Workers isolates are neither long-lived nor sticky —
 * a follow-up POST can land on a fresh isolate and find no session. So this
 * server is STATELESS by design (the spec's no-session mode): every POST is
 * self-contained, `initialize` returns no `Mcp-Session-Id`, GET streams are
 * declined with 405. Outline state stays in the per-user DO; feedback stays in D1.
 *
 * The protocol surface is small on purpose: initialize / ping / tools / resources. Tool
 * input schemas are DERIVED from the registry's Effect Schemas
 * (`Schema.toJsonSchemaDocument`), so the contract `tools/list` publishes and
 * the validator `tools/call` enforces are the same value.
 * JSON-RPC-level failures (parse, bad request, unknown method/tool, bad args)
 * map to typed error responses; tool-level refusals and store faults surface
 * as `isError` tool results carrying their real reason (the caller is the
 * store owner's own agent); only unexpected
 * non-store defects collapse to -32603.
 */

import {
  Effect,
  JsonSchema as EffectJsonSchema,
  Predicate,
  Schema,
  SchemaAST,
} from "effect";

import type { Can } from "../src/data/permissions";

import { chatgptPath } from "./mcp-paths";
import {
  type AfterTextWrite,
  type McpContext,
  type OutlineStore,
  type ToolResult,
  tools,
} from "./mcp-tools";
import { widgetAssets, widgetUri } from "./mcp-widget";
import { APP_VERSION } from "./version";

// --- Protocol constants -------------------------------------------------------

/** Spec revisions this server speaks. `initialize` echoes the client's version
 *  when supported and counter-offers the newest otherwise. */
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = "2025-06-18";

/** `version` is informational: MCP clients negotiate `protocolVersion` (the spec
 *  date, above) and never pin a server version. It still has to be TRUE — read
 *  from package.json, not typed here. */
const SERVER_INFO = {
  name: "dotflowy",
  title: "Dotflowy",
  version: APP_VERSION,
  // Additive display metadata: icon-aware clients can render it without
  // changing the protocol revisions this server actually implements.
  icons: [
    {
      src: "https://app.dotflowy.com/icon-192.png",
      mimeType: "image/png",
      sizes: ["192x192"],
    },
  ],
};

const SERVER_INSTRUCTIONS =
  'Dotflowy is the user\'s personal outline (nested bullets; some are to-dos; daily notes live under a "Daily" container). ' +
  "Use get_outline or the default search_nodes format for the node IDs that writes need. " +
  "add_to_today and mirror_to_today are the fastest ways to put something on the user's daily note; " +
  'pass `timeZone` (e.g. "America/New_York") so an omitted `date` resolves to the user\'s own today. ' +
  "Set `sourceApp` to the app you run in, not the model. Supply the original item's exact `sourceUrl` if known: HTTPS from any site or a supported Obsidian or Slack navigation link. Without a link, use `sourceService` only for a listed service. Mirrors use the original note's source.";

// JSON-RPC 2.0 error codes.
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
// Server-defined range (-32000..-32099): the caller's plan doesn't include agent
// access (#170). A JSON-RPC error, not a tool `isError`, so a free connection
// can still initialize + discover but no tool call ever touches the outline.
const UPGRADE_REQUIRED = -32001;
const UPGRADE_MESSAGE =
  "Agent access requires Pro or Founding. Open https://app.dotflowy.com/settings#billing to opt into a 14-day Pro trial with no card required, if eligible, or subscribe. Browser Checkout must be completed; connecting an agent does not start a trial.";

// --- Wire schemas (the /api/mcp trust boundary) --------------------------------

const JsonRpcIdSchema = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Null,
]);
type JsonRpcId = Schema.Schema.Type<typeof JsonRpcIdSchema>;

const JsonRpcMessageSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  // Absent id = a notification (no response expected).
  id: Schema.optional(JsonRpcIdSchema),
  method: Schema.String,
  // Params arrive as raw JSON off the request body; each method decodes its
  // own shape below.
  params: Schema.optional(Schema.Json),
});

const InitializeParamsSchema = Schema.Struct({
  protocolVersion: Schema.optional(Schema.String),
});

const CallToolParamsSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Json),
});

/** A JSON-RPC params value: raw JSON off the request body, pre-decode. */
type RpcJson = (typeof JsonRpcMessageSchema.Type)["params"];

// --- Response builders ----------------------------------------------------------

/** CORS for browser-based MCP clients (e.g. the inspector). Safe to be open:
 *  the endpoint is bearer-token gated, never cookie-authenticated. */
const CORS_HEADERS = {
  "cache-control": "private, no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "content-type, authorization, mcp-protocol-version, mcp-session-id",
};

/** A JSON-RPC 2.0 response body: exactly one of result or error. */
type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: RpcResult }
  | {
      jsonrpc: "2.0";
      id: JsonRpcId;
      error: { code: number; message: string };
    };

function json(data: JsonRpcResponse, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS },
  });
}

function rpcResult(id: JsonRpcId, result: RpcResult): Response {
  return json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: JsonRpcId, code: number, message: string): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } });
}

/** A notification was accepted; there is nothing to say back. */
function accepted(): Response {
  return new Response(null, { status: 202, headers: CORS_HEADERS });
}

/** The CORS preflight response — storeless, so worker/index.ts can answer the
 *  pre-auth OPTIONS on /mcp without fabricating an outline store. */
export function mcpCorsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

// --- tools/list ------------------------------------------------------------------
// Computed once at module load: the registry is static, and deriving the JSON
// Schema from each tool's Effect Schema here guarantees the published contract
// can't drift from the decoder used in tools/call below.

/** One tools/list entry: the tool's name, doc, and registry-derived input
 *  schema (a JSON Schema document, per toJsonSchemaDocument). */
interface ToolDescriptor {
  title?: string;
  icons?: {
    src: string;
    mimeType: string;
    sizes: string[];
    theme: "light" | "dark";
  }[];
  _meta?: {
    ui: { resourceUri: string } | { visibility: ["app"] };
    "openai/ui"?: { entrypoints: { type: "global" | "thread" }[] };
  };
  name: string;
  description: string;
  inputSchema: EffectJsonSchema.JsonSchema;
  outputSchema?: EffectJsonSchema.JsonSchema;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    openWorldHint: boolean;
  };
}

type WidgetResource = ReturnType<typeof widgetAssets>["widgetResource"];
/** The result payloads this server returns: handshake metadata, tools,
 *  resources, or nothing (ping). */
type RpcResult =
  | {
      protocolVersion: string;
      capabilities: {
        tools: { listChanged: boolean };
        resources?: Record<string, never>;
      };
      serverInfo: typeof SERVER_INFO;
      instructions: string;
    }
  | { tools: ToolDescriptor[] }
  | { resources: WidgetResource[] }
  | { contents: (WidgetResource & { text: string })[] }
  | { resourceTemplates: never[] }
  | ToolResult
  | {
      content: [{ type: "text"; text: string }];
      structuredContent: { outlineAccess: "unavailable" };
      _meta: { outlineAccess: "unavailable" };
    }
  | Record<string, never>;

const readOptions = (name: string) =>
  name === "get_outline" || name === "search_nodes"
    ? ({ onExcessProperty: "error", errors: "all" } as const)
    : undefined;

function publishedSchema(
  schema: Schema.Top,
  options?: ReturnType<typeof readOptions>,
): EffectJsonSchema.JsonSchema {
  // Effect exports an empty Struct as "any non-null value". MCP requires an
  // object schema, and SDK clients such as Kody reject the whole tools/list
  // when one tool lacks it.
  // Check the encoded side: that is the shape arguments arrive in.
  const ast = SchemaAST.toEncoded(schema.ast);
  const doc = Schema.toJsonSchemaDocument(schema, options);
  if (
    ast._tag === "Objects" &&
    !ast.propertySignatures.length &&
    !ast.indexSignatures.length
  ) {
    const { title, description } = doc.schema;
    return {
      ...(title !== undefined && { title }),
      ...(description !== undefined && { description }),
      type: "object",
      properties: {},
    };
  }
  const jsonSchema = { ...doc.schema };
  if (Object.keys(doc.definitions).length)
    jsonSchema["$defs"] = doc.definitions;
  return jsonSchema;
}

const describe = (tool: (typeof tools)[number]): ToolDescriptor => {
  const descriptor: ToolDescriptor = {
    name: tool.name,
    description: tool.description,
    inputSchema: publishedSchema(tool.input, readOptions(tool.name)),
    annotations: {
      title: tool.title,
      readOnlyHint: !tool.requires.includes("outline.write"),
      destructiveHint: tool.destructive,
      openWorldHint: tool.openWorld ?? false,
    },
  };
  if (tool.widget) descriptor._meta = { ui: { resourceUri: widgetUri } };
  if (tool.name === "show_outline" && descriptor._meta) {
    descriptor.title = "Dotflowy";
    descriptor.icons = (["light", "dark"] as const).map((theme) => ({
      src: `https://app.dotflowy.com/dotflowy-flat-${theme}.svg`,
      mimeType: "image/svg+xml",
      sizes: ["512x512"],
      theme,
    }));
    descriptor._meta["openai/ui"] = {
      entrypoints: [{ type: "global" }, { type: "thread" }],
    };
  }
  if (tool.appOnly) descriptor._meta = { ui: { visibility: ["app"] } };
  if (tool.output) descriptor.outputSchema = publishedSchema(tool.output);
  return descriptor;
};
const published = tools.map((tool) => ({ tool, descriptor: describe(tool) }));
// Browser clients vary in their confirmation behavior. Leave irreversible
// deletes, bulk imports, and sending feedback to the existing human UI until
// there is a review path. New MCP tools are not implicitly exposed here.
const browserTools = new Set([
  "get_pro_trial",
  "list_my_feedback",
  "list_feedback",
  "get_outline",
  "search_nodes",
  "export_opml",
  "add_node",
  "add_subtree",
  "add_to_today",
  "mirror_node",
  "mirror_to_today",
  "update_node",
  "move_nodes",
]);

// --- Dispatch --------------------------------------------------------------------

const decodeOrNull = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S,
  value: RpcJson,
): S["Type"] | null => {
  const result = Schema.decodeUnknownOption(schema)(value);
  return result._tag === "Some" ? result.value : null;
};

function handleInitialize(
  id: JsonRpcId,
  params: RpcJson,
  browser: boolean,
): Response {
  const parsed = decodeOrNull(InitializeParamsSchema, params ?? {});
  const requested = parsed?.protocolVersion;
  const protocolVersion =
    requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : LATEST_PROTOCOL_VERSION;
  return rpcResult(id, {
    protocolVersion,
    capabilities: {
      tools: { listChanged: false },
      ...(!browser && { resources: {} }),
    },
    serverInfo: SERVER_INFO,
    instructions: SERVER_INSTRUCTIONS,
  });
}

function handleToolCall(
  id: JsonRpcId,
  params: RpcJson,
  store: OutlineStore,
  afterTextWrite: AfterTextWrite | undefined,
  can: Can,
  context: McpContext | undefined,
): Effect.Effect<Response> {
  const call = decodeOrNull(CallToolParamsSchema, params);
  if (!call) {
    return Effect.succeed(
      rpcError(id, INVALID_PARAMS, "expected params {name, arguments}"),
    );
  }
  const tool = tools.find((t) => t.name === call.name);
  if (
    !tool ||
    (tool.appOnly && !context?.issueTicket) ||
    (tool.requires.includes("admin.readFeedback") && !can("admin.readFeedback"))
  )
    return Effect.succeed(
      rpcError(id, INVALID_PARAMS, `unknown tool: ${call.name}`),
    );

  // Discovery is not authorization: refuse direct calls to hidden write tools.
  if (tool.requires.includes("outline.write") && !can("outline.write"))
    return Effect.succeed(
      rpcResult(id, {
        content: [
          {
            type: "text",
            text: "This API key is read-only. Create a Read and write key in Dotflowy Settings → Connections → API keys to make changes.",
          },
        ],
        isError: true,
      }),
    );

  const options = readOptions(tool.name);
  const decodeInput = Schema.decodeUnknownEffect(
    tool.input,
    ["submit_feedback", "list_my_feedback"].includes(tool.name) ||
      tool.requires.includes("admin.readFeedback")
      ? { onExcessProperty: "error" }
      : options,
  );
  return decodeInput(call.arguments ?? {}).pipe(
    Effect.mapError((issue) =>
      rpcError(
        id,
        INVALID_PARAMS,
        options ? `${issue.message}\n${tool.description}` : issue.message,
      ),
    ),
    Effect.flatMap((input) =>
      tool.handle(input, store, afterTextWrite, context).pipe(
        Effect.flatMap((result) => {
          if (Predicate.isString(result))
            return Effect.succeed(
              rpcResult(id, { content: [{ type: "text", text: result }] }),
            );
          if (!result._meta || !context?.issueTicket)
            return Effect.succeed(rpcResult(id, result));
          return Effect.tryPromise(context.issueTicket).pipe(
            Effect.map((ticket) =>
              rpcResult(id, { ...result, _meta: { ...result._meta, ticket } }),
            ),
            // A ticket outage must not discard a successful text read.
            Effect.catch(() => {
              console.warn("Embed ticket unavailable");
              return Effect.succeed(rpcResult(id, result));
            }),
          );
        }),
        Effect.catchTag("ToolError", (e) =>
          Effect.succeed(
            rpcResult(id, {
              content: [{ type: "text", text: `Error: ${e.reason}` }],
              isError: true,
            }),
          ),
        ),
      ),
    ),
    // The typed channel above only ever carries the already-built INVALID_PARAMS
    // response; fold it back into the success track.
    Effect.catch((response) => Effect.succeed(response)),
    // A defect here is an unexpected DO/runtime fault — answer inside the
    // protocol (the client can't use an HTTP 500) without leaking internals.
    Effect.catchDefect(() =>
      Effect.succeed(rpcError(id, INTERNAL_ERROR, "internal error")),
    ),
  );
}

function dispatch(
  message: typeof JsonRpcMessageSchema.Type,
  url: URL,
  store: OutlineStore,
  can: Can,
  afterTextWrite?: AfterTextWrite,
  context?: McpContext,
  browser = false,
): Effect.Effect<Response> {
  // A notification (no id) never gets a JSON-RPC response body, whatever the
  // method — `notifications/initialized` and friends land here.
  if (message.id === undefined) return Effect.succeed(accepted());
  const id = message.id;

  // The ChatGPT package only uses existing entitlements. Apply the same
  // surface restriction to discovery and direct calls, including stale clients.
  const chatgpt = url.pathname === chatgptPath;
  const excluded = (name: string) => chatgpt && name === "get_pro_trial";
  switch (message.method) {
    case "initialize":
      return Effect.succeed(handleInitialize(id, message.params, browser));
    case "resources/list":
    case "resources/templates/list":
    case "resources/read": {
      if (browser)
        return Effect.succeed(
          rpcError(id, METHOD_NOT_FOUND, "resources unavailable"),
        );
      const { widgetResource, widgetHtml } = widgetAssets(url.origin);
      if (message.method === "resources/list")
        return Effect.succeed(rpcResult(id, { resources: [widgetResource] }));
      if (message.method === "resources/templates/list")
        return Effect.succeed(rpcResult(id, { resourceTemplates: [] }));
      const params = decodeOrNull(
        Schema.Struct({ uri: Schema.String }),
        message.params,
      );
      return Effect.succeed(
        params?.uri === widgetResource.uri
          ? rpcResult(id, {
              contents: [
                {
                  ...widgetResource,
                  text: widgetHtml,
                },
              ],
            })
          : rpcError(id, -32002, "Unknown resource"),
      );
    }
    case "ping":
      return Effect.succeed(rpcResult(id, {}));
    case "tools/list":
      return Effect.succeed(
        rpcResult(id, {
          // Bearer discovery keeps paid tools visible to a free caller so its
          // client can show why calls fail; the browser hides them.
          tools: published
            .filter(
              ({ tool }) =>
                !excluded(tool.name) &&
                (!browser || browserTools.has(tool.name)) &&
                (!tool.appOnly || !!context?.issueTicket) &&
                tool.requires.every(
                  (path) => can(path) || (path === "agent.use" && !browser),
                ),
            )
            .map(({ descriptor }) => descriptor),
        }),
      );
    case "tools/call":
      // The entitlement gate: initialize/ping/tools/list stay open so a free
      // connection can handshake and see WHY. Tools that do not require
      // agent.use are exempt; feedback enforces its own kind entitlement, and
      // inbox access follows the admin policy, not plan.
      const called = decodeOrNull(CallToolParamsSchema, message.params);
      if (called && excluded(called.name))
        return Effect.succeed(rpcError(id, INVALID_PARAMS, "Unknown tool"));
      if (browser && called && !browserTools.has(called.name))
        return Effect.succeed(
          rpcError(id, INVALID_PARAMS, "tool is not available in the browser"),
        );
      const tool = called && tools.find((t) => t.name === called.name);
      if (chatgpt && !tool)
        return Effect.succeed(rpcError(id, INVALID_PARAMS, "Unknown tool"));
      // A signed-in user can see the account screen without entering the
      // outline handler. No outline data, original arguments or ticket leave here.
      if (
        chatgpt &&
        tool?.requires.includes("agent.use") &&
        !can("agent.use")
      ) {
        const content = [
          {
            type: "text",
            text: "You're connected to Dotflowy. This account doesn't include AI access, so ChatGPT can't open or edit your outline. You can still use Dotflowy on the web.",
          },
        ] satisfies [{ type: "text"; text: string }];
        if (
          tool.widget ||
          (tool.name === "refresh_embed" && context?.issueTicket)
        ) {
          const state = { outlineAccess: "unavailable" } as const;
          return Effect.succeed(
            rpcResult(id, { content, structuredContent: state, _meta: state }),
          );
        }
        return Effect.succeed(rpcResult(id, { content, isError: true }));
      }
      return can("agent.use") || (tool && !tool.requires.includes("agent.use"))
        ? handleToolCall(
            id,
            message.params,
            store,
            afterTextWrite,
            can,
            context,
          )
        : Effect.succeed(rpcError(id, UPGRADE_REQUIRED, UPGRADE_MESSAGE));
    default:
      return Effect.succeed(
        rpcError(id, METHOD_NOT_FOUND, `method not found: ${message.method}`),
      );
  }
}

// --- HTTP surface ------------------------------------------------------------------

/**
 * Handle one HTTP exchange on a remote MCP route or WebMCP for an already-authenticated user.
 * Total: every failure mode becomes a well-formed HTTP/JSON-RPC response, so
 * the caller (worker/index.ts) can treat this as infallible routing.
 *
 * Outline provenance comes from each node-creating tool's required `sourceApp` argument,
 * not from the bearer token.
 *
 * `can` is the caller's permission checker. Without `agent.use`
 * (a free plan) outline tool calls get an upgrade error while the handshake,
 * discovery, trial information and separately authorized feedback stay open.
 * worker/index.ts builds it from the caller's plan, admin role, and scope.
 */
export function handleMcp(
  request: Request,
  store: OutlineStore,
  can: Can,
  afterTextWrite?: AfterTextWrite,
  context?: McpContext,
  browser = false,
): Effect.Effect<Response> {
  switch (request.method) {
    case "OPTIONS":
      return Effect.succeed(mcpCorsPreflight());
    case "POST":
      break;
    default:
      // Stateless mode: no server-initiated SSE stream (GET) and no session to
      // end (DELETE). 405 tells a spec-compliant client to carry on with POSTs.
      return Effect.succeed(
        new Response(JSON.stringify({ error: "method not allowed" }), {
          status: 405,
          headers: {
            "content-type": "application/json",
            allow: "POST, OPTIONS",
            ...CORS_HEADERS,
          },
        }),
      );
  }

  return Effect.gen(function* () {
    const raw = yield* Effect.tryPromise({
      try: () => request.json(),
      catch: () => rpcError(null, PARSE_ERROR, "malformed JSON body"),
    });
    if (Array.isArray(raw)) {
      // JSON-RPC batching was removed in the 2025-06-18 MCP revision; keep the
      // surface single-message.
      return yield* Effect.fail(
        rpcError(null, INVALID_REQUEST, "batch requests are not supported"),
      );
    }
    const message = yield* Schema.decodeUnknownEffect(JsonRpcMessageSchema)(
      raw,
    ).pipe(
      Effect.mapError((issue) =>
        rpcError(null, INVALID_REQUEST, issue.message),
      ),
    );
    return yield* dispatch(
      message,
      new URL(request.url),
      store,
      can,
      afterTextWrite,
      context,
      browser,
    );
  }).pipe(
    // The typed error channel only ever carries already-built error Responses.
    Effect.catch((response) => Effect.succeed(response)),
    // Honor the "total routing" contract: an unexpected defect outside
    // handleToolCall (which self-guards) still answers inside the protocol
    // rather than escaping as an HTTP 500 the client can't parse.
    Effect.catchDefect(() =>
      Effect.succeed(rpcError(null, INTERNAL_ERROR, "internal error")),
    ),
  );
}
