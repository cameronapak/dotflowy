import { expect, test } from "@playwright/test";
import { Schema } from "effect";

import { NodesPatchBody } from "../worker/wire";
import {
  chainsAreClean,
  openSeededOutline,
  seedOutline,
  type SeedNode,
} from "./fixtures";

interface PatchUpdate {
  id: string;
  changes: { prevSiblingId?: string | null };
}

// Self-heal on snapshot: a persisted sibling chain that's been shattered by a
// write race (siblings sharing a prevSiblingId, pointers to non-siblings) must
// be repaired on load so every node is reorderable again. Regression guard for
// the "some bullets can't be reordered, even after refresh" bug.
test("heals a shattered sibling chain on load so every node is reorderable", async ({
  page,
}) => {
  // Mirrors the production corruption: B and C both point at A (root), so one
  // orphans out of the chain; A1/A2 both claim the head under A (a nested fan).
  const seed: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alpha" },
    { id: "B", parentId: null, prevSiblingId: "A", text: "bravo" },
    { id: "C", parentId: null, prevSiblingId: "A", text: "charlie" },
    { id: "A1", parentId: "A", prevSiblingId: null, text: "a-one" },
    { id: "A2", parentId: "A", prevSiblingId: null, text: "a-two" },
  ];
  // Sanity: the seed really is broken before the heal runs.
  expect(chainsAreClean(seed)).toBe(false);

  // Accumulate every corrective PATCH the client sends to /api/nodes.
  const updates: PatchUpdate[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/nodes") && req.method() === "PATCH") {
      updates.push(
        ...Schema.decodeUnknownSync(NodesPatchBody)(req.postDataJSON()).updates,
      );
    }
  });

  await seedOutline(page, seed);
  // The heal runs once the outline loads. Wait for that within the test budget,
  // not the poll's 5s budget: a cold dev server can still be compiling.
  await openSeededOutline(page, { anchorId: "A" });

  // Applying the heal's pointer corrections must yield clean, fully-reachable
  // chains under every parent.
  await expect
    .poll(() => {
      const healed = seed.map((n) => ({ ...n }));
      const byId = new Map(healed.map((n) => [n.id, n]));
      for (const u of updates) {
        const node = byId.get(u.id);
        if (node && "prevSiblingId" in u.changes) {
          node.prevSiblingId = u.changes.prevSiblingId ?? null;
        }
      }
      return chainsAreClean(healed);
    })
    .toBe(true);
});
