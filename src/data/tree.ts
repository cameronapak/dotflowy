import type { Node } from "./schema";
import type { SourceFact } from "./source-apps";

import { hasCryptoRandomUuid } from "../env";
import { parseDateLinkKeys } from "./date-links";
import { parseNodeLinks } from "./node-links";
import { orderSiblings } from "./sibling-chain";
import { parseTags, type TagEntry } from "./tags";

export type { Node, NodeKind } from "./schema";

/**
 * In-memory index over the flat node list.
 *
 * `childrenByParent` holds each parent's children as an ordered array of **ids**
 * (not Node objects); every node read goes through `byId`, the single source of
 * truth for the live row. That shape is load-bearing for the incremental
 * maintenance in `tree-store.ts` (the Phase A scaling win — PRD
 * scale-outline): a text/field keystroke leaves the id arrays untouched, so the
 * store patches one `byId` entry in O(1) instead of rebuilding the whole index.
 * A full `buildTreeIndex` is still the snapshot/fallback path.
 */
export interface TreeIndex {
  /** Searchable provenance only. Never expose private URLs to search readers. */
  sourceFacts?: ReadonlyMap<string, SourceFact>;
  /** parentId -> ordered child *ids*, plus the synthetic ROOT_PARENT for top-level */
  childrenByParent: Map<string, string[]>;
  byId: Map<string, Node>;
  /**
   * Reverse mirror index: a source node's id -> ids of the *mirror*
   * nodes pointing at it (`mirrorOf === sourceId`). Built here and maintained
   * incrementally in tree-store.ts alongside `childrenByParent`.
   */
  mirrorsBySource: Map<string, string[]>;
  /** Canonical content ids covered by a direct, ancestor, or mirror-crossing
   * lock. Rebuilt only when structure, mirrors, or direct locks move. */
  lockedContentIds: Set<string>;
  /**
   * Reverse LINK index: a target node's id -> ids of the nodes whose
   * TEXT links to it (`[[targetId]]` tokens, parsed by node-links.ts). Derived,
   * never stored on the target; deduped by referring node. Built here and
   * maintained incrementally in tree-store.ts. Powers the zoomed view's
   * "{n} backlinks" chrome (unified with {@link dateMentionsByKey} on day
   * pages). Empty for a link-free outline.
   */
  linksByTarget: Map<string, string[]>;
  /**
   * Reverse DATE-MENTION index: a local `YYYY-MM-DD` key -> ids of
   * nodes whose TEXT mentions that day via `[[YYYY-MM-DD]]` tokens (parsed by
   * date-links.ts). Mentions never mint day notes. Built here and maintained
   * incrementally in tree-store.ts. Unified with {@link linksByTarget} on a
   * zoomed day. Empty for a date-token-free outline.
   */
  dateMentionsByKey: Map<string, string[]>;
  /**
   * Maintained `#tag` corpus (the `src/data/tags.ts` split): a case-folded key
   * -> {@link TagEntry}, built here and maintained incrementally in
   * tree-store.ts alongside `linksByTarget`. Powers the `#` autocomplete picker
   * via `collectTagCorpus` (tags.ts) so it reads O(distinct tags) instead of
   * re-scanning every node's text per keystroke while the menu is open.
   */
  tagCorpus: Map<string, TagEntry>;
}

/** Synthetic parent id for top-level nodes (those with parentId === null). */
const ROOT_PARENT = "__root__";

/** The `childrenByParent` key for a node: its parentId, or ROOT_PARENT for
 *  top-level. Exported for the incremental store maintenance in tree-store.ts. */
export function parentKeyOf(node: Node): string {
  return node.parentId ?? ROOT_PARENT;
}

