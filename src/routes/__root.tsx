// Sentry init must run before any app code (#227). SPA mode has no client entry
// file, so the root route module is the earliest reliable place. Keep first.
import "../instrument.client";
// Before anything can fetch: a `/demo` boot answers /api in the browser.
import "../demo/install";
import type { ReactNode } from "react";

import geistLatin from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import {
  ClientOnly,
  Outlet,
  createRootRoute,
  HeadContent,
  Scripts,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { CloudOffIcon } from "@/lib/icons";

import { AmpFeedback } from "../components/amp-feedback";
import { AppleShortcutDialog } from "../components/apple-shortcut-dialog";
import { AuthScreen } from "../components/auth-screen";
import { ChangelogDialog } from "../components/changelog-dialog";
import { ColorThemeSync } from "../components/color-theme";
import { DeleteConfirmDialog } from "../components/delete-confirm-dialog";
import { EmbedGate } from "../components/embed-gate";
import { FeedbackDialog } from "../components/feedback-dialog";
import { HistoryRestoreDialog } from "../components/history-restore";
import { InstallProvider } from "../components/install-app";
import { MembershipDialog } from "../components/membership-dialog";
import { MembershipWelcome } from "../components/membership-welcome";
import { MirrorPlaces } from "../components/mirror-places";
import { MoveDialog } from "../components/move-dialog";
import { NodeSwitcher } from "../components/node-switcher";
import { OAuthCallbackErrorToast } from "../components/oauth-callback-error";
import { OpmlImportDialog } from "../components/opml-import-dialog";
import { PluginEditorAppearance } from "../components/plugin-editor-appearance";
import { QuickAdd } from "../components/quick-add";
import { RecoveryDrafts } from "../components/recovery-drafts";
import { SettingsNavRegistrar } from "../components/settings-nav-registrar";
import { ShowCompletedProvider } from "../components/show-completed-provider";
import { Toaster } from "../components/sonner";
import { SpotlightController } from "../components/spotlight-mode";
import { TextSizeProvider } from "../components/text-size-provider";
import { ThemeProvider } from "../components/theme-provider";
import { TypefaceSync } from "../components/typeface";
import { Button } from "../components/ui/button";
import { UpdateAvailableToast } from "../components/update-available";
import { AdminAccessProvider } from "../data/admin-access";
import { nodesLoadError } from "../data/collection";
import { getEditorFeatures, loadEditorFeatures } from "../data/editor-features";
import { MembershipProvider } from "../data/membership";
import {
  isOfflineTrusted,
  isRecoverySession,
  offlineShell,
  offlineUser,
  pinRecoveryAccount,
  recoveryEnabled,
  setOfflineProfile,
  subscribeOfflineProfile,
} from "../data/offline-shell";
import { embedded, firstUserId, pinOutlineAccount } from "../data/outline-api";
import {
  reloadAfterPause,
  useDraftsReady,
  useDraftsRevoked,
  useOfflineStatus,
  useTabOnlyDraft,
} from "../data/save-failure";
import { useHasNodes, useSyncReady } from "../data/tree-store";
import { isDemoBoot } from "../demo/backend";
import { isBrowser } from "../env";
import { hardReset, useSession } from "../lib/auth-client";
import { FAVICON_DARK, FAVICON_LIGHT } from "../lib/favicon";
import "../styles.css";
import {
  COLOR_THEME_KEY,
  CUSTOM_THEME_KEY,
  LEGACY_THEME_KEY,
  THEME_KEY,
  TEXT_SIZE_KEY,
} from "../lib/storage-keys";
import { TagColorStyles } from "../plugins/tags/tag-color-menu";
import { THEME_COLORS } from "../themes.generated";

const WebMcp = lazy(() =>
  import("../components/webmcp").then(({ WebMcp }) => ({ default: WebMcp })),
);

// Runs before first paint so the page never flashes the wrong theme. Mirrors
// the resolution logic in theme-provider.tsx (same storage key).
const noFlashThemeScript = `
(function () {
  try {
    var key = '${THEME_KEY}';
    var legacy = '${LEGACY_THEME_KEY}';
    var t = localStorage.getItem(key);
    if (!t) {
      t = localStorage.getItem(legacy);
      if (t) {
        localStorage.setItem(key, t);
        localStorage.removeItem(legacy);
      }
    }
    t = t || 'system';
    var dark = t === 'dark' || (t === 'system' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) document.documentElement.classList.add('dark');
    var favicon = document.getElementById('dotflowy-favicon');
    if (favicon) favicon.href = dark ? '${FAVICON_DARK}' : '${FAVICON_LIGHT}';
    // Color theme: its classes, and the status bar color, which
    // must match before the stylesheet can be read. Mirrors color-theme.ts.
    var colors = ${JSON.stringify(THEME_COLORS)};
    var id = localStorage.getItem('${COLOR_THEME_KEY}');
    var c = id && Object.prototype.hasOwnProperty.call(colors, id) ? colors[id] : null;
    if (c) document.documentElement.classList.add('themed', 'theme-' + id);
    // A custom theme paints from this device's cache of its colors,
    // when the cache is for the saved value. Only #rrggbb values pass, the
    // same rule as customThemeCssFromTokens in custom-theme.ts.
    var custom = null;
    if (id && id.indexOf('custom:') === 0) {
      try {
        var cache = JSON.parse(localStorage.getItem('${CUSTOM_THEME_KEY}') || 'null');
        if (cache && cache.id === id && cache.light && cache.dark) custom = cache;
      } catch (e) {}
    }
    var hex = /^#[0-9a-f]{6}$/i;
    if (custom) {
      var block = function (t) {
        var out = '';
        for (var k in t)
          if (/^[a-z-]+$/.test(k) && hex.test(t[k])) out += '--' + k + ':' + t[k] + ';';
        return out;
      };
      var style = document.createElement('style');
      style.id = 'dotflowy-custom-theme';
      style.textContent = ':root.theme-custom.theme-custom{' + block(custom.light) +
        '}:root.theme-custom.theme-custom.dark{' + block(custom.dark) + '}';
      document.head.appendChild(style);
      document.documentElement.classList.add('themed', 'theme-custom');
    }
    var customBg = custom && custom[dark ? 'dark' : 'light'].background;
    var bg = custom && hex.test(customBg) ? customBg
      : c ? c.background[dark ? 1 : 0] : dark ? '#171717' : '#f9f9f9';
    document.documentElement.style.setProperty('--opening-background', bg);
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', bg);
  } catch (e) {}
})();
`;

// Runs before first paint so the outline never flashes the default reading size
// then resizes. Mirrors text-size-provider.tsx (same storage key + attribute).
const noFlashTextSizeScript = `
(function () {
  try {
    var s = localStorage.getItem('${TEXT_SIZE_KEY}');
    if (s === 'small' || s === 'large') {
      document.documentElement.setAttribute('data-text-size', s);
    }
  } catch (e) {}
})();
`;

const APP_URL = "https://app.dotflowy.com";
const APP_TITLE = "Dotflowy";
const APP_DESCRIPTION =
  "Room to think. Get everything out of your head, shape it when you're ready, and find it when it matters.";
const OG_IMAGE = `${APP_URL}/og.png`;
const IOS_STARTUP_IMAGE_SIZES = [
  [1125, 2436],
  [1170, 2532],
  [1179, 2556],
  [1206, 2622],
  [1242, 2688],
  [1260, 2736],
  [1284, 2778],
  [1290, 2796],
  [1320, 2868],
] as const;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1, viewport-fit=cover",
      },
      { title: APP_TITLE },
      { name: "description", content: APP_DESCRIPTION },
      { name: "application-name", content: APP_TITLE },
      // iOS add-to-home-screen: standalone launch + status-bar styling + label.
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: APP_TITLE },
      {
        name: "apple-mobile-web-app-status-bar-style",
        content: "default",
      },
      { name: "mobile-web-app-capable", content: "yes" },
      // Share cards (link unfurls).
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: APP_TITLE },
      { property: "og:url", content: APP_URL },
      { property: "og:title", content: APP_TITLE },
      { property: "og:description", content: APP_DESCRIPTION },
      { property: "og:image", content: OG_IMAGE },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: APP_TITLE },
      { name: "twitter:description", content: APP_DESCRIPTION },
      { name: "twitter:image", content: OG_IMAGE },
    ],
  }),
  component: RootComponent,
});

