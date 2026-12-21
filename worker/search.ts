import { Data, DateTime, Effect, Predicate, Schema } from "effect";
import { createHash } from "node:crypto";

import { localDateKey } from "../src/data/date-links";
import { redactSpoilers } from "../src/data/spoiler";
import {
  buildTreeIndex,
  childrenOf,
  isNodeLocked,
  trueSourceOf,
  type Node,
  type TreeIndex,
} from "../src/data/tree";
import { legacyNumberedNode } from "./numbered-compat";
import {
  isDailyReference,
  isValidDateKey,
  outlineIndent,
  searchMatches,
  searchNodes,
  type ReadScope,
} from "./outline-ops";

type SearchIndex = TreeIndex & { daily?: ReadonlyMap<string, string> };

export const DailyRowSchema = Schema.Struct({
  key: Schema.String,
  nodeId: Schema.String,
});

export function dailyReverseMap(rows: readonly unknown[]) {
  const map = new Map<string, string>();
  for (const raw of rows) {
    const row = Schema.decodeUnknownOption(DailyRowSchema)(raw);
    if (row._tag === "Some") map.set(row.value.nodeId, row.value.key);
  }
  return map;
}

export const SearchInput = Schema.Struct({
  numbered: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Include numbered Kind values. Omit for legacy bullet-compatible output.",
    }),
  ),
  query: Schema.String.annotate({
    description:
      'DQL: spaces mean AND, uppercase OR joins adjacent terms, - negates, and quotes preserve phrases. Example: is:todo -is:complete #dotflowy. Match creators exactly ignoring case: from:dots, from:grok-bot or from:"My Assistant" for a custom app. Use list_sources when available to discover these filters. Use source:gmail, source:amp, source:web (other sites), source:obsidian or source:slack (native links). has:source-link finds linked notes across services without revealing private URLs. is:agent filters AI authorship independently. Other filters: is:mirror, is:quote, has:link, highlight:red, site:github.com. Plain text ignores case and includes link domains. Tags match whole names. word:x matches a whole word, case:X matches exact case, and /pattern/ is a case-insensitive regular expression. Unsafe or invalid patterns and unknown operators match literal text.',
  }),
  nodeId: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Search this node and its reachable descendants, following mirrors. Omit for the whole outline. Collapse and hide-completed settings do not restrict search.",
    }),
  ),
  startDate: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "First Daily note date (YYYY-MM-DD, inclusive). Requires endDate instead of nodeId.",
    }),
  ),
  endDate: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Last Daily note date (YYYY-MM-DD, inclusive). Requires startDate. Dates select existing Daily notes, not creation or completion times.",
    }),
  ),
  format: Schema.optionalKey(
    Schema.Literals(["full", "compact", "count"]).annotate({
      description:
        "Use full (default) for nodes with IDs, compact for indented text grouped by Daily date without IDs, or count for the total number of matches without notes or pagination.",
    }),
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })).annotate({
      description:
        "Matches per page: full defaults to 25 (max 100), compact to 500 (max 500, fewer for long notes). Omit for count.",
    }),
  ),
  cursor: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(512)).annotate({
      description:
        "Continuation from nextCursor. Repeat the same arguments. If searchable data changes, restart without the cursor.",
    }),
  ),
}).check(
  Schema.makeFilter(({ format, limit, cursor, nodeId, startDate, endDate }) => {
    if (
      (startDate !== undefined || endDate !== undefined) &&
      (nodeId !== undefined ||
        !startDate ||
        !endDate ||
        !isValidDateKey(startDate) ||
        !isValidDateKey(endDate) ||
        startDate > endDate)
    )
      return "Use startDate and endDate together (YYYY-MM-DD, earliest first) instead of nodeId.";
    if (format === "count" && (limit !== undefined || cursor !== undefined))
      return "Omit limit and cursor for count.";
    if (format !== "compact" && limit !== undefined && limit > 100)
      return "Use limit 1–100 for full results or format compact for up to 500.";
    return true;
  }),
);

export const SearchPage = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  count: Schema.optionalKey(Schema.Int),
  nodes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      kind: Schema.NullOr(Schema.Literals(["paragraph", "embed", "numbered"])),
      isTask: Schema.Boolean,
      completed: Schema.Boolean,
      locked: Schema.Boolean,
      mirrorOf: Schema.NullOr(Schema.String),
      path: Schema.Array(Schema.String),
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
export interface SearchPage extends Schema.Schema.Type<typeof SearchPage> {}

const Cursor = Schema.Struct({
  version: Schema.Literal(1),
  fingerprint: Schema.String,
  offset: Schema.Int.check(Schema.isGreaterThan(0)),
});

export class SearchError extends Data.TaggedError("SearchError")<{
  reason: string;
}> {
  get message() {
    return this.reason;
  }
}

