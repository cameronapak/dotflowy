import { createElement, type ComponentProps, type ComponentType } from "react";

// A native shell draws some surfaces itself. Web components publish what a
// surface means (its state and the actions available) as a named model; the
// shell supplies a component per name that draws it. Browsers have no host, so
// every NativeView renders nothing there.
//
// HOST TIMING. The shell installs its host after every module in src/ has been
// evaluated and before React mounts. Read the host only while rendering, in an
// effect or in an event handler. Never read it at module level:
// `const native = hasNativeHost()` outside a function is false on iOS too.

/** A rectangle in the web page's viewport, measured in CSS pixels. */
export type NativeRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Name to model. The file that renders a NativeView adds its own entry:
 *
 *     declare module "@/host/native" {
 *       interface NativeViews {
 *         backlinks: { referrers: Node[]; onClose: () => void };
 *       }
 *     }
 */
export interface NativeViews {}

export type NativeViewComponents = {
  [K in keyof NativeViews]: ComponentType<NativeViews[K]>;
};

export type NativeHost = {
  views: NativeViewComponents;
  /** Where links to bullets point. The shell's page has no useful origin. */
  origin: string;
  /** Opens an external URL in the platform's browser. */
  openUrl: (url: string) => Promise<void>;
  /** The live `?q=` string. The shell routes in memory, not in the page URL. */
  search: () => string;
  saveFile: (file: { href: string; name?: string }) => Promise<void>;
  /** Resolves to an empty list when the person cancels. */
  pickFiles: (imageOnly: boolean, multiple: boolean) => Promise<File[]>;
  confirmDelete: (name: string) => Promise<boolean>;
  /** An <img> that loads private attachments without the web cache. */
  Image: ComponentType<ComponentProps<"img">>;
};

let host: NativeHost | null = null;

/** Called once by the shell, before it mounts React. There is no subscription:
 *  installing a host later does not re-render anything. */
export function installNativeHost(next: NativeHost) {
  host = next;
}

/** For behavior that must differ under a native shell. See HOST TIMING. */
export function hasNativeHost() {
  return host !== null;
}

/** The shell's services, or null in a browser. See HOST TIMING. */
export function nativeHost() {
  return host;
}

export function appOrigin() {
  return host?.origin ?? window.location.origin;
}

export function routeSearch() {
  return host?.search() ?? window.location.search;
}

/** Publishes `model` to the shell's view called `name`. Renders nothing in a
 *  browser. Use this component, not a hook: a hook call in the middle of a
 *  component can stop React Compiler from caching that component's output. */
export function NativeView<K extends keyof NativeViews>({
  name,
  model,
}: {
  name: K;
  model: NativeViews[K];
}) {
  const View: ComponentType<NativeViews[K]> | undefined = host?.views[name];
  return View ? createElement(View, model) : null;
}
