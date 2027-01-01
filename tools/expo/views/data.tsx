import { useState } from "react";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import {
  runHistoryRestore,
  useHistoryState,
} from "@/components/history-restore";
import { crumbsFor } from "@/components/mirror-places";
import { changeLabel, excerpt } from "@/components/version-history";
import { parentKeyOf } from "@/data/tree";
import { relativeTime } from "@/lib/relative-time";

import type { Surface } from "../surface";

import * as panel from "../data-panels";
import { useSurface } from "../panels";

function HistoryRestore(stage: NativeViews["historyRestore"]) {
  useSurface(
    stage.kind === "restoring"
      ? panel.progress(
          `${stage.label}…`,
          "Applying changes",
          stage.applied,
          stage.total,
          `${stage.total.toLocaleString()} changes`,
        )
      : null,
    60,
  );
  return null;
}

function Deletion({ stage, close, confirm }: NativeViews["deletion"]) {
  useSurface(panel.deletion(stage, close, confirm), 60);
  return null;
}

function OpmlImport(p: NativeViews["opmlImport"]) {
  const history = useHistoryState();
  async function undo(nodeId: string) {
    if (!(await runHistoryRestore("undo", null, () => {}, nodeId)))
      window.alert(
        "Couldn’t undo the import. Check your outline before trying again.",
      );
  }
  useSurface(
    panel.opml(
      p.stage,
      p.disclosureLines,
      p.close,
      p.confirm,
      p.goTo,
      history.canUndo && history.undoLabel === "Undo import" ? undo : undefined,
    ),
    60,
  );
  return null;
}

function VersionHistory(p: NativeViews["versionHistory"]) {
  useSurface(
    panel.versions({
      restoring: p.restoring,
      problem: p.problem,
      readOnly: p.locked !== undefined,
      locked: p.locked ?? "",
      current: p.review?.page.currentText,
      earlier: p.review?.versions[p.selected]?.text,
      choices: p.review?.versions.map((choice, i) => ({
        header: i === 0 ? "Versions" : undefined,
        label: `${changeLabel(choice)} · ${relativeTime(choice.recordedAt)}`,
        detail: excerpt(choice.text),
        radio: true,
        checked: i === p.selected,
        run: () => p.select(i),
      })),
      older: p.review?.page.nextCursor ? p.older : undefined,
      refresh: p.refresh,
      restore: p.restore,
      close: p.close,
    }),
    60,
  );
  return null;
}

function MirrorPlaces(p: NativeViews["mirrorPlaces"]) {
  const { index, places, instanceId, editable, unsync } = p;
  const ids = places.slice(1).map(({ node }) => node.id);
  // Drop a pending confirmation when the list it was about changes.
  const key = editable && ids.length > 1 ? JSON.stringify(ids) : null;
  const [confirming, setConfirming] = useState<string | null>(null);
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    setConfirming(null);
  }
  const cancel = () => setConfirming(null);
  const parents = new Set(places.map(({ node }) => parentKeyOf(node)));
  const rows = places.map((place, i) => {
    const { node, isSource } = place;
    const crumbs = crumbsFor(index, node.id);
    const parent = crumbs.pop() ?? "Home";
    const at =
      index.childrenByParent.get(parentKeyOf(node))?.indexOf(node.id) ?? -1;
    return {
      header: i === 0 ? `Appears in ${places.length} places` : undefined,
      label:
        (isSource ? "Source" : `Mirror ${i}`) +
        (node.id === instanceId ? " · You’re here" : ""),
      detail: [
        parent + (at < 0 ? "" : ` · Bullet ${at + 1}`),
        parents.size === 1 ? "" : crumbs.join(" › "),
      ]
        .filter(Boolean)
        .join("\n"),
      choices:
        editable && !isSource
          ? [{ label: `Unsync mirror ${i}`, run: () => unsync([node.id]) }]
          : undefined,
      disclosure: true,
      run: () => p.goTo(place),
    };
  });
  const list: Surface = {
    title: p.title,
    close: p.close,
    rows: [
      ...rows,
      ...(key ? [{ label: "Unsync all…", run: () => setConfirming(key) }] : []),
      ...(editable
        ? [
            panel.note(
              "Unsynced copies keep their content, but edits no longer sync.",
            ),
          ]
        : []),
    ],
  };
  useSurface(p.open ? list : null, 60);
  useSurface(
    key && confirming === key
      ? {
          title: `Unsync ${ids.length} mirrors?`,
          close: cancel,
          rows: [
            panel.note(
              "Every copy stays in place, but edits will no longer sync between them. Mirrors inside these copies stay linked.",
            ),
            { label: "Cancel", run: cancel },
            {
              label: "Unsync all",
              run: () => {
                cancel();
                unsync(ids);
              },
            },
          ],
        }
      : null,
    70,
  );
  return null;
}

export const dataViews = {
  historyRestore: HistoryRestore,
  deletion: Deletion,
  opmlImport: OpmlImport,
  versionHistory: VersionHistory,
  mirrorPlaces: MirrorPlaces,
} satisfies Partial<NativeViewComponents>;
