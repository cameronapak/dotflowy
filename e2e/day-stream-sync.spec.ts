import { expect, test } from "@playwright/test";

import { openSeededOutline, seedOutline, text, type ApiNode } from "./fixtures";

for (const emptyDays of ["fold", "skip"]) {
  test(`${emptyDays} follows peer writing in a seeded day but keeps the local caret`, async ({
    page,
  }) => {
    // Written neighbors keep the viewport away from either loading edge:
    // a range extension would incidentally rebuild the stream after a write.
    const dates = [9, 10, 11, 12, 13, 14, 15, 16];
    const server = await seedOutline(
      page,
      dates.flatMap((day, i) => [
        {
          id: `day-${day}`,
          parentId: null,
          prevSiblingId: i ? `day-${day - 1}` : null,
          text: "",
        },
        {
          id: `entry-${day}`,
          parentId: `day-${day}`,
          prevSiblingId: null,
          text: day === 13 ? "" : "Standup",
        },
      ]),
      {
        kv: {
          "account-prefs": [
            {
              key: "experiment:day-stream",
              value: { key: "experiment:day-stream", enabled: true },
            },
            {
              key: "daily:empty-days",
              value: { key: "daily:empty-days", emptyDays },
            },
          ],
          "daily-index": dates.map((day) => {
            const key = `2030-06-${String(day).padStart(2, "0")}`;
            return { key, value: { key, nodeId: `day-${day}` } };
          }),
        },
      },
    );
    await openSeededOutline(page, { path: "/day-12", anchorId: "entry-12" });
    await expect(
      page.locator('[data-stream-item="title"][data-section="2030-06-12"]'),
    ).toBeVisible();
    await text(page, "entry-12").click();
    await expect(text(page, "entry-14")).toBeAttached();
    const entry = text(page, "entry-13");
    await expect(entry).toHaveCount(0);
    const nodes: ApiNode[] = await page.evaluate(async () =>
      (await fetch("/api/nodes")).json(),
    );
    const leaf = nodes.find((n) => n.id === "entry-13")!;
    const write = (value: string) =>
      server.injectExternalChange([
        { op: "update", value: { ...leaf, text: value } },
      ]);
    await write("Dentist");
    await expect(entry).toHaveText("Dentist");
    await write("   ");
    await expect(entry).toHaveCount(0);
    await write("Dinner");
    await expect(entry).toHaveText("Dinner");
    await entry.fill("");
    await expect(entry).toBeFocused();
    await page.keyboard.type("Lunch");
    await expect(entry).toHaveText("Lunch");
  });
}
