import type { ComponentProps, ReactElement } from "react";

import { useNavigate, useParams } from "@tanstack/react-router";

import { hasNativeHost } from "@/host/native";
import {
  BookmarkIcon,
  CircleCheckIcon,
  CollapseIcon,
  CopyIcon,
  DownloadIcon,
  ExpandIcon,
  FileIcon,
  FocusIcon,
  InfoIcon,
  LogoutIcon,
  MessageWarningIcon,
  MoreIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SlidersIcon,
  SparklesIcon,
  UserIcon,
} from "@/lib/icons";

import { useAdminAccess } from "../data/admin-access";
import { useUnseenReleaseCount } from "../data/changelog-cursor";
import { getNodeActionBridge } from "../data/command-bridge";
import { versionHistoryCommand } from "../data/core-commands";
import { openFeedbackReport } from "../data/feedback";
import { useMembership } from "../data/membership";
import { toggleBookmark } from "../data/mutations";
import { offlineShell } from "../data/offline-shell";
import {
  copyOutlineAsMarkdown,
  setViewCollapsed,
} from "../data/outline-actions";
import { embedded } from "../data/outline-api";
import { PLAN_LABELS } from "../data/plans";
import { useTree } from "../data/useTree";
import { getViewRootId } from "../data/view-state";
import { useIsMobile } from "../hooks/use-mobile";
import { signOutAndReload, useSession } from "../lib/auth-client";
import { usePluginChrome } from "../plugins/registry";
import { openChangelog } from "./changelog-opener";
import { useInstallApp } from "./install-app";
import { openMembership } from "./membership-opener";
import { NodeActionItems, useNodeActionSelection } from "./node-actions-menu";
import { openFilterInput } from "./query-filter-nav";
import { openQuickAdd } from "./quick-add-opener";
import { useShowCompleted } from "./show-completed-provider";
import { setSpotlightEnabled, useSpotlightEnabled } from "./spotlight-mode";
import { Avatar } from "./ui/avatar";
import { Button } from "./ui/button";
import {
  DropdownMenu as DesktopMenu,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "./ui/dropdown-menu";
import {
  ResponsiveMenu as DropdownMenu,
  ResponsiveMenuCheckboxItem as DropdownMenuCheckboxItem,
  ResponsiveMenuContent as DropdownMenuContent,
  ResponsiveMenuItem as DropdownMenuItem,
  ResponsiveMenuSeparator as DropdownMenuSeparator,
  ResponsiveMenuTrigger as DropdownMenuTrigger,
} from "./ui/responsive-menu";

/**
 * GitHub's brand glyph (Simple Icons), preserved separately from UI icons.
 * The mark is fill-based, currentColor, and
 * left unsized so the menu item's `[&_svg]:size-4` rule matches it to the rest.
 */
function GitHubIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

/** Current-view actions and display toggles, separate from account/help. */
function ViewMenuItems({
  onNodeAction,
  actionNodeId,
}: {
  onNodeAction?: ComponentProps<typeof NodeActionItems>["onChoose"];
  actionNodeId?: string | null;
}) {
  const mobile = useIsMobile();
  const { globalActions } = usePluginChrome();
  const { showCompleted, setShowCompleted } = useShowCompleted();
  const spotlight = useSpotlightEnabled();
  const { index } = useTree();
  const rootId = useParams({ strict: false }).nodeId ?? null;
  const pageId = actionNodeId === undefined ? rootId : actionNodeId;
  const current = pageId ? index.byId.get(pageId) : null;
  // ViewMenuItems owns the ordering. Checked plugin toggles (Scribble)
  // belong with View; mark Start only when a launch action is available.
  const visible = new Set<string>();
  let startId: string | undefined;
  for (const action of globalActions) {
    const label =
      action.menuLabel ?? (mobile ? action.mobileMenuLabel : undefined);
    if (!label || action.available?.(rootId) === false) continue;
    visible.add(action.id);
    if (action.checked === undefined && startId === undefined)
      startId = action.id;
  }

  return (
    <>
      <div
        role="presentation"
        className="px-1.5 py-1 text-xs font-medium text-muted-foreground"
      >
        This view
      </div>
      {current && onNodeAction && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <MoreIcon />
            Node actions
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            aria-label="Node actions"
            sideOffset={14}
            appearance="desktop"
            className="w-64"
          >
            <NodeActionItems
              rowKey={current.id}
              zoomed
              onChoose={onNodeAction}
            />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {mobile && (
        <DropdownMenuItem header="Page" onAfterClose={openFilterInput}>
          <SearchIcon />
          Search this view
        </DropdownMenuItem>
      )}
      {mobile && current && versionHistoryCommand?.available(current) && (
        <DropdownMenuItem
          onAfterClose={() => {
            const bridge = getNodeActionBridge();
            if (bridge && getViewRootId() === current.id)
              versionHistoryCommand?.run(current.id, bridge.getCtx());
          }}
        >
          <versionHistoryCommand.icon />
          {versionHistoryCommand.label}
        </DropdownMenuItem>
      )}
      {current && (
        <DropdownMenuCheckboxItem
          checked={current.bookmarkedAt != null}
          onCheckedChange={(checked) => toggleBookmark(current.id, checked)}
        >
          <BookmarkIcon />
          Bookmark this page
        </DropdownMenuCheckboxItem>
      )}

      <DropdownMenuItem
        onClick={() => void copyOutlineAsMarkdown(getViewRootId())}
      >
        <CopyIcon />
        Copy as Markdown
      </DropdownMenuItem>

      <DropdownMenuItem
        header="View"
        onClick={() => setViewCollapsed(getViewRootId(), true)}
      >
        <CollapseIcon />
        Collapse all
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => setViewCollapsed(getViewRootId(), false)}
      >
        <ExpandIcon />
        Expand all
      </DropdownMenuItem>

      <DropdownMenuSeparator />

      <div
        role="presentation"
        className="px-1.5 py-1 text-xs font-medium text-muted-foreground"
      >
        Display
      </div>
      <DropdownMenuCheckboxItem
        checked={showCompleted}
        onCheckedChange={setShowCompleted}
      >
        <CircleCheckIcon />
        Show completed
      </DropdownMenuCheckboxItem>

      <DropdownMenuCheckboxItem
        closeOnChange
        checked={spotlight}
        onCheckedChange={setSpotlightEnabled}
      >
        <FocusIcon />
        Spotlight mode
      </DropdownMenuCheckboxItem>

      {globalActions.map((action) => {
        if (!visible.has(action.id)) return null;
        const label =
          action.menuLabel ?? (mobile ? action.mobileMenuLabel : undefined);
        return action.checked === undefined ? (
          <DropdownMenuItem
            key={action.id}
            header={action.id === startId ? "Start" : undefined}
            disabled={action.disabled}
            onAfterClose={() => action.run(rootId)}
          >
            <action.icon />
            {label}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuCheckboxItem
            key={action.id}
            closeOnChange
            checked={action.checked}
            disabled={action.disabled}
            onCheckedChange={() => action.run(rootId)}
          >
            <action.icon />
            {label}
          </DropdownMenuCheckboxItem>
        );
      })}
    </>
  );
}

export function HeaderViewMenu({
  actionNodeId,
}: {
  actionNodeId: string | null;
}) {
  const { choose, afterClose } = useNodeActionSelection();
  return (
    <DesktopMenu
      onOpenChangeComplete={(open) => {
        if (!open) afterClose();
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" title="View options">
            <SlidersIcon />
            <span className="sr-only">View options</span>
          </Button>
        }
      />
      <DropdownMenuContent
        align="end"
        sideOffset={12}
        appearance="desktop"
        className="min-w-60"
      >
        <ViewMenuItems actionNodeId={actionNodeId} onNodeAction={choose} />
      </DropdownMenuContent>
    </DesktopMenu>
  );
}

/** The signed-in person's photo, email initial, or a user glyph. */
function AccountAvatar() {
  const { data: session } = useSession();
  return (
    <Avatar.Root
      aria-hidden="true"
      className="inline-flex size-6 items-center justify-center overflow-hidden rounded-full bg-muted text-xs font-medium text-muted-foreground"
    >
      <Avatar.Fallback className="flex size-full items-center justify-center">
        {session?.user.email?.charAt(0).toUpperCase() || <UserIcon />}
      </Avatar.Fallback>
      <Avatar.Image
        src={session?.user.image ?? undefined}
        alt=""
        referrerPolicy="no-referrer"
        keepMounted
        className="absolute size-6 rounded-full object-cover data-error:invisible data-loading:invisible"
      />
    </Avatar.Root>
  );
}

function AppMenuItems() {
  const mobile = useIsMobile();
  const navigate = useNavigate();
  const install = useInstallApp();
  const unseen = useUnseenReleaseCount();
  const { plan } = useMembership();
  const { access } = useAdminAccess();
  const paid = plan !== null && plan !== "free";
  return (
    <>
      <DropdownMenuItem onAfterClose={() => void navigate({ to: "/settings" })}>
        <SettingsIcon />
        Settings
      </DropdownMenuItem>
      <DropdownMenuItem
        onAfterClose={() =>
          plan === "free"
            ? openMembership()
            : void navigate({ to: "/settings", hash: "billing" })
        }
      >
        <UserIcon />
        {paid ? `${PLAN_LABELS[plan]} member` : "Membership"}
        {!paid && plan === "free" && (
          <span className="ms-auto text-xs text-muted-foreground">Free</span>
        )}
      </DropdownMenuItem>
      {install && (
        <DropdownMenuItem
          onClick={install.prompt}
          onAfterClose={install.prompt ? undefined : install.open}
        >
          <DownloadIcon />
          Install Dotflowy
        </DropdownMenuItem>
      )}

      {/* Only when the server says this session is an admin. */}
      {access === "admin" && (
        <DropdownMenuItem onAfterClose={() => void navigate({ to: "/admin" })}>
          <ShieldIcon />
          Admin
        </DropdownMenuItem>
      )}

      <DropdownMenuSeparator />
      {/* The permanent home for the changelog. While releases
        are unread, it's emphasized -- bolder text + a solid count pill --
        so the eye lands here once the trigger's dot draws the menu open. */}
      <DropdownMenuItem
        onAfterClose={openChangelog}
        data-unseen={unseen > 0 ? "" : undefined}
        appearance={unseen > 0 ? "emphasis" : undefined}
      >
        <SparklesIcon />
        What’s new
        {unseen > 0 && (
          <span className="ms-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-(length:--text-micro) font-semibold text-primary-foreground tabular-nums">
            {unseen}
          </span>
        )}
      </DropdownMenuItem>

      <DropdownMenuItem onAfterClose={() => openFeedbackReport()}>
        <MessageWarningIcon />
        {paid ? "Send feedback" : "Report a bug"}
      </DropdownMenuItem>

      {mobile ? (
        <AboutLinks />
      ) : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <InfoIcon />
            About Dotflowy
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            aria-label="About Dotflowy"
            sideOffset={14}
            appearance="desktop"
            className="min-w-44"
          >
            <AboutLinks />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}

      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => signOutAndReload()}>
        <LogoutIcon />
        Sign out
      </DropdownMenuItem>
    </>
  );
}

function AboutLinks() {
  return (
    <>
      <DropdownMenuItem
        onClick={() =>
          window.open(
            "https://git.new/dotflowy",
            "_blank",
            "noopener,noreferrer",
          )
        }
      >
        <GitHubIcon />
        GitHub
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => window.open("/terms", "_blank", "noopener,noreferrer")}
      >
        <FileIcon />
        Terms
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => window.open("/privacy", "_blank", "noopener,noreferrer")}
      >
        <ShieldCheckIcon />
        Privacy Policy
      </DropdownMenuItem>
    </>
  );
}

