import type { FilterOperator } from "../../data/filter-query";

import {
  isAgentOrigin,
  sourcesByValue,
  sourceValue,
} from "../../data/source-apps";

export const PROVENANCE_FILTER_OPERATORS: FilterOperator[] = [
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
      node.origin !== null && sourceValue(node.origin) === value,
  },
];
