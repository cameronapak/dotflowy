import type { NativeViewComponents, NativeViews } from "@/host/native";

import { embedResource } from "@/data/embed-providers";
import { isMirrorsEnabled } from "@/data/flags";
import { sourceValue } from "@/data/source-apps";
import { relativeTime } from "@/lib/relative-time";
import { provenanceLabel } from "@/plugins/provenance/marks";

import type { Item } from "../surface";

import { note } from "../data-panels";
import { useSurface } from "../panels";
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
          submit: p.submit,
        })
      : null,
    70,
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
  const { open, origin, source, find, close } = p;
  const service = source?.service;
  const native = service === "Obsidian" || service === "Slack";
  const dual = service ? service.toLowerCase() !== origin.toLowerCase() : false;
  const label = `${provenanceLabel(origin)} · ${relativeTime(p.createdAt)}`;
  const rows: Item[] = [];
  if (source?.url) {
    const url = source.url;
    rows.push({
      label: native
        ? `Open in ${service}`
        : service === "Gmail"
          ? "Open email in Gmail"
          : service === "Web"
            ? `Open ${new URL(url).host}`
            : "Open original conversation",
      run: () => {
        close();
        window.open(url, "_blank", "noopener,noreferrer");
      },
    });
  }
  rows.push({
    label: dual ? `By ${origin}` : `Find all notes from ${origin}`,
    run: () => find(`from:${sourceValue(origin)}`),
  });
  if (dual && service)
    rows.push({
      label: `From ${service}`,
      run: () => find(`source:${service.toLowerCase()}`),
    });
  useSurface(open ? { title: label, close, rows } : null, 60);
  return null;
}

export const linksViews = {
  linkEdit: LinkEdit,
  nodePaste: NodePaste,
  embedPaste: EmbedPaste,
  embedPermission: EmbedPermission,
  provenance: Provenance,
} satisfies Partial<NativeViewComponents>;
