import { AsyncEntry } from "@napi-rs/keyring";
import { Effect } from "effect";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { promisify } from "node:util";

import { VERSION } from "../dist/core.js";
import { credentialStore } from "../dist/credentials.js";

const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  response.setHeader("Content-Type", "application/json");
  if (request.url === "/token") {
    assert.equal(
      new URLSearchParams(body).get("refresh_token"),
      "fixture-refresh",
    );
    response.end(
      JSON.stringify({
        access_token: "fresh",
        token_type: "Bearer",
        expires_in: 3600,
      }),
    );
    return;
  }
  assert.equal(request.headers.authorization, "Bearer fresh");
  const { id, method } = JSON.parse(body);
  const result =
    method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: "fixture" } }
      : { tools: [] };
  response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cwd = dirname(process.argv[2]);
  const directory = `${cwd}/config`;
  const run = async (command) => {
    const { stdout } = await promisify(execFile)(
      process.argv[2],
      [command, "--json"],
      {
        cwd,
        env: {
          ...process.env,
          PATH: "/nonexistent",
          DOTFLOWY_CONFIG_DIR: directory,
          DOTFLOWY_SERVER: origin,
          DOTFLOWY_TOKEN: undefined,
        },
        timeout: 15000,
      },
    );
    return JSON.parse(stdout);
  };
  const upgrade = await run("upgrade");
  assert.equal(upgrade.version, VERSION);
  assert.match(upgrade.command, /github\.com\/cameronapak\/dotflowy\/releases/);
  if (process.platform === "darwin") {
    assert.match(upgrade.command, /Apple silicon/);
    // Approve just the two test executables in place of the interactive Keychain prompt.
    await promisify(execFile)("security", [
      "add-generic-password",
      "-s",
      "dotflowy",
      "-a",
      origin,
      "-w",
      "fixture",
      "-T",
      process.execPath,
      "-T",
      process.argv[2],
      process.argv[3],
    ]);
  } else {
    assert.match(upgrade.command, /Linux x64/);
  }
  await Effect.runPromise(
    credentialStore(directory, origin).save(
      {
        accessToken: "expired",
        expiresAt: 0,
        refreshToken: "fixture-refresh",
        clientId: "fixture",
        tokenEndpoint: `${origin}/token`,
      },
      false,
    ),
  );
  const entry = new AsyncEntry("dotflowy", origin, {
    linux: { store: "secret-service" },
  });
  assert.equal((await run("status")).source, "saved");
  assert.equal(JSON.parse(await entry.getPassword()).accessToken, "fresh");
  await run("logout");
  assert.equal(await entry.getPassword(), null);
} finally {
  server.close();
}
