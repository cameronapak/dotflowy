import { Clock, Effect, Schema } from "effect";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { decode, io } from "./core.js";
import { requestJson } from "./http.js";

declare global {
  var DOTFLOWY_NATIVE: boolean | undefined;
}
const native = globalThis.DOTFLOWY_NATIVE === true;
const mac = process.platform === "darwin";
const target = mac ? "darwin-arm64" : "linux-x64-gnu";
const repository = "cameronapak/dotflowy";
const releases = `https://github.com/${repository}/releases`;
export const UPGRADE_COMMAND = native
  ? `Download the ${mac ? "macOS (Apple silicon)" : "Linux x64"} archive and verify its SHA-256 checksum: ${releases}?q=dotflowy%40`
  : "npm install --global dotflowy@latest";
const DAY = 24 * 60 * 60 * 1000;
const Latest = Schema.Struct({ version: Schema.String });
const Release = Schema.Struct({
  assets: Schema.Array(
    Schema.Struct({ name: Schema.String, state: Schema.String }),
  ),
});
const stable = /^\d+\.\d+\.\d+$/;

export const updateNotice = Effect.fn("CLI.updateNotice")(
  function* (directory: string, current: string) {
    const now = yield* Clock.currentTimeMillis;
    const due = yield* io("Cannot record update check.", async () => {
      const cache = join(
        directory,
        native ? "native-update-check" : "update-check",
      );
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
      !stable.test(version) ||
      !stable.test(current) ||
      version.localeCompare(current, "en", { numeric: true }) <= 0
    )
      return;
    const notice = `dotflowy ${version} is available (you have ${current}).`;
    if (!native) return `${notice} Run: ${UPGRADE_COMMAND}`;
    const tag = `dotflowy@${version}`;
    const { assets } = yield* decode(
      Release,
      yield* requestJson(
        `https://api.github.com/repos/${repository}/releases/tags/${tag}`,
        {
          headers: { "user-agent": `dotflowy/${current}` },
        },
      ),
      "GitHub release",
    );
    const archive = `dotflowy-${version}-${target}.tar.gz`;
    const uploaded = assets
      .filter((a) => a.state === "uploaded")
      .map((a) => a.name);
    if (uploaded.includes(archive) && uploaded.includes(`${archive}.sha256`))
      return `${notice} Download: ${releases}/tag/${tag}`;
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("1500 millis"),
      Effect.orElseSucceed(() => undefined),
    ),
);
