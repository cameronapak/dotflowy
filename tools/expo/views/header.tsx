import { useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import { weekLabel } from "@/data/date-links";
import { useScaffoldKey } from "@/plugins/daily/daily-index";

import { useChrome, useSurface } from "../panels";

function MobileHeader({
  canGoBack,
  returnsToSearch,
  search,
  back,
}: NativeViews["mobileHeader"]) {
  useChrome({
    header: {
      search: { label: "Search", run: search },
      ...(canGoBack && {
        back: {
          label: returnsToSearch ? "Back to search" : "Back",
          run: back,
        },
      }),
    },
  });
  return null;
}

function Breadcrumbs({
  ancestors,
  canGoBack,
  navigate,
}: NativeViews["breadcrumbs"]) {
  const parent = ancestors.at(-1);
  const key = useScaffoldKey(parent?.id ?? "");
  const label =
    key?.startsWith("week:") && parent && parent.label === weekLabel(key)
      ? parent.label.replace(/, \d{4}/g, "")
      : parent?.label || "Home";
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useChrome({
    header: {
      ...(!canGoBack && {
        back: {
          label: "Back to " + (parent?.label ?? "Home"),
          run: () => navigate(parent?.id ?? null),
        },
      }),
      trail: { label, run: () => setOpen(true) },
    },
  });
  useSurface(
    open
      ? {
          title: "Breadcrumbs",
          close,
          rows: [
            {
              label: "Home",
              run: () => {
                close();
                navigate(null);
              },
            },
            ...ancestors.map(({ label, id }) => ({
              label,
              run: () => {
                close();
                navigate(id);
              },
            })),
          ],
        }
      : null,
    40,
  );
  return null;
}

function SpotlightIndicator({ off }: NativeViews["spotlightIndicator"]) {
  useChrome({
    header: { spotlight: { label: "Turn off spotlight mode", run: off } },
  });
  return null;
}

function ScribbleIndicator({ off }: NativeViews["scribbleIndicator"]) {
  useChrome({
    header: { scribble: { label: "Turn off Scribble mode", run: off } },
  });
  return null;
}

function FilterBand({
  query,
  place,
  saved,
  edit,
  toggleSaved,
  clear,
}: NativeViews["filterBand"]) {
  useChrome({
    bands: [
      {
        kind: "filter",
        title: "",
        actions: [
          {
            id: "filter-edit",
            label: `Edit filter ${query} in ${place}`,
            run: edit,
          },
          {
            id: "filter-save",
            label: saved ? "Unsave filter" : "Save filter",
            pressed: saved,
            run: toggleSaved,
          },
          { id: "filter-clear", label: "Clear filter", run: clear },
        ],
      },
    ],
  });
  return null;
}

export const headerViews = {
  mobileHeader: MobileHeader,
  breadcrumbs: Breadcrumbs,
  spotlightIndicator: SpotlightIndicator,
  scribbleIndicator: ScribbleIndicator,
  filterBand: FilterBand,
} satisfies Partial<NativeViewComponents>;