export function buildTreeIndex(nodes: Node[]): TreeIndex {
  const byId = new Map<string, Node>();
  const unsorted = new Map<string, Node[]>();

  for (const node of nodes) {
    byId.set(node.id, node);
    const key = parentKeyOf(node);
    const list = unsorted.get(key);
    if (list) list.push(node);
    else unsorted.set(key, [node]);
  }

  // Each parent's child list is ordered by following the prevSiblingId chain;
  // orderSiblings (sibling-chain.ts) owns that walk and the orphan-append. We
  // store the ordered *ids* (node reads go through byId).
  const childrenByParent = new Map<string, string[]>();
  for (const [parentKey, list] of unsorted) {
    childrenByParent.set(
      parentKey,
      orderSiblings(list).map((n) => n.id),
    );
  }

  // Reverse mirror index: bucket each mirror's id under its source.
  // Source order within a bucket is arbitrary (callers sort if they care).
  const mirrorsBySource = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.mirrorOf) continue;
    const list = mirrorsBySource.get(node.mirrorOf);
    if (list) list.push(node.id);
    else mirrorsBySource.set(node.mirrorOf, [node.id]);
  }

  const partialIndex = {
    childrenByParent,
    byId,
    mirrorsBySource,
  };
  const lockedContentIds = computeLockedContentIds(partialIndex);

  // Reverse link index: bucket each referrer under every node its
  // text links to. parseNodeLinks bails on link-free text, so this pass costs
  // one `includes` per node when no links exist.
  const linksByTarget = new Map<string, string[]>();
  for (const node of nodes) {
    for (const target of parseNodeLinks(node.text)) {
      const list = linksByTarget.get(target);
      if (list) list.push(node.id);
      else linksByTarget.set(target, [node.id]);
    }
  }

  // Reverse date-mention index: bucket each referrer under every
  // day key its text mentions. parseDateLinkKeys bails on `[[`-free text.
  const dateMentionsByKey = new Map<string, string[]>();
  for (const node of nodes) {
    for (const key of parseDateLinkKeys(node.text)) {
      const list = dateMentionsByKey.get(key);
      if (list) list.push(node.id);
      else dateMentionsByKey.set(key, [node.id]);
    }
  }

  // Tag corpus (the tags.ts split): bucket each distinct tag under its
  // case-folded key, first-seen casing wins -- the same dedupe rule
  // `collectAllTags` applies in one pass, kept live instead of rebuilt.
  // parseTags bails before any regex work on tag-free text.
  const tagCorpus = new Map<string, TagEntry>();
  for (const node of nodes) {
    for (const tag of parseTags(node.text)) {
      const key = tag.toLowerCase();
      const entry = tagCorpus.get(key);
      if (entry) entry.count++;
      else tagCorpus.set(key, { tag, count: 1 });
    }
  }

  return {
    childrenByParent,
    byId,
    mirrorsBySource,
    lockedContentIds,
    linksByTarget,
    dateMentionsByKey,
    tagCorpus,
  };
}

/** Derive every canonical content id covered by direct locks. Traversing a
 * mirror follows its source children, so a lock cannot be changed elsewhere
 * through another instance. The visited set also caps corrupted mirror cycles. */
export function computeLockedContentIds(
  index: Pick<TreeIndex, "byId" | "childrenByParent" | "mirrorsBySource">,
): Set<string> {
  const locked = new Set<string>();
  const stack = [...index.byId.values()]
    .filter((node) => node.locked)
    .map((node) => node.mirrorOf ?? node.id);
  while (stack.length) {
    const id = stack.pop()!;
    const sourceId = index.byId.get(id)?.mirrorOf ?? id;
    if (locked.has(sourceId)) continue;
    locked.add(sourceId);
    const childIds = index.childrenByParent.get(sourceId) ?? [];
    for (const childId of childIds) {
      const child = index.byId.get(childId);
      if (child) stack.push(child.mirrorOf ?? child.id);
    }
  }
  return locked;
}

/** Whether `id`'s shared content is directly or transitively locked. */
export function isNodeLocked(index: TreeIndex, id: string): boolean {
  return index.lockedContentIds.has(trueSourceOf(index, id));
}

/** Whether another direct lock still covers this node after its own direct lock
 * is ignored. This disables nested lock controls until the outer lock is gone. */
