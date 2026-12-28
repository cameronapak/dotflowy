// Metro loads Vite's output. Check its exports against the TSX entry.
declare module "*/generated/editor" {
  export const installDemoBackend: typeof import("@/demo/backend").installDemoBackend;
  export const connect: typeof import("./panels").connect;
  export const mount: typeof import("./editor").mount;
  export const apply: typeof import("./editor").apply;
  export const openSettings: typeof import("./editor").openSettings;
  export const openQuickAdd: typeof import("./editor").openQuickAdd;
  export const openNode: typeof import("./editor").openNode;
}

declare module "*settings.tsx?lab" {
  export const DataSection: import("react").ComponentType;
  export const AppearanceSection: import("react").ComponentType;
  export const EditorSettings: import("react").ComponentType;
  export const PluginsSection: import("react").ComponentType;
}
