import type { FilterOperator } from "../../data/filter-query";

import { isAgentOrigin } from "../../data/source-apps";

export const PROVENANCE_FILTER_OPERATORS: FilterOperator[] = [
  {
    key: "is",
    values: ["agent"],
    description: "Filter to agent-created nodes",
    // External captures (ADR 0097) carry an origin but are not AI-created.
    predicate: (node) => isAgentOrigin(node.origin),
  },
];
