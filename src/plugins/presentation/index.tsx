import { useParams } from "@tanstack/react-router";
import { useReducedMotion } from "motion/react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { hasNativeHost, NativeView } from "@/host/native";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CollapseIcon,
  ExpandIcon,
  PlayIcon,
  SettingsIcon,
} from "@/lib/icons";

import type { PluginContext } from "../types";
import type { Point, Step } from "./deck";

import { BulletGlyph, TitleGlyph } from "../../components/bullet-glyph";
import { decorate } from "../../components/inline-code";
import { MirrorBadge } from "../../components/mirror-chrome";
import { NodeDecorations } from "../../components/NodeDecorations";
import { visibleAttachments } from "../../data/attachment-references";
import { getNodeActionBridge } from "../../data/command-bridge";
import {
  type PresentationDisplay as Display,
  setPresentationOption,
  useEditorFeatures,
} from "../../data/editor-features";
import { isQuoteText } from "../../data/quote";
import { SPOILER_PATTERN } from "../../data/spoiler";
import { useNode } from "../../data/tree-store";
import { getViewFilter, getViewIsHidden } from "../../data/view-state";
import { useIsMobile } from "../../hooks/use-mobile";
import { cn } from "../../lib/utils";
import { EmbedBody } from "../embeds";
import {
  ActionButton,
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogTitle,
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
  Switch,
} from "../kit";
import { usePluginChrome } from "../registry";
import { definePlugin } from "../types";
import { buildDeck } from "./deck";

export const displayOptions = [
  ["origins", "Source icons", "Which AI or app created a node"],
  ["mirrors", "Mirror counts", "How many places a node appears in"],
  ["parent", "Parent", "A link above the title to zoom out"],
  ["progress", "Progress", "Current step and total steps"],
  ["brand", "Dotflowy logo", "A link to dotflowy.com"],
] as const;

declare module "@/host/native" {
  interface NativeViews {
    presentationSettings: {
      open: boolean;
      display: Display;
      setDisplay: (key: keyof Display, checked: boolean) => void;
      close: () => void;
    };
    slides: {
      /** Current slide index. */
      at: number;
      total: number;
      progress: boolean;
      last: boolean;
      detour: boolean;
      into: boolean;
      out: boolean;
      close: () => void;
      openSettings: () => void;
      previous: () => void;
      advance: () => void;
    };
  }
}

function PresentationSettings({
  display,
  setDisplay,
  open,
  onOpenChange,
}: {
  display: Display;
  setDisplay: (key: keyof Display, checked: boolean) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <NativeView
        name="presentationSettings"
        model={{
          open,
          display,
          setDisplay,
          close: () => onOpenChange(false),
        }}
      />
      <ResponsivePopover
        title="Presentation settings"
        open={open}
        onOpenChange={onOpenChange}
      >
        <ResponsivePopoverTrigger
          type="button"
          aria-label="Presentation settings"
          className={cn(
            buttonVariants({ variant: "ghost", size: "icon" }),
            "ms-auto size-11 rounded-full",
          )}
        >
          <SettingsIcon />
        </ResponsivePopoverTrigger>
        <ResponsivePopoverContent
          align="end"
          className="md:w-80 md:rounded-2xl"
          aria-label="Presentation settings"
        >
          <div className="px-5 py-1 md:px-2">
            <h3 className="mb-2 text-sm font-semibold">
              Show in presentations
            </h3>
            {displayOptions.map(([key, label, description]) => (
              <label
                key={key}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2 text-sm"
              >
                <span>
                  {label}
                  <span
                    id={`present-${key}`}
                    className="block text-xs text-muted-foreground"
                  >
                    {description}
                  </span>
                </span>
                <Switch
                  aria-label={label}
                  aria-describedby={`present-${key}`}
                  checked={display[key]}
                  onCheckedChange={(checked) => setDisplay(key, checked)}
                />
              </label>
            ))}
          </div>
        </ResponsivePopoverContent>
      </ResponsivePopover>
    </>
  );
}

