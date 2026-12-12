import { createRouter } from "@tanstack/react-router";

import { ErrorScreen } from "./components/error-screen";
import { EMBED_BASE, isEmbedBoot } from "./lib/embed";
import { routeTree } from "./routeTree.gen";

const embedRewrite = {
  input: ({ url }: { url: URL }) => {
    if (url.pathname === EMBED_BASE) url.pathname = "/";
    else if (url.pathname.startsWith(`${EMBED_BASE}/`))
      url.pathname = url.pathname.slice(EMBED_BASE.length);
    return url;
  },
  output: ({ url }: { url: URL }) => {
    url.pathname = EMBED_BASE + (url.pathname === "/" ? "" : url.pathname);
    return url;
  },
};

export function getRouter() {
  const router = createRouter({
    routeTree,
    // The ChatGPT frame (ADR 0101): every route, zoom link, and node link
    // stays under /embed, so navigation never leaves the framed page.
    // Start overwrites `basepath` when it hydrates, so this is a rewrite.
    rewrite: isEmbedBoot() ? embedRewrite : undefined,
    scrollRestoration: true,
    scrollToTopSelectors: [".outline-scroll"],
    defaultPreload: "intent",
    // A render error shows a humane screen and reports to Sentry (#227),
    // instead of a white page.
    defaultErrorComponent: ErrorScreen,
  });

  return router;
}
