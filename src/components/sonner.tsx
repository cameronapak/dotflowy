"use client";

import { Toaster as Sonner, type ToasterProps, useSonner } from "sonner";

import { useKeyboardViewport } from "@/hooks/use-keyboard-viewport";
import {
  CircleCheckIcon,
  ErrorIcon,
  InfoIcon,
  LoaderIcon,
  WarningIcon,
} from "@/lib/icons";

import { useTheme } from "./theme-provider";

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  const { height, offsetTop } = useKeyboardViewport();
  const { toasts } = useSonner();

  return (
    // SAFETY: useTheme returns "light" | "dark" | "system", which is ToasterProps["theme"]
    <Sonner
      theme={theme as ToasterProps["theme"]}
      // A persistent Retry must never cover Review on a device without hover.
      expand={toasts.some((item) => item.className === "recovery-notice")}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <WarningIcon className="size-4" />,
        error: <ErrorIcon className="size-4" />,
        loading: <LoaderIcon className="size-4 animate-spin" />,
      }}
      style={
        // SAFETY: CSS custom-property values React.CSSProperties does not type
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          "--keyboard-below": `max(0px, 100dvh - ${offsetTop + height}px)`,
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
