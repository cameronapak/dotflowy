/**
 * An in-memory `OutlineStore`, the seam the outline Durable Object satisfies in
 * production. Worker MCP tests and the root CLI contract tests share it, so
 * both drive the real handlers over the same store.
 */

import type { SourceFact } from "../src/data/source-apps";
import type { OutlineStore } from "./mcp-tools";

import { sourceFact, type ChangeOp, type Node } from "../src/data/wire-schema";
import { searchSnapshot } from "./search";

export interface FakeStore {
  store: OutlineStore;
  nodes: Map<string, Node>;
  kv: Map<string, { key: string; nodeId: string }>;
  batches: ChangeOp[][];
  expectedWeekStarts: Array<"sunday" | "monday" | undefined>;
}

export function makeStore(
  seed: Node[] = [],
  kvRows: Array<{ key: string; nodeId: string }> = [],
  weekStart?: "sunday" | "monday",
): FakeStore {
  const nodes = new Map(seed.map((n) => [n.id, n]));
  const sourceFacts = new Map<string, SourceFact>();
  const kv = new Map(kvRows.map((r) => [r.key, r]));
  const batches: ChangeOp[][] = [];
  const expectedWeekStarts: Array<"sunday" | "monday" | undefined> = [];
  const store: OutlineStore = {
    getNodes: () => [...nodes.values()],
    search: (input) =>
      searchSnapshot(input, [...nodes.values()], new Map(sourceFacts), [
        ...kv.values(),
      ]),
    getNodesWithSeq: () => ({
      nodes: [...nodes.values()],
      seq: batches.length,
    }),
    applyBatch: (ops, expectedWeekStart, expectedSeq, sources) => {
      if (expectedSeq !== undefined && expectedSeq !== batches.length)
        return "stale";
      expectedWeekStarts.push(expectedWeekStart);
      batches.push([...ops]);
      for (const op of ops) {
        if (op.op === "delete") {
          nodes.delete(op.key);
          sourceFacts.delete(op.key);
        } else nodes.set(op.value.id, op.value);
      }
      for (const link of sources ?? []) {
        const fact = sourceFact(link);
        if (fact) sourceFacts.set(link.nodeId, fact);
      }
      return batches.length;
    },
    getKv: (collection) => {
      if (collection === "daily-index") return [...kv.values()];
      if (collection === "account-prefs" && weekStart) {
        return [{ key: "daily:week-start", weekStart }];
      }
      return [];
    },
    getOrCreateKv: (collection, key, value) => {
      if (collection !== "daily-index")
        throw new Error(`unexpected kv collection ${collection}`);
      const existing = kv.get(key);
      if (existing) return existing;
      // SAFETY: this fake only serves the daily-index collection, whose values are always the { nodeId } claim.
      kv.set(key, value as { key: string; nodeId: string });
      return value;
    },
    canonicalizeWeekStart: () => ({
      weekStart: weekStart ?? "monday",
      seq: batches.length,
    }),
  };
  return { store, nodes, kv, batches, expectedWeekStarts };
}
