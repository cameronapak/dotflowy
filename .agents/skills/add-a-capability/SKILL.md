---
name: add-a-capability
description: "Guides adding or changing a Dotflowy operation shared across the browser, Worker, MCP, or CLI. Use for tool contracts, permissions, command mappings, and cross-surface behavior."
---

# One operation across the surfaces that need it

Start with one observable promise: who may do what, what changes, what comes back, and how a caller distinguishes refusal from an unknown result. Trace the closest existing operation from entry point to storage. List the affected callers, schemas, tests, fixtures, and user-facing documentation. Keep the current exposure unless the request calls for a new surface.

## Locate the shared behavior

- **Pure rule or format:** Reuse the existing planner or serializer. For example, `src/data/outline-actions.ts` and `worker/mcp-tools.ts` both use `src/data/opml-export.ts`. The browser owns download behavior; MCP owns spoiler redaction, including the title. Sharing the serializer does not make the two callers' disclosure rules interchangeable.
- **Browser write:** Follow the actual collection path. Keep structural edits atomic and field edits ordered. See [durability](../durability/SKILL.md). Do not import browser collection state into Worker code.
- **Worker or MCP:** Follow the existing boundary schemas and the [Effect skill](../effect/SKILL.md). In `worker/mcp-tools.ts`, declare the input schema, output schema for structured results, required permissions, destructive behavior, and external effects. Check both discovery and invocation in `worker/mcp.ts`. Derive account scope on the server. A hidden command or tool annotation cannot enforce access.
- **CLI:** Trace positional arguments, flags, omitted values and ordering in `cli/src/commands.ts` through `cli/src/mcp.ts`. Preserve the tool's wire names and output contract. For a lost write response, report uncertainty and the operation's safe recovery step. Do not silently replay a mutation. Check CLI documentation and release requirements in `CONTRIBUTING.md` when changing the packaged CLI.

## Check the real boundary

Use [test-behaviour](../test-behaviour/SKILL.md) to choose the smallest discriminating check. For a friendly command, run `bun run test:contract` against the built CLI and real MCP handler in `contract/`. A fixture store can show the submitted batch and resulting outline; it cannot prove SQLite persistence. Use a real Worker test for that claim.

For example, move `b,a` under `dest` from a different parent. Check one `move_nodes` call, one batch, and `b,a` in that order under `dest`. Drop the reply after applying the batch: the CLI should signal uncertainty and the call count should remain one. A successful exit alone misses a dropped parent or reversed order. For a denied caller, check that no write reaches the store.

Adapted from [Ratstack's add-a-capability](https://ratstack.sh/skills/add-a-capability).
