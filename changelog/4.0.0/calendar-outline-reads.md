---
"dotflowy": major
---

Agents can search Daily notes by calendar date and continue reading outlines past 500 bullets. `get_outline` and `search_nodes` now reject unsupported arguments instead of silently ignoring them. Refresh your tool list and use `maxDepth` for depth, `nodeId` for a branch, and DQL for task filters.

For recaps, `search_nodes` supports `format: "compact"` with up to 500 matches per page. Use `format: "count"` to get an exact total without downloading the notes.
