import { isBrowser, isInstalledApp } from "../env";
import { firstUserId } from "./outline-api";

export const recoveryBuild =
  import.meta.env?.DEV || import.meta.env?.DOTFLOWY_OFFLINE_SHELL === true;

let onlineOnly = false;

function supportsOfflineProfile() {
  return (
    import.meta.env.DOTFLOWY_OFFLINE_SHELL === true &&
    isBrowser() &&
    window.top === window &&
    window.isSecureContext &&
    !onlineOnly &&
    !!globalThis.indexedDB &&
    !!navigator.locks
  );
}

export function isRecoverySession(session: {
  user: { id: string };
  recovery?: boolean;
}) {
  return (
    supportsOfflineProfile() && !!session.user.id && session.recovery === true
  );
}

// AuthGate pins the verified session before the draft watcher starts. An
// offline launch can use the trusted copy but never authorizes delivery.
let enrolled: string | undefined;
export function pinRecoveryAccount(userId: string) {
  enrolled = userId;
}

export function expectedOutlineAccount() {
  return (
    enrolled ??
    (import.meta.env?.DOTFLOWY_OFFLINE_SHELL
      ? (firstUserId ?? undefined)
      : undefined)
  );
}

export function recoveryEnabled(userId?: string) {
  if (onlineOnly) return false;
  if (
    import.meta.env.DEV &&
    ["localhost", "127.0.0.1"].includes(location.hostname)
  )
    return localStorage.getItem("dotflowy:local-text") === "on";
  const account = offlineUser ?? enrolled;
  return !!account && (!userId || account === userId);
}

const profileKey = "dotflowy:trusted-offline-account";
// A profile preference, not an account identifier. Sign-out and expired
// sessions revoke access without undoing a choice made in Settings.
const optOutKey = "dotflowy:offline-disabled";

export function shouldPrepareOffline() {
  try {
    return (
      supportsOfflineProfile() &&
      isInstalledApp() &&
      !!navigator.serviceWorker &&
      !localStorage.getItem(profileKey) &&
      !localStorage.getItem(optOutKey)
    );
  } catch {
    return false;
  }
}

// A policy denial on a fresh profile needn't disable online editing. A
// failed open alone is never evidence that there are no edits to deliver.
export async function fallBackIfEmpty(userId: string, current: () => boolean) {
  if (offlineShell || enrolled !== userId) return false;
  try {
    const databases = await indexedDB.databases();
    if (
      !current() ||
      databases.some(({ name }) => name === "dotflowy-local-text") ||
      localStorage.getItem(profileKey) ||
      Object.keys(localStorage).some((key) => key.startsWith("dotflowy:draft"))
    )
      return false;
    onlineOnly = true;
    return true;
  } catch {
    return false;
  }
}

// The marker can revoke access across tabs, but cannot identify the person
// at the keyboard. Only an authenticated account can grant new trust.
export function setOfflineProfile(userId?: string, optOut = false) {
  if (import.meta.env.DOTFLOWY_OFFLINE_SHELL !== true) return false;
  try {
    if (userId) {
      if (enrolled !== userId) return false;
      localStorage.setItem(profileKey, userId);
      localStorage.removeItem(optOutKey);
    } else {
      localStorage.removeItem(profileKey);
      if (optOut) localStorage.setItem(optOutKey, "1");
    }
    window.dispatchEvent(new Event(profileKey));
    return true;
  } catch {
    // A blocked storage read also prevents opening a local profile.
    return false;
  }
}

export let preparingOffline = false;
export function setPreparingOffline(preparing: boolean) {
  preparingOffline = preparing;
  window.dispatchEvent(new Event(profileKey));
}

export function subscribeOfflineProfile(check: () => void) {
  window.addEventListener(profileKey, check);
  window.addEventListener("storage", check);
  window.addEventListener("pageshow", check);
  return () => {
    window.removeEventListener(profileKey, check);
    window.removeEventListener("storage", check);
    window.removeEventListener("pageshow", check);
  };
}

function trustedProfile() {
  try {
    if (supportsOfflineProfile())
      return localStorage.getItem(profileKey) || undefined;
  } catch {
    // A blocked storage read must not open an offline outline.
    return undefined;
  }
}

export function isOfflineTrusted(userId: string) {
  return trustedProfile() === userId;
}

// The fallback document cannot authenticate, even if the network returns.
// A revoked profile must stop here rather than opening the sign-in form.
export const offlineShell =
  import.meta.env?.DOTFLOWY_OFFLINE_SHELL === true &&
  isBrowser() &&
  !!document.head.querySelector('meta[name="dotflowy-offline-shell"]');
export const offlineUser = offlineShell ? trustedProfile() : undefined;

// Registration resolves before the browser knows whether the complete build
// could be installed.
export async function prepareOfflineShell(): Promise<void> {
  if (import.meta.env.DOTFLOWY_OFFLINE_SHELL !== true) return;
  const registration = await navigator.serviceWorker.register(
    "/offline-worker.js",
    {
      updateViaCache: "none",
    },
  );
  const worker = registration.installing;
  if (worker) {
    await new Promise<void>((resolve, reject) => {
      const check = () => {
        if (worker.state === "installing") return;
        worker.removeEventListener("statechange", check);
        if (worker.state === "redundant")
          reject(new Error("Offline shell installation failed"));
        else resolve();
      };
      worker.addEventListener("statechange", check);
      check();
    });
  }
  await navigator.serviceWorker.ready;
}
