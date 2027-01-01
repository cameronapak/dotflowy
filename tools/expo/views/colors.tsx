import type { NativeViewComponents, NativeViews } from "@/host/native";

import {
  HIGHLIGHT_COLORS,
  highlightColorLabel,
  type HighlightColor,
} from "@/data/highlight";

import { useMenu } from "../panels";

const COLORS: { color: HighlightColor; label: string }[] = HIGHLIGHT_COLORS.map(
  (color) => ({ color, label: highlightColorLabel(color) }),
);

function HighlightColorMenu({
  current,
  rect,
  choose,
  close,
}: NativeViews["highlightColorMenu"]) {
  useMenu(
    {
      rect,
      items: [
        ...COLORS.map(({ color, label }) => ({
          label,
          swatch: color,
          checked: current === color,
          run: () => choose(color),
        })),
        {
          label: "Remove highlight",
          symbol: "nosign",
          section: true,
          run: () => choose(null),
        },
      ],
      close,
    },
    60,
  );
  return null;
}

export const colorViews = {
  highlightColorMenu: HighlightColorMenu,
} satisfies Partial<NativeViewComponents>;
