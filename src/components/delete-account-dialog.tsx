import { useState } from "react";
import { toast } from "sonner";

import { LoaderIcon, WarningIcon } from "@/lib/icons";

import { deleteAccountDrafts, draftsRevoked } from "../data/save-failure";
import { afterDeviceCleanup, deleteUser, hardReset } from "../lib/auth-client";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

const deletionUnconfirmed =
  "Couldn’t confirm account deletion. Try signing in again to check your account.";

/**
 * "Delete account" confirmation (ticket #224), opened from the
 * header More menu. Deletion is PERMANENT and IMMEDIATE: it cancels any active
 * subscription, erases the outline (the per-user Durable Object), removes the
 * account, and signs out. We confirm by re-entering the password — the same
 * proof-of-ownership Better Auth's `deleteUser({ password })` requires.
 * Google-only users first set a password through the emailed reset flow.
 *
 * On success we hard-navigate to "/" via `hardReset` — the auth-boundary
 * teardown rule (a full navigation destroys every data-layer singleton and the
 * sync socket, so nothing from the deleted account lingers), which also lands
 * on the signed-out screen.
 */
export function DeleteAccountDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setPassword("");
    setBusy(false);
    setError(null);
  }

  function failed(message: string) {
    // Confirmed device cleanup has already unmounted this dialog.
    if (draftsRevoked()) toast.error(message, { duration: Infinity });
    else {
      setError(message);
      setBusy(false);
    }
  }

  async function onConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    // try/catch, not just the {error} result: an unexpected rejection (network
    // throw, a client-plugin bug) would otherwise strand busy=true forever —
    // and both Cancel and onOpenChange gate on busy, so the dialog would be
    // permanently unclosable.
    try {
      const result = await afterDeviceCleanup((headers) =>
        deleteUser({ password, fetchOptions: { headers } }),
      );
      if (!result) {
        setBusy(false);
        return;
      }
      const { error: err } = result;
      if (err) return failed(err.message ?? deletionUnconfirmed);
    } catch {
      return failed(deletionUnconfirmed);
    }
    // Deleted. Tear everything down and land signed out.
    deleteAccountDrafts();
    hardReset("/");
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return; // don't let a mid-delete close strand the flow
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <WarningIcon className="size-5 text-destructive" />
            Delete your account?
          </DialogTitle>
          <DialogDescription>
            This immediately deletes your account and entire outline and cancels
            any active subscription. You can’t undo this.
            <span className="mt-2 block">
              Automatic backups are deleted within 30 days.
            </span>
          </DialogDescription>
        </DialogHeader>

        <p className="text-sm text-muted-foreground">
          Want a copy of your outline? Choose Cancel, then go to{" "}
          <span className="font-medium text-foreground">
            Settings → Data → Export OPML
          </span>
          .
        </p>

        <form onSubmit={onConfirm} className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Signed up with Google and don’t have a password? Sign out and choose{" "}
            <strong>Forgot?</strong> beside Password to set one first.
          </p>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Enter your password to confirm</span>
            <Input
              type="password"
              autoComplete="current-password"
              placeholder="Password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          </label>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                reset();
                onOpenChange(false);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={busy || !password}
            >
              {busy && <LoaderIcon className="animate-spin" />}
              {busy ? "Deleting account…" : "Delete account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
