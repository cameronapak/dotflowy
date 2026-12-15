import { defineConfig } from "@oxreact/cli";

// Native desktop build. The web build is a static SPA in dist/client whose
// entry is the TanStack Start shell, so point Oxreact at it directly.
export default defineConfig({
  name: "dotflowy",
  window: { title: "Dotflowy", width: 1280, height: 800 },
  build: {
    distDir: "dist/client",
    entryHtml: "_shell.html",
  },
  preludes: [{ file: "./oxreact/prelude.js" }],
});