export function isNodeInheritedLocked(index: TreeIndex, id: string): boolean {
  const sourceId = trueSourceOf(index, id);
  const source = index.byId.get(sourceId);
  if (!source?.locked) return isNodeLocked(index, sourceId);
  const byId = new Map(index.byId);
  byId.set(sourceId, { ...source, locked: false });
  return computeLockedContentIds({
    byId,
    childrenByParent: index.childrenByParent,
    mirrorsBySource: index.mirrorsBySource,
  }).has(sourceId);
}

/** Whether deleting any physical subtree rooted at `ids` would remove content
 * covered by an effective lock. */
export function subtreeContainsLocked(
  index: TreeIndex,
  ids: readonly string[],
): boolean {
  const stack = [...ids];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = index.byId.get(id);
    // A mirror instance outside the protected subtree may be removed without
    // changing its locked source content. A real source, direct lock, or locked
    // physical ancestor may not.
    if (node?.locked || (!node?.mirrorOf && isNodeLocked(index, id)))
      return true;
    for (const child of childrenOf(index, id)) stack.push(child.id);
  }
  return false;
}

export function childrenOf(index: TreeIndex, parentId: string | null): Node[] {
  const ids = index.childrenByParent.get(parentId ?? ROOT_PARENT);
  if (!ids) return [];
  const out: Node[] = [];
  for (const id of ids) {
    const node = index.byId.get(id);
    if (node) out.push(node);
  }
  return out;
}

/** Replay moves against a snapshot without mutating it. Only touched parents
 * need a forward chain; each splice then changes at most three pointers.
 * Callers own validation, lock policy and how the final rows are persisted. */
export function createMovePlan(index: TreeIndex) {
  const changes = new Map<string, Node>();
  const get = (id: string) => changes.get(id) ?? index.byId.get(id);
  const chains = new Map<string | null, Map<string | null, string> | null>();

  function followers(parent: string | null) {
    const cached = chains.get(parent);
    if (cached) return cached;
    let children: Node[];
    if (cached === null) {
      // For broken lists, reproduce the snapshot's arrival-order tie break
      // after each splice instead of assuming a unique successor.
      const rows: Node[] = [];
      for (const key of index.byId.keys()) {
        const row = get(key)!;
        if (row.parentId === parent) rows.push(row);
      }
      children = orderSiblings(rows);
    } else children = childrenOf(index, parent);
    const next = new Map<string | null, string>();
    let prev: string | null = null;
    let valid = true;
    for (const child of children) {
      if (child.prevSiblingId !== prev) valid = false;
      next.set(prev, child.id);
      prev = child.id;
    }
    chains.set(parent, valid ? next : null);
    return next;
  }

  function move(id: string, parent: string | null, after: string | null) {
    const node = get(id);
    if (!node || id === parent || id === after) return false;
    if (node.parentId === parent && node.prevSiblingId === after) return false;
    const from = followers(node.parentId);
    const to = parent === node.parentId ? from : followers(parent);
    const oldNext = from.get(id);
    const newNext = to.get(after);
    from.delete(id);
    changes.set(id, { ...node, parentId: parent, prevSiblingId: after });
    if (oldNext !== undefined) {
      from.set(node.prevSiblingId, oldNext);
      changes.set(oldNext, {
        ...get(oldNext)!,
        prevSiblingId: node.prevSiblingId,
      });
    } else from.delete(node.prevSiblingId);
    to.set(after, id);
    if (newNext !== undefined && newNext !== id) {
      to.set(id, newNext);
      changes.set(newNext, { ...get(newNext)!, prevSiblingId: id });
    }
    return true;
  }
  return { get, move, changes };
}

/**
 * The mirror instances that deleting `ids` (and their subtrees) would ORPHAN: a
 * source in the deletion set whose mirror lives OUTSIDE it. Empty = safe.
 *
 * `removeNode` cascades, so the whole subtree of each id is collected, then any
 * mirror whose source is being deleted but which itself survives is an orphan.
 * Deleting a source-and-all-its-mirrors together (both in the set) is safe;
 * deleting a plain mirror is always safe (a mirror is never a source). The
 * caller blocks the delete when this is non-empty (promote-on-delete
 * is Stage 3, so v1 protects rather than orphans). Mirror-free outline -> the
 * `mirrorsBySource` lookups all miss, so this is O(subtree) and returns [].
 */
