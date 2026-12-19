import { parseMarkdownForest } from "./markdown-import";

// Only the Summary Creation shape belongs here. A recording, even one with
// a usable title, must never turn into a title-only or transcript fallback.
export function formatVoicenote({
  event,
  data,
}: {
  event: string;
  data: { type: string; title?: string | null; content?: string | null };
}) {
  if (
    event !== "creation.summary" ||
    data.type !== "summary" ||
    "transcript" in data ||
    !data.content?.trim()
  )
    return null;

  const children = parseMarkdownForest(data.content.trim());
  const pending = [...children];
  let hasText = false;
  while (pending.length) {
    const node = pending.pop()!;
    if (node.text.trim()) hasText = true;
    // Suggested actions are still summary text, not the user's tasks.
    node.kind = null;
    node.isTask = false;
    node.completed = false;
    for (const child of node.children) pending.push(child);
  }
  if (!hasText) return null;
  return {
    text: data.title?.replace(/\s+/g, " ").trim() || "Voice note",
    children,
  };
}
