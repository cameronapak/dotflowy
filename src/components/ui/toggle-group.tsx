import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "../../lib/utils";
import { toggleVariants } from "./toggle";

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & { spacing: number }
>({ spacing: 2 });

function ToggleGroup({
  appearance,
  className,
  variant,
  size,
  spacing = 2,
  children,
  ...props
}: ToggleGroupPrimitive.Props &
  VariantProps<typeof toggleVariants> & { spacing?: number } & {
    appearance?: "segmented" | "compact";
  }) {
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      // SAFETY: React accepts custom CSS properties; --gap is a numeric spacing token.
      style={{ "--gap": spacing } as React.CSSProperties}
      className={cn(
        "group/toggle-group flex w-fit items-center gap-[--spacing(var(--gap))] rounded-lg",
        appearance === "segmented" &&
          "rounded-full bg-muted p-1 [&_[aria-pressed=true]]:bg-foreground [&_[aria-pressed=true]]:text-background [&_button]:rounded-full [&_button]:px-4 [&_button]:max-md:min-h-11",
        appearance === "compact" &&
          "rounded-full bg-muted/60 p-0.5 forced-colors:[&_[aria-pressed=true]]:outline forced-colors:[&_button:focus-visible]:outline-double",
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size, spacing }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  );
}

function ToggleGroupItem({
  appearance,
  className,
  children,
  variant,
  size,
  ...props
}: TogglePrimitive.Props &
  VariantProps<typeof toggleVariants> & { appearance?: "compact" }) {
  const context = React.useContext(ToggleGroupContext);
  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      className={cn(
        toggleVariants({
          variant: context.variant ?? variant,
          size: context.size ?? size,
        }),
        appearance === "compact" &&
          "h-6 min-w-8 rounded-full px-1 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-foreground aria-pressed:text-background [@media(pointer:coarse)]:size-11",
        className,
      )}
      {...props}
    >
      {children}
    </TogglePrimitive>
  );
}

export { ToggleGroup, ToggleGroupItem };
