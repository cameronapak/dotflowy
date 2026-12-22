import { Duration, Effect, Schema } from "effect";

import type { PluginContext } from "../types";

import {
  applyUnfurlTitle,
  newUnfurlLinks,
  type UnfurlLink,
} from "../../data/link-unfurl";
import { getLiveNode } from "../../data/live-nodes";
import { outlineApi } from "../../data/outline-api";

const pending = new Map<string, Set<{ cancelled: boolean }>>();
type ReadyTitle = { link: UnfurlLink; title: string };
type Edit = { owners: number; titles: ReadyTitle[]; ctx?: PluginContext };
const edits = new Map<string, Edit>();

export function cancelNodeUnfurl(nodeId: string): void {
  const edit = edits.get(nodeId);
  if (edit) edit.titles.length = 0;
  for (const request of pending.get(nodeId) ?? []) request.cancelled = true;
}

// Read at application time: edits, a split, or a deletion can all happen
// between the title response and the end of editing.
function applyTitles(nodeId: string, titles: ReadyTitle[], ctx: PluginContext) {
  const node = getLiveNode(nodeId);
  if (!node || node.kind === "embed") return;
  const next = titles.reduce(
    (text, { link, title }) => applyUnfurlTitle(text, link, title),
    node.text,
  );
  if (next !== node.text) ctx.mutations.onTextChange(nodeId, next);
}

/** The bullet and its link form can hand focus to each other. Wait until
 * both finish so a title can't reflow typing or invalidate the form's draft. */
export function deferLinkTitles(nodeId: string) {
  const edit: Edit = edits.get(nodeId) ?? { owners: 0, titles: [] };
  edits.set(nodeId, edit);
  edit.owners++;
  return () => {
    // Let Enter finish its split and focus handoff before reading the node.
    queueMicrotask(() => {
      if (--edit.owners) return;
      edits.delete(nodeId);
      if (edit.ctx && edit.titles.length)
        applyTitles(nodeId, edit.titles, edit.ctx);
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
  fetchNodeTitles(nodeId, newUnfurlLinks(before, text), false, ctx, el);
}

/** A re-paste asks for the page's current title, skipping the shared cache. */
export function refreshNodeLinks(
  nodeId: string,
  links: UnfurlLink[],
  ctx: PluginContext,
  el?: HTMLElement,
): void {
  fetchNodeTitles(nodeId, links, true, ctx, el);
}

function fetchNodeTitles(
  nodeId: string,
  links: UnfurlLink[],
  refresh: boolean,
  ctx: PluginContext,
  el?: HTMLElement,
): void {
  if (getLiveNode(nodeId)?.kind === "embed") return;
  const urls = [...new Set(links.map((link) => link.url))];
  if (!urls.length) return;
  const request = { cancelled: false };
  const requests = pending.get(nodeId) ?? new Set();
  requests.add(request);
  pending.set(nodeId, requests);
  ctx.run(
    Effect.forEach(
      urls,
      (url) =>
        Effect.gen(function* () {
          const candidates = links.filter((link) => link.url === url);
          const anchors = [
            ...(el?.querySelectorAll<HTMLElement>("a[data-link]") ?? []),
          ].filter((anchor) =>
            candidates.some(
              (link) => link.token === anchor.getAttribute("data-src"),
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
          if (!title || request.cancelled) return;
          const titles = candidates.map((link) => ({ link, title }));
          const edit = edits.get(nodeId);
          if (edit) {
            edit.titles.push(...titles);
            edit.ctx = ctx;
          } else applyTitles(nodeId, titles, ctx);
        }),
      { concurrency: 3, discard: true },
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          requests.delete(request);
          if (!requests.size) pending.delete(nodeId);
        }),
      ),
    ),
  );
}
