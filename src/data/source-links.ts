import { useSyncExternalStore } from "react";

import type { ServerMessage } from "./wire-schema";

const links = new Map<string, string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Handshakes replace the full side collection, including on a gapless resume.
export function publishSourceLinks(message: ServerMessage) {
  let changed = false;
  if (message.type !== "change") {
    changed = links.size > 0;
    links.clear();
  } else if (links.size) {
    for (const op of message.ops)
      if (op.op === "delete" && links.delete(op.key)) changed = true;
  }
  for (const link of message.sourceLinks ?? []) {
    links.set(link.nodeId, link.url);
    changed = true;
  }
  if (changed) for (const listener of listeners) listener();
}

export function useSourceLink(nodeId: string) {
  return useSyncExternalStore(subscribe, () => links.get(nodeId));
}
