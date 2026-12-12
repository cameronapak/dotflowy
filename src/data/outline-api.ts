import { isBrowser } from "../env";

// Fixed for this document's lifetime, including zooms to other outline routes.
export const embedded =
  isBrowser() && /^\/embed(?:\/|$)/.test(window.location.pathname);
export const outlineApi = embedded
  ? `/api/embed/${crypto.randomUUID()}`
  : "/api";
