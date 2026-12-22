import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { CloseIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/25 duration-100 md:bg-black/10 md:supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  appearance,
  className,
  children,
  showCloseButton = true,
  animate = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  /**
   * Whether the popup animates in/out. Default true. Pass `false` for
   * keyboard-first surfaces (e.g. the Cmd+K palette) where an open/close
   * animation reads as a delay on a reflex action -- see the command palette.
   */
  animate?: boolean;
} & {
  appearance?:
    | "soft"
    | "recovery"
    | "flush"
    | "padded"
    | "spacious"
    | "fullscreen"
    | "capture"
    | "command"
    | "find";
}) {
  return (
    <DialogPortal>
      <DialogOverlay
        className={
          appearance === "recovery" && !animate
            ? "data-open:animate-none data-closed:animate-none"
            : undefined
        }
      />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          "fixed z-50 grid w-full max-w-[calc(100%-2rem)] gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none sm:max-w-sm",
          appearance !== "capture" &&
            "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
          animate &&
            "duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          appearance === "soft" && "rounded-3xl",
          appearance === "recovery" &&
            "max-h-[85dvh] grid-cols-1 overflow-y-auto overscroll-contain rounded-3xl wrap-anywhere sm:max-w-md [&_button]:h-auto [&_button]:min-h-11 [&_button]:max-w-full [&_button]:min-w-11 [&_button]:whitespace-normal",
          appearance === "flush" && "p-0",
          appearance === "padded" && "p-6",
          appearance === "spacious" && "rounded-3xl sm:p-5",
          appearance === "fullscreen" &&
            "flex max-h-[calc(100dvh-2rem)] flex-col gap-5 overflow-y-auto rounded-3xl max-md:h-dvh max-md:max-h-dvh max-md:max-w-full max-md:rounded-none max-md:pt-[max(1rem,env(safe-area-inset-top))] max-md:pb-[max(1rem,env(safe-area-inset-bottom))] md:max-w-xl max-md:[&_[data-slot=dialog-close]]:top-[max(0.5rem,env(safe-area-inset-top))] max-md:[&_[data-slot=dialog-close]]:size-11",
          appearance === "capture" &&
            "quick-add-popup inset-x-0 mx-auto flex max-h-[85vh] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-3xl p-0 sm:max-w-lg",
          appearance === "command" && "flex flex-col overflow-hidden p-0",
          appearance === "find" &&
            "desktop-find isolate flex flex-col overflow-visible bg-transparent p-0 ring-0",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute inset-e-2 top-2"
                size="icon-sm"
              />
            }
          >
            <CloseIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({
  appearance,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  appearance?: "closable" | "list" | "inset" | "wideClose";
}) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex flex-col gap-2",
        appearance === "closable" && "pe-6",
        appearance === "list" && "min-w-0 px-4 pt-4 pb-2",
        appearance === "inset" && "px-5 pt-5 pb-3",
        appearance === "wideClose" && "pe-10",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({
  appearance,
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
} & { appearance?: "sticky" }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        appearance === "sticky" &&
          "sticky -bottom-4 flex-row justify-end rounded-b-3xl bg-popover [&_button]:max-md:min-h-11",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  appearance,
  className,
  ...props
}: DialogPrimitive.Title.Props & { appearance?: "large" }) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        appearance === "large" && "text-xl font-semibold tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-balance text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
