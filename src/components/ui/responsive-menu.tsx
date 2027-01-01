import {
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { DialogTrigger } from "react-aria-components/Dialog";

import { useIsMobile } from "@/hooks/use-mobile";
import { NativeView } from "@/host/native";
import { cn } from "@/lib/utils";

import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuGroup,
} from "./dropdown-menu";
import { MenuSheetButton, MenuSheetContent } from "./menu-sheet";
import { Separator } from "./separator";

declare module "@/host/native" {
  interface NativeViews {
    responsiveMenu: {
      title: string;
      menuId: string;
      open: boolean;
      close: () => void;
      show: () => void;
      /** Reads and clears whether a native toggle asked for the caret back. */
      takeReturnToEditor: () => boolean;
      clearReturnToEditor: () => void;
      headerMore: boolean;
    };
    menuItem: {
      menuId: string;
      header: string | undefined;
      label: ReactNode;
      disabled: boolean | undefined;
      destructive: boolean;
      run: () => void;
    };
    menuCheckboxItem: {
      menuId: string;
      label: ReactNode;
      checked: boolean;
      disabled: boolean | undefined;
      run: () => void;
    };
    menuRadioItem: {
      menuId: string;
      label: ReactNode;
      ariaLabel: string | undefined;
      checked: boolean;
      run: () => void;
    };
  }
}

const MobileMenu = createContext<{
  title: string;
  menuId: string;
  markReturnToEditor: () => void;
  close: (action?: () => void) => void;
  afterClose: () => void;
} | null>(null);

export function ResponsiveMenu({
  title,
  headerMore,
  children,
}: {
  title: string;
  /** The toolbar More menu; iOS returns the caret to editing after it closes. */
  headerMore?: boolean;
  children: React.ReactNode;
}) {
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const returnToEditor = useRef(false);
  const pending = useRef<(() => void) | undefined>(undefined);
  return (
    <MobileMenu
      value={
        mobile
          ? {
              title,
              menuId,
              markReturnToEditor: () => {
                returnToEditor.current = true;
              },
              close: (action) => {
                pending.current = action;
                setOpen(false);
              },
              afterClose: () => {
                const action = pending.current;
                pending.current = undefined;
                action?.();
              },
            }
          : null
      }
    >
      <NativeView
        name="responsiveMenu"
        model={{
          title,
          menuId,
          open,
          headerMore: !!headerMore,
          close: () => setOpen(false),
          show: () => setOpen(true),
          takeReturnToEditor: () => {
            const should = returnToEditor.current;
            returnToEditor.current = false;
            return should;
          },
          clearReturnToEditor: () => {
            returnToEditor.current = false;
          },
        }}
      />
      {mobile ? (
        <DialogTrigger isOpen={open} onOpenChange={setOpen}>
          {children}
        </DialogTrigger>
      ) : (
        <DropdownMenu open={open} onOpenChange={setOpen}>
          {children}
        </DropdownMenu>
      )}
    </MobileMenu>
  );
}

export function ResponsiveMenuTrigger(
  props: ComponentProps<"button"> & {
    render?: ReactElement<ComponentProps<"button">>;
  },
) {
  return useContext(MobileMenu) ? (
    <MenuSheetButton {...props} />
  ) : (
    <DropdownMenuTrigger {...props} />
  );
}

export function ResponsiveMenuContent({
  appearance,
  children,
  align,
  sideOffset,
  className,
}: ComponentProps<typeof DropdownMenuContent>) {
  const mobile = useContext(MobileMenu);
  return mobile ? (
    <MenuSheetContent title={mobile.title} onAfterClose={mobile.afterClose}>
      <div
        role="menu"
        aria-label={mobile.title}
        onKeyDown={(e) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
          e.preventDefault();
          const items = [
            ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
              'button[role^="menuitem"]:not(:disabled)',
            ),
          ];
          const current = items.findIndex(
            (item) => item === document.activeElement,
          );
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? items.length - 1
                : (current + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                  items.length;
          items[next]?.focus();
        }}
      >
        {children}
      </div>
    </MenuSheetContent>
  ) : (
    <DropdownMenuContent
      appearance={appearance}
      align={align}
      sideOffset={sideOffset}
      className={className}
    >
      <DropdownMenuGroup>{children}</DropdownMenuGroup>
    </DropdownMenuContent>
  );
}

const itemClass =
  "flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-start text-sm hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0";

