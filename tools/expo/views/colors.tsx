import type { NativeViewComponents, NativeViews } from "@/host/native";

import {
  HIGHLIGHT_DEFAULT_COLOR,
  HIGHLIGHT_EMOJI,
  type HighlightColor,
} from "@/data/highlight";

import { useMenu } from "../panels";

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const COLORS: { color: HighlightColor; label: string }[] = [
  { color: HIGHLIGHT_DEFAULT_COLOR, label: "Default" },
  ...HIGHLIGHT_EMOJI.filter((e) => e.color !== HIGHLIGHT_DEFAULT_COLOR).map(
    (e) => ({ color: e.color, label: capitalize(e.color) }),
  ),
];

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
