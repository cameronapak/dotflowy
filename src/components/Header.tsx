import { Fragment, lazy, Suspense, useContext, type ReactNode } from "react";

import type { PluginContext } from "../plugins/types";

import { embedded } from "../data/outline-api";
import { useIsMobile } from "../hooks/use-mobile";
import { usePluginChrome } from "../plugins/registry";
import { HeaderAppMenu, HeaderViewMenu } from "./header-more-menu";
import { InlineEmbed } from "./inline-embed";
import { FindButton } from "./node-switcher";
import { SpotlightIndicator } from "./spotlight-indicator";

const MobileNavigation = lazy(() => import("./MobileNavigation"));
const MobileGlassHeader = lazy(() => import("./MobileGlassHeader"));

/**
 * App header row: breadcrumb trail on the left (passed as children, since it's
 * owned by OutlineEditor's zoom logic), action cluster on the right (search +
 * plugin header slots, with page actions and display toggles in
 * the View and App menus). Below 768px the phone toolbar and the dock replace
 * this row (ADR 0076); desktop keeps it.
 *
 * In a browser tab the row aligns with the outline. Installed desktop PWAs
 * can share the native title-bar row, using its safe area (ADR 0092).
 *
 * `getCtx` is OutlineEditor's PluginContext factory, threaded down so plugin
 * header slots (Seam F-header) can act on the tree/nav -- the daily "Today"
 * button uses it to create-and-navigate. Optional so the header still renders
 * if ever mounted without an editor.
 */
export function Header({
  children,
  getCtx,
}: {
  children?: ReactNode;
  getCtx?: () => PluginContext;
}) {
  const mobile = useIsMobile();
  const inline = useContext(InlineEmbed);
  const { headerSlots } = usePluginChrome();
  const renderSlots = (destinations: boolean) =>
    getCtx &&
    headerSlots.map((slot) =>
      Boolean(slot.mobileTab) === destinations ? (
        <Fragment key={slot.id}>{slot.render(getCtx)}</Fragment>
      ) : null,
    );
  return (
    <>
      {mobile ? (
        // One boundary for the toolbar and the dock, so they reveal together
        // instead of React throttling a second reveal on a timer. The fallback
        // is a 60px <header>, the toolbar's height, so spotlight can measure
        // the sticky chrome before the toolbar chunk arrives.
        <Suspense fallback={<header className="outline-header h-15" />}>
          <MobileGlassHeader
            leading={children}
            slots={headerSlots}
            getCtx={getCtx}
          />
          {getCtx && !inline && (
            <MobileNavigation slots={headerSlots} getCtx={getCtx} />
          )}
        </Suspense>
      ) : (
        <header className="outline-header outline-header-desktop">
          <div className="outline-header-row mx-auto flex max-w-[720px] items-center justify-between gap-3 px-6 py-3">
            <div className="desktop-tools flex min-w-0 items-center gap-1">
              {children}
              {renderSlots(true)}
            </div>
            <div className="desktop-tools flex shrink-0 items-center gap-1">
              <SpotlightIndicator />
              {renderSlots(false)}
              <FindButton />
              <HeaderViewMenu />
              {/* The ChatGPT frame's session reaches only the outline (ADR 0101). */}
              {!embedded && <HeaderAppMenu />}
            </div>
          </div>
        </header>
      )}
    </>
  );
}
