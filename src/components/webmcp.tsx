import { useRouter } from "@tanstack/react-router";
import { Predicate, Schema, type JsonSchema } from "effect";
import { useEffect } from "react";

import { getNodeActionBridge } from "../data/command-bridge";
import { peekEditorFeatures } from "../data/editor-features";
import { FeedbackSubmission, openFeedbackReport } from "../data/feedback";
import { isMirrorsEnabled } from "../data/flags";
import { flattenInline } from "../data/inline-text";
import { useMembership } from "../data/membership";
import { getSelectionRootIds } from "../data/selection-state";
import { redactSpoilers } from "../data/spoiler";
import { getSpotlightSnapshot, setSpotlightEnabled } from "../data/spotlight";
import { validateOutlineSearch } from "../data/tags";
import { buildTrail, trueSourceOf } from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import { getViewRootId } from "../data/view-state";
import { contentIdForKey, instanceIdForKey } from "../data/visible-order";
import { useSession } from "../lib/auth-client";
import { endSession } from "../plugins/focus/actions";
import { openFocusPicker } from "../plugins/focus/picker";
import { remaining, togglePause } from "../plugins/focus/session";
import { readSession, updateSession } from "../plugins/focus/store";
import {
  getShowCompletedSnapshot,
  useShowCompleted,
} from "./show-completed-provider";
import { readActiveSelectionSource } from "./wrap";

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema.JsonSchema;
  annotations?: {
    readOnlyHint?: boolean;
    untrustedContentHint?: boolean;
    consequentialHint?: boolean;
  };
  execute: (
    input: Schema.JsonObject,
    options: { signal: AbortSignal },
  ) => Promise<Schema.Json>;
};

interface ToolContext {
  registerTool(tool: Tool, options: { signal: AbortSignal }): Promise<void>;
  waitForToolsUntil?(ready: Promise<void>): void;
}

interface ToolCallParams {
  name: string;
  arguments: Schema.JsonObject;
}

const JsonObject = Schema.Record(Schema.String, Schema.Json);
const ToolList = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      inputSchema: Schema.StructWithRest(
        Schema.Struct({ properties: Schema.optionalKey(JsonObject) }),
        [JsonObject],
      ),
      annotations: Schema.Struct({
        title: Schema.String,
        readOnlyHint: Schema.Boolean,
        destructiveHint: Schema.Boolean,
      }),
    }),
  ),
});

const RpcResponse = Schema.Union([
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ result: Schema.Json }),
]);
const ToolFailure = Schema.Struct({
  isError: Schema.Literal(true),
  content: Schema.Array(Schema.Struct({ text: Schema.String })),
});

async function call(
  account: string,
  signal: AbortSignal,
  method: "tools/list" | "tools/call",
  params?: ToolCallParams,
) {
  const response = await fetch("/api/webmcp", {
    method: "POST",
    mode: "same-origin",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/json",
      "x-dotflowy-account": account,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok)
    throw new Error(
      "Dotflowy session unavailable. Reopen Dotflowy and check whether any requested change was saved before retrying.",
    );
  const body = Schema.decodeUnknownSync(RpcResponse)(await response.json());
  if ("error" in body) throw new Error(body.error.message);
  return body.result;
}

function localTool<S extends Schema.Top & { readonly DecodingServices: never }>(
  spec: Omit<Tool, "execute" | "inputSchema">,
  schema: S,
  authorize: (signal: AbortSignal, args: S["Type"]) => Promise<void>,
  action: (args: S["Type"]) => Schema.Json | Promise<Schema.Json>,
): Tool {
  return {
    ...spec,
    inputSchema: Schema.toJsonSchemaDocument(schema).schema,
    execute: async (input, { signal }) => {
      const args = Schema.decodeUnknownSync(schema, {
        onExcessProperty: "error",
      })(input);
      await authorize(signal, args);
      signal.throwIfAborted();
      return action(args);
    },
  };
}

const noInput = Schema.Struct({});
const NodeTarget = Schema.Struct({ nodeId: Schema.NullOr(Schema.String) });
const isTextReplacement = Schema.is(
  Schema.Struct({ nodeId: Schema.String, text: Schema.String }),
);
const ExpectedBranchId = Schema.NullOr(Schema.String).annotate({
  description:
    "For ‘add here’, copy openBranch.id from get_editor_context (null for Home). Omit for an explicit destination. A changed branch refuses the write.",
});
const expectedBranchIdProperty =
  Schema.toJsonSchemaDocument(ExpectedBranchId).schema;
const ViewFilter = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(512)),
});
const Toggle = Schema.Struct({ enabled: Schema.Boolean });
const FocusControl = Schema.Struct({
  sessionId: Schema.String,
  action: Schema.Literals(["pause", "resume", "end"]),
});
const FeedbackDraft = Schema.Struct({
  kind: FeedbackSubmission.fields.kind,
  message: FeedbackSubmission.fields.message,
});