/** Routes that render for a VISITOR — outside the AuthGate (which would swap
 *  them for the login screen) and outside the editor chrome, whose dialogs
 *  assume a signed-in data layer. The password-reset landing page (its visitor
 *  has no session — revokeSessionsOnPasswordReset killed them) and the legal
 *  pages (public by definition, and linked from the signup screen where there
 *  is no session yet); a future signed-out landing is added HERE. */
const PUBLIC_ROUTES = new Set([
  "/reset-password",
  "/redeem",
  "/terms",
  "/privacy",
  "/mcp-consent",
]);

function RootComponent() {
  // Trailing-slash-tolerant: the router matches `/reset-password/` to the
  // route without normalizing location.pathname, so a naive equality would
  // render the reset page inside the gate and kill the emailed link.
  const isPublicRoute = useLocation({
    select: (l) => PUBLIC_ROUTES.has(l.pathname.replace(/\/+$/, "") || "/"),
  });
  return (
    <RootDocument>
      <ThemeProvider>
        {embedded ? (
          <EmbedGate opening={<Opening />}>
            <TextSizeProvider>
              <ShowCompletedProvider>
                <Outlet />
                <MoveDialog />
                <DeleteConfirmDialog />
                <MirrorPlaces />
                <TagColorStyles />
                <PluginEditorAppearance />
              </ShowCompletedProvider>
            </TextSizeProvider>
          </EmbedGate>
        ) : offlineShell ? (
          <ClientOnly fallback={<Opening />}>
            {offlineUser ? (
              <OfflineOutline userId={offlineUser} />
            ) : (
              <OfflineUnavailable />
            )}
          </ClientOnly>
        ) : isPublicRoute ? (
          // Bare Outlet: a public page leaves only via hardReset, so no
          // editor state can leak across.
          <Outlet />
        ) : (
          <TextSizeProvider>
            <InstallProvider>
              <AuthGate>
                <DailyLaunch />
                <ShowCompletedProvider>
                  <Outlet />
                  {isBrowser() &&
                    "modelContext" in document &&
                    window.top === window && (
                      <Suspense fallback={null}>
                        <WebMcp />
                      </Suspense>
                    )}
                  <NodeSwitcher />
                  <QuickAdd />
                  {/* Registers openSettings() so the node-limit toast's "Upgrade"
                    action can SPA-navigate to /settings from non-React code. */}
                  <SettingsNavRegistrar />
                  <MoveDialog />
                  <OpmlImportDialog />
                  <DeleteConfirmDialog />
                  <HistoryRestoreDialog />
                  <ChangelogDialog />
                  <AppleShortcutDialog />
                  <MirrorPlaces />
                  <TagColorStyles />
                  <ColorThemeSync />
                  <TypefaceSync />
                  <SpotlightController />
                  <PluginEditorAppearance />
                  {/* A distinct mechanism from the changelog: the
                    changelog says WHAT changed; this says THIS TAB is stale. */}
                  <UpdateAvailableToast />
                  {/* Inside the gate: surfaces a failed "Connect Google" round
                    trip (signed-in). Signed-out failures render inline in
                    AuthScreen via the same consume helper. */}
                  <OAuthCallbackErrorToast />
                </ShowCompletedProvider>
              </AuthGate>
            </InstallProvider>
          </TextSizeProvider>
        )}
        {/* Auth errors can still toast. Offline notices live inside the lock. */}
        {!offlineShell && <Toaster />}
      </ThemeProvider>
    </RootDocument>
  );
}

