import type { ImageUsage } from "@/data/images";
import type { Draft } from "@/data/save-failure";

import type { Item, Surface } from "./surface";

type Run = () => void;

export function note(label: string): Item {
  return { label, disabled: true, note: true };
}

type Download = { progress: string | null; cancel: Run; start: Run };

export function downloadAction(download: Download) {
  return download.progress
    ? { label: "Cancel download", run: download.cancel }
    : { label: "Download", run: download.start };
}

export function fileMenu(
  title: string,
  download: Download,
  locked: boolean,
  close: Run,
  edit: Run,
  remove: Run,
): Surface {
  const rows: Item[] = [{ ...downloadAction(download), compact: true }];
  if (!locked)
    rows.push(
      { label: "Rename", run: edit },
      { label: "Remove", destructive: true, run: remove },
    );
  return {
    title,
    close,
    rows: rows.map((item) => ({
      ...item,
      run: () => {
        close();
        item.run?.();
      },
    })),
  };
}

export function rename(
  value: string,
  detail: string,
  error: string | undefined,
  change: (value: string) => void,
  save: Run,
  close: Run,
): Surface {
  return {
    title: "Rename file",
    rows: [
      {
        label: "File name",
        detail,
        input: {
          value,
          placeholder: "File name",
          autofocus: true,
          change,
          submit: save,
        },
      },
      ...(error ? [note(error)] : []),
    ],
    tools: [{ label: "Save name", primary: true, run: save }],
    close,
  };
}

export function thumbnail(image: HTMLImageElement) {
  if (!image.naturalWidth) return;
  const canvas = document.createElement("canvas");
  const scale = 120 / Math.max(image.naturalWidth, image.naturalHeight);
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return;
  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(",")[1];
  } catch {
    return;
  }
}

function expiry(since: number) {
  const day = 86_400_000;
  const remaining = since + 30 * day - Date.now();
  const days = Math.ceil(remaining / day);
  return remaining <= 0
    ? "Due for deletion"
    : remaining < day
      ? "Expires in less than a day"
      : `Expires in ${days} ${days === 1 ? "day" : "days"}`;
}

type Storage = {
  usage?: ImageUsage;
  notice: string;
  load: "loading" | "failed" | "ready";
  actions: Record<string, string>;
  previews: Record<string, string>;
  selected?: string;
  select: (name?: string) => void;
  warn?: boolean;
  full?: boolean;
  free: boolean;
  amount: (bytes: number) => string;
  relativeTime: (since: number) => string;
  download: (name: string, filename?: string) => void;
  recover: (name: string) => void;
  purge: (name: string, filename?: string) => void;
  refresh: Run;
  close: Run;
};

export function storage({
  usage,
  notice,
  load,
  actions,
  previews,
  selected,
  select,
  warn,
  full,
  free,
  amount,
  relativeTime,
  download,
  recover,
  purge,
  refresh,
  close,
}: Storage): Surface {
  const rows: Item[] = [];
  const title = "Attachment storage";
  if (notice) rows.push(note(notice));
  if (load === "failed")
    rows.push(note("Couldn’t load storage."), {
      label: usage ? "Refresh storage" : "Retry",
      run: refresh,
    });
  if (load === "loading") rows.push(note("Updating storage…"));
  if (usage) {
    const removed = usage.removed.filter(
      (file) => actions[file.name] !== "done",
    );
    const file = removed.find((file) => file.name === selected);
    if (file) {
      const { name, filename, size, since } = file;
      const label = filename ?? `Image ${removed.indexOf(file) + 1}`;
      const action = actions[name];
      const detail: Surface = {
        title: "Removed file",
        rows,
        back: true,
        close: () => select(),
      };
      rows.push({
        label,
        thumbnail: previews[name],
        detail: `${amount(size)} · Removed ${relativeTime(since)} · ${expiry(since)}`,
      });
      if (action === "unavailable" || action === "deleteFailed") {
        rows.push(
          note(
            action === "unavailable"
              ? "Already restored or no longer available."
              : "Couldn’t confirm deletion. Refresh storage to check whether the file is still here.",
          ),
        );
        if (load === "ready")
          rows.push({ label: "Refresh storage", run: refresh });
        return detail;
      }
      const retry = action === "limit" || action === "uncertain";
      if (retry)
        rows.push(
          note(
            action === "limit"
              ? "You’ve reached your bullet limit. Make space before restoring."
              : "Couldn’t confirm the restore. Check Home before trying again.",
          ),
        );
      const disabled = action === "restoring" || action === "deleting";
      detail.tools = [
        {
          label:
            action === "restoring"
              ? "Restoring…"
              : retry
                ? "Retry restore"
                : "Restore",
          primary: true,
          disabled,
          run: () => recover(name),
        },
      ];
      rows.push(
        {
          label: "Download",
          disabled,
          run: () => download(name, filename),
        },
        {
          label: action === "deleting" ? "Deleting…" : "Delete permanently…",
          destructive: true,
          disabled: disabled || !(filename || previews[name]),
          footer: "Restoring adds a bullet at the bottom of Home.",
          run: () => purge(name, label),
        },
      );
      return detail;
    }
    rows.push({
      header: "Usage",
      label: `${amount(usage.live)} of ${amount(usage.limit)} used`,
      detail: `Up to ${free ? 10 : 25} MB per file.`,
      footer: full
        ? "New uploads paused. Your files are still available."
        : warn
          ? "Your storage is almost full."
          : `Uploads pause if active and removed files together reach ${amount(usage.limit * 2)}.`,
    });
    const header = `Removed files · ${amount(usage.retained)}`;
    if (!removed.length) rows.push({ header, label: "No removed files" });
    removed.forEach(({ name, filename, size, since }, i) => {
      rows.push({
        header: i === 0 ? header : undefined,
        label: filename ?? `Image ${i + 1}`,
        thumbnail: previews[name],
        detail: `${amount(size)} · ${expiry(since)}`,
        disclosure: true,
        run: () => select(name),
        footer:
          i === removed.length - 1
            ? "Restore to Home within 30 days. Recent removals may take a minute to appear."
            : undefined,
      });
    });
  }
  rows.push(
    note(
      "Only you can download your files. Images may include location data. For compressed JPEGs and PNGs, only the compressed copy is saved.",
    ),
  );
  return { title, rows, close };
}

