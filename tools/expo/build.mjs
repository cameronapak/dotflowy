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
        if (id === resolve("src/components/header-more-menu.tsx"))
          return code.replace(
            /<DropdownMenu title="More">[\s\S]*?<\/DropdownMenu>/,
            `<DropdownMenu title="Outline options"><DropdownMenuTrigger render={trigger} /><DropdownMenuContent align="end"><ViewMenuItems /></DropdownMenuContent></DropdownMenu>`,
          );
        if (id === resolve("src/components/command-actions.tsx"))
          return code.replace(
            "...a,",
            '...a.filter(({id}) => !["g:admin","g:mcp","g:changelog","g:report-bug","g:feedback","g:signout","g:github"].includes(id)),',
          );
        // WebKit stays on file://. Only the memory router knows the live filter.
        if (id === resolve("src/components/query-filter-nav.ts"))
          return code.replaceAll(
            /(?:window\.)?location\.search\b/g,
            "window.labSearch",
          );
        if (
          id === resolve("src/data/command-center.ts") ||
          id === resolve("src/data/outline-actions.ts") ||
          id === resolve("src/plugins/links/index.ts")
        )
          return code
            .replaceAll("window.location.origin", "window.labOrigin")
            .replaceAll("navigator.clipboard.writeText", "window.labCopy");
        // Reuse the actual editor sections without mounting payment, deletion
        // or credential controls in the disposable simulator.
        if (id === resolve("src/routes/settings.tsx") + "?lab")
          return (
            code.replace(
              'onClick={() => openMembership("themes")}',
              "hidden disabled",
            ) +
            "\nexport { AppearanceSection, EditorSettings, PluginsSection, DataSection };"
          );
        if (id === resolve("src/data/download.ts"))
          return code.replace(
            /const a = document.createElement[\s\S]*?URL.revokeObjectURL\(url\);/,
            `window.labDownload({href:url,download:filename}).catch(() => window.alert('Could not save OPML.')).finally(() => URL.revokeObjectURL(url));`,
          );
        if (id === resolve("src/plugins/images/upload.tsx"))
          code = code.replace(
            /const xhr = new XMLHttpRequest\(\);[\s\S]*?xhr.send\(check \? null : item.payload\);/,
            `const controller = new AbortController();
            item.request = controller;
            const headers = new Headers();
            if (!check) {
              headers.set("x-dotflowy-upload-id", item.uploadId);
              if (!isImage(item.file)) headers.set("x-dotflowy-filename", encodeURIComponent(cleanFileName(item.file.name)));
            }
            fetch(check ? \`/api/images?attemptId=\${item.uploadId}\` : "/api/images", {
              method: check ? "GET" : "POST", headers, body: check ? undefined : item.payload,
              signal: AbortSignal.any([signal,controller.signal,AbortSignal.timeout(60000)])
            }).then(async response => ({status:response.status, body:await response.json().catch(()=>null)})).then(resolve,reject);`,
          );
        if (id === resolve("src/plugins/images/settings.tsx"))
          code = code
            .replace('loading="lazy"', 'crossOrigin="anonymous"')
            .replace("(storageRefused || warn) && (", "false && (");
        if (
          [
            resolve("src/plugins/images/settings.tsx"),
            resolve("src/plugins/images/index.tsx"),
          ].includes(id)
        )
          code =
            `import { PrivateImage } from "/tools/expo/PrivateImage";\n` +
            code
              .replaceAll("<img ", "<PrivateImage ")
              .replaceAll("<img\n", "<PrivateImage\n");
        if (id.startsWith(resolve("src/plugins/images") + "/"))
          return code
            .replace(
              // Keep the plugin's target, validation, queue and retry logic.
              /const input = document\.createElement\("input"\);[\s\S]*?input\.click\(\);/,
              `window.labPick(imageOnly, multiple).then(files => {
                if (files.length) onChoose(files);
              }).catch(error => toast.error(error.message || 'Could not open file.'));`,
            )
            .replaceAll("`/api/images", "`${window.labServices}/api/images")
            .replaceAll('"/api/images"', 'window.labServices + "/api/images"')
            .replace("`, location.origin)", "`)");
        if (id === resolve("src/lib/auth-client.ts"))
          return code.replace(
            "createAuthClient({",
            'createAuthClient({baseURL:"https://editor.invalid",',
          );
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
