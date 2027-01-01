import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { toast, useSonner } from "sonner";
import * as z from "zod/mini";

import type { FieldUpdate } from "@/data/nodes-client-effect";
import type { ChangeOp } from "@/data/realtime";

import { ColorThemeSync } from "@/components/color-theme";
import { DeleteConfirmDialog } from "@/components/delete-confirm-dialog";
import { HistoryRestoreDialog } from "@/components/history-restore";
import { MirrorPlaces } from "@/components/mirror-places";
import { MoveDialog } from "@/components/move-dialog";
import { NodeSwitcher } from "@/components/node-switcher";
import { openNodeSwitcher } from "@/components/node-switcher-opener";
import { OpmlImportDialog } from "@/components/opml-import-dialog";
import { OutlineEditor } from "@/components/OutlineEditor";
import { PluginEditorAppearance } from "@/components/plugin-editor-appearance";
import { QuickAdd } from "@/components/quick-add";
import { openQuickAdd } from "@/components/quick-add-opener";
import { SettingsNavRegistrar } from "@/components/settings-nav-registrar";
import { ShowCompletedProvider } from "@/components/show-completed-provider";
import { Toaster } from "@/components/sonner";
import { SpotlightController } from "@/components/spotlight-mode";
import { TextSizeProvider } from "@/components/text-size-provider";
import { ThemeProvider, useTheme } from "@/components/theme-provider";
import { TypefaceSync } from "@/components/typeface";
import { installNativeHost } from "@/host/native";

import {
  useChrome as useNativeChrome,
  useSurface as useNativeSurface,
} from "./panels";
import { PrivateImage } from "./PrivateImage";
import { BackContext, useSettings } from "./settings";
import { views } from "./views";

declare global {
  interface Window {
    labDownload(file: { href: string; download?: string }): Promise<void>;
    labPick(imageOnly: boolean, multiple: boolean): Promise<File[]>;
    labSharedFiles(
      id: string,
    ): Promise<{ file: File; imageOnly: boolean; error?: string }[]>;
    labDelete(name: string): Promise<boolean>;
    labServices: string;
  }
}

const origin = "https://app.dotflowy.com";

export { connect } from "./panels";
import {
  AppearanceSection,
  DataSection,
  EditorSettings,
  PluginsSection,
} from "@/components/settings-sections";
import { whenNodesSyncReady, nodesLoadError } from "@/data/collection";
import { getEditorFeatures, loadEditorFeatures } from "@/data/editor-features";
import { capture } from "@/data/history";
import { MembershipProvider } from "@/data/membership";
import { appendChild } from "@/data/mutations";
import { flattenNodeText, nodeLinkTargetFromUrl } from "@/data/node-links";
import { pinRecoveryAccount } from "@/data/offline-shell";
import { pinOutlineAccount } from "@/data/outline-api";
import { readDrafts, removeDraft, watchDrafts } from "@/data/save-failure";
import { shareToCapture } from "@/data/share-capture";
import { runStructuralTracked } from "@/data/structural";
import { validateOutlineSearch } from "@/data/tags";
import { childrenOf } from "@/data/tree";
import { getTreeIndex } from "@/data/tree-store";
import { SearchIcon } from "@/lib/icons";
import { configureAccount } from "@/plugins/focus/store";
import { TagColorStyles } from "@/plugins/tags/tag-color-menu";
import { Route as Today } from "@/routes/today";
import css from "@/styles.css?inline";

export { openSettings } from "@/components/settings-nav";
export { openQuickAdd };
export { installDemoBackend } from "@/demo/backend";

installNativeHost({
  views,
  origin,
  search: () => router.state.location.searchStr,
  // boot.ts defines these on window before mount. Metro bundles it apart from
  // this file, so importing the host there would give it an empty copy.
  // Attachment paths are served from the services origin. Blob URLs pass as is.
  saveFile: ({ href, name }) =>
    window.labDownload({
      href: href.startsWith("/api/") ? window.labServices + href : href,
      download: name,
    }),
  pickFiles: (imageOnly, multiple) => window.labPick(imageOnly, multiple),
  confirmDelete: (name) => window.labDelete(name),
  Image: PrivateImage,
});

