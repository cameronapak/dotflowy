import type { Node } from "./schema";

import { offlineShell, recoveryEnabled } from "./offline-shell";
import { embedded } from "./outline-api";
import { liveWriteAccount } from "./save-failure";

// The authenticated editor pins its session user in the recovery watcher.
// A trusted offline profile, an embed or a local flag alone isn't a session.
export function versionHistoryAccount() {
  try {
    if (
      !embedded &&
      !offlineShell &&
      window.top === window &&
      navigator.onLine &&
      recoveryEnabled()
    ) {
      const account = liveWriteAccount();
      if (account) return account;
    }
  } catch {
    // Storage can be blocked or revoked while a menu is open.
    return undefined;
  }
}

export function hasVersionHistory(node: Node | undefined) {
  return (
    !!node &&
    node.mirrorOf === null &&
    node.kind === null &&
    !node.isTask &&
    !node.completed &&
    !node.text.includes("||")
  );
}