/**
 * Gate the whole app behind a Better Auth session. The shell is public so this
 * renders the login screen for signed-out visitors; only the editor (and the
 * data API it hits) require a session. The prerender and pending session show
 * the same public loading UI, without flashing sign-in or exposing user data.
 */

// Mount once inside the signed-in shell, not on each visit to Home. Keep
// Home usable if preferences are slow; any interaction wins over startup.
function DailyLaunch() {
  const router = useRouter();
  useEffect(() => {
    const entry = performance.getEntriesByType("navigation")[0];
    if (
      !entry ||
      !("type" in entry) ||
      entry.type !== "navigate" ||
      entry.name !== `${location.origin}/` ||
      router.history.location.href !== "/" ||
      ("wasDiscarded" in document && document.wasDiscarded)
    )
      return;

    const controller = new AbortController();
    const cancel = () => controller.abort();
    const unsubscribe = router.history.subscribe(cancel);
    controller.signal.addEventListener("abort", unsubscribe);
    for (const event of [
      "pointerdown",
      "keydown",
      "beforeinput",
      "wheel",
      "pagehide",
      "visibilitychange",
    ]) {
      window.addEventListener(event, cancel, {
        capture: true,
        signal: controller.signal,
      });
    }
    void loadEditorFeatures().then(() => {
      if (controller.signal.aborted) return;
      cancel();
      const { daily, startOnToday } = getEditorFeatures();
      if (daily && startOnToday)
        void router.navigate({ to: "/today", replace: true });
    }, cancel);
    return cancel;
  }, [router]);
  return null;
}