function SlideNode({
  point,
  display,
  getCtx,
  heading = false,
  zoom,
  upcoming = false,
}: {
  point: Point;
  display: Display;
  getCtx: () => PluginContext;
  heading?: boolean;
  zoom?: () => void;
  upcoming?: boolean;
}) {
  const { ordinal, links } = point;
  const state = point.node.isTask
    ? point.node.completed
      ? "Completed task"
      : "Incomplete task"
    : point.node.completed
      ? "Completed"
      : "";
  const label = state ? `${point.label}, ${state}` : point.label;
  const node =
    !display.origins && point.node.origin
      ? { ...point.node, origin: null }
      : point.node;
  const position = heading ? "title" : "row";
  const { slotsByPosition } = usePluginChrome();
  const numberStyle: React.CSSProperties & { "--number-width"?: string } = {
    "--number-width":
      ordinal === undefined ? undefined : `${String(ordinal).length + 1}ch`,
  };
  const mirrors = display.mirrors ? point.mirrorCount : 0;
  const glyph = { kind: node.kind, quote: isQuoteText(node.text), ordinal };
  const text = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    // Supply frozen labels before the widgets connect and mount their React roots.
    const draft = document.createElement("span");
    const source = node.text.replace(
      new RegExp(SPOILER_PATTERN, "g"),
      "||[spoiler]||",
    );
    decorate(draft, source || "Untitled", null, false);
    // Slides have no attachment body. Append labels as text, never active links.
    for (const { match } of visibleAttachments(source)) {
      draft.append(
        (draft.hasChildNodes() ? " · " : "") + (match[1] || "Image"),
      );
    }
    for (const chip of draft.querySelectorAll<HTMLElement>(
      "[data-node-link]",
    )) {
      chip.dataset.props = JSON.stringify({
        snapshotLabel: links.get(chip.dataset.nodeLink!) ?? null,
      });
    }
    text.current!.replaceChildren(...draft.childNodes);
  }, [node.text, slotsByPosition, links]);
  const Frame = heading ? DialogTitle : "div";
  return (
    <>
      <Frame
        className={heading ? "zoomed-title" : "outline-row"}
        aria-label={heading ? label : undefined}
        data-faded={!heading && point.faded}
        data-context={!heading && point.context}
        style={numberStyle}
      >
        {!heading && (
          <span
            className="bullet"
            inert
            style={
              upcoming
                ? {
                    backgroundColor:
                      "color-mix(in oklab,var(--mirror-source) 20%,transparent)",
                  }
                : undefined
            }
          >
            <BulletGlyph
              {...glyph}
              completed={node.completed}
              hasChildren={!!zoom}
              collapsed={!!zoom}
            />
          </span>
        )}
        <span className="row-body" inert>
          {slotsByPosition.get(`${position}:before-text`)?.map((slot) => (
            <Fragment key={slot.id}>{slot.render(node, getCtx)}</Fragment>
          ))}
          {heading && <TitleGlyph {...glyph} />}
          {mirrors > 0 && <MirrorBadge sourceId={node.id} count={mirrors} />}
          <span
            ref={text}
            className={heading ? "node-text zoomed-title-text" : "node-text"}
            data-branch={heading || zoom ? point.start : undefined}
            data-kind={node.kind ?? undefined}
            data-completed={node.completed}
          />
        </span>
        <span inert className="contents">
          <NodeDecorations
            node={node}
            position={`${position}:after-text`}
            getCtx={getCtx}
          />
        </span>
        {zoom ? (
          <ActionButton
            className="absolute inset-0 cursor-pointer rounded-sm"
            aria-label={`Zoom into ${label}`}
            onClick={zoom}
          />
        ) : !heading ? (
          <span className="sr-only">{label}</span>
        ) : null}
      </Frame>
      {node.kind === "embed" && (
        <div className="node-body-slot">
          <EmbedBody node={node} />
        </div>
      )}
    </>
  );
}