const root = createRootRoute({
  component: () => (
    <MembershipProvider>
      <Outlet />
      <SettingsNavRegistrar />
      <OpmlImportDialog />
      <TagColorStyles />
      <ColorThemeSync />
      <TypefaceSync />
      <PluginEditorAppearance />
      <NodeSwitcher />
      <QuickAdd />
      <MoveDialog />
      <MirrorPlaces />
      <DeleteConfirmDialog />
      <HistoryRestoreDialog />
      <SpotlightController />
    </MembershipProvider>
  ),
});
// Measured after WebKit's rubber-banding, not raw finger travel.
const searchThreshold = 80;

function Outline({ rootId }: { rootId: string | null }) {
  const start = useRef<{ x: number; y: number; scroll: Element | null } | null>(
    null,
  );
  const hint = useRef<HTMLDivElement>(null);
  function resetPull() {
    start.current = null;
    hint.current?.style.removeProperty("--pull");
  }
  const [page, setPage] = useState<string>();
  useNativeChrome({ page });
  return (
    <main
      className="outline-shell"
      onScrollCapture={(event) => {
        const scroll = event.target;
        if (
          !(scroll instanceof HTMLElement) ||
          !scroll.matches(".outline-scroll")
        )
          return;
        const heading = scroll.querySelector(".zoomed-title");
        // A long page unmounts its heading far below the fold.
        const gone = heading
          ? heading.getBoundingClientRect().bottom <
            // Where the text fades under a top bar, or the edge beside a rail.
            (scroll.closest("[data-underlap]") ? 72 : 20)
          : scroll.scrollTop > 60;
        const index = getTreeIndex();
        const node = gone && rootId ? index.byId.get(rootId) : undefined;
        setPage(
          node
            ? flattenNodeText(index, node.text).trim() || undefined
            : undefined,
        );
      }}
      onTouchStart={(event) => {
        event.currentTarget.dataset.touch = "";
        resetPull();
        // Keep the release label through the fade, then reset for the next drag.
        hint.current?.removeAttribute("data-ready");
        const touch = event.touches[0];
        if (!touch || event.touches.length !== 1) return;
        if (!(event.target instanceof Element)) return;
        const scroll =
          !window.getSelection()?.isCollapsed ||
          document.querySelector("[data-lab-selection], [role=dialog]")
            ? null
            : event.target.closest(".outline-scroll");
        start.current = { x: touch.clientX, y: touch.clientY, scroll };
      }}
      onTouchMove={(event) => {
        const drag = start.current;
        const touch = event.touches[0];
        const pill = hint.current;
        if (!drag?.scroll || !touch || !pill) return;
        const dy = touch.clientY - drag.y;
        const dx = Math.abs(drag.x - touch.clientX);
        if (dx > 10 && dx > Math.abs(dy)) return resetPull();
        // WebKit owns scrolling, resistance and the rebound. Only a finger
        // pulling below the top edge can arm Search, never inertial scrolling.
        const pull = Math.max(0, Math.min(dy, -drag.scroll.scrollTop));
        if (!pull && !pill.style.length) return;
        pill.style.setProperty(
          "--pull",
          String(Math.min(1, pull / searchThreshold)),
        );
        const ready = pull >= searchThreshold;
        if (ready && !pill.hasAttribute("data-ready")) {
          pill.dispatchEvent(new Event("search-ready", { bubbles: true }));
        }
        pill.toggleAttribute("data-ready", ready);
      }}
      onTouchCancel={resetPull}
      onTouchEnd={(event) => {
        const drag = start.current;
        if (!drag) return;
        const delta = (event.changedTouches[0]?.clientY ?? drag.y) - drag.y;
        const ready = hint.current?.hasAttribute("data-ready");
        resetPull();
        if (
          ready &&
          delta >= searchThreshold &&
          !document.querySelector("[data-lab-selection], [role=dialog]") &&
          window.getSelection()?.isCollapsed
        )
          openNodeSwitcher();
      }}
      onKeyDownCapture={(event) => {
        delete event.currentTarget.dataset.touch;
      }}
    >
      <OutlineEditor rootId={rootId} />
      <div ref={hint} className="pull-search" aria-hidden="true">
        <SearchIcon size={18} />
      </div>
    </main>
  );
}
const home = createRoute({
  getParentRoute: () => root,
  validateSearch: validateOutlineSearch,
  path: "/",
  component: () => <Outline rootId={null} />,
});
const zoom = createRoute({
  getParentRoute: () => root,
  validateSearch: validateOutlineSearch,
  path: "/$nodeId",
  component: function Zoom() {
    const { nodeId } = zoom.useParams();
    return <Outline key={nodeId} rootId={nodeId} />;
  },
});
const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  component: function Settings() {
    const hash = useLocation({ select: (location) => location.hash });
    const { section, root, back } = useSettings(hash, () =>
      router.history.back(),
    );
    useNativeChrome({ settings: true });
    useNativeSurface(root, 10);
    return (
      <main
        data-lab-settings
        data-native-panel=""
        className="h-dvh overflow-y-auto bg-background px-4 pb-20"
      >
        <BackContext.Provider value={back}>
          <div data-section={section}>
            {section === "Appearance" && <AppearanceSection />}
            {section === "Editor" && <EditorSettings />}
            {section === "Plugins" && <PluginsSection />}
            {section === "Data" && <DataSection />}
          </div>
        </BackContext.Provider>
      </main>
    );
  },
});
const today = createRoute({
  getParentRoute: () => root,
  path: "/today",
  component: Today.options.component,
});
const router = createRouter({
  routeTree: root.addChildren([home, zoom, settings, today]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
  scrollRestoration: true,
  scrollToTopSelectors: [".outline-scroll"],
});
let sharedQueue = Promise.resolve();
/** Shares arrive in order. Resolve their files before opening Quick Add, so a
 *  second share sees the first draft's untouched prefill instead of racing it. */
export function openSharedQuickAdd(share: {
  id: string;
  text?: string;
  url?: string;
}) {
  const run = async () => {
    const capture = shareToCapture({ text: share.text, url: share.url });
    let attachments: Awaited<ReturnType<Window["labSharedFiles"]>> = [];
    try {
      attachments = await window.labSharedFiles(share.id);
    } catch {
      toast.error("Couldn’t attach the shared files.");
    }
    if (!capture && !attachments.length) return;
    openQuickAdd({ text: capture?.text ?? "", attachments });
  };
  sharedQueue = sharedQueue.then(run, run);
  return sharedQueue;
}
export function openNode(url: string) {
  const target = nodeLinkTargetFromUrl(
    url.replace(/^dotflowy-lab:\/\/node\//, `${origin}/`),
    origin,
    getTreeIndex(),
  );
  if (target)
    void router.navigate({ to: "/$nodeId", params: { nodeId: target } });
  return !!target;
}
type ThemeChange = (
  mode: ReturnType<typeof useTheme>["theme"],
) => Promise<void>;
function NativeNotices() {
  const { toasts } = useSonner();
  useNativeChrome({
    bands: toasts.slice(0, 3).flatMap(({ title, description, action, id }) => {
      const message = z.string().safeParse(title).data;
      if (!message) return [];
      const detail = z.string().safeParse(description).data;
      const button = z
        .object({ label: z.string(), onClick: z.function() })
        .safeParse(action).data;
      return [
        {
          kind:
            id === "lab-capture" ? ("capture" as const) : ("notice" as const),
          title: detail ? `${message} · ${detail}` : message,
          actions: button
            ? [
                {
                  id: `notice:${id}`,
                  label: button.label,
                  run: () => {
                    toast.dismiss(id);
                    button.onClick();
                  },
                },
              ]
            : [],
        },
      ];
    }),
  });
  return null;
}
function LocalCopies({
  copies,
  render,
}: {
  copies: { text: string; discard: () => void }[];
  render: (review: boolean) => void;
}) {
  useNativeSurface(
    {
      title: "Compare with Home before copying",
      close: () => render(false),
      rows: copies.flatMap((copy) => [
        { label: copy.text, copyable: true },
        {
          label: "Discard local copy",
          destructive: true,
          run: () => {
            copy.discard();
            render(true);
          },
        },
      ]),
    },
    90,
  );
  return null;
}
function NativeTheme({ change }: { change: ThemeChange }) {
  const { theme } = useTheme();
  useEffect(() => {
    void change(theme);
  }, [change, theme]);
  return null;
}
export async function mount(
  element: HTMLElement,
  account: string,
  copy: (text: string) => Promise<void>,
  theme: ThemeChange,
  openingLink: boolean,
) {
  // WebKit has no async clipboard on a file URL. The app only writes text.
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copy },
  });
  pinOutlineAccount(account);
  pinRecoveryAccount(account);
  configureAccount(account);
  await loadEditorFeatures();
  const features = getEditorFeatures();
  // Today's asynchronous redirect must not overwrite a requested node.
  if (!openingLink && features.daily && features.startOnToday)
    router.history.replace("/today");
  // Use the editor's live checkpoints, without enrolling a file URL in PWA sync.
  const refused = () =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith(`probe:${account}:refused:`),
    );
  const view = createRoot(element);
  watchDrafts(account, () => render(true));
  render(!!refused().length);
  function render(review: boolean) {
    const copies = [
      ...readDrafts().map((d) => ({ ...d, discard: () => removeDraft(d) })),
      ...refused().map((id) => {
        const request: { ops?: ChangeOp[]; updates?: FieldUpdate[] } =
          JSON.parse(localStorage.getItem(id) ?? "{}");
        const words = (request.ops ?? request.updates ?? [])
          .map((op) =>
            "changes" in op
              ? op.changes.text
              : op.op !== "delete"
                ? op.value.text
                : undefined,
          )
          .filter(Boolean);
        return {
          id,
          text:
            words.join("\n") ||
            "Outline change refused. Check Home before trying again.",
          discard: () => localStorage.removeItem(id),
        };
      }),
    ];
    view.render(
      <ThemeProvider>
        <NativeTheme change={theme} />
        <TextSizeProvider>
          <ShowCompletedProvider>
            <style>
              {css +
                `:root:not(.dark,.themed){--background: white}
              :root.dark:not(.themed){--background:black}
              :root{--reading-font-size:calc(17px * var(--lab-scale,1))}
              :root[data-text-size="small"]{--reading-font-size:calc(15px * var(--lab-scale,1))}
              :root[data-text-size="large"]{--reading-font-size:calc(19px * var(--lab-scale,1))}
              .zoomed-title{overflow-wrap:anywhere;--day-size:min(7.4vw,calc(var(--reading-font-size) * 1.15))}
              .zoomed-title-text{font-size:min(11vw,calc(var(--reading-font-size) * 1.4));text-wrap:pretty}
              /* A portrait SE with its keyboard up is also wider than it is tall. */
              @media (min-width:500px) and (max-height:450px){.zoomed-title{--day-size:min(5vw,calc(var(--reading-font-size) * 1.15))}}
              .stream-item:is([data-stream-item=title],[data-stream-item=placeholder]){padding-top:6px}
              .zoomed-title:is(:has([data-daily-date]),.stream-title){container-type:inline-size;font-size:var(--day-size)}
              .zoomed-title:is(:has([data-daily-date]),.stream-title) .zoomed-title-text{float:none;margin:0;font-size:var(--day-size);text-wrap:balance}
              /* The real text remains the full accessible value and editing source. */
              @supports (content:attr(data-day-heading) / ""){
                .zoomed-title .row-body .zoomed-title-text[data-day-heading]:not(:focus){font-size:0}
                .zoomed-title-text[data-day-heading]:not(:focus)::before{content:attr(data-day-heading) / "";font-size:var(--day-size)}
              }
              .zoomed-title .row-body > :is(.stream-badge,[data-daily-date]){height:auto;margin:3px 8px 0 0;padding:2px 9px;font-size:min(22px,calc(var(--reading-font-size) * .75));line-height:1.3}
              .zoomed-title [data-daily-date] > svg{width:1em;height:1em}
              @container (width < 16em){.zoomed-title .zoomed-title-text{clear:both}}
              .row-body:has(> .node-text[data-entry=page]){container-type:inline-size;font-size:var(--reading-font-size)}
              @container (width < 14em){.node-text[data-entry=page]{--entry-prompt:"Write…"}}
              [data-outline-add][data-empty-page]{height:auto;min-height:44px;padding-block:8px;align-items:flex-start;white-space:normal;text-align:start;line-height:1.3}
              [data-outline-add][data-empty-page] svg{height:1.3em;width:18px;color:var(--foreground)}
              [data-file-row]{font-size:var(--reading-font-size)}
              [data-lab-file] > button:last-child svg{width:20px;height:20px;color:var(--foreground)}
              [data-lab-file] [dir=auto]{font-size:min(var(--reading-font-size),max(17px,18cqi));line-height:1.3}
              [data-lab-file]{padding-inline-end:min(64px,18cqi)}
              [data-lab-file] :is(.text-xs,svg),.outline-row .mirror-badge{font-size:clamp(12px,calc(var(--reading-font-size)*.7),21px);line-height:1.3;color:color-mix(in srgb,var(--foreground) 72%,var(--background))}
              [data-lab-file] svg,.outline-row .mirror-badge svg{width:max(16px,1em);height:max(16px,1em)}
              @container (width < 15em){
                [data-lab-file]{flex-wrap:wrap;justify-content:flex-start;padding-inline-end:0}
                [data-lab-file] > :first-child{flex-basis:100%}
                [data-lab-file] > :first-child > :last-child{flex-direction:column;align-items:stretch;gap:0}
              }
              /* Fit the bitmap itself to the landscape height cap, not a letterboxed button. */
              [data-image-expanded] button > img{width:auto;max-width:100%;border-radius:inherit;margin-inline:0 auto}
              @media (min-width:500px) and (max-height:450px){[data-image-expanded] button > img{max-height:38dvh;max-width:min(100%,50dvh)}}
              .pull-search{pointer-events:none;position:absolute;align-self:center;top:20px;display:flex;align-items:center;gap:7px;padding:10px 16px;border-radius:99px;font:600 15px system-ui;background:var(--muted);color:var(--foreground);opacity:var(--pull,0);transform:translateY(calc(32px * (var(--pull,0) - 1)))}
              [data-underlap] .pull-search{top:86px}
              .pull-search::after{content:"Pull down to search";min-width:10em;text-align:center}
              .pull-search[data-ready]{background:var(--foreground);color:var(--background)}
              .pull-search[data-ready]::after{content:"Release to search"}
              /* Track the finger directly. Only ease the return on release. */
              @media (prefers-reduced-motion:no-preference){.pull-search:not([style*="--pull"]){transition:opacity 120ms ease-out,transform 150ms ease-out}}
              @media (prefers-reduced-motion:reduce){.pull-search{transform:none}}
              .outline-scroll{scroll-padding-bottom:96px}
              .outline-scroll > [role=region]{padding-bottom:96px}
              /* Narrow editor beside a system bar: spend less width on gutters
                 before nested bullets need to scroll. Keep Dynamic Type intact. */
              @media (max-width:350px){
                .outline-scroll > [role=region]{padding-inline:8px;--outline-node-min-width:min(224px,calc(100vw - 16px))}
                .outline-list{--indent-step:18px!important}
                .outline-node{padding-inline-start:calc(var(--depth,0) * var(--indent-step))!important;width:max(100cqw,calc(var(--depth,0) * var(--indent-step) + min(100cqw,var(--outline-node-min-width))))!important}
                .zoomed-title-text{font-size:min(10vw,calc(var(--reading-font-size) * 1.25))}
              }
              .outline-shell{height:var(--lab-outline-height,100%)}
              .outline-scroll > [role=region]{margin-bottom:calc(var(--lab-outline-height,100vh) / 2)}
              /* Keep the caret reveal boundary at the bottom of the floating toolbar. */
              [data-underlap] .outline-chrome{min-height:58px;margin-bottom:-58px;pointer-events:none}
              [data-underlap] .outline-scroll{--edge:122px;scroll-padding-top:66px;mask-image:linear-gradient(transparent 46px,#000 68px,#000 calc(100% - var(--edge)),transparent calc(100% - var(--edge) + 48px))}
              [data-underlap] .outline-scroll > [role=region]{margin-top:82px}
              /* At scrollTop zero, align the first day with subsequent 66px stream jumps. */
              [data-underlap] .outline-scroll > [role=region]:is([data-lab-stream],:has([data-daily-date])){margin-top:66px;padding-top:0}
              body:has([data-lab-selection]) .outline-scroll{--edge:106px}
              .outline-scroll:has(.node-text:focus){--edge:calc(var(--outline-keyboard-space,0px) + 28px);mask-image:linear-gradient(#000 calc(100% - var(--edge)),transparent calc(100% - var(--edge) + 48px))}
              [data-underlap] .outline-scroll:has(.node-text:focus){mask-image:linear-gradient(transparent 46px,#000 68px,#000 calc(100% - var(--edge)),transparent calc(100% - var(--edge) + 48px))}
              /* Its box still tells the editor how far to keep the caret up. */
              .mobile-actions-bar{opacity:0!important;pointer-events:none!important}
              /* Touch focus left on a file button isn't an active edit or keyboard selection. */
              .outline-list:focus-within:not(:has(.node-text:focus,:focus-visible)) .outline-row .bullet-dot{background-color:color-mix(in oklab,var(--ink) 70%,transparent)}
              body.spotlight-on:has(.node-text:focus) .zoomed-title:not(:focus-within){opacity:.65}
              body:not(.spotlight-on) .zoomed-title{transition:none}
              .outline-shell[data-touch] .outline-node[data-mirror] > .outline-row{outline:none}
              .outline-header{display:none!important}
              [data-week-calendar],[data-selection-menu][role=toolbar]{display:none!important}
              search:has([data-filter-pill]),[data-focus-phase]:not([data-focus-phase=reflect]),[data-native-image-controls]{display:none!important}
              body:not(:has([role=dialog],[data-lab-settings])) [data-sonner-toast]:has([data-title]){opacity:0!important;pointer-events:none!important}
              .outline-list:has(li[data-selected]) .outline-node > .outline-row::before{top:calc(9px + var(--reading-line-box) / 2)}
              .outline-list:has(li[data-selected]) .outline-node[data-selected] > .outline-row::before{
                content:"✓";display:grid;place-items:center;font:bold 13px/1 system-ui;
                background: -apple-system-blue;color:white;border-color:-apple-system-blue;
              }
              [data-native-panel]:not(main){inset:0!important;translate:none!important;transform:none!important;border:0!important;border-radius:0!important;width:100%!important;max-width:none!important;height:var(--lab-height,100dvh)!important;max-height:100dvh!important;box-shadow:none!important;animation:none!important;transition:none!important;align-content:start;background:var(--popover)!important}
              [data-native-panel] :is([data-slot=dialog-close],[data-slot=sheet-close],[data-slot=drawer-swipe-handle],[data-slot=dialog-title],[data-slot=sheet-title]){display:none!important}
              [data-native-panel] [data-native-action]{display:none!important}
              [data-native-panel] > [data-section] {padding-top:16px}
              [data-native-panel] > [data-section] section > div:first-child > h2{display:none}
              [data-native-panel].menu-sheet,[data-native-panel].capture-sheet{--drawer-inset:0px;margin:0!important}
              [data-native-panel].capture-sheet{background:var(--background)!important}
              [data-native-bar]{opacity:0;pointer-events:none}`}
            </style>
            <RouterProvider router={router} />
            <Toaster />
            <NativeNotices />
            {review && copies.length > 0 && (
              <LocalCopies copies={copies} render={render} />
            )}
          </ShowCompletedProvider>
        </TextSizeProvider>
      </ThemeProvider>,
    );
  }
  await whenNodesSyncReady();
  if (nodesLoadError()) throw new Error("Could not sync");
}
export type Command = { session: string; text: string };
export async function apply({ text }: Command) {
  const current = getTreeIndex();
  const drop = capture(current, undefined, null, { label: "capture" });
  try {
    await runStructuralTracked(() => {
      appendChild(null, childrenOf(current, null).at(-1)?.id ?? null, text);
    }).persisted;
  } catch (error) {
    drop();
    throw error;
  }
}
