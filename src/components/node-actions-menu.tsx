import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { ActionButton } from "@/components/ui/action-button";
import { NativeView } from "@/host/native";
import { CalendarIcon, ClockIcon, MoreIcon } from "@/lib/icons";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

import type { CommandCenterAction } from "../data/command-center-types";

import { getNodeActionBridge } from "../data/command-bridge";
import { buildNodeActions } from "../data/command-center";
import { getTreeIndex } from "../data/tree-store";
import { instanceIdForKey } from "../data/visible-order";
import { Kbd, KbdGroup } from "./ui/kbd";
import { Menu } from "./ui/menu";

declare module "@/host/native" {
  interface NativeViews {
    bulletActions: {
      /** The row the menu acts on. */
      rowKey: string;
      open: boolean;
      close: () => void;
      choose: (action: CommandCenterAction) => void;
    };
  }
}

/**
 * The bullet actions menu (issue #192). One menu per editor; a row's More
 * button and Mod+Shift+. open it for one row KEY. Its rows are the Cmd+K
 * "Acting on" actions, so the two surfaces share one action list.
 * Phones have no row button: the `/` palette carries these verbs there.
 */
interface Request {
  /** The row key: mirror instances keep their own address. */
  key: string;
  anchor: HTMLElement | null;
  /** Whether the opening gesture came from the keyboard (enter the menu). */
  keyboard: boolean;
  /** Where focus goes when the menu closes without running an action. */
  returnFocus: HTMLElement | null;
}

let opener: ((request: Request) => void) | null = null;

export const DELETE_ID = "node:delete";

export function openNodeActionsMenu(request: Request) {
  opener?.(request);
}

export function openRowActions(
  key: string,
  anchor: HTMLElement,
  keyboard: boolean,
) {
  const focused = document.activeElement;
  openNodeActionsMenu({
    key,
    anchor,
    keyboard,
    returnFocus: focused instanceof HTMLElement ? focused : null,
  });
}

/** The More button OutlineRow renders. Pointer opens keep the caret where it is. */
export function NodeActionsButton({
  rowKey,
  label,
}: {
  rowKey: string;
  label: string;
}) {
  return (
    <ActionButton
      className="node-actions-trigger"
      aria-label={`More actions for ${label}`}
      aria-haspopup="menu"
      aria-expanded="false"
      aria-keyshortcuts="Meta+Shift+Period Control+Shift+Period"
      title="More actions (⌘⇧.)"
      tabIndex={-1}
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => openRowActions(rowKey, e.currentTarget, e.detail === 0)}
    >
      <MoreIcon size={18} />
    </ActionButton>
  );
}

export function useNodeActionSelection() {
  const pending = useRef<(() => void) | null>(null);
  // Clipboard writes need the selecting gesture. Dialogs and caret handoffs
  // must wait for the outermost menu to release focus.
  function choose(action: CommandCenterAction) {
    if (action.executionPhase === "user-activation") action.run();
    else pending.current = action.run;
  }
  function afterClose(restoreFocus?: () => void) {
    const run = pending.current ?? restoreFocus;
    pending.current = null;
    run?.();
  }
  return { choose, afterClose };
}

export function NodeActionsMenu() {
  const [request, setRequest] = useState<Request | null>(null);
  const [open, setOpen] = useState(false);
  const { choose, afterClose } = useNodeActionSelection();
  const firstItem = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    opener = (next) => {
      setRequest(next);
      setOpen(true);
    };
    return () => {
      opener = null;
    };
  }, []);

  // A plain trigger, not a Base UI one, so keep its expanded state here.
  useLayoutEffect(() => {
    const trigger = request?.anchor;
    if (!trigger?.matches(".node-actions-trigger, .bullet") || !open) return;
    trigger.setAttribute("aria-expanded", "true");
    return () => trigger.setAttribute("aria-expanded", "false");
  }, [request, open]);

  if (!request) return null;

  return (
    <>
      <NativeView
        name="bulletActions"
        model={{
          rowKey: request.key,
          open,
          close: () => setOpen(false),
          choose,
        }}
      />
      <Menu.Root
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(next) => {
          // A keyboard open enters the menu; a pointer open leaves focus on the
          // menu, so the first arrow key lands on the first item either way.
          if (next && request.keyboard)
            firstItem.current?.focus({ preventScroll: true });
          if (!next) {
            afterClose(() => {
              if (request.returnFocus?.isConnected)
                request.returnFocus.focus({ preventScroll: true });
            });
            setRequest(null);
          }
        }}
      >
        <Menu.Portal>
          <Menu.Positioner
            anchor={request.anchor}
            side="bottom"
            align={request.anchor?.matches(".bullet") ? "start" : "end"}
            sideOffset={4}
            collisionPadding={8}
            className="z-50"
          >
            <Menu.Popup
              data-node-actions-menu
              aria-label="Bullet actions"
              finalFocus={false}
              className="desktop-menu w-64 overflow-hidden text-foreground outline-none"
            >
              <NodeActionItems
                rowKey={request.key}
                firstItem={firstItem}
                onChoose={choose}
              />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}

