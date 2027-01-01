import tailwind from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import { build } from "vite";

import { transform as controls } from "./controls-bindings.mjs";
import { transform as data } from "./data-bindings.mjs";
import { transform as navigation } from "./navigation-bindings.mjs";
import { transform as plugin } from "./plugin-bindings.mjs";
import { transform as search } from "./search-bindings.mjs";
import { transform as settings } from "./settings-bindings.mjs";

const origin = ["window.location.origin", "window.labOrigin"];
const clipboard = ["navigator.clipboard.writeText", "window.labCopy"];
const api = ["`/api/images", "`${window.labServices}/api/images"];
const apiRoot = ['"/api/images"', 'window.labServices + "/api/images"'];
// Every entry must match, or the build stops. Applied after the bindings files.
const inline = {
  "src/components/header-more-menu.tsx": [
    [
      /<DropdownMenu title="More">[\s\S]*?<\/DropdownMenu>/,
      `<DropdownMenu title="Outline options"><DropdownMenuTrigger render={trigger} /><DropdownMenuContent align="end"><ViewMenuItems /></DropdownMenuContent></DropdownMenu>`,
    ],
  ],
  "src/components/command-actions.tsx": [
    [
      "...a,",
      '...a.filter(({id}) => !["g:admin","g:mcp","g:changelog","g:report-bug","g:feedback","g:signout","g:github"].includes(id)),',
    ],
  ],
  // WebKit stays on file://. Only the memory router knows the live filter.
  "src/components/query-filter-nav.ts": [
    [/(?:window\.)?location\.search\b/g, "window.labSearch"],
  ],
  "src/data/command-center.ts": [origin, clipboard],
  "src/data/outline-actions.ts": [clipboard],
  "src/plugins/links/index.ts": [origin],
  // Reuse the actual editor sections without mounting payment, deletion or
  // credential controls in the disposable simulator.
  "src/routes/settings.tsx?lab": [
    ['onClick={() => openMembership("themes")}', "hidden disabled"],
    [
      /$/,
      "\nexport { AppearanceSection, EditorSettings, PluginsSection, DataSection };",
    ],
  ],
  "src/data/download.ts": [
    [
      /const a = document.createElement[\s\S]*?URL.revokeObjectURL\(url\);/,
      `window.labDownload({href:url,download:filename}).catch(() => window.alert('Could not save OPML.')).finally(() => URL.revokeObjectURL(url));`,
    ],
  ],
  "src/plugins/images/settings.tsx": [
    ['loading="lazy"', 'crossOrigin="anonymous"'],
    ["(storageRefused || warn) && (", "false && ("],
    api,
    apiRoot,
  ],
  "src/plugins/images/upload.tsx": [
    [
      // Keep the plugin's target, validation, queue and retry logic.
      /const input = document\.createElement\("input"\);[\s\S]*?input\.click\(\);/,
      `window.labPick(imageOnly, multiple).then(files => {
                if (files.length) onChoose(files);
              }).catch(error => toast.error(error.message || 'Could not open file.'));`,
    ],
    api,
    apiRoot,
  ],
  "src/plugins/images/index.tsx": [api],
  "src/plugins/images/file-viewer.tsx": [api, ["`, location.origin)", "`)"]],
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
        const next = [
          search,
          plugin,
          data,
          navigation,
          settings,
          controls,
        ].reduce((source, bind) => bind(source, path), code);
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
      "virtual:lab": resolve("tools/expo/panels.ts"),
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