export function recovery({
  drafts,
  offline,
  ready,
  busy,
  error,
  resolve,
  copy,
  close,
}: {
  drafts: Draft[];
  offline: boolean;
  ready: boolean;
  busy: boolean;
  error?: { id: string; message: string };
  resolve: (draft: Draft, save: boolean) => void;
  copy: (draft: Draft) => void;
  close: Run;
}): Surface | null {
  if (!drafts.length) return null;
  const pending = drafts.some((d) => d.pending);
  const unconfirmed = drafts.some((d) => d.unconfirmed);
  const rows: Item[] = [
    note(
      pending
        ? "You can copy pending text now. Sync resumes automatically."
        : offline
          ? "Copy your text, then paste it into a new bullet to keep both versions."
          : unconfirmed
            ? "Check your outline first, since your text may already be there. Saving a copy adds a bullet at the bottom of Home."
            : "Save a copy at the bottom of Home without changing the original bullet.",
    ),
  ];
  for (const draft of drafts) {
    if (draft.pending) rows.push(note("Pending sync. Saved on this device."));
    if (draft.temporary)
      rows.push(
        note("This draft is temporary. Copy it before closing the app."),
      );
    rows.push({ label: draft.text, copyable: true });
    if (error?.id === draft.id) rows.push(note(error.message));
    if (!draft.pending)
      rows.push({
        label: "Discard",
        destructive: true,
        disabled: busy,
        run: () => resolve(draft, false),
      });
    rows.push({ label: "Copy", disabled: busy, run: () => copy(draft) });
    if (!draft.pending && !offline)
      rows.push({
        label: "Save as new bullet",
        disabled: busy || !ready,
        run: () => resolve(draft, true),
      });
  }
  return {
    title: pending || unconfirmed ? "Recovered text" : "Unsynced text",
    rows,
    close: busy ? undefined : close,
  };
}

export function versions({
  restoring,
  problem,
  current,
  earlier,
  choices,
  older,
  readOnly,
  locked,
  refresh,
  restore,
  close,
}: {
  restoring: boolean;
  problem?: string;
  current?: string;
  earlier?: string;
  choices?: Item[];
  older?: Run;
  readOnly: boolean;
  locked: string;
  refresh: Run;
  restore: Run;
  close: Run;
}): Surface {
  const rows: Item[] = [];
  if (restoring) rows.push(note("Restoring text…"));
  else if (problem)
    rows.push(note(problem), { label: "Refresh history", run: refresh });
  else if (current === undefined) rows.push(note("Loading versions…"));
  else {
    if (choices?.length) rows.push(...choices);
    else
      rows.push(
        note(
          older
            ? "No earlier text in these edits."
            : "No earlier text to restore.",
        ),
      );
    if (older) rows.push({ label: "Older versions", run: older });
    if (earlier !== undefined)
      rows.push({
        header: "Earlier text",
        label: earlier || "Empty bullet",
        copyable: true,
      });
    rows.push({
      header: "Current text",
      label: current || "Empty bullet",
      copyable: true,
      footer: readOnly
        ? locked
        : earlier !== undefined
          ? "Restoring replaces only this bullet’s text and saves it as a new edit."
          : undefined,
    });
  }
  return {
    title: "Version history",
    rows,
    tools:
      !restoring && !problem && !readOnly && earlier !== undefined
        ? [{ label: "Restore", primary: true, run: restore }]
        : [],
    close: restoring ? undefined : close,
  };
}

