import { execFileSync } from "node:child_process";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function run(...args: string[]) {
  console.error(`[pre-push] bun ${args.join(" ")}`);
  const result = Bun.spawnSync(["bun", ...args], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
}

function checkCheckout(head: string) {
  if (git("rev-parse", "HEAD").trim() !== head)
    throw new Error("Check out the exact commit being pushed to main first.");
  if (git("status", "--porcelain", "--untracked-files=normal"))
    throw new Error("Commit or stash all changes before pushing to main.");
}

function checkMain(base: string, head: string) {
  if (/^0+$/.test(head) || /^0+$/.test(base))
    throw new Error("Cannot verify creation or deletion of main.");
  checkCheckout(head);
  const ancestry = Bun.spawnSync([
    "git",
    "merge-base",
    "--is-ancestor",
    base,
    head,
  ]);
  if (ancestry.exitCode !== 0)
    throw new Error("Fetch and integrate remote main before pushing.");

  run("scripts/check-source-changesets.ts", base, head);
  // Count both sides of moves between projects, including deleted paths.
  const paths = git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    head,
  ).split("\0");
  const touches = (pattern: RegExp) => paths.some((path) => pattern.test(path));
  const shared = touches(/^(package\.json|bun\.lock|tsconfig\.json)$/);
  const app = shared || touches(/^(src\/|vite\.config\.ts$|worker\/wire\.ts$)/);
  const worker =
    shared ||
    touches(/^(worker\/|src\/(data|plugins)\/|wrangler\.jsonc$|migrations\/)/);
  const scripts = touches(/^(scripts\/|\.husky\/|tsconfig\.test\.json$)/);
  const contract = touches(/^(contract\/|worker\/mcp)/);
  const cli = touches(
    /^cli\/(src\/|test\/|scripts\/|package\.json$|bun\.lock$|tsconfig.*\.json$)/,
  );
  const units = app || worker || scripts || contract;

  if (app) run("run", "typecheck");
  if (worker) run("run", "typecheck:worker");
  if (units) run("run", "typecheck:test");
  if (shared || touches(/^(e2e\/|playwright\.config\.ts$)/))
    run("run", "typecheck:e2e");
  if (cli) run("run", "typecheck:cli");
  if (units || cli) run("run", "check:effect");

  if (units)
    run(
      "scripts/heavy-lane.ts",
      "bun",
      "test",
      `--changed=${base}`,
      "--pass-with-no-tests",
      "--",
      "./src",
      "./worker",
      "./scripts",
    );
  // Both suites spawn the executable outside Bun's import graph. Build it once.
  if (cli) {
    run("run", "test:cli");
    run("scripts/heavy-lane.ts", "bun", "test", "./contract");
  } else if (contract) run("run", "test:contract");
  checkCheckout(head);
}

for (const line of (await Bun.stdin.text()).split("\n")) {
  const [, head, destination, base] = line.split(" ");
  if (destination === "refs/heads/deploy/validated-source")
    throw new Error("Only deployment updates the release checkpoint.");
  if (destination !== "refs/heads/main") continue;
  if (!base || !head) throw new Error("Missing Git revisions for main.");
  checkMain(base, head);
}
