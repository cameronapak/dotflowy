import { motion, useReducedMotion } from "motion/react";
import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { CircleCheckIcon, CloudOffIcon, RefreshIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

import type { PluginContext } from "../plugins/types";

import { offlineShell } from "../data/offline-shell";
import { getOutlineScroller } from "../data/outline-scroll";
import { useOfflineStatus } from "../data/save-failure";
import { usePluginChrome } from "../plugins/registry";
import { BackToFind } from "./node-switcher";
import { QueryFilterBar } from "./query-filter";
import { SelectionStatus } from "./selection-mode";

function OfflineStatus() {
  const status = useOfflineStatus();
  if (!status || status === "checking" || status === "reconnecting")
    return null;
  const syncing = status === "syncing";
  const synced = status === "synced";
  const Icon = synced ? CircleCheckIcon : syncing ? RefreshIcon : CloudOffIcon;
  const saving = "We’ll save edits on this device.";
  return (
    <div
      role="status"
      data-offline-status
      className="mx-auto flex max-w-180 flex-wrap items-start gap-x-2 px-6 py-2 text-sm leading-5 max-sm:px-4"
    >
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          syncing && "motion-safe:animate-spin",
        )}
      />
      <span className="font-medium">
        {synced ? "Synced" : syncing ? "Syncing…" : "Offline"}
      </span>
      {(status === "offline" || status === "saved") && (
        <span className="flex min-w-0 flex-1 basis-48 flex-wrap gap-x-1 wrap-anywhere text-muted-foreground">
          <span className="grid">
            {/* Reserve the wider message so a pause never moves the caret. */}
            <span aria-hidden className="invisible col-start-1 row-start-1">
              {saving}
            </span>
            <span className="col-start-1 row-start-1">
              {status === "saved" ? "Saved on this device." : saving}
            </span>
          </span>
          <span>Sync resumes automatically.</span>
        </span>
      )}
    </div>
  );
}

/**
 * Contextual chrome band below the main header. Plugin subheader slots render
 * here (the tag filter bar today). Collapses away entirely when every slot
 * renders no DOM (a slot may return a component that renders null — the band
 * keys off childElementCount, not the React element being non-null). Sticks
 * with the header as one unit. Border spans the full viewport (inner row is
 * centered like Header); animated height measures the shell so the border
 * isn't clipped.
 */
