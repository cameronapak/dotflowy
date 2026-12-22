import { expect, test } from "bun:test";

import { uploadRefusal } from "./images";

test("uploads stop at either storage ceiling and both rolling rate limits", () => {
  const usage = { live: 90, retained: 100, limit: 100, removed: [] };
  expect(uploadRefusal(usage, 10, [])).toBeNull();
  expect(uploadRefusal({ ...usage, retained: 0 }, 11, [])).toContain(
    "Image storage",
  );
  expect(uploadRefusal({ ...usage, retained: 101 }, 10, [])).toContain(
    "Recovery storage",
  );
  expect(uploadRefusal({ ...usage, limit: 20 }, 1, [])).toContain(
    "Image storage",
  );
  expect(
    uploadRefusal(
      usage,
      10,
      Array.from({ length: 15 }, () => ({ at: 0, size: 1 })),
    ),
  ).toContain("minute");
  expect(uploadRefusal(usage, 10, [{ at: 0, size: 49_999_991 }])).toContain(
    "minute",
  );
});