/** The site-tool registry belongs to the authenticated page, not to a zoom
 * route. Resolve editor state at execution time so zoom/selection changes
 * don't re-register tools or leave callbacks pointing at an old editor. */
export function WebMcp(): null {
  const { data: session } = useSession();
  const account = session?.user.id;
  const { plan } = useMembership();
  const router = useRouter();
  const { setShowCompleted } = useShowCompleted();

  useEffect(() => {
    // SAFETY: ModelContext is not in the pinned DOM types. Detect the
    // experimental browser interface before using it.
    const context = (document as Document & { modelContext?: ToolContext })
      .modelContext;
    if (
      !account ||
      !plan ||
      window.top !== window ||
      !Predicate.isFunction(context?.registerTool)
    )
      return;
    const lifetime = new AbortController();
    const list = async (signal: AbortSignal) =>
      Schema.decodeUnknownSync(ToolList)(
        await call(account, signal, "tools/list"),
      ).tools;
    const authorize = async (signal: AbortSignal, required: string) => {
      const available = await list(AbortSignal.any([signal, lifetime.signal]));
      lifetime.signal.throwIfAborted();
      if (!available.some((tool) => tool.name === required))
        throw new Error("This tool is not available for this account.");
    };
    const outline = (signal: AbortSignal) => authorize(signal, "get_outline");
    const focus = async (signal: AbortSignal) => {
      await outline(signal);
      if (!peekEditorFeatures().focusSessions)
        throw new Error("Focus sessions are disabled in Dotflowy settings.");
    };

    const ready = (async () => {
      const available = await list(lifetime.signal);
      const canUseOutline = available.some(
        (tool) => tool.name === "get_outline",
      );
      const definitions: Tool[] = available.map((tool) => ({
        name: tool.name,
        title: tool.annotations.title,
        description:
          tool.name === "add_node"
            ? `${tool.description} For “add here”, read get_editor_context, pass openBranch.id as expectedBranchId, and omit parentId.`
            : tool.name === "update_node"
              ? `${tool.description} Text cannot be replaced while the user is focused in the same bullet, including a mirror. Ask them to leave the bullet before retrying.`
              : tool.description,
        inputSchema:
          tool.name === "add_node"
            ? {
                ...tool.inputSchema,
                properties: {
                  ...tool.inputSchema.properties,
                  expectedBranchId: expectedBranchIdProperty,
                },
              }
            : tool.inputSchema,
        annotations: {
          readOnlyHint: tool.annotations.readOnlyHint,
          untrustedContentHint: tool.name !== "get_pro_trial",
          consequentialHint: tool.annotations.destructiveHint,
        },
        execute: async (args, { signal }) => {
          const combined = AbortSignal.any([signal, lifetime.signal]);
          combined.throwIfAborted();
          const input = Schema.decodeUnknownSync(JsonObject)(args);
          if (tool.name === "update_node" && isTextReplacement(input)) {
            const focused = getNodeActionBridge()?.findFocusedId();
            const index = getTreeIndex();
            if (
              focused &&
              contentIdForKey(index, focused) ===
                trueSourceOf(index, input.nodeId)
            )
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: "That bullet is currently focused. No update was saved. Ask the user to leave the bullet before retrying.",
                  },
                ],
              };
          }
          let argumentsForServer = input;
          if (tool.name === "add_node" && "expectedBranchId" in input) {
            const { expectedBranchId: expected, ...nodeArgs } = input;
            const expectedBranchId =
              Schema.decodeUnknownSync(ExpectedBranchId)(expected);
            // Check the tab immediately before dispatch. The server still owns
            // validation and permissions for the explicit destination we send.
            const message =
              !getNodeActionBridge() ||
              router.state.status === "pending" ||
              getViewRootId() !== expectedBranchId
                ? "The open branch changed or is no longer open. No bullet was added. Read get_editor_context again and confirm where the bullet belongs before retrying."
                : nodeArgs.parentId !== undefined &&
                    nodeArgs.parentId !== expectedBranchId
                  ? "parentId does not match expectedBranchId. No bullet was added. Omit parentId to add to the observed branch."
                  : null;
            if (message)
              return {
                isError: true,
                content: [{ type: "text", text: message }],
              };
            argumentsForServer = {
              ...nodeArgs,
              parentId: expectedBranchId,
            };
          }
          const result = await call(account, combined, "tools/call", {
            name: tool.name,
            arguments: argumentsForServer,
          });
          const failure = Schema.decodeUnknownOption(ToolFailure)(result);
          if (failure._tag === "Some")
            throw new Error(
              failure.value.content[0]?.text ??
                "Dotflowy refused this tool call.",
            );
          return result;
        },
      }));
      definitions.push(
        localTool(
          {
            name: "draft_feedback",
            title: "Draft feedback for review",
            description:
              "Open Dotflowy's feedback form with the requested message for the user to review. Only the user can send it. Existing drafts are not overwritten. Do not include credentials or unrelated private content.",
          },
          FeedbackDraft,
          (signal, { kind }) =>
            kind === "bug"
              ? authorize(signal, "list_my_feedback")
              : outline(signal),
          ({ kind, message }) => {
            if (!openFeedbackReport(kind, message))
              throw new Error(
                "The feedback form already has a draft or is unavailable.",
              );
            return { opened: true, submitted: false };
          },
        ),
      );

      if (canUseOutline)
        definitions.push(
          localTool(
            {
              name: "get_editor_context",
              title: "Read current editor context",
              description:
                "Read the open branch and focused bullet (IDs and labels), branch breadcrumbs, selection, and whether a filter is active. For an 'add here' request, pass openBranch.id to add_node as expectedBranchId. Use get_outline for branch contents.",
              annotations: { readOnlyHint: true, untrustedContentHint: true },
            },
            noInput,
            outline,
            (): Schema.JsonObject => {
              const bridge = getNodeActionBridge();
              if (!bridge) return { editorOpen: false };
              const rootId = getViewRootId();
              const focused = bridge.findFocusedId();
              const focusedNodeId = focused ? instanceIdForKey(focused) : null;
              const index = getTreeIndex();
              const label = (id: string) => {
                const text = index.byId.get(
                  isMirrorsEnabled() ? trueSourceOf(index, id) : id,
                )?.text;
                return text === undefined
                  ? null
                  : flattenInline(redactSpoilers(text)).trim().slice(0, 200) ||
                      "Untitled";
              };
              const selection = focused ? readActiveSelectionSource() : null;
              // Redacting only a slice could leak a spoiler whose fences are outside
              // that slice. Don't disclose text selections in a spoiler-bearing row.
              const selectedText =
                selection &&
                redactSpoilers(selection.source) === selection.source
                  ? selection.source
                      .slice(selection.start, selection.end)
                      .slice(0, 1500) || null
                  : null;
              const { q } = validateOutlineSearch(router.state.location.search);
              return {
                editorOpen: true,
                rootId,
                openBranch: {
                  id: rootId,
                  text: rootId === null ? "Home" : label(rootId),
                  breadcrumbs: buildTrail(index, rootId)
                    .slice(-9, -1)
                    .map(({ id }) => ({ id, text: label(id) })),
                },
                focusedNodeId,
                focusedNode:
                  focusedNodeId === null
                    ? null
                    : { id: focusedNodeId, text: label(focusedNodeId) },
                selectedNodeIds: getSelectionRootIds().slice(0, 100),
                selectedText,
                // A human can search inside a spoiler without typing its fences.
                filterActive: Boolean(q),
                showCompleted: getShowCompletedSnapshot(),
                spotlight: getSpotlightSnapshot(),
              };
            },
          ),
          localTool(
            {
              name: "open_outline_node",
              title: "Open outline node",
              description:
                "Zoom this tab to an existing bullet by ID. Pass null to open Home. Does not change bullets.",
            },
            NodeTarget,
            outline,
            async ({ nodeId }) => {
              if (nodeId !== null && !getTreeIndex().byId.has(nodeId))
                throw new Error("Bullet is not available in this tab.");
              if (nodeId === null) await router.navigate({ to: "/" });
              else
                await router.navigate({ to: "/$nodeId", params: { nodeId } });
              return { nodeId };
            },
          ),
          localTool(
            {
              name: "set_outline_filter",
              title: "Filter the open outline",
              description:
                "Apply a DQL filter to the open outline (for example is:todo -is:complete). Use an empty string to clear it. Use search_nodes to read matches rather than changing this tab.",
            },
            ViewFilter,
            outline,
            async ({ query }) => {
              if (!getNodeActionBridge())
                throw new Error("Open an outline first.");
              const current = validateOutlineSearch(
                router.state.location.search,
              );
              // The route owns the zoom root; a focused stream section is not the
              // route root. Update only the search string on the existing route.
              await router.navigate({
                to: ".",
                search: () => ({ ...current, q: query.trim() || undefined }),
                resetScroll: false,
                state: (prev) => prev,
              });
              return { filtered: Boolean(query.trim()) };
            },
          ),
          localTool(
            {
              name: "set_show_completed",
              title: "Show or hide completed bullets",
              description:
                "Set whether completed bullets are visible in this browser. Does not change completion state.",
            },
            Toggle,
            outline,
            ({ enabled }) => {
              setShowCompleted(enabled);
              return { showCompleted: enabled };
            },
          ),
          localTool(
            {
              name: "set_spotlight",
              title: "Set spotlight mode",
              description:
                "Turn this browser's spotlight mode on or off, dimming surrounding bullets when enabled.",
            },
            Toggle,
            outline,
            ({ enabled }) => {
              setSpotlightEnabled(enabled);
              return { spotlight: enabled };
            },
          ),
          localTool(
            {
              name: "get_focus_session",
              title: "Read focus session",
              description:
                "Read this browser's current focus timer and session ID. Does not read the bullet text or any reflection.",
              annotations: { readOnlyHint: true },
            },
            noInput,
            focus,
            () => {
              const session = readSession();
              return {
                session: session && {
                  id: session.id,
                  nodeId: session.nodeId,
                  phase: session.phase,
                  paused: session.pausedAt !== null,
                  secondsRemaining: Math.max(
                    0,
                    Math.ceil(remaining(session, Date.now()) / 1000),
                  ),
                },
              };
            },
          ),
          localTool(
            {
              name: "open_focus_setup",
              title: "Open focus timer setup",
              description:
                "Open the existing focus timer picker for a bullet, or for the current branch if nodeId is null. The user chooses the timer and starts it.",
            },
            NodeTarget,
            focus,
            ({ nodeId }) => {
              const bridge = getNodeActionBridge();
              const target = nodeId ?? getViewRootId();
              if (!bridge || !target || !getTreeIndex().byId.has(target))
                throw new Error("Open or specify a bullet first.");
              openFocusPicker(target, bridge.getCtx());
              return { opened: true, started: false };
            },
          ),
          localTool(
            {
              name: "control_focus_session",
              title: "Pause, resume, or end focus",
              description:
                "Pause, resume, or end the specified active focus session. Get the session ID from get_focus_session. Ending does not complete the bullet or save a reflection.",
              annotations: { consequentialHint: true },
            },
            FocusControl,
            focus,
            ({ sessionId, action }) => {
              const session = readSession();
              if (
                !session ||
                session.id !== sessionId ||
                session.phase === "reflect"
              )
                throw new Error("That focus session is no longer active.");
              if (action === "end") endSession(false);
              else {
                if (session.phase === "ready")
                  throw new Error(
                    "Use the focus controls to start the next round.",
                  );
                updateSession((current) =>
                  current?.id === sessionId &&
                  (current.pausedAt !== null) === (action === "resume")
                    ? togglePause(current, Date.now())
                    : current,
                );
              }
              return { sessionId, action };
            },
          ),
        );

      for (const tool of definitions) {
        lifetime.signal.throwIfAborted();
        await context.registerTool(tool, { signal: lifetime.signal });
      }
    })().catch(() => lifetime.abort());
    context.waitForToolsUntil?.(ready);
    return () => lifetime.abort();
  }, [account, plan, router, setShowCompleted]);
  return null;
}