export function orphanedMirrorsBy(index: TreeIndex, ids: string[]): string[] {
  const deleting = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    if (deleting.has(id)) continue;
    deleting.add(id);
    for (const k of childrenOf(index, id)) stack.push(k.id);
  }
  const orphans: string[] = [];
  for (const sourceId of deleting) {
    const mirrors = index.mirrorsBySource.get(sourceId);
    if (!mirrors) continue;
    for (const m of mirrors) if (!deleting.has(m)) orphans.push(m);
  }
  return orphans;
}

/**
 * Total node count of the subtrees rooted at `ids` (each root included),
 * deduped when one id sits inside another root's subtree. The cheap gate for
 * the big-delete confirmation — the full {@link planRemoveSubtrees} is built
 * only after the user confirms.
 */
export function countSubtreeNodes(index: TreeIndex, ids: string[]): number {
  const seen = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || !index.byId.has(id)) continue;
    seen.add(id);
    for (const k of childrenOf(index, id)) stack.push(k.id);
  }
  return seen.size;
}

export interface RemovePlan {
  /** Every doomed id, children-before-parents and tail-siblings-first (reverse
   *  depth-first pre-order) — so when the DO chunks the batch into ≤500-op
   *  frames, no frame prefix ever orphans a surviving child under a deleted
   *  parent. */
  deleteIds: string[];
  /** Survivors whose `prevSiblingId` pointed into the doomed set, repointed to
   *  their nearest surviving predecessor — `removeNode`'s follower relink,
   *  generalized to arbitrary root sets in one pass. Applied BEFORE the
   *  deletes (the transient two-nodes-share-a-prev "fan" a frame prefix can
   *  show is tolerated by `orderChildIds` and healed on snapshot load, same as
   *  every structural batch). */
  repoints: Array<{ id: string; prevSiblingId: string | null }>;
}

/**
 * Plan the deletion of whole subtrees as an explicit op list — the sliced
 * big-delete twin of {@link countSubtreeNodes}. `removeNode` deletes a subtree
 * in one synchronous burst, which locks the main thread for seconds at import
 * scale (17k nodes); this planner front-loads the same decisions into plain
 * data so the caller can apply it in yielding slices (`runStructuralSliced`)
 * while the wire shape stays ONE batch. Unknown ids are skipped.
 */
export function planRemoveSubtrees(
  index: TreeIndex,
  rootIds: string[],
): RemovePlan {
  // Depth-first pre-order over each root, deduped (a root inside another
  // root's subtree contributes nothing new).
  const doomed = new Set<string>();
  const preOrder: string[] = [];
  const stack = [...rootIds].reverse();
  while (stack.length) {
    const id = stack.pop()!;
    if (doomed.has(id) || !index.byId.has(id)) continue;
    doomed.add(id);
    preOrder.push(id);
    const kids = childrenOf(index, id);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!.id);
  }

  // Any survivor pointing into the doomed set walks its prev chain to the
  // nearest surviving predecessor (or the chain head). One O(n) scan handles
  // single roots, contiguous runs, and disjoint sets alike.
  const repoints: RemovePlan["repoints"] = [];
  for (const node of index.byId.values()) {
    if (
      doomed.has(node.id) ||
      !node.prevSiblingId ||
      !doomed.has(node.prevSiblingId)
    ) {
      continue;
    }
    let prev: string | null = node.prevSiblingId;
    let remaining = doomed.size;
    while (prev && doomed.has(prev)) {
      // A corrupt predecessor cycle has no surviving anchor.
      if (remaining-- === 0) {
        prev = null;
        break;
      }
      prev = index.byId.get(prev)?.prevSiblingId ?? null;
    }
    repoints.push({ id: node.id, prevSiblingId: prev });
  }
  return { deleteIds: preOrder.reverse(), repoints };
}

/**
 * Reorder the incremental store's unique child ids. A move leaves most
 * neighbors intact, so index contiguous runs rather than allocating a bucket
 * for every sibling. Only accept a complete chain from the head. During a
 * multi-write edit, fans and dangling pointers need the usual orphan rules.
 */
