import type { NativeViewComponents, NativeViews } from "@/host/native";

import { crumbsFor } from "@/components/mirror-places";
import { flattenNodeText } from "@/data/node-links";
import { countSubtreeNodes } from "@/data/tree";
import { useTreeIndex } from "@/data/tree-store";

import { note } from "../data-panels";
import { useChrome, useSurface } from "../panels";
import { symbolFor } from "../symbols";

function Backlinks({
  referrers,
  index,
  goTo,
  close,
}: NativeViews["backlinks"]) {
  useSurface(
    {
      title:
        referrers.length +
        (referrers.length === 1 ? " backlink" : " backlinks"),
      close,
      rows: [
        note("Nodes whose text links here or mentions this date."),
        ...referrers.map((referrer) => ({
          label: flattenNodeText(index, referrer.text).trim() || "Untitled",
          detail: crumbsFor(index, referrer.id).join(" › ") || "Home",
          disclosure: true,
          run: () => goTo(referrer),
        })),
      ],
    },
    60,
  );
  return null;
}

function Selection({ ids, items, choose, clear }: NativeViews["selection"]) {
  const count = countSubtreeNodes(useTreeIndex(), ids);
  useChrome({
    selection: JSON.stringify(ids),
    count: `${count} selected`,
    buttons: [
      ...items.map((item, i) => ({
        id: item.id,
        disabled: "disabled" in item && item.disabled === true,
        symbol: symbolFor(item.icon),
        // Command copy only. iOS says "bullet" where the web says "node".
        label: item.label.replace(/\bnode(s?)\b/g, "bullet$1"),
        run: () => choose(i),
      })),
      { id: "done", label: "Done", run: clear },
    ],
  });
  // editor.tsx looks for this marker (pull-to-search and the bottom fade).
  return <span hidden data-lab-selection />;
}

export const pilotViews = {
  backlinks: Backlinks,
  selection: Selection,
} satisfies Partial<NativeViewComponents>;