// Visit each source at its shallowest depth so a deep mirror cannot hide
// descendants visible through a shallower instance. Record edges in display
// order, not the expanded outline (which can repeat entire subtrees).
function readSnapshot(
  index: TreeIndex,
  scope: ReadScope,
  mode: "outline" | "search",
  maxDepth: number,
) {
  const daily = Predicate.isObject(scope);
  const roots = daily
    ? scope.roots
    : scope === null
      ? childrenOf(index, null).map((n) => n.id)
      : [scope];
  const snapshot = [];
  const expanded = new Set<string>();
  const recorded = new Set<string>();
  let level = roots;
  for (let depth = 0; level.length; depth++) {
    const next: string[] = [];
    for (const id of level) {
      const instance = index.byId.get(id);
      if (!instance) continue;
      const source = trueSourceOf(index, id);
      const node = index.byId.get(source) ?? instance;
      const children: string[] = [];
      if (
        depth < maxDepth &&
        !expanded.has(source) &&
        !isDailyReference(scope, instance)
      ) {
        expanded.add(source);
        for (const child of childrenOf(index, source)) {
          if (daily && scope.dates.has(child.id)) continue;
          children.push(child.id);
          next.push(child.id);
        }
      }
      // updatedAt would leak edits inside spoiler interiors. Locks can be
      // inherited from a parent outside this branch, including via mirrors.
      if (!recorded.has(node.id)) {
        recorded.add(node.id);
        snapshot.push([
          node.id,
          redactSpoilers(node.text),
          node.kind,
          node.isTask,
          node.completed,
          mode === "search" ? node.origin : null,
          index.sourceFacts?.get(source),
          // has:children examines physical children, including relocated days.
          daily && !!index.childrenByParent.get(source)?.length,
        ]);
      }
      snapshot.push([
        id,
        // Preserve sibling-chain changes even when the fallback order is unchanged.
        depth === 0 && scope !== null ? null : instance.prevSiblingId,
        instance.mirrorOf,
        isNodeLocked(index, id),
        mode === "outline" && instance.bookmarkedAt !== null,
        children,
      ]);
    }
    level = next;
  }
  return [
    daily ? roots.map((id) => [id, scope.dates.get(id)]) : roots,
    snapshot,
  ];
}

export const readContinuation = Effect.fn("Outline.readContinuation")(
  function* (
    index: TreeIndex,
    token: string | undefined,
    scope: ReadScope,
    options:
      | { mode: "outline"; maxDepth: number }
      | {
          mode: "search";
          format?: "compact";
          query: string;
          startDate: string | undefined;
          endDate: string | undefined;
          limit: number;
          numbered: boolean;
          today: string;
        },
  ) {
    const { mode } = options;
    let cursor: typeof Cursor.Type | undefined;
    if (token !== undefined) {
      cursor = yield* Effect.try({
        try: () => Schema.decodeUnknownSync(Cursor)(JSON.parse(atob(token))),
        catch: () =>
          new SearchError({
            reason: `Invalid ${mode} cursor. Restart without the cursor.`,
          }),
      });
    }
    const snapshot = createHash("sha256")
      .update(
        JSON.stringify([
          1,
          options,
          scope === null ? null : Predicate.isObject(scope) ? "daily" : scope,
          readSnapshot(
            index,
            scope,
            mode,
            options.mode === "outline" ? options.maxDepth : Infinity,
          ),
        ]),
      )
      .digest("hex");
    // Bind the position before replaying any rows. This is a consistency
    // check, not an authorization token: the server always scopes the read.
    const fingerprint = (offset: number) =>
      createHash("sha256").update(`${snapshot}:${offset}`).digest("base64url");
    if (cursor && cursor.fingerprint !== fingerprint(cursor.offset)) {
      return yield* Effect.fail(
        new SearchError({
          reason:
            "Outline changed or options differ. Restart without the cursor.",
        }),
      );
    }
    const offset = cursor?.offset ?? 0;
    return {
      offset,
      next: (count: number) =>
        btoa(
          JSON.stringify({
            version: 1,
            fingerprint: fingerprint(offset + count),
            offset: offset + count,
          }),
        ),
    };
  },
);

// Budget the escaped text, not UTF-16 code units. A single oversized match
// travels alone so even a long note can be read without losing a suffix.
const compactBytes = 32 * 1024;
const encoder = new TextEncoder();