function Presentation({
  steps,
  getCtx,
  close,
}: {
  steps: Step[];
  getCtx: () => PluginContext;
  close: () => void;
}) {
  const [at, setAt] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hideControls, setHideControls] = useState(false);
  const prefs = useEditorFeatures();
  const [selection, setSelection] = useState<Display | null>(null);
  const display = selection ?? prefs.presentation;
  function setDisplay(key: keyof Display, checked: boolean) {
    setSelection({ ...display, [key]: checked });
    void setPresentationOption(key, checked).catch(() =>
      toast.error(
        "Couldn’t save this setting. It only applies to this presentation.",
      ),
    );
  }
  const [detours, setDetours] = useState<{ from: number; branch: Point }[]>([]);
  const detour = detours.at(-1);
  const { title, count, parent } = steps[at]!;
  const back = detour?.branch === title ? detour.from : parent;
  const last = at === (detour?.branch.end ?? steps.length - 1);
  const next = last ? null : steps[at + 1]!.title;
  const into = next && next !== title && next.start === at + 1;
  const out = next && next !== title && !into;
  const touch = useRef<React.Touch | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const reduce = useReducedMotion();
  const origin = useRef<{ top: number; adding: boolean } | null>(null);
  const animations = useRef<Animation[]>([]);
  const transition = useRef<ViewTransition | null>(null);
  const previousTitle = useRef(title);
  const native = hasNativeHost();

  function go(to: number, path = detours) {
    const destination = steps[to]!;
    const update = () => {
      setDetours(path);
      setAt(to);
    };
    transition.current?.skipTransition();
    transition.current = null;
    const article = body.current!.querySelector("article")!;
    article.querySelector(".vt-morph")?.classList.remove("vt-morph");
    if (!reduce && destination.title === title) {
      origin.current = {
        top: article.getBoundingClientRect().top,
        adding: to > at,
      };
    }
    for (const animation of animations.current) animation.cancel();
    animations.current = [];
    if (
      reduce ||
      destination.title === title ||
      !document.startViewTransition
    ) {
      update();
      return;
    }
    // The deeper title is the same node on both sides of the zoom. Name its
    // text only, just as the editor does when navigating between routes.
    const branch = Math.max(title.start, destination.title.start);
    function markPivot() {
      const pivot = article.querySelector(`[data-branch="${branch}"]`);
      pivot?.scrollIntoView({ block: "nearest" });
      pivot?.classList.add("vt-morph");
    }
    markPivot();
    const swap = () => {
      if (transition.current !== zoom) return;
      flushSync(update);
      markPivot();
    };
    const zoom = document.startViewTransition(
      CSS.supports("selector(:active-view-transition-type(zoom))")
        ? { types: ["zoom"], update: swap }
        : swap,
    );
    transition.current = zoom;
    void zoom.finished.then(() => {
      if (transition.current !== zoom) return;
      transition.current = null;
      article.querySelector(".vt-morph")?.classList.remove("vt-morph");
    });
  }

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (document.activeElement === document.body) forward.current?.focus();
    const target =
      previousTitle.current === title && count > 0
        ? el.querySelector("article > :last-child")
        : el.querySelector("[data-current]");
    previousTitle.current = title;
    if (target) target.scrollIntoView({ block: "nearest" });
    else el.scrollTop = 0;
    const from = origin.current;
    origin.current = null;
    if (!from) return;
    const article = el.querySelector("article")!;
    const rect = article.getBoundingClientRect();
    const dy = (from.top - rect.top) / (rect.width / article.offsetWidth);
    const reveal = { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
    animations.current.push(
      article.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
        reveal,
      ),
    );
    if (from.adding) {
      animations.current.push(
        article.lastElementChild!.animate(
          [
            { opacity: 0, transform: "translateY(-0.35em)" },
            { opacity: 1, transform: "none" },
          ],
          reveal,
        ),
      );
    }
  }, [at, title, count]);
  function returnToParent() {
    if (back === null) return;
    go(back, detour?.branch === title ? detours.slice(0, -1) : detours);
  }
  function advance() {
    if (!last) go(at + 1);
    else if (detour) returnToParent();
  }
  function previous() {
    if (at === detour?.branch.start) returnToParent();
    else if (at) go(at - 1);
  }
  return (
    <>
      <NativeView
        name="slides"
        model={{
          at,
          total: steps.length,
          progress: display.progress,
          last,
          detour: !!detour,
          into: !!into,
          out: !!out,
          close,
          openSettings: () => setSettingsOpen(true),
          previous,
          advance,
        }}
      />
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          data-native-panel={native ? "" : undefined}
          showCloseButton={false}
          animate={false}
          initialFocus={forward}
          onPointerMove={
            hideControls ? () => setHideControls(false) : undefined
          }
          onPointerDown={() => setHideControls(false)}
          className="h-dvh max-w-none grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-none bg-background p-0 text-foreground sm:max-w-none"
          onKeyDown={(e) => {
            if (settingsOpen || e.altKey || e.metaKey || e.ctrlKey) return;
            if (e.key === "ArrowRight" || e.key === "PageDown") advance();
            else if (e.key === "ArrowLeft" || e.key === "PageUp") previous();
            else return;
            body.current?.focus({ preventScroll: true });
            setHideControls(true);
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {native && (
            <style>
              {
                "[data-native-panel]:has([data-presentation]){background:var(--background)!important}[data-presentation] [data-slot=dialog-title].zoomed-title{display:flex!important}"
              }
            </style>
          )}
          <div
            data-native-action={native ? "" : undefined}
            className="presentation-toolbar flex items-center justify-between gap-1 px-3 pt-[max(env(safe-area-inset-top),12px)] text-muted-foreground sm:gap-3 sm:px-7"
          >
            {display.brand && (
              <div className="group/brand flex shrink-0 items-center ps-2">
                <a
                  href="https://dotflowy.com"
                  target="_blank"
                  rel="noreferrer"
                  className="flex h-11 items-center opacity-75 hover:opacity-100"
                >
                  <img
                    src="/logo-light.svg"
                    className="h-5 dark:invert"
                    alt="Dotflowy"
                  />
                </a>
                <Button
                  variant="ghost"
                  className="pointer-events-none size-11 rounded-full opacity-0 group-hover/brand:pointer-events-auto group-hover/brand:opacity-100 focus-visible:opacity-100 motion-safe:transition-opacity"
                  aria-label="Hide Dotflowy logo"
                  onClick={() => {
                    setDisplay("brand", false);
                    forward.current?.focus();
                  }}
                >
                  <CloseIcon />
                </Button>
              </div>
            )}
            <PresentationSettings
              display={display}
              setDisplay={setDisplay}
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
            />
            <Button
              variant="ghost"
              className="h-11 rounded-full px-4"
              onClick={close}
            >
              Exit <CloseIcon />
            </Button>
          </div>
          <div
            ref={body}
            tabIndex={-1}
            data-presentation=""
            style={native ? { gridRow: 2 } : undefined}
            className="flex touch-pan-y touch-pinch-zoom flex-col overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
            aria-live="polite"
            onTouchStart={(e) => {
              touch.current = e.touches.length === 1 ? e.touches[0]! : null;
            }}
            onTouchEnd={(e) => {
              const start = touch.current;
              touch.current = null;
              if (!start) return;
              const end = e.changedTouches[0]!;
              const dx = end.clientX - start.clientX;
              if (
                Math.abs(dx) >
                Math.max(50, Math.abs(end.clientY - start.clientY) * 1.5)
              ) {
                if (dx < 0) advance();
                else previous();
              }
            }}
          >
            <article className="mx-auto my-auto w-full max-w-2xl [zoom:1.1] px-[5%] py-8 wrap-anywhere sm:[zoom:1.4] lg:[zoom:1.75] xl:[zoom:2]">
              {display.parent && back !== null && (
                <Button
                  variant="link"
                  className="flex h-7 max-w-full gap-1 border-0 px-2 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-11"
                  onClick={returnToParent}
                >
                  <span className="truncate">{steps[back]!.title.label}</span>
                  <ChevronRightIcon className="size-3" />
                </Button>
              )}
              <SlideNode
                point={title}
                display={display}
                key={title.start}
                heading
                getCtx={getCtx}
              />
              {title.children.slice(0, count).map((child, i) => {
                const branch = child.children.length > 0;
                return (
                  <div
                    key={`${title.start}:${i}`}
                    data-current={
                      child === next || (!into && i === count - 1)
                        ? ""
                        : undefined
                    }
                  >
                    <SlideNode
                      point={child}
                      display={display}
                      getCtx={getCtx}
                      upcoming={child === next}
                      zoom={
                        branch
                          ? () =>
                              go(child.start, [
                                ...detours,
                                { from: at, branch: child },
                              ])
                          : undefined
                      }
                    />
                  </div>
                );
              })}
            </article>
          </div>
          <div
            data-native-action={native ? "" : undefined}
            className="flex items-center gap-2 px-4 pb-[max(env(safe-area-inset-bottom),16px)] sm:px-8 sm:pb-7"
          >
            <span className="me-auto text-muted-foreground tabular-nums">
              {display.progress && `${at + 1} / ${steps.length}`}
            </span>
            <div
              onFocus={() => setHideControls(false)}
              className={cn(
                "flex items-center gap-2 motion-safe:transition-opacity",
                hideControls && "pointer-events-none opacity-0",
              )}
            >
              <Button
                variant="outline"
                aria-label="Previous"
                className="size-11 rounded-full"
                disabled={!at}
                onClick={previous}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                ref={forward}
                className="h-11 min-w-28 rounded-full"
                onClick={last && !detour ? close : advance}
              >
                {last ? (
                  detour ? (
                    "Return"
                  ) : (
                    "Finish"
                  )
                ) : into ? (
                  <>
                    Zoom in <ExpandIcon />
                  </>
                ) : out ? (
                  <>
                    Zoom out <CollapseIcon />
                  </>
                ) : (
                  <>
                    Next <ChevronRightIcon />
                  </>
                )}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function present(id: string, ctx: PluginContext, rowKey = id) {
  const steps = buildDeck(ctx.tree, rowKey, getViewIsHidden(), getViewFilter());
  ctx.openOverlay(
    <Presentation
      steps={steps}
      getCtx={() => ctx}
      close={() => ctx.openOverlay(null)}
    />,
  );
}

function PresentButton({ getCtx }: { getCtx: () => PluginContext }) {
  const { nodeId } = useParams({ strict: false });
  const page = useNode(nodeId ?? "");
  const mobile = useIsMobile();
  if (mobile || !page) return null;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title="Present this page"
      aria-label="Present this page"
      onClick={() => present(page.id, getCtx())}
    >
      <PlayIcon />
    </Button>
  );
}

const action = {
  id: "present",
  label: "Present",
  description:
    "Reveal this outline one point at a time, including folded branches",
  icon: PlayIcon,
  keywords: ["slides", "presentation", "reveal"],
};
export default definePlugin({
  id: "presentation",
  headerSlots: [
    {
      id: "present-page",
      render: (getCtx) => <PresentButton getCtx={getCtx} />,
    },
  ],
  commands: [{ ...action, available: () => true, run: present }],
  globalActions: () => [
    {
      ...action,
      label: "Present this page",
      mobileMenuLabel: "Present this page",
      available: (id) => id !== null,
      run: (id) => {
        const bridge = getNodeActionBridge();
        if (id && bridge) present(id, bridge.getCtx());
      },
    },
  ],
});