const unavailableCopy = {
  // Offline access ended in this document: session expiry, an account
  // mismatch or opt-out in another tab. The queue resumes after an online,
  // signed-in reload. Restoring trust is the only way back to tab-only text.
  locked: {
    title: "Reload to sync your edits",
    body: "Edits saved on this device sync when you’re online and signed in to the same account.",
  },
  tabOnly: {
    title: "Keep this tab open",
    body: "Some text is only in this tab. To copy it, sign in to the same account in another tab and turn on “Available offline” in Settings → Account, then return here.",
  },
  // Another tab confirmed sign-out or deletion and retired this generation.
  revoked: {
    title: "This tab can’t save changes",
    body: "You may still be signed in. Reload to check your account.",
  },
  unavailable: {
    title: "Outline unavailable offline",
    body: "Reconnect to the internet, then reload to open your outline.",
  },
};

function OfflineUnavailable({
  reason = "unavailable",
}: {
  reason?: "locked" | "revoked" | "unavailable";
}) {
  const tabOnly = useTabOnlyDraft() && reason === "locked";
  const { title, body } = unavailableCopy[tabOnly ? "tabOnly" : reason];
  // Replacing the editor drops focus. Move it to the heading, not Reload,
  // unless something else (such as Review) already holds it.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body)
      heading.current?.focus();
  }, []);
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-3 p-6 text-center">
      <CloudOffIcon aria-hidden className="size-6 text-muted-foreground" />
      <h1
        ref={heading}
        tabIndex={-1}
        className="text-lg font-semibold outline-none"
      >
        {title}
      </h1>
      <p className="max-w-md" role="status">
        {body}
      </p>
      {!tabOnly && (
        <Button className="pointer-coarse:min-h-11" onClick={reloadAfterPause}>
          Reload
        </Button>
      )}
    </main>
  );
}

function OfflineOutline({ userId }: { userId: string }) {
  // Unmount the editor and Review, not the document that may hold the only
  // copy of a draft. Only the original account can restore this profile.
  const trusted = useSyncExternalStore(
    subscribeOfflineProfile,
    () => isOfflineTrusted(userId),
    () => false,
  );
  const revoked = useDraftsRevoked();
  const draftsReady = useDraftsReady();
  const hasNodes = useHasNodes();
  const ready = useSyncReady();
  // Confirmed cleanup permanently retires this generation, even on re-trust.
  if (revoked) return <OfflineUnavailable reason="revoked" />;
  // Keep the toast host: Reload can still warn about a tab-only draft.
  if (!trusted)
    return (
      <>
        <OfflineUnavailable reason="locked" />
        <Toaster />
      </>
    );
  if (!ready) return <Opening />;
  if (nodesLoadError()) return <OfflineUnavailable />;
  // A peer can delete the last bullet while its text still needs Review.
  // Keep the editor unmounted so it can't seed an empty offline copy.
  return (
    <TextSizeProvider>
      <ShowCompletedProvider>
        <RecoveryDrafts userId={userId} />
        {!hasNodes ? (
          <OfflineUnavailable />
        ) : draftsReady ? (
          <OfflineEditor />
        ) : (
          <Opening />
        )}
        <Toaster />
      </ShowCompletedProvider>
    </TextSizeProvider>
  );
}

function OfflineEditor() {
  // iOS can report a network even after the navigation failed. Give the
  // worker one short chance to place the notice before painting the rows.
  // A slow check must never block local editing or hide an open editor.
  const checking = useOfflineStatus() === "checking";
  const [opening, setOpening] = useState(checking);
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(false), 150);
    return () => clearTimeout(timer);
  }, [opening]);
  if (opening && !checking) setOpening(false);
  if (opening) return <Opening />;
  return (
    <>
      <Outlet />
      <MoveDialog />
      <MirrorPlaces />
      <SpotlightController />
    </>
  );
}

function RevokedEditor({ userId }: { userId: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Cleanup holds this lock through the auth response. A reload before
    // then could reopen under the outgoing cookie without a draft watcher.
    const done = () => setReady(true);
    if (!navigator.locks) return done();
    void navigator.locks
      .request(`dotflowy-recovery:${userId}`, { mode: "shared" }, done)
      .catch(done);
  }, [userId]);
  if (!ready) return <Opening />;
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-3 p-6 text-center">
      <h1 className="text-lg font-semibold">This tab can’t save changes</h1>
      <p role="status">
        You may still be signed in. Reload to check your account.
      </p>
      <Button onClick={() => window.location.reload()}>Reload</Button>
    </main>
  );
}

function Opening() {
  return (
    <div id="dotflowy-opening" role="status" aria-label="Opening Dotflowy">
      <svg
        aria-hidden="true"
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <circle cx="12" cy="12" r="9" opacity=".2" />
        <path d="M12 3a9 9 0 0 1 9 9" strokeLinecap="round" />
      </svg>
    </div>
  );
}