export function progress(
  title: string,
  verb: string,
  applied: number,
  total: number,
  saving: string,
): Surface {
  return {
    title,
    rows: [
      note(
        applied < total
          ? `${verb}… ${applied.toLocaleString()} / ${total.toLocaleString()}`
          : `Saving ${saving} as one atomic batch.`,
      ),
    ],
  };
}

type DeleteStage =
  | { kind: "closed" }
  | { kind: "deleting"; applied: number; count: number }
  | { kind: "confirm"; req: { count: number; rootIds: readonly string[] } }
  | { kind: "error" };

export function deletion(
  stage: DeleteStage,
  close: Run,
  confirm: Run,
): Surface | null {
  switch (stage.kind) {
    case "closed":
      return null;
    case "deleting":
      return progress(
        "Deleting…",
        "Removing bullets",
        stage.applied,
        stage.count,
        `the deletion of ${stage.count.toLocaleString()} bullets`,
      );
    case "error":
      return {
        title: "Delete failed",
        rows: [
          note("The change could not be saved. Nothing was deleted."),
          { label: "Close", run: close },
        ],
        close,
      };
    case "confirm": {
      const count = stage.req.count.toLocaleString();
      const label = `Delete ${count} bullets`;
      return {
        title: `${label}?`,
        rows: [
          note(
            `This deletes ${stage.req.rootIds.length > 1 ? "the selected nodes" : "this node"} and everything inside — ${count} bullets in total. You can undo this in one step.`,
          ),
          { label: "Cancel", run: close },
          { label, destructive: true, run: confirm },
        ],
        close,
      };
    }
  }
}

type ImportStage<Report> =
  | { kind: "closed" }
  | { kind: "summary"; data: { report: Report }; fileName: string }
  | { kind: "importing"; applied: number; count: number }
  | { kind: "success"; containerId: string; count: number }
  | { kind: "error"; title: string; detail: string | null };

export function opml<Report extends { nodesPost: number }>(
  stage: ImportStage<Report>,
  disclosureLines: (report: Report) => string[],
  close: Run,
  confirm: Run,
  go: (nodeId: string) => void,
  undo?: (nodeId: string) => void,
): Surface | null {
  switch (stage.kind) {
    case "closed":
      return null;
    case "importing":
      return progress(
        "Importing…",
        "Adding bullets",
        stage.applied,
        stage.count,
        `${stage.count.toLocaleString()} bullets`,
      );
    case "error":
      return {
        title: stage.title,
        rows: [note(stage.detail ?? "Nothing was imported.")],
        close,
      };
    case "success":
      return {
        title: "Import complete",
        rows: [
          {
            header: `Added ${stage.count.toLocaleString()} ${stage.count === 1 ? "bullet" : "bullets"} under a new collapsed bullet at the bottom of Home.`,
            label: "Go to imported",
            disclosure: true,
            run: () => {
              close();
              go(stage.containerId);
            },
          },
          ...(undo
            ? [
                {
                  label: "Undo import",
                  run: () => {
                    close();
                    undo(stage.containerId);
                  },
                },
              ]
            : []),
        ],
        tools: [{ label: "Done", primary: true, run: close }],
        close,
        canClose: false,
      };
    case "summary": {
      const lines = disclosureLines(stage.data.report);
      const count = stage.data.report.nodesPost.toLocaleString();
      return {
        title: "Import OPML",
        rows: [
          {
            header: "File",
            label: stage.fileName,
            detail: `${count} ${stage.data.report.nodesPost === 1 ? "bullet" : "bullets"}`,
            footer:
              "Adds a collapsed “Imported from Workflowy” bullet at the bottom of Home. Your existing notes won’t change.",
          },
          ...lines.map((label, i) => ({
            header: i === 0 ? "What changes during import" : undefined,
            label,
          })),
        ],
        tools: [{ label: "Import", primary: true, run: confirm }],
        close,
      };
    }
  }
}
