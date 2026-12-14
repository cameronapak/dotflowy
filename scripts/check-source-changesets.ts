import { parseChangesetFile } from "@changesets/parse";
import { execFileSync } from "node:child_process";

import { requiresCliChangeset } from "../cli/scripts/require-changeset";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" });
}

const [base, head] = process.argv.slice(2);
if (!base || !head) throw new Error("Expected <base> <head> commits");
git("merge-base", "--is-ancestor", base, head);
if (base === head) process.exit(0); // Retry after promotion.

// Count removals from the package even if Git would classify them as moves.
const changed = git(
  "diff",
  "--no-renames",
  "--name-only",
  "-z",
  base,
  head,
).split("\0");
const added = git(
  "diff",
  "--find-renames",
  "--diff-filter=A",
  "--name-only",
  "-z",
  base,
  head,
  "--",
  ".changeset",
  "cli/.changeset",
).split("\0");
let root = false;
let cli = false;
for (const path of added) {
  const match = /^(cli\/)?\.changeset\/([^./][^/]*)\.md$/.exec(path);
  if (!match || /^(README|AGENTS|CLAUDE|GEMINI)$/i.test(match[2]!)) continue;
  const { releases, summary } = parseChangesetFile(
    git("show", `${head}:${path}`),
  );
  if (
    releases.some(
      ({ name, type }) => name !== "dotflowy" || type === "none" || !summary,
    )
  )
    throw new Error(`${path}: expected a dotflowy bump and summary`);
  if (!match[1]) root = true;
  else if (releases.length) cli = true;
}
if (!root)
  throw new Error("Add a root changeset (bunx changeset --empty for no news).");

function manifest(ref: string) {
  return changed.includes("cli/package.json")
    ? JSON.parse(git("show", `${ref}:cli/package.json`))
    : undefined;
}
if (!cli && requiresCliChangeset(changed, manifest(base), manifest(head)))
  throw new Error(
    "Packaged CLI changes need a new release fragment. Run bun run changeset in cli/.",
  );
