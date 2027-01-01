import type { NativeViewComponents, NativeViews } from "@/host/native";

import { openExternalUrl } from "@/components/open-url";
import { embedResource } from "@/data/embed-providers";
import { isMirrorsEnabled } from "@/data/flags";
import { relativeTime } from "@/lib/relative-time";
import { provenanceLabel } from "@/plugins/provenance/marks";

import type { Item } from "../surface";

import { note } from "../data-panels";
import { returnToEditing, useMenu, useSurface } from "../panels";
import * as plugin from "../plugin-panels";

function LinkEdit(p: NativeViews["linkEdit"]) {
  useSurface(
    p.open
      ? plugin.link({
          url: p.url,
          setUrl: p.setUrl,
          label: p.label,
          setLabel: p.setLabel,
          focus: p.focus,
          display: p.display,
          setDisplay: p.setDisplay,
          showChoices: p.showChoices,
          canEmbed: p.canEmbed,
          supportsEmbed: p.supportsEmbed,
          mirrorCount: p.mirrorCount,
          disabled: p.disabled,
          close: p.close,
          submit: () => returnToEditing(p.submit()),
        })
      : null,
    70,
  );
  return null;
}

function LinkActions({
  href,
  rect,
  visit,
  edit,
  close,
}: NativeViews["linkActions"]) {
  useMenu(
    {
      title: new URL(href).host || "Link",
      rect,
      items: [
        { label: "Open link", symbol: "arrow.up.right.square", run: visit },
        { label: "Edit link", symbol: "pencil", run: edit },
      ],
      close,
    },
    60,
  );
  return null;
}

function NodePaste({ reason, replace, close }: NativeViews["nodePaste"]) {
  useSurface(
    {
      title: "Paste as",
      close,
      rows: [
        { label: "Link to node", run: close },
        {
          label: "Mirror node",
          disabled: !!reason || !isMirrorsEnabled(),
          detail: reason ?? undefined,
          run: replace,
        },
      ],
    },
    60,
  );
  return null;
}

function EmbedPaste({
  current,
  url,
  mirrorCount,
  choose,
  close,
}: NativeViews["embedPaste"]) {
  useSurface(
    plugin.paste(current, !!embedResource(url), mirrorCount, choose, close),
    60,
  );
  return null;
}

function EmbedPermission({
  saving,
  error,
  allow,
  close,
}: NativeViews["embedPermission"]) {
  useSurface(
    {
      title: "Allow external embeds?",
      close: saving ? undefined : close,
      rows: [
        note(
          "Embeds will load automatically across your account, on all your devices. Providers receive requests and may use cookies or tracking. You can turn this off in Settings.",
        ),
        ...(error
          ? [
              note(
                "Couldn’t save permission. Embeds remain off here. Try again.",
              ),
            ]
          : []),
        { label: "Not now", disabled: saving, run: close },
        {
          label: saving ? "Saving permission…" : "Allow embeds",
          disabled: saving,
          run: allow,
        },
      ],
    },
    60,
  );
  return null;
}

function Provenance(p: NativeViews["provenance"]) {
  useSurface(p.open ? provenance(p) : null, 60);
  return null;
}

function provenance(p: NativeViews["provenance"]) {
  const { origin, source, findCreator, findService, close } = p;
  const service = source?.service;
  const rows: Item[] = [];
  if (source?.url) {
    const url = source.url;
    rows.push({
      label:
        service === "Obsidian" || service === "Slack"
          ? `Open in ${service}`
          : service === "Gmail"
            ? "Open email in Gmail"
            : service === "Web"
              ? `Open ${new URL(url).host}`
              : "Open original conversation",
      run: () => {
        close();
        openExternalUrl(url);
      },
    });
  }
  rows.push({
    label: findService ? `By ${origin}` : `Find all notes from ${origin}`,
    run: findCreator,
  });
  if (findService) rows.push({ label: `From ${service}`, run: findService });
  return {
    title: `${provenanceLabel(origin)} · ${relativeTime(p.createdAt)}`,
    close,
    rows,
  };
}

export const linksViews = {
  linkEdit: LinkEdit,
  linkActions: LinkActions,
  nodePaste: NodePaste,
  embedPaste: EmbedPaste,
  embedPermission: EmbedPermission,
  provenance: Provenance,
} satisfies Partial<NativeViewComponents>;
