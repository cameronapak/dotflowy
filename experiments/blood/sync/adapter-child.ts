// Test process. The parent owns the live Miniflare logins and can withhold
// a Worker acknowledgement while killing this adapter. /lab has one send lane.
import { Schema } from "effect";
import assert from "node:assert/strict";

import type { Transport } from "./client";

import { serveLab } from "./server";

const [, , directory, account] = Bun.argv;
assert(directory && account && process.send);
const decode = Schema.decodeUnknownSync(
  Schema.Struct({ status: Schema.Int, text: Schema.String }),
);
const forward =
  (client: string): Transport =>
  async (url, init) => {
    const reply = Promise.withResolvers<Response>();
    process.once("message", (message) => {
      const { status, text } = decode(message);
      reply.resolve(new Response(text, { status }));
    });
    const { method, headers, body } = init;
    process.send?.({ client, url, method, headers, body });
    return reply.promise;
  };
const lab = await serveLab(directory, account, forward("ios"), forward("web"));
process.send({ origin: lab.origin });
