import { Effect } from "effect";
import { toast } from "sonner";

import { hasWindow } from "../env";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export function CliSetupDialog({
  open,
  onOpenChange,
  canReadOutline,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canReadOutline: boolean;
}) {
  const origin = hasWindow()
    ? window.location.origin
    : "https://app.dotflowy.com";
  const server =
    origin === "https://app.dotflowy.com" ? "" : ` --server ${origin}`;
  const steps = [
    {
      title: "Install the CLI",
      description: (
        <>
          Use{" "}
          <a
            className="underline underline-offset-4"
            href="https://nodejs.org/en/download"
            target="_blank"
            rel="noreferrer"
          >
            Node.js 22.19.0 or newer
          </a>
          . You don’t need Bun.
        </>
      ),
      command: "npm install --global dotflowy",
      copyLabel: "Copy install command",
    },
    {
      title: "Sign in",
      description:
        "Your browser opens so you can authorize the CLI. You never enter your password in the terminal.",
      command: `dotflowy login${server}`,
      copyLabel: "Copy login command",
    },
    canReadOutline
      ? {
          title: "Try a safe read",
          description: "Read your outline without changing any notes.",
          command: `dotflowy outline${server}`,
          copyLabel: "Copy outline command",
        }
      : {
          title: "Read your feedback history",
          description: "Read the feedback you've sent to Dotflowy.",
          command: `dotflowy feedback-history${server}`,
          copyLabel: "Copy feedback history command",
        },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-5 overflow-y-auto rounded-3xl max-md:h-dvh max-md:max-h-dvh max-md:max-w-full max-md:rounded-none max-md:pt-[max(1rem,env(safe-area-inset-top))] max-md:pb-[max(1rem,env(safe-area-inset-bottom))] md:max-w-xl max-md:[&_[data-slot=dialog-close]]:top-[max(0.5rem,env(safe-area-inset-top))] max-md:[&_[data-slot=dialog-close]]:size-11">
        <DialogHeader className="pr-10">
          <DialogTitle>Use Dotflowy from your terminal</DialogTitle>
          <DialogDescription>
            Install, sign in, and try your first command.
          </DialogDescription>
        </DialogHeader>
        <ol className="flex flex-col gap-5">
          {steps.map((step, index) => (
            <li key={step.title} className="flex gap-3">
              <span
                className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs text-muted-foreground"
                aria-hidden="true"
              >
                {index + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <h3 className="font-medium">{step.title}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {step.description}
                </p>
                <div className="flex items-center gap-2 rounded-2xl bg-muted py-1 pr-1 pl-3">
                  <code className="min-w-0 flex-1 py-2 text-sm leading-relaxed break-words select-all">
                    {step.command}
                  </code>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="max-md:min-h-11"
                    aria-label={step.copyLabel}
                    onClick={() => {
                      void Effect.runPromise(
                        Effect.tryPromise(() =>
                          navigator.clipboard.writeText(step.command),
                        ).pipe(
                          Effect.match({
                            onSuccess: () => toast.success("Command copied"),
                            onFailure: () =>
                              toast.error(
                                "Couldn't copy. Select the command and copy it manually.",
                              ),
                          }),
                        ),
                      );
                    }}
                  >
                    Copy
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ol>
        <details className="rounded-2xl bg-muted px-4 py-3">
          <summary className="cursor-pointer font-medium">
            Using the CLI in scripts
          </summary>
          <p className="pt-2 text-sm leading-relaxed text-muted-foreground">
            For scripts, set DOTFLOWY_TOKEN to a personal API key from Dotflowy
            Settings → Connections → API keys, or an existing OAuth bearer
            token. Choose Read-only for reads, search, and exports, or Read and
            write for changes. Capture-only keys cannot run CLI commands. API
            keys expire after 30 or 90 days; replace the key and update
            DOTFLOWY_TOKEN before it expires. Browser sign-in with OAuth remains
            available above.
          </p>
        </details>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Outline access requires Pro or Founding. You can report bugs and read
          your feedback history on any plan. Spoiler text stays redacted,
          including in CLI exports. For a full backup, use the app’s Data
          exports.
        </p>
        <a
          className="text-sm text-primary underline underline-offset-4"
          href="https://github.com/cameronapak/dotflowy/blob/main/cli/README.md"
          target="_blank"
          rel="noreferrer"
        >
          CLI documentation
        </a>
      </DialogContent>
    </Dialog>
  );
}