/** Account, help, and the unread-release signal live on the avatar. */
export function HeaderAppMenu() {
  const unseen = useUnseenReleaseCount();

  return (
    <DropdownMenu title="Account and help">
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            title="Account and help"
            aria-label={
              unseen > 0
                ? "Account and help (new releases available)"
                : "Account and help"
            }
            className="relative"
          >
            <AccountAvatar />
            {unseen > 0 && (
              <span
                data-changelog-dot=""
                aria-hidden="true"
                className="absolute inset-e-0 top-0 size-2 rounded-full bg-primary ring-2 ring-background"
              />
            )}
          </Button>
        }
      />
      <DropdownMenuContent
        align="end"
        sideOffset={12}
        appearance="desktop"
        className="min-w-56"
      >
        <AppMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Narrow screens: View options and Account and help share one More menu, as in
 * iOS toolbars, so the parent page name keeps its room. Desktop
 * keeps the two separate menus.
 */
export function HeaderMoreMenu({
  trigger,
}: {
  trigger: ReactElement<ComponentProps<"button">>;
}) {
  if (hasNativeHost()) {
    return (
      <DropdownMenu title="Outline options" headerMore>
        <DropdownMenuTrigger render={trigger} />
        <DropdownMenuContent align="end">
          <ViewMenuItems />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <DropdownMenu title="More">
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align="end" className="min-w-52">
        {!embedded && (
          <>
            <DropdownMenuItem onClick={openQuickAdd}>
              <PlusIcon />
              Quick add
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <ViewMenuItems />
        {!embedded && !offlineShell && (
          <>
            <DropdownMenuSeparator />
            <div
              role="presentation"
              className="px-1.5 py-1 text-xs font-medium text-muted-foreground"
            >
              Account and help
            </div>
            <AppMenuItems />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
