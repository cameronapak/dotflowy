import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const fixtures: string[] = [];

afterEach(() => {
  for (const dir of fixtures.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function run(dir: string, command: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(command, {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${dir}/.test-bin:${dirname(process.execPath)}:${process.env.PATH}`,
      HUSKY: "0",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "commit.gpgSign",
      GIT_CONFIG_VALUE_0: "false",
      GIT_CONFIG_KEY_1: "tag.gpgSign",
      GIT_CONFIG_VALUE_1: "false",
      ...env,
    },
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString().trim(),
    err: result.stderr.toString().trim(),
  };
}

function git(dir: string, ...args: string[]) {
  const result = run(dir, ["git", ...args]);
  if (result.code !== 0) throw new Error(result.err);
  return result.out;
}

/** A formatted plugin manifest with a short array. */
const pluginSource = (version: string) =>
  `{\n  "name": "dotflowy",\n  "version": "${version}",\n  "countries": ["US"]\n}\n`;

function fixture(fragments: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dotflowy-release-"));
  fixtures.push(dir);
  for (const path of [
    "scripts",
    "src/data",
    ".changeset",
    "cli/.changeset",
    "changelog/1.2.3",
    "chatgpt",
    ".test-bin",
  ]) {
    mkdirSync(join(dir, path), { recursive: true });
  }
  for (const path of [
    "scripts/ci-current-main.sh",
    "scripts/release.ts",
    "scripts/vite-plugin-changelog.ts",
    "src/data/changelog.ts",
    ".changeset/config.json",
  ]) {
    copyFileSync(join(ROOT, path), join(dir, path));
  }
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n.test-bin\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "dotflowy", version: "1.2.3", private: true }),
  );
  writeFileSync(join(dir, "chatgpt/plugin.json"), pluginSource("1.2.3"));
  writeFileSync(
    join(dir, "CHANGELOG.md"),
    "# dotflowy\n\n## 1.2.3\n\nInitial release.\n",
  );
  writeFileSync(
    join(dir, "changelog/1.2.3/initial.md"),
    '---\n"dotflowy": patch\n---\n\nInitial release.\n',
  );
  writeFileSync(
    join(dir, "changelog/manifest.json"),
    JSON.stringify({ releases: [{ version: "1.2.3", date: "2026-09-01" }] }),
  );
  for (const [name, source] of Object.entries(fragments)) {
    writeFileSync(join(dir, ".changeset", name), source);
  }
  // Never call real GitHub, even if the test's environment has credentials.
  writeFileSync(
    join(dir, ".test-bin/gh"),
    `#!/bin/sh
if [ "$1" = api ]; then
  case "$GH_TEST_STATUS" in
    published) echo '{"draft":false}'; exit 0 ;;
    draft) echo '{"draft":true}'; exit 0 ;;
    missing) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
    *) echo 'gh: Forbidden (HTTP 403)' >&2; exit 1 ;;
  esac
fi
printf '%s\\n' "$*" >> .test-bin/created
`,
  );
  chmodSync(join(dir, ".test-bin/gh"), 0o755);
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Release Test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "fixture");
  return dir;
}

function release(dir: string, mode: string, env: Record<string, string> = {}) {
  return run(dir, [process.execPath, "scripts/release.ts", mode], env);
}

function workflowStep(file: string, job: string, name: string) {
  // SAFETY: Checked-in workflow structure; actionlint validates the YAML.
  const workflow = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
  ) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> };
  const step = workflow.jobs[job]?.steps.find((step) => step.name === name);
  if (!step?.run) throw new Error(`Missing ${file}: ${name}`);
  return step.run;
}

test("CLI-only and combined bumps publish the checked commit even if another merge lands", () => {
  for (const news of [false, true]) {
    const { dir, base, sha, env } = candidateFixture(news, true);
    expect(git(dir, "show", "-s", "--format=%P", sha)).toBe(base);
    expect(git(dir, "tag", "--points-at", sha)).toBe(news ? "v1.3.0" : "");
    expect(git(dir, "show", "HEAD:cli/CHANGELOG.md")).toContain("## 0.5.0");
    const promoted = promote(dir, env);
    expect(promoted.code, promoted.err).toBe(0);
    expect(git(dir, "rev-parse", "origin/main")).toBe(sha);
    writeFileSync(
      join(dir, ".test-bin/gh"),
      `#!/bin/sh
echo "$*" >> .test-bin/calls
`,
    );
    const dispatch = workflowStep(
      "deploy.yml",
      "deploy",
      "Publish promoted CLI version",
    );
    for (const from of [base, sha]) {
      expect(
        run(dir, ["bash", "-eo", "pipefail", "-c", dispatch], {
          ...env,
          RELEASE_BASE: from,
          CANDIDATE_SHA: sha,
        }).code,
      ).toBe(0);
    }
    expect(readFileSync(join(dir, ".test-bin/calls"), "utf8").trim()).toBe(
      `workflow run cli-release.yml --ref main -f candidate_sha=${sha}`,
    );
    writeFileSync(
      join(dir, "cli/.changeset/next.md"),
      '---\n"dotflowy": patch\n---\n\nAnother change.\n',
    );
    git(dir, "add", "cli");
    git(dir, "commit", "-m", "Next CLI change");
    const checkout = workflowStep(
      "cli-release.yml",
      "publish",
      "Check out the commit that introduced the CLI version",
    );
    const select = (candidate: string) =>
      run(join(dir, "cli"), ["bash", "-e", "-c", checkout], {
        CANDIDATE_SHA: candidate,
      });
    expect(select(base).code).not.toBe(0);
    const result = select(sha);
    expect(result.code, result.err).toBe(0);
    expect(git(dir, "rev-parse", "HEAD")).toBe(sha);
  }
}, 30000);

test("an interrupted Git lookup fails CLI release selection", () => {
  const dir = fixture();
  const gitBin = join(dir, ".test-bin/git");
  writeFileSync(gitBin, "#!/bin/sh\nkill -TERM $$\n");
  chmodSync(gitBin, 0o755);
  const result = run(dir, [
    process.execPath,
    join(ROOT, "cli/scripts/reconcile-release.ts"),
    "--source",
  ]);
  expect(result.code).toBe(1);
});

test("a missing CLI release must finish before another bump", () => {
  const dir = fixture();
  writeFileSync(
    join(dir, "cli/.changeset/next.md"),
    '---\n"dotflowy": patch\n---\n\nNext CLI change.\n',
  );
  git(dir, "add", "cli/.changeset/next.md");
  writeFileSync(join(dir, "cli/package.json"), '{"version":"0.5.0"}');
  writeFileSync(join(dir, ".test-bin/sleep"), "#!/bin/sh\n");
  chmodSync(join(dir, ".test-bin/sleep"), 0o755);
  writeFileSync(
    join(dir, ".test-bin/gh"),
    `#!/bin/sh
if [ "$*" = 'workflow run cli-release.yml --ref main' ]; then touch .test-bin/dispatched; exit 0; fi
test "$*" = 'api repos/owner/repo/releases/tags/dotflowy@0.5.0' || exit 2
if [ "$STATE" = forbidden ]; then exit 1; fi
if [ "$STATE" = published ] || { [ "$STATE" = recover ] && [ -f .test-bin/dispatched ]; }; then echo '{"draft":false}'; exit 0; fi
echo 'gh: Not Found (HTTP 404)' >&2; exit 1
`,
  );
  const step = workflowStep(
    "deploy.yml",
    "deploy",
    "Finish any interrupted CLI publication before versioning",
  );
  for (const state of ["published", "forbidden", "recover", "stuck"]) {
    const flag = join(dir, ".test-bin/dispatched");
    rmSync(flag, { force: true });
    const result = run(dir, ["bash", "-eo", "pipefail", "-c", step], {
      GITHUB_REPOSITORY: "owner/repo",
      STATE: state,
    });
    expect(result.code === 0, state).toBe(
      state === "published" || state === "recover",
    );
    expect(existsSync(flag), state).toBe(
      state === "recover" || state === "stuck",
    );
  }
});

function candidateFixture(news = true, cliNews = false) {
  const dir = fixture(
    news ? { "news.md": '---\n"dotflowy": minor\n---\n\nNews.\n' } : {},
  );
  if (cliNews) {
    mkdirSync(join(dir, "cli/scripts"));
    for (const file of [
      "cli/.changeset/config.json",
      "cli/scripts/reconcile-release.ts",
    ])
      copyFileSync(join(ROOT, file), join(dir, file));
    writeFileSync(
      join(dir, "cli/package.json"),
      '{"name":"dotflowy", "version": "0.4.0"}\n',
    );
    writeFileSync(
      join(dir, "cli/.changeset/news.md"),
      '---\n"dotflowy": minor\n---\n\nNew CLI command.\n',
    );
    git(dir, "add", "cli");
    git(dir, "commit", "-m", "CLI news");
  }
  const remote = join(dir, ".test-bin/origin.git");
  git(dir, "init", "--bare", remote);
  git(dir, "remote", "add", "origin", remote);
  git(dir, "tag", "-a", "v1.2.3", "-m", "previous release");
  git(dir, "push", "origin", "main", "v1.2.3");
  const base = git(dir, "rev-parse", "HEAD");
  const prepared = release(dir, "--ci");
  expect(prepared.code, prepared.err).toBe(0);
  const sha = git(dir, "rev-parse", "HEAD");
  const branch = "release-candidate/42-3";
  const env = {
    RELEASE_BASE: base,
    GITHUB_REPOSITORY: "example/dotflowy",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: "3",
    GITHUB_ENV: join(dir, ".test-bin/candidate.env"),
    GITHUB_STEP_SUMMARY: join(dir, ".test-bin/summary"),
  };
  const validation = {
    head_sha: sha,
    head_branch: branch,
    repository: { full_name: "example/dotflowy" },
    head_repository: { full_name: "example/dotflowy" },
    path: ".github/workflows/cli.yml",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    run_attempt: 2,
  };
  const jobs = [
    "test (ubuntu-latest, 22)",
    "test (ubuntu-latest, 24)",
    "test (windows-latest, 22)",
    "test (windows-latest, 24)",
    "changeset",
  ].map((name) => ({
    name,
    head_sha: sha,
    status: "completed",
    conclusion: "success",
  }));
  // A fixture boundary for GitHub only. Every push targets the real local bare
  // origin; no test can publish a tag or branch to GitHub.
  writeFileSync(
    join(dir, ".test-bin/gh"),
    `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const endpoint = args.find(arg => arg.startsWith("repos/"));
let reply;
if (endpoint?.endsWith("/dispatches")) {
  const input = JSON.parse(await Bun.stdin.text());
  if (input.ref !== "release-candidate/42-3" || input.inputs.base_sha !== process.env.RELEASE_BASE) process.exit(1);
  reply = JSON.parse(readFileSync(".test-bin/dispatch.json", "utf8"));
  if (existsSync(".test-bin/advance-main")) {
    const push = Bun.spawnSync(["git", "push", "origin", "HEAD:main"]);
    if (push.exitCode !== 0) process.exit(1);
  }
} else if (endpoint?.endsWith("/attempts/2/jobs?per_page=100")) {
  reply = JSON.parse(readFileSync(".test-bin/jobs.json", "utf8"));
} else if (/\\/runs\\/171\\/attempts\\/\\d+\\/jobs\\?per_page=100$/.test(endpoint ?? "")) {
  const attempt = endpoint.split("/attempts/")[1].split("/")[0];
  reply = JSON.parse(readFileSync(\`.test-bin/jobs-\${attempt}.json\`, "utf8"));
} else if (endpoint?.endsWith("/runs/171/rerun") && args.includes("POST")) {
  if (existsSync(".test-bin/rerun-refused")) {
    console.error("gh: Resource not accessible by integration (HTTP 403)");
    process.exit(1);
  }
  appendFileSync(".test-bin/reruns", "rerun\\n");
  reply = {};
} else if (endpoint === "repos/example/dotflowy/actions/runs/42/cancel" && args.includes("POST")) {
  writeFileSync(".test-bin/cancelled", "42");
  reply = {};
} else if (endpoint === "repos/example/dotflowy/actions/runs/42/attempts/3/jobs?per_page=100") {
  reply = JSON.parse(readFileSync(".test-bin/quality.json", "utf8"));
} else if (endpoint?.endsWith("/runs/171/cancel")) {
  const run = JSON.parse(readFileSync(".test-bin/run.json", "utf8"));
  await Bun.write(".test-bin/run.json", JSON.stringify({ ...run, status: "completed", conclusion: "cancelled" }));
  reply = {};
} else if (endpoint?.endsWith("/runs/171")) {
  appendFileSync(".test-bin/run-calls", "poll\\n");
  const errors = JSON.parse(readFileSync(".test-bin/run-errors.json", "utf8"));
  const status = errors.shift();
  writeFileSync(".test-bin/run-errors.json", JSON.stringify(errors));
  if (status) {
    console.log(JSON.stringify({ status: String(status) }));
    console.error(status === 404 ? "gh: Not Found (HTTP 404)" : "gh: Forbidden (HTTP 403)");
    process.exit(1);
  }
  reply = JSON.parse(readFileSync(".test-bin/run.json", "utf8"));
  // An optional sequence of run states, one per poll; the last one repeats.
  try {
    const states = JSON.parse(readFileSync(".test-bin/run-states.json", "utf8"));
    reply = { ...reply, ...(states.length > 1 ? states.shift() : states[0]) };
    writeFileSync(".test-bin/run-states.json", JSON.stringify(states));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
} else process.exit(1);
process.stdout.write(args.includes("--jq") ? reply.status : JSON.stringify(reply));
`,
  );
  writeFileSync(
    join(dir, ".test-bin/dispatch.json"),
    '{"workflow_run_id":171}',
  );
  writeFileSync(join(dir, ".test-bin/run.json"), JSON.stringify(validation));
  writeFileSync(join(dir, ".test-bin/run-errors.json"), "[]");
  writeFileSync(
    join(dir, ".test-bin/jobs.json"),
    JSON.stringify({ total_count: jobs.length, jobs }),
  );
  return { dir, base, sha, branch, env, validation, jobs };
}

function promote(dir: string, env: Record<string, string>) {
  return run(
    dir,
    [
      "bash",
      "-e",
      "-o",
      "pipefail",
      "-c",
      `${workflowStep("deploy.yml", "deploy", "Validate exact release candidate")}
set -a
source "$GITHUB_ENV"
set +a
${workflowStep("deploy.yml", "deploy", "Push release commit and tag atomically")}`,
    ],
    env,
  );
}

test("CI skips absent and empty changesets without a commit or version bump", () => {
  const cases: Record<string, string>[] = [{}, { "empty.md": "---\n---\n" }];
  for (const fragments of cases) {
    const dir = fixture(fragments);
    const head = git(dir, "rev-parse", "HEAD");
    expect(release(dir, "--ci").code).toBe(0);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(dir, "tag")).toBe("");
    expect(
      JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version,
    ).toBe("1.2.3");
  }
});

test("CI validates fragments before consuming them, including beside real news", () => {
  const malformed = "This is not a changeset.\n";
  const dir = fixture({
    "bad.md": malformed,
    "news.md": '---\n"dotflowy": minor\n---\n\nA capability.\n',
  });
  const head = git(dir, "rev-parse", "HEAD");
  expect(release(dir, "--ci").code).not.toBe(0);
  expect(readFileSync(join(dir, ".changeset/bad.md"), "utf8")).toBe(malformed);
  expect(git(dir, "rev-parse", "HEAD")).toBe(head);
});

test("mixed news archives every fragment, uses the highest bump, and retries without another release", () => {
  const fragments = {
    "minor.md": '---\n"dotflowy": minor\n---\n\nA new capability.\n',
    "patch.md": '---\n"dotflowy": patch\n---\n\nA separate fix.\n',
    "empty.md": "---\n---\n",
  };
  const dir = fixture(fragments);
  const result = release(dir, "--ci");
  expect(result.code, result.err).toBe(0);
  expect(
    JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version,
  ).toBe("1.3.0");
  // Only the version changes, so the formatter's compact arrays survive.
  expect(readFileSync(join(dir, "chatgpt/plugin.json"), "utf8")).toBe(
    pluginSource("1.3.0"),
  );
  for (const [name, source] of Object.entries(fragments)) {
    expect(readFileSync(join(dir, "changelog/1.3.0", name), "utf8")).toBe(
      source,
    );
    expect(existsSync(join(dir, ".changeset", name))).toBe(false);
  }
  const manifest = JSON.parse(
    readFileSync(join(dir, "changelog/manifest.json"), "utf8"),
  );
  expect(
    manifest.releases.map((entry: { version: string }) => entry.version),
  ).toEqual(["1.2.3", "1.3.0"]);
  expect(git(dir, "cat-file", "-t", "v1.3.0")).toBe("tag");
  const head = git(dir, "rev-parse", "HEAD");
  expect(release(dir, "--ci").code).toBe(0);
  expect(git(dir, "rev-parse", "HEAD")).toBe(head);
  expect(git(dir, "rev-parse", "v1.3.0^{}")).toBe(head);
}, 30000);

test("publish is idempotent but only creates after a confirmed 404", () => {
  const dir = fixture();
  expect(release(dir, "--publish", { GH_TEST_STATUS: "published" }).code).toBe(
    0,
  );
  expect(existsSync(join(dir, ".test-bin/created"))).toBe(false);
  for (const status of ["forbidden", "draft"]) {
    expect(release(dir, "--publish", { GH_TEST_STATUS: status }).code).not.toBe(
      0,
    );
    expect(existsSync(join(dir, ".test-bin/created"))).toBe(false);
  }
  expect(release(dir, "--publish", { GH_TEST_STATUS: "missing" }).code).toBe(0);
  const call = readFileSync(join(dir, ".test-bin/created"), "utf8");
  expect(call).toContain("release create v1.2.3");
  expect(call).toContain("--verify-tag");
});

test("reruns of older workflows still execute their quality step on current main", () => {
  const dir = fixture();
  writeFileSync(join(dir, "step.sh"), "exit 23\n");
  expect(
    run(dir, ["bash", "scripts/ci-current-main.sh", "step.sh"], {
      QUALITY_REF: git(dir, "rev-parse", "HEAD"),
    }).code,
  ).toBe(23);
});

test("only a confirmed newer main cancels the current release run", () => {
  const { dir, env } = candidateFixture();
  const guard = ["bash", "scripts/ci-current-main.sh"];
  const cancelled = join(dir, ".test-bin/cancelled");
  expect(run(dir, guard, env).code).toBe(0);
  git(dir, "remote", "rename", "origin", "offline");
  expect(run(dir, guard, env).code).not.toBe(0);
  expect(existsSync(cancelled)).toBe(false);
  git(dir, "remote", "rename", "offline", "origin");
  git(dir, "push", "origin", "HEAD:main");
  // If GitHub accepts cancellation but never sends a signal, fail closed.
  writeFileSync(join(dir, ".test-bin/sleep"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  const watch = [
    "bash",
    "-e",
    "-c",
    workflowStep("deploy.yml", "watch-main", "Cancel superseded quality runs"),
  ];
  const quality = join(dir, ".test-bin/quality.json");
  expect(run(dir, watch, env).code).toBe(0); // No job list available yet.
  expect(existsSync(cancelled)).toBe(false);
  for (const job of [
    { conclusion: "failure" },
    { conclusion: "timed_out" },
    {
      status: "in_progress",
      steps: [{ conclusion: "failure" }, { status: "in_progress" }],
    },
    { name: "quality / quality", status: "completed", conclusion: "success" },
  ]) {
    writeFileSync(
      quality,
      JSON.stringify({ jobs: [{ status: "in_progress" }, job] }),
    );
    expect(run(dir, watch, env).code, JSON.stringify(job)).toBe(0);
    expect(existsSync(cancelled)).toBe(false);
  }
  writeFileSync(quality, JSON.stringify({ jobs: [{ status: "in_progress" }] }));
  const stale = run(dir, watch, env);
  expect(stale.code).not.toBe(0);
  expect(readFileSync(cancelled, "utf8")).toBe("42");
  rmSync(cancelled);
  const candidate = [...guard, "--candidate", "171", "2"];
  const jobs = join(dir, ".test-bin/jobs.json");
  writeFileSync(jobs, JSON.stringify({ jobs: [{ conclusion: "failure" }] }));
  expect(run(dir, candidate, env).code).toBe(0);
  expect(existsSync(cancelled)).toBe(false);
  writeFileSync(jobs, JSON.stringify({ jobs: [{ status: "in_progress" }] }));
  expect(run(dir, candidate, env).code).not.toBe(0);
  expect(readFileSync(cancelled, "utf8")).toBe("42");
});

test("deployment builds validated main before atomic push, publishing, and deployment", () => {
  // SAFETY: This is the checked-in workflow validated by actionlint. The
  // assertions below fail if its job/step contract changes.
  const workflow = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/deploy.yml"), "utf8"),
  ) as {
    concurrency: { "cancel-in-progress": boolean };
    jobs: {
      select: { steps: { with?: { ref: string } }[] };
      quality: { needs: string; with: { ref: string } };
      deploy: {
        needs: string[];
        steps: {
          name?: string;
          run?: string;
          with?: { ref: string };
          "working-directory"?: string;
          env?: {
            CI?: string;
            WRANGLER_OUTPUT_FILE_PATH?: string;
            RECEIPT?: string;
            CLOUDFLARE_API_TOKEN?: string;
            CLOUDFLARE_ACCOUNT_ID?: string;
          };
          if?: string;
          "continue-on-error"?: boolean;
        }[];
      };
    };
  };
  expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  expect(workflow.jobs.select.steps[0]?.with?.ref).toBe("main");
  expect(workflow.jobs.quality.needs).toBe("select");
  expect(workflow.jobs.quality.with.ref).toBe(
    "${{ needs.select.outputs.ref }}",
  );
  expect(workflow.jobs.deploy.needs).toContain("quality");
  expect(workflow.jobs.deploy.needs).toContain("watch-main");
  expect(workflow.jobs.deploy.steps[0]?.with?.ref).toBe(
    "${{ needs.select.outputs.ref }}",
  );
  const releaseSteps = [
    "Check source changesets since the last promotion",
    "Finish any interrupted CLI publication before versioning",
    "Prepare release",
    "Validate exact release candidate",
    "Push release commit and tag atomically",
    "Publish promoted CLI version",
  ];
  expect(
    workflow.jobs.deploy.steps
      .map((step) => step.name)
      .filter((name) => name && releaseSteps.includes(name)),
  ).toEqual(releaseSteps);
  const expected = [
    "Build app",
    "Build landing",
    "Validate exact release candidate",
    "Push release commit and tag atomically",
    "Publish GitHub Release",
    "Deploy landing",
    "Apply D1 migrations",
    "Deploy app",
  ];
  const steps = workflow.jobs.deploy.steps.filter((step) =>
    expected.includes(step.name ?? ""),
  );
  expect(steps.map((step) => step.name)).toEqual(expected);
  expect(steps[4]?.run).toBe("bun run release:publish");
  expect(steps[5]?.["working-directory"]).toBe("landing");
  expect(steps[6]?.run).toBe(
    "bunx --no-install wrangler d1 migrations apply dotflowy-db --remote",
  );
  expect(steps[6]?.env).toEqual({
    CI: "true",
    CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
    CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
  });
  const appDeployIndex = workflow.jobs.deploy.steps.findIndex(
    (step) => step.name === "Deploy app",
  );
  expect(workflow.jobs.deploy.steps[appDeployIndex - 1]?.name).toBe(
    "Apply D1 migrations",
  );
  const report = workflow.jobs.deploy.steps[appDeployIndex + 1];
  expect(report?.name).toBe("Report app Worker rollout");
  expect(report?.["continue-on-error"]).toBe(true);
  expect(report?.env?.RECEIPT).toBeTruthy();
  expect(report?.env?.RECEIPT).toBe(steps[7]?.env?.WRANGLER_OUTPUT_FILE_PATH);
  const checks = workflow.jobs.deploy.steps.slice(
    appDeployIndex + 2,
    appDeployIndex + 5,
  );
  expect(checks.map((step) => step.name)).toEqual([
    "Check production release",
    "Check deployed offline worker",
    "Check production live demo",
  ]);
  for (const check of checks) {
    expect(check.if).toBeUndefined();
    expect(check["continue-on-error"]).not.toBe(true);
  }
  const dir = mkdtempSync(join(tmpdir(), "dotflowy-deploy-"));
  fixtures.push(dir);
  mkdirSync(join(dir, ".test-bin"));
  mkdirSync(join(dir, "landing"));
  for (const tool of ["bun", "bunx", "git"]) {
    const path = join(dir, ".test-bin", tool);
    writeFileSync(
      path,
      `#!/bin/sh
if [ "$1" = -p ]; then echo 1.2.3; exit 0; fi
exit 23
`,
    );
    chmodSync(path, 0o755);
  }
  for (const step of steps) {
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).not.toBe(true);
    // Candidate validation/promotion use real Git origins in the tests below.
    if (
      step.name === "Validate exact release candidate" ||
      step.name === "Push release commit and tag atomically"
    )
      continue;
    const result = run(
      join(dir, step["working-directory"] ?? "."),
      ["bash", "-e", "-o", "pipefail", "-c", step.run!],
      { PATH: `${dir}/.test-bin:${process.env.PATH}` },
    );
    expect(result.code, step.name).toBe(23);
  }
});

test("Worker rollout reports only the app receipt's exact version at full traffic", () => {
  const dir = mkdtempSync(join(tmpdir(), "dotflowy-rollout-"));
  fixtures.push(dir);
  mkdirSync(join(dir, ".test-bin"));
  symlinkSync(join(ROOT, "scripts"), join(dir, "scripts"));
  writeFileSync(join(dir, ".test-bin/sleep"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  // GNU timeout is available on the Ubuntu runner, not on stock macOS.
  writeFileSync(
    join(dir, ".test-bin/timeout"),
    `#!/bin/sh
test "$1 $2 $3" = '-k 1s 8s' || exit 1
shift 3
exec "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, ".test-bin/bunx"),
    `#!/bin/sh
test "$*" = '--no-install wrangler deployments status --name dotflowy --json' || exit 1
echo read >> calls
sed -n "$(wc -l < calls)p" responses
exit "$STATUS"
`,
    { mode: 0o755 },
  );
  const report = workflowStep(
    "deploy.yml",
    "deploy",
    "Report app Worker rollout",
  );
  const current = "01234567-89ab-4cde-8123-456789abcdef";
  const old = "01234567-89ab-4cde-8123-456789abcdee";
  const receipt = {
    type: "deploy",
    version: 1,
    worker_name: "dotflowy",
    version_id: current,
  };
  const traffic = (version_id: string, percentage = 100) => ({
    version_id,
    percentage,
  });
  const match = [traffic(current)];
  const stale = [traffic(old)];
  function observe(
    reads: (typeof match)[],
    receipts: object[] = [receipt],
    status = 0,
  ) {
    writeFileSync(join(dir, "calls"), "");
    writeFileSync(
      join(dir, "receipt"),
      [{ type: "wrangler-session" }, ...receipts]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    writeFileSync(
      join(dir, "responses"),
      reads.map((versions) => JSON.stringify({ versions })).join("\n"),
    );
    const result = run(dir, ["bash", "-eo", "pipefail", "-c", report], {
      PATH: `${dir}/.test-bin:${process.env.PATH}`,
      RECEIPT: "receipt",
      GITHUB_STEP_SUMMARY: "summary",
      STATUS: String(status),
    });
    expect(result.code, result.err).toBe(0);
    expect(readFileSync(join(dir, "calls"), "utf8")).toBe(
      "read\n".repeat(reads.length),
    );
    return result.out;
  }
  expect(observe([match])).toContain("matched at 100%");
  expect(observe([stale, match])).toMatch(
    /Attempt 2 after \d+s: matched at 100%/,
  );
  for (const read of [
    stale,
    [traffic(current, 99)],
    [traffic(current, 90), traffic(old, 10)],
    [traffic(current), traffic(old, 0)],
  ]) {
    const out = observe(Array(4).fill(read));
    expect(out).toContain("unverified");
    expect(out).not.toContain("matched at 100%");
  }
  expect(observe(Array(4).fill(match), [receipt], 1)).toContain("unverified");
  for (const receipts of [
    [],
    [{ ...receipt, version_id: null }],
    [receipt, receipt],
    [{ ...receipt, worker_name: "landing" }],
  ]) {
    expect(observe([], receipts)).toContain("unverified");
  }
});

test("only the checked SHA labels Sentry and is promoted, including no-news retries, and its temporary branch is cleaned up", () => {
  for (const news of [true, false]) {
    const { dir, base, sha, branch, env } = candidateFixture(news);
    // Exercise the real workflow shell with distinct event/base/candidate
    // identities. Only the build process is replaced; Git and release prep run.
    writeFileSync(
      join(dir, ".test-bin/bun"),
      `#!/bin/sh
test "$*" = 'run build:cf' || exit 1
if [ "$DOTFLOWY_OFFLINE_SHELL" = true ]; then
  mkdir -p dist/client
  echo '/* worker */' > dist/client/offline-worker.js
fi
printf '%s' "$SENTRY_RELEASE" > .test-bin/sentry-release
`,
    );
    chmodSync(join(dir, ".test-bin/bun"), 0o755);
    const build = run(
      dir,
      [
        "bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        workflowStep("deploy.yml", "deploy", "Build app"),
      ],
      {
        ...env,
        GITHUB_SHA: "1111111111111111111111111111111111111111",
        SENTRY_RELEASE: "stale-inherited-release",
        DOTFLOWY_OFFLINE_SHELL: "false",
      },
    );
    expect(build.code, build.err).toBe(0);
    expect(existsSync(join(dir, "dist/client/offline-worker.js"))).toBe(true);
    expect(readFileSync(join(dir, ".test-bin/sentry-release"), "utf8")).toBe(
      sha,
    );
    rmSync(join(dir, ".test-bin/bun"));
    const result = promote(dir, env);
    expect(result.code, result.err).toBe(0);
    expect(git(dir, "rev-parse", "origin/deploy/validated-source")).toBe(sha);
    expect(git(dir, "ls-remote", "origin", "refs/heads/main")).toBe(
      `${sha}\trefs/heads/main`,
    );
    const version = news ? "1.3.0" : "1.2.3";
    expect(git(dir, "ls-remote", "origin", `refs/tags/v${version}^{}`)).toBe(
      `${sha}\trefs/tags/v${version}^{}`,
    );
    expect(sha === base).toBe(!news);
    const cleanup = run(
      dir,
      [
        "bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        `set -a; source "$GITHUB_ENV"; set +a\n${workflowStep("deploy.yml", "deploy", "Clean up release candidate")}`,
      ],
      env,
    );
    expect(cleanup.code, cleanup.err).toBe(0);
    expect(git(dir, "ls-remote", "origin", `refs/heads/${branch}`)).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(sha);
  }
}, 30000);

test("failed or misattributed validation never promotes main or publishes the local release tag", () => {
  const cases = [
    "failed",
    "wrong-sha",
    "wrong-workflow",
    "missing-job",
    "skipped-job",
    "wrong-job-sha",
    "lost-dispatch",
  ];
  for (const scenario of cases) {
    const { dir, base, env, validation, jobs } = candidateFixture();
    if (scenario === "failed") validation.conclusion = "failure";
    if (scenario === "wrong-sha") validation.head_sha = base;
    if (scenario === "wrong-workflow")
      validation.path = ".github/workflows/other.yml";
    if (scenario === "missing-job") jobs.splice(3, 1);
    if (scenario === "skipped-job") jobs[4]!.conclusion = "skipped";
    if (scenario === "wrong-job-sha") jobs[0]!.head_sha = base;
    if (scenario === "lost-dispatch")
      writeFileSync(join(dir, ".test-bin/dispatch.json"), "{}");
    writeFileSync(join(dir, ".test-bin/run.json"), JSON.stringify(validation));
    writeFileSync(
      join(dir, ".test-bin/jobs.json"),
      JSON.stringify({ total_count: jobs.length, jobs }),
    );
    expect(promote(dir, env).code, scenario).not.toBe(0);
    expect(git(dir, "ls-remote", "origin", "refs/heads/main"), scenario).toBe(
      `${base}\trefs/heads/main`,
    );
    expect(git(dir, "ls-remote", "origin", "refs/tags/v1.3.0"), scenario).toBe(
      "",
    );
  }
}, 30000);

test("a completed CLI failure takes precedence over a newer main", () => {
  const { dir, env, validation, jobs } = candidateFixture();
  writeFileSync(join(dir, ".test-bin/advance-main"), "");
  writeFileSync(join(dir, ".test-bin/sleep"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  writeFileSync(
    join(dir, ".test-bin/run.json"),
    JSON.stringify({ ...validation, conclusion: "failure" }),
  );
  writeFileSync(
    join(dir, ".test-bin/jobs.json"),
    JSON.stringify({ jobs: [{ ...jobs[0], conclusion: "failure" }] }),
  );
  const result = promote(dir, env);
  expect(result.code).not.toBe(0);
  expect(result.out).toContain(
    "::error::CLI candidate run 171 attempt 2 concluded failure",
  );
  expect(existsSync(join(dir, ".test-bin/cancelled"))).toBe(false);
  expect(git(dir, "ls-remote", "origin", "refs/tags/v1.3.0")).toBe("");
});

test("a concurrent merge or conflicting tag rejects promotion without publishing either ref", () => {
  for (const conflict of ["main", "late-main", "tag"]) {
    const { dir, base, env } = candidateFixture();
    let main = base;
    if (conflict !== "tag") {
      git(dir, "checkout", "-b", "concurrent", base);
      git(dir, "commit", "--allow-empty", "-m", "concurrent merge");
      main = git(dir, "rev-parse", "HEAD");
      if (conflict === "main") {
        git(dir, "push", "origin", "HEAD:refs/heads/main");
        writeFileSync(join(dir, ".test-bin/sleep"), "#!/bin/sh\nexit 0\n", {
          mode: 0o755,
        });
      } else {
        // Advance the remote after ls-remote has passed, during the actual
        // promotion push. Git must reject both main and the new tag atomically.
        git(dir, "push", "origin", "HEAD:refs/heads/concurrent");
        git(dir, "config", "core.hooksPath", ".git/hooks");
        const hook = join(dir, ".git/hooks/pre-push");
        writeFileSync(
          hook,
          `#!/bin/sh
while read -r local_ref local_sha remote_ref remote_sha; do
  if [ "$remote_ref" = refs/heads/main ]; then
    git --git-dir=.test-bin/origin.git update-ref refs/heads/main ${main} ${base} || exit 1
  fi
done
`,
        );
        chmodSync(hook, 0o755);
      }
      git(dir, "checkout", "main");
    } else {
      git(dir, "push", "origin", `${base}:refs/tags/v1.3.0`);
    }
    const result = promote(dir, env);
    expect(result.code, `${conflict}: ${result.err}`).not.toBe(0);
    expect(
      git(dir, "ls-remote", "origin", "refs/heads/deploy/validated-source"),
    ).toBe("");
    expect(
      git(dir, "ls-remote", "origin", "refs/heads/main"),
      `${conflict}: ${result.err}`,
    ).toBe(`${main}\trefs/heads/main`);
    expect(git(dir, "ls-remote", "origin", "refs/tags/v1.3.0")).toBe(
      conflict === "tag" ? `${base}\trefs/tags/v1.3.0` : "",
    );
  }
}, 30000);

test("candidate lookup retries only 404s within the deadline and still validates the run", () => {
  for (const scenario of ["visible", "forbidden", "timeout", "wrong-sha"]) {
    const { dir, base, sha, env, validation } = candidateFixture();
    writeFileSync(
      join(dir, ".test-bin/run-errors.json"),
      JSON.stringify([scenario === "forbidden" ? 403 : 404]),
    );
    if (scenario === "wrong-sha") {
      writeFileSync(
        join(dir, ".test-bin/run.json"),
        JSON.stringify({ ...validation, head_sha: base }),
      );
    }
    const result = run(
      dir,
      [
        "bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        `sleep() { ${scenario === "timeout" ? "SECONDS=10000" : ":"}; }
${workflowStep("deploy.yml", "deploy", "Validate exact release candidate")}
set -a; source "$GITHUB_ENV"; set +a
${workflowStep("deploy.yml", "deploy", "Push release commit and tag atomically")}`,
      ],
      env,
    );
    if (scenario === "visible") expect(result.code, result.err).toBe(0);
    else expect(result.code, scenario).not.toBe(0);
    expect(readFileSync(join(dir, ".test-bin/run-calls"), "utf8")).toBe(
      scenario === "visible" || scenario === "wrong-sha"
        ? "poll\npoll\n"
        : "poll\n",
    );
    if (scenario === "forbidden")
      expect(result.err).toContain("gh: Forbidden (HTTP 403)");
    if (scenario === "timeout")
      expect(result.out).toContain("CLI candidate validation timed out");
    expect(git(dir, "ls-remote", "origin", "refs/heads/main")).toBe(
      `${scenario === "visible" ? sha : base}\trefs/heads/main`,
    );
    expect(git(dir, "ls-remote", "origin", "refs/tags/v1.3.0^{}")).toBe(
      scenario === "visible" ? `${sha}\trefs/tags/v1.3.0^{}` : "",
    );
  }
}, 30000);

test("validation reruns only jobs no runner acquired, at most twice, and never a test that ran", () => {
  const unacquired = { conclusion: "cancelled", runner_id: 0, steps: [] };
  const started = { conclusion: "cancelled", runner_id: 7, steps: [{}] };
  const failed = { conclusion: "failure", runner_id: 7, steps: [{}] };
  // Attempt outcomes by scenario; "ok" is the five green jobs.
  type Outcome = "ok" | "unacquired" | "started" | "failed" | "mixed";
  const cases = {
    "capacity then green": {
      attempts: ["unacquired", "ok"],
      promoted: true,
      reruns: 1,
    },
    "capacity twice then green": {
      attempts: ["unacquired", "unacquired", "ok"],
      promoted: true,
      reruns: 2,
    },
    "capacity exhausted": {
      attempts: ["unacquired", "unacquired", "unacquired"],
      promoted: false,
      reruns: 2,
    },
    "real test failure": { attempts: ["failed"], promoted: false, reruns: 0 },
    "cancelled after startup": {
      attempts: ["started"],
      promoted: false,
      reruns: 0,
    },
    "capacity beside a failure": {
      attempts: ["mixed"],
      promoted: false,
      reruns: 0,
    },
    "capacity, then a real failure": {
      attempts: ["unacquired", "failed"],
      promoted: false,
      reruns: 1,
    },
    // The token lacks permission to rerun: stop and say so, as before.
    "rerun refused": {
      attempts: ["unacquired", "ok"],
      promoted: false,
      reruns: 0,
      error: "::error::Could not rerun CLI candidate run 171",
    },
  } satisfies Record<
    string,
    { attempts: Outcome[]; promoted: boolean; reruns: number; error?: string }
  >;
  for (const [
    scenario,
    { attempts, promoted, reruns, ...rest },
  ] of Object.entries(cases)) {
    const { dir, base, sha, env, jobs } = candidateFixture();
    if ("error" in rest)
      writeFileSync(join(dir, ".test-bin/rerun-refused"), "");
    const states: object[] = [];
    attempts.forEach((outcome, index) => {
      const attempt = index + 1;
      const attemptJobs = jobs.map((job, i) => {
        if (outcome === "unacquired" && i >= 2 && i <= 3)
          return { ...job, ...unacquired };
        if (outcome === "started" && i === 3) return { ...job, ...started };
        if (outcome === "failed" && i === 0) return { ...job, ...failed };
        if (outcome === "mixed")
          return i === 3
            ? { ...job, ...unacquired }
            : i === 0
              ? { ...job, ...failed }
              : job;
        return job;
      });
      writeFileSync(
        join(
          dir,
          attempt === 2
            ? ".test-bin/jobs.json"
            : `.test-bin/jobs-${attempt}.json`,
        ),
        JSON.stringify({ total_count: attemptJobs.length, jobs: attemptJobs }),
      );
      const conclusion = outcome === "ok" ? "success" : "failure";
      // After a rerun request, GitHub briefly still reports the old attempt.
      if (index > 0)
        states.push(states.at(-1)!, {
          status: "queued",
          conclusion: null,
          run_attempt: attempt,
        });
      states.push({ status: "completed", conclusion, run_attempt: attempt });
    });
    writeFileSync(
      join(dir, ".test-bin/run-states.json"),
      JSON.stringify(states),
    );
    const result = run(
      dir,
      [
        "bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        `sleep() { :; }
${workflowStep("deploy.yml", "deploy", "Validate exact release candidate")}
set -a; source "$GITHUB_ENV"; set +a
${workflowStep("deploy.yml", "deploy", "Push release commit and tag atomically")}`,
      ],
      env,
    );
    expect(result.code === 0, `${scenario}: ${result.out}\n${result.err}`).toBe(
      promoted,
    );
    const rerunLog = join(dir, ".test-bin/reruns");
    expect(
      existsSync(rerunLog)
        ? readFileSync(rerunLog, "utf8").split("\n").length - 1
        : 0,
      scenario,
    ).toBe(reruns);
    if (!promoted)
      expect(result.out, scenario).toContain(
        "error" in rest
          ? rest.error
          : `::error::CLI candidate run 171 attempt ${attempts.length} concluded failure`,
      );
    expect(git(dir, "ls-remote", "origin", "refs/heads/main"), scenario).toBe(
      `${promoted ? sha : base}\trefs/heads/main`,
    );
    expect(
      git(dir, "ls-remote", "origin", "refs/tags/v1.3.0^{}"),
      scenario,
    ).toBe(promoted ? `${sha}\trefs/tags/v1.3.0^{}` : "");
  }
}, 60000);

test("queued validation expires without promotion", () => {
  const { dir, base, env, validation } = candidateFixture();
  writeFileSync(
    join(dir, ".test-bin/run.json"),
    JSON.stringify({ ...validation, status: "queued", conclusion: null }),
  );
  const result = run(
    dir,
    [
      "bash",
      "-e",
      "-o",
      "pipefail",
      "-c",
      `
# Advance Bash's elapsed clock at the polling boundary, without a real wait.
sleep() { SECONDS=10000; }
${workflowStep("deploy.yml", "deploy", "Validate exact release candidate")}
set -a; source "$GITHUB_ENV"; set +a
${workflowStep("deploy.yml", "deploy", "Push release commit and tag atomically")}`,
    ],
    env,
  );
  expect(result.code).not.toBe(0);
  expect(git(dir, "ls-remote", "origin", "refs/heads/main")).toBe(
    `${base}\trefs/heads/main`,
  );
  expect(git(dir, "ls-remote", "origin", "refs/tags/v1.3.0")).toBe("");
});

test("cleanup cancels known unfinished validation but retains a branch when dispatch outcome is unknown", () => {
  for (const known of [true, false]) {
    const { dir, sha, branch, env, validation } = candidateFixture(false);
    git(dir, "push", "origin", `${sha}:refs/heads/${branch}`);
    git(
      dir,
      "push",
      "origin",
      `${sha}:refs/heads/release-candidate/another-attempt`,
    );
    writeFileSync(
      join(dir, ".test-bin/run.json"),
      JSON.stringify({
        ...validation,
        status: "in_progress",
        conclusion: null,
      }),
    );
    const result = run(
      dir,
      [
        "bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        workflowStep("deploy.yml", "deploy", "Clean up release candidate"),
      ],
      {
        ...env,
        CANDIDATE_SHA: sha,
        CANDIDATE_BRANCH: branch,
        CANDIDATE_RUN: known ? "171" : "",
      },
    );
    expect(result.code, result.err).toBe(0);
    expect(git(dir, "ls-remote", "origin", `refs/heads/${branch}`)).toBe(
      known ? "" : `${sha}\trefs/heads/${branch}`,
    );
    expect(
      git(
        dir,
        "ls-remote",
        "origin",
        "refs/heads/release-candidate/another-attempt",
      ),
    ).toBe(`${sha}\trefs/heads/release-candidate/another-attempt`);
  }
});

test("queued source pushes need new changesets until the exact candidate is promoted", () => {
  const { dir } = candidateFixture(false);
  mkdirSync(join(dir, "cli/scripts"));
  mkdirSync(join(dir, "cli/src"));
  for (const file of [
    "scripts/check-source-changesets.ts",
    "cli/scripts/require-changeset.ts",
  ])
    copyFileSync(join(ROOT, file), join(dir, file));
  function commit(path: string, contents: string) {
    writeFileSync(join(dir, path), contents);
    git(dir, "add", ".");
    git(dir, "commit", "-m", path);
    return git(dir, "rev-parse", "HEAD");
  }
  const empty = "---\n---\n";
  const news = '---\n"dotflowy": patch\n---\n\nFix output.\n';
  commit("cli/.changeset/stale.md", news);
  const initial = commit(".changeset/old.md", empty);
  const gate = workflowStep(
    "deploy.yml",
    "deploy",
    "Check source changesets since the last promotion",
  ).replace(/initial=[0-9a-f]{40}/, `initial=${initial}`);
  function check() {
    return run(dir, ["bash", "-eo", "pipefail", "-c", gate], {
      RELEASE_BASE: git(dir, "rev-parse", "HEAD"),
    });
  }
  expect(check().code).toBe(0);
  commit("cli/src/main.ts", "export {};\n");
  rmSync(join(dir, ".changeset/old.md"));
  commit(".changeset/README.md", empty);
  expect(check().err).toContain("Add a root changeset");
  commit(".changeset/new.md", empty);
  commit("cli/.changeset/empty.md", empty);
  expect(check().err).toContain("Packaged CLI changes");
  commit("cli/.changeset/fix.md", news.replace("dotflowy", "other"));
  expect(check().err).toContain("expected a dotflowy bump");
  const corrected = commit("cli/.changeset/fix.md", news);
  const result = check();
  expect(result.code, result.err).toBe(0);
  git(dir, "push", "origin", `${corrected}:refs/heads/deploy/validated-source`);
  expect(check().code).toBe(0);
  commit("README.md", "More docs.\n");
  expect(check().err).toContain("Add a root changeset");
  commit(".changeset/docs.md", empty);
  expect(check().code).toBe(0);
  git(dir, "checkout", initial);
  expect(check().code).not.toBe(0);
});

test("the CLI changeset gate checks real content on PRs and validates the dispatched comparison base", () => {
  const { dir } = candidateFixture(false);
  for (const path of ["cli/scripts", "cli/src", "cli/.changeset"])
    mkdirSync(join(dir, path), { recursive: true });
  copyFileSync(
    join(ROOT, "cli/scripts/require-changeset.ts"),
    join(dir, "cli/scripts/require-changeset.ts"),
  );
  copyFileSync(
    join(ROOT, "cli/.changeset/config.json"),
    join(dir, "cli/.changeset/config.json"),
  );
  const manifest = {
    name: "dotflowy",
    version: "0.1.0",
    scripts: { "check:changeset": "bun scripts/require-changeset.ts" },
  };
  writeFileSync(join(dir, "cli/package.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "cli/src/main.ts"), 'console.log("original");\n');
  git(dir, "add", "cli");
  git(dir, "commit", "-m", "CLI fixture");
  git(dir, "push", "origin", "main");
  const base = git(dir, "rev-parse", "HEAD");
  const cases = [
    ["docs", "pull_request", true],
    ["source", "pull_request", false],
    ["source-with-fragment", "pull_request", true],
    ["version", "pull_request", true],
    ["no-news", "workflow_dispatch", true],
    ["app-version", "workflow_dispatch", true],
    ["source", "workflow_dispatch", false],
    ["self-base", "workflow_dispatch", false],
    ["two-commits", "workflow_dispatch", false],
  ] as const;
  for (const [scenario, event, accepted] of cases) {
    git(dir, "reset", "--hard", base);
    if (scenario === "version")
      writeFileSync(
        join(dir, "cli/package.json"),
        JSON.stringify({ ...manifest, version: "0.2.0" }),
      );
    else if (scenario.startsWith("source") || scenario === "self-base")
      writeFileSync(join(dir, "cli/src/main.ts"), 'console.log("changed");\n');
    else if (scenario === "docs")
      writeFileSync(join(dir, "README.md"), "Repository docs.\n");
    else if (scenario !== "no-news")
      writeFileSync(
        join(dir, "package.json"),
        '{"name":"dotflowy","version":"1.2.4","private":true}',
      );
    if (scenario === "source-with-fragment")
      writeFileSync(
        join(dir, "cli/.changeset/change.md"),
        '---\n"dotflowy": patch\n---\n\nA CLI behavior change.\n',
      );
    if (scenario === "two-commits")
      git(dir, "commit", "--allow-empty", "-m", "extra ancestor");
    if (scenario !== "no-news") {
      git(dir, "add", ".");
      git(dir, "commit", "-m", scenario);
    }
    const result = run(
      join(dir, "cli"),
      [
        "bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        workflowStep(
          "cli.yml",
          "changeset",
          "Require a CLI changeset for packaged behavior",
        ),
      ],
      {
        GITHUB_EVENT_NAME: event,
        GITHUB_BASE_REF: "main",
        GITHUB_HEAD_REF: "changeset-release/main",
        CANDIDATE_BASE:
          scenario === "self-base" ? git(dir, "rev-parse", "HEAD") : base,
      },
    );
    expect(result.code === 0, `${scenario}: ${result.err}`).toBe(accepted);
  }
}, 30000);
