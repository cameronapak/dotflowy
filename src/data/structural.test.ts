import {
  createCollection,
  localOnlyCollectionOptions,
} from "@tanstack/react-db";
import { expect, mock, spyOn, test } from "bun:test";

import { rewindWrites } from "./api";
import {
  getAppliedSeq,
  nodesCollection,
  trackStructuralRows,
} from "./collection";
import { runStructuralSliced } from "./structural";
import { createNode } from "./tree";

test("typing across an insert echo never restores a shorter draft", async () => {
  const child = createNode({ id: "child" });
  const rows = createCollection(
    localOnlyCollectionOptions({
      initialData: [child],
      getKey: (row) => row.id,
      onUpdate: nodesCollection.config.onUpdate,
    }),
  );
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ seq: getAppliedSeq() + 1 }),
  );
  try {
    const insert = Promise.withResolvers<void>();
    trackStructuralRows([{ op: "insert", value: child }], insert.promise);
    const prefix = rows.update(child.id, (row) => {
      row.text = "newki";
    });
    insert.resolve();
    await insert.promise;
    const word = rows.update(child.id, (row) => {
      row.text = "newkid";
    });
    const visible: string[] = [];
    rows.subscribeChanges(() => visible.push(rows.get(child.id)?.text ?? ""));
    await Promise.all([prefix.isPersisted.promise, word.isPersisted.promise]);
    expect(visible).not.toContain("newki");
    expect(rows.get(child.id)?.text).toBe("newkid");
  } finally {
    fetch.mockRestore();
    await rows.cleanup();
  }
});

test("a same-sequence restore rolls back a sliced delete before it can be sent", async () => {
  const rows = createCollection(
    localOnlyCollectionOptions({
      initialData: [{ id: "a" }, { id: "b" }],
      getKey: (row) => row.id,
    }),
  );
  const seq = getAppliedSeq();
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ seq }),
  );
  try {
    const slices = [() => rows.delete("a"), () => rows.delete("b")];
    // The first paint must be guarded too: no stale slice should run.
    const progress = mock(() => {});
    const starting = runStructuralSliced(slices, progress);
    rewindWrites(seq);
    await expect(starting).rejects.toMatchObject({ status: 409 });
    expect(progress).not.toHaveBeenCalled();

    const firstSlice = Promise.withResolvers<void>();
    const pending = runStructuralSliced(slices, firstSlice.resolve);
    await firstSlice.promise;
    expect(rows.has("a")).toBe(false);
    expect(rows.has("b")).toBe(true);
    // The snapshot replaces the timeline without moving the cursor.
    rewindWrites(seq);
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect(fetch).not.toHaveBeenCalled();
    expect(rows.has("a")).toBe(true);
    expect(rows.has("b")).toBe(true);

    // A fresh plan on the restored timeline still sends both slices together.
    await runStructuralSliced(slices);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).ops).toEqual([
      { op: "delete", key: "a" },
      { op: "delete", key: "b" },
    ]);
  } finally {
    fetch.mockRestore();
    await rows.cleanup();
  }
});
