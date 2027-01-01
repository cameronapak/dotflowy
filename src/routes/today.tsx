import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { hasNativeHost } from "@/host/native";

import { whenNodesSyncReady } from "../data/collection";
import { getEditorFeatures, loadEditorFeatures } from "../data/editor-features";
import { subscribeTree } from "../data/tree-store";
import { getOrCreateDay } from "../plugins/daily";
import { localDateKey } from "../plugins/daily/daily-index";

export const Route = createFileRoute("/today")({
  component: TodayRedirect,
});

function TodayRedirect() {
  const navigate = useNavigate();
  const redirectStarted = useRef(false);

  useEffect(() => {
    if (redirectStarted.current) return;
    redirectStarted.current = true;

    // Subscribe to the tree store so the classic nodes collection's sync starts
    // (the WebSocket opens on the first subscribeChanges call, gated by
    // tree-store's ensureStarted). Without this, the readiness wait below hangs
    // -- no other component on this route touches the store.
    const unsub = subscribeTree(() => {});

    void (async () => {
      try {
        await loadEditorFeatures();
        if (!getEditorFeatures().daily) {
          toast.info("Daily notes is off");
          navigate({ to: "/", replace: true });
          return;
        }
        await whenNodesSyncReady();
        // /today is a write-intent surface in a browser: seed an empty entry
        // line so the caret has somewhere to land, and focus=last puts it
        // there. iOS cold launch is a reading entry instead: no seeded line
        // and no scroll to the last row as attachments load.
        const native = hasNativeHost();
        const dayId = await getOrCreateDay(localDateKey(), {
          seedEntryLine: !native,
        });
        if (dayId) {
          // Client-side (SPA) navigate, NOT window.location.replace: a hard
          // reload tears down the Effect runtime + sync socket and aborts the
          // structural write that just created the day -- runStructural resolves
          // on the optimistic insert, not the durable commit, so getOrCreateDay
          // returns while `POST /api/nodes {ops}` is still in flight. Staying in
          // the SPA lets that write finish and lands in the live editor with the
          // day already present, so ?focus=last takes effect. `replace` keeps
          // /today out of history (no redirect trap on Back).
          navigate({
            to: "/$nodeId",
            params: { nodeId: dayId },
            search: native ? {} : { focus: "last" },
            replace: true,
          });
        } else {
          toast.error("Couldn’t open today’s daily note");
          navigate({ to: "/", replace: true });
        }
      } catch {
        navigate({ to: "/", replace: true });
      } finally {
        unsub();
      }
    })();
  }, [navigate]);

  return null;
}
