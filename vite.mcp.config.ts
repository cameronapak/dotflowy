import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import pkg from "./package.json";
import { changelogPlugin } from "./scripts/vite-plugin-changelog";

// One classic script works in the host's sandbox without module CORS or
// a second document. Library mode inlines the production font assets.
export default defineConfig({
  publicDir: false,
  define: {
    "import.meta.env.DOTFLOWY_MCP": "true",
    "process.env.NODE_ENV": JSON.stringify("production"),
    "import.meta.env.DOTFLOWY_CF_DEV": "false",
  },
  plugins: [
    react(),
    tailwindcss(),
    changelogPlugin({
      dir: new URL("./changelog", import.meta.url).pathname,
      packageVersion: pkg.version,
    }),
  ],
  build: {
    outDir: "dist/client/mcp-editor",
    lib: {
      entry: "src/mcp/entry.ts",
      name: "DotflowyEditor",
      formats: ["iife"],
      fileName: () => "v2.js",
      cssFileName: "v2",
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