export function ResponsiveMenuItem({
  appearance,
  children,
  onClick,
  onAfterClose,
  className,
  variant,
  header,
  ...props
}: Pick<
  ComponentProps<typeof DropdownMenuItem>,
  "children" | "className" | "variant" | "appearance" | "disabled"
> & {
  "data-unseen"?: string;
  onClick?: () => void;
  /** Focus handoffs wait for the native top layer; wide menus run immediately. */
  onAfterClose?: () => void;
  /** Section label in the iOS menu sheet. */
  header?: string;
}) {
  const mobile = useContext(MobileMenu);
  const run = () => {
    mobile?.close(onAfterClose);
    // Clipboard writes and new tabs must retain the original user gesture.
    onClick?.();
  };
  return mobile ? (
    <>
      <NativeView
        name="menuItem"
        model={{
          menuId: mobile.menuId,
          header,
          label: children,
          disabled: props.disabled,
          destructive: variant === "destructive",
          run,
        }}
      />
      <button
        {...props}
        type="button"
        role="menuitem"
        className={cn(
          itemClass,
          appearance === "emphasis" && "font-medium",
          variant === "destructive" && "text-destructive",
          className,
        )}
        onClick={run}
      >
        {children}
      </button>
    </>
  ) : (
    <DropdownMenuItem
      appearance={appearance}
      onClick={() => {
        onClick?.();
        onAfterClose?.();
      }}
      className={className}
      variant={variant}
      {...props}
    >
      {children}
    </DropdownMenuItem>
  );
}

export function ResponsiveMenuCheckboxItem({
  children,
  checked,
  onCheckedChange,
  disabled,
  closeOnChange,
}: Omit<ComponentProps<typeof DropdownMenuCheckboxItem>, "onCheckedChange"> & {
  onCheckedChange?: (checked: boolean) => void;
  /** Close the menu before changing, for native toggles that affect the editor. */
  closeOnChange?: boolean;
}) {
  const mobile = useContext(MobileMenu);
  const change = () => onCheckedChange?.(!checked);
  if (mobile) {
    return (
      <>
        <NativeView
          name="menuCheckboxItem"
          model={{
            menuId: mobile.menuId,
            label: children,
            checked: !!checked,
            disabled,
            run: () => {
              if (closeOnChange) {
                mobile.markReturnToEditor();
                mobile.close(change);
              } else change();
            },
          }}
        />
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={checked}
          className={itemClass}
          onClick={change}
        >
          {children}
          <span aria-hidden="true" className="ms-auto">
            {checked ? "✓" : ""}
          </span>
        </button>
      </>
    );
  }
  return (
    <DropdownMenuCheckboxItem
      checked={checked}
      onCheckedChange={onCheckedChange}
    >
      {children}
    </DropdownMenuCheckboxItem>
  );
}

const MobileRadioGroup = createContext<{
  value: string;
  onValueChange: (value: string) => void;
} | null>(null);

export function ResponsiveMenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return useContext(MobileMenu) ? (
    <MobileRadioGroup value={{ value, onValueChange }}>
      {children}
    </MobileRadioGroup>
  ) : (
    <DropdownMenuRadioGroup
      value={value}
      onValueChange={(next: string) => onValueChange(next)}
    >
      {children}
    </DropdownMenuRadioGroup>
  );
}

/** A radio choice that closes the menu once picked. */
export function ResponsiveMenuRadioItem({
  value,
  children,
  "aria-label": ariaLabel,
}: {
  value: string;
  children: React.ReactNode;
  "aria-label"?: string;
}) {
  const mobile = useContext(MobileMenu);
  const group = useContext(MobileRadioGroup);
  if (mobile && group) {
    const checked = group.value === value;
    const run = () => {
      mobile.close();
      group.onValueChange(value);
    };
    return (
      <>
        <NativeView
          name="menuRadioItem"
          model={{
            menuId: mobile.menuId,
            label: children,
            ariaLabel,
            checked,
            run,
          }}
        />
        <button
          type="button"
          role="menuitemradio"
          aria-checked={checked}
          aria-label={ariaLabel}
          className={itemClass}
          onClick={run}
        >
          {children}
          <span aria-hidden="true" className="ms-auto">
            {checked ? "✓" : ""}
          </span>
        </button>
      </>
    );
  }
  return (
    <DropdownMenuRadioItem value={value} closeOnClick aria-label={ariaLabel}>
      {children}
    </DropdownMenuRadioItem>
  );
}

export function ResponsiveMenuSeparator() {
  return useContext(MobileMenu) ? (
    <Separator className="my-2" />
  ) : (
    <DropdownMenuSeparator />
  );
}
