import type { NativeViewComponents, NativeViews } from "@/host/native";

import { useSurface } from "../panels";
import { destination } from "../search";

function QuickAdd({
  destination: place,
  busy,
  hasText,
  attached,
  attach,
  close,
  focus,
  done,
  addAnother,
  openDestination,
  onAttached,
}: NativeViews["quickAdd"]) {
  useSurface(
    {
      title: "Quick add",
      rows: [],
      close,
      attached: attached ? undefined : onAttached,
      focus,
      tools: [
        {
          label: `Capture into ${place === "Top level" ? "Home" : place}`,
          run: openDestination,
        },
        { label: "Done", primary: true, disabled: busy || !hasText, run: done },
        { label: "Attach file", group: "keyboard", run: attach },
        {
          label: "Save & add another",
          group: "keyboard",
          disabled: busy || !hasText,
          run: addAnother,
        },
      ],
    },
    20,
  );
  return null;
}

function QuickAddDestination(p: NativeViews["quickAddDestination"]) {
  useSurface(
    destination({
      query: p.query,
      setQuery: p.setQuery,
      showHome: p.showHome || "home".includes(p.query.trim().toLowerCase()),
      current: p.current,
      results: p.results,
      label: p.label,
      onPick: p.onPick,
      close: p.close,
    }),
    50,
  );
  return null;
}

export const quickAddViews = {
  quickAdd: QuickAdd,
  quickAddDestination: QuickAddDestination,
} satisfies Partial<NativeViewComponents>;