export function Subheader({ getCtx }: { getCtx?: () => PluginContext }) {
  const { subheaderSlots } = usePluginChrome();
  const reduceMotion = useReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [{ open, height, measured, snapOpen }, setBand] = useState({
    open: false,
    height: 0,
    measured: false,
    snapOpen: false,
  });
  const openRef = useRef(false);
  // While a `data-subheader-anchor-rows` child (touch selection's bar) opens or
  // closes the band, scroll the outline by each frame's height change so the
  // rows below stay where they are instead of sliding under the finger.
  const bandRef = useRef<HTMLDivElement>(null);
  const anchorRows = useRef({
    active: false,
    height: 0,
    carry: 0,
    offlineHeight: 0,
  });
  const followBand = useCallback((latest?: { height?: string | number }) => {
    const band = bandRef.current;
    const anchor = anchorRows.current;
    if (!band) return;
    // Mid-animation, Motion reports the height it is about to paint; the DOM
    // still holds the previous frame's. "auto" (reduced motion) is NaN here.
    const animated = Number(latest?.height);
    const height = Number.isFinite(animated) ? animated : band.offsetHeight;
    const scroller = anchor.active ? getOutlineScroller() : null;
    if (scroller) {
      // scrollTop snaps to whole pixels, so each frame's fractional step is
      // rounded. Carry what didn't move into the next frame; otherwise the
      // rounding adds up and the rows end a pixel or two from where they were.
      // A larger shortfall means the scroller hit its end; don't replay that.
      const want = height - anchor.height + anchor.carry;
      const before = scroller.scrollTop;
      scroller.scrollBy(0, want);
      const rest = want - (scroller.scrollTop - before);
      anchor.carry = Math.abs(rest) < 1 ? rest : 0;
    }
    anchor.height = height;
  }, []);
  // The band initially uses its natural document height until the layout effects
  // below measure it. That prevents a forced 0px frame whenever the editor (and
  // this subheader) remounts during a day switch. Once measured, later open/close
  // changes animate normally. Mount-time plugin chrome can explicitly keep the
  // first measured frame snapped with `data-subheader-snap-open`.

  // Kept as useCallback (not redundant despite React Compiler): it's a
  // dependency of the useLayoutEffects below, so oxlint's exhaustive-deps gate
  // (compiler-unaware) requires a stable identity. Removing it trips two
  // correctness errors. See react-doctor/react-compiler-no-manual-memoization.
  const measure = useCallback(() => {
    const content = contentRef.current;
    const shell = shellRef.current;
    if (!content || !shell) return;
    const has = Array.from(content.children).some((child) =>
      child.hasAttribute("data-subheader-shared")
        ? child.childElementCount > 0
        : true,
    );
    const shouldSnapOpen = Boolean(
      has &&
      !openRef.current &&
      content.querySelector("[data-subheader-snap-open]"),
    );
    openRef.current = has;
    // Anchor through the whole change: also on close, after the child is gone.
    // The band can take its new height in the same commit that adds the bar,
    // so correct against the height remembered from before it (this observer
    // callback runs before the frame paints).
    // offsetHeight on the bordered shell — scrollHeight on the inner row
    // clipped the bottom border under overflow-hidden.
    const nextHeight = has ? shell.offsetHeight : 0;
    const anchor = anchorRows.current;
    const offlineHeight =
      content.querySelector<HTMLElement>("[data-offline-status]")
        ?.offsetHeight ?? 0;
    if (offlineHeight !== anchor.offlineHeight) {
      const scroller = getOutlineScroller();
      const band = bandRef.current;
      const focused = scroller?.querySelector("[data-history-node-id]:focus");
      // At the top there's no scroll range to absorb a shrinking notice.
      // Hold its space until the writer leaves this bullet. Safari also needs
      // to keep its keyboard pan for the rest of this editing session.
      if (
        offlineShell &&
        band &&
        focused &&
        !scroller?.scrollTop &&
        offlineHeight < anchor.offlineHeight &&
        !band.hasAttribute("data-hold-offline-space")
      ) {
        band.setAttribute("data-hold-offline-space", "");
        band.style.minHeight = `${anchor.height}px`;
        focused.addEventListener(
          "blur",
          () => {
            band.removeAttribute("data-hold-offline-space");
            band.style.removeProperty("min-height");
          },
          { once: true },
        );
      }
      anchor.offlineHeight = offlineHeight;
      // Keep a scrolled passage still on disconnect/reconnect. At the top,
      // make room instead of scrolling the first bullet behind the notice.
      if (scroller && scroller.scrollTop > 0) {
        anchor.active =
          !focused ||
          !offlineHeight ||
          focused.getBoundingClientRect().top >=
            scroller.getBoundingClientRect().top + nextHeight - anchor.height;
      }
    }
    if (content.querySelector("[data-subheader-anchor-rows]"))
      anchor.active = true;
    followBand();
    setBand((current) => ({
      open: has,
      height: nextHeight,
      measured: true,
      // Keep the snap through repeated observer measurements until it has
      // painted; publishing these fields atomically prevents Motion from
      // observing an intermediate open=true/snap=false render.
      snapOpen: shouldSnapOpen || (has && current.snapOpen),
    }));
  }, [followBand]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(content);
    const mo = new MutationObserver(measure);
    mo.observe(content, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [measure]);

  useLayoutEffect(() => {
    measure();
  }, [open, measure]);

  if (!getCtx) return null;

  return (
    <motion.div
      initial={false}
      animate={
        !measured
          ? undefined
          : {
              height: open ? (reduceMotion ? "auto" : height) : 0,
              opacity: open ? 1 : 0,
            }
      }
      transition={
        !snapOpen && !reduceMotion
          ? { duration: 0.15, ease: "easeOut" }
          : { duration: 0 }
      }
      ref={bandRef}
      onUpdate={followBand}
      onAnimationComplete={() => {
        followBand();
        anchorRows.current.active = !!contentRef.current?.querySelector(
          "[data-subheader-anchor-rows]",
        );
        if (!anchorRows.current.active) anchorRows.current.carry = 0;
        if (snapOpen) setBand((current) => ({ ...current, snapOpen: false }));
      }}
      className="overflow-hidden bg-background"
      aria-hidden={!open}
      data-subheader-open={open ? "" : undefined}
    >
      {/* bg-background under the translucent tint: the band is sticky, so a
          see-through background lets scrolled bullets bleed into the filter
          row. The tint keeps its look but now composites opaque. */}
      <div
        ref={shellRef}
        className={cn("bg-muted/30", open && "border-b border-border")}
      >
        <div ref={contentRef}>
          <OfflineStatus />
          {/* Touch selection's count and Done; null otherwise. */}
          <SelectionStatus />
          {subheaderSlots
            .filter((s) => s.placement === "full-width")
            .map((s) => (
              <Fragment key={s.id}>{s.render(getCtx)}</Fragment>
            ))}
          <section
            data-subheader-shared
            aria-label="Active filters"
            className="mx-auto flex max-w-180 flex-wrap items-center gap-2 px-6 py-2 empty:hidden max-sm:px-4"
          >
            <BackToFind />
            {/* The `?q=` filter is CORE chrome; it sits beside the
              plugin subheader slots the way core commands sit beside plugin
              commands. Renders nothing when idle, so the band still collapses. */}
            <QueryFilterBar />
            {subheaderSlots
              .filter((s) => s.placement !== "full-width")
              .map((s) => (
                <Fragment key={s.id}>{s.render(getCtx)}</Fragment>
              ))}
          </section>
        </div>
      </div>
    </motion.div>
  );
}
