/**
 * Cut a release (ADR 0046).
 *
 * `bun run release` — the ONLY supported way to bump the version:
 *
 *   1. read the `.changeset/` fragments into memory and validate them
 *   2. `changeset version` — bumps package.json, regenerates CHANGELOG.md, and
 *      DELETES the fragments (which is why step 1 comes first)
 *   3. write the fragments to `changelog/<newVersion>/` + append the manifest line
 *   4. re-run the build-time invariant, so a bad archive fails here, not in CI
 *   5. commit + tag
 *
 * `bun run release:publish` — push the tag and open the GitHub Release, whose
 * notes are the CHANGELOG.md section for the current version, verbatim. That
 * markdown is written for humans; the app reads `changelog/**`, never this.
 *
 * Split in two on purpose: step 5 leaves a commit to read before anything
 * becomes public, and publishing is separately re-runnable if `gh` hiccups.
 * `--ci` skips versioning when there is no news; the deployment still proceeds.
 */

import { $ } from "bun";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseFragment } from "../src/data/changelog";
import { loadChangelog } from "./vite-plugin-changelog";

const ROOT = new URL("..", import.meta.url).pathname;
const CHANGESET_DIR = join(ROOT, ".changeset");
const CHANGELOG_DIR = join(ROOT, "changelog");
const MANIFEST = join(CHANGELOG_DIR, "manifest.json");

function die(message: string) {
  console.error(`\nrelease: ${message}\n`);
  process.exit(1);
}

function packageVersion(directory = ROOT): string {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
    .version;
}

/** The local calendar day. Never `toISOString` — that is UTC, and a release cut
 *  at 6pm Pacific would be dated tomorrow (the daily-notes rule). */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function changesets(directory: string) {
  return readdirSync(directory)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort();
}

async function prepareApp(allowNoRelease: boolean) {
  const files = changesets(CHANGESET_DIR);
  if (files.length === 0) {
    if (allowNoRelease) {
      console.log("release: no changesets; deploy the current version.");
      return;
    }
    die(
      "no changesets to release. Every PR adds one (`bunx changeset`, or `bunx changeset --empty` when it isn't news).",
    );
  }

  // Read + validate BEFORE `changeset version` deletes them.
  const fragments = files.map((f) => ({
    name: f,
    source: readFileSync(join(CHANGESET_DIR, f), "utf8"),
  }));
  let entries = 0;
  for (const { name, source } of fragments) {
    const parsed = parseFragment(source);
    if (parsed instanceof Error) die(`.changeset/${name}: ${parsed.message}`);
    if (parsed) entries += 1;
  }
  if (entries === 0) {
    if (allowNoRelease) {
      console.log(
        "release: only empty changesets; deploy the current version.",
      );
      return;
    }
    die(
      `${files.length} changeset(s), all empty — there is nothing to tell anyone, and no version to bump.`,
    );
  }

  const before = packageVersion();
  await $`bunx changeset version`;
  const after = packageVersion();
  if (after === before) {
    // Unreachable given the all-empty guard above, but `changeset version` has
    // already eaten the fragments by this point, so say how to get them back
    // rather than leaving a half-consumed tree.
    die(
      `changeset version left the version at ${before}, and nothing was archived.\n` +
        `  The fragments it deleted are recoverable: git restore --staged --worktree .`,
    );
  }

  const releaseDir = join(CHANGELOG_DIR, after);
  if (existsSync(releaseDir)) die(`changelog/${after}/ already exists.`);
  mkdirSync(releaseDir, { recursive: true });
  for (const { name, source } of fragments) {
    writeFileSync(join(releaseDir, name), source);
  }

  // The ChatGPT plugin ships with the app, so it carries the app's version.
  // Replace only the top-level version string: re-serializing the whole file
  // expands short arrays and fails the format check on the release commit.
  const plugin = join(ROOT, "chatgpt", "plugin.json");
  const pluginSource = readFileSync(plugin, "utf8");
  const versioned = pluginSource.replace(
    /^(\s*"version"\s*:\s*)"[^"]*"/m,
    (_, key: string) => `${key}${JSON.stringify(after)}`,
  );
  if (JSON.parse(versioned).version !== after)
    die("chatgpt/plugin.json has no top-level version string to update.");
  writeFileSync(plugin, versioned);

  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  manifest.releases.push({ version: after, date: today() });
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);

  // The same function `vite build` runs. A bad archive fails here, before the
  // commit, rather than in CI on a branch that already claims to be a release.
  const loaded = loadChangelog(CHANGELOG_DIR, after);
  if (loaded instanceof Error) die(loaded.message);
  return { before, after, entries };
}

