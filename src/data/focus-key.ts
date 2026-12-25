import { isMirrorsEnabled } from "./flags";
import { getLiveNode, getLiveNodes } from "./live-nodes";
import { buildTreeIndex, type TreeIndex } from "./tree";
import { getViewIsHidden, getViewRootId } from "./view-state";
import {
  buildVisibleRows,
  focusKeyAfterEdit,
  parentKeyOf,
} from "./visible-order";

/**
 * The render key to focus after a structural edit, re-derived from the LIVE post-
 * edit render walk so the focus key can never drift from what's on screen. `instanceId` is the new/moved node; `activeKey` is the row the
 * user was editing -- we return the matching instance's key under the same mirror
 * anchor, so a child added to a source lands under the mirror you were in (not the
 * source's far-away copy).
 *
 * With mirrors disabled a node id is unique, so we return it directly and
 * skip the rebuild entirely. Otherwise read the optimistic collection directly:
 * the subscribed tree can lag the edit that just moved or inserted the row.
 *
 * Lives here rather than beside its first caller because the markdown paste
 * needs it too, from a module the editor imports.
 */
export function focusKeyFor(
  instanceId: string,
  activeKey: string,
  fresh?: TreeIndex,
): string {
  if (!isMirrorsEnabled()) return instanceId;
  const root = getViewRootId();
  const hidden = getViewIsHidden();
  // A visible bare key wins the shallowest-key tie unless the active path
  // starts at a mirror (including Enter on the mirror row itself). Prove
  // visibility from live parents; a collapsed source may only show in a copy.
  if (
    !fresh &&
    !parentKeyOf(activeKey) &&
    !getLiveNode(activeKey)?.mirrorOf &&
    (!root || (!parentKeyOf(root) && !getLiveNode(root)?.mirrorOf))
  ) {
    const seen = new Set<string>();
    let node = getLiveNode(instanceId);
    while (node && !node.mirrorOf && !hidden(node) && !seen.has(node.id)) {
      if (node.parentId === root) return instanceId;
      if (node.parentId === null) break;
      seen.add(node.id);
      node = getLiveNode(node.parentId);
      if (node?.collapsed) break;
    }
  }
  // Callers may share an event-time index only if no writes occurred since its read.
  const index = fresh ?? buildTreeIndex(getLiveNodes());
  if (index.mirrorsBySource.size === 0) return instanceId;
  const rows = buildVisibleRows(
    index,
    root,
    hidden,
    // Deliberately UNFILTERED, unlike the caret-nav walks (findVisibleNeighbor):
    // this runs synchronously inside runStructural, so getViewFilter() would be
    // the PRE-edit visibleIds -- it can't contain a just-inserted node. And key
    // derivation only needs the right instance's key among candidates, not the
    // rendered sequence: a superset walk always finds it; a filtered walk can
    // only drop it (falling back to the bare id, wrong inside a mirror).
    null,
    true,
  );
  return focusKeyAfterEdit(rows, instanceId, activeKey) ?? instanceId;
}