export function orderChildIds(
  byId: Map<string, Node>,
  ids: string[],
): string[] {
  if (ids.length <= 1) return ids;
  const runs = new Map<string | null, { start: number; end: number }>();
  for (let start = 0; start < ids.length;) {
    const prev = byId.get(ids[start]!)?.prevSiblingId;
    if (prev === undefined || runs.has(prev)) break;
    let end = start + 1;
    while (
      end < ids.length &&
      byId.get(ids[end]!)?.prevSiblingId === ids[end - 1]
    )
      end++;
    runs.set(prev, { start, end });
    start = end;
  }
  const ordered: string[] = [];
  let cursor: string | null = null;
  while (runs.size) {
    const run = runs.get(cursor);
    if (!run) break;
    runs.delete(cursor);
    for (let i = run.start; i < run.end; i++) ordered.push(ids[i]!);
    cursor = ids[run.end - 1]!;
  }
  if (ordered.length === ids.length) return ordered;

  const nodes: Node[] = [];
  for (const id of ids) {
    const node = byId.get(id);
    if (node) nodes.push(node);
  }
  return orderSiblings(nodes).map((n) => n.id);
}

/**
 * A node and its ancestors, from the top of the outline down to (and
 * including) `rootId` itself. Used by the zoom breadcrumb (OutlineEditor)
 * and the quick-switcher's per-result breadcrumb context.
 */
export function buildTrail(index: TreeIndex, rootId: string | null): Node[] {
  if (!rootId) return [];
  const trail: Node[] = [];
  let current = index.byId.get(rootId) ?? null;
  // Guard against corrupted parent chains.
  let guard = index.byId.size + 1;
  while (current && guard-- > 0) {
    trail.unshift(current);
    current = current.parentId
      ? (index.byId.get(current.parentId) ?? null)
      : null;
  }
  return trail;
}

/**
 * The canonical content node for a mirror source: a mirror's own source, or the
 * node itself when it isn't a mirror. Flattens mirror-of-mirror so every created
 * mirror points at ONE true source -- there's never a chain to resolve. Pure -- reads `index` only.
 */
export function trueSourceOf(index: TreeIndex, sourceId: string): string {
  return index.byId.get(sourceId)?.mirrorOf ?? sourceId;
}

/**
 * Whether mirroring the content node `trueSourceId` under `destParentId` would
 * form a cycle: the source is the destination itself, or an ancestor of it, so
 * the mirror would window a subtree that contains the mirror. Home
 * (a null parent) never cycles. The render walk caps such a cycle if one forms
 * later (a move), but creation refuses it outright. Pure -- reads `index` only.
 */
export function wouldMirrorCycle(
  index: TreeIndex,
  trueSourceId: string,
  destParentId: string | null,
): boolean {
  let cursor: string | null = destParentId;
  let guard = index.byId.size + 1;
  while (cursor && guard-- > 0) {
    if (cursor === trueSourceId) return true;
    cursor = index.byId.get(cursor)?.parentId ?? null;
  }
  return false;
}

/** Stable-ish id. crypto.randomUUID is ubiquitous in modern browsers. */
export function createId(): string {
  if (hasCryptoRandomUuid()) {
    return crypto.randomUUID();
  }
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function now(): number {
  return Date.now();
}

/**
 * Create a node with sensible defaults. Caller decides wiring
 * (prevSiblingId, parentId) at insert site.
 */
export function createNode(partial: Partial<Node> & Pick<Node, "id">): Node {
  return {
    parentId: null,
    prevSiblingId: null,
    text: "",
    isTask: false,
    completed: false,
    collapsed: false,
    bookmarkedAt: null,
    locked: false,
    mirrorOf: null,
    createdAt: now(),
    updatedAt: now(),
    // Human by default: every client-side create leaves this null. The MCP
    // planners override it with the agent's harness name (outline-ops.ts).
    origin: null,
    // A bullet (or a task, if `isTask`) unless a caller asks for a paragraph.
    kind: null,
    ...partial,
  };
}
