import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("only main checks the clean outgoing commit against the advertised remote tip", () => {
  const root = mkdtempSync(join(tmpdir(), "dotflowy-push-"));
  const cwd = join(root, "checkout");
  const remote = join(root, "remote.git");
  const env = { ...process.env };
  // This test also runs inside pre-push. Never use the outer repository's index.
  for (const key of Object.keys(env))
    if (key.startsWith("GIT_")) delete env[key];
  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", ...args], { cwd, env });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }
  function commit(message: string) {
    git("add", ".");
    git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  }
  const tip = () => git("--git-dir", remote, "rev-parse", "refs/heads/main");
  const write = (name: string, text: string) =>
    writeFileSync(join(cwd, name), text);
  try {
    mkdirSync(cwd);
    git("init", "--bare", remote);
    git("init", "-b", "topic");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgsign", "false");
    git("remote", "add", "origin", remote);
    mkdirSync(join(cwd, "scripts"));
    mkdirSync(join(cwd, "src"));
    for (const script of ["pre-push.ts", "heavy-lane.ts"])
      copyFileSync(join(import.meta.dir, script), join(cwd, "scripts", script));
    write(
      "scripts/check-source-changesets.ts",
      `
      require('node:fs').appendFileSync('../ranges', process.argv.slice(2).join(' ') + '\\n');
      if (!require('node:fs').existsSync('changeset')) process.exit(1);
    `,
    );
    write(
      "package.json",
      JSON.stringify({
        scripts: {
          typecheck: "echo app >> ../checks",
          "typecheck:test": "echo tests >> ../checks",
          "typecheck:cli": "echo cli >> ../checks",
          "test:cli": "echo executable >> ../checks",
          "check:effect": "echo effect >> ../checks",
        },
      }),
    );
    mkdirSync(join(cwd, "contract"));
    write(
      "contract/command.test.ts",
      `import {test} from 'bun:test'; test('contract', () => { require('node:fs').appendFileSync('../checks', 'contract\\n'); });`,
    );
    write("src/value.ts", "export const value = 1;");
    write(
      "src/value.test.ts",
      `import {test, expect} from 'bun:test'; import {value} from './value'; test('positive', () => expect(value).toBeGreaterThan(0));`,
    );
    write("src/unrelated.test.ts", "throw new Error('unrelated test ran');");
    const base = commit("base");
    git("push", "origin", "HEAD:main");
    git("config", "core.hooksPath", ".git/hooks");
    const hook = readFileSync(
      join(import.meta.dir, "../.husky/pre-push"),
      "utf8",
    );
    writeFileSync(join(cwd, ".git/hooks/pre-push"), `#!/bin/sh\n${hook}`, {
      mode: 0o755,
    });

    write("src/value.ts", "export const value = -1;");
    const broken = commit("break test");
    write("scratch", "dirty");
    git("push", "origin", "topic");
    expect(() =>
      git("push", "origin", "HEAD:refs/heads/deploy/validated-source"),
    ).toThrow("release checkpoint");
    expect(() => git("push", "origin", "HEAD:main")).toThrow("Commit or stash");
    rmSync(join(cwd, "scratch"));
    expect(() => git("push", "origin", "HEAD:main")).toThrow(
      "check-source-changesets",
    );
    write("changeset", "present");
    const withNote = commit("add changeset");
    expect(() => git("push", "origin", "HEAD:main")).toThrow("positive");
    expect(tip()).toBe(base);

    write("src/value.ts", "export const value = 2;");
    const head = commit("fix test");
    expect(() => git("push", "origin", `${withNote}:main`)).toThrow(
      "exact commit",
    );
    git("update-ref", "refs/remotes/origin/main", withNote);
    git("push", "origin", "topic", "HEAD:main");
    expect(tip()).toBe(head);
    expect(readFileSync(join(root, "ranges"), "utf8")).toBe(
      `${base} ${broken}\n${base} ${withNote}\n${base} ${head}\n`,
    );
    expect(() => git("push", "origin", ":main")).toThrow("deletion");
    expect(tip()).toBe(head);

    mkdirSync(join(cwd, "cli/src"), { recursive: true });
    write("cli/src/main.ts", "export {};");
    const cli = commit("change only the CLI");
    git("push", "origin", "HEAD:main");
    expect(tip()).toBe(cli);
    expect(readFileSync(join(root, "checks"), "utf8")).toBe(
      "app\ntests\neffect\n".repeat(2) + "cli\neffect\nexecutable\ncontract\n",
    );
    git("checkout", "--detach", head);
    expect(() => git("push", "--force", "origin", "HEAD:main")).toThrow(
      "integrate remote main",
    );
    expect(tip()).toBe(cli);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
