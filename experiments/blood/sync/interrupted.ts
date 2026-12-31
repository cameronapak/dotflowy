// A separate client can read only its SQLite branch. The parent forwards one
// write through a disposable Worker session and kills us before replying.
import assert from "node:assert/strict";

import { openOutbox } from "./outbox";

const [, , path, account] = Bun.argv;
assert(path && account);
const box = openOutbox(
  path,
  account,
  async (url, { method, headers, body }) => {
    assert(process.send);
    process.send({ url, method, headers, body });
    return new Response(await Bun.stdin.text());
  },
);
await box.send();
throw new Error("Expected interruption before acknowledgement");
