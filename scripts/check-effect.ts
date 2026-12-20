import process from "node:process";

const diagnostics = [
  "effect-tsgo",
  "diagnostics",
  "--lspconfig",
  JSON.stringify({ name: "@effect/language-service", diagnostics: true }),
];
const run = (args: string[]) =>
  Bun.spawn([...diagnostics, ...args], {
    stdio: ["inherit", "inherit", "inherit"],
  }).exited;
const [mode, scope, target, ...extra] = process.argv.slice(2);
if (mode === "--review") {
  if (
    (scope !== "--file" && scope !== "--project") ||
    !target ||
    extra.length ||
    !(await Bun.file(target).exists())
  ) {
    console.error(
      "Usage: bun run effect:review (--file <source> | --project <tsconfig>)",
    );
    process.exit(1);
  }
  process.exit(await run([scope, target, "--format", "json", "--list-files"]));
}

const projects = [
  "tsconfig.json",
  "worker/tsconfig.json",
  "tsconfig.test.json",
  "cli/tsconfig.test.json",
];
const format =
  process.env.GITHUB_ACTIONS === "true" ? "github-actions" : "text";
let failed = false;

for (const project of projects) {
  console.log(`[effect] ${project}`);
  const code = await run([
    "--project",
    project,
    "--format",
    format,
    "--severity",
    "error",
  ]);
  if (code !== 0) failed = true;
}

process.exitCode = failed ? 1 : 0;
