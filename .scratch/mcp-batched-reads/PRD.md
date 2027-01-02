# PRD: Batched node reads for MCP

TOOL CALL WINS - Rank 6 of 8 - Risk: medium

## Problem

Every MCP read is a separate round trip, and agents pay full call
overhead per node, per day outline, and per search page. Measured from
Muse run history (muse.db context_items, Dec 18-24, 2026): 331
Dotflowy-pattern tool calls in 7 days, 2,007s total, 6.1s average per
call. Week and month recaps already improved once the compact date-range
search shipped (Dec 21, 2026); the remaining cost is fan-out: many small
reads that each re-pay connection, auth, and model-turn overhead.

`get_outline` also truncates a month node at 500 nodes and silently
drops the rest, which forces callers into per-week fan-out (5 parallel
calls for one month) to get complete data.

## Change

1. `get_nodes` batch read: accept an array of node ids (max 50) and
   return each node's outline (depth parameter applies per node) in one
   response, in request order, with per-id errors reported inline
   instead of failing the batch.
2. `get_outline` cursor: when a result would truncate, return a
   `nextCursor` the caller can pass back to continue the same outline,
   and a `truncated: true` flag until the final page. No silent drops.

## Acceptance

- One `get_nodes` call with 10 ids returns the same content as 10
  individual reads.
- A month outline paged through cursors returns every node exactly
  once, and the first response says it is truncated.
- Single-node calls behave exactly as before.

## Win

Recap and review flows drop from ~10-30 calls to 1-3: a ~10x cut in
call count and call overhead on the heaviest Dotflowy reads, and month
outlines stop losing their last third silently.
