import { Clock, Effect, Schema } from "effect";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { decode, io } from "./core.js";
import { requestJson } from "./http.js";

export const UPGRADE_COMMAND = "npm install --global dotflowy@latest";
const DAY = 24 * 60 * 60 * 1000;
const Latest = Schema.Struct({ version: Schema.String });
const stable = /^\d+\.\d+\.\d+$/;

export const updateNotice = Effect.fn("CLI.updateNotice")(
  function* (directory: string, current: string) {
    const now = yield* Clock.currentTimeMillis;
    const due = yield* io("Cannot record update check.", async () => {
      const cache = join(directory, "update-check");
      await mkdir(cache, { recursive: true, mode: 0o700 });
      const day = Math.floor(now / DAY);
      for (const name of await readdir(cache)) {
        if (!/^\d+\.stamp$/.test(name)) continue;
        const { mtimeMs } = await stat(join(cache, name));
        if (now - mtimeMs < DAY) return false;
        await unlink(join(cache, name));
      }
      // Claim before fetching, so simultaneous invocations and outages stay quiet.
      await writeFile(join(cache, `${day}.stamp`), "", {
        flag: "wx",
        mode: 0o600,
      });
      return true;
    });
    if (!due) return;
    const { version } = yield* decode(
      Latest,
      yield* requestJson("https://registry.npmjs.org/dotflowy/latest"),
      "npm release",
    );
    if (
      stable.test(version) &&
      stable.test(current) &&
      version.localeCompare(current, "en", { numeric: true }) > 0
    )
      return `dotflowy ${version} is available (you have ${current}). Run: ${UPGRADE_COMMAND}`;
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("1500 millis"),
      Effect.orElseSucceed(() => undefined),
    ),
);