export function NodeActionItems({
  rowKey,
  firstItem,
  onChoose,
  zoomed = false,
}: {
  rowKey: string;
  firstItem?: RefObject<HTMLElement | null>;
  onChoose: (action: CommandCenterAction) => void;
  zoomed?: boolean;
}) {
  const index = getTreeIndex();
  const node = index.byId.get(instanceIdForKey(rowKey));
  const all = buildNodeActions(rowKey, index, getNodeActionBridge());
  const actions = all.filter(
    ({ id }) => id !== DELETE_ID && !(zoomed && id === "node:zoom"),
  );
  const remove = all.find((a) => a.id === DELETE_ID);
  return (
    <Menu.Group
      className={cn(
        "scroll-fade overflow-y-auto",
        zoomed
          ? "max-h-[min(28rem,calc(var(--available-height)-12px))]"
          : "max-h-80",
      )}
    >
      {node && (
        <Menu.GroupLabel className="mb-1 grid grid-cols-2 gap-y-2 border-b py-2 text-xs text-muted-foreground">
          <NodeTime label="Created" timestamp={node.createdAt} />
          <NodeTime label="Updated" timestamp={node.updatedAt} />
          {node.origin && (
            <span className="col-span-2 px-3 wrap-anywhere">
              Created via <span className="text-foreground">{node.origin}</span>
            </span>
          )}
        </Menu.GroupLabel>
      )}
      {actions.map((action, i) => (
        <MenuItem
          key={action.id}
          ref={i === 0 ? firstItem : undefined}
          action={action}
          onChoose={onChoose}
        />
      ))}
      {remove && (
        <>
          <Menu.Separator className="my-1 h-px bg-border" />
          <MenuItem action={remove} onChoose={onChoose} destructive />
        </>
      )}
    </Menu.Group>
  );
}

function NodeTime({
  label,
  timestamp,
}: {
  label: "Created" | "Updated";
  timestamp: number;
}) {
  const date = new Date(timestamp);
  const Icon = label === "Created" ? CalendarIcon : ClockIcon;
  return (
    <time
      className="flex flex-col gap-1 px-3 first:border-e"
      dateTime={date.toISOString()}
      title={date.toLocaleString()}
    >
      <span className="flex items-center gap-1.5">
        <Icon className="size-3.5" />
        {label}
      </span>
      <span className="text-sm font-medium text-foreground tabular-nums">
        {relativeTime(timestamp)}
      </span>
      <span className="sr-only">{date.toLocaleString()}</span>
    </time>
  );
}

function MenuItem({
  ref,
  action,
  onChoose,
  destructive,
}: {
  ref?: RefObject<HTMLElement | null>;
  action: CommandCenterAction;
  onChoose: (action: CommandCenterAction) => void;
  destructive?: boolean;
}) {
  return (
    <Menu.Item
      ref={ref}
      label={action.label}
      onClick={() => onChoose(action)}
      data-variant={destructive ? "destructive" : undefined}
      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-[variant=destructive]:text-destructive"
    >
      <action.icon className="size-4 shrink-0 opacity-70" />
      <span className="truncate">{action.label}</span>
      {action.hotkey && action.hotkey.length > 0 && (
        <KbdGroup className="ms-auto [@media(pointer:coarse)]:hidden">
          {action.hotkey.map((k, i) => (
            <Kbd key={i}>{k}</Kbd>
          ))}
        </KbdGroup>
      )}
    </Menu.Item>
  );
}
