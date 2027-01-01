// The Edit Link popover (bracket reveal). The URL half of a link
// never expands into the line -- editing it happens HERE, opened from the
// link actions or the `(✎)` chip of a revealed link.
// URL, title, and display tiles share one draft, committed only on Done.
//
// Write-back captures the source and clicked range at open time. If the line
// changes underneath it (e.g. another device), Done drops the edit
// rather than guessing which occurrence the user meant.

import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { hasNativeHost, NativeView, type NativeRect } from "@/host/native";
import {
  EmbedIcon,
  ExternalLinkIcon,
  LinkIcon,
  PencilIcon,
  TextIcon,
} from "@/lib/icons";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  Input,
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
  ToggleGroup,
  ToggleGroupItem,
  MenuSheetContent,
} from "@/plugins/kit";

import type { NodeCommands } from "../../components/node-commands";
import type { PluginContext } from "../types";

import {
  setCaretOffset,
  setSelectionOffsets,
} from "../../components/inline-code";
import { useDismissable } from "../../components/use-dismissable";
import { splitAttachments } from "../../data/attachment-references";
import {
  getEditorFeatures,
  useEditorFeatures,
} from "../../data/editor-features";
import { embedResource } from "../../data/embed-providers";
import {
  decodeLinkLabel,
  encodeUrlForMarkdown,
  sanitizeLinkLabel,
} from "../../data/links";
import { getTreeIndex } from "../../data/tree-store";
import { useIsMobile } from "../../hooks/use-mobile";
import { requestPermission } from "../embeds/permission";
import { cancelNodeUnfurl, deferLinkTitles, unfurlNodeLinks } from "./unfurl";

type DisplayAs = "link" | "plain" | "embed";

declare module "@/host/native" {
  interface NativeViews {
    linkEdit: {
      open: boolean;
      url: string;
      label: string;
      display: DisplayAs;
      /** Creation focuses the URL; editing follows the current display mode. */
      focus?: "label" | "url";
      showChoices: boolean;
      canEmbed: boolean;
      supportsEmbed: boolean;
      mirrorCount: number;
      disabled: boolean;
      setUrl: (value: string) => void;
      setLabel: (value: string) => void;
      setDisplay: (value: DisplayAs) => void;
      /** The caret offset to continue typing from, when a link was added. */
      submit: () => number | void;
      close: () => void;
    };
    linkActions: {
      href: string;
      rect: NativeRect;
      visit: () => void;
      edit: () => void;
      close: () => void;
    };
  }
}

