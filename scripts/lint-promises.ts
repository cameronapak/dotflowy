import { $ } from "bun";

const base = process.argv[2] ?? "origin/main";
const paths = [
  "src",
  "worker",
  "contract",
  "cli/src",
  "cli/test",
  "cli/scripts",
];
const tracked =
  await $`git diff --merge-base --no-renames --diff-filter=d --name-only -z ${base} -- ${paths}`.text();
const untracked =
  await $`git ls-files --others --exclude-standard -z -- ${paths}`.text();
const files = (tracked + untracked)
  .split("\0")
  .filter(
    (path) => /\.[cm]?[jt]sx?$/.test(path) && path !== "src/routeTree.gen.ts",
  );

// Without paths Bun scans the entire repository.
if (!files.length) {
  console.log("No changed JS or TS files in lint scope.");
  process.exit(0);
}

console.log(`Checking changed files for floating promises: ${files.length}`);
await $`bun lint --no-script --type-aware -A all -W typescript/no-floating-promises -f stylish ${files}`;
