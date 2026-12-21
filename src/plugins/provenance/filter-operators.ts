import type { FilterOperator } from "../../data/filter-query";

import {
  isAgentOrigin,
  quotedSourceValue,
  SOURCE_SERVICES,
  sourcesByValue,
  sourceValue,
} from "../../data/source-apps";
import { trueSourceOf } from "../../data/tree";

export const PROVENANCE_FILTER_OPERATORS: FilterOperator[] = [
  {
    key: "source",
    values: SOURCE_SERVICES.map((service) => service.toLowerCase()),
    description: "Find notes by original service",
    predicate: (node, index, value) =>
      index.sourceFacts
        ?.get(trueSourceOf(index, node.id))
        ?.service.toLowerCase() === value,
  },
  {
    key: "has",
    values: ["source-link"],
    description: "Find notes with a link to the original item",
    predicate: (node, index) =>
      index.sourceFacts?.get(trueSourceOf(index, node.id))?.linked === true,
  },
  {
    key: "is",
    values: ["agent"],
    description: "Filter to agent-created nodes",
    // External captures (ADR 0097) carry an origin but are not AI-created.
    predicate: (node) => isAgentOrigin(node.origin),
  },
  {
    key: "from",
    values: [...sourcesByValue.keys()],
    anyValue: true,
    description: "Find notes by source app",
    predicate: (node, _index, value) =>
      node.origin !== null &&
      (value?.startsWith('"')
        ? quotedSourceValue(node.origin)
        : sourceValue(node.origin)) === value,
  },
];
