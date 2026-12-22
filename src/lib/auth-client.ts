import { stripeClient } from "@better-auth/stripe/client";
import { createAuthClient } from "better-auth/react";
import { toast } from "sonner";

import { clearEditorRecovery } from "../data/editor-recovery";
import {
  isRecoverySession,
  offlineShell,
  recoveryBuild,
} from "../data/offline-shell";
import { draftsRevoked, offlineDraftAccount } from "../data/save-failure";

/**
 * Better Auth browser client. Same-origin: baseURL defaults to the current
 * origin and the default basePath (/api/auth) matches the Worker's route. The
 * app is a pure SPA, so this is only ever used in the browser.
 *
 * The bare `signOut` is deliberately NOT exported: a sign-out that skips the
 * hard navigation reintroduces the cross-account leak. Use signOutAndReload.
 *
 * The stripe plugin adds `subscription.*` — `.upgrade({ plan, annual })` for
 * hosted Checkout, `.list()` for the current plan, `.cancel()`/
 * `.billingPortal()` for self-serve — the surface #171's pricing UI consumes.
 */
const authClient = createAuthClient({
  plugins: [stripeClient({ subscription: true })],
  fetchOptions: {
    // Better Auth keeps the `fetch` it sees at creation. Look it up on each
    // call instead: the live demo swaps in its in-browser `/api` at boot
    // (src/demo/backend.ts), and a bundle may evaluate this module first.
    customFetchImpl: (input, init) =>
      offlineShell
        ? Promise.resolve(Response.error())
        : window.fetch(input, init),
  },
});

export const {
  signIn,
  signUp,
  useSession,
  getSession,
  requestPasswordReset,
  resetPassword,
  subscription,
  deleteUser,
} = authClient;

/** The one fetch-failed message every auth surface shows, so a copy edit
 *  can't leave one screen reading differently from the rest. */
export const NETWORK_ERROR_MESSAGE =
  "Network error. Check your connection and try again.";

/**
 * Connect the signed-in account to a Google identity (explicit account
 * linking — the ONLY linking path while local emails are unverified; see
 * worker/auth.ts). Fully navigation-based: the client redirects to Google,
 * and Better Auth's callback redirects back to the current URL — success
 * lands silently, failure lands with ?error=… which
 * <OAuthCallbackErrorToast> surfaces. The round trip is a full page load,
 * so no singleton teardown concerns (same user, same data).
 */
export function connectGoogle() {
  void authClient.linkSocial({
    provider: "google",
    callbackURL: window.location.href,
    errorCallbackURL: window.location.href,
    fetchOptions: {
      onError: () => {
        toast.error("Couldn’t start Google connect. Try again.");
      },
    },
  });
}

/**
 * Hard-navigate. The data layer (nodesCollection, the kv side-collections,
 * tree store, undo history) is a set of module singletons and the /api/sync
 * WebSocket authenticates only at upgrade, so an SPA-internal auth swap keeps
 * the previous account's outline in memory and its socket open — signing back
 * in leaks that outline into the new account (cross-account contamination). A
 * full navigation is the only honest teardown: it destroys every singleton and
 * the socket. `replace` (not `assign`) keeps the dead auth state out of
 * history. The default "/" target drops the previous account's /$nodeId URL —
 * right whenever the NEXT occupant is a different account (sign-out, the
 * account-switch guard in __root.tsx's AuthGate, sign-up); sign-in passes the
 * current URL instead so deep links and expiry re-auth keep their place. Every
 * auth boundary funnels through this.
 */
export function hardReset(target: string = "/") {
  window.location.replace(target);
}

/**
 * Sign out, then hard-reset (Better Auth's documented onSuccess pattern). On
 * failure (offline, 5xx) the session cookie may still be valid. Never imply
 * the user signed out just because local cleanup locked the editor.
 * The gift page keeps its fixed /redeem destination when switching accounts.
 */
export async function signOutAndReload(target: "/" | "/redeem" = "/") {
  function failed(status?: number) {
    toast.error(
      status === 412
        ? "Your account changed. Reload before signing out."
        : "Sign out failed. Check your connection and try again.",
      { duration: draftsRevoked() ? Infinity : undefined },
    );
  }
  try {
    await afterDeviceCleanup((headers) =>
      authClient.signOut({
        fetchOptions: {
          headers,
          onSuccess: () => hardReset(target),
          onError: ({ response }) => failed(response.status),
        },
      }),
    );
  } catch {
    // A network rejection need not provide an HTTP response to onError.
    failed();
  }
}

// Exclude fresh tabs until the cookie change has settled. A stale tab must
// not approve cleanup for the account that replaced its original session.
export async function afterDeviceCleanup<A>(
  request: (headers?: { "x-dotflowy-expected-account": string }) => Promise<A>,
) {
  if (!recoveryBuild) return request();
  const account = offlineDraftAccount();
  if (account === undefined) {
    // A public page such as /redeem has no editor watcher. It cannot
    // authorize skipping review for an enrolled account in another tab.
    if (!import.meta.env.DOTFLOWY_OFFLINE_SHELL) return request();
    const session = await getSession().catch(() => null);
    if (session?.data && !isRecoverySession(session.data))
      return request({ "x-dotflowy-expected-account": session.data.user.id });
  }
  if (!account || !navigator.locks) {
    toast.error("Open your outline and reload before signing out.");
    return;
  }
  return navigator.locks.request(`dotflowy-recovery:${account}`, async () => {
    const session = await getSession().catch(() => null);
    if (
      session?.data?.user.id !== account ||
      offlineDraftAccount() !== account
    ) {
      toast.error("Couldn’t verify your account. Reload before signing out.");
      return;
    }
    // Cleanup removes the watcher. Bind the final request to the identity
    // reviewed above, even if another tab changed the cookie in the meantime.
    if (await clearEditorRecovery())
      return request({ "x-dotflowy-expected-account": account });
  });
}
