import { useCanGoBack, useLocation, useRouter } from "@tanstack/react-router";
import {
  Fragment,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { ActionButton } from "@/components/ui/action-button";
import { NativeView } from "@/host/native";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  HomeIcon,
  MoreIcon,
  SearchIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import type { HeaderSlotSpec, PluginContext } from "../plugins/types";

import { useUnseenReleaseCount } from "../data/changelog-cursor";
import { HeaderMoreMenu } from "./header-more-menu";
import {
  MobileBreadcrumb,
  type MobileBreadcrumbProps,
} from "./mobile-breadcrumb";
import { openNodeSwitcher } from "./node-switcher-opener";
import { SpotlightIndicator } from "./spotlight-indicator";

declare module "@/host/native" {
  interface NativeViews {
    mobileHeader: {
      canGoBack: boolean;
      /** A search result this header opened can be returned to. */
      returnsToSearch: boolean;
      search: () => void;
      back: () => void;
    };
    breadcrumbs: {
      /** Every ancestor except Home, ending at the direct parent. */
      ancestors: readonly { id: string; label: string }[];
      canGoBack: boolean;
      navigate: (id: string | null) => void;
    };
  }
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="glass-header-solid-group">
      {children}
    </div>
  );
}

function Btn({
  icon,
  className,
  children,
  ...props
}: ComponentProps<"button"> & { icon?: ReactNode }) {
  return (
    <ActionButton
      {...props}
      className={cn("glass-header-solid-button", className)}
    >
      {icon}
      {children}
    </ActionButton>
  );
}

/** Arrow keys, Home and End move between the toolbar's controls (ARIA toolbar). */
function nextIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "ArrowRight":
      return (index + 1) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented) return;
  const all = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "button:not(:disabled), a[href]",
    ),
  ];
  const index = all.findIndex((control) => control === event.target);
  const next = index < 0 ? null : nextIndex(event.key, index, all.length);
  if (next === null) return;
  event.preventDefault();
  all[next]?.focus();
}

/**
 * The breadcrumb leads back to Home. Today shares the action group with
 * Search and More, leaving the bottom of the outline clear for editing.
 */
export default function MobileGlassHeader({
  leading,
  slots,
  getCtx,
}: {
  leading: ReactNode;
  slots: HeaderSlotSpec[];
  getCtx?: () => PluginContext;
}) {
  const unseen = useUnseenReleaseCount();
  const router = useRouter();
  const canBack = useCanGoBack();
  const previous = useLocation({
    select: (location) => location.state.findReturn,
  });

  return (
    <>
      <NativeView
        name="mobileHeader"
        model={{
          canGoBack: canBack,
          returnsToSearch: !!previous,
          search: () => openNodeSwitcher(),
          back: () => {
            router.history.back();
            if (previous) openNodeSwitcher(previous);
          },
        }}
      />
      {/* A real <header>: spotlight finds the sticky chrome through it. */}
      <header className="outline-header">
        <div
          role="toolbar"
          aria-label="Outline toolbar"
          className="mobile-glass-header"
          // Capture: React Aria's sheet triggers stop key propagation.
          onKeyDownCapture={moveFocus}
        >
          <div className="mobile-glass-header-leading">
            <MobileBreadcrumb value={renderGlassBreadcrumb}>
              {leading}
            </MobileBreadcrumb>
          </div>
          <div className="mobile-glass-header-trailing">
            <SpotlightIndicator />
            <Group label="Actions">
              {getCtx &&
                slots.map((slot) => (
                  <Fragment key={slot.id}>{slot.render(getCtx)}</Fragment>
                ))}
              <Btn
                icon={<SearchIcon />}
                aria-label="Search"
                onClick={() => openNodeSwitcher()}
              />
              <HeaderMoreMenu
                trigger={
                  <Btn
                    icon={
                      <span className="glass-header-badge-host">
                        <MoreIcon />
                        {unseen > 0 && (
                          <span data-changelog-dot="" aria-hidden="true" />
                        )}
                      </span>
                    }
                    aria-label={
                      unseen > 0 ? "More (new releases available)" : "More"
                    }
                  />
                }
              />
            </Group>
          </div>
        </div>
      </header>
    </>
  );
}

/**
 * The zoomed-view breadcrumb on narrow screens: Back to the direct parent (or
 * Home at the top level), plus a chevron that opens every ancestor, Home
 * included. `ancestors` excludes Home and ends at the direct parent;
 * `renderMenu` wraps the existing breadcrumb menu around a trigger.
 */
function GlassBreadcrumb({
  ancestors,
  onNavigate,
  renderMenu,
}: MobileBreadcrumbProps) {
  const parent = ancestors.at(-1);
  const canBack = useCanGoBack();
  return (
    <>
      <NativeView
        name="breadcrumbs"
        model={{ ancestors, canGoBack: canBack, navigate: onNavigate }}
      />
      <nav aria-label="Breadcrumb" className="glass-breadcrumb">
        <Group label="Breadcrumb">
          <Btn
            icon={<ChevronLeftIcon />}
            className="glass-crumb"
            aria-label={`Back to ${parent?.label ?? "Home"}`}
            onClick={() => onNavigate(parent?.id ?? null)}
          >
            {parent ? (
              <span className="glass-crumb-label">{parent.label}</span>
            ) : (
              <HomeIcon />
            )}
          </Btn>
          {parent &&
            renderMenu(
              <Btn icon={<ChevronDownIcon />} aria-label="Show breadcrumbs" />,
            )}
        </Group>
      </nav>
    </>
  );
}

const renderGlassBreadcrumb = (props: MobileBreadcrumbProps) => (
  <GlassBreadcrumb {...props} />
);
