import { isBrowser } from "../env";

// Fixed for this document's lifetime, including zooms to other outline routes.
export const embedded =
  isBrowser() && /^\/embed(?:\/|$)/.test(window.location.pathname);
export const outlineApi = embedded
  ? `/api/embed/${crypto.randomUUID()}`
  : "/api";

// Keep the original account across gate remounts and session expiry. An upload
// from an old tab must never follow a cookie switch into another user's storage.
export let firstUserId: string | null = null;
export function pinOutlineAccount(id: string) {
  firstUserId ??= id;
}
