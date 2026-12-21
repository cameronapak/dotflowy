import { useSyncExternalStore } from "react";

import type { SourceFact } from "./source-apps";

import { sourceFact, type ServerMessage, type SourceLink } from "./wire-schema";

const links = new Map<string, SourceLink>();
export const sourceFacts = new Map<string, SourceFact>();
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
    sourceFacts.clear();
  } else if (links.size) {
    for (const op of message.ops)
      if (op.op === "delete" && links.delete(op.key)) {
        sourceFacts.delete(op.key);
        changed = true;
      }
  }
  for (const link of message.sourceLinks ?? []) {
    const fact = sourceFact(link);
    if (!fact) continue;
    sourceFacts.set(link.nodeId, fact);
    links.set(link.nodeId, { ...link, service: fact.service });
    changed = true;
  }
  if (changed) for (const listener of listeners) listener();
}

export function useSourceLink(nodeId: string) {
  return useSyncExternalStore(subscribe, () => links.get(nodeId));
}