function compactPage(
  matches: ReturnType<typeof searchMatches>,
  offset: number,
  limit: number,
  filtered: boolean,
) {
  const lines: string[] = [];
  const parents: string[] = [];
  let bytes = 0;
  let previousDay: string | undefined;
  let more = false;
  for (const { node, path, day } of matches) {
    if (lines.length === limit) {
      more = true;
      break;
    }
    const dayRoot = day !== undefined && !path.length;
    // A filtered-out parent breaks the displayed branch. Absolute depth
    // would attach its children to an unrelated preceding match.
    let depth = Math.max(0, path.length - 1);
    if (filtered) {
      const parent = path.at(-1);
      while (parents.length && parents.at(-1) !== parent?.id) parents.pop();
      depth = parents.length;
      if (!dayRoot) parents.push(node.id);
    }
    // Replay ancestry across page boundaries, but format only this page.
    if (offset-- > 0) continue;
    const header = day && day !== previousDay ? `## ${day}` : "";
    const indent = outlineIndent(depth);
    const marker =
      node.kind === null && node.isTask
        ? node.completed
          ? "[x]"
          : "[ ]"
        : node.completed
          ? "- (completed)"
          : "-";
    const text = node.text.replace(/\r\n?|\n/g, `\n${indent}  `);
    const line =
      dayRoot && marker === "-"
        ? header + (text && text !== day ? `: ${text}` : "")
        : `${header ? header + "\n" : ""}${indent}${marker} ${text || "(empty)"}`;
    bytes += encoder.encode(JSON.stringify(line)).length;
    if (lines.length && bytes > compactBytes) {
      more = true;
      break;
    }
    lines.push(line);
    previousDay = day;
  }
  return { text: lines.join("\n"), size: lines.length, more };
}

export const searchPage = Effect.fn("Search.page")(function* (
  index: SearchIndex,
  input: typeof SearchInput.Type,
) {
  // Date-link reading labels depend on today. Use the same day for matching and continuation.
  const today = localDateKey(DateTime.toDateUtc(yield* DateTime.now));
  const rootId = input.nodeId ?? null;
  const compact = input.format === "compact";
  const limit = input.limit ?? (compact ? 500 : 25);
  const { startDate, endDate } = input;
  let scope: ReadScope = rootId;
  if (startDate !== undefined && endDate !== undefined) {
    if (!index.daily)
      return yield* new SearchError({ reason: "Daily index unavailable." });
    const dates = new Map(
      [...index.daily].filter(
        ([id, date]) => index.byId.has(id) && isValidDateKey(date),
      ),
    );
    const roots = [...dates]
      .filter(([, date]) => date >= startDate && date <= endDate)
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([id]) => id);
    scope = { roots, dates };
  }
  if (rootId !== null && !index.byId.has(rootId)) {
    return yield* new SearchError({
      reason:
        "Search root node not found. Choose an existing scope and restart without the cursor.",
    });
  }
  if (input.format === "count") {
    let count = 0;
    for (const _match of searchMatches(index, input.query, scope, today))
      count++;
    return { nodes: [], count, nextCursor: null } satisfies SearchPage;
  }
  const continuation = readContinuation(index, input.cursor, scope, {
    mode: "search",
    ...(compact && { format: "compact" }),
    query: input.query,
    startDate,
    endDate,
    limit,
    numbered: input.numbered === true,
    today,
  });
  // A complete first page never needs a snapshot fingerprint.
  const resumed = input.cursor === undefined ? undefined : yield* continuation;
  const offset = resumed?.offset ?? 0;
  const summary = compact
    ? compactPage(
        searchMatches(index, input.query, scope, today),
        offset,
        limit,
        input.query.trim() !== "",
      )
    : undefined;
  const hits = summary
    ? []
    : searchNodes(index, input.query, limit + 1, scope, offset, today);
  const size = summary?.size ?? Math.min(limit, hits.length);
  if (offset && !size) {
    return yield* Effect.fail(
      new SearchError({
        reason: "Invalid search cursor. Restart without the cursor.",
      }),
    );
  }
  const selected = hits.slice(0, limit);
  const nodes =
    input.numbered === true ? selected : selected.map(legacyNumberedNode);
  const more = summary?.more ?? hits.length > limit;
  const nextCursor = more
    ? (resumed ?? (yield* continuation)).next(size)
    : null;
  return {
    nodes,
    nextCursor,
    ...(summary && { text: summary.text }),
  } satisfies SearchPage;
});

// The DO and the fixture capture all inputs synchronously before yielding.
// Only a page or a recoverable refusal crosses the RPC boundary.
export function searchSnapshot(
  input: typeof SearchInput.Type,
  nodes: Node[],
  sourceFacts: TreeIndex["sourceFacts"],
  dailyRows?: readonly unknown[],
): Promise<SearchPage | { error: string }> {
  const index: SearchIndex = buildTreeIndex(nodes);
  if (sourceFacts) index.sourceFacts = sourceFacts;
  if (dailyRows) index.daily = dailyReverseMap(dailyRows);
  return Effect.runPromise(
    searchPage(index, input).pipe(
      Effect.catchTag("SearchError", ({ reason }) =>
        Effect.succeed({ error: reason }),
      ),
    ),
  );
}
