import { build } from "esbuild";

// Keep the registry, token renderers and paste transforms. Leave out the
// authenticated tree, popovers, navigation and post-paste network effects.
const local = new Map([
  [
    "./index",
    `import code from "../../../src/plugins/code";
    import links from "../../../src/plugins/links";
    import tags from "../../../src/plugins/tags";
    import emphasis from "../../../src/plugins/emphasis";
    import highlight from "../../../src/plugins/highlight";
    import spoiler from "../../../src/plugins/spoiler";
    import quote from "../../../src/plugins/quote";
    export const plugins = [code, links, tags, emphasis, highlight, spoiler, quote], editorFeaturePlugins = new Map();`,
  ],
  [
    "../data/attachment-references",
    `export const splitAttachments = text => ({ text, attachments: "" });`,
  ],
  [
    "../data/editor-features",
    `export const subscribeEditorFeatures = () => {}, getEditorFeatures = () => ({ready: true, embeds: false}), useEditorFeatures = undefined;`,
  ],
  ["../../data/editor-features", `export * from "../data/editor-features";`],
  ["../../data/tree-store", `export const getTreeIndex = () => null;`],
  ["../../data/node-links", `export const nodeLinkTargetFromUrl = () => null;`],
  ["../../data/tree", `export const isNodeLocked = undefined;`],
  [
    "../../components/open-url",
    `export const openUrlInFocusedTab = undefined;`,
  ],
  [
    "../../components/selection-format",
    `export const readFormatTarget = undefined;`,
  ],
  [
    "../../components/query-filter-nav",
    `export const toggleTagFilter = undefined;`,
  ],
  ["./node-paste-choice", `export const offerNodePasteChoice = undefined;`],
  [
    "./unfurl",
    `export const refreshNodeLinks = undefined, unfurlNodeLinks = undefined;`,
  ],
  [
    "./link-edit-popover",
    `export const openLinkActions = undefined, openLinkCreatePopover = undefined, openLinkEditPopover = undefined;`,
  ],
  ["./tag-color-menu", `export const TagColorMenu = undefined;`],
  [
    "./highlight-color-menu",
    `export const openHighlightColorMenu = undefined;`,
  ],
  [
    "@/plugins/kit",
    `export { badgeVariants } from "../../../src/components/ui/badge-variants"; export const Badge = undefined;`,
  ],
  ["../data/core-filter-operators", `export const CORE_FILTER_OPERATORS = [];`],
  [
    "../data/filter-query",
    `export const buildFilterOperatorMap = () => new Map(), collectOperatorKeyInfos = () => [], buildQueryFilter = undefined, updateQueryFilter = undefined;`,
  ],
  [
    "../data/tree-store",
    `export const getTreeIndex = undefined, getTreeFieldChangesSince = undefined, subscribeTree = undefined;`,
  ],
  ["../data/view-state", `export const getViewRootId = undefined;`],
  ["../data/flags", `export const isMirrorsEnabled = undefined;`],
  ["../data/date-links", `export const localDateKey = undefined;`],
  [
    "./plugin-widget",
    `export const WIDGET_TAG = "dotflowy-widget", registerWidget = undefined;`,
  ],
  ["../components/plugin-widget", `export * from "./plugin-widget";`],
  [
    "@/lib/icons",
    `export const BoldIcon = null, ItalicIcon = null, StrikethroughIcon = null, UnderlineIcon = null, HighlighterIcon = null, LinkIcon = null, SpoilerIcon = null, TagIcon = null, TextQuoteIcon = null;`,
  ],
]);

await build({
  absWorkingDir: import.meta.dir,
  entryPoints: ["index.ts"],
  outfile: "../build/site/reference.js",
  platform: "browser",
  format: "esm",
  bundle: true,
  minify: true,
  plugins: [
    {
      name: "one-node",
      setup(builder) {
        // The production renderer loads a Google favicon for each labeled
        // link. Keep pasted hosts private in this offline comparison.
        builder.onLoad(
          { filter: /\/plugins\/links\/render\.ts$/ },
          async ({ path }) => {
            const source = await Bun.file(path).text();
            const contents = source.replace(
              "plain || !href ? null : linkHost(url)",
              "null",
            );
            if (contents === source)
              throw new Error("Check offline link rendering");
            return { contents, loader: "ts" };
          },
        );
        builder.onResolve({ filter: /.*/ }, ({ path }) => {
          if (local.has(path)) return { path, namespace: "local" };
        });
        builder.onLoad({ filter: /.*/, namespace: "local" }, ({ path }) => ({
          contents: local.get(path),
          resolveDir: import.meta.dir,
        }));
      },
    },
  ],
});
