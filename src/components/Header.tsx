import { Fragment, lazy, Suspense, useContext, type ReactNode } from "react";

import type { PluginContext } from "../plugins/types";

import { offlineShell } from "../data/offline-shell";
import { embedded } from "../data/outline-api";
import { useIsMobile } from "../hooks/use-mobile";
import { usePluginChrome } from "../plugins/registry";
import { HeaderAppMenu, HeaderViewMenu } from "./header-more-menu";
import { InlineEmbed } from "./inline-embed";
import { FindButton } from "./node-switcher";
import { SpotlightIndicator } from "./spotlight-indicator";

const MobileGlassHeader = lazy(() => import("./MobileGlassHeader"));

/**
 * App header row: breadcrumb trail on the left (passed as children, since it's
 * owned by OutlineEditor's zoom logic), action cluster on the right (search +
 * plugin header slots, with page actions and display toggles in
 * the View and App menus). Below 768px the phone toolbar replaces this row.
 *
 * In a browser tab the row aligns with the outline. Installed desktop PWAs
 * can share the native title-bar row, using its safe area.
 *
 * `getCtx` is OutlineEditor's PluginContext factory, threaded down so plugin
 * header slots (Seam F-header) can act on the tree/nav -- the daily "Today"
 * button uses it to create-and-navigate. Optional so the header still renders
 * if ever mounted without an editor.
 */
export function Header({
  children,
  getCtx,
  actionNodeId,
}: {
  children?: ReactNode;
  getCtx?: () => PluginContext;
  actionNodeId: string | null;
}) {
  const mobile = useIsMobile();
  const inline = useContext(InlineEmbed);
  const { headerSlots } = usePluginChrome();
  return (
    <>
      {mobile ? (
        // Reserve the toolbar's height for Spotlight before its chunk arrives.
        <Suspense
          fallback={<header className="outline-header mobile-glass-header" />}
        >
          <MobileGlassHeader
            leading={children}
            slots={
              inline
                ? headerSlots.filter((slot) => !slot.hideInInlineEmbed)
                : headerSlots
            }
            getCtx={getCtx}
          />
        </Suspense>
      ) : (
        <header className="outline-header outline-header-desktop">
          <div className="outline-header-row mx-auto flex max-w-180 items-center gap-3 px-6 py-3">
            {children && (
              <div className="@container/trail min-w-0 flex-1">
                <div className="desktop-tools flex w-fit max-w-full items-center">
                  {children}
                </div>
              </div>
            )}
            <div className="desktop-tools ms-auto flex shrink-0 items-center gap-1">
              <SpotlightIndicator />
              {getCtx &&
                headerSlots.map((slot) => (
                  <Fragment key={slot.id}>{slot.render(getCtx)}</Fragment>
                ))}
              <FindButton />
              <HeaderViewMenu actionNodeId={actionNodeId} />
              {/* Neither the frame nor the offline copy has an app session. */}
              {!embedded && !offlineShell && <HeaderAppMenu />}
            </div>
          </div>
        </header>
      )}
    </>
  );
}
