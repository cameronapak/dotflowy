# 0098: WebMCP uses the signed-in tab and existing agent actions

## Decision

WebMCP is an experimental browser adapter, not another backend or a substitute
for bearer-authorized MCP and CLI (ADR 0026). In a supported top-level document,
register tools after sign-in and remove them with an abort signal when the
session or registration changes. No app-specific tab grant, bearer in page
JavaScript, cross-origin exposure, or extra consent prompt for ordinary edits.

`POST /api/webmcp` requires the app's validated session, exact same origin, and
JSON with a header binding the caller to the account that registered the tools.
The header isn't a credential; a stale tab must not silently act on a newly
signed-in account. The endpoint has no CORS access. It delegates to the same
schemas, entitlement, admin checks, lock rules, redaction, and Durable Object
writes as MCP, but explicitly allowlists browser tools at discovery and
execution. A new MCP tool is not automatically a new browser tool.

Tab-specific actions reuse the editor, router, and Focus plugin. They recheck
current session/entitlement before reading or acting on tab state. Tool content
can leave the browser for the user's client; mark it untrusted and omit the
entire selected text when its source contains a spoiler. Report only whether a
filter is active: a human's filter query can include unfenced spoiler text. Keep
human authoring features and spoiler redaction as described in ADRs 0043 and 0067.

Browser `add_node` can bind “add here” to the observed `openBranch.id` from
`get_editor_context`. The adapter checks the live branch before dispatch and
passes only the resolved parent to the existing handler. This is a tab-local
targeting check, not a server revision, permission, or cancellation of a write
already dispatched. Explicit targets and bearer MCP keep their existing behavior.

Browser `update_node` refuses a text replacement if the tab is currently
editing that content source, including through a mirror. Separately, shared
`update_node` commits only against the outline sequence it read, so a stale
field edit cannot restore a deleted row or overwrite unrelated changes.

Client annotations are advisory, not enforcement. Direct deletes, imports,
and feedback submission stay outside the browser allowlist. Opening a form or
focus picker is not submission or timer start. Do not claim local undo for
server writes. Editor-native grouped edits, durable preferences shared with
remote agents, and exact-target destructive review remain separate work.

## Validation

The Worker-browser suite exercises a built app talking to a real local Worker
and Durable Object through Chromium's flag-enabled `document.modelContext`.
This proves native tool registration and execution in that browser, not
availability or confirmation behavior in any particular browser agent. When the
API is absent, the app does not register tools or call the site-tool endpoint.
