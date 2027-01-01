import { useRef } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import {
  getSelectionRange,
  setSelectionOffsets,
} from "@/components/inline-code";
import { DELETE_ID } from "@/components/node-actions-menu";
import { getNodeActionBridge } from "@/data/command-bridge";
import { buildNodeActions } from "@/data/command-center";
import { holdSpotlightScroll } from "@/data/spotlight";
import { getTreeIndex } from "@/data/tree-store";

import { text, useChrome, useSurface } from "../panels";
import { symbolFor, symbolIn } from "../symbols";

// Menus whose toggle closed them to change the editor. Closing such a menu
// returns the caret to the bullet that was being edited.
const returning = new Set<string>();

function MenuSheet({ open, title, close }: NativeViews["menuSheet"]) {
  useSurface(open ? { title, close } : null, 19);
  return null;
}

function ResponsiveMenu({
  title,
  menuId,
  open,
  close,
  show,
  headerMore,
}: NativeViews["responsiveMenu"]) {
  const resume = useRef<(() => void) | null>(null);
  useSurface(open ? { title, menuId, close } : null, 55);
  useChrome(
    headerMore
      ? {
          resumeEditing: () => {
            if (returning.delete(menuId)) resume.current?.();
            resume.current = null;
          },
          header: {
            more: {
              label: "More",
              run: (editingRow) => {
                returning.delete(menuId);
                const el = document.activeElement;
                const key =
                  el instanceof HTMLElement ? el.dataset.historyKey : undefined;
                const range =
                  el instanceof HTMLElement && editingRow && key === editingRow
                    ? getSelectionRange(el)
                    : null;
                resume.current =
                  el instanceof HTMLElement && range
                    ? () => {
                        if (!el.isConnected || el.dataset.historyKey !== key)
                          return;
                        const release = holdSpotlightScroll();
                        el.focus({ preventScroll: true });
                        setSelectionOffsets(
                          el,
                          range.start,
                          range.end,
                          range.backward,
                        );
                        release();
                      }
                    : null;
                show();
              },
            },
          },
        }
      : null,
  );
  return null;
}

function MenuItem({
  menuId,
  header,
  label,
  disabled,
  destructive,
  run,
}: NativeViews["menuItem"]) {
  useChrome({
    menu: {
      id: menuId,
      item: {
        header,
        label: text(label),
        symbol: symbolIn(label),
        disabled,
        destructive,
        run,
      },
    },
  });
  return null;
}

function MenuCheckboxItem({
  menuId,
  label,
  checked,
  disabled,
  closeOnChange,
  change,
  close,
}: NativeViews["menuCheckboxItem"]) {
  useChrome({
    menu: {
      id: menuId,
      item: {
        label: text(label),
        symbol: symbolIn(label),
        checked,
        disabled,
        run: () => {
          if (!closeOnChange) return change();
          returning.add(menuId);
          close(change);
        },
      },
    },
  });
  return null;
}

function MenuRadioItem({
  menuId,
  label,
  ariaLabel,
  checked,
  run,
}: NativeViews["menuRadioItem"]) {
  useChrome({
    menu: {
      id: menuId,
      item: {
        label: ariaLabel || text(label),
        symbol: symbolIn(label),
        checked,
        run,
      },
    },
  });
  return null;
}

function BulletActions({
  rowKey,
  open,
  close,
  choose,
}: NativeViews["bulletActions"]) {
  useSurface(
    open
      ? {
          title: "Bullet actions",
          close,
          rows: buildNodeActions(
            rowKey,
            getTreeIndex(),
            getNodeActionBridge(),
          ).map((action) => ({
            label: action.label,
            symbol: symbolFor(action.icon),
            destructive: action.id === DELETE_ID,
            run: () => {
              choose(action);
              close();
            },
          })),
        }
      : null,
    55,
  );
  return null;
}

function TypingSuggestions({ present }: NativeViews["typingSuggestions"]) {
  useChrome({ blocked: present });
  return null;
}

export const menusViews = {
  menuSheet: MenuSheet,
  responsiveMenu: ResponsiveMenu,
  menuItem: MenuItem,
  menuCheckboxItem: MenuCheckboxItem,
  menuRadioItem: MenuRadioItem,
  bulletActions: BulletActions,
  typingSuggestions: TypingSuggestions,
} satisfies Partial<NativeViewComponents>;