export function openLinkActions(
  anchor: HTMLAnchorElement,
  ctx: PluginContext,
  visit: () => void,
  edit: () => void,
): void {
  // Called from a tap, so the host is installed by now.
  if (hasNativeHost()) {
    const close = () => ctx.openOverlay(null);
    const box = anchor.getBoundingClientRect();
    ctx.openOverlay(
      <NativeView
        name="linkActions"
        model={{
          href: anchor.href,
          rect: { x: box.x, y: box.y, width: box.width, height: box.height },
          visit: () => {
            close();
            visit();
          },
          edit: () => {
            close();
            edit();
          },
          close,
        }}
      />,
    );
    return;
  }
  ctx.openOverlay(
    <DropdownMenu
      open
      modal={false}
      onOpenChange={(open, details) => {
        if (open) return;
        ctx.openOverlay(null);
        if (details.reason === "escape-key")
          anchor.focus({ preventScroll: true });
      }}
    >
      <DropdownMenuContent
        anchor={anchor}
        appearance="touch"
        className="w-44"
        aria-label="Link actions"
        finalFocus={false}
      >
        <DropdownMenuGroup className="pointer-coarse:*:py-3">
          <DropdownMenuItem onClick={visit}>
            <ExternalLinkIcon /> Open link
          </DropdownMenuItem>
          <DropdownMenuItem
            closeOnClick={false}
            onClick={() => {
              ctx.openOverlay(null);
              edit();
            }}
          >
            <PencilIcon /> Edit link
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

/** Build the edited token and splice it over the old one in the node's LIVE
 *  text (read at submit time, not open time -- the user may have typed since).
 *  A mirror row edits its SOURCE node (`mirrorOf`), matching where the text
 *  lives. Display conversions use the existing kind command and leave children
 *  untouched. */
function submitLinkEdit(
  nodeId: string,
  oldToken: string,
  label: string,
  url: string,
  mutations: NodeCommands,
  display: DisplayAs,
  range: { source: string; start: number; end: number },
): { before: string; text: string; nodeId: string } | undefined {
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return;
  const safeLabel = sanitizeLinkLabel(label) || sanitizeLinkLabel(trimmedUrl);
  const index = getTreeIndex();
  const clicked = index.byId.get(nodeId);
  const targetId = clicked?.mirrorOf ?? nodeId;
  const node = index.byId.get(targetId);
  if (!node) return;
  const parts = splitAttachments(node.text);
  const before = parts.text + parts.attachments;
  if (
    before !== range.source ||
    before.slice(range.start, range.end) !== oldToken
  )
    return;
  const wholeNode = before.trim() === oldToken.trim();
  if (
    display === "embed" &&
    (!wholeNode ||
      (!getEditorFeatures().embeds && node.kind !== "embed") ||
      !embedResource(trimmedUrl))
  )
    return;
  const newToken =
    display === "link"
      ? `[${safeLabel}](${encodeUrlForMarkdown(trimmedUrl)})`
      : trimmedUrl;
  const text =
    before.slice(0, range.start) + newToken + before.slice(range.end);
  cancelNodeUnfurl(targetId, range);
  if (display === "embed" || node.kind === "embed") {
    if (!wholeNode) return;
    mutations.onSetKind(targetId, display === "embed" ? "embed" : null, text);
  } else if (text !== before) mutations.onTextChange(targetId, text);
  return { before, text, nodeId: targetId };
}

/** Mount the popover through the overlay host (the same thin `ctx.openOverlay`
 *  the tag color picker uses). Lives here so the plugin's index stays JSX-free. */
export function openLinkEditPopover(
  args: {
    nodeId: string;
    token: string;
    source: string;
    start: number;
    end: number;
    label: string;
    url: string;
    x: number;
    y: number;
    restoreFocus?: () => void;
  },
  ctx: PluginContext,
): void {
  const index = getTreeIndex();
  const clicked = index.byId.get(args.nodeId);
  const node = index.byId.get(clicked?.mirrorOf ?? args.nodeId);
  const standalone = node?.text.trim() === args.token.trim();
  const label = decodeLinkLabel(args.label);
  const display: DisplayAs =
    node?.kind === "embed"
      ? "embed"
      : args.token.startsWith("[")
        ? "link"
        : "plain";
  const close = () => {
    ctx.openOverlay(null);
    requestAnimationFrame(() => {
      // An outside-pointerdown dismiss may have already focused another
      // bullet; restoring would steal the caret from where the user clicked.
      if (document.activeElement?.closest(".node-text")) return;
      args.restoreFocus?.();
    });
  };
  ctx.openOverlay(
    <LinkEditPopover
      nodeId={node?.id ?? args.nodeId}
      label={
        args.label === args.url || encodeUrlForMarkdown(label) === args.url
          ? ""
          : label
      }
      url={args.url}
      x={args.x}
      y={args.y}
      display={display}
      canEmbed={standalone}
      mirrorCount={
        index.mirrorsBySource.get(node?.id ?? args.nodeId)?.length ?? 0
      }
      onSubmit={(label, url, display) => {
        const live = getTreeIndex().byId.get(node?.id ?? args.nodeId);
        if (live?.kind !== node?.kind) return;
        const write = submitLinkEdit(
          args.nodeId,
          args.token,
          label,
          url,
          ctx.mutations,
          display,
          args,
        );
        if (!write) return;
        if (display === "link" && (!label.trim() || label === url.trim()))
          unfurlNodeLinks(
            write.nodeId,
            write.before.slice(0, args.start) + write.before.slice(args.end),
            write.text,
            ctx,
          );
        if (
          display === "embed" &&
          getEditorFeatures().embeds &&
          !getEditorFeatures().externalEmbeds
        )
          queueMicrotask(() => requestPermission(ctx));
      }}
      onClose={close}
    />,
  );
}

/** CREATE a link over a selection: build `[label](url)` and splice it
 *  into the node's LIVE text at the captured range. Verbatim-safe like
 *  submitLinkEdit -- if the line is unchanged since the popover opened we splice
 *  by offset, otherwise we fall back to the first occurrence of the selected
 *  text; if neither matches (the line was edited out from under us) the create
 *  is dropped rather than corrupting the line. No url = no link (Cancel-like).
 *  Like a pasted link, the new link is followed by a space, so a caret placed
 *  past it leaves the link folded instead of showing its source. */
function submitLinkCreate(
  args: {
    nodeId: string;
    source: string;
    start: number;
    end: number;
    selText: string;
  },
  label: string,
  url: string,
  mutations: NodeCommands,
): { before: string; text: string; caret: number } | undefined {
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return;
  const safeLabel = sanitizeLinkLabel(label) || sanitizeLinkLabel(trimmedUrl);
  const token = `[${safeLabel}](${encodeUrlForMarkdown(trimmedUrl)})`;
  const stored = getTreeIndex().byId.get(args.nodeId)?.text;
  if (stored == null) return;
  const parts = splitAttachments(stored);
  const current = parts.text + parts.attachments;

  let start = -1;
  let end = -1;
  if (current === args.source) {
    start = args.start;
    end = args.end;
  } else if (args.selText) {
    start = parts.text.indexOf(args.selText);
    end = start + args.selText.length;
  }
  if (start < 0) return;
  const gap = /^\s/.test(parts.text.slice(end)) ? "" : " ";
  const next = current.slice(0, start) + token + gap + current.slice(end);
  mutations.onTextChange(args.nodeId, next);
  return { before: current, text: next, caret: start + token.length + 1 };
}

/** Open the create-link popover prefilled with the selected text as the label
 *  and an empty url, positioned at the selection, with the url focused. Reuses
 *  LinkEditPopover so create + edit share one UI. Closing it returns to `el`:
 *  past the new link after Done, or to the old selection after a cancel. */
export function openLinkCreatePopover(
  args: {
    nodeId: string;
    source: string;
    start: number;
    end: number;
    selText: string;
    el: HTMLElement;
    backward?: boolean;
    x: number;
    y: number;
  },
  ctx: PluginContext,
): void {
  let caret: number | undefined;
  const close = () => {
    ctx.openOverlay(null);
    requestAnimationFrame(() => {
      const { el } = args;
      const focused = document.activeElement?.closest(".node-text");
      // A press outside may already have put the caret somewhere. After Done
      // a closing sheet hands focus back to `el`, which still needs its caret.
      if (focused && (caret === undefined || focused !== el)) return;
      if (!el.isConnected) return;
      el.focus({ preventScroll: true });
      if (caret === undefined)
        setSelectionOffsets(el, args.start, args.end, args.backward);
      else setCaretOffset(el, caret);
    });
  };
  ctx.openOverlay(
    <LinkEditPopover
      nodeId={args.nodeId}
      label={args.selText}
      url=""
      focus="url"
      portalContainer={
        document.activeElement?.closest<HTMLElement>('[role="dialog"]') ??
        undefined
      }
      x={args.x}
      y={args.y}
      onSubmit={(label, url) => {
        const write = submitLinkCreate(args, label, url, ctx.mutations);
        if (!write) return;
        unfurlNodeLinks(args.nodeId, write.before, write.text, ctx);
        caret = write.caret;
        return caret;
      }}
      onClose={close}
    />,
  );
}

/**
 * The popover itself: anchored below the clicked link (fixed, clamped on
 * screen), dismissed on outside pointerdown or Escape, submitted on Done or
 * Enter. Opened through ctx.openOverlay (the same thin host as the tag color
 * picker), so it owns its own positioning + dismiss on desktop. Below 768px,
 * the shared native sheet owns gestures, keyboard accommodation and dismissal.
 */
function LinkEditPopover({
  nodeId,
  label: initialLabel,
  url: initialUrl,
  x,
  y,
  display: initialDisplay = "link",
  canEmbed = false,
  mirrorCount = 0,
  focus,
  portalContainer,
  onSubmit,
  onClose,
}: {
  nodeId: string;
  label: string;
  url: string;
  x: number;
  y: number;
  display?: DisplayAs;
  canEmbed?: boolean;
  mirrorCount?: number;
  /** Creation focuses the URL; editing follows the current display mode. */
  focus?: "label" | "url";
  /** Keep a capture's link form inside its dialog's focus trap. */
  portalContainer?: HTMLElement;
  onSubmit: (label: string, url: string, display: DisplayAs) => number | void;
  onClose: () => void;
}) {
  useLayoutEffect(() => deferLinkTitles(nodeId), [nodeId]);
  const ref = useRef<HTMLFormElement | null>(null);
  const [label, setLabel] = useState(initialLabel);
  const [url, setUrl] = useState(initialUrl);
  const [display, setDisplay] = useState(initialDisplay);
  const mobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(true);
  const pendingSubmit = useRef<{
    label: string;
    url: string;
    display: DisplayAs;
  } | null>(null);
  const prefs = useEditorFeatures();
  const id = useId();
  const supportsEmbed = canEmbed && !!embedResource(url);
  const showChoices = prefs.ready && prefs.embeds && !!initialUrl;
  const focusField = focus ?? (display === "link" ? "label" : "url");
  const doneDisabled =
    !url.trim() ||
    (display === "embed" &&
      ((!prefs.embeds && initialDisplay !== "embed") || !supportsEmbed));
  // Creation is ready for typing a URL. Editing opens display choices without
  // summoning a touch keyboard, preserving the unified editor's behavior.
  // The native sheet's fields own keyboard focus instead.
  const focusProps = (field: "label" | "url") =>
    hasNativeHost()
      ? {}
      : {
          autoFocus: !mobile && field === focusField,
          "data-sheet-autofocus": mobile && focus === field ? true : undefined,
        };

  useDismissable(ref, onClose, !mobile);
  const close = () => {
    if (mobile) setSheetOpen(false);
    else onClose();
  };
  const submit = () => {
    // Finish the sheet's exit before a conversion opens its permission dialog;
    // closing the sheet would otherwise close that dialog too. A native shell
    // draws its own sheet and hands the keyboard back to the bullet when that
    // one is gone, so the bullet needs a link now.
    const caret =
      mobile && (!hasNativeHost() || display === "embed")
        ? void (pendingSubmit.current = { label, url, display })
        : onSubmit(label, url, display);
    close();
    return caret;
  };

  const left = Math.max(8, Math.min(x - 160, window.innerWidth - 328));
  const top = Math.max(
    8,
    Math.min(y, window.innerHeight - (showChoices ? 330 : 210)),
  );

  const form = (
    <form
      ref={ref}
      role={mobile ? undefined : "dialog"}
      aria-label={mobile ? undefined : "Edit link"}
      data-link-edit-popover
      className={
        mobile
          ? // The package sheet's content has no inset; keep fields off its
            // edges and Done clear of its rounded bottom corner.
            "flex flex-col gap-4 px-5 pt-1 pb-5"
          : "fixed z-50 flex max-h-[calc(100dvh-1rem)] w-80 max-w-[calc(100vw-1rem)] flex-col gap-3 overflow-y-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-md motion-safe:animate-in motion-safe:duration-100 motion-safe:fade-in-0 motion-safe:zoom-in-95"
      }
      style={
        mobile
          ? undefined
          : { left, top, transformOrigin: `${x - left}px ${y - 6 - top}px` }
      }
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor={`${id}-url`}>URL</FieldLabel>
          <Input
            id={`${id}-url`}
            className={mobile ? "min-h-11" : undefined}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label="Link URL"
            placeholder="https://…"
            inputMode="url"
            spellCheck={false}
            {...focusProps("url")}
          />
        </Field>
        {showChoices && (
          <Field>
            <FieldLabel id={`${id}-display`}>Display as</FieldLabel>
            <ToggleGroup
              aria-labelledby={`${id}-display`}
              value={[display]}
              onValueChange={(values) => {
                const value = values[0];
                if (value === "link" || value === "plain" || value === "embed")
                  setDisplay(value);
              }}
              variant="selection"
              className="w-full forced-colors:[&_[aria-pressed=true]]:outline-2 forced-colors:[&_[aria-pressed=true]]:outline-solid forced-colors:[&_button:focus-visible]:outline-double"
              spacing={2}
            >
              <ToggleGroupItem
                value="link"
                className="h-16 min-w-0 flex-1 flex-col gap-1"
              >
                <LinkIcon />
                Link Title
              </ToggleGroupItem>
              <ToggleGroupItem
                value="plain"
                className="h-16 min-w-0 flex-1 flex-col gap-1"
              >
                <TextIcon />
                Plain URL
              </ToggleGroupItem>
              <ToggleGroupItem
                value="embed"
                disabled={!supportsEmbed}
                aria-describedby={
                  !supportsEmbed ? `${id}-embed-help` : undefined
                }
                className="h-16 min-w-0 flex-1 flex-col gap-1"
              >
                <EmbedIcon />
                Embed
              </ToggleGroupItem>
            </ToggleGroup>
            {!supportsEmbed && (
              <FieldDescription id={`${id}-embed-help`}>
                {canEmbed
                  ? "This URL doesn’t support embeds."
                  : "Embed needs a node with only one URL, without surrounding text."}
              </FieldDescription>
            )}
          </Field>
        )}
        <Field data-disabled={display !== "link"}>
          <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
          <Input
            id={`${id}-title`}
            className={mobile ? "min-h-11" : undefined}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            aria-label="Link text"
            placeholder="Use the page title"
            disabled={display !== "link"}
            {...focusProps("label")}
            onFocus={(e) => e.currentTarget.select()}
          />
        </Field>
      </FieldGroup>
      {mirrorCount > 0 && (
        <p className="text-xs text-muted-foreground">
          Changes all {mirrorCount + 1} instances
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={mobile ? "min-h-11" : undefined}
          onClick={close}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          className={mobile ? "min-h-11" : undefined}
          disabled={doneDisabled}
        >
          Done
        </Button>
      </div>
    </form>
  );
  return (
    <>
      <NativeView
        name="linkEdit"
        model={{
          open: sheetOpen,
          url,
          setUrl,
          label,
          setLabel,
          focus,
          display,
          setDisplay,
          showChoices,
          canEmbed,
          supportsEmbed,
          mirrorCount,
          disabled: doneDisabled,
          close,
          submit,
        }}
      />
      {mobile ? (
        <MenuSheetContent
          title={focus === "url" ? "Add link" : "Edit link"}
          isOpen={sheetOpen}
          onOpenChange={setSheetOpen}
          onAfterClose={() => {
            const draft = pendingSubmit.current;
            if (draft) onSubmit(draft.label, draft.url, draft.display);
            onClose();
          }}
        >
          {form}
        </MenuSheetContent>
      ) : (
        createPortal(form, portalContainer ?? document.body)
      )}
    </>
  );
}
