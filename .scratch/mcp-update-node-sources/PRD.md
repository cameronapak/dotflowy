# PRD: Let update_node change a node's source

TOOL CALL WINS - Rank 5 of 8 - Risk: low

## Problem

`update_node` has no source fields. Changing a node's source link today
means delete + re-add: two MCP calls instead of one, a new node id, and a
window where the item does not exist if the re-add fails. Agents working
in Dotflowy hit this whenever a saved item's source was wrong or moved
(observed in production use, Dec 21, 2026: a Teams source and an Obsidian
source both needed this workaround).

Measured context (Muse run history, Dec 18-24, 2026, via muse.db
context_items): 331 Dotflowy-pattern tool calls in 7 days, 2,007s of
call time, averaging 6.1s per call. Every avoided call is worth ~6s of
wall time, and every delete + re-add pair risks the item.

## Change

- Add optional `sourceUrl` and `sourceService` inputs to `update_node`,
  with the same validation `add_node` / `add_to_today` already apply
  (v3.38.0 rules: the item's exact HTTPS link from any site, plus
  obsidian:// and slack:// forms; the service is derived from the URL).
- Passing an explicit null clears the source.
- Omitting both fields leaves the source untouched (no behavior change
  for existing callers).

## Acceptance

- A node's source can be replaced in one `update_node` call; the node id
  and its children are unchanged.
- Invalid source URLs are rejected with the same error `add_node`
  returns for them.
- Existing `update_node` calls without source fields behave exactly as
  before.

## Win

2 calls become 1 on every source fix (a ~2x cut on that path, ~6s saved
each), and the delete/re-add failure window disappears.
