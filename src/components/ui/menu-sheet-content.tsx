import {
  useContext,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { OverlayTriggerStateContext } from "react-aria-components/Dialog";

import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { useKeyboardViewport } from "@/hooks/use-keyboard-viewport";
import { hasNativeHost, NativeView } from "@/host/native";

declare module "@/host/native" {
  interface NativeViews {
    menuSheet: {
      open: boolean;
      title: string;
      close: () => void;
    };
  }
}

/** A narrow-screen bottom sheet: the shadcn Drawer in the Soft
 *  style, sized to its content up to nearly the full screen. */
export default function MenuSheetContent({
  title,
  children,
  isOpen,
  onOpenChange,
  onAfterClose,
  fullHeight,
}: {
  title: string;
  children: ReactNode;
  /** Omit both to follow the enclosing DialogTrigger. */
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onAfterClose?: () => void;
  /** Open at full height, for content that grows while open (search). */
  fullHeight?: boolean;
}) {
  const trigger = useContext(OverlayTriggerStateContext);
  const open = isOpen ?? trigger?.isOpen ?? false;
  const setOpen = onOpenChange ?? trigger?.setOpen;
  const popup = useRef<HTMLDivElement>(null);
  // The sheet rests on the visible viewport, which iOS shrinks for a docked
  // keyboard and pans to reveal a field, not on the layout viewport.
  const { height, offsetTop } = useKeyboardViewport();
  const below = Math.max(
    0,
    document.documentElement.clientHeight - offsetTop - height,
  );
  const input = useRef<"pointer" | "keyboard" | null>(null);
  // Read the opener as the sheet starts opening, before focus moves into it.
  const [wasOpen, setWasOpen] = useState(open);
  // Lazy content can first mount already open: read the trigger then too.
  const [keyboardOpen, setKeyboardOpen] = useState(() => {
    const opener = document.activeElement;
    return (
      open &&
      opener instanceof HTMLElement &&
      opener.hasAttribute("data-sheet-keyboard-open")
    );
  });
  if (open !== wasOpen) {
    setWasOpen(open);
    const opener = document.activeElement;
    if (open)
      setKeyboardOpen(
        opener instanceof HTMLElement &&
          opener.hasAttribute("data-sheet-keyboard-open"),
      );
  }

  return (
    <div
      className="contents"
      onPointerDownCapture={() => {
        input.current = "pointer";
      }}
      onKeyDownCapture={() => {
        input.current = "keyboard";
      }}
    >
      <NativeView
        name="menuSheet"
        model={{ open, title, close: () => setOpen?.(false) }}
      />
      <Drawer
        open={open}
        onOpenChange={(next) => setOpen?.(next)}
        showSwipeHandle
        // After the exit and Base UI's focus return (a microtask on unmount):
        // link edits and dialog handoffs must not have their focus taken back.
        onOpenChangeComplete={(next) => {
          if (next) return;
          setTimeout(() => {
            const focused = document.activeElement;
            if (
              focused instanceof HTMLElement &&
              focused.hasAttribute("data-sheet-trigger")
            ) {
              focused.toggleAttribute(
                "data-sheet-pointer-dismissed",
                input.current === "pointer",
              );
            }
            input.current = null;
            onAfterClose?.();
          });
        }}
      >
        <DrawerContent
          ref={popup}
          appearance="menu"
          data-full-height={fullHeight || undefined}
          data-native-panel={hasNativeHost() ? "" : undefined}
          // SAFETY: CSSProperties has no index for custom properties; both keys
          // are CSS variables with string values, which React passes through.
          style={
            {
              "--sheet-top": `${offsetTop}px`,
              "--sheet-below": `${below}px`,
            } as CSSProperties
          }
          // Touch/mouse openings keep focus on the named sheet, not a menu
          // row. Requested form fields and keyboard openings still get a
          // useful first control, without scrolling the page.
          initialFocus={() => {
            return (
              popup.current?.querySelector<HTMLElement>(
                keyboardOpen
                  ? '[data-sheet-autofocus], [autofocus], button[role^="menuitem"]:not(:disabled)'
                  : "[data-sheet-autofocus], [autofocus]",
              ) ?? popup.current
            );
          }}
        >
          <DrawerTitle className="sr-only">{title}</DrawerTitle>
          <div className="menu-sheet-content">{children}</div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