function AuthGate({ children }: Readonly<{ children: ReactNode }>) {
  const { data: session, isPending, error } = useSession();
  const revoked = useDraftsRevoked();
  const ready = useDraftsReady();
  const userId = session?.user.id;
  const recovery = !!session && isRecoverySession(session);
  useLayoutEffect(() => {
    if (isPending || isDemoBoot()) return;
    // The network can drop between loading the page and checking the cookie.
    // No session opens here, but a transport failure must not revoke trust.
    if (!userId && error && (!error.status || error.status >= 500)) return;
    if (!userId || !recovery || !isOfflineTrusted(userId)) setOfflineProfile();
    if (!userId) return;
    if (firstUserId === null) {
      pinOutlineAccount(userId);
      if (recovery) pinRecoveryAccount(userId);
    } else if (firstUserId !== userId) hardReset();
  }, [userId, isPending, recovery, error]);
  if (isPending) return <Opening />;
  if (!session) return <AuthScreen />;
  // Identity guard: the per-call-site reloads (signOutAndReload, AuthScreen)
  // only fire in the tab where the auth action happened. If the account is
  // switched in ANOTHER tab, this tab's session store revalidates to the new
  // user while its singletons and /api/sync socket still belong to the old one
  // — truthiness alone would keep the gate open and route writes to the wrong
  // account. A different id here always means stale in-memory state: reload.
  if (firstUserId !== null && session.user.id !== firstUserId) return null;
  // An outgoing cookie can still authenticate while a peer holds the cleanup
  // lock. Mount the watcher first, before exposing any editor or account UI.
  // Even an online-only editor needs the pinned account on its first socket.
  const demo = isDemoBoot();
  const waiting =
    !demo &&
    !ready &&
    (import.meta.env.DOTFLOWY_OFFLINE_SHELL || recoveryEnabled(userId));
  return (
    <>
      <AmpFeedback userId={session.user.id} />
      {!revoked && !demo && <RecoveryDrafts userId={session.user.id} />}
      {revoked ? (
        <RevokedEditor userId={session.user.id} />
      ) : waiting ? (
        <Opening />
      ) : (
        <MembershipProvider>
          <AdminAccessProvider>
            <MembershipWelcome />
            {children}
            <MembershipDialog />
            <FeedbackDialog />
          </AdminAccessProvider>
        </MembershipProvider>
      )}
    </>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className="[scrollbar-gutter:stable]">
      <head>
        <link
          rel="preload"
          href={geistLatin}
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        {/* SVG tab icon — theme-swapped in place by noFlashThemeScript. */}
        <link
          rel="icon"
          type="image/svg+xml"
          href={FAVICON_LIGHT}
          id="dotflowy-favicon"
        />
        {/* PNG + .ico fallbacks for browsers/tools that don't take the SVG. */}
        <link
          rel="icon"
          type="image/png"
          sizes="32x32"
          href="/favicon-32.png"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="16x16"
          href="/favicon-16.png"
        />
        <link rel="shortcut icon" href="/favicon.ico" />
        {/* iOS home screen (ignores the manifest + SVG icons). */}
        <link
          rel="apple-touch-icon"
          sizes="180x180"
          href="/apple-touch-icon.png"
        />
        {/* iOS shows these before the web view can paint. Match the 3× portrait
            width without device-height (unreliable in iOS 27 WebKit). */}
        {IOS_STARTUP_IMAGE_SIZES.map(([width, height]) => (
          <link
            key={width}
            rel="apple-touch-startup-image"
            href={`/ios-startup/${width}x${height}.png`}
            media={`(device-width: ${width / 3}px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)`}
          />
        ))}
        {/* PWA manifest + browser-UI theme color. One unscoped tag: the
            no-flash script sets it for the Mode and color theme, and
            color-theme.ts keeps it current. */}
        <link rel="manifest" href="/manifest.webmanifest" />
        <meta name="theme-color" content="#ffffff" />
        <script dangerouslySetInnerHTML={{ __html: noFlashThemeScript }} />
        <script dangerouslySetInnerHTML={{ __html: noFlashTextSizeScript }} />
        <style>{`
          #dotflowy-opening {
            position: fixed;
            inset: 0;
            display: grid;
            place-content: center;
            background: var(--background, var(--opening-background, #f9f9f9));
            color: var(--foreground, #454545);
          }
          .dark #dotflowy-opening { color: var(--foreground, #d4d4d4); }
          @media (prefers-reduced-motion: no-preference) {
            #dotflowy-opening svg { animation: dotflowy-opening-spin .8s linear infinite; }
            @keyframes dotflowy-opening-spin { to { transform: rotate(1turn); } }
          }
        `}</style>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
