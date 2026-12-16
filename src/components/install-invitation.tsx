import { useEffect, useState, useSyncExternalStore } from "react";

import { isValidDateKey, localDateKey } from "../data/date-links";
import { getHistoryState, subscribeHistory } from "../data/history";
import { useCoarsePointer } from "../hooks/use-coarse-pointer";
import { useSession } from "../lib/auth-client";
import { useSession as useFocusSession } from "../plugins/focus/store";
import {
  hasSeenInstallInvitation,
  installPlatform,
  markInstallInvitationSeen,
  useInstallApp,
} from "./install-app";
import { Button } from "./ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./ui/card";

// Count only visible outline days and local undoable edits, never sync traffic.
// Keep progress separate for people sharing a browser, but invite only once here.
function eligible(userId: string, canUndo: boolean) {
  const key = `dotflowy:install-visits:${userId}`;
  try {
    const previous = localStorage.getItem(key) ?? "";
    const days = new Set(previous.split(",").filter(isValidDateKey));
    if (days.size < 3) days.add(localDateKey());
    const edited = previous.startsWith("edit,") || canUndo;
    const next = (edited ? "edit," : "") + [...days].join(",");
    if (next !== previous) localStorage.setItem(key, next);
    return edited && days.size >= 3;
  } catch {
    return false;
  }
}

export function InstallInvitation() {
  const install = useInstallApp();
  const userId = useSession().data?.user.id;
  const focusing = useFocusSession() !== null;
  const canUndo = useSyncExternalStore(
    subscribeHistory,
    () => getHistoryState().canUndo,
    () => false,
  );
  const touch = useCoarsePointer();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (
      !install ||
      !userId ||
      userId === "demo" ||
      visible ||
      hasSeenInstallInvitation()
    )
      return;
    let timer: number | undefined;
    let ready = false;
    function visit() {
      if (userId && !document.hidden) ready = eligible(userId, canUndo);
      schedule();
    }
    function schedule() {
      window.clearTimeout(timer);
      if (!ready || document.hidden || focusing) return;
      timer = window.setTimeout(() => {
        if (
          !document.hasFocus() ||
          document.hidden ||
          hasSeenInstallInvitation()
        )
          return;
        if (
          document.querySelector(
            '[role="dialog"], [role="menu"], [aria-modal="true"], [data-sonner-toast]',
          )
        )
          return;
        if (
          touch &&
          document.activeElement instanceof HTMLElement &&
          document.activeElement.isContentEditable
        )
          return;
        if (markInstallInvitationSeen()) setVisible(true);
      }, 6000);
    }
    visit();
    window.addEventListener("focus", visit);
    document.addEventListener("visibilitychange", visit);
    document.addEventListener("focusout", schedule);
    document.addEventListener("input", schedule, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", visit);
      document.removeEventListener("visibilitychange", visit);
      document.removeEventListener("focusout", schedule);
      document.removeEventListener("input", schedule, true);
    };
  }, [install, userId, canUndo, focusing, touch, visible]);

  useEffect(() => {
    if (!visible) return;
    const hide = () => setVisible(false);
    function onFocus(event: FocusEvent) {
      if (
        touch &&
        event.target instanceof HTMLElement &&
        event.target.isContentEditable
      )
        hide();
    }
    document.addEventListener("input", hide, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("input", hide, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [visible, touch]);

  if (!visible || !install || focusing) return null;
  const platform = installPlatform();
  const mobile = platform === "ios" || platform === "android";
  return (
    <Card
      role="region"
      aria-label="Install Dotflowy"
      appearance="floating"
      className="fixed right-4 bottom-[calc(6rem+env(safe-area-inset-bottom))] left-4 z-30 mx-auto max-w-sm md:inset-s-auto md:inset-e-6 md:bottom-6 md:w-88"
    >
      <CardHeader className="grid-cols-[auto_1fr] gap-x-3">
        <img
          src="/apple-touch-icon.png"
          alt=""
          className="row-span-2 size-10 rounded-lg"
        />
        <CardTitle>
          {mobile
            ? "Give Dotflowy a spot on your Home Screen."
            : "Keep Dotflowy one click away."}
        </CardTitle>
        <CardDescription>
          {mobile
            ? "Get back to your outline with a single tap."
            : "Open your outline in its own window, right from your desktop."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="ghost"
          className="pointer-coarse:min-h-11"
          onClick={() => setVisible(false)}
        >
          Not now
        </Button>
        <Button
          className="pointer-coarse:min-h-11"
          onClick={() => {
            setVisible(false);
            (install.prompt ?? install.open)();
          }}
        >
          {mobile ? "Add to Home Screen" : "Install Dotflowy"}
        </Button>
      </CardContent>
    </Card>
  );
}
