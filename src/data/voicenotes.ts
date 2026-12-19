import { isString } from "effect/Predicate";

import { parseMarkdownForest } from "./markdown-import";

// A recording must never turn into a title-only or transcript fallback.
export function formatVoicenote({
  event,
  data,
}: {
  event: string;
  data: {
    type: string;
    title?: string | null;
    content: string | readonly string[];
  };
}) {
  if ("transcript" in data || "transcription" in data) return null;
  const text = data.title?.replace(/\s+/g, " ").trim() || "Voice note";
  if (event === "creation.points" && data.type === "points") {
    const points = data.content;
    if (
      isString(points) ||
      !points.length ||
      points.some((point) => !point.trim())
    )
      return null;
    // Voicenotes supplies the boundaries. Markdown markers inside a point are text.
    return {
      text,
      children: points.map((point) => ({
        text: point.trim(),
        children: [],
        kind: null,
        isTask: false,
        completed: false,
      })),
    };
  }
  if (
    event !== "creation.summary" ||
    data.type !== "summary" ||
    !isString(data.content) ||
    !data.content.trim()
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
  return { text, children };
}
