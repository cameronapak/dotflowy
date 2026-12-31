import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const run = (...args) => execFileSync("blood", args, { stdio: "inherit" });
run("pkg", "fetch");
run(
  "--frozen",
  "build",
  "desktop",
  "--target",
  "wasm32-unknown-unknown",
  "--emit",
  "cdylib",
  "--offline",
  "--release",
  "--opt",
  "s",
  "-o",
  "web/editor.wasm",
);
for (const [name, contents] of Object.entries({
  cuelume: 'export { play, unlock } from "cuelume"',
  predicates:
    'export { isString, isBoolean, isFunction } from "effect/Predicate"',
  raster: 'export { rasterMetadata } from "../../worker/raster.ts"',
})) {
  await build({
    absWorkingDir: process.cwd(),
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    format: "esm",
    outfile: `web/${name}.js`,
    alias: { "node:zlib": "./crc32.js" },
  });
}
copyFileSync("../../src/assets/fonts/scribble.woff2", "web/Scribble.woff2");
copyFileSync(
  "../../node_modules/@fontsource/redacted-script/files/redacted-script-latin-400-normal.woff2",
  "web/Redacted.woff2",
);
const icons = JSON.parse(readFileSync("ios/Creators.json", "utf8"));
writeFileSync(
  "web/creators.js",
  `export const icons = ${JSON.stringify(icons)};`,
);
