import type { QueryFilter } from "../../data/filter-query";
import type { Node, TreeIndex } from "../../data/tree";

import { isMirrorsEnabled } from "../../data/flags";
import { flattenInline } from "../../data/inline-text";
import { linkedNodeLabel, NODE_LINK_PATTERN } from "../../data/node-links";
import { numberedOrdinals } from "../../data/numbering";
import { redactSpoilers } from "../../data/spoiler";
import { createNode, parentKeyOf } from "../../data/tree";
import {
  buildVisibleRows,
  contentIdForKey,
  instanceIdForKey,
} from "../../data/visible-order";

export interface Point {
  node: Node;
  ordinal: number | undefined;
  mirrorCount: number;
  links: ReadonlyMap<string, string>;
  context: boolean;
  faded: boolean;
  label: string;
  children: Point[];
  start: number;
  end: number;
}

export interface Step {
  title: Point;
  count: number;
  parent: number | null;
}

// Keep the source for editor rendering, and a redacted reading label for
// navigation and assistive technology. Mirrors take their number from the instance.
export function buildDeck(
  tree: TreeIndex,
  id: string,
  hidden: (node: Node) => boolean,
  filter: QueryFilter | null,
): Step[] {
  const mirrors = isMirrorsEnabled();
  const ordinals = new Map<string, Map<string, number>>();
  const links = new Map<string, string>();
  function point(
    key: string,
    source: string,
    ancestorCompleted = false,
  ): Point {
    const node =
      tree.byId.get(source) ??
      createNode({ id: source, text: "Missing source" });
    const instanceId = instanceIdForKey(key);
    let ordinal;
    if (node.kind === "numbered") {
      const parent = parentKeyOf(tree.byId.get(instanceId) ?? node);
      let run = ordinals.get(parent);
      if (!run) {
        run = numberedOrdinals(tree, tree.childrenByParent.get(parent) ?? []);
        ordinals.set(parent, run);
      }
      ordinal = run.get(instanceId);
    }
    const text = redactSpoilers(node.text);
    const label = flattenInline(
      text.replace(new RegExp(NODE_LINK_PATTERN, "g"), (token) => {
        const target = tree.byId.get(token.slice(2, -2));
        if (!target) return "missing link";
        const label =
          linkedNodeLabel(redactSpoilers(target.text)).trim() || "Untitled";
        links.set(target.id, label);
        return label;
      }),
    ).trim();
    return {
      node,
      ordinal,
      links,
      mirrorCount: mirrors
        ? (tree.mirrorsBySource.get(source)?.length ?? 0)
        : 0,
      context: !!filter && !filter.matchIds.has(key),
      faded: node.completed || ancestorCompleted,
      label: label || "Untitled",
      children: [],
      start: 0,
      end: 0,
    };
  }
  const root = point(
    id,
    mirrors ? contentIdForKey(tree, id) : instanceIdForKey(id),
  );
  const path = [root];
  for (const row of buildVisibleRows(tree, id, hidden, filter, mirrors, true)) {
    const child = point(row.key, row.contentId, row.ancestorCompleted);
    path[row.depth]!.children.push(child);
    path[row.depth + 1] = child;
  }
  const steps: Step[] = [];
  function visit(title: Point, parent: number | null) {
    title.start = steps.length;
    for (let count = 0; count <= title.children.length; count++)
      steps.push({ title, count, parent });
    const branches = title.children.filter((child) => child.children.length);
    branches.forEach((child, i) => {
      visit(child, steps.length - 1);
      // Re-establish the audience's bearings before entering a sibling.
      if (parent !== null || i < branches.length - 1)
        steps.push({ title, count: title.children.length, parent });
    });
    title.end = steps.length - 1;
  }
  visit(root, null);
  return steps;
}
