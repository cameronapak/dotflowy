import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { isBrowser } from "../env";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

type InstallPrompt = Event & {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
};

const InstallContext = createContext<null | {
  open: () => void;
  prompt?: () => void;
}>(null);

export function useInstallApp() {
  return useContext(InstallContext);
}

const invitationKey = "dotflowy:install-invitation-seen";

export function markInstallInvitationSeen() {
  try {
    localStorage.setItem(invitationKey, "1");
    return true;
  } catch {
    // If the browser can't remember dismissal, don't invite.
    return false;
  }
}

export function hasSeenInstallInvitation() {
  try {
    return localStorage.getItem(invitationKey) !== null;
  } catch {
    return true;
  }
}

export function InstallProvider({ children }: { children: ReactNode }) {
  const [available, setAvailable] = useState(
    () =>
      isBrowser() &&
      window.top === window &&
      !window.matchMedia(
        "(display-mode: standalone), (display-mode: window-controls-overlay)",
      ).matches &&
      !("standalone" in navigator && navigator.standalone),
  );
  const [open, setOpen] = useState(
    () =>
      available && location.pathname === "/" && location.hash === "#install",
  );
  const [deferred, setDeferred] = useState<InstallPrompt>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (window.top === window && (!available || open))
      markInstallInvitationSeen();
  }, [available, open]);

  useEffect(() => {
    if (!available) return;
    // Keep the URL people save from Safari free of the one-time handoff.
    if (location.pathname === "/" && location.hash === "#install") {
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
    }
    function capture(event: Event) {
      event.preventDefault();
      // SAFETY: Chromium supplies prompt() on beforeinstallprompt events.
      setDeferred(event as InstallPrompt);
    }
    function installed() {
      setAvailable(false);
      setDeferred(undefined);
      setOpen(false);
    }
    window.addEventListener("beforeinstallprompt", capture);
    window.addEventListener("appinstalled", installed);
    return () => {
      window.removeEventListener("beforeinstallprompt", capture);
      window.removeEventListener("appinstalled", installed);
    };
  }, [available]);

  const browser: Navigator & { install?: () => Promise<object> } = navigator;
  async function prompt() {
    if (busy) return;
    markInstallInvitationSeen();
    setBusy(true);
    try {
      if (browser.install) {
        await browser.install();
      } else if (deferred) {
        setDeferred(undefined);
        if ((await deferred.prompt()).outcome === "dismissed") return;
      }
      setAvailable(false);
      setOpen(false);
    } catch (error) {
      // Abort also covers browser policy. Leave manual steps within reach.
      if (error instanceof Error && error.name === "AbortError") return;
      setFailed(true);
      setOpen(true);
    } finally {
      setBusy(false);
    }
  }

  const canPrompt = !failed && (browser.install || deferred);
  return (
    <InstallContext.Provider
      value={
        available
          ? {
              open: () => setOpen(true),
              prompt: canPrompt ? prompt : undefined,
            }
          : null
      }
    >
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          appearance="padded"
          className="max-h-[90dvh] overflow-y-auto"
        >
          <DialogHeader>
            <img
              src="/apple-touch-icon.png"
              alt=""
              className="mb-2 size-12 rounded-xl"
            />
            <DialogTitle>Install Dotflowy</DialogTitle>
            <DialogDescription>
              Open your outline in its own window, without a browser tab.
            </DialogDescription>
          </DialogHeader>
          {canPrompt && (
            <Button size="lg" disabled={busy} onClick={prompt}>
              Install Dotflowy
            </Button>
          )}
          <InstallSteps />
        </DialogContent>
      </Dialog>
    </InstallContext.Provider>
  );
}

export function installPlatform() {
  const ua = navigator.userAgent;
  const mac = /Macintosh/.test(ua);
  if (/iPhone|iPad|iPod/.test(ua) || (mac && navigator.maxTouchPoints > 1))
    return "ios";
  if (/Android/.test(ua)) return "android";
  if (mac && /Safari/.test(ua) && !/Chrome/.test(ua)) return "safari";
  return "desktop";
}

function InstallSteps() {
  const platform = installPlatform();
  let steps: ReactNode[];
  if (platform === "ios") {
    steps = [
      <>
        In Safari, tap <strong>Share</strong>. You may need to tap{" "}
        <strong>•••</strong> first.
      </>,
      <>
        Scroll down and tap <strong>Add to Home Screen</strong>.
      </>,
      <>
        Turn on <strong>Open as Web App</strong> if shown, then tap{" "}
        <strong>Add</strong>.
      </>,
    ];
  } else if (platform === "android") {
    steps = [
      <>
        In Chrome, tap <strong>⋮</strong> then{" "}
        <strong>Add to Home screen</strong>.
      </>,
      <>
        Choose <strong>Install</strong> rather than Create shortcut, then
        confirm.
      </>,
    ];
  } else if (platform === "safari") {
    steps = [
      <>
        In Safari, choose <strong>File → Add to Dock</strong>.
      </>,
      <>
        Click <strong>Add</strong> to keep Dotflowy in your Dock.
      </>,
    ];
  } else {
    steps = [
      <>
        In Chrome or Edge, click the <strong>Install</strong> icon in the
        address bar.
      </>,
      <>
        Choose <strong>Install</strong>. If you see <strong>Open</strong>,
        Dotflowy is already installed.
      </>,
    ];
  }
  return (
    <ol className="flex list-decimal flex-col gap-3 ps-5 leading-relaxed marker:text-muted-foreground">
      {steps.map((step, i) => (
        <li key={i} className="ps-1">
          {step}
        </li>
      ))}
    </ol>
  );
}
