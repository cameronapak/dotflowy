import { Duration, Effect, Schema } from "effect";

import type { PluginContext } from "../types";

import {
  applyUnfurlTitles,
  newUnfurlLinks,
  trackUnfurlLink,
  type TitleLookup,
  type UnfurlLink,
} from "../../data/link-unfurl";
import { getLiveNode } from "../../data/live-nodes";
import { outlineApi } from "../../data/outline-api";
import { subscribeTree } from "../../data/tree-store";

type Batch = {
  source: string;
  lookups: Set<TitleLookup>;
  unsubscribe: () => void;
  ctx: PluginContext;
};
const pending = new Map<string, Batch>();
const edits = new Map<string, number>();

function prune(nodeId: string, batch: Batch) {
  if (!batch.lookups.size && pending.get(nodeId) === batch) {
    batch.unsubscribe();
    pending.delete(nodeId);
  }
}

export function cancelNodeUnfurl(
  nodeId: string,
  range?: { start: number; end: number },
): void {
  const batch = pending.get(nodeId);
  if (!batch) return;
  for (const lookup of batch.lookups) {
    if (
      !range ||
      (lookup.link.start < range.end && range.start < lookup.link.end)
    )
      batch.lookups.delete(lookup);
  }
  prune(nodeId, batch);
}

// Observe intermediate deletions too: a rescan at reply time alone can't
// distinguish the original from an identical URL reinserted after deletion.
function trackEdits(nodeId: string, batch: Batch) {
  const node = getLiveNode(nodeId);
  const text = !node || node.kind === "embed" ? "" : node.text;
  if (text === batch.source) return;
  for (const lookup of batch.lookups) {
    const link = trackUnfurlLink(batch.source, text, lookup.link);
    if (link) lookup.link = link;
    else batch.lookups.delete(lookup);
  }
  batch.source = text;
  prune(nodeId, batch);
}

function applyTitles(nodeId: string) {
  const batch = pending.get(nodeId);
  if (!batch || edits.has(nodeId)) return;
  trackEdits(nodeId, batch);
  const next = applyUnfurlTitles(batch.source, batch.lookups);
  for (const lookup of batch.lookups)
    if (lookup.title) batch.lookups.delete(lookup);
  prune(nodeId, batch);
  if (next === batch.source) return;
  batch.source = next;
  batch.ctx.mutations.onTextChange(nodeId, next);
}

/** The bullet and its link form can hand focus to each other. Wait until
 * both finish so a title can't reflow typing or invalidate the form's draft. */
export function deferLinkTitles(nodeId: string) {
  edits.set(nodeId, (edits.get(nodeId) ?? 0) + 1);
  return () => {
    // Let Enter finish its split and focus handoff before reading the node.
    queueMicrotask(() => {
      const owners = edits.get(nodeId)! - 1;
      if (owners) {
        edits.set(nodeId, owners);
        return;
      }
      edits.delete(nodeId);
      applyTitles(nodeId);
    });
  };
}

const decodeTitle = Schema.decodeUnknownEffect(
  Schema.Struct({ title: Schema.NullOr(Schema.String) }),
);

function fetchLinkTitleE(
  url: string,
  refresh: boolean,
): Effect.Effect<string | null> {
  const query = `url=${encodeURIComponent(url)}${refresh ? "&refresh=1" : ""}`;
  return Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch(`${outlineApi}/unfurl?${query}`, { signal });
      return res.ok ? res.json() : { title: null };
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap(decodeTitle),
    Effect.map(({ title }) => title),
    Effect.timeoutOrElse({
      duration: Duration.seconds(8),
      orElse: () => Effect.succeed<string | null>(null),
    }),
    Effect.orElseSucceed(() => null),
  );
}

export function unfurlNodeLinks(
  nodeId: string,
  before: string,
  text: string,
  ctx: PluginContext,
  el?: HTMLElement,
): void {
  fetchNodeTitles(nodeId, text, newUnfurlLinks(before, text), false, ctx, el);
}

/** A re-paste requests the current title even for an already labeled link. */
export function refreshNodeLinks(
  nodeId: string,
  links: UnfurlLink[],
  ctx: PluginContext,
  el?: HTMLElement,
): void {
  fetchNodeTitles(
    nodeId,
    getLiveNode(nodeId)?.text ?? "",
    links,
    true,
    ctx,
    el,
  );
}

function fetchNodeTitles(
  nodeId: string,
  source: string,
  links: UnfurlLink[],
  refresh: boolean,
  ctx: PluginContext,
  el?: HTMLElement,
): void {
  if (getLiveNode(nodeId)?.kind === "embed") return;
  const urls = [...new Set(links.map((link) => link.url))];
  if (!urls.length) return;
  const previous = pending.get(nodeId);
  if (previous) trackEdits(nodeId, previous);
  const batch: Batch = pending.get(nodeId) ?? {
    source,
    ctx,
    lookups: new Set<TitleLookup>(),
    unsubscribe: subscribeTree(() => trackEdits(nodeId, batch)),
  };
  pending.set(nodeId, batch);
  // Supersede both outstanding and already deferred results for these URLs.
  for (const lookup of batch.lookups) {
    if (urls.includes(lookup.link.url)) batch.lookups.delete(lookup);
  }
  const requests: TitleLookup[] = links.map((link) => ({ link }));
  for (const request of requests) batch.lookups.add(request);
  ctx.run(
    Effect.forEach(
      urls,
      (url) =>
        Effect.gen(function* () {
          const candidates = requests.filter(
            (request) => request.link.url === url && batch.lookups.has(request),
          );
          if (!candidates.length) return;
          const anchors = [
            ...(el?.querySelectorAll<HTMLElement>("a[data-link]") ?? []),
          ].filter((anchor) =>
            candidates.some(
              ({ link }) => link.token === anchor.getAttribute("data-src"),
            ),
          );
          for (const anchor of anchors) anchor.classList.add("link-unfurling");
          const title = yield* fetchLinkTitleE(url, refresh).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                for (const anchor of anchors)
                  anchor.classList.remove("link-unfurling");
              }),
            ),
          );
          if (!title) return;
          for (const candidate of candidates) candidate.title = title;
          applyTitles(nodeId);
        }),
      { concurrency: 3, discard: true },
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          for (const request of requests)
            if (!request.title) batch.lookups.delete(request);
          prune(nodeId, batch);
        }),
      ),
    ),
  );
}