async function version(ci = false) {
  if ((await $`git status --porcelain`.text()).trim()) {
    die("the working tree is dirty. Commit or stash first.");
  }
  const app = await prepareApp(ci);
  const cli = join(ROOT, "cli");
  const inbox = join(cli, ".changeset");
  if (
    ci &&
    changesets(inbox).some(
      (name) => parseFragment(readFileSync(join(inbox, name), "utf8")) !== null,
    )
  ) {
    const previous = packageVersion(cli);
    await $`bunx --no-install changeset version`.cwd(cli);
    if (packageVersion(cli) === previous)
      die("CLI changesets did not bump the package version.");
    if (!app) {
      await $`git add cli`;
      await $`git commit -m ${`chore(cli): release dotflowy@${packageVersion(cli)}`}`;
    }
  }
  if (!app) return;

  // Both version bumps must share one direct child of the checked main base.
  const { before, after, entries } = app;
  await $`git add -A`;
  await $`git commit -m ${`chore(release): v${after}`}`;
  // Annotated (`-a`), not lightweight, so `git push --follow-tags` actually
  // pushes it — lightweight tags are skipped, which strands `release:publish`
  // (`gh release create --verify-tag`) with no tag on the remote.
  await $`git tag -a ${`v${after}`} -m ${`v${after}`}`;

  console.log(`
release: v${before} -> v${after}  (${entries} entr${entries === 1 ? "y" : "ies"})

  Review:  git show HEAD
  Publish: git push --follow-tags && bun run release:publish
  Deploy:  bun run deploy
`);
}

/** The CHANGELOG.md section for `version`, verbatim — the GitHub Release body.
 *  This is the ONLY place CHANGELOG.md is read, and it never becomes app data. */
function releaseNotes(version: string): string {
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const start = changelog.indexOf(`\n## ${version}\n`);
  if (start === -1) die(`CHANGELOG.md has no "## ${version}" section.`);
  const from = start + `\n## ${version}\n`.length;
  const next = changelog.indexOf("\n## ", from);
  const body = (
    next === -1 ? changelog.slice(from) : changelog.slice(from, next)
  ).trim();
  if (!body) die(`CHANGELOG.md's "## ${version}" section is empty.`);
  return body;
}

async function publish() {
  const v = packageVersion();
  const notes = releaseNotes(v);
  // Only a confirmed 404 means absent. Authentication/network failures must
  // fail the run rather than being mistaken for permission to create a release.
  const existing = await $`gh api repos/{owner}/{repo}/releases/tags/${`v${v}`}`
    .quiet()
    .nothrow();
  if (existing.exitCode === 0) {
    const release = JSON.parse(existing.stdout.toString());
    if (release.draft) die(`v${v} exists as a draft; publish it explicitly.`);
    console.log(`release: v${v} is already published.`);
    return;
  }
  if (!existing.stderr.toString().includes("(HTTP 404)")) {
    die(`cannot check v${v}: ${existing.stderr.toString().trim()}`);
  }
  const tmp = join(tmpdir(), `dotflowy-release-notes-v${v}.md`);
  writeFileSync(tmp, `${notes}\n`);
  await $`gh release create ${`v${v}`} --title ${`v${v}`} --notes-file ${tmp} --verify-tag`;
  console.log(
    `\nrelease: published v${v}. The Atom feed picks it up automatically.\n`,
  );
}

const mode = process.argv[2];
if (mode === "--publish") await publish();
else if (mode === "--ci") await version(true);
else if (mode === undefined) await version();
else die(`unknown argument "${mode}" (expected nothing, --ci, or --publish)`);
