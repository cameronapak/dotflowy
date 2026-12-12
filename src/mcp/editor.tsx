import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  Outlet,
  useLocation,
} from "@tanstack/react-router";
import { Schema } from "effect";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import type { ChangeOp } from "../data/wire-schema";

import { ColorThemeSync } from "../components/color-theme";
import { DeleteConfirmDialog } from "../components/delete-confirm-dialog";
import { MirrorPlaces } from "../components/mirror-places";
import { MoveDialog } from "../components/move-dialog";
import { NodeSwitcher } from "../components/node-switcher";
import { OutlineEditor } from "../components/OutlineEditor";
import { PluginEditorAppearance } from "../components/plugin-editor-appearance";
import { QuickAdd } from "../components/quick-add";
import { ShowCompletedProvider } from "../components/show-completed-provider";
import { SpotlightController } from "../components/spotlight-mode";
import { TextSizeProvider } from "../components/text-size-provider";
import { ThemeProvider } from "../components/theme-provider";
import { Toaster } from "../components/ui/sonner";
import { waitForPendingWrites } from "../data/api";
import { getNodeActionBridge } from "../data/command-bridge";
import { localDateKey } from "../data/date-links";
import { setText } from "../data/mutations";
import { validateOutlineSearch } from "../data/tags";
import { childrenOf, type Node } from "../data/tree";
import { getTreeIndex, useSyncReady } from "../data/tree-store";
import { THEME_KEY } from "../lib/storage-keys";
import { openFocusPicker } from "../plugins/focus/picker";
import { TagColorStyles } from "../plugins/tags/tag-color-menu";
import { request, call, type Session } from "./entry";

