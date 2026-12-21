import type { ComponentType, CSSProperties, Ref } from "react";

import { commandKeys } from "../data/command-center";
import { MenuList } from "./menu-list";
import { Kbd, KbdGroup } from "./ui/kbd";

const triggers = new Map([
  ["insert-date", "@"],
  ["insert-tag", "#"],
  ["insert-node-link", "[["],
]);

export interface MenuListItem {
  id: string;
  label: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
}

export function SlashMenuList({
  items,
  inDock = false,
  ...props
}: {
  items: MenuListItem[];
  activeIndex: number;
  onHover: (index: number) => void;
  onSelect: (index: number) => void;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
  inDock?: boolean;
}) {
  return (
    <MenuList
      {...props}
      inDock={inDock}
      label="Commands"
      emptyLabel="No commands"
      className={!inDock ? "fixed" : undefined}
      entries={items.map((item) => ({
        key: item.id,
        render: (active) => {
          const Icon = item.icon;
          const trigger = triggers.get(item.id);
          const keys = !inDock && !trigger && commandKeys(item.id);
          return (
            <>
              <Icon className="size-4 shrink-0 opacity-70" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{item.label}</span>
                {(!inDock || item.id === "zoom" || item.id === "collapse") && (
                  // On the selected row the hint fades from the row's own
                  // ink, so it reads on any theme's highlight (ADR 0082).
                  <span
                    className={
                      active
                        ? "text-xs text-accent-foreground/85"
                        : "text-xs text-muted-foreground"
                    }
                  >
                    {item.description}
                  </span>
                )}
              </span>
              {trigger && (
                <span className="ms-auto text-sm opacity-80">{trigger}</span>
              )}
              {keys && (
                <KbdGroup className="ms-auto shrink-0 [@media(pointer:coarse)]:hidden">
                  {keys.map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                </KbdGroup>
              )}
            </>
          );
        },
      }))}
    />
  );
}
