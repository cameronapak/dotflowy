import { createFileRoute } from "@tanstack/react-router";

import { OutlineEditor } from "../components/OutlineEditor";
import { embedded } from "../data/outline-api";
import { validateOutlineSearch } from "../data/tags";

export const Route = createFileRoute("/embed/{-$nodeId}")({
  validateSearch: validateOutlineSearch,
  component: EmbedPage,
});

function EmbedPage() {
  const { nodeId } = Route.useParams();
  if (!embedded) return null;
  return (
    <main className="outline-shell">
      <OutlineEditor key={nodeId} rootId={nodeId ?? null} />
    </main>
  );
}