const Day = Schema.Struct({ nodeId: Schema.String });
function different(previous: Node, value: Node) {
  // SAFETY: Keys come from a Node decoded by the wire schema.
  const keys = Object.keys(previous) as (keyof Node)[];
  return keys.some((key) => value[key] !== previous[key]);
}
function changes(before: Node[], after: Node[]) {
  const old = new Map(before.map((n) => [n.id, n]));
  const ops: ChangeOp[] = [];
  for (const value of after) {
    const previous = old.get(value.id);
    if (!previous) ops.push({ op: "insert", value });
    else if (different(previous, value)) ops.push({ op: "update", value });
    old.delete(value.id);
  }
  for (const key of old.keys()) ops.push({ op: "delete", key });
  return ops;
}
interface Branch {
  text: string;
  isTask: boolean;
  kind: Node["kind"];
  children: Branch[];
}
function forest(parent: string | null): Branch[] {
  return childrenOf(getTreeIndex(), parent).map((n) => {
    if (n.mirrorOf || n.completed || n.locked)
      throw Error("Drafts support new, unlocked, incomplete nodes only.");
    return {
      text: n.text,
      isTask: n.isTask,
      kind: n.kind,
      children: forest(n.id),
    };
  });
}
export function mount(host: HTMLElement, session: Session, theme?: string) {
  if (theme === "dark" || theme === "light")
    localStorage.setItem(THEME_KEY, theme);
  const { view } = session;
  if (view.presentation !== "editor") host.dataset.compact = "";
  if (view.presentation === "node") host.dataset.single = "";
  const target = view.root ?? view.rows?.[0]?.id;
  const initial = view.root ?? view.nodeId ?? (view.day ? target : undefined);
  const history = createMemoryHistory({
    initialEntries: [
      (initial ? "/" + encodeURIComponent(initial) : "/") +
        (view.query ? "?q=" + encodeURIComponent(view.query) : ""),
    ],
  });
  function Toolbar() {
    const ready = useSyncReady();
    const [status, note] = useState(
      view.draft ? (view.day ? "New daily note" : "Draft") : "",
    );
    const [outdated, markOutdated] = useState(false);
    const [busy, setBusy] = useState(false);
    const [full, expand] = useState(view.presentation === "editor");
    const [saved, finish] = useState(false);
    const [dest, choose] = useState(view.day ? "today" : "");
    const [search, query] = useState("");
    const [matches, results] = useState<
      { id: string; text: string; path: string[] }[]
    >([]);
    const [reviewed, review] = useState<string>();
    const [suggested, suggest] = useState(false);
    const path = useLocation({ select: (l) => l.pathname });
    const current = decodeURIComponent(path.slice(1));
    const today = session.seed.kv["daily-index"]?.find(
      (row) => row.key === localDateKey(),
    )?.value;
    const day = Schema.decodeUnknownOption(Day)(today);
    async function run(fn: () => Promise<string | void>) {
      if (busy) return;
      setBusy(true);
      try {
        note((await fn()) || "");
      } catch (error) {
        note(
          error instanceof Error
            ? error.message
            : "Could not complete the request.",
        );
      } finally {
        setBusy(false);
      }
    }
    async function mode(mode: string) {
      if (mode !== "pip") {
        host.toggleAttribute("data-compact", mode === "inline");
        expand(mode !== "inline");
      }
      await request("ui/request-display-mode", { mode });
    }
    async function save() {
      const canvas = host.querySelector("main");
      if (canvas) canvas.inert = true;
      try {
        return await commit();
      } finally {
        if (canvas && !host.hasAttribute("data-saved")) canvas.inert = false;
      }
    }
    async function commit() {
      await waitForPendingWrites();
      const nodes = Array.from(getTreeIndex().byId.values());
      if (view.draft) {
        if (!dest) return "Choose a destination.";
        if (!nodes.length) return "Add a node first.";
        const destination =
          dest === "today"
            ? { date: view.day ?? localDateKey() }
            : dest === "home"
              ? {}
              : { parentId: dest };
        await call("add_subtree", {
          sourceApp: "ChatGPT",
          nodes: forest(null),
          ...destination,
        });
        host.dataset.saved = "";
        finish(true);
        host.querySelector("main")?.setAttribute("inert", "");
        return "Saved to Dotflowy.";
      }
      const ops = changes(session.seed.nodes, nodes);
      if (!ops.length) return "No changes.";
      const deletions = ops.filter((o) => o.op === "delete").length;
      if (deletions && reviewed !== JSON.stringify(ops)) {
        review(JSON.stringify(ops));
        return (
          "Delete " + deletions + " nodes? Select Confirm save to continue."
        );
      }
      const response = await call("save_editor", {
        seq: session.seq,
        ops,
        sourceApp: "ChatGPT",
      });
      if (response._meta?.seq === undefined)
        throw Error("Check Dotflowy before retrying.");
      session.seq = response._meta.seq;
      session.seed.nodes = nodes;
      if (suggested) delete view.proposedText;
      review(undefined);
      return "Saved to Dotflowy.";
    }
    return (
      <div className="mcp-bar">
        <button onClick={() => run(() => mode(full ? "inline" : "fullscreen"))}>
          {full ? "Inline" : "Open editor"}
        </button>
        {full && (
          <button onClick={() => run(() => mode("pip"))}>Pop out</button>
        )}
        {!view.draft && (
          <>
            {current && (
              <button
                onClick={() => {
                  const bridge = getNodeActionBridge();
                  if (bridge) openFocusPicker(current, bridge.getCtx());
                }}
              >
                Focus
              </button>
            )}
            <details className="mcp-more">
              <summary>More</summary>
              <div
                onClick={(e) =>
                  e.currentTarget.closest("details")?.removeAttribute("open")
                }
              >
                <button
                  onClick={() => {
                    delete host.dataset.single;
                    history.push("/");
                  }}
                >
                  Home
                </button>
                {day._tag === "Some" && (
                  <button
                    onClick={() => {
                      delete host.dataset.single;
                      history.push("/" + encodeURIComponent(day.value.nodeId));
                    }}
                  >
                    Today
                  </button>
                )}
                <button
                  onClick={() => {
                    delete host.dataset.single;
                    history.push("/?q=is%3Atodo%20-is%3Acomplete");
                  }}
                >
                  Open tasks
                </button>
                {current && (
                  <button
                    onClick={() =>
                      run(async () => {
                        await request("ui/open-link", {
                          url:
                            "https://app.dotflowy.com/" +
                            encodeURIComponent(current),
                        });
                      })
                    }
                  >
                    Open in Dotflowy
                  </button>
                )}
                {current && !outdated && (
                  <button
                    disabled={!ready || busy}
                    onClick={() =>
                      run(async () => {
                        await waitForPendingWrites();
                        if (
                          changes(
                            session.seed.nodes,
                            Array.from(getTreeIndex().byId.values()),
                          ).length
                        )
                          return "Save changes first.";
                        await call("mirror_to_today", {
                          sourceApp: "ChatGPT",
                          nodeId: current,
                          timeZone:
                            Intl.DateTimeFormat().resolvedOptions().timeZone,
                        });
                        markOutdated(true);
                        host.querySelector("main")?.setAttribute("inert", "");
                        return "Mirrored. Reopen the editor for a fresh snapshot.";
                      })
                    }
                  >
                    Mirror to Today
                  </button>
                )}
              </div>
            </details>
            {view.proposedText !== undefined &&
              current === target &&
              target && (
                <button
                  disabled={!ready || busy}
                  onClick={() =>
                    run(async () => {
                      const original = view.rows?.[0]?.text;
                      if (
                        original === undefined ||
                        getTreeIndex().byId.get(target)?.text !==
                          (suggested ? view.proposedText : original)
                      )
                        return "The original changed. Reopen the suggestion.";
                      setText(
                        target,
                        suggested ? original : (view.proposedText ?? ""),
                      );
                      suggest(!suggested);
                      return suggested
                        ? "Original"
                        : "Preview only. Save to apply.";
                    })
                  }
                >
                  {suggested ? "Restore original" : "Preview suggestion"}
                </button>
              )}
          </>
        )}
        {view.draft && !saved && (
          <>
            <input
              aria-label="Find a parent"
              placeholder="Find a parent"
              value={search}
              onChange={(e) => query(e.target.value)}
            />
            <button
              disabled={!search || busy}
              onClick={() =>
                run(async () => {
                  const response = await call("search_nodes", {
                    query: search,
                    limit: 15,
                  });
                  results(response.structuredContent?.nodes ?? []);
                  choose("");
                })
              }
            >
              Search
            </button>
            <select
              aria-label="Save under"
              value={dest}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Choose destination</option>
              <option value="home">Top level</option>
              <option value="today">{view.day ?? "Today"}</option>
              {matches.map((n) => (
                <option value={n.id} key={n.id}>
                  {[...n.path, n.text].join(" / ")}
                </option>
              ))}
            </select>
          </>
        )}
        {!saved && !outdated && (
          <button
            className="primary"
            disabled={!ready || busy}
            onClick={() => run(save)}
          >
            {reviewed
              ? "Confirm save"
              : view.draft
                ? "Save outline"
                : "Save changes"}
          </button>
        )}
        <span role="status">{busy ? "Working..." : status}</span>
      </div>
    );
  }
  function Shell() {
    return (
      <ThemeProvider>
        <TextSizeProvider>
          <ShowCompletedProvider>
            <Toolbar />
            <main className="outline-shell">
              <Outlet />
            </main>
            <NodeSwitcher />
            <QuickAdd />
            <MoveDialog />
            <DeleteConfirmDialog />
            <MirrorPlaces />
            <TagColorStyles />
            <ColorThemeSync />
            <SpotlightController />
            <PluginEditorAppearance />
            <Toaster />
          </ShowCompletedProvider>
        </TextSizeProvider>
      </ThemeProvider>
    );
  }
  const root = createRootRoute({ component: Shell });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    validateSearch: validateOutlineSearch,
    component: () => <OutlineEditor rootId={null} />,
  });
  const zoom = createRoute({
    getParentRoute: () => root,
    path: "$nodeId",
    validateSearch: validateOutlineSearch,
    component: Zoom,
  });
  function Zoom() {
    const { nodeId } = zoom.useParams();
    return <OutlineEditor key={nodeId} rootId={nodeId} />;
  }
  const router = createRouter({
    routeTree: root.addChildren([home, zoom]),
    history,
  });
  createRoot(host).render(<RouterProvider router={router} />);
}
