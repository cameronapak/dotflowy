import tailwind from "@tailwindcss/vite";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import { transform as data } from "./data-bindings.mjs";

// The build recipe always runs this script. Apply the WebView patches here as
// well as in postinstall, so an older node_modules cannot ship unguarded.
execFileSync(
  process.execPath,
  [fileURLToPath(new URL("./patch-deps.mjs", import.meta.url))],
  { stdio: "inherit" },
);

// Every entry must match, or the build stops. Applied after the bindings files.
const inline = {
  "src/lib/auth-client.ts": [
    [
      "createAuthClient({",
      'createAuthClient({baseURL:"https://editor.invalid",',
    ],
  ],
};

// Run from the repo root. Metro consumes one local module, not a hosted URL.
await build({
  configFile: false,
  publicDir: false,
  envDir: false,
  plugins: [
    tailwind(),
    {
      name: "native-owners",
      enforce: "pre",
      transform(code, id) {
        const path = relative(process.cwd(), id);
        if (!path.startsWith("src/")) return;
        const next = data(code, path);
        if (next !== code) return next;
      },
    },
    {
      name: "probe",
      enforce: "pre",
      // Better Auth rejects file:// at module initialization, even though
      // native owns sign-in. Set the client option only in this bundle.
      transform(code, id) {
        const path = relative(process.cwd(), id);
        return inline[path]?.reduce((source, [anchor, value]) => {
          // A string replaces every match, a regex follows its own flags.
          const next =
            anchor instanceof RegExp
              ? source.replace(anchor, value)
              : source.replaceAll(anchor, value);
          if (next === source)
            throw new Error(`Missing inline binding in ${path}: ${anchor}`);
          return next;
        }, code);
      },
      resolveId(id) {
        if (id === "virtual:dotflowy-changelog") return id;
      },
      load(id) {
        if (id === "virtual:dotflowy-changelog")
          return "export const releases = []";
      },
      generateBundle(_, bundle) {
        const files = Object.values(bundle).flatMap((chunk) =>
          chunk.type === "chunk"
            ? Object.entries(chunk.modules).filter(
                ([id, m]) =>
                  id.startsWith(resolve("src") + "/") &&
                  m.renderedLength &&
                  !id.includes("?"),
              )
            : [],
        );
        console.log(
          "Linked src modules and source lines:",
          files.length,
          files.reduce(
            (sum, [id]) =>
              sum + readFileSync(id, "utf8").split("\n").length - 1,
            0,
          ),
        );
      },
    },
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": resolve("src"),
    },
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.DOTFLOWY_OFFLINE_SHELL": "true",
  },
  build: {
    outDir: "tools/expo/generated",
    lib: {
      entry: "tools/expo/editor.tsx",
      formats: ["es"],
      fileName: () => "editor.js",
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
