---
name: query-design
description: "Designs and checks Dotflowy Worker SQL reads, pagination, and batch costs in D1 and Durable Object SQLite. Use for slow database paths, query loops, indexes or backfills. For browser collections use db-core."
---

# Measure the query at its caller

Identify the request, who can read the result, the expected input size, and how often the caller runs. Trace the query through the actual store before choosing a limit, index, or batch size.

- **Shared D1:** Count Worker-to-D1 calls separately from SQL statements and rows read. A batch may save round trips without reducing scans. Check that joins and batched lookups preserve the original caller's scope. Read the relevant `migrations/` definitions before proposing an index.
- **Per-user Durable Object:** `worker/outline-do.ts` runs SQLite locally. Count statements, rows and serialized bytes rather than treating each `sql.exec` as a network trip. A snapshot needs the complete outline. Adding a silent limit can drop nodes. For writes, preserve the transaction and changelog guarantees in [durability](../durability/SKILL.md).
- **Browser:** A TanStack live query runs over a collection. Use [db-core](../db-core/SKILL.md) for subscriptions and incremental reads. A faster SQL query cannot fix a component rebuilding the tree on every edit.

## Prove the change

1. Compare the same small and representative large inputs before and after. Count calls at the store boundary. If a per-row lookup grows with page size, check whether a join or bounded batch can replace it without multiplying rows or dropping missing relations.
2. For a scan or sort, inspect `EXPLAIN QUERY PLAN` against the actual schema. Record which index or temporary sort the planner uses. A `LIMIT` bounds returned rows, not work done. A local SQLite plan alone cannot establish D1 latency.
3. For paging, use a stable tie-breaker in both ordering and the cursor predicate. Test empty, exact-page and one-extra results, including tied sort keys across the boundary. Compare concatenated IDs with an independent expected order. Check the caller's behavior when a cursor no longer resolves.

Example: `codeHistory` in `worker/pro-reward.ts` orders by `createdAt DESC, id DESC` with the partial index in `migrations/0022_pro_rewards.sql`. It fetches up to 51 rows, returns 50, and uses the last **returned** ID for the next request. With 51 eligible codes created at the same instant, the second page must contain exactly the remaining code. Using the lookahead row as the cursor skips it.

Keep a [behavioral test](../test-behaviour/SKILL.md) for a real regression, not an assertion on planner text or elapsed milliseconds. Follow [deployment guidance](../../../CONTRIBUTING.md#deploying) for migrations. Backfills require separate approval.

Adapted from [Ratstack's query-design](https://ratstack.sh/skills/query-design).
